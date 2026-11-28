// The goal, weekly review and planning tools (goal-tools.js, review-tools.js, plan-tools.js), the
// write they share (profile-write.js) and the prompts (prompts.js). Writes go to a stand-in for the
// api (a node:http server answering the session and the token routes the way api/server.js does);
// what the real server does with them is live.e2e.test.js. The arithmetic is the frontend's
// lib/body-goals.test.js, week-review.test.js and training-context.test.js.
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest'
import http from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { setGoalTool, clearGoalTool, getGoalsTool } from '../src/goal-tools.js'
import { getWeekContext, saveWeeklyReview, getWeeklyReview } from '../src/review-tools.js'
import { getTrainingContext } from '../src/plan-tools.js'
import { afterWorkoutSweep, pathOf } from '../src/sweep-tools.js'
import { writeProfile } from '../src/profile-write.js'
import { buildServer, toolAllowed, VERSION } from '../src/server.js'
import { _resetWriteWindow } from '../src/write-tools.js'
import { _seedStateForTests } from '../src/state.js'
import { trainingProfile } from '../../frontend/src/lib/fixtures/training-profile.js'

const SESSION = 'tok.secret-value'
const SCOPED = 'ogt_' + 'a'.repeat(43)
const UID = 'test-uid'
const DAY = 86400000
const iso = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
const today = () => iso(Date.now())

let api
// `script.put` answers each PUT in turn; past the end it accepts. `scopes` is what /api/token/me says.
function stubApi(doc, { put = [], scopes = { workouts: 'apply', plans: 'apply', bodyweight: 'apply', measurements: 'apply', notes: 'view' } } = {}) {
  const s = { doc: structuredClone(doc), rev: 7, puts: [], gets: 0 }
  const server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    const auth = req.headers.authorization
    if (auth !== 'Bearer ' + SESSION && auth !== 'Bearer ' + SCOPED) return send(401, { error: 'not signed in' })
    const base = auth === 'Bearer ' + SCOPED ? '/api/token' : '/api'
    if (req.url === base + '/me') return send(200, { user: { id: UID, name: 'Sam' }, ...(base === '/api/token' ? { token: { id: 't1', scopes } } : {}) })
    if (req.url === base + '/data' && req.method === 'GET') { s.gets++; return send(200, { state: s.doc, rev: s.rev, wid: 'w-' + s.rev }) }
    if (req.url === base + '/data' && req.method === 'PUT') {
      let raw = ''
      for await (const c of req) raw += c
      const body = JSON.parse(raw)
      s.puts.push(body)
      const next = put[s.puts.length - 1]
      if (next) return next(send, s)
      if (body.baseRev !== s.rev) return send(409, { error: 'conflict', rev: s.rev, state: s.doc, wid: 'w-' + s.rev })
      s.doc = body.state
      s.rev++
      return send(200, { ok: true, rev: s.rev })
    }
    send(404, { error: 'not found' })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    s.server = server
    s.url = `http://127.0.0.1:${server.address().port}`
    s.env = { OPENGYM_URL: s.url, OPENGYM_TOKEN: SESSION }
    s.scoped = { OPENGYM_URL: s.url, OPENGYM_TOKEN: SCOPED }
    resolve(s)
  }))
}
// The clock is pinned (Date only: the stand-in server's sockets keep real timers), so the file
// answers the same on any day it runs: a Saturday morning, this week Monday 23 to Sunday 29 November.
const SAT = new Date('2026-11-28T09:00:00').getTime()
afterEach(() => { api?.server.close(); vi.useRealTimers() })
beforeEach(() => { _resetWriteWindow(); vi.useFakeTimers({ now: SAT, toFake: ['Date'] }) })

const DOC = () => {
  const S = trainingProfile(Date.now())
  delete S.bodyGoals
  S.targetW = null
  return { ...S, _wid: 'w-7' }
}

