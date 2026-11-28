// Working sets per muscle group (chest, back, shoulders, arms, core, legs: lib/muscle-filter.js),
// for the assistant's weekly and daily contexts (lib/week-review.js, lib/training-context.js).
//
// Built on the muscle model every muscle map and the MCP tool muscle_balance read (lib/muscles.js
// loadOf): an exercise credits each muscle a weight, 1 for a prime mover and less for a helper. A
// set counts towards a group as much as its most worked muscle in that group, never more than one
// set: a set of squats is one set of legs (not three, for quads, glutes and adductors) and four
// tenths of a set of core and of back. Warm-ups and sets not ticked off do not count, as on the
// maps. Cardio is time, not sets, so a cardio exercise counts nowhere here (cardioMinutes).
import { loadOf } from './muscles.js'
import { MUSCLE_GROUPS } from './muscle-filter.js'
import { isWarmupRow } from './workout-model.js'
import { modeOf } from './history.js'
import { EXIDX } from './exercises.js'

export const GROUP_IDS = MUSCLE_GROUPS.map(g => g.id)
const round1 = x => Math.round(x * 10) / 10

// The profile's own exercise for an id, so its muscles count (the catalogue index holds only the
// built-in ones), unless the entry carries its own snapshot. The same rule as muscle_balance.
const customOf = (S, id) => (Array.isArray(S?.customEx) ? S.customEx : []).find(c => c && c.id === id) || null

/** What one set of entry `e` gives each group, 0 to 1: { chest: 1, shoulders: 0.4, … }, only the groups it reaches. */
export function groupWeightsOf(e, S) {
  if (!e || e.id == null) return {}
  const one = loadOf([{ id: e.id, ex: e.exercise || customOf(S, e.id) || e, sets: 1 }])
  const out = {}
  for (const g of MUSCLE_GROUPS) {
    const w = Math.max(0, ...g.muscles.map(m => Number(one[m]) || 0))
    if (w > 0) out[g.id] = Math.min(1, w)
  }
  return out
}

/** The group an exercise is mostly for: the one it works hardest, the busier one on a tie. Null for none. */
export function mainGroupOf(e, S) {
  if (isCardioEntry(e, S)) return 'cardio'
  const one = loadOf([{ id: e.id, ex: e.exercise || customOf(S, e.id) || e, sets: 1 }])
  let best = null
  for (const g of MUSCLE_GROUPS) {
    const max = Math.max(0, ...g.muscles.map(m => Number(one[m]) || 0))
    const sum = g.muscles.reduce((n, m) => n + (Number(one[m]) || 0), 0)
    if (max > 0 && (!best || max > best.max || (max === best.max && sum > best.sum))) best = { id: g.id, max, sum }
  }
  return best ? best.id : null
}

/** Whether an entry is cardio (minutes and speed): by its target's mode, else the exercise. */
export function isCardioEntry(e, S) {
  if (!e) return false
  if (modeOf({ ...(e.target || {}), id: e.id }) === 'cardio') return true
  return customOf(S, e.id)?.bp === 'cardio'
}

/** The sets of an entry that count: ticked off, not warm-ups. */
export const workingSets = e => (Array.isArray(e?.sets) ? e.sets : []).filter(s => s && s.done && !isWarmupRow(s))

/** Working sets per group over `workouts`: { chest: 9, back: 12.4, … }, every group present, to a tenth. */
export function groupSetsOf(workouts, S) {
  const out = Object.fromEntries(GROUP_IDS.map(id => [id, 0]))
  for (const w of Array.isArray(workouts) ? workouts : []) {
    for (const e of Array.isArray(w?.entries) ? w.entries : []) {
      if (isCardioEntry(e, S)) continue
      const n = workingSets(e).length
      if (!n) continue
      for (const [g, x] of Object.entries(groupWeightsOf(e, S))) out[g] += n * x
    }
  }
  for (const id of GROUP_IDS) out[id] = round1(out[id])
  return out
}

/** The groups a workout trained, at least one full set's worth, hardest first. */
export function groupsTrained(w, S) {
  const sets = groupSetsOf([w], S)
  return GROUP_IDS.filter(id => sets[id] >= 1).sort((a, b) => sets[b] - sets[a])
}

/** Cardio minutes of a workout: the minutes of its ticked-off cardio sets. */
export function cardioMinutes(w, S) {
  let min = 0
  for (const e of Array.isArray(w?.entries) ? w.entries : []) {
    if (!isCardioEntry(e, S)) continue
    for (const s of workingSets(e)) min += Number(s.min) > 0 ? Number(s.min) : Number(s.sec) > 0 ? Number(s.sec) / 60 : 0
  }
  return Math.round(min)
}

/** An exercise's name: the profile's own, the catalogue's, or what the logged entry kept of it. */
export function exerciseName(id, S, e = null) {
  return customOf(S, id)?.n || EXIDX[id]?.n || e?.exercise?.n || e?.n || String(id || 'exercise')
}
