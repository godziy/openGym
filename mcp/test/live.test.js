// The running workout (src/live.js) against a stand-in for the api's mailbox: a node:http server
// that answers /api/token/live the way api/server.js does, with a page that can be made to pick
// up what waits. Which row a set goes to is decided by the pure half (projectSession, planSets);
// what the real server and the real app do with the events is api/test/server-token-live.test.js
// and frontend/src/lib/watch-sync.assistant.test.js.
import { describe, test, expect, beforeEach, afterEach } from 'vitest'
import http from 'node:http'
import { projectSession, resolveLive, planSets, lastDone, getCurrentSession, logSets, startSession, finishSession, undoLastSet, swapExercise } from '../src/live.js'
import { _seedStateForTests } from '../src/state.js'
import { toolAllowed } from '../src/server.js'

const TOKEN = 'ogt_' + 'a'.repeat(43)
const row = (w, r, over = {}) => ({ w, r, sec: null, done: false, warmup: false, ...over })
const SNAP = (over = {}) => ({
  v: 1, unit: 'kg', restSec: 90, assist: 1, now: Date.now(),
  ready: {
    today: { routineIds: ['r1'], name: 'Push', entries: [{ id: '0025', name: 'Barbell Bench Press', mode: 'reps', sets: [row(60, 8), row(60, 8)] }] },
    others: [{ routineIds: ['r2'], name: 'Pull day', entries: [{ id: '0027', name: 'Barbell Bent Over Row', mode: 'reps', sets: [row(50, 10)] }] }],
  },
  active: {
    id: 'w-1', name: 'Push', start: 1761000000000, unit: 'kg', cur: 0,
    entries: [
      { id: '0289', name: 'Dumbbell Bench Press', mode: 'reps', sets: [row(20, 10, { warmup: true, sid: 's0' }), row(30, 8, { sid: 's1' }), row(30, 8, { sid: 's2' })] },
      { id: '0294', name: 'Dumbbell Biceps Curl', mode: 'reps', sets: [row(12, 12)] },
      { id: '0336', name: 'Dumbbell Lunge', mode: 'reps', perSide: true, sets: [{ w: 20, r: 20, done: false, sides: { L: { w: 20, r: 10, done: false }, R: { w: 20, r: 10, done: false } } }] },
    ],
  },
  ...over,
})
const S0 = () => ({ unit: 'kg', customEx: [], routines: [{ id: 'r1', name: 'Push' }, { id: 'r2', name: 'Pull day' }, { id: 'r9', name: 'Leg day' }] })
const active = snap => projectSession(snap, []).active
const plan = (exercises, { snap = SNAP(), pending = [], S = S0(), ...opts } = {}) => {
  const p = projectSession(snap, pending)
  return { ...planSets(S, p.active, exercises, { assist: p.assist, at: 1000, speedUnit: 'kmh', ...opts }), session: p.active }
}

describe('the session as it will be once the app has applied what waits', () => {
  test('the snapshot as it is, with its supersets, sides and what the app can start', () => {
    const p = projectSession(SNAP(), [])
    expect(p.assist).toBe(1)
    expect(p.active.entries.map(e => e.id)).toEqual(['0289', '0294', '0336'])
    expect(p.active.entries[2].perSide).toBe(true)
    expect(p.active.entries[0].sets[0]).toMatchObject({ warmup: true, sid: 's0', done: false })
    expect(p.ready.today.name).toBe('Push')
    expect(projectSession({ v: 1, unit: 'lb', active: null, ready: null }, []).active).toBe(null)
    expect(projectSession(null, []).active).toBe(null)
  })
  test('a set that waits is done already; a set past the last row and a new exercise are there', () => {
    const p = projectSession(SNAP(), [
      { id: 'a', type: 'setDone', wid: 'w-1', exId: '0289', entryIdx: 0, setIdx: 1, w: 32, r: 8 },
      { id: 'b', type: 'setDone', wid: 'w-1', exId: '0294', entryIdx: 1, setIdx: 2, w: 12, r: 10 },
      { id: 'c', type: 'setDone', wid: 'w-1', exId: '0043', entryIdx: 3, setIdx: 0, w: 100, r: 5 },
      { id: 'd', type: 'setDone', wid: 'another', exId: '0289', entryIdx: 0, setIdx: 2, w: 1, r: 1 },
    ])
    const [bench, curl, , squat] = p.active.entries
    expect(bench.sets[1]).toMatchObject({ done: true, w: 32, r: 8 })
    expect(bench.sets[2].done).toBe(false)
    expect(curl.sets).toHaveLength(3)
    expect(curl.sets[1].done).toBe(false)
    expect(squat).toMatchObject({ id: '0043', fresh: true })
  })
  test('one side that waits leaves the other open', () => {
    const p = projectSession(SNAP(), [{ id: 'a', type: 'setDone', wid: 'w-1', exId: '0336', entryIdx: 2, setIdx: 0, side: 'L', w: 20, r: 10 }])
    const set = p.active.entries[2].sets[0]
    expect(set.sides.L.done).toBe(true)
    expect(set.sides.R.done).toBe(false)
    expect(set.done).toBe(false)
  })
  test('a start that waits is the session, with the routine\'s rows when it starts one; a finish ends it', () => {
    const idle = SNAP({ active: null })
    const p = projectSession(idle, [{ id: 's', type: 'start', wid: 'watch-as-1', routineIds: ['r1'], at: 5 }, { id: 't', type: 'setDone', wid: 'watch-as-1', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8 }])
    expect(p.active).toMatchObject({ id: 'watch-as-1', name: 'Push', starting: true })
    expect(p.active.entries[0].sets.map(r => r.done)).toEqual([true, false])
    expect(projectSession(idle, [{ id: 's', type: 'start', wid: 'watch-as-2', routineIds: [], at: 5 }]).active).toMatchObject({ name: 'Freestyle', entries: [] })
    expect(projectSession(SNAP(), [{ id: 'f', type: 'finish', wid: 'w-1' }]).active).toBe(null)
    // a start while another runs waits for that one: nothing changes here
    expect(projectSession(SNAP(), [{ id: 's', type: 'start', wid: 'watch-as-3', routineIds: [] }]).active.id).toBe('w-1')
  })
})

