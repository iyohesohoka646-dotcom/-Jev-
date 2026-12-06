import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const frontend = file => readFileSync(new URL('../frontend/' + file, import.meta.url), 'utf8');
const game = frontend('game-ui.js');
const reports = frontend('reports.js');

test('institution records share readable references, fold expired applications and preserve original text', () => {
  const output = {innerHTML:'', querySelectorAll:()=>[], contains:()=>false};
  const window = {}, document = {getElementById:()=>output};
  const ctx = vm.createContext({window, document});
  for (const file of ['game-text.js','institutions/activity.js','institutions/switchboard.js','event-digest.js'])
    vm.runInContext(frontend(file), ctx);
  const {reference, label} = window.GameText;
  for (const id of ['proposal_event_33','prop_0030_033','led_0030_033','evt_030_033','chronicle:month:1']) {
    assert.equal(reference(id), label(id));
    assert.doesNotMatch(reference(id), /[a-z]+_/i);
  }
  assert.notEqual(reference('proposal_event_33'), reference('event_33'));
  assert.notEqual(reference('prop_0030_033'), reference('prop_0031_033'));
  assert.notEqual(reference('custom_id_one'), reference('custom_id_two'));
  const applicant = 'ministry_industry', reviewer = 'ministry_finance';
  const events = [30,35].flatMap((tick,i) => [
    {id:'proposal_event_'+(31+2*i),type:'application',sender:applicant,receiver:reviewer,proposal_id:'prop_00'+tick+'_002',tick},
    {id:'proposal_event_'+(32+2*i),type:'proposal_expired',sender:reviewer,receiver:applicant,proposal_id:'prop_00'+tick+'_002',tick:tick+4}
  ]);
  const items = ctx.InstitutionActivity.project({events,actorId:reviewer});
  window.Switchboard.exchanges(items,[{id:applicant,name:'工业和信息化部'},{id:reviewer,name:'财政部'}]);
  const text = output.innerHTML.replace(/<[^>]*>/g,' ');
  assert.match(text,/工业和信息化部.*财政部.*2 件/);
  assert.match(text,/34–39/);
  assert.match(text,new RegExp(reference('proposal_event_33')));
  assert.doesNotMatch(text,/proposal_event_|prop_\d|已拒绝/);
  assert.match(output.innerHTML,/data-source-id="proposal_event_33"/);
  const original = '政令正式生效：保留 LOCAL_test 与 proposal_event_33';
  const result = window.CivicDigest.events([{type:'decree_activated',summary:original,tick:2}],window.GameText);
  assert.ok(result.includes(original));
});
function functionsFrom(code, begin, end, env = {}) {
  const start = code.indexOf(begin), stop = code.indexOf(end, start);
  assert(start >= 0 && stop > start);
  const context = vm.createContext(env);
  vm.runInContext(code.slice(start, stop), context);
  return context;
}

test('studio entry uses one state guard for polling, streaming and command results', () => {
  assert.match(frontend('index.html'),/url=.\/studio\/index.html/);
  for (const file of ['game-ui.js','decree.js','reports.js','studio/studio.js']) new vm.Script(frontend(file));
  const {acceptState} = functionsFrom(game,'  function acceptState(', '  function publish(');
  const previous = {session_id:'session',state_sequence:8,snapshot:{tick:5,revision:10}};
  const retired = new Set(['old']);
  for (const update of [{state_sequence:7},{snapshot:{tick:4,revision:11}},{snapshot:{tick:5,revision:9}},{session_id:'old'}]) {
    assert.equal(acceptState(previous,{...previous,...update},retired), false);
  }
  const next = {...previous,session_id:'new'};
  assert.equal(acceptState(previous,{...previous,state_sequence:9},retired),true);
  assert.equal(acceptState(previous,next,retired),true);
  assert.equal(acceptState(next,previous,retired),false);
});

test('a delayed first GET cannot retire the fresh SSE session; a restarted host rejects late packets', async () => {
  const h = functionsFrom(game, '  function acceptState(', '  async function api(', {
    raw:null, stateSignature:'', model:{}, retiredSessions:new Set(), retiredHosts:new Set(),
    document:{querySelector:()=>null}, route:null, clearAgent(){}, history:[],
    window:{GameText:{register(){}},CivicDigest:{highlight(){}},dispatchEvent(){}},
    CustomEvent:class {}, digestTools:{},list:v=>v||[],metricKeys:[],dateLabel:()=>'',subscribers(){},busy:false,dialog:{open:false}
  });
  const frame=(host,session,seq,tick)=>({host_id:host,session_id:session,state_sequence:seq,speed:1,
    snapshot:{tick,revision:tick,regions:[],agents_status:[]},events:[],decrees:[]});
  let release;
  const firstGet = new Promise(resolve=>{release=resolve;}).then(h.publish);
  assert.equal(h.publish(frame('A','new',11,0)),true);
  release(frame('A','old',10,80));
  assert.equal(await firstGet,false);
  assert.equal(h.publish(frame('A','new',12,1)),true);
  assert.equal(h.publish(frame('B','restarted',1,0)),true);
  assert.equal(h.publish(frame('A','previously-unseen',99,90)),false);
  assert.equal(h.raw.session_id,'restarted');
});