describe('set_goal and clear_goal write through the server', () => {
  beforeEach(async () => { api = await stubApi(DOC()) })

  test('a weight goal: the goal line and its entry, over the revision it read, measured as of today', async () => {
    const by = iso(Date.now() + 120 * DAY)
    const r = await setGoalTool.handler({ metric: 'weight', target: 80, by, note: 'summer' }, { env: api.env })
    expect(r).toMatchObject({ saved: true, revision: 8, goal: { metric: 'weight', name: 'Body weight', target: 80, unit: 'kg', by, note: 'summer', set_on: today(), start: { value: 85, date: today() }, now: { value: 85, from: 'weigh-in', days_old: 0 }, to_go: -5, days_left: 120 } })
    expect(['on track', 'ahead', 'behind']).toContain(r.goal.verdict)
    expect(api.puts).toHaveLength(1)
    expect(api.puts[0]).toMatchObject({ baseRev: 7, baseWid: 'w-7' })
    expect(api.doc.targetW).toBe(80)
    expect(api.doc.bodyGoals.weight).toMatchObject({ target: 80, by, note: 'summer', base: { v: 85 } })
    // everything else as the server sent it
    expect(api.doc.workouts).toHaveLength(DOC().workouts.length)
  })

  test('composition goals, a problem saves nothing and says so all at once', async () => {
    const r = await setGoalTool.handler({ metric: 'body_fat_percent', target: 16 }, { env: api.env })
    expect(r.goal).toMatchObject({ metric: 'body_fat_percent', target: 16, unit: '%', now: { value: 20.9, from: 'scan' }, verdict: 'no deadline', stale: expect.stringMatching(/scan is 31 days old/) })
    const bad = await setGoalTool.handler({ metric: 'skeletal_muscle_mass', target: 300, unit: '%', by: '2020-01-01' }, { env: api.env })
    expect(bad.saved).toBe(false)
    expect(bad.problems.map(p => p.field)).toEqual(['unit', 'target', 'by'])
    expect(api.puts).toHaveLength(1)
  })

  test('a 409 is merged over the server\'s newer copy and saved again', async () => {
    api.server.close()
    api = await stubApi(DOC(), { put: [(send, s) => { s.doc = { ...s.doc, restSec: 150 }; s.rev = 9; send(409, { error: 'conflict', rev: 9, state: s.doc, wid: 'w-9' }) }] })
    const r = await setGoalTool.handler({ metric: 'body_fat_mass', target: 14 }, { env: api.env })
    expect(r).toMatchObject({ saved: true, revision: 10 })
    expect(api.puts.map(p => p.baseRev)).toEqual([7, 9])
    expect(api.doc.restSec).toBe(150)
    expect(api.doc.bodyGoals.fat.target).toBe(14)
  })

  test('clear_goal: the weight goal takes the line with it; nothing to clear saves nothing', async () => {
    await setGoalTool.handler({ metric: 'weight', target: 80 }, { env: api.env })
    const r = await clearGoalTool.handler({ metric: 'weight' }, { env: api.env })
    expect(r).toEqual({ cleared: true, metric: 'weight', revision: 9 })
    expect(api.doc.targetW).toBeNull()
    expect(Object.keys(api.doc.bodyGoals.weight)).toEqual(['_ts'])
    expect(await clearGoalTool.handler({ metric: 'body_fat_mass' }, { env: api.env })).toEqual({ cleared: false, metric: 'body_fat_mass', note: 'There is no such goal to clear.' })
    expect(api.puts).toHaveLength(2)
  })

  test('a scoped token is told in words what it may not change, before anything is read', async () => {
    api.server.close()
    api = await stubApi(DOC(), { scopes: { workouts: 'apply', bodyweight: 'apply', measurements: 'view' } })
    await expect(setGoalTool.handler({ metric: 'body_fat_percent', target: 16 }, { env: api.scoped })).rejects.toMatchObject({ code: 'ESCOPE', message: expect.stringMatching(/may not change Body measurements.*"Change directly" for Body measurements/) })
    expect(api.gets).toBe(0)
    // a weight goal is body weight's: this token may set it, through the token's own routes
    expect(await setGoalTool.handler({ metric: 'weight', target: 81 }, { env: api.scoped })).toMatchObject({ saved: true })
  })
})