describe('which exercise is meant', () => {
  test('one in the session wins over the library\'s default', () => {
    const A = active(SNAP())
    expect(resolveLive(S0(), A, 'bench press')).toMatchObject({ id: '0289', inSession: true })
    expect(resolveLive(S0(), A, 'Dumbbell Biceps Curl')).toMatchObject({ id: '0294', inSession: true })
    expect(resolveLive(S0(), A, 'curls')).toMatchObject({ id: '0294', inSession: true })
    expect(resolveLive(S0(), A, '0336')).toMatchObject({ id: '0336', inSession: true })
  })
  test('one that is not in it comes from the library, and a name nobody can place is a question', () => {
    const A = active(SNAP())
    expect(resolveLive(S0(), A, 'squat')).toMatchObject({ id: '0043', inSession: false })
    expect(resolveLive(S0(), A, 'flurble press').problem).toBeTruthy()
    expect(resolveLive(S0(), A, '').problem).toBeTruthy()
    // two in the session that both fit: asked, with the two
    const two = active(SNAP())
    two.entries.push({ id: '0025', name: 'Barbell Bench Press', mode: 'reps', sets: [] })
    expect(resolveLive(S0(), two, 'bench').candidates.map(c => c.id).sort()).toEqual(['0025', '0289'])
  })
})

