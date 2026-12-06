import http from 'node:http';
import path from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { openKernel } from './kernel.mjs';
import { Game, RequestError } from './game.mjs';
import { DecisionWorker } from './decision-worker.mjs';
import { DecisionScheduler } from './scheduler.mjs';
import { CommandRegistry } from './commands.mjs';
import { AgencyReports } from './agency-reports.mjs';

const frontend = fileURLToPath(new URL('../frontend/', import.meta.url));
const kernel = await openKernel(fileURLToPath(new URL('../lua_kernel/', import.meta.url)));
const game = new Game(kernel);
const mode = process.env.DECISION_MODE ?? 'local';
if (!['local', 'jev'].includes(mode)) throw Error('DECISION_MODE 必须为 local 或 jev');
const timeoutMs = Number(process.env.DECISION_TIMEOUT_MS ?? (mode === 'jev' ? 15000 : 3000));
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000) throw Error('DECISION_TIMEOUT_MS 必须为 100 至 120000');
const worker = new DecisionWorker(fileURLToPath(new URL('../', import.meta.url)));
const jevMaxCalls = process.env.JEV_MAX_CALLS === undefined ? Infinity : Number(process.env.JEV_MAX_CALLS);
if (process.env.JEV_MAX_CALLS !== undefined && (!Number.isSafeInteger(jevMaxCalls) || jevMaxCalls < 0))
  throw Error('JEV_MAX_CALLS 应为非负整数');
const scheduler = new DecisionScheduler(game, worker, enqueue, { mode, timeoutMs, jevMaxCalls });
const reportLimit=Number(process.env.AGENCY_REPORT_MAX_CALLS ?? 3);
if (!Number.isSafeInteger(reportLimit) || reportLimit<0) throw Error('AGENCY_REPORT_MAX_CALLS 应为非负整数');
game.agencyReports=new AgencyReports(game,worker,enqueue,process.env.OPENAI_NEXT_API_KEY?reportLimit:0);
const commands = new CommandRegistry();
const subscribers = new Set();
let lastPublished = '';
const port = Number(process.env.PORT ?? 4173);
const bindHost = process.env.HOST ?? '127.0.0.1';
const allowRemote = /^(1|true|yes)$/i.test(process.env.ALLOW_REMOTE ?? '');
const allowedHosts = new Set((process.env.ALLOWED_HOSTS ?? '').split(',')
  .map(value => value.trim().toLowerCase()).filter(Boolean));
const dayMs = 5000;
let started = false;
let timer;
let deadline;
// Express unfinished time at 1× so pauses and speed changes preserve day progress.
let remainingDayMs = dayMs;
let tail = Promise.resolve();

// Timer advances and HTTP actions share one ordered stream into the single Lua world.
function enqueue(work) {
  const result = tail.then(async () => {
    const value = await work();
    try { publish(); } catch (error) { console.error('状态推送失败', error.message); }
    return value;
  });
  tail = result.catch(() => {});
  return result;
}

function publish() {
  if (!game.reports) return;
  const body = JSON.stringify(game.state());
  if (body === lastPublished) return;
  lastPublished = body;
  for (const response of subscribers) sendState(response, body);
}

function dropSubscriber(response) {
  subscribers.delete(response);
  response.pendingState = null;
  try { response.destroy(); } catch { /* A closed observer cannot fail a command. */ }
}

function sendState(response, body) {
  if (response.destroyed || response.writableEnded) { dropSubscriber(response); return; }
  // Keep one latest snapshot for a slow observer; never accumulate unbounded frames.
  if (response.waitingDrain) { response.pendingState = body; return; }
  try {
    if (!response.write(`event: state\ndata: ${body}\n\n`)) {
      response.waitingDrain = true;
      response.once('drain', () => {
        response.waitingDrain = false;
        const latest = response.pendingState; response.pendingState = null;
        if (latest) sendState(response, latest);
      });
    }
  } catch { dropSubscriber(response); }
}

function startSimulation() {
  if (started) return;
  started = true;
  scheduler.start();
  scheduleDay();
}

function stopDay() {
  if (timer === undefined) return;
  remainingDayMs = Math.max(0, deadline - performance.now()) * game.speed;
  clearTimeout(timer);
  timer = undefined;
}

function scheduleDay() {
  if (!started || game.snapshot.paused || timer !== undefined) return;
  const delay = remainingDayMs / game.speed;
  deadline = performance.now() + delay;
  const next = setTimeout(() => {
    enqueue(async () => {
      if (next !== timer) return;
      timer = undefined;
      await game.step();
      remainingDayMs = dayMs;
      scheduleDay();
    }).catch(error => console.error('游戏时钟已停止', error.message));
  }, Math.ceil(delay));
  timer = next;
}

async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, '请使用 application/json');
  }
  const parts = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 65536) throw new RequestError(413, '请求过大');
    parts.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw Error();
    return data;
  } catch {
    throw new RequestError(400, '请求内容应为 JSON 对象');
  }
}

