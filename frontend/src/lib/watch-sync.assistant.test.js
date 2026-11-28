// @vitest-environment happy-dom
// What an AI assistant sends into the watch mailbox beyond a watch's own events (ASSIST_VERSION,
// api/watch-relay.js ASSISTANT_EVENT_TYPES, mcp/src/live.js): exercises paired as a superset, a
// side ticked on a row the session holds as a plain one, a cardio set with its minutes, the last
// set un-ticked and an exercise swapped (ASSIST_VERSION 2). Each lands in the running workout
// through the app's own actions, once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyEvents, bindWatchActions, bindWatchAppActions, ensureWatchSet, pairWatchSuperset, sideWatchRow, swapWatchExercise, watchSwapChange, buildSnapshot, _resetWatchSync, ASSIST_VERSION } from './watch-sync.js'
import { isWarmupRow } from './workout-model.js'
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
  // The workout screen's un-tick: each done side of a per-side row, else the row (Workout.jsx unDone).
  const unDone = vi.fn((i, j) => {
    const set = S.active.entries[i].sets[j]
    if (isSideSet(set)) { for (const side of ['L', 'R']) if (S.active.entries[i].sets[j].sides[side].done) S.active.entries[i].sets[j] = toggleSide(S.active.entries[i].sets[j], side) } else if (set.done) set.done = false
  })
  bindWatchAppActions({ start: vi.fn(), patchSet: vi.fn(), edit, ensureSet, openWorkout: vi.fn() })
  bindWatchActions({ setDone, unDone, finish: vi.fn() })
  return { setDone, unDone, run: events => applyEvents(events, () => ({ S })) }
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

describe('undo: the row an assistant names, un-ticked by the workout screen', () => {
  const undo = (id, over = {}) => ({ id, type: 'undo', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 1, at: 2000, ...over })
  it('a done row, by its position or by its id, once; it stays in the workout with its numbers', () => {
    const S = session()
    S.active.entries[0].sets[1] = { ...row(62.5, 7), done: true, at: 1500, sid: 'b2' }
    const a = app(S)
    expect(a.run([undo('u1')])).toEqual(['u1'])
    expect(a.unDone).toHaveBeenCalledWith(0, 1)
    expect(S.active.entries[0].sets[1]).toMatchObject({ w: 62.5, r: 7, done: false, sid: 'b2' })
    expect(S.active.entries[0].sets).toHaveLength(2)
    // the same event again is applied once only
    expect(a.run([undo('u1')])).toEqual(['u1'])
    expect(a.unDone).toHaveBeenCalledTimes(1)
    // by its id, wherever the row is now
    S.active.entries[0].sets[1].done = true
    S.active.entries[0].sets.unshift({ ...row(40, 5), warmup: true, phase: 'warmup' })
    a.run([undo('u2', { sid: 'b2', setIdx: 1 })])
    expect(a.unDone).toHaveBeenLastCalledWith(0, 2)
    expect(S.active.entries[0].sets[2].done).toBe(false)
  })
  it('a per-side row: each side that is done', () => {
    const S = session()
    const a = app(S)
    a.run([{ id: 'l', type: 'setDone', wid: 'w-1', exId: '0294', entryIdx: 1, setIdx: 0, w: 12, r: 10, side: 'L', perSide: true, at: 1000 },
      { id: 'r', type: 'setDone', wid: 'w-1', exId: '0294', entryIdx: 1, setIdx: 0, w: 12, r: 10, side: 'R', perSide: true, at: 1000 }])
    expect(S.active.entries[1].sets[0].done).toBe(true)
    a.run([undo('u', { exId: '0294', entryIdx: 1, setIdx: 0 })])
    const set = S.active.entries[1].sets[0]
    expect([set.sides.L.done, set.sides.R.done, set.done]).toEqual([false, false, false])
    expect(set.sides.L).toMatchObject({ w: 12, r: 10 })
  })
  it('another workout, a row that is not there, a malformed one: nothing changes, and they are done with', () => {
    const S = session()
    S.active.entries[0].sets[0].done = true
    const a = app(S)
    expect(a.run([undo('o', { wid: 'other', setIdx: 0 }), undo('m', { setIdx: 9 }), undo('x', { setIdx: 'one' }), undo('y', { exId: '9999', entryIdx: 7, setIdx: 0 })])).toEqual(['o', 'm', 'x', 'y'])
    expect(a.unDone).not.toHaveBeenCalled()
    expect(S.active.entries[0].sets[0].done).toBe(true)
  })
  it('the workout screen not open: it opens, and the undo waits for it', () => {
    const S = session()
    S.active.entries[0].sets[1].done = true
    const openWorkout = vi.fn()
    bindWatchAppActions({ start: vi.fn(), patchSet: vi.fn(), edit: fn => !!fn(S), openWorkout })
    expect(applyEvents([undo('w')], () => ({ S }))).toEqual([])
    expect(openWorkout).toHaveBeenCalled()
    expect(S.active.entries[0].sets[1].done).toBe(true)
  })
})