describe('described sets as the events the app applies', () => {
  test('the next open work row, by its id, then a new row after the last', () => {
    const r = plan([{ exercise: 'bench press', sets: [{ reps: 8, weight: 32 }, { reps: 7, weight: 32 }, { reps: 6, weight: 32 }] }])
    expect(r.problems).toBeUndefined()
    expect(r.events.map(e => [e.entryIdx, e.setIdx, e.sid, e.w, e.r])).toEqual([[0, 1, 's1', 32, 8], [0, 2, 's2', 32, 7], [0, 3, undefined, 32, 6]])
    expect(r.events.every(e => e.type === 'setDone' && e.wid === 'w-1' && e.exId === '0289' && e.at === 1000)).toBe(true)
    expect(r.logged[0]).toMatchObject({ id: '0289', name: 'Dumbbell Bench Press', you_said: 'bench press', sets_open: 1 })
    expect(r.logged[0].sets.map(s => s.set)).toEqual([2, 3, 4])
  })
  test('a warm-up ticks the warm-up row; with none left it is a question', () => {
    const r = plan([{ exercise: '0289', sets: [{ reps: 10, weight: 20, warmup: true }] }])
    expect(r.events[0]).toMatchObject({ setIdx: 0, sid: 's0' })
    expect(plan([{ exercise: '0294', sets: [{ reps: 10, warmup: true }] }]).problems[0].problem).toMatch(/warm-up/)
  })
  test('no weight said: the row keeps the one the app has', () => {
    const r = plan([{ exercise: 'curls', sets: [{ reps: 12 }] }])
    expect(r.events[0]).toMatchObject({ setIdx: 0, r: 12 })
    expect('w' in r.events[0]).toBe(false)
  })
  test('no weight said and none on the row: "another set" is at the weight of the set before it', () => {
    // a new row after the last, and a planned row the app left empty
    const r = plan([{ exercise: 'curls', sets: [{ reps: 12, weight: 14 }, { reps: 10 }] }])
    expect(r.events.map(e => [e.setIdx, e.w, e.r])).toEqual([[0, 14, 12], [1, 14, 10]])
    expect(r.logged[0].sets[1]).toEqual({ set: 2, reps: 10, weight_as_last_set: 14, unit: 'kg' })
    const snap = SNAP()
    snap.active.entries[1].sets = [{ ...row(12, 12), done: true }, row(0, 10)]
    expect(plan([{ exercise: 'curls', sets: [{ reps: 9 }] }], { snap }).events[0]).toMatchObject({ setIdx: 1, w: 12, r: 9 })
    // across two calls: what waits is the set before it
    const first = plan([{ exercise: 'squat', sets: [{ reps: 5, weight: 100 }] }])
    const next = plan([{ exercise: 'squat', sets: [{ reps: 5 }] }], { pending: first.events.map((e, i) => ({ ...e, id: 'p' + i })) })
    expect(next.events[0]).toMatchObject({ setIdx: 1, w: 100 })
    // a bodyweight exercise has no load to carry, and a per-side set carries each side's own
    expect('w' in plan([{ exercise: 'squat', sets: [{ reps: 20 }] }]).events[0]).toBe(false)
    const sides = plan([{ exercise: 'curls', sets: [{ left: { reps: 12, weight: 14 }, right: { reps: 12, weight: 12 } }, { left: { reps: 10 }, right: { reps: 10 } }] }])
    expect(sides.events.map(e => [e.setIdx, e.side, e.w])).toEqual([[0, 'L', 14], [0, 'R', 12], [1, 'L', 14], [1, 'R', 12]])
  })
  test('an exercise that is not in the session goes in at the end, its sets from the first row', () => {
    const r = plan([{ exercise: 'squat', sets: [{ reps: 5, weight: 100 }, { reps: 5, weight: 100 }] }])
    expect(r.events.map(e => [e.exId, e.entryIdx, e.setIdx])).toEqual([['0043', 3, 0], ['0043', 3, 1]])
    expect(r.logged[0].added_to_session).toBe(true)
    expect(r.session.entries).toHaveLength(4)
  })
  test('what waits is laid under it: the same set said twice goes to two rows', () => {
    const first = plan([{ exercise: 'bench press', sets: [{ reps: 8, weight: 30 }] }])
    const second = plan([{ exercise: 'bench press', sets: [{ reps: 8, weight: 30 }] }], { pending: first.events.map((e, i) => ({ ...e, id: 'x' + i })) })
    expect([first.events[0].setIdx, second.events[0].setIdx]).toEqual([1, 2])
  })
  test('pounds said to a kg profile are converted, and an exercise in its own unit gets that unit', () => {
    expect(plan([{ exercise: 'curls', sets: [{ reps: 10, weight: 44 }] }], { unit: 'lb' }).events[0].w).toBe(20)
    const snap = SNAP()
    snap.active.entries[1].unit = 'lb'
    expect(plan([{ exercise: 'curls', sets: [{ reps: 10, weight: 20 }] }], { snap }).events[0].w).toBe(44.1)
    expect(plan([{ exercise: 'curls', sets: [{ reps: 10, weight: 45 }] }], { snap, unit: 'lb' }).events[0].w).toBe(45)
  })
  test('a hold is seconds; reps and seconds together, or neither, is a question', () => {
    expect(plan([{ exercise: 'squat', sets: [{ seconds: 45 }] }]).events[0]).toMatchObject({ sec: 45 })
    expect(plan([{ exercise: 'squat', sets: [{ reps: 5, seconds: 45 }] }]).problems[0].problem).toMatch(/one of them/)
    expect(plan([{ exercise: 'squat', sets: [{ weight: 50 }] }]).problems[0].problem).toMatch(/one of them/)
    expect(plan([{ exercise: 'squat', sets: [{ reps: 5, rir: 2, rpe: 8 }] }]).problems[0].problem).toMatch(/not both/)
  })

  test('per side, on an exercise that is per side: each side its own tick of the same row', () => {
    const r = plan([{ exercise: 'lunge', sets: [{ weight: 20, left: { reps: 10 }, right: { reps: 8, weight: 17.5 } }] }])
    expect(r.events.map(e => [e.setIdx, e.side, e.w, e.r, e.perSide])).toEqual([[0, 'L', 20, 10, undefined], [0, 'R', 17.5, 8, undefined]])
    expect(r.logged[0].sets[0]).toEqual({ set: 1, left: { reps: 10, weight: 20 }, right: { reps: 8, weight: 17.5 } })
    // the second such set has no row left: a new one
    const again = plan([{ exercise: 'lunge', sets: [{ left: { reps: 10 }, right: { reps: 10 } }, { left: { reps: 9 }, right: { reps: 9 } }] }])
    expect(again.events.map(e => e.setIdx)).toEqual([0, 0, 1, 1])
  })
  test('one number for a per-side row is both sides', () => {
    const r = plan([{ exercise: 'lunge', sets: [{ reps: 10, weight: 20 }] }])
    expect(r.events.map(e => [e.side, e.r])).toEqual([['L', 10], ['R', 10]])
  })
  test('per side, on a plain exercise: the app is asked to make the row per side, when it can', () => {
    const r = plan([{ exercise: 'curls', sets: [{ weight: 12, left: { reps: 12 }, right: { reps: 10 } }] }])
    expect(r.events.map(e => [e.side, e.perSide, e.r])).toEqual([['L', true, 12], ['R', true, 10]])
    const old = SNAP(); delete old.assist
    expect(plan([{ exercise: 'curls', sets: [{ left: { reps: 12 }, right: { reps: 10 } }] }], { snap: old }).problems[0].problem).toMatch(/per side/)
    // an app from before still takes sides of an exercise that is per side already
    expect(plan([{ exercise: 'lunge', sets: [{ left: { reps: 10 }, right: { reps: 10 } }] }], { snap: old }).events).toHaveLength(2)
  })

  test('cardio: minutes and a speed in km/h, a distance instead, the grade; only an app that knows it', () => {
    const r = plan([{ exercise: 'treadmill', sets: [{ minutes: 20, speed: 3.5, incline: 7 }] }], { speedUnit: 'mph' })
    expect(r.events[0]).toMatchObject({ exId: '3666', entryIdx: 3, setIdx: 0, min: 20, incline: 7 })
    expect(r.events[0].speed).toBeCloseTo(5.63, 2)
    expect(plan([{ exercise: 'treadmill', sets: [{ minutes: 30, distance: 5 }] }]).events[0]).toMatchObject({ km: 5, speed: 10 })
    expect(plan([{ exercise: 'treadmill', sets: [{ minutes: 30, reps: 5 }] }]).problems[0].problem).toMatch(/cardio/)
    expect(plan([{ exercise: 'squat', sets: [{ minutes: 30 }] }]).problems[0].problem).toMatch(/cardio/)
    const old = SNAP(); delete old.assist
    expect(plan([{ exercise: 'treadmill', sets: [{ minutes: 20 }] }], { snap: old }).problems[0].problem).toMatch(/version of the app/)
  })

  test('a superset: neighbours are paired after their sets; apart, or in an older app, it is said and the sets stay', () => {
    const turns = [{ exercise: 'bench press', superset: 'A', sets: [{ reps: 8 }] }, { exercise: 'curls', superset: 'A', sets: [{ reps: 12 }] }]
    const r = plan(turns)
    expect(r.events.map(e => e.type)).toEqual(['setDone', 'setDone', 'superset'])
    expect(r.events[2]).toMatchObject({ wid: 'w-1', exIds: ['0289', '0294'] })
    expect(r.logged.map(e => e.superset)).toEqual(['A', 'A'])
    expect(r.notes).toEqual([])
    // two new exercises said together are neighbours at the end
    const fresh = plan([{ exercise: 'squat', superset: 'B', sets: [{ reps: 5 }] }, { exercise: 'pushdown', superset: 'B', sets: [{ reps: 15 }] }])
    expect(fresh.events[2]).toMatchObject({ type: 'superset', exIds: ['0043', '0241'] })
    const apart = plan([{ exercise: 'bench press', superset: 'A', sets: [{ reps: 8 }] }, { exercise: 'lunge', superset: 'A', sets: [{ reps: 10 }] }])
    expect(apart.events.some(e => e.type === 'superset')).toBe(false)
    expect(apart.notes[0]).toMatch(/not next to each other/)
    const old = SNAP(); delete old.assist
    const before = plan(turns, { snap: old })
    expect(before.events.map(e => e.type)).toEqual(['setDone', 'setDone'])
    expect(before.notes[0]).toMatch(/cannot pair/)
    // already one superset in the app: nothing to send
    const paired = SNAP(); paired.active.entries[0].group = 'sg-0-1'; paired.active.entries[1].group = 'sg-0-1'
    expect(plan(turns, { snap: paired }).events.some(e => e.type === 'superset')).toBe(false)
  })
  test('every problem at once, and then nothing is sent', () => {
    const r = plan([{ exercise: 'flurble press', sets: [{ reps: 5 }] }, { exercise: 'curls', sets: [{ reps: 0 }] }, { exercise: 'squat', sets: [] }])
    expect(r.problems.map(p => p.field)).toEqual(['exercises[0].exercise', 'exercises[1].sets[0]', 'exercises[2].sets'])
    expect(r.events).toBeUndefined()
  })
})