test('a queued player command binds to the session where the player acted', async () => {
  for (const switchWhileQueued of [true,false]) {
    let release;
    const waiting = new Promise(resolve=>{release=resolve;}), posted=[];
    const ctx = functionsFrom(game, '  async function api(', '  let messageTimer;', {
      raw:{session_id:'original',speed:1},queue:Promise.resolve(),model:{},pollRevision:0,latestRead:0,
      busy:false,subscribers(){},publish(){},tell(){},
      async fetch(url,options){
        if(options.method==='POST') {
          posted.push([url,JSON.parse(options.body).session_id]);
          if(posted.length===1) await waiting;
        }
        return {ok:true,json:async()=>null};
      }
    });
    const entered=ctx.setSpeed(2);
    await new Promise(resolve=>setImmediate(resolve));
    const queued=ctx.setSpeed(3);
    if(switchWhileQueued)ctx.raw={session_id:'replacement',speed:1};
    release();await Promise.all([entered,queued]);
    assert.deepEqual(posted,switchWhileQueued?[['/api/speed','original']]:[['/api/speed','original'],['/api/speed','original']]);
  }
});

test('first poll from an unseen old host cannot replace a state received during that poll', async () => {
  let release;
  const accepted=[];
  const context=functionsFrom(game,'  async function refresh()', '  function command(', {
    raw:null,busy:false,pollRevision:0,latestRead:0,model:{},subscribers(){},
    api:()=>new Promise(resolve=>{release=resolve;}),publish:packet=>accepted.push(packet.host_id)
  });
  const first=context.refresh();
  context.raw={host_id:'after-restart'};
  release({host_id:'before-restart'});await first;
  assert.deepEqual(accepted,[]);
  // A poll started after the current host was established can discover its successor.
  const after=context.refresh();
  release({host_id:'next-restart'});await after;
  assert.deepEqual(accepted,['next-restart']);
});

test('same-day revision refreshes the active agency and ignores stale session replies', async () => {
  let calls = 0;
  const id = 'central_general_office';
  const context = functionsFrom(game,'  async function getAgent(', '  const sub=', {
    raw:{session_id:'run',snapshot:{tick:0,revision:2}}, route:{kind:'agent',id},
    agentKey:'run/'+id+'/0/1', agentRequest:0, agentView:null, render(){},
    async api(){calls++;return {session_id:calls===2?'old':'run',tick:0,revision:2,visible_state:{active_decrees:[{id:'decree_001'}]}};}
  });
  await context.getAgent(id);
  assert.equal(calls,1);
  assert.equal(context.agentView.visible_state.active_decrees[0].id,'decree_001');
  await context.getAgent(id); assert.equal(calls,1);
  context.raw.snapshot.revision=3;
  await context.getAgent(id); assert.equal(calls,2);
  assert.equal(context.agentView.session_id,'run');
});

test('monthly audit coalesces requests, retries temporary failure and keeps successful original evidence', async () => {
  let ledgers=0, traces=0, displayed;
  const observation={period_index:1,source_id:'chronicle:month:1',complete:true};
  const context = functionsFrom(reports,'  function shouldRetryFiscalEvidence(', '  function syncMonthSelect(', {
    state:{sessionId:'run',evidenceCache:{},evidenceOpen:true,observedMonths:[observation]},evidenceRequests:new Map(),
    evidenceEl:{},targetEvidenceMonth:()=>1,renderEvidence:r=>{displayed=r;},
    async fetchJson(url){
      if(url.endsWith('/evidence')){
        if(++ledgers===1)throw Error('temporary');
        return {session_id:'run',available:true,entries:[{ledger_id:'ledger-1'}]};
      }
      traces++;return {session_id:'run',observations:[observation]};
    }
  });
  await Promise.all([context.loadEvidence(1),context.loadEvidence(1)]);
  assert.equal(displayed.available,false);
  await context.loadEvidence(1,true);
  assert.equal(displayed.entries[0].ledger_id,'ledger-1');
  assert.equal(displayed.observation.source_id,observation.source_id);
  await context.loadEvidence(1,true);
  assert.deepEqual([ledgers,traces],[2,2]);
});
