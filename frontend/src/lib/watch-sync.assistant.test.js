// @vitest-environment happy-dom
// What an AI assistant sends into the watch mailbox beyond a watch's own events (ASSIST_VERSION,
// api/watch-relay.js ASSISTANT_EVENT_TYPES, mcp/src/live.js): exercises paired as a superset, a
// side ticked on a row the session holds as a plain one, and a cardio set with its minutes. Each
// lands in the running workout through the app's own actions, once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEvents, bindWatchActions, bindWatchAppActions, ensureWatchSet, pairWatchSuperset, sideWatchRow, _resetWatchSync, ASSIST_VERSION } from './watch-sync.js'
import { isSideSet, setSideField, toggleSide } from './workout-model.js'
import { buildCompletedWorkout } from './finish-workout.js'

beforeEach(() => { localStorage.clear(); _resetWatchSync() })
afterEach(() => _resetWatchSync())

const row = (w, r) => ({ w, r, done: false })
const session = () => ({
  unit: 'kg', workouts: [], routines: [],
  active: {
    id: 'w-1', name: 'Freestyle', start: 1, entries: [
      { id: '0025', target: { sets: 2, reps: 8 }, sets: [row(60, 8), row(60, 8)] },
      { id: '0294', target: { sets: 2, reps: 12 }, sets: [row(12, 12), row(12, 12)] },
      { id: '0027', target: { sets: 1, reps: 10 }, sets: [row(40, 10)] },
    ],
  },
})

// The app's actions over one state object, as App.jsx and the workout screen bind them.
function app(S) {
  const edit = fn => !!fn(S)
  const ensureSet = (where, fields) => ensureWatchSet(S, where, id => ({ id, target: null, sets: [] }), fields)
  const setDone = vi.fn((i, j, { w, r, side }) => {
    const e = S.active.entries[i]
    if (side && isSideSet(e.sets[j])) {
      if (w != null) e.sets[j] = setSideField(e.sets[j], side, 'w', w)
      if (r != null) e.sets[j] = setSideField(e.sets[j], side, 'r', r)
      e.sets[j] = toggleSide(e.sets[j], side)
      return
    }
    Object.assign(e.sets[j], { ...(w != null ? { w } : {}), ...(r != null ? { r } : {}), done: true })
  })
  bindWatchAppActions({ start: vi.fn(), patchSet: vi.fn(), edit, ensureSet, openWorkout: vi.fn() })
  bindWatchActions({ setDone, finish: vi.fn() })
  return { setDone, run: events => applyEvents(events, () => ({ S })) }
}

describe('superset: exercises of the running workout paired', () => {
  it('two neighbours share one group, which the finished workout keeps', () => {
    const S = session()
    expect(pairWatchSuperset(S, { exIds: ['0294', '0025'] })).toBe(true)
    const [a, b, c] = S.active.entries
    expect(a.sg).toBeTruthy()
    expect(b.sg).toBe(a.sg)
    expect(c.sg).toBeUndefined()
    a.sets[0].done = true; b.sets[0].done = true
    const saved = buildCompletedWorkout({ ...S.active, d: '2026-10-20' }, { end: 2 })
    expect(saved.entries.map(e => e.sg)).toEqual([a.sg, a.sg])
  })
  it('a third joins the group it stands next to; the same pairing again changes nothing', () => {
    const S = session()
    pairWatchSuperset(S, { exIds: ['0025', '0294'] })
    expect(pairWatchSuperset(S, { exIds: ['0025', '0294'] })).toBe(false)
    expect(pairWatchSuperset(S, { exIds: ['0294', '0027'] })).toBe(true)
    expect(new Set(S.active.entries.map(e => e.sg)).size).toBe(1)
  })
  it('exercises that do not stand next to each other, or are not in the workout, are left alone', () => {
    const S = session()
    expect(pairWatchSuperset(S, { exIds: ['0025', '0027'] })).toBe(false)
    expect(pairWatchSuperset(S, { exIds: ['0025', '9999'] })).toBe(false)
    expect(pairWatchSuperset(S, { exIds: ['0025'] })).toBe(false)
    expect(S.active.entries.some(e => e.sg)).toBe(false)
  })
  it('arrives as an event, once, and not for another workout', () => {
    const S = session()
    const a = app(S)
    expect(a.run([{ id: 'as-1', type: 'superset', wid: 'w-1', exIds: ['0025', '0294'] }])).toEqual(['as-1'])
    expect(S.active.entries[0].sg).toBe(S.active.entries[1].sg)
    const T = session()
    const b = app(T)
    b.run([{ id: 'as-2', type: 'superset', wid: 'other', exIds: ['0025', '0294'] }])
    expect(T.active.entries[0].sg).toBeUndefined()
  })
})