/* ---------- the tools, over a mailbox ---------- */

let api
function mailbox({ snap = SNAP(), page = 'open', token = TOKEN } = {}) {
  const s = { json: snap ? JSON.stringify(snap) : null, pending: [], posts: [], gets: 0, takes: false }
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.headers.authorization !== 'Bearer ' + token) return send(401, { error: 'token not accepted' })
    if (req.url !== '/api/token/live') return send(404, { error: 'not found' })
    const now = Date.now()
    const polled = page === 'open' ? now - 1000 : page === 'away' ? now - 600000 : 0
    const view = () => ({ json: s.json, at: now - 5000, pending: s.pending, polled, now })
    if (req.method === 'GET') {
      s.gets++
      // The page picks up what waits between two looks of ours (and sends its snapshot after).
      if (s.takes && s.gets > 1) { s.pending = []; if (s.after) s.json = JSON.stringify(s.after) }
      return send(200, view())
    }
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    s.posts.push(body.events)
    const accepted = []
    for (const ev of body.events) { accepted.push(ev.id); if (s.refuse?.includes(ev.type)) continue; if (!s.pending.some(e => e.id === ev.id)) s.pending.push(ev) }
    send(200, { accepted, ...view() })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    s.server = server
    s.env = { OPENGYM_URL: `http://127.0.0.1:${server.address().port}`, OPENGYM_TOKEN: token }
    resolve(s)
  }))
}
afterEach(() => api?.server.close())
beforeEach(() => _seedStateForTests(S0()))
const fast = { waitMs: 0 }
const sent = () => api.posts.flat()

describe('get_current_session', () => {
  test('the session on the phone, set by set, with what waits laid over it', async () => {
    api = await mailbox()
    api.pending.push({ id: 'x', type: 'setDone', wid: 'w-1', exId: '0289', entryIdx: 0, setIdx: 1, w: 32, r: 8 })
    const r = await getCurrentSession.handler({}, { env: api.env })
    expect(r).toMatchObject({ running: true, name: 'Push', unit: 'kg', app: 'open now', waiting_for_app: 1 })
    expect(r.exercises[0]).toMatchObject({ id: '0289', name: 'Dumbbell Bench Press', done: 1, open: 2 })
    expect(r.exercises[0].sets[1]).toEqual({ set: 2, done: true, reps: 8, weight: 32 })
    expect(r.exercises[2]).toMatchObject({ per_side: true })
    expect(r.exercises[2].sets[0].left).toEqual({ reps: 10, weight: 20, done: false })
  })
  test('nothing running: what the app can start', async () => {
    api = await mailbox({ snap: SNAP({ active: null }), page: 'away' })
    const r = await getCurrentSession.handler({}, { env: api.env })
    expect(r.running).toBe(false)
    expect(r.today_plan).toMatchObject({ name: 'Push', routine_ids: ['r1'] })
    expect(r.other_routines).toEqual([{ name: 'Pull day', routine_ids: ['r2'] }])
    expect(r.app).toMatch(/last looked 600 s ago/)
  })
  test('an app that never reported in: said, with what to do', async () => {
    api = await mailbox({ snap: null, page: 'never' })
    const r = await getCurrentSession.handler({}, { env: api.env })
    expect(r).toMatchObject({ running: null, connected: false })
    expect(r.message).toMatch(/open the openGym app/)
  })
  test('a paired session cannot reach it, and says what can', async () => {
    api = await mailbox({ token: 'tok.session-value' })
    await expect(getCurrentSession.handler({}, { env: api.env })).rejects.toMatchObject({ code: 'ENOCONFIG' })
  })
})