describe('save_weekly_review', () => {
  beforeEach(async () => { api = await stubApi(DOC()) })
  const REVIEW = { headline: 'Four sessions, volume up.', changed: ['Squat 117.5 kg × 5'], next: ['Keep legs on Wednesday'], goals: ['Weight: 5 kg to go'] }

  test('saves the week\'s review, and again replaces it', async () => {
    const r = await saveWeeklyReview.handler(REVIEW, { env: api.env })
    expect(r).toMatchObject({ saved: true, replaced: false, revision: 8, review: { by: 'claude', headline: REVIEW.headline, changed: REVIEW.changed, next: REVIEW.next, goals: REVIEW.goals } })
    expect(r.review.written).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    const again = await saveWeeklyReview.handler({ ...REVIEW, headline: 'Second look' }, { env: api.env })
    expect(again).toMatchObject({ saved: true, replaced: true, review: { week: r.review.week, headline: 'Second look' } })
    expect(Object.keys(api.doc.weekReviews)).toEqual([r.review.week])
  })

  test('too long is refused, nothing saved; a token without workouts at apply is told', async () => {
    const r = await saveWeeklyReview.handler({ ...REVIEW, headline: 'x'.repeat(141) }, { env: api.env })
    expect(r).toMatchObject({ saved: false, problems: [{ field: 'headline' }] })
    expect(api.puts).toHaveLength(0)
    api.server.close()
    api = await stubApi(DOC(), { scopes: { workouts: 'view', bodyweight: 'apply' } })
    await expect(saveWeeklyReview.handler(REVIEW, { env: api.scoped })).rejects.toMatchObject({ code: 'ESCOPE', message: expect.stringMatching(/may not change Workouts/) })
  })

  test('writeProfile: a change with nothing to save answers without a PUT', async () => {
    const change = () => ({ result: { nothing: true } })
    expect(await writeProfile('t', { env: api.env, change })).toEqual({ nothing: true })
    expect(api.gets).toBe(1)
    expect(api.puts).toHaveLength(0)
  })
})

describe('the read tools', () => {
  beforeEach(() => _seedStateForTests(trainingProfile(Date.now())))

  test('get_goals measures every goal', () => {
    const r = getGoalsTool.handler()
    expect(r.count).toBe(3)
    expect(r.goals.map(g => [g.metric, g.verdict])).toEqual([['weight', 'on track'], ['body_fat_percent', 'behind'], ['skeletal_muscle_mass', 'no deadline']])
    expect(r.goals[0]).toMatchObject({ start: { value: 86.8 }, now: { value: 85, from: 'weigh-in' }, done_pct: 26 })
    _seedStateForTests({ unit: 'kg' })
    expect(getGoalsTool.handler()).toMatchObject({ count: 0, goals: [], note: expect.stringMatching(/set_goal/) })
  })

  test('get_week_context and get_weekly_review', () => {
    const c = getWeekContext.handler({ week: 'last' })
    expect(c.sessions.count).toBe(4)
    expect(JSON.stringify(c).length).toBeLessThan(3000)
    expect(() => getWeekContext.handler({ week: iso(Date.now() + 14 * DAY) })).toThrow(/not a week that has begun/)
    expect(getWeeklyReview.handler()).toMatchObject({ review: null, weeks: [] })
    const S = trainingProfile(Date.now())
    S.weekReviews = { [c.week.start]: { at: 1, by: 'claude', headline: 'Fine', changed: ['a'], next: ['b'], _ts: 1 } }
    _seedStateForTests(S)
    expect(getWeeklyReview.handler()).toMatchObject({ review: { week: c.week.start, headline: 'Fine' }, weeks: [c.week.start] })
    expect(getWeeklyReview.handler({ week: 'this' })).toMatchObject({ review: null, note: 'That week has no review.' })
    expect(getWeekContext.handler({ week: 'last' }).saved_review.headline).toBe('Fine')
  })

  test('get_training_context with the time there is', () => {
    const c = getTrainingContext.handler({ minutes: 90 })
    expect(c.time_budget_min).toBe(90)
    expect(c.your_exercises.legs[0]).toMatch(/^barbell full squat \(0043\)/)
    expect(JSON.stringify(c).length).toBeLessThan(4000)
  })
})

