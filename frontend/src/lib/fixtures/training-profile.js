// A made-up lifter's profile for the assistant-context tests (week-review.test.js,
// training-context.test.js): four weeks of a push, pull, legs, upper split of about two hours with
// cardio at the end, a weekday plan, daily weigh-ins, two InBody scans, a run and a match, and
// goals. Built relative to `now` so the weeks are always the four before it. Nothing in it is real.
const DAY = 86400000
const iso = ms => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }

const work = (w, r, n) => Array.from({ length: n }, () => ({ w, r, done: true }))
const warm = (w, r) => ({ w, r, done: true, warmup: true })
const lift = (id, w, r, n, { warmups = [] } = {}) => ({ id, target: { sets: n, reps: r, weight: w }, sets: [...warmups.map(([a, b]) => warm(a, b)), ...work(w, r, n)] })
const cardio = (id, min, speed) => ({ id, target: { mode: 'cardio', sets: 1, min, speed }, sets: [{ min, speed, done: true }] })

// Each session, with `k` the week's offset (0 the oldest): a little heavier every week.
const SESSIONS = {
  push: k => ({ name: 'Push', routineId: 'push', entries: [
    lift('0025', 80 + 2.5 * k, 6, 4, { warmups: [[40, 10], [60, 5]] }), lift('0091', 45 + k, 8, 3), lift('0334', 10, 15, 3), lift('0201', 25, 12, 3), cardio('2197', 20, 9),
  ] }),
  pull: k => ({ name: 'Pull', routineId: 'pull', entries: [
    lift('0652', 0, 8 + k, 4), lift('0027', 70 + 2.5 * k, 8, 4, { warmups: [[40, 8]] }), lift('0861', 55, 10, 3), lift('0294', 14, 10, 3), cardio('2311', 15, 0),
  ] }),
  legs: k => ({ name: 'Legs', routineId: 'legs', entries: [
    lift('0043', 110 + 2.5 * k, 5, 5, { warmups: [[60, 5], [80, 3], [95, 2]] }), lift('0085', 90 + 2.5 * k, 8, 3), lift('0585', 50, 12, 3), lift('0586', 40, 12, 3), cardio('0685', 15, 10),
  ] }),
  upper: k => ({ name: 'Upper', routineId: 'upper', entries: [
    lift('0025', 75 + 2.5 * k, 8, 3), lift('0027', 65 + 2.5 * k, 10, 3), lift('0334', 10, 15, 3), lift('0294', 14, 12, 3), lift('0201', 25, 12, 3), cardio('2197', 25, 9),
  ] }),
}

/**
 * The profile as of `now` (a Saturday morning makes this week Monday to Saturday so far). The
 * oldest three weeks have Push Monday, Pull Tuesday, Legs Wednesday, Upper Friday; this week Legs
 * moved to Thursday, so Wednesday reads as missed and Thursday as unplanned.
 */
export function trainingProfile(now) {
  const today = new Date(now)
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7), 12).getTime()
  const workouts = []
  for (let k = 0; k < 4; k++) {
    const week = monday - (3 - k) * 7 * DAY
    const days = k === 3 ? [['push', 0], ['pull', 1], ['legs', 3], ['upper', 4]] : [['push', 0], ['pull', 1], ['legs', 2], ['upper', 4]]
    for (const [kind, off] of days) {
      const at = week + off * DAY - 5 * 3600e3   // 07:00
      if (at > now) continue
      const s = SESSIONS[kind](k)
      workouts.push({ id: `w${k}${kind}`, d: iso(at), start: at, end: at + 115 * 60e3, ...s, prs: k === 3 && kind === 'push' ? ['0025'] : k === 3 && kind === 'legs' ? ['0043', '0085'] : [], _ts: at })
    }
  }
  const bodyweight = []
  for (let i = 27; i >= 0; i--) bodyweight.push({ d: iso(now - i * DAY), w: Math.round((86 - (27 - i) * 0.05 + (i % 3 === 0 ? 0.3 : 0)) * 10) / 10, t: now - i * DAY })
  const scan = (d, v) => ({ d, scan: { src: 'inbody', at: '07:15', v }, t: 1 })
  return {
    unit: 'kg', weekStart: 1, _ts: now - 1000, targetW: 80,
    routines: ['push', 'pull', 'legs', 'upper'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1), ex: SESSIONS[id](3).entries.map(e => ({ id: e.id, ...e.target })), _ts: 1 })),
    week: { 1: ['push'], 2: ['pull'], 3: ['legs'], 5: ['upper'] }, dayPlan: {},
    workouts, bodyweight,
    measurements: [
      scan(iso(now - 66 * DAY), { w: 87.4, smm: 37.1, fat: 19.4, pbf: 22.2, score: 76 }),
      scan(iso(now - 31 * DAY), { w: 86.3, smm: 37.4, fat: 18.0, pbf: 20.9, score: 78 }),
    ],
    activities: {
      a1: { d: iso(monday - 2 * DAY), sport: 'football', min: 90, src: 'manual', _ts: 1 },
      a2: { d: iso(monday + 2 * DAY), sport: 'run', min: 35, km: 6.2, src: 'manual', _ts: 1 },
    },
    bodyGoals: {
      weight: { target: 80, by: iso(now + 120 * DAY), base: { v: 86.8, d: iso(now - 40 * DAY) }, at: iso(now - 40 * DAY), _ts: 1 },
      pbf: { target: 16, by: iso(now + 120 * DAY), base: { v: 22.2, d: iso(now - 66 * DAY) }, at: iso(now - 60 * DAY), _ts: 1 },
      smm: { target: 39, base: { v: 37.1, d: iso(now - 66 * DAY) }, at: iso(now - 60 * DAY), _ts: 1 },
    },
    customEx: [], exWeights: {},
  }
}