describe('log_sets', () => {
  test('sets go into the running session: one rest after the last, ids of their own', async () => {
    api = await mailbox()
    const r = await logSets.handler({ exercises: [{ exercise: 'bench press', sets: [{ reps: 8, weight: 32 }, { reps: 8, weight: 32 }] }] }, { env: api.env, ...fast })
    expect(r).toMatchObject({ logged: true, workout: 'Push', in_app: false })
    expect(r.started_session).toBeUndefined()
    expect(r.exercises[0].sets).toHaveLength(2)
    const ev = sent()
    expect(ev.map(e => [e.type, e.wid, e.setIdx, e.restEnd])).toEqual([['setDone', 'w-1', 1, 0], ['setDone', 'w-1', 2, undefined]])
    expect(new Set(ev.map(e => e.id)).size).toBe(2)
    expect(ev.every(e => /^as-[0-9a-f]{12}-[0-9a-z]+-\d$/.test(e.id) && e.id.length <= 80)).toBe(true)
    expect(r.when).toMatch(/open and takes it/)
  })
  test('the app took it while we looked: said so', async () => {
    api = await mailbox()
    api.takes = true
    const r = await logSets.handler({ exercises: [{ exercise: 'curls', sets: [{ reps: 12 }] }] }, { env: api.env, waitMs: 3000, sleep: async () => {} })
    expect(r.in_app).toBe(true)
    expect(r.when).toMatch(/in the running workout in the app now/)
  })
  test('the phone asleep: it waits, and the answer says when it shows', async () => {
    api = await mailbox({ page: 'away' })
    const r = await logSets.handler({ exercises: [{ exercise: 'curls', sets: [{ reps: 12 }] }] }, { env: api.env, waitMs: 3000, sleep: async () => { throw new Error('not waited for') } })
    expect(r.in_app).toBe(false)
    expect(r.when).toMatch(/the moment openGym is in front/)
  })
  test('the same call seconds later is a retry; allow_repeat, or the next set, is not', async () => {
    api = await mailbox()
    const curls = { exercises: [{ exercise: 'curls', sets: [{ reps: 12, weight: 12 }] }] }
    expect((await logSets.handler(curls, { env: api.env, ...fast })).logged).toBe(true)
    const again = await logSets.handler(curls, { env: api.env, ...fast })
    expect(again).toMatchObject({ logged: false, duplicate: true })
    expect(api.posts).toHaveLength(1)
    const more = await logSets.handler({ ...curls, allow_repeat: true }, { env: api.env, ...fast })
    expect(more.logged).toBe(true)
    // laid over what waits: the second one is the next row, not the same one again
    expect(sent().map(e => e.setIdx)).toEqual([0, 1])
  })
  test('nothing running and a session planned today: asked first, then started as said', async () => {
    api = await mailbox({ snap: SNAP({ active: null }) })
    const bench = { exercises: [{ exercise: 'bench press', sets: [{ reps: 8, weight: 62.5 }] }] }
    const ask = await logSets.handler(bench, { env: api.env, ...fast })
    expect(ask).toMatchObject({ logged: false, no_session: true, today_plan: { name: 'Push' } })
    expect(api.posts).toHaveLength(0)
    const r = await logSets.handler({ ...bench, if_no_session: 'today' }, { env: api.env, ...fast })
    expect(r).toMatchObject({ logged: true, started_session: 'Push', workout: 'Push' })
    const [start, tick] = sent()
    expect(start).toMatchObject({ type: 'start', routineIds: ['r1'] })
    expect(start.wid).toMatch(/^watch-as-[0-9a-f]{12}$/)
    // into the routine's own first row, in the session the start begins
    expect(tick).toMatchObject({ type: 'setDone', wid: start.wid, exId: '0025', entryIdx: 0, setIdx: 0, w: 62.5, r: 8 })
    // and the next call goes on in that session while the app has not opened it yet
    const next = await logSets.handler({ exercises: [{ exercise: 'bench press', sets: [{ reps: 7, weight: 62.5 }] }] }, { env: api.env, ...fast })
    expect(next.started_session).toBeUndefined()
    expect(sent()[2]).toMatchObject({ wid: start.wid, setIdx: 1 })
  })
  test('nothing running and nothing planned: a freestyle session by itself', async () => {
    api = await mailbox({ snap: SNAP({ active: null, ready: { today: null, others: [] } }) })
    const r = await logSets.handler({ exercises: [{ exercise: 'squat', sets: [{ reps: 5, weight: 100 }] }] }, { env: api.env, ...fast })
    expect(r).toMatchObject({ logged: true, started_session: 'Freestyle' })
    expect(sent().map(e => e.type)).toEqual(['start', 'setDone'])
    expect(sent()[0].routineIds).toEqual([])
    const none = await logSets.handler({ exercises: [{ exercise: 'squat', sets: [{ reps: 5 }] }], if_no_session: 'today' }, { env: api.env, ...fast })
    expect(none.logged).toBe(true)   // the freestyle session started above is running by now
  })
  test('problems, an app that never reported in, and a server that drops a type: nothing half done', async () => {
    api = await mailbox()
    const bad = await logSets.handler({ exercises: [{ exercise: 'flurble press', sets: [{ reps: 5 }] }] }, { env: api.env, ...fast })
    expect(bad.logged).toBe(false)
    expect(bad.problems).toHaveLength(1)
    expect(api.posts).toHaveLength(0)
    api.refuse = ['superset']
    await expect(logSets.handler({ exercises: [{ exercise: 'bench press', superset: 'A', sets: [{ reps: 8 }] }, { exercise: 'curls', superset: 'A', sets: [{ reps: 12 }] }] }, { env: api.env, ...fast })).rejects.toMatchObject({ code: 'EAPI' })
    api.server.close()
    api = await mailbox({ snap: null, page: 'never' })
    const r = await logSets.handler({ exercises: [{ exercise: 'curls', sets: [{ reps: 12 }] }] }, { env: api.env, ...fast })
    expect(r).toMatchObject({ logged: false, connected: false })
    expect(api.posts).toHaveLength(0)
  })
})