describe('per side: a side ticked on a row the session holds as a plain one', () => {
  it('the exercise becomes per side for the session, its open rows with it', () => {
    const S = session()
    expect(sideWatchRow(S, [0, 0])).toBe(true)
    const e = S.active.entries[0]
    expect(e.target.side).toBe(true)
    expect(e.sets.every(isSideSet)).toBe(true)
    // each side planned at the row's own reps
    expect(e.sets[0].sides.L).toMatchObject({ w: 60, r: 8, done: false })
    expect(sideWatchRow(S, [0, 0])).toBe(true)
  })
  it('a row already done, a hold and a cardio row stay what they are', () => {
    const S = session()
    S.active.entries[0].sets[0].done = true
    expect(sideWatchRow(S, [0, 0])).toBe(false)
    S.active.entries[1].sets[0] = { sec: 30, w: 0, done: false }
    expect(sideWatchRow(S, [1, 0])).toBe(false)
    expect(sideWatchRow(S, [9, 0])).toBe(false)
  })
  it('left then right, each its own reps and load, land in one row', () => {
    const S = session()
    const a = app(S)
    const tick = (id, side, w, r) => ({ id, type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 0, w, r, side, perSide: true, at: 1000 })
    a.run([tick('l', 'L', 14, 10), tick('r', 'R', 12.5, 6)])
    const set = S.active.entries[0].sets[0]
    expect(set.sides.L).toMatchObject({ w: 14, r: 10, done: true })
    expect(set.sides.R).toMatchObject({ w: 12.5, r: 6, done: true })
    expect(set.done).toBe(true)
    expect(set.r).toBe(16)
    expect(a.setDone).toHaveBeenCalledTimes(2)
  })
  it('a side without the ask is a watch\'s tick: the plain row is ticked as before', () => {
    const S = session()
    const a = app(S)
    a.run([{ id: 'w', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, side: 'L', at: 1000 }])
    expect(isSideSet(S.active.entries[0].sets[0])).toBe(false)
    expect(S.active.entries[0].sets[0].done).toBe(true)
  })
  it('for an exercise the workout does not have yet, the row is made first', () => {
    const S = session()
    S.active.entries = []
    bindWatchAppActions({
      start: vi.fn(), patchSet: vi.fn(), edit: fn => !!fn(S), openWorkout: vi.fn(),
      ensureSet: (where, fields) => ensureWatchSet(S, where, id => ({ id, target: { reps: 10 }, sets: [row(null, 10)] }), fields),
    })
    const setDone = vi.fn()
    bindWatchActions({ setDone })
    applyEvents([{ id: 'n', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 0, w: 20, r: 10, side: 'L', perSide: true, at: 1000 }], () => ({ S }))
    expect(isSideSet(S.active.entries[0].sets[0])).toBe(true)
    expect(setDone).toHaveBeenCalledWith(0, 0, expect.objectContaining({ side: 'L', w: 20, r: 10 }))
  })
})

describe('cardio: minutes at a speed, written into the row', () => {
  it('a treadmill the workout does not have gets its entry and its set, minutes and grade', () => {
    const S = session()
    const a = app(S)
    a.run([{ id: 'c', type: 'setDone', wid: 'w-1', exId: '3666', entryIdx: 3, setIdx: 0, min: 20, speed: 5.6, incline: 7, at: 1000 }])
    const e = S.active.entries[3]
    expect(e.id).toBe('3666')
    expect(e.sets[0]).toMatchObject({ min: 20, speed: 5.6, incline: 7, done: true, at: 1000 })
    // the screen's own tick (weight and reps, a rest) is not what logs it
    expect(a.setDone).not.toHaveBeenCalled()
  })
  it('a distance is kept; numbers that hold no cardio set are a plain tick', () => {
    const S = session()
    const a = app(S)
    a.run([{ id: 'c', type: 'setDone', wid: 'w-1', exId: '3666', entryIdx: 3, setIdx: 0, min: 30, km: 5, speed: 10, at: 1000 }])
    expect(S.active.entries[3].sets[0]).toMatchObject({ min: 30, km: 5, speed: 10 })
    a.run([{ id: 'p', type: 'setDone', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 0, w: 60, r: 8, min: 0, at: 1000 }])
    expect(a.setDone).toHaveBeenCalledTimes(1)
    expect(S.active.entries[0].sets[0].min).toBeUndefined()
  })
})

it('the snapshot says what this app applies of an assistant\'s events', () => {
  expect(ASSIST_VERSION).toBe(1)
})
