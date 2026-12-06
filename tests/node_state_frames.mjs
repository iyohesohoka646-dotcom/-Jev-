import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {createInterface} from 'node:readline';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {Game} from '../server/game.mjs';

// The child runs the actual HTTP host. Hooks control timing only; all state comes from Lua.
async function serveWithGate() {
  let release, held = false, heartbeat;
  const gate = new Promise(resolve => { release = resolve; });
  const reset = Game.prototype.reset;
  Game.prototype.reset = async function (...args) {
    const call = this.kernel.call.bind(this.kernel);
    this.kernel.call = async (method, ...values) => {
      if (!held && method === 'get_agent_view') {
        held = true;
        process.send('reset-held');
        await gate;
      }
      return call(method, ...values);
    };
    try { return await reset.apply(this, args); }
    finally { this.kernel.call = call; held = false; }
  };
  const interval = globalThis.setInterval;
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms === 15000) heartbeat = fn;
    return interval(fn, ms, ...args);
  };
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, ...args) {
    if (event === 'request' && held && args[0].url === '/api/stream') process.send('observer-arrived');
    return emit.call(this, event, ...args);
  };
  process.on('message', message => {
    if (message === 'release') release();
    if (message === 'heartbeat') heartbeat();
  });
  await import('../server/main.mjs');
}

function waitForMessage(child, expected) {
  return new Promise(resolve => {
    const onMessage = message => {
      if (message !== expected) return;
      child.off('message', onMessage);
      resolve();
    };
    child.on('message', onMessage);
  });
}

async function frames(url, signal) {
  const response = await fetch(url, {signal});
  assert.equal(response.status, 200);
  const lines = createInterface({input: Readable.fromWeb(response.body), crlfDelay: Infinity});
  const input = lines[Symbol.asyncIterator]();
  return async () => {
    for (;;) {
      const {done, value} = await input.next();
      assert.ok(!done, 'Unexpected end of event stream');
      if (value.startsWith('data: ')) return JSON.parse(value.slice(6));
    }
  };
}

if (process.argv[2] === '--serve') {
  await serveWithGate();
} else {
  test('heartbeat and a joining observer expose only committed reset frames', {timeout:20000}, async t => {
    const env = {...process.env, PATH:'', PORT:'0', DECISION_MODE:'local', PYTHON_BIN:'no-python-for-this-test'};
    delete env.LUA_BIN;
    const child = fork(fileURLToPath(import.meta.url), ['--serve'], {env, stdio:['ignore','pipe','pipe','ipc'], execArgv:[]});
    const controller = new AbortController();
    t.after(async () => {
      controller.abort();
      const exit = once(child, 'exit');
      child.kill('SIGKILL');
      await exit;
    });
    const [line] = await once(createInterface({input:child.stdout}),'line');
    const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const api = async (route, body) => {
      const response = await fetch(base+route, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
      assert.equal(response.status,200);
      return response.json();
    };
    const {session_id:sid} = await api('/api/state');
    await api('/api/pause',{paused:true,session_id:sid});
    const draft = await api('/api/decrees',{text:'促进就业',command_id:'old-order',session_id:sid});
    const read = await frames(base+'/api/stream',controller.signal);
    await read();
    await api('/api/speed',{speed:4,session_id:sid});
    let before;
    do { before = await read(); } while (before.speed !== 4);
    assert.ok(before.decrees.some(item=>item.id===draft.decree.id));
    const held = waitForMessage(child,'reset-held');
    const resetting = api('/api/reset',{command_id:'reset-once',session_id:sid});
    await held;
    child.send('heartbeat');
    const heartbeat = await read();
    // Release the reset before any failing assertion so fixture teardown cannot strand its request.
    const arrived = waitForMessage(child,'observer-arrived');
    const joining = frames(base+'/api/stream',controller.signal);
    await arrived;
    child.send('release');
    await resetting;
    const fresh = await read();
    const readJoined = await joining;
    const first = await readJoined();
    assert.equal(heartbeat.session_id, sid, 'Heartbeat leaked a new session before reset committed');
    assert.deepEqual(heartbeat, before);
    assert.notEqual(fresh.session_id, sid);
    assert.equal(fresh.speed,1);
    assert.deepEqual(fresh.decrees,[]);
    assert.deepEqual(first,fresh);
    assert.ok(fresh.host_id);
    assert.equal(fresh.host_id,before.host_id);
    assert.ok(fresh.state_sequence>before.state_sequence);
    await api('/api/speed',{speed:2,session_id:fresh.session_id});
    assert.equal((await readJoined()).speed, 2, 'Joining a stream should not enqueue a duplicate first frame');
  });
  test('a new game host gets a new identity', () => {
    const first = new Game(null), second = new Game(null);
    assert.ok(first.hostId);
    assert.notEqual(first.hostId,second.hostId);
  });
}
