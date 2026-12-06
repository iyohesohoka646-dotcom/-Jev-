import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {Game} from '../server/game.mjs';
import {openKernel} from '../server/kernel.mjs';
import {CommandRegistry} from '../server/commands.mjs';

test('day-seven railway cases keep separate regions, viewer projections and pause receipts', async t => {
  const kernel = await openKernel(fileURLToPath(new URL('../lua_kernel', import.meta.url)));
  t.after(() => kernel.close());
  const game = new Game(kernel), registry = new CommandRegistry();
  const {session_id} = await game.attach();
  for (let i=0; i<7; i++) await game.step();
  const brief = game.state().national_briefing;
  const rails = brief.news.filter(e => e.kind === 'railway_proposed');
  assert.equal(rails.length, 2);
  assert.equal(new Set(rails.map(e=>e.incident_id)).size, 2);
  const first = rails.find(e=>e.affected_regions.includes('industrial'));
  const second = rails.find(e=>e.affected_regions.includes('admin_commercial'));
  assert.deepEqual(first.affected_regions,['industrial','agricultural']);
  assert.deepEqual(second.affected_regions,['agricultural','admin_commercial']);
  for(const e of rails) for(const [region,offices] of Object.entries(game.regionalOffices)) {
    for(const actor of offices) {
      const r = await game.agentEvents(actor,new URLSearchParams({session_id,event:e.id}));
      assert.equal(r.agent_id,actor); assert.equal(r.session_id,session_id);
      assert.equal(r.requested_event?.id ?? null, e.affected_regions.includes(region)?e.id:null);
      assert.equal(r.events.some(x=>x.id===e.id), e.affected_regions.includes(region));
    }
  }
  assert.ok(!game.state().events.some(e=>rails.some(r=>r.id===e.id)));
  const item = brief.action_items.find(i=>i.case_id===first.incident_id);
  assert.ok(item.choices.some(c=>c.choice_id==='approve'));
  const payload = {session_id,command_id:'rail-order',case_id:item.case_id,choice_id:'approve'};
  const decide = data=>registry.execute(game,'/api/national-events/decide',data,id=>game.decideEvent(data,id));
  await assert.rejects(decide({...payload,choice_id:'invented'}),e=>e.status===400);
  await game.pause(true); const before=game.snapshot.macro.treasury_locked;
  const receipt = await decide(payload); assert.equal(receipt.queued,true);
  assert.deepEqual(await decide(payload),receipt);
  await assert.rejects(decide({...payload,command_id:'double-order'}),e=>e.status===409);
  assert.equal(game.snapshot.macro.treasury_locked,before);
  assert.equal(game.state().event_orders[0].status,'queued');
  await game.pause(false);
  const state=game.state(); assert.equal(state.event_orders[0].status,'applied');
  assert.equal(state.snapshot.tick,7); assert.ok(state.snapshot.macro.treasury_locked>before);
  assert.ok(!state.national_briefing.action_items.some(i=>i.case_id===first.incident_id));
  assert.ok(state.national_briefing.action_items.some(i=>i.case_id===second.incident_id));
  await game.reset(); assert.deepEqual(game.state().event_orders,[]);
  await assert.rejects(decide(payload),e=>e.status===409);
  await assert.rejects(game.agentEvents('local_agricultural',new URLSearchParams({session_id})),e=>e.status===409);
});