describe('after_workout_sweep', () => {
  // Saturday 06:00 to 07:45: a session just finished, the last scan a month old, today's weigh-in in.
  const today = () => {
    const S = trainingProfile(SAT)
    const start = new Date('2026-11-28T06:00:00').getTime()
    S.workouts.push({ id: 'sat', d: '2026-11-28', start, end: start + 105 * 60e3, name: 'Arms', prs: ['0294'],
      entries: [{ id: '0294', sets: [{ w: 16, r: 10, done: true }, { w: 16, r: 9, done: true }, { w: 16, r: 8, done: true }] }, { id: '2197', target: { mode: 'cardio' }, sets: [{ min: 25, speed: 9, done: true }] }] })
    return S
  }

  test('today\'s session, the estimate with its working, the goals and their path, the week, nothing written', () => {
    const S = today()
    const before = JSON.stringify(S)
    _seedStateForTests(S)
    const r = afterWorkoutSweep.handler()
    expect(r.date).toBe('2026-11-28')
    expect(r.today).toEqual([{ name: 'Arms', min: 105, working_sets: 3, cardio_min: 25, volume: 432, groups: ['arms'], top_sets: ['dumbbell biceps curl: 16 kg × 10, 3 sets'], records: ['dumbbell biceps curl'] }])
    expect(r.estimate.about).toMatch(/^This is worked out from the latest scan.*an estimate, not a measurement.*never log it/)
    expect(r.estimate.from_scan).toMatchObject({ date: '2026-10-28', fat: 18, weight: 86.3 })
    expect(r.estimate.today.fat).toMatchObject({ kind: 'estimate' })
    expect(r.estimate.today.weight).toMatchObject({ value: 85, kind: 'measured' })
    expect(r.estimate.today_session).toMatchObject({ included: true, sessions: 1, sets: 3, cardio_min: 25 })
    expect(r.estimate.working.fat.map(s => s.step)).toEqual(['scan', 'training', 'drift', 'weigh-in', 'result'])
    expect(r.estimate.series).toBeUndefined()
    const pbf = r.goals.find(g => g.metric === 'body_fat_percent')
    expect(pbf.now).toMatchObject({ value: 20.9, date: '2026-10-28', from: 'scan' })
    expect(pbf.estimate_today).toMatchObject({ kind: 'estimate', from_scan: '2026-10-28' })
    expect(pbf.path).toEqual({ today: expect.any(Number), gap_measured: expect.any(Number), gap_estimated: expect.any(Number) })
    // the weight's reading is today's: no estimate beside it; muscle has no deadline: no path
    expect(r.goals.find(g => g.metric === 'weight').estimate_today).toBeUndefined()
    expect(r.goals.find(g => g.metric === 'skeletal_muscle_mass').path).toBeUndefined()
    expect(r.week).toEqual(getWeekContext.handler({ week: 'this' }))
    expect(r.review_saved_this_week).toBe(false)
    expect(r.next).toMatch(/save_weekly_review/)
    expect(JSON.stringify(S)).toBe(before)
    expect(JSON.stringify(r).length).toBeLessThan(7000)
  })

  test('the path is a straight line from the start to the target on its deadline', () => {
    const g = { by: '2027-01-27', set: '2026-11-28', base: { value: 20, date: '2026-11-20' }, target: 16, current: { value: 19.5, date: '2026-11-20' }, metric: 'pbf', unit: '%' }
    expect(pathOf(g, null, '2026-12-28')).toEqual({ today: 18, gap_measured: 1.5 })
    expect(pathOf(g, null, '2027-06-01').today).toBe(16)
    expect(pathOf(g, null, '2026-11-01').today).toBe(20)
    expect(pathOf({ ...g, by: null }, null, '2026-12-28')).toBeNull()
  })

  test('a profile with no scan has no estimate, and says why; a saved review is said', () => {
    const S = today()
    S.measurements = []
    S.weekReviews = { '2026-11-23': { at: 1, headline: 'Done', changed: ['a'], next: ['b'], _ts: 1 } }
    _seedStateForTests(S)
    const r = afterWorkoutSweep.handler()
    expect(r.estimate).toEqual({ about: expect.stringMatching(/needs an InBody scan/) })
    expect(r.review_saved_this_week).toBe(true)
  })

  test('get_goals puts the estimate beside an old reading, and says what it is', () => {
    _seedStateForTests(today())
    const r = getGoalsTool.handler()
    expect(r.about_estimates).toMatch(/not a measurement.*never log it/)
    expect(r.goals.find(g => g.metric === 'body_fat_percent').now.value).toBe(20.9)
    expect(r.goals.find(g => g.metric === 'body_fat_percent').estimate_today).toMatchObject({ kind: 'estimate', from_scan: '2026-10-28' })
  })
})

