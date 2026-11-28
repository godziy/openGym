// The running workout and body data end to end: an official MCP client over http.js, the real
// api/server.js in a child process, and the page's side played by plain requests with a session
// (its snapshot up, its look into the mailbox, its acknowledgement), which is all the page does
// there. What the page then does with the events is frontend/src/lib/watch-sync*.test.js.
// Needs api/'s dependencies, like http.e2e.test.js.
import { describe, test, expect, beforeAll, afterAll, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'api')
const HAVE_API = fs.existsSync(path.join(API, 'node_modules', '@simplewebauthn', 'server'))
if (!HAVE_API && process.env.CI) throw new Error('api/node_modules is missing: run `npm ci` in api/ before the MCP tests in CI')

const SECRET = crypto.randomBytes(32).toString('hex')
const A = 'u_live_a', B = 'u_live_b'
const cookie = uid => {
  const payload = `${uid}:${Date.now() + 86400000}:0:c`
  return 'gymsid=' + payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url')
}
const DOC = () => ({
  unit: 'kg', restSec: 120, routines: [{ id: 'r1', name: 'Push', ex: [{ id: '0025', sets: 2, reps: 8, weight: 60, mode: 'reps' }], _ts: 1000 }], week: {},
  workouts: [], exWeights: {}, customEx: [], bodyweight: [{ d: '2026-10-13', w: 80, t: 1000 }], measurements: [], customMeasurements: [],
  _rev: 5, _wid: 'w-seed', _ts: 1000,
})
const row = (w, r) => ({ w, r, sec: null, done: false, warmup: false })
const SNAP = active => JSON.stringify({
  v: 1, unit: 'kg', restSec: 120, assist: 1, now: Date.now(),
  ready: { today: null, others: [{ routineIds: ['r1'], name: 'Push', entries: [{ id: '0025', name: 'Barbell Bench Press', mode: 'reps', sets: [row(60, 8), row(60, 8)] }] }] },
  active,
})