describe('swap: an exercise of the running workout for one from the library, as the Coach swaps', () => {
  const DBPRESS = '0289'
  const swap = (id, over = {}) => ({ id, type: 'swap', wid: 'w-1', exId: '0025', entryIdx: 0, to: DBPRESS, at: 2000, ...over })
  const work = e => e.sets.filter(r => !isWarmupRow(r))
  it('under way: the logged sets stay, the open ones go to the new exercise beside it, out of its superset', () => {
    const S = session()
    S.active.entries[0].sets[0].done = true
    S.active.entries[0].sg = 'g1'; S.active.entries[1].sg = 'g1'
    expect(swapWatchExercise(S, swap('s'))).toBe(true)
    const ids = S.active.entries.map(e => e.id)
    expect(ids).toEqual(['0025', '0294', DBPRESS, '0027'])
    expect(S.active.entries[0].sets).toEqual([{ ...row(60, 8), done: true }])
    const next = S.active.entries[2]
    expect(work(next)).toHaveLength(1)
    expect(work(next).every(r => !r.done)).toBe(true)
    expect(next.sg).toBeUndefined()
    // the bench's 60 kg does not go with it: never done before, no weight
    expect(work(next).every(r => !(r.w > 0))).toBe(true)
  })
  it('not started: replaced where it is, in its superset, at its own last weight', () => {
    const S = session()
    S.workouts = [{ id: 'old', d: '2026-10-01', entries: [{ id: DBPRESS, sets: [{ w: 26, r: 10, done: true }] }] }]
    S.active.entries[0].sg = 'g1'; S.active.entries[1].sg = 'g1'
    expect(swapWatchExercise(S, swap('s'))).toBe(true)
    expect(S.active.entries.map(e => e.id)).toEqual([DBPRESS, '0294', '0027'])
    expect(S.active.entries[0].sg).toBe('g1')
    expect(work(S.active.entries[0]).map(r => r.w)).toEqual([26, 26])
  })
  it('what does not fit is left alone: all done, the new one in it already, not a library exercise, malformed', () => {
    const S = session()
    expect(watchSwapChange(S, swap('a', { to: '0294' }))).toBe(null)
    expect(watchSwapChange(S, swap('b', { to: 'c-own-1' }))).toBe(null)
    expect(watchSwapChange(S, swap('c', { to: '0025' }))).toBe(null)
    expect(watchSwapChange(S, swap('d', { to: undefined }))).toBe(null)
    expect(watchSwapChange(S, swap('e', { exId: '9999', entryIdx: 9 }))).toBe(null)
    S.active.entries[2].sets[0].done = true
    expect(watchSwapChange(S, swap('f', { exId: '0027', entryIdx: 2 }))).toBe(null)
    expect(watchSwapChange({ ...S, active: { ...S.active, editingWorkoutId: 'x' } }, swap('g'))).toBe(null)
  })
  it('arrives as an event, once, and not for another workout', () => {
    const S = session()
    const a = app(S)
    expect(a.run([swap('s1', { wid: 'other' })])).toEqual(['s1'])
    expect(S.active.entries[0].id).toBe('0025')
    expect(a.run([swap('s2'), swap('s2')])).toEqual(['s2', 's2'])
    expect(S.active.entries.map(e => e.id)).toEqual([DBPRESS, '0294', '0027'])
  })
})

it('an event type this app does not know changes nothing and is done with', () => {
  const S = session()
  const before = JSON.stringify(S)
  const a = app(S)
  expect(a.run([{ id: 'z', type: 'teleport', wid: 'w-1', exId: '0025', entryIdx: 0, setIdx: 0 }])).toEqual(['z'])
  expect(JSON.stringify(S)).toBe(before)
  expect(a.setDone).not.toHaveBeenCalled()
  expect(a.unDone).not.toHaveBeenCalled()
})

it('the snapshot says what this app applies of an assistant\'s events, and when a set was ticked', () => {
  expect(ASSIST_VERSION).toBe(2)
  const S = session()
  S.active.entries[0].sets[0] = { ...row(60, 8), done: true, at: 1000, eat: 5000 }
  S.active.entries[0].sets[1] = { ...row(60, 8), done: true, at: 3000 }
  const sets = buildSnapshot(S).active.entries[0].sets
  // edited after its tick: `at` is the edit, `tickAt` the tick; otherwise `at` says both
  expect([sets[0].at, sets[0].tickAt]).toEqual([5000, 1000])
  expect([sets[1].at, sets[1].tickAt]).toEqual([3000, undefined])
})
