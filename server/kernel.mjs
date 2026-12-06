import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

/** Calls are serialized by the game. A stream exit never starts a fresh world silently. */
export async function openKernel(cwd) {
  const programs = process.env.LUA_BIN ? [process.env.LUA_BIN] : ['lua', 'lua5.4', 'lua5.3', 'texlua'];
  for (const program of programs) {
    const child = spawn(program, ['../server/worker.lua'], { cwd, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    try {
      await once(child, 'spawn');
    } catch (err) {
      if (err.code === 'ENOENT' && !process.env.LUA_BIN) continue;
      throw err;
    }
    const output = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    let failure;
    child.stdin.on('error', err => { failure = err; });
    child.on('error', err => { failure = err; });
    return {
      async call(method, ...args) {
        if (failure || child.exitCode !== null || child.stdin.destroyed) throw failure || Error('Lua 内核进程已退出');
        child.stdin.write(JSON.stringify({ method, args }) + '\n');
        // texlua may write interpreter diagnostics to stdout during startup.
        for (;;) {
          const line = await output.next();
          if (line.done) throw Error('Lua 内核已停止，请检查终端输出及 LUA_BIN 配置');
          if (!line.value.startsWith('GAME ')) {
            if (line.value.trim()) console.error(line.value);
            continue;
          }
          const reply = JSON.parse(line.value.slice(5));
          if (reply.error) throw Error(reply.error);
          return reply.result;
        }
      },
      close() { child.kill(); }
    };
  }
  const { openBundledKernel } = await import('./bundled-lua.mjs');
  return openBundledKernel(cwd);
}