function decreeCommand(data, fields) {
  if (typeof data.session_id !== 'string' || typeof data.command_id !== 'string') {
    throw new RequestError(400, '政令操作需要 session_id 和 command_id，请刷新游戏页面后重试');
  }
  if (Object.keys(data).some(key => !['session_id', 'command_id', ...fields].includes(key))) {
    throw new RequestError(400, '政令请求含不支持的字段；签发只能引用已保存的草案 ID 和版本');
  }
}

async function submitDecree(data) {
  decreeCommand(data, ['text', 'followup', 'basis']);
  return commands.executeDeferred(game, '/api/decrees', data, enqueue,
    async () => {
      const followup = data.followup === undefined ? null : game.drafts.checkAlternative(data.followup, data.text);
      const inherited = followup && game.drafts.entry(followup.draft_id).basis;
      const basis = data.basis === undefined ? (inherited || null) : await game.agencyReports.resolveBasis(data.basis);
      const preview = await game.submit(data.text);
      if (basis) game.drafts.entry(preview.draft.draft_id).basis = basis;
      if (followup) game.drafts.entry(preview.draft.draft_id).followup = followup;
      return {
        id: preview.draft.draft_id,
        request: { type: 'interpret_decree', run_id: preview.session_id, request_id: randomUUID(),
          timeout_ms: !followup && process.env.OPENAI_NEXT_API_KEY ? 90000 : 5000,
          office: !followup, basis, draft_revision: preview.draft.draft_revision,
          native: { decree: preview.decree }, dictionary: preview.registered_dictionary },
      };
    },
    async prepared => {
      try { return await worker.interpret(prepared.request); }
      catch { return { status: 'error' }; }
    },
    async (prepared, reply) => {
      const request = prepared.request;
      if (reply.request_id !== request.request_id) reply = { status: 'error' };
      return game.drafts.attach(prepared.id, request.run_id, request.draft_revision, reply);
    });
}

async function api(method, url, data, params) {
  if (method === 'GET') {
    if (url === '/api/state') {
      startSimulation();
      return game.state();
    }
    if (url === '/api/governance') return game.governance();
    if (url === '/api/reports') return game.fiscalReports();
    const observation = url.match(/^\/api\/reports\/observations\/(month|year)\/([1-9]\d*)$/);
    if (observation) return game.reportObservation(observation[1], observation[2]);
    const evidence = url.match(/^\/api\/reports\/(\d+)\/evidence$/);
    if (evidence) return game.reportEvidence(Number(evidence[1]));
    const feed = url.match(/^\/api\/agents\/([\w-]+)\/events$/);
    if (feed) return game.agentEvents(feed[1], params);
    const agent = url.match(/^\/api\/agents\/([\w-]+)$/);
    if (agent) return game.agent(agent[1]);
    const draft = url.match(/^\/api\/decrees\/([\w-]+)\/draft$/);
    if (draft) return game.draft(draft[1]);
  }
  if (method === 'POST') {
    return commands.execute(game, url, data, async commandId => {
    const agencyReport=url.match(/^\/api\/agency-reports\/([\w-]+)\/decide$/);
    if(agencyReport) return game.agencyReports.decide(agencyReport[1],data,commandId);
    if (url === '/api/national-events/decide') return game.decideEvent(data, commandId);
    if (url === '/api/national-events/resolve') return game.resolveEvent(data, commandId);
    const draft = url.match(/^\/api\/decrees\/([\w-]+)\/draft$/);
    if (draft) {
      decreeCommand(data, ['draft_revision', 'interpretation', 'acknowledge_warnings', 'scope_confirmed']);
      return game.saveDraft(draft[1], data.draft_revision, data.interpretation, data.acknowledge_warnings, data.scope_confirmed);
    }
    const decree = url.match(/^\/api\/decrees\/([\w-]+)\/confirm$/);
    if (decree) {
      decreeCommand(data, ['draft_id', 'draft_revision']);
      if (data.draft_id !== decree[1]) throw new RequestError(400, '草案 ID 与确认地址不一致');
      return game.confirm(decree[1], data.draft_revision, commandId);
    }
    if (url === '/api/pause') {
      if (data.paused !== game.snapshot.paused) {
        await game.pause(data.paused);
        if (data.paused) stopDay();
        else scheduleDay();
      }
      return game.state();
    }
    if (url === '/api/speed') {
      if (!Number.isInteger(data.speed) || data.speed < 1 || data.speed > 5) {
        throw new RequestError(400, '倍速必须为 1 至 5 的整数');
      }
      if (data.speed !== game.speed) {
        stopDay();
        game.speed = data.speed;
        scheduleDay();
      }
      return game.state();
    }
    if (url === '/api/reset') {
      stopDay();
      scheduler.reset();
      await game.reset();
      remainingDayMs = dayMs;
      if (started) scheduler.start();
      scheduleDay();
      return game.state();
    }
    const wake = url.match(/^\/api\/agents\/([\w-]+)\/wake$/);
    if (wake) return game.wakeAgent(wake[1]);
    throw new RequestError(404, '接口不存在');
    });
  }
  throw new RequestError(404, '接口不存在');
}