describe('the first and the last day of the week', () => {
  test('Monday morning: nothing trained yet this week, last week whole, the week just begun', () => {
    const MON = new Date('2026-11-30T06:00:00').getTime()
    vi.setSystemTime(MON)
    _seedStateForTests(trainingProfile(MON))
    const t = getTrainingContext.handler({})
    expect(t.today).toMatchObject({ date: '2026-11-30', day: 'Monday', planned: ['Push'] })
    expect(t.this_week).toEqual([])
    expect(t.last_week.sessions).toBe(4)
    const w = getWeekContext.handler({})
    expect(w.week).toEqual({ start: '2026-11-30', end: '2026-12-06', days_so_far: 1 })
    expect(w.sessions.count).toBe(0)
    expect(w.last_week.count).toBe(4)
    // Push is planned today and not done yet: still to come, not missed.
    expect(w.plan).toEqual({ planned_days: 0, done: 0, still_planned: 4 })
    expect(getWeekContext.handler({ week: 'last' }).week).toEqual({ start: '2026-11-23', end: '2026-11-29' })
  })

  test('Sunday evening: the whole week in, days so far 7, next week next', () => {
    const SUN = new Date('2026-11-29T20:00:00').getTime()
    vi.setSystemTime(SUN)
    _seedStateForTests(trainingProfile(SUN))
    const t = getTrainingContext.handler({})
    expect(t.today).toMatchObject({ date: '2026-11-29', day: 'Sunday', planned: [], next_planned: 'Mon 2026-11-30: Push' })
    expect(t.this_week).toHaveLength(4)
    const w = getWeekContext.handler({})
    expect(w.week).toEqual({ start: '2026-11-23', end: '2026-11-29', days_so_far: 7 })
    expect(w.plan).toEqual({ planned_days: 4, done: 3, missed: ['Wed Legs'], unplanned_sessions: 1 })
  })
})

describe('in the user\'s time zone, when UTC is on another day', () => {
  const tz = process.env.TZ
  afterEach(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })
  const CASES = [
    { zone: 'Asia/Kolkata', now: Date.parse('2026-11-28T01:00:00+05:30'), today: '2026-11-28', day: 'Saturday', soFar: 6, daysLeft: 93 },
    { zone: 'America/Los_Angeles', now: Date.parse('2026-11-27T20:00:00-08:00'), today: '2026-11-27', day: 'Friday', soFar: 5, daysLeft: 94 },
  ]
  for (const c of CASES) {
    test(c.zone, async () => {
      process.env.TZ = c.zone
      vi.setSystemTime(c.now)
      expect(new Date().toISOString().slice(0, 10)).not.toBe(c.today)
      _seedStateForTests(trainingProfile(c.now))
      expect(getTrainingContext.handler({}).today).toMatchObject({ date: c.today, day: c.day })
      expect(getWeekContext.handler({}).week).toEqual({ start: '2026-11-23', end: '2026-11-29', days_so_far: c.soFar })
      api = await stubApi(DOC())
      const r = await setGoalTool.handler({ metric: 'weight', target: 79, by: '2027-03-01' }, { env: api.env })
      expect(r.goal).toMatchObject({ set_on: c.today, days_left: c.daysLeft, now: { date: c.today, days_old: 0 } })
    })
  }
})

