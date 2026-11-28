/* The live workout through a scoped token (GET and POST /api/token/live, docs/API_TOKENS.md),
   against the real server.js in a child: a token that may change workouts counts as a watch to the
   page, reads the page's snapshot, queues events the page drains and acknowledges, and nothing
   else gets in: not a read-only token, not a discard, not another profile's mailbox. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
function mintSession(uid, sv = 0) {
  const payload = `${uid}:${Date.now() + 86400000}:${sv}:c`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}
const USERS = [
  { id: 'u_l_1', name: 'One', created: new Date().toISOString() },
  { id: 'u_l_2', name: 'Two', created: new Date().toISOString() }
];

async function startServer(t, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-live-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: USERS, creds: [], subs: [], invites: [] }));
  for (const u of USERS) fs.writeFileSync(path.join(dataDir, `state-${u.id}.json`), JSON.stringify({ _rev: 1, unit: 'kg', workouts: [], routines: [] }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost', ...env }
  });
  const h = { log: '', dataDir };
  child.stdout.on('data', d => h.log += d);
  child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  h.api = `http://127.0.0.1:${await boundPort(child, () => h.log)}`;
  h.call = async (method, p, { headers = {}, body } = {}) => {
    const r = await fetch(h.api + p, { method, headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
  };
  h.token = async (uid, scopes) => (await h.call('POST', '/api/tokens', { headers: page(uid), body: { name: 'Assistant', scopes } })).body.token;
  return h;
}
const page = (uid, sv) => ({ Cookie: `gymsid=${mintSession(uid, sv)}`, 'Sec-Fetch-Site': 'same-origin' });
const bearer = tok => ({ Authorization: 'Bearer ' + tok });
const SNAP = JSON.stringify({ v: 1, unit: 'kg', restSec: 90, ready: null, active: { id: 'w-live', name: 'Push', entries: [{ id: '0025', name: 'Bench Press', mode: 'reps', sets: [{ w: 60, r: 8, done: false }] }] } });
const tick = (id, over = {}) => ({ id, type: 'setDone', wid: 'w-live', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, at: Date.now(), ...over });

test('a token that may change workouts is a watch to the page: the snapshot goes up, the sets come down', async t => {
  const h = await startServer(t);
  // Nobody linked: the page is told so, and its snapshot is refused as before.
  let ev = await h.call('GET', '/api/watch/events', { headers: page('u_l_1') });
  assert.deepEqual(ev.body, { events: [], paired: 0, seen: 0 });
  assert.equal((await h.call('PUT', '/api/watch/snapshot', { headers: page('u_l_1'), body: { json: SNAP } })).status, 409);

  const tok = await h.token('u_l_1', { workouts: 'apply' });
  ev = await h.call('GET', '/api/watch/events', { headers: page('u_l_1') });
  assert.equal(ev.body.paired, 1);
  assert.equal(ev.body.assistant, 1);

  // Before the app has said anything there is no snapshot to read.
  let live = await h.call('GET', '/api/token/live', { headers: bearer(tok) });
  assert.equal(live.status, 200);
  assert.equal(live.body.json, null);
  assert.deepEqual(live.body.pending, []);
  assert.ok(live.body.polled > 0, 'the page looked a moment ago');
  assert.ok(live.body.now >= live.body.polled);

  assert.equal((await h.call('PUT', '/api/watch/snapshot', { headers: page('u_l_1'), body: { json: SNAP } })).status, 200);
  live = await h.call('GET', '/api/token/live', { headers: bearer(tok) });
  assert.equal(JSON.parse(live.body.json).active.id, 'w-live');
  assert.ok(live.body.at > 0);

  const post = await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [tick('as-1'), tick('as-2', { setIdx: 1 })] } });
  assert.equal(post.status, 200);
  assert.deepEqual(post.body.accepted, ['as-1', 'as-2']);
  assert.equal(post.body.pending.length, 2);

  // The page drains them in order, applies, acknowledges; then nothing waits.
  ev = await h.call('GET', '/api/watch/events', { headers: page('u_l_1') });
  assert.deepEqual(ev.body.events.map(e => e.id), ['as-1', 'as-2']);
  assert.equal(ev.body.events[1].setIdx, 1);
  assert.equal((await h.call('POST', '/api/watch/ack', { headers: page('u_l_1'), body: { ids: ['as-1', 'as-2'] } })).status, 200);
  live = await h.call('GET', '/api/token/live', { headers: bearer(tok) });
  assert.deepEqual(live.body.pending, []);

  // The same event sent again while it waits is queued once.
  await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [tick('as-3')] } });
  const again = await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [tick('as-3')] } });
  assert.deepEqual(again.body.accepted, ['as-3']);
  assert.equal(again.body.pending.length, 1);
});

test('what an assistant may send: a start, a set, a superset, a finish; never a discard or a watch\'s own', async t => {
  const h = await startServer(t);
  const tok = await h.token('u_l_1', { workouts: 'apply' });
  const r = await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [
    { id: 'a', type: 'start', wid: 'watch-as1', routineIds: [], at: Date.now() },
    tick('b', { wid: 'watch-as1' }),
    { id: 'c', type: 'superset', wid: 'watch-as1', exIds: ['0025', '0294'] },
    { id: 'd', type: 'discard', wid: 'watch-as1' },
    { id: 'e', type: 'weighIn', w: 70 },
    { id: 'f', type: 'watchStatus', health: 'on' },
    { id: 'g', type: 'finish', wid: 'watch-as1', at: Date.now() },
  ] } });
  // Refused for good is "taken" too (the sender may forget it); what waits is what counts.
  assert.deepEqual(r.body.pending.map(e => e.type), ['start', 'setDone', 'superset', 'finish']);
  assert.equal((await h.call('POST', '/api/token/live', { headers: bearer(tok), body: {} })).status, 400);
  assert.equal((await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [] } })).status, 400);
});

test('an undo and a swap: only for an app whose snapshot says it applies them, and only well formed', async t => {
  const h = await startServer(t);
  const tok = await h.token('u_l_1', { workouts: 'apply' });
  await h.call('GET', '/api/watch/events', { headers: page('u_l_1') });
  const undo = (id, over = {}) => ({ id, type: 'undo', wid: 'w-live', exId: '0025', entryIdx: 0, setIdx: 0, at: Date.now(), ...over });
  const swap = (id, over = {}) => ({ id, type: 'swap', wid: 'w-live', exId: '0025', entryIdx: 0, to: '0289', at: Date.now(), ...over });
  const push = async events => (await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events } })).body;

  // No snapshot yet, then one from an app before ASSIST_VERSION 2: refused for good (taken, never queued).
  let r = await push([undo('u0'), swap('s0')]);
  assert.deepEqual(r.accepted, ['u0', 's0']);
  assert.deepEqual(r.pending, []);
  const old = JSON.stringify({ ...JSON.parse(SNAP), assist: 1 });
  await h.call('PUT', '/api/watch/snapshot', { headers: page('u_l_1'), body: { json: old } });
  r = await push([undo('u1'), swap('s1'), tick('t1')]);
  assert.deepEqual(r.pending.map(e => e.id), ['t1']);

  // An app that applies them: queued, in order, beside the other types.
  const now = JSON.stringify({ ...JSON.parse(SNAP), assist: 2 });
  await h.call('PUT', '/api/watch/snapshot', { headers: page('u_l_1'), body: { json: now } });
  r = await push([undo('u2'), swap('s2'), { id: 'd2', type: 'discard', wid: 'w-live' }]);
  assert.deepEqual(r.pending.map(e => [e.id, e.type]), [['t1', 'setDone'], ['u2', 'undo'], ['s2', 'swap']]);

  // Malformed: no row, a row out of range, no exercise to swap to, the same one, no workout.
  r = await push([undo('m1', { setIdx: undefined }), undo('m2', { setIdx: 100 }), undo('m3', { wid: undefined }), swap('m4', { to: undefined }), swap('m5', { to: '0025' }), swap('m6', { exId: { x: 1 } })]);
  assert.deepEqual(r.accepted, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
  assert.deepEqual(r.pending.map(e => e.id), ['t1', 'u2', 's2']);
  // What the page drains is what was queued.
  const ev = await h.call('GET', '/api/watch/events', { headers: page('u_l_1') });
  assert.deepEqual(ev.body.events.map(e => e.type), ['setDone', 'undo', 'swap']);
  assert.equal(ev.body.events[2].to, '0289');
});

test('only a token that may change workouts, only its own profile, and only as a token', async t => {
  const h = await startServer(t);
  const reader = await h.token('u_l_1', { workouts: 'view', plans: 'apply', bodyweight: 'apply' });
  assert.equal((await h.call('GET', '/api/token/live', { headers: bearer(reader) })).status, 403);
  const refused = await h.call('POST', '/api/token/live', { headers: bearer(reader), body: { events: [tick('x')] } });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'scope');
  // A token that cannot log sets is no watch either.
  assert.equal((await h.call('GET', '/api/watch/events', { headers: page('u_l_1') })).body.paired, 0);

  assert.equal((await h.call('GET', '/api/token/live')).status, 401);
  assert.equal((await h.call('GET', '/api/token/live', { headers: page('u_l_1') })).status, 401, 'a session is not a token');
  assert.equal((await h.call('POST', '/api/token/live', { headers: page('u_l_1'), body: { events: [tick('x')] } })).status, 401);

  // Two profiles, two mailboxes.
  const one = await h.token('u_l_1', { workouts: 'apply' });
  const two = await h.token('u_l_2', { workouts: 'apply' });
  await h.call('GET', '/api/watch/events', { headers: page('u_l_1') });
  await h.call('PUT', '/api/watch/snapshot', { headers: page('u_l_1'), body: { json: SNAP } });
  await h.call('POST', '/api/token/live', { headers: bearer(one), body: { events: [tick('mine')] } });
  const other = await h.call('GET', '/api/token/live', { headers: bearer(two) });
  assert.equal(other.body.json, null);
  assert.deepEqual(other.body.pending, []);
  assert.deepEqual((await h.call('GET', '/api/watch/events', { headers: page('u_l_2') })).body.events, []);

  // Revoked: no watch any more, and the route is shut.
  await h.call('POST', '/api/tokens/revoke', { headers: page('u_l_1'), body: {} });
  assert.equal((await h.call('GET', '/api/watch/events', { headers: page('u_l_1') })).body.paired, 0);
  assert.equal((await h.call('GET', '/api/token/live', { headers: bearer(one) })).status, 401);
});

test('the hour\'s budget of sets is its own, and a full one says when to come back', async t => {
  const h = await startServer(t, { TOKEN_LIVE_PER_HOUR: '2' });
  const tok = await h.token('u_l_1', { workouts: 'apply' });
  for (const id of ['1', '2']) assert.equal((await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [tick(id)] } })).status, 200);
  const over = await h.call('POST', '/api/token/live', { headers: bearer(tok), body: { events: [tick('3')] } });
  assert.equal(over.status, 429);
  assert.ok(over.headers.get('retry-after'));
  // Reading is not spent by it.
  assert.equal((await h.call('GET', '/api/token/live', { headers: bearer(tok) })).status, 200);
});
