import fs from 'node:fs/promises';
import path from 'node:path';
import { LuaFactory } from 'wasmoon';

export async function openBundledKernel(cwd) {
  const factory = new LuaFactory();
  let lua;
  try {
    const walk = async (dir, base = dir) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) await walk(full, base);
        else if (e.name.endsWith('.lua')) {
          const rel = path.relative(base, full).replace(/\\/g, '/');
          await factory.mountFile(`/game/${rel}`, await fs.readFile(full, 'utf8'));
        }
      }
    };
    await walk(cwd);
    await factory.mountFile('/runtime/dispatch.lua', await fs.readFile(new URL('./dispatch.lua', import.meta.url), 'utf8'));
    lua = await factory.createEngine();
    await lua.doString("package.path = '/game/?.lua;/game/?/init.lua'; _dispatch = dofile('/runtime/dispatch.lua')");
  } catch (err) {
    lua?.global.close();
    throw err;
  }
  let closed = false;
  const fn = lua.global.get('_dispatch');
  return {
    async call(method, ...args) {
      if (closed) throw new Error('Kernel closed');
      const r = JSON.parse(fn(JSON.stringify({ method, args })));
      if (r.error) throw new Error(r.error);
      return r.result;
    },
    close() {
      if (!closed) { closed = true; lua.global.close(); }
    }
  };
}