describe('registration', () => {
  test('which token sees which tool', () => {
    expect(VERSION).toBe('0.6.0')
    expect(toolAllowed('after_workout_sweep', { workouts: 'view' })).toBe(true)
    expect(toolAllowed('after_workout_sweep', { bodyweight: 'apply', measurements: 'apply' })).toBe(false)
    expect(toolAllowed('set_goal', { bodyweight: 'apply' })).toBe(true)
    expect(toolAllowed('set_goal', { measurements: 'apply' })).toBe(true)
    expect(toolAllowed('set_goal', { bodyweight: 'view', measurements: 'view', workouts: 'apply' })).toBe(false)
    expect(toolAllowed('get_goals', { measurements: 'view' })).toBe(true)
    expect(toolAllowed('get_goals', { workouts: 'apply' })).toBe(false)
    expect(toolAllowed('save_weekly_review', { workouts: 'apply' })).toBe(true)
    expect(toolAllowed('save_weekly_review', { workouts: 'view' })).toBe(false)
    for (const n of ['get_week_context', 'get_weekly_review', 'get_training_context']) {
      expect(toolAllowed(n, { workouts: 'view' })).toBe(true)
      expect(toolAllowed(n, { plans: 'apply', bodyweight: 'apply' })).toBe(false)
    }
  })

  async function connect(scopes) {
    const server = buildServer({ scopes })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(b)
    return client
  }

  test('the five prompts, each a short instruction naming its tools', async () => {
    const client = await connect(null)
    const { prompts } = await client.listPrompts()
    expect(prompts.map(p => [p.name, p.title])).toEqual([
      ['plan_today', 'Plan today\'s workout'], ['whats_next', 'What\'s next?'], ['make_today_lighter', 'Make today lighter'], ['workout_done', 'I am done with my workout'], ['weekly_review', 'Weekly review'],
    ])
    expect(prompts[0].arguments).toEqual([expect.objectContaining({ name: 'minutes', required: false })])
    const plan = await client.getPrompt({ name: 'plan_today', arguments: { minutes: '75' } })
    expect(plan.messages[0]).toMatchObject({ role: 'user', content: { type: 'text' } })
    expect(plan.messages[0].content.text).toMatch(/I have 75 minutes.*get_training_context with minutes: 75/)
    expect((await client.getPrompt({ name: 'plan_today', arguments: { minutes: 'lots' } })).messages[0].content.text).toMatch(/^Plan my workout for today\. Call get_training_context first/)
    expect((await client.getPrompt({ name: 'weekly_review' })).messages[0].content.text).toMatch(/get_week_context.*save_weekly_review/)
    expect((await client.getPrompt({ name: 'workout_done' })).messages[0].content.text).toMatch(/finish_session.*after_workout_sweep.*save_weekly_review.*estimate.*never log it/)
    for (const t of prompts.map(p => p.description)) expect(t).not.toMatch(/—/)
    await client.close()
  })

  test('a token offers only the prompts whose tools it may use', async () => {
    const client = await connect({ workouts: 'view' })
    expect((await client.listPrompts()).prompts.map(p => p.name)).toEqual(['plan_today', 'whats_next', 'make_today_lighter'])
    const tools = (await client.listTools()).tools.map(t => t.name)
    expect(tools).toEqual(expect.arrayContaining(['get_week_context', 'get_weekly_review', 'get_training_context']))
    expect(tools).not.toContain('save_weekly_review')
    expect(tools).not.toContain('set_goal')
    await client.close()
  })

  test('no em dashes in what the new tools say', () => {
    for (const t of [setGoalTool, clearGoalTool, getGoalsTool, getWeekContext, saveWeeklyReview, getWeeklyReview, getTrainingContext, afterWorkoutSweep]) {
      expect(t.description).not.toMatch(/—/)
      for (const v of Object.values(t.schema)) expect(String(v.description || '')).not.toMatch(/—/)
    }
  })
})
