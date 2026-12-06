import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openKernel } from '../server/kernel.mjs';
import { openBundledKernel } from '../server/bundled-lua.mjs';
import { Game } from '../server/game.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('attach preserves a running Lua world; only explicit reset constructs another world', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'ngs-kernel-lifecycle-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const cwd = path.join(folder, 'lua_kernel');
  await cp(path.join(root, 'lua_kernel'), cwd, { recursive: true });
  await mkdir(path.join(folder, 'server'));
  for (const file of ['worker.lua', 'dispatch.lua']) {
    await cp(path.join(root, 'server', file), path.join(folder, 'server', file));
  }
  // Instrument only the temporary module; count real calls including the automatic first world.
  const main = path.join(cwd, 'main.lua');
  const original = await readFile(main, 'utf8');
  assert.match(original, /return Kernel\s*$/);
  await writeFile(main, `local world = require('world.world')
local new_world = world.new_world
local count = 0
world.new_world = function(...) count = count + 1; return new_world(...) end
` + original.replace(/return Kernel\s*$/, `local snapshot = Kernel.get_snapshot
Kernel.get_snapshot = function()
  local state = JSON.decode(snapshot())
  state.test_world_count = count
  return JSON.encode(state)
end
return Kernel
`));
  for (const [name, open] of [['configured runtime', openKernel], ['bundled Lua', openBundledKernel]]) {
    await t.test(name, async t => {
      const kernel = await open(cwd);
      t.after(() => kernel.close());
      const initial = await kernel.call('get_snapshot');
      assert.equal(initial.test_world_count, 1);
      const { decree } = await kernel.call('submit_decree', '促进就业');
      const confirmation = await kernel.call('confirm_decree', decree.id, { goals: ['raise_employment'], duration_ticks: 90 });
      assert.equal(confirmation.ok, true);
      for (let i = 0; i < 31; i++) await kernel.call('step_tick');
      await kernel.call('set_paused', true);
      const before = await kernel.call('get_snapshot');

      const game = new Game(kernel);
      const attached = await game.attach();
      assert.equal(attached.snapshot.test_world_count, 1);
      assert.equal(attached.snapshot.tick, 31);
      assert.equal(attached.snapshot.paused, true);
      assert.equal(attached.snapshot.revision, before.revision);
      assert.equal(attached.decrees.find(item => item.id === decree.id)?.status, 'active');
      assert.equal(game.reports.months.length, 1);
      assert.equal(game.reports.months[0].regions, undefined, 'Past month cannot use today’s region values');
      assert.equal(game.reportEvidence(1).complete, true);
      const fresh = await game.reset();
      assert.equal((await kernel.call('get_snapshot')).test_world_count, 2);
      assert.equal(fresh.snapshot.tick, 0);
      assert.notEqual(fresh.session_id, attached.session_id);
      assert.equal(fresh.decrees.length, 0);
    });
  }
});