describe('start_session and finish_session', () => {
  test('today\'s plan, a routine by its name, or freestyle; never over a running one', async () => {
    api = await mailbox({ snap: SNAP({ active: null }) })
    expect(await startSession.handler({ routine: 'today' }, { env: api.env, ...fast })).toMatchObject({ started: true, name: 'Push', exercises: ['Barbell Bench Press'] })
    expect(sent()[0]).toMatchObject({ type: 'start', routineIds: ['r1'] })
    // one is on its way now: a second start is refused, and the answer shows it
    const twice = await startSession.handler({}, { env: api.env, ...fast })
    expect(twice).toMatchObject({ started: false, already_running: true, starting: true })
    api.server.close()
    api = await mailbox({ snap: SNAP({ active: null }) })
    expect((await startSession.handler({ routine: 'pull' }, { env: api.env, ...fast })).name).toBe('Pull day')
    api.server.close()
    api = await mailbox({ snap: SNAP({ active: null }) })
    // a routine the app did not list as ready, by the profile's own list
    expect(await startSession.handler({ routine: 'Leg day' }, { env: api.env, ...fast })).toMatchObject({ started: true, name: 'Leg day' })
    expect(sent()[0].routineIds).toEqual(['r9'])
    api.server.close()
    api = await mailbox({ snap: SNAP({ active: null }) })
    const unknown = await startSession.handler({ routine: 'yoga' }, { env: api.env, ...fast })
    expect(unknown).toMatchObject({ started: false, problem: 'no routine matches' })
    expect(unknown.routines.map(r => r.name)).toEqual(['Push', 'Pull day', 'Leg day'])
    expect((await startSession.handler({}, { env: api.env, ...fast })).name).toBe('Freestyle')
    expect(sent()[0].routineIds).toEqual([])
  })
  test('finish needs the user\'s yes and something done', async () => {
    api = await mailbox()
    expect((await finishSession.handler({ confirm: false }, { env: api.env, ...fast })).finished).toBe(false)
    expect((await finishSession.handler({ confirm: true }, { env: api.env, ...fast })).message).toMatch(/no set done/)
    await logSets.handler({ exercises: [{ exercise: 'curls', sets: [{ reps: 12 }] }] }, { env: api.env, ...fast })
    const r = await finishSession.handler({ confirm: true }, { env: api.env, ...fast })
    expect(r).toMatchObject({ finished: true, workout: 'Push', sets_done: 1 })
    // and what comes next: the sweep, the review, a few lines to the user
    expect(r.next).toMatch(/^Call after_workout_sweep once, save a refreshed weekly review/)
    expect(sent()[1]).toMatchObject({ type: 'finish', wid: 'w-1' })
    expect((await finishSession.handler({ confirm: true }, { env: api.env, ...fast })).finished).toBe(false)
  })
})

/* ---------- undo and swap ---------- */

const V2 = (over = {}) => SNAP({ assist: 2, ...over })
const done = (w, r, at, over = {}) => row(w, r, { done: true, at, ...over })

describe('the last set done, and an undo or a swap that waits', () => {
  test('what waits is newer than the snapshot; in the snapshot, the latest tick; ties to the later row', () => {
    const snap = V2()
    snap.active.entries[0].sets[1] = done(30, 8, 3000, { sid: 's1' })
    // ticked first, its numbers edited later: `tickAt` is the tick
    snap.active.entries[1].sets[0] = done(12, 12, 9000, { tickAt: 2000 })
    let A = active(snap)
    expect(lastDone(A)).toMatchObject({ entryIdx: 0, setIdx: 1 })
    expect(lastDone(A, '0294')).toMatchObject({ entryIdx: 1, setIdx: 0 })
    expect(lastDone(A, '0336')).toBe(null)
    // a set that waits, with an older clock than the phone's, is still the last one
    A = projectSession(snap, [{ id: 'p', type: 'setDone', wid: 'w-1', exId: '0294', entryIdx: 1, setIdx: 1, w: 12, r: 10, at: 1 }]).active
    expect(lastDone(A)).toMatchObject({ entryIdx: 1, setIdx: 1 })
    // a side done counts; no tick at all is oldest
    const sides = V2()
    sides.active.entries[2].sets[0].sides.L.done = true
    expect(lastDone(active(sides))).toMatchObject({ entryIdx: 2, setIdx: 0 })
    expect(lastDone(active(V2()))).toBe(null)
  })
  test('an undo that waits leaves the row open with its numbers; by its id, or by its place', () => {
    const snap = V2()
    snap.active.entries[0].sets[1] = done(30, 8, 3000, { sid: 's1' })
    snap.active.entries[1].sets[0] = done(12, 12, 2000)
    const p = projectSession(snap, [
      { id: 'u1', type: 'undo', wid: 'w-1', exId: '0289', entryIdx: 0, setIdx: 1, sid: 's1' },
      { id: 'u2', type: 'undo', wid: 'w-1', exId: '0294', entryIdx: 1, setIdx: 0 },
      { id: 'u3', type: 'undo', wid: 'another', exId: '0294', entryIdx: 1, setIdx: 0 },
    ])
    expect(p.active.entries[0].sets[1]).toMatchObject({ done: false, w: 30, r: 8 })
    expect(p.active.entries[1].sets[0]).toMatchObject({ done: false, w: 12, r: 12 })
    expect(lastDone(p.active)).toBe(null)
    // and the next set goes into the row it left open
    expect(planSets(S0(), p.active, [{ exercise: 'bench press', sets: [{ reps: 8 }] }], { assist: 2, at: 1 }).events[0]).toMatchObject({ setIdx: 1, sid: 's1' })
  })
  test('a swap that waits: in place when nothing of it is done, else after it and its superset, on its own', () => {
    const fresh = projectSession(V2(), [{ id: 's', type: 'swap', wid: 'w-1', exId: '0294', entryIdx: 1, to: '0241' }]).active
    expect(fresh.entries.map(e => e.id)).toEqual(['0289', '0241', '0336'])
    expect(fresh.entries[1]).toMatchObject({ swapping: true })
    expect(fresh.entries[1].sets).toHaveLength(1)
    const snap = V2()
    snap.active.entries[0].sets[1] = done(30, 8, 3000)
    snap.active.entries[0].group = 'g'; snap.active.entries[1].group = 'g'
    const under = projectSession(snap, [{ id: 's', type: 'swap', wid: 'w-1', exId: '0289', entryIdx: 0, to: '0025' }]).active
    expect(under.entries.map(e => [e.id, e.group])).toEqual([['0289', 'g'], ['0294', 'g'], ['0025', null], ['0336', null]])
    expect(under.entries[0].sets.map(r => r.done)).toEqual([true])
    // the open warm-up does not count: one work set was left
    expect(under.entries[2].sets).toHaveLength(1)
    // logging into it before the app has built it is a question, not a guess
    expect(planSets(S0(), under, [{ exercise: '0025', sets: [{ reps: 8 }] }], { assist: 2 }).problems[0].problem).toMatch(/swapped into the workout/)
  })
})