const mimeTypes = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
}));

function hostnameOf(value) {
  try { return new URL('http://' + value).hostname.toLowerCase(); }
  catch { return ''; }
}

function hostAllowed(hostname) {
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname)) return true;
  if (allowedHosts.has(hostname)) return true;
  return allowRemote && allowedHosts.size === 0;
}

function isPrivateIPv4(address) {
  return /^10\./.test(address) || /^192\.168\./.test(address)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(address)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address);
}

async function staticFile(url, response) {
  // All scenes run in the same world. Keep their directory URLs canonical so
  // their styles, artwork and scripts can use relative paths.
  const scene = url.match(/^\/(room|studio|atlas|institutions)(\/?)$/);
  if (url === '/' || url === '/index.html' || (scene && !scene[2])) {
    response.writeHead(302, { Location: scene ? '/' + scene[1] + '/' : '/studio/' }).end();
    return;
  }
  let filename;
  try { filename = scene ? url + 'index.html' : decodeURIComponent(url); }
  catch { throw new RequestError(400, '资源路径无效'); }
  if (filename.includes('\\') || filename.includes('\0') || filename.split('/').some(part => part.startsWith('.'))) {
    throw new RequestError(404, '资源不存在');
  }
  const resolved = path.resolve(frontend, '.' + filename);
  const mime = mimeTypes.get(path.extname(resolved).toLowerCase());
  if (!resolved.startsWith(frontend) || !mime) throw new RequestError(404, '资源不存在');
  let file;
  try { file = await readFile(resolved); }
  catch { throw new RequestError(404, '资源不存在'); }
  response.writeHead(200, { 'Content-Type': mime }).end(file);
}

const server = http.createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const host = request.headers.host ?? '';
    const hostname = hostnameOf(host);
    if (!hostname) throw new RequestError(400, '请求 Host 无效');
    if (!hostAllowed(hostname)) throw new RequestError(403, '仅接受本机或已授权主机访问');
    const url = new URL(request.url, 'http://' + host);
    if (url.pathname.startsWith('/api/')) {
      const origin = request.headers.origin;
      if (origin) {
        let originHost;
        try { originHost = new URL(origin).host.toLowerCase(); }
        catch { throw new RequestError(403, '请求来源无效'); }
        if (originHost !== host.toLowerCase()) throw new RequestError(403, '仅接受游戏页面的同源请求');
      }
      if (url.pathname === '/api/stream' && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
        let heartbeat;
        response.once('close', () => { clearInterval(heartbeat); subscribers.delete(response); });
        response.on('error', () => dropSubscriber(response));
        await enqueue(() => {
          if (response.destroyed) return;
          startSimulation();
          // Existing subscribers receive any change from starting the simulation.
          // Join afterwards so this observer gets precisely one committed initial frame.
          publish();
          subscribers.add(response);
          sendState(response, lastPublished);
          heartbeat = setInterval(() => sendState(response, lastPublished), 15000);
          heartbeat.unref();
        });
        return;
      }
      const data = request.method === 'POST' ? await readBody(request) : null;
      const result = request.method === 'POST' && url.pathname === '/api/decrees'
        ? await submitDecree(data)
        : await enqueue(() => api(request.method, url.pathname, data, url.searchParams));
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(result));
    } else if (request.method === 'GET' || request.method === 'HEAD') {
      await staticFile(url.pathname, response);
    } else throw new RequestError(405, '请求方式不受支持');
  } catch (error) {
    if (!error.status) console.error('游戏服务错误', error.message);
    const detail = error.status ? error.message : 'Lua 内核或本地服务出错，请检查服务终端';
    if (response.headersSent || response.destroyed) { dropSubscriber(response); return; }
    response.writeHead(error.status ?? 500, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ error: detail }));
  }
});

try {
  await game.attach();
  await worker.start();
  if (worker.status !== 'ready') console.error(worker.lastError);
  server.once('error', error => {
    console.error(error.message);
    kernel.close();
    worker.close();
    process.exitCode = 1;
  });
  server.listen(port, bindHost, () => {
    const actualPort = server.address().port;
    console.log(`国家模拟器 http://127.0.0.1:${actualPort}/`);
    if (bindHost === '0.0.0.0' || bindHost === '::') {
      for (const entries of Object.values(networkInterfaces())) {
        for (const entry of entries ?? []) {
          if (entry.family === 'IPv4' && !entry.internal && isPrivateIPv4(entry.address))
            console.log(`局域网访问 http://${entry.address}:${actualPort}/studio/`);
        }
      }
    }
  });
} catch (error) {
  kernel.close();
  worker.close();
  throw error;
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    clearTimeout(timer);
    for (const response of subscribers) response.end();
    server.close();
    kernel.close();
    worker.close();
  });
}