let child, dataDir, apiBase, mcp, mcpUrl, log = ''
const stored = uid => JSON.parse(fs.readFileSync(path.join(dataDir, `state-${uid}.json`), 'utf8'))
const page = async (uid, method, p, body) => {
  const r = await fetch(apiBase + p, { method, headers: { Cookie: cookie(uid), 'Sec-Fetch-Site': 'same-origin', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
  return r.json()
}
const makeToken = async (uid, scopes) => (await page(uid, 'POST', '/api/tokens', { name: 'Assistant', scopes })).token
async function connect(token) {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
  return client
}
const call = async (client, name, args = {}) => {
  const r = await client.callTool({ name, arguments: args })
  const text = r.content[0].text
  return r.isError ? { error: text } : JSON.parse(text)
}

describe.skipIf(!HAVE_API)('the running workout and body data over MCP', () => {
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-mcp-live-'))
    fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 })
    fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: [A, B].map(id => ({ id, name: id, created: new Date().toISOString() })), creds: [], subs: [], invites: [] }))
    for (const u of [A, B]) fs.writeFileSync(path.join(dataDir, `state-${u}.json`), JSON.stringify(DOC()))
    child = spawn(process.execPath, ['server.js'], {
      cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost', MCP: 'on' },
    })
    child.stderr.on('data', d => { log += d })
    const port = await new Promise((resolve, reject) => {
      const give = setTimeout(() => reject(new Error('server never announced a port:\n' + log)), 20000)
      child.stdout.on('data', d => { log += d; const m = /gym-api on :(\d+)/.exec(log); if (m) { clearTimeout(give); resolve(+m[1]) } })
      child.once('exit', code => { clearTimeout(give); reject(new Error(`server exited (${code}):\n${log}`)) })
    })
    apiBase = `http://127.0.0.1:${port}`
    delete process.env.OPENGYM_DATA
    // The page here never looks by itself, so nothing is waited for.
    process.env.OPENGYM_LIVE_WAIT_MS = '0'
    const { createMcpHandler } = await import('../src/http.js')
    const handle = createMcpHandler({ apiUrl: apiBase, allowedOrigins: [] })
    mcp = http.createServer((req, res) => handle(req, res))
    await new Promise(r => mcp.listen(0, '127.0.0.1', r))
    mcpUrl = `http://127.0.0.1:${mcp.address().port}/mcp`
  }, 30000)
  afterAll(() => { delete process.env.OPENGYM_LIVE_WAIT_MS; child?.kill('SIGKILL'); mcp?.close(); fs.rmSync(dataDir, { recursive: true, force: true }) })

  test('a token that may change workouts is offered the live tools, and logs into the session the page reported', async () => {
    const token = await makeToken(A, { workouts: 'apply' })
    const client = await connect(token)
    const names = (await client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['get_current_session', 'log_sets', 'start_session', 'finish_session', 'log_workout']))
    expect(names).not.toContain('log_body')

    // Before the app has opened: nothing to see, nothing sent.
    expect(await call(client, 'get_current_session')).toMatchObject({ running: null, connected: false })
    expect(await call(client, 'log_sets', { exercises: [{ exercise: 'bench press', sets: [{ reps: 8 }] }] })).toMatchObject({ logged: false, connected: false })

    // The app opens: it learns it has an assistant, and leaves its snapshot.
    expect((await page(A, 'GET', '/api/watch/events'))).toMatchObject({ paired: 1, assistant: 1, events: [] })
    await page(A, 'PUT', '/api/watch/snapshot', { json: SNAP({ id: 'w-live', name: 'Push', start: Date.now() - 60000, unit: 'kg', cur: 0, entries: [{ id: '0025', name: 'Barbell Bench Press', mode: 'reps', sets: [row(60, 8), row(60, 8)] }] }) })
    const seen = await call(client, 'get_current_session')
    expect(seen).toMatchObject({ running: true, name: 'Push', app: 'open now' })
    expect(seen.exercises[0]).toMatchObject({ name: 'Barbell Bench Press', open: 2 })

    const r = await call(client, 'log_sets', { exercises: [
      { exercise: 'bench', superset: 'A', sets: [{ reps: 8, weight: 62.5 }] },
      { exercise: 'dumbbell curl', superset: 'A', sets: [{ weight: 12, left: { reps: 12 }, right: { reps: 10 } }] },
    ] })
    expect(r.logged).toBe(true)
    expect(r.exercises.map(e => [e.name, e.added_to_session, e.superset])).toEqual([['Barbell Bench Press', undefined, 'A'], ['dumbbell biceps curl', true, 'A']])

    // What the page finds when it looks: the ticks in order, then the pairing.
    const box = await page(A, 'GET', '/api/watch/events')
    expect(box.events.map(e => [e.type, e.exId, e.entryIdx, e.setIdx, e.side, e.w, e.r])).toEqual([
      ['setDone', '0025', 0, 0, undefined, 62.5, 8],
      ['setDone', '0294', 1, 0, 'L', 12, 12],
      ['setDone', '0294', 1, 0, 'R', 12, 10],
      ['superset', undefined, undefined, undefined, undefined, undefined, undefined],
    ])
    expect(box.events[3].exIds).toEqual(['0025', '0294'])
    expect(box.events[1].perSide).toBe(true)
    expect(box.events.slice(0, 3).map(e => e.restEnd)).toEqual([0, 0, undefined])

    // Until the page has taken them they are laid over its snapshot: the next set is the next row.
    const laid = await call(client, 'get_current_session')
    expect(laid.waiting_for_app).toBe(4)
    expect(laid.exercises[0].sets.map(s => s.done)).toEqual([true, false])
    await call(client, 'log_sets', { exercises: [{ exercise: 'bench', sets: [{ reps: 7, weight: 62.5 }] }] })
    const two = await page(A, 'GET', '/api/watch/events')
    expect(two.events[4]).toMatchObject({ exId: '0025', setIdx: 1, r: 7 })

    // The page applies and acknowledges: nothing waits, and the document was never touched.
    await page(A, 'POST', '/api/watch/ack', { ids: two.events.map(e => e.id) })
    expect((await call(client, 'get_current_session')).waiting_for_app).toBeUndefined()
    expect(stored(A)._rev).toBe(5)
    expect(stored(A).workouts).toEqual([])
    await client.close()
  })

  test('nothing running: a routine is started by name, and the sets go into the session it begins', async () => {
    const token = await makeToken(B, { workouts: 'apply', plans: 'view' })
    const client = await connect(token)
    await page(B, 'GET', '/api/watch/events')
    await page(B, 'PUT', '/api/watch/snapshot', { json: SNAP(null) })
    expect(await call(client, 'get_current_session')).toMatchObject({ running: false, other_routines: [{ name: 'Push', routine_ids: ['r1'] }] })
    const started = await call(client, 'start_session', { routine: 'push' })
    expect(started).toMatchObject({ started: true, name: 'Push' })
    const r = await call(client, 'log_sets', { exercises: [{ exercise: 'bench press', sets: [{ reps: 8 }] }] })
    expect(r).toMatchObject({ logged: true, workout: 'Push' })
    expect(r.started_session).toBeUndefined()
    const box = await page(B, 'GET', '/api/watch/events')
    expect(box.events.map(e => e.type)).toEqual(['start', 'setDone'])
    expect(box.events[0].routineIds).toEqual(['r1'])
    expect(box.events[1]).toMatchObject({ wid: box.events[0].wid, exId: '0025', entryIdx: 0, setIdx: 0, r: 8 })
    expect('w' in box.events[1]).toBe(false)
    expect(await call(client, 'finish_session', { confirm: true })).toMatchObject({ finished: true, sets_done: 1 })
    expect((await page(B, 'GET', '/api/watch/events')).events[2]).toMatchObject({ type: 'finish', wid: box.events[0].wid })
    await client.close()
  })

  test('undo_last_set and swap_exercise: queued for an app that applies them, refused in words for one that does not', async () => {
    const client = await connect(await makeToken(A, { workouts: 'apply' }))
    const names = (await client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['undo_last_set', 'swap_exercise']))
    await page(A, 'GET', '/api/watch/events')
    const entries = () => [
      { id: '0025', name: 'Barbell Bench Press', mode: 'reps', sets: [{ ...row(60, 8), done: true, at: Date.now() - 5000, sid: 'b1' }, row(60, 8)] },
      { id: '0294', name: 'Dumbbell Biceps Curl', mode: 'reps', sets: [row(12, 12), row(12, 12)] },
    ]
    const running = { id: 'w-undo', name: 'Push', start: Date.now() - 60000, unit: 'kg', cur: 0, entries: entries() }

    // An app from before ASSIST_VERSION 2: nothing is queued, and the answer says to update.
    await page(A, 'PUT', '/api/watch/snapshot', { json: SNAP(running) })
    expect(await call(client, 'undo_last_set')).toMatchObject({ undone: false, update_app: true })
    expect(await call(client, 'swap_exercise', { from: 'curls', to: 'hammer curl' })).toMatchObject({ swapped: false, update_app: true })
    expect((await page(A, 'GET', '/api/watch/events')).events).toEqual([])

    // An app that applies them.
    await page(A, 'PUT', '/api/watch/snapshot', { json: JSON.stringify({ ...JSON.parse(SNAP(running)), assist: 2 }) })
    const undone = await call(client, 'undo_last_set')
    expect(undone).toMatchObject({ undone: true, exercise: { id: '0025', name: 'Barbell Bench Press' }, set: 1, was: { reps: 8, weight: 60, unit: 'kg' } })
    expect(await call(client, 'undo_last_set')).toMatchObject({ undone: false, duplicate: true })
    const swapped = await call(client, 'swap_exercise', { from: 'curls', to: '0289' })
    expect(swapped).toMatchObject({ swapped: true, placed: 'in_place', from: { id: '0294' }, to: { id: '0289', sets_moved: 2, last_weight: null } })
    const box = await page(A, 'GET', '/api/watch/events')
    expect(box.events.map(e => [e.type, e.wid, e.exId, e.entryIdx, e.setIdx, e.sid, e.to])).toEqual([
      ['undo', 'w-undo', '0025', 0, 0, 'b1', undefined],
      ['swap', 'w-undo', '0294', 1, undefined, undefined, '0289'],
    ])
    // Until the app takes them they are laid over its snapshot.
    const laid = await call(client, 'get_current_session')
    expect(laid.exercises.map(e => [e.id, e.done, e.open])).toEqual([['0025', 0, 2], ['0289', 0, 2]])
    await page(A, 'POST', '/api/watch/ack', { ids: box.events.map(e => e.id) })
    expect(stored(A).workouts).toEqual([])
    await client.close()
  })

  test('a token without Change directly for workouts gets none of it', async () => {
    const client = await connect(await makeToken(A, { workouts: 'view', plans: 'apply' }))
    const names = (await client.listTools()).tools.map(t => t.name)
    for (const n of ['get_current_session', 'log_sets', 'start_session', 'finish_session', 'undo_last_set', 'swap_exercise', 'log_body']) expect(names).not.toContain(n)
    await client.close()
  })

  test('log_body: a scale report into the weigh-ins and the measurements, read back, and only what the token may change', async () => {
    const client = await connect(await makeToken(A, { bodyweight: 'apply', measurements: 'apply' }))
    const report = {
      date: '2026-10-20', time: '07:10', weight: 72.4, measurements: { bodyFat: 18.2, waist: 82 },
      custom: [{ name: 'Skeletal muscle mass', value: 34.1, unit: 'kg' }, { name: 'Visceral fat level', value: 6, unit: 'none' }],
      note: 'InBody at the gym',
    }
    const dry = await call(client, 'log_body', { ...report, dry_run: true })
    expect(dry).toMatchObject({ logged: false, dry_run: true, would_log: { date: '2026-10-20', weight: { value: 72.4, unit: 'kg', time: '07:10' }, new_fields: ['Skeletal muscle mass', 'Visceral fat level'] } })
    expect(stored(A)._rev).toBe(5)
    const r = await call(client, 'log_body', report)
    expect(r).toMatchObject({ logged: true, date: '2026-10-20', revision: 6 })
    const S = stored(A)
    expect(S.bodyweight.map(b => [b.d, b.w])).toEqual([['2026-10-13', 80], ['2026-10-20', 72.4]])
    expect(S.measurements[0]).toMatchObject({ d: '2026-10-20', bodyFat: 18.2, waist: 82, note: 'InBody at the gym' })
    expect(S.customMeasurements.map(c => [c.name, c.unit])).toEqual([['Skeletal muscle mass', 'kg'], ['Visceral fat level', 'none']])
    // everything else of the profile as it was
    expect(S.routines[0].name).toBe('Push')
    expect(S.workouts).toEqual([])

    const back = await call(client, 'get_body_measurements')
    expect(back.fields.yours).toEqual([{ name: 'Skeletal muscle mass', unit: 'kg' }, { name: 'Visceral fat level', unit: 'none' }])
    expect(back.entries).toEqual([{ date: '2026-10-20', waist: 82, bodyFat: 18.2, yours: [{ name: 'Skeletal muscle mass', value: 34.1, unit: 'kg' }, { name: 'Visceral fat level', value: 6, unit: 'none' }], note: 'InBody at the gym' }])
    expect((await call(client, 'get_bodyweight')).latest).toMatchObject({ date: '2026-10-20', weight: 72.4 })

    // A problem saves nothing and names the fields there are.
    const bad = await call(client, 'log_body', { date: '2026-10-21', custom: [{ name: 'Bone mass', value: 3.1 }] })
    expect(bad.logged).toBe(false)
    expect(bad.fields.yours.map(f => f.name)).toContain('Skeletal muscle mass')
    expect(stored(A)._rev).toBe(6)
    await client.close()

    const weightOnly = await connect(await makeToken(B, { bodyweight: 'apply', measurements: 'view' }))
    expect((await call(weightOnly, 'log_body', { date: '2026-10-20', weight: 81 })).logged).toBe(true)
    const refused = await call(weightOnly, 'log_body', { date: '2026-10-20', measurements: { bodyFat: 20 } })
    expect(refused.error).toMatch(/ESCOPE.*Body measurements/)
    expect(stored(B).measurements).toEqual([])
    await weightOnly.close()
  })

  test('import_inbody_csv: the device\'s file into the profile, once, and read back with what changed', async () => {
    const head = 'Date,Measurement device.,Weight(kg),Skeletal Muscle Mass(kg),Soft Lean Mass(kg),Body Fat Mass(kg),BMI(kg/m²),Percent Body Fat(%),InBody Score,Right Arm Lean Mass(kg),Left Arm Lean Mass(kg),Trunk Lean Mass(kg),Right Leg Lean Mass(kg),Left leg Lean Mass(kg),Total Body Water(L),Protein(kg),Mineral(kg)'
    const older = '20260105183000,270,71.5,29.2,-,16.3,23.6,22.8,74.0,3.00,2.95,23.6,8.30,8.35,40.4,11.0,3.80'
    const newer = '20260310071500,270,70.0,30.0,-,14.0,23.1,20.0,78.0,3.10,3.00,24.0,8.50,8.40,41.0,11.2,3.80'
    const client = await connect(await makeToken(A, { bodyweight: 'apply', measurements: 'apply' }))
    const names = (await client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['import_inbody_csv', 'get_body_composition']))
    const before = stored(A)._rev

    const dry = await call(client, 'import_inbody_csv', { csv: [head, older].join('\n'), dry_run: true })
    expect(dry).toMatchObject({ imported: false, dry_run: true, would_file: [{ date: '2026-01-05', time: '18:30' }] })
    expect(stored(A)._rev).toBe(before)

    const first = await call(client, 'import_inbody_csv', { csv: [head, older].join('\n') })
    expect(first).toMatchObject({ imported: true, added: 1, dates: ['2026-01-05'], scans_on_file: 1, revision: before + 1 })
    // The whole history again with one new row: only the new row lands.
    const second = await call(client, 'import_inbody_csv', { csv: [head, newer, older].join('\n') })
    expect(second).toMatchObject({ imported: true, added: 1, already_there: 1, dates: ['2026-03-10'], scans_on_file: 2 })
    expect(second.latest).toMatchObject({ date: '2026-03-10', time: '07:15', since: '2026-01-05', skeletal_muscle_mass_kg: 30, body_fat_mass_kg: 14, inbody_score: 78, right_arm_lean_kg: 3.1 })
    expect(second.latest.change).toMatchObject({ weight_kg: -1.5, skeletal_muscle_mass_kg: 0.8, body_fat_mass_kg: -2.3 })
    expect(second.latest.summary).toMatch(/muscle 0.8 kg \(better\), fat -2.3 kg \(better\)/)
    // And a third time: nothing to do, nothing saved.
    const again = await call(client, 'import_inbody_csv', { csv: [head, newer, older].join('\n') })
    expect(again).toMatchObject({ imported: false, added: 0, already_there: 2 })
    expect(stored(A)._rev).toBe(before + 2)

    const S = stored(A)
    expect(S.measurements.find(e => e.d === '2026-03-10').scan).toMatchObject({ src: 'inbody', at: '07:15', v: { smm: 30, min: 3.8 } })
    expect(S.measurements.find(e => e.d === '2026-10-20')).toMatchObject({ bodyFat: 18.2, waist: 82 })
    expect(S.bodyweight.map(b => [b.d, b.w])).toEqual([['2026-01-05', 71.5], ['2026-03-10', 70], ['2026-10-13', 80], ['2026-10-20', 72.4]])

    const back = await call(client, 'get_body_composition')
    expect(back.count).toBe(2)
    expect(back.scans.map(s => s.date)).toEqual(['2026-03-10', '2026-01-05'])
    expect(back.scans[0].fat_free_mass_kg).toBe(56)
    expect(back.scans[0].left_right).toEqual({ arms: 'right +0.1 kg (3.3%)', legs: 'right +0.1 kg (1.2%)' })
    expect(back.scans[1].change).toBeUndefined()

    const notInbody = await call(client, 'import_inbody_csv', { csv: 'date,weight\n2026-03-10,70\n' })
    expect(notInbody.imported).toBe(false)
    expect(notInbody.problems[0]).toMatch(/not an InBody export/)
    await client.close()

    const viewer = await connect(await makeToken(B, { bodyweight: 'apply', measurements: 'view' }))
    const refused = await call(viewer, 'import_inbody_csv', { csv: [head, older].join('\n') })
    expect(refused.error).toMatch(/ESCOPE.*Body measurements/)
    expect((await call(viewer, 'get_body_composition')).count).toBe(0)
    await viewer.close()
  })

  test('goals, the weekly review and the two contexts, through the token the connector holds, and only what it may change', async () => {
    const client = await connect(await makeToken(A, { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', notes: 'view' }))
    const names = (await client.listTools()).tools.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['set_goal', 'get_goals', 'clear_goal', 'get_week_context', 'save_weekly_review', 'get_weekly_review', 'get_training_context']))
    expect((await client.listPrompts()).prompts.map(p => p.name)).toEqual(['plan_today', 'whats_next', 'make_today_lighter', 'workout_done', 'weekly_review'])
    const before = stored(A)._rev
    const localIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
    const by = localIso(new Date(Date.now() + 100 * 86400000))

    // A weight goal is the app's goal line: the same number get_bodyweight reads.
    const set = await call(client, 'set_goal', { metric: 'weight', target: 70, by, note: 'for the summer' })
    expect(set).toMatchObject({ saved: true, revision: before + 1, goal: { metric: 'weight', target: 70, unit: 'kg', by, now: { value: 72.4, date: '2026-10-20', from: 'weigh-in' }, start: { value: 72.4 } } })
    expect(stored(A).targetW).toBe(70)
    expect(stored(A).bodyGoals.weight).toMatchObject({ target: 70, by, note: 'for the summer' })
    expect((await call(client, 'get_bodyweight')).goal).toBe(70)
    const fat = await call(client, 'set_goal', { metric: 'body_fat_percent', target: 15 })
    expect(fat.goal).toMatchObject({ now: { value: 20, date: '2026-03-10', from: 'scan' }, to_go: -5, verdict: 'no deadline' })
    expect(fat.goal.stale).toMatch(/^The latest scan is \d+ days old\.$/)
    expect((await call(client, 'get_goals')).goals.map(g => g.metric)).toEqual(['weight', 'body_fat_percent'])
    expect(await call(client, 'clear_goal', { metric: 'weight' })).toMatchObject({ cleared: true, revision: before + 3 })
    expect(stored(A).targetW).toBeNull()
    expect((await call(client, 'get_bodyweight')).goal).toBeNull()
    expect((await call(client, 'get_goals')).goals.map(g => g.metric)).toEqual(['body_fat_percent'])

    // The weekly review: the context, a review saved, read back, saved over.
    const week = await call(client, 'get_week_context', { week: 'this' })
    expect(week.week.start <= localIso(new Date())).toBe(true)
    expect(week.goals.map(g => g.metric)).toEqual(['body_fat_percent'])
    expect(JSON.stringify(week).length).toBeLessThan(3000)
    const saved = await call(client, 'save_weekly_review', { headline: 'A quiet week.', changed: ['No sessions logged'], next: ['Two sessions'] })
    expect(saved).toMatchObject({ saved: true, replaced: false, review: { week: week.week.start, by: 'claude', headline: 'A quiet week.' } })
    expect(stored(A).weekReviews[week.week.start]).toMatchObject({ headline: 'A quiet week.', changed: ['No sessions logged'] })
    expect((await call(client, 'save_weekly_review', { headline: 'Looked again.', changed: ['Nothing new'], next: ['Two sessions'] })).replaced).toBe(true)
    expect(await call(client, 'get_weekly_review')).toMatchObject({ review: { week: week.week.start, headline: 'Looked again.' }, weeks: [week.week.start] })
    expect((await call(client, 'get_week_context')).saved_review.headline).toBe('Looked again.')
    const tooLong = await call(client, 'save_weekly_review', { headline: 'x'.repeat(141), changed: ['a'], next: ['b'] })
    expect(tooLong).toMatchObject({ saved: false, problems: [{ field: 'headline' }] })

    // Planning today: the context only reads.
    const rev = stored(A)._rev
    const plan = await call(client, 'get_training_context', { minutes: 90 })
    expect(plan).toMatchObject({ time_budget_min: 90, today: { date: expect.any(String) } })
    expect(plan.goals).toEqual([expect.stringMatching(/^Body fat 20%, goal 15%: no deadline \(doing -0\.31\)\. The latest scan is \d+ days old\. Estimated today, not measured: [\d.]+% give or take [\d.]+, from the 2026-03-10 scan\.$/)])
    expect(JSON.stringify(plan).length).toBeLessThan(4000)
    expect(stored(A)._rev).toBe(rev)
    const prompt = await client.getPrompt({ name: 'plan_today', arguments: { minutes: '90' } })
    expect(prompt.messages[0].content.text).toMatch(/get_training_context with minutes: 90/)
    await client.close()

    // A token with body weight only at "Change directly": a weight goal yes, body fat refused in words,
    // and with workouts at "See" no review is offered to save.
    const narrow = await connect(await makeToken(B, { workouts: 'view', bodyweight: 'apply', measurements: 'view' }))
    const offered = (await narrow.listTools()).tools.map(t => t.name)
    expect(offered).toEqual(expect.arrayContaining(['set_goal', 'get_goals', 'get_week_context', 'get_weekly_review', 'get_training_context']))
    expect(offered).not.toContain('save_weekly_review')
    expect((await narrow.listPrompts()).prompts.map(p => p.name)).toEqual(['plan_today', 'whats_next', 'make_today_lighter'])
    const revB = stored(B)._rev
    const refused = await call(narrow, 'set_goal', { metric: 'body_fat_percent', target: 15 })
    expect(refused.error).toMatch(/^ESCOPE: this connection may not change Body measurements: reconnect the assistant/)
    expect(stored(B)._rev).toBe(revB)
    expect(await call(narrow, 'set_goal', { metric: 'weight', target: 78 })).toMatchObject({ saved: true })
    expect(stored(B).targetW).toBe(78)
    await narrow.close()
  })

  test('after_workout_sweep: the estimate between scans, read only, never written', async () => {
    // A Saturday morning, pinned for the MCP side (the api keeps its own clock).
    vi.useFakeTimers({ now: new Date('2026-11-28T09:00:00').getTime(), toFake: ['Date'] })
    try {
      const client = await connect(await makeToken(A, { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', notes: 'view' }))
      expect((await client.listTools()).tools.map(t => t.name)).toContain('after_workout_sweep')
      expect((await client.listPrompts()).prompts.map(p => p.name)).toContain('workout_done')
      const before = stored(A)
      const r = await call(client, 'after_workout_sweep')
      expect(r.date).toBe('2026-11-28')
      expect(r.estimate.from_scan).toMatchObject({ date: '2026-03-10', weight: 70, fat: 14 })
      expect(r.estimate.today.fat.kind).toBe('estimate')
      expect(r.estimate.today.fat.range).toBeGreaterThan(0)
      // The weigh-in of 20 October corrects it; the estimate is not a weigh-in of its own.
      expect(r.estimate.working.weight.find(s => s.step === 'weigh-in')).toMatchObject({ date: '2026-10-20', weight: 72.4 })
      expect(r.estimate.about).toMatch(/never log it/)
      const pbf = r.goals.find(g => g.metric === 'body_fat_percent')
      expect(pbf).toMatchObject({ now: { value: 20, date: '2026-03-10' }, estimate_today: { kind: 'estimate', from_scan: '2026-03-10' } })
      expect(r.week.week.start).toBe('2026-11-23')
      expect(typeof r.review_saved_this_week).toBe('boolean')
      // Nothing was written: not the revision, not the weigh-ins, not the scans.
      expect(stored(A)).toEqual(before)
      const goals = await call(client, 'get_goals')
      expect(goals.about_estimates).toMatch(/not a measurement/)
      await client.close()
    } finally { vi.useRealTimers() }
  })
})