describe('undo_last_set', () => {
  test('the last set un-ticked: named, what stays on screen said, once', async () => {
    const snap = V2()
    snap.active.entries[0].sets[1] = done(30, 8, 3000, { sid: 's1' })
    snap.active.entries[1].sets[0] = done(12, 12, 2000)
    api = await mailbox({ snap })
    const r = await undoLastSet.handler({}, { env: api.env, ...fast })
    expect(r).toMatchObject({ undone: true, workout: 'Push', exercise: { id: '0289', name: 'Dumbbell Bench Press' }, set: 2, was: { reps: 8, weight: 30, unit: 'kg' }, in_app: false })
    expect(r.message).toBe('Set 2 of Dumbbell Bench Press (8 reps at 30 kg) is un-ticked.')
    expect(r.left_on_screen).toMatch(/stays in the workout as an open set/)
    expect(sent()).toEqual([expect.objectContaining({ type: 'undo', wid: 'w-1', exId: '0289', entryIdx: 0, setIdx: 1, sid: 's1' })])
    expect(sent()[0].id).toMatch(/^as-[0-9a-f]{12}-[0-9a-z]+-0$/)
    // the same call again: a retry, nothing more un-ticked
    expect(await undoLastSet.handler({}, { env: api.env, ...fast })).toMatchObject({ undone: false, duplicate: true })
    expect(api.posts).toHaveLength(1)
    // asked for: the one before it
    const more = await undoLastSet.handler({ allow_repeat: true }, { env: api.env, ...fast })
    expect(more).toMatchObject({ undone: true, exercise: { id: '0294' }, set: 1 })
  })
  test('of one exercise; a per-side set, both its sides; a set that had not reached the app', async () => {
    const snap = V2()
    snap.active.entries[0].sets[1] = done(30, 8, 9000)
    snap.active.entries[2].sets[0] = { w: 20, r: 18, done: true, at: 1000, sides: { L: { w: 20, r: 10, done: true }, R: { w: 17.5, r: 8, done: true } } }
    api = await mailbox({ snap })
    const lunge = await undoLastSet.handler({ exercise: 'lunges' }, { env: api.env, ...fast })
    expect(lunge).toMatchObject({ undone: true, exercise: { id: '0336' }, set: 1, was: { left: { reps: 10, weight: 20 }, right: { reps: 8, weight: 17.5 } } })
    expect(lunge.message).toMatch(/left 10 reps at 20 kg, right 8 reps at 17.5 kg/)
    expect(sent()[0]).toMatchObject({ exId: '0336', entryIdx: 2, setIdx: 0 })
    expect(sent()[0].side).toBeUndefined()
    api.server.close()
    api = await mailbox({ snap: V2() })
    await logSets.handler({ exercises: [{ exercise: 'curls', sets: [{ reps: 12, weight: 12 }] }] }, { env: api.env, ...fast })
    const r = await undoLastSet.handler({}, { env: api.env, ...fast })
    expect(r).toMatchObject({ undone: true, exercise: { id: '0294' }, set: 1 })
    expect(r.note).toMatch(/had not reached the app/)
    expect(sent().map(e => e.type)).toEqual(['setDone', 'undo'])
  })
  test('nothing done, nothing running, an exercise not in it, an older app: said in words, nothing sent', async () => {
    api = await mailbox({ snap: V2() })
    expect((await undoLastSet.handler({}, { env: api.env, ...fast })).message).toMatch(/No set is done yet/)
    expect((await undoLastSet.handler({ exercise: 'curls' }, { env: api.env, ...fast })).message).toMatch(/No set of Dumbbell Biceps Curl is done yet/)
    expect((await undoLastSet.handler({ exercise: 'squat' }, { env: api.env, ...fast })).message).toMatch(/not in the running workout/)
    expect((await undoLastSet.handler({ exercise: 'flurble press' }, { env: api.env, ...fast })).problem).toBeTruthy()
    api.server.close()
    api = await mailbox({ snap: V2({ active: null }) })
    expect((await undoLastSet.handler({}, { env: api.env, ...fast })).message).toMatch(/No workout is running/)
    api.server.close()
    const old = SNAP()
    old.active.entries[0].sets[1] = done(30, 8, 3000)
    api = await mailbox({ snap: old })
    const r = await undoLastSet.handler({}, { env: api.env, ...fast })
    expect(r).toMatchObject({ undone: false, update_app: true })
    expect(r.message).toMatch(/needs to update openGym/)
    api.server.close()
    api = await mailbox({ snap: null, page: 'never' })
    expect(await undoLastSet.handler({}, { env: api.env, ...fast })).toMatchObject({ undone: false, connected: false })
    expect(api.posts).toHaveLength(0)
  })
})

