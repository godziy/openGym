import { describe, expect, it } from 'vitest'
import { groupWeightsOf, mainGroupOf, groupSetsOf, groupsTrained, cardioMinutes, isCardioEntry, exerciseName, GROUP_IDS } from './group-sets.js'
import { loadOfWorkouts } from './muscles.js'

const sets = (n, extra = {}) => Array.from({ length: n }, () => ({ w: 60, r: 8, done: true, ...extra }))

describe('groupWeightsOf', () => {
  it('a set counts as much as its busiest muscle in each group, one at most', () => {
    // squat: quads, glutes and adductors 1 → one set of legs, not three
    expect(groupWeightsOf({ id: '0043' })).toEqual({ back: 0.4, core: 0.4, legs: 1 })
    expect(groupWeightsOf({ id: '0025' })).toEqual({ chest: 1, shoulders: 0.4, arms: 0.4 })
    expect(groupWeightsOf(null)).toEqual({})
  })
  it('follows the muscle model of the maps (lib/muscles.js), so the profile\'s own exercise counts', () => {
    const S = { customEx: [{ id: 'cu_1', n: 'sled push', bp: 'upper legs', custom: true }] }
    expect(groupWeightsOf({ id: 'cu_1' }, S)).toEqual({ legs: 0.4 })
  })
})

describe('mainGroupOf', () => {
  it('the hardest-worked group, the busier one on a tie, cardio apart', () => {
    expect(mainGroupOf({ id: '0025' })).toBe('chest')
    // deadlift: glutes, hamstrings and lower back all 1; legs has more of it
    expect(mainGroupOf({ id: '0032' })).toBe('legs')
    expect(mainGroupOf({ id: '2197' })).toBe('cardio')
  })
})

describe('groupSetsOf', () => {
  it('working sets only: no warm-ups, nothing not ticked, no cardio', () => {
    const w = { entries: [
      { id: '0043', sets: [...sets(2, { warmup: true }), ...sets(5), { w: 120, r: 5, done: false }] },
      { id: '0025', sets: sets(3) },
      { id: '2197', target: { mode: 'cardio' }, sets: [{ min: 20, done: true }] },
    ] }
    expect(groupSetsOf([w])).toEqual({ chest: 3, back: 2, shoulders: 1.2, arms: 1.2, core: 2, legs: 5 })
    expect(groupsTrained(w)).toEqual(['legs', 'chest', 'back', 'core', 'shoulders', 'arms'])
    expect(cardioMinutes(w)).toBe(20)
    expect(Object.keys(groupSetsOf([]))).toEqual(GROUP_IDS)
  })
  it('counts the sets the maps count', () => {
    const w = { entries: [{ id: '0334', sets: [...sets(3), ...sets(1, { warmup: true })] }] }
    expect(loadOfWorkouts([w])['side-delts']).toBe(3)
    expect(groupSetsOf([w]).shoulders).toBe(3)
  })
})

describe('isCardioEntry and exerciseName', () => {
  it('by the target\'s mode, the catalogue, or the profile\'s own exercise', () => {
    expect(isCardioEntry({ id: '0025', target: { min: 10 } })).toBe(true)
    expect(isCardioEntry({ id: '0685' })).toBe(true)
    expect(isCardioEntry({ id: 'cu_row' }, { customEx: [{ id: 'cu_row', bp: 'cardio' }] })).toBe(true)
    expect(isCardioEntry({ id: '0025' })).toBe(false)
  })
  it('the profile\'s name, the catalogue\'s, the entry\'s snapshot', () => {
    expect(exerciseName('0025')).toBe('barbell bench press')
    expect(exerciseName('cu_1', { customEx: [{ id: 'cu_1', n: 'my press' }] })).toBe('my press')
    expect(exerciseName('gone', {}, { id: 'gone', exercise: { n: 'old curl' } })).toBe('old curl')
  })
})
