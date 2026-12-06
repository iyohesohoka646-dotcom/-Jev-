import { randomUUID } from 'node:crypto';
import { RequestError } from './game.mjs';

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

/** Called inside the host queue: session check, duplicate detection and mutation are atomic. */
export class CommandRegistry {
  constructor() { this.receipts = new Map(); }
  identity(game, route, data) {
    const runId = game.reports.session_id;
    if (data.session_id !== undefined && data.session_id !== runId) throw new RequestError(409, '对局已变更，请刷新后重新操作');
    if (data.command_id !== undefined && (typeof data.command_id !== 'string' || !/^[\w.-]{1,128}$/.test(data.command_id))) {
      throw new RequestError(400, 'command_id 应为 1 至 128 位字母、数字、点、横线或下划线');
    }
    const commandId = data.command_id ?? randomUUID();
    const key = `${runId}:${commandId}`;
    const signature = JSON.stringify(canonical({ route, data }));
    const existing = this.receipts.get(key);
    if (existing) {
      if (existing.signature !== signature) throw new RequestError(409, '同一 command_id 不能用于不同命令');
    }
    return { runId, commandId, key, signature, existing };
  }

  trim() {
    if (this.receipts.size <= 2000) return;
    for (const [key, entry] of this.receipts) {
      if (!entry.pending) this.receipts.delete(key);
      if (this.receipts.size <= 2000) break;
    }
  }

  async execute(game, route, data, action) {
    const { commandId, key, signature, existing } = this.identity(game, route, data);
    if (existing) {
      if (existing.pending) throw new RequestError(409, '该命令仍在处理中，请稍后重试');
      return structuredClone(existing.result);
    }
    const result = { ...await action(commandId), command_id: commandId, session_id: game.reports.session_id };
    this.receipts.set(key, { signature, result: structuredClone(result) });
    this.trim();
    return result;
  }

  /** Reserve/commit inside the world queue, but wait for an interpreter outside it. */
  async executeDeferred(game, route, data, enqueue, prepare, work, commit) {
    const ticket = await enqueue(async () => {
      const identity = this.identity(game, route, data);
      if (identity.existing) return identity;
      const prepared = await prepare(identity.commandId);
      let resolve, reject;
      const pending = new Promise((ok, fail) => { resolve = ok; reject = fail; });
      pending.catch(() => {}); // The original caller may be the only subscriber.
      const entry = { signature: identity.signature, pending, resolve, reject };
      this.receipts.set(identity.key, entry);
      return { ...identity, prepared, entry };
    });
    if (ticket.existing) return structuredClone(await (ticket.existing.pending ?? ticket.existing.result));
    try {
      const computed = await work(ticket.prepared);
      const result = await enqueue(async () => {
        if (game.reports.session_id !== ticket.runId) throw new RequestError(409, '对局已变更，旧草案解释已取消');
        return { ...await commit(ticket.prepared, computed), command_id: ticket.commandId, session_id: ticket.runId };
      });
      ticket.entry.result = structuredClone(result);
      delete ticket.entry.pending;
      ticket.entry.resolve(result);
      delete ticket.entry.resolve; delete ticket.entry.reject;
      this.trim();
      return result;
    } catch (error) {
      this.receipts.delete(ticket.key);
      ticket.entry.reject(error);
      throw error;
    }
  }
}