describe('swap_exercise', () => {
  test('not started: the new one in its place, at the weight last used on it; once', async () => {
    _seedStateForTests({ ...S0(), workouts: [{ id: 'o', d: '2026-10-01', entries: [{ id: '0241', sets: [{ w: 25, r: 12, done: true }, { w: 27.5, r: 10, done: true }] }] }] })
    api = await mailbox({ snap: V2() })
    const r = await swapExercise.handler({ from: 'curls', to: 'cable triceps pushdown' }, { env: api.env, ...fast })
    expect(r).toMatchObject({ swapped: true, workout: 'Push', placed: 'in_place', from: { id: '0294', done_sets_kept: 0, you_said: 'curls' }, to: { id: '0241', sets_moved: 1, last_weight: 27.5, unit: 'kg' }, in_app: false })
    expect(r.message).toBe('cable triceps pushdown (v-bar) takes the place of Dumbbell Biceps Curl, with its 1 open set. Its sets start from the weight the user last used on it, 27.5 kg.')
    expect(sent()).toEqual([expect.objectContaining({ type: 'swap', wid: 'w-1', exId: '0294', entryIdx: 1, to: '0241' })])
    expect(await swapExercise.handler({ from: 'curls', to: 'cable triceps pushdown' }, { env: api.env, ...fast })).toMatchObject({ swapped: false, duplicate: true })
    expect(api.posts).toHaveLength(1)
  })
  test('under way, in a superset: its done sets stay, the open ones go after it; what the app built is read back', async () => {
    const snap = V2()
    snap.active.entries[0].sets[1] = done(30, 8, 3000)
    snap.active.entries[0].group = 'g'; snap.active.entries[1].group = 'g'
    const after = V2()
    after.active.entries = [
      { ...snap.active.entries[0], sets: [snap.active.entries[0].sets[1]] }, snap.active.entries[1],
      { id: '0025', name: 'Barbell Bench Press', mode: 'reps', sets: [row(40, 5, { warmup: true }), row(60, 8)] }, snap.active.entries[2],
    ]
    api = await mailbox({ snap })
    api.takes = true; api.after = after
    const r = await swapExercise.handler({ from: 'dumbbell bench', to: 'barbell bench press' }, { env: api.env, waitMs: 3000, sleep: async () => {} })
    expect(r).toMatchObject({ swapped: true, placed: 'after', superset: 'left', from: { id: '0289', done_sets_kept: 1 }, to: { id: '0025', sets_moved: 1, open_sets: [{ reps: 8, weight: 60, unit: 'kg' }] }, in_app: true })
    expect(r.message).toBe('Dumbbell Bench Press keeps its 1 done set, and barbell bench press goes in right after it, after its superset, on its own with the 1 open set. In the app its open sets are: 8 reps at 60 kg.')
    expect(r.when).toBe('It is swapped in the app now.')
  })
  test('what cannot be swapped is said, with nothing sent', async () => {
    _seedStateForTests({ ...S0(), customEx: [{ id: 'c-fly', n: 'Garage Fly', bp: 'chest' }] })
    const snap = V2()
    snap.active.entries[1].sets[0] = done(12, 12, 2000)
    api = await mailbox({ snap })
    const say = async (from, to) => swapExercise.handler({ from, to }, { env: api.env, ...fast })
    expect((await say('squat', 'leg press')).message).toMatch(/not in the running workout/)
    expect((await say('bench', 'curls')).message).toMatch(/in the running workout already/)
    expect((await say('bench', 'Garage Fly')).message).toMatch(/one of the user's own exercises/)
    expect((await say('curls', 'pushdown')).message).toMatch(/Every set of Dumbbell Biceps Curl is done/)
    expect((await say('bench', 'treadmill')).message).toMatch(/its sets do not carry over/)
    expect((await say('bench', 'flurble press')).field).toBe('to')
    expect((await say('bench', 'dumbbell bench press')).message).toMatch(/being swapped out/)
    expect(api.posts).toHaveLength(0)
    api.server.close()
    api = await mailbox({ snap: SNAP() })
    expect(await say('curls', 'pushdown')).toMatchObject({ swapped: false, update_app: true })
    api.server.close()
    api = await mailbox({ snap: V2({ active: null }) })
    expect((await say('curls', 'pushdown')).message).toMatch(/No workout is running/)
    expect(api.posts).toHaveLength(0)
  })
})

test('the live tools are for a token that may change workouts, the body tools for one that may change the body', () => {
  for (const name of ['get_current_session', 'log_sets', 'start_session', 'finish_session', 'undo_last_set', 'swap_exercise']) {
    expect(toolAllowed(name, { workouts: 'apply' })).toBe(true)
    expect(toolAllowed(name, { workouts: 'view', plans: 'apply', bodyweight: 'apply' })).toBe(false)
  }
  expect(toolAllowed('log_body', { bodyweight: 'apply' })).toBe(true)
  expect(toolAllowed('log_body', { measurements: 'apply' })).toBe(true)
  expect(toolAllowed('log_body', { bodyweight: 'view', measurements: 'view' })).toBe(false)
  expect(toolAllowed('get_body_measurements', { measurements: 'view' })).toBe(true)
  expect(toolAllowed('get_body_measurements', { bodyweight: 'apply' })).toBe(false)
})
