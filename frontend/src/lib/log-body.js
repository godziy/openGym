// A body check-in described rather than typed in ("72.4 kg this morning, 18.2 % body fat, 34.1 kg
// muscle" read off a scale's report) turned into what the app's own check-in would have saved: a
// weigh-in on its day (lib/weigh-ins.js) and that day's body measurements (lib/measurements.js),
// with a field of the profile's own made for a number the app has no built-in for (skeletal muscle
// mass, visceral fat, a score). Written for the MCP server's log_body tool and kept here, pure and
// beside its test, because it decides what lands in the profile.
//
// Nothing is guessed: a key that is no built-in, a unit that does not fit the field it names, a
// reading no body has, all come back as problems, every one at once.
import { addWeighIn, cleanTime, timeOf } from './weigh-ins.js'
import {
  MEASUREMENT_FIELDS, MEASUREMENT_KEYS, DEFAULT_MEASUREMENT_KEYS, CUSTOM_MEASUREMENT_UNITS, MEASUREMENT_NOTE_MAX,
  builtinUnit, inMeasurementRange, pairKeys, normalizeMeasurementEntry, emptyMeasurement, lengthUnitOf,
  sameMeasurementKind, fromCsvUnit, customDisplayValue, measurementValue, bpProblem,
} from './measurements.js'
import { importId } from './import-csv.js'

const LB_TO_KG = 0.45359237
export const BODY_LIMITS = { maxWeightKg: 700, maxLengthCm: 400, maxCustom: 30, maxFields: 60, maxNumber: 100000 }
const ISO = /^\d{4}-\d{2}-\d{2}$/
const localIso = t => {
  const d = new Date(t)
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const nameKey = n => String(n || '').toLowerCase().replace(/\s+/g, ' ').trim()
const BUILTIN_NAMES = new Map(MEASUREMENT_FIELDS.flatMap(f => [[nameKey(f.label), f.key], [nameKey(f.key), f.key]]))

/** The built-in fields a caller can name, with the unit each is given in. */
export const BODY_FIELDS = MEASUREMENT_FIELDS.map(f => ({ key: f.key, label: f.label, unit: builtinUnit(f.key) || 'length' }))

/**
 * Log a described check-in into profile `S` (mutated).
 *
 * `input`: { date: 'YYYY-MM-DD', time?: 'HH:MM', weight?, unit?: 'kg'|'lb',
 *   measurements?: { waist: 82, bodyFat: 18.2, … }   built-in keys (BODY_FIELDS); lengths in `lengthUnit`
 *   lengthUnit?: 'cm'|'in',
 *   custom?: [{ name, value, unit?: 'kg'|'lb'|'%'|'cm'|'in'|'none' }],   the profile's own fields, made when new
 *   note? }
 *
 * Returns { problems } and leaves `S` alone, or { date, weight, measurements, created }: what was
 * written, in the units the profile shows it in. A day's weigh-in at the same time is corrected and
 * the day's measurements are one check-in: a second call for the day fills in or replaces the
 * fields it names and keeps the others.
 */
export function logBody(S, input, { now = Date.now() } = {}) {
  const problems = []
  const today = localIso(now)
  const date = input?.date
  if (typeof date !== 'string' || !ISO.test(date) || localIso(new Date(date + 'T12:00:00')) !== date) {
    problems.push({ field: 'date', problem: 'must be a real YYYY-MM-DD date' })
  } else if (date > today) problems.push({ field: 'date', problem: 'is in the future' })
  const time = input?.time == null ? null : cleanTime(input.time)
  if (input?.time != null && !time) problems.push({ field: 'time', problem: 'must be HH:MM (24 h)' })

  // ---- the weigh-in ----
  const profileUnit = S.unit === 'lb' ? 'lb' : 'kg'
  const unit = input?.unit == null ? profileUnit : input.unit
  if (unit !== 'kg' && unit !== 'lb') problems.push({ field: 'unit', problem: "must be 'kg' or 'lb'" })
  let weight = null
  if (input?.weight != null) {
    const w = num(input.weight)
    const kg = w == null ? null : unit === 'lb' ? w * LB_TO_KG : w
    if (kg == null || !(kg > 0) || kg >= BODY_LIMITS.maxWeightKg) problems.push({ field: 'weight', problem: 'must be a body weight (more than 0)' })
    else weight = unit === profileUnit ? w : unit === 'lb' ? kg : kg / LB_TO_KG
  }

  // ---- the built-in measurements ----
  const lengthUnit = input?.lengthUnit == null ? lengthUnitOf(S) : input.lengthUnit
  if (lengthUnit !== 'cm' && lengthUnit !== 'in') problems.push({ field: 'lengthUnit', problem: "must be 'cm' or 'in'" })
  const given = input?.measurements && typeof input.measurements === 'object' && !Array.isArray(input.measurements) ? input.measurements : {}
  const builtins = {}
  for (const [key, raw] of Object.entries(given)) {
    if (raw == null) continue
    const field = 'measurements.' + key
    if (!MEASUREMENT_KEYS.includes(key)) {
      problems.push({ field, problem: 'no such built-in measurement; give it under custom with a name and a unit, or use one of: ' + MEASUREMENT_KEYS.join(', ') })
      continue
    }
    const v = num(raw), fixed = builtinUnit(key)
    if (v == null) { problems.push({ field, problem: 'must be a number' }); continue }
    if (fixed === '%') {
      if (v < 0 || v > 100) { problems.push({ field, problem: 'percent, 0–100' }); continue }
      builtins[key] = v
    } else if (fixed) {
      if (!inMeasurementRange(key, v)) { problems.push({ field, problem: `not a ${fixed} reading a person has` }); continue }
      builtins[key] = v
    } else {
      const cm = lengthUnit === 'in' ? v * 2.54 : v
      if (!(cm > 0) || cm > BODY_LIMITS.maxLengthCm) { problems.push({ field, problem: `a length in ${lengthUnit}, more than 0` }); continue }
      builtins[key] = cm
    }
  }

  // ---- the profile's own fields ----
  const defs = (Array.isArray(S.customMeasurements) ? S.customMeasurements : []).filter(c => c && c.id)
  const made = []
  const customs = []
  const list = Array.isArray(input?.custom) ? input.custom : []
  if (list.length > BODY_LIMITS.maxCustom) problems.push({ field: 'custom', problem: `at most ${BODY_LIMITS.maxCustom}` })
  list.slice(0, BODY_LIMITS.maxCustom).forEach((c, i) => {
    const field = `custom[${i}]`
    const name = String(c?.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!name) { problems.push({ field: field + '.name', problem: 'a name for the field' }); return }
    if (BUILTIN_NAMES.has(nameKey(name))) {
      problems.push({ field: field + '.name', problem: `"${name}" is a built-in: give it as measurements.${BUILTIN_NAMES.get(nameKey(name))}` })
      return
    }
    const v = num(c?.value)
    if (v == null) { problems.push({ field: field + '.value', problem: 'must be a number' }); return }
    const known = [...defs, ...made].find(d => nameKey(d.name) === nameKey(name))
    const said = c?.unit == null ? null : c.unit
    if (said != null && !CUSTOM_MEASUREMENT_UNITS.includes(said)) {
      problems.push({ field: field + '.unit', problem: 'one of ' + CUSTOM_MEASUREMENT_UNITS.join(', ') })
      return
    }
    if (customs.some(x => x.def.id === (known?.id ?? ''))) { problems.push({ field: field + '.name', problem: 'named twice' }); return }
    let def = known
    if (!def) {
      if (said == null) { problems.push({ field: field + '.unit', problem: `needed for a new field: one of ${CUSTOM_MEASUREMENT_UNITS.join(', ')} ('none' for a score or a count)` }); return }
      if (defs.length + made.length >= BODY_LIMITS.maxFields) { problems.push({ field, problem: 'too many fields of your own already' }); return }
      // From the name: the same field made by two calls before a sync is one field.
      def = { id: importId('bm', nameKey(name)), name, enabled: true, unit: said }
      made.push(def)
    }
    // A field without a unit is an old one in cm. What is said has to be its kind of unit.
    const defUnit = CUSTOM_MEASUREMENT_UNITS.includes(def.unit) ? def.unit : 'cm'
    const inUnit = said ?? defUnit
    if (!sameMeasurementKind(inUnit, defUnit)) {
      problems.push({ field: field + '.unit', problem: `"${def.name}" is kept in ${defUnit === 'none' ? 'plain numbers' : defUnit}; ${inUnit === 'none' ? 'a plain number' : inUnit} is another kind of reading` })
      return
    }
    const stored = fromCsvUnit(v, inUnit)
    const ok = inUnit === '%' ? v >= 0 && v <= 100 : inUnit === 'none' ? v >= 0 && v <= BODY_LIMITS.maxNumber : v > 0 && v <= BODY_LIMITS.maxNumber
    if (!ok) { problems.push({ field: field + '.value', problem: inUnit === '%' ? 'percent, 0–100' : inUnit === 'none' ? 'must be 0 or more' : 'must be more than 0' }); return }
    customs.push({ def, stored, defUnit })
  })

  const noteRaw = typeof input?.note === 'string' ? input.note.trim() : ''
  if (noteRaw.length > MEASUREMENT_NOTE_MAX) problems.push({ field: 'note', problem: `at most ${MEASUREMENT_NOTE_MAX} characters` })
  const measured = Object.keys(builtins).length > 0 || customs.length > 0
  if (!problems.length && weight == null && !measured) problems.push({ field: 'weight', problem: 'nothing to log: give a weight, a measurement or a field of your own' })

  // Blood pressure is one reading: the pair as the day would hold it after this.
  if (!problems.length && ['bpSys', 'bpDia', 'pulse'].some(k => k in builtins)) {
    const prev = (Array.isArray(S.measurements) ? S.measurements : []).find(e => e?.d === date)
    const of = k => (k in builtins ? builtins[k] : measurementValue(prev, k))
    const bad = bpProblem({ sys: of('bpSys'), dia: of('bpDia'), pulse: of('pulse') })
    if (bad) problems.push({ field: 'measurements.bpSys', problem: bad === 'pair' ? 'blood pressure is both numbers, systolic and diastolic' : bad === 'order' ? 'systolic is the higher number' : 'not a reading a person has' })
  }
  if (problems.length) return { problems }

  // ---- write ----
  const out = { date, weight: null, measurements: [], created: made.map(d => d.name) }
  if (weight != null) {
    // A check-in for today without a time was taken now; one for an earlier day has no time.
    const at = time || (date === today ? timeOf(now) : null)
    const r = addWeighIn(S, { d: date, at, w: weight, t: now })
    out.weight = { value: r.w, unit: profileUnit, ...(r.at ? { time: r.at } : {}) }
  }
  if (measured) {
    S.customMeasurements = [...defs, ...made.map(d => ({ ...d }))]
    S.measurements = Array.isArray(S.measurements) ? S.measurements : []
    const i = S.measurements.findIndex(e => e?.d === date)
    const raw = { ...(i >= 0 ? normalizeMeasurementEntry(S.measurements[i], S.customMeasurements) : emptyMeasurement(date, S.customMeasurements)), ...builtins, t: now }
    if (noteRaw) raw.note = noteRaw
    const others = new Map((raw.other || []).map(o => [o.id, o]))
    for (const c of customs) others.set(c.def.id, { id: c.def.id, name: c.def.name, value: c.stored, ...(CUSTOM_MEASUREMENT_UNITS.includes(c.def.unit) ? { unit: c.def.unit } : {}) })
    raw.other = [...others.values()]
    const entry = normalizeMeasurementEntry(raw, S.customMeasurements)
    if (i >= 0) S.measurements[i] = entry; else S.measurements.push(entry)
    S.measurements.sort((a, b) => String(a.d).localeCompare(String(b.d)))
    // A built-in that is switched off is not on the form: logged, it is switched on (blood
    // pressure's three keys go together, as its one switch has it).
    const on = new Set(Array.isArray(S.measurementEnabled) ? S.measurementEnabled : DEFAULT_MEASUREMENT_KEYS)
    for (const key of Object.keys(builtins)) {
      const pair = MEASUREMENT_FIELDS.find(f => f.key === key)?.pair
      for (const k of pair ? pairKeys(pair) : [key]) on.add(k)
    }
    S.measurementEnabled = [...on]
    for (const key of Object.keys(builtins)) {
      const fixed = builtinUnit(key)
      out.measurements.push({ key, value: fixed ? entry[key] : Math.round((lengthUnitOf(S) === 'in' ? entry[key] / 2.54 : entry[key]) * 10) / 10, unit: fixed || lengthUnitOf(S) })
    }
    for (const c of customs) {
      const row = entry.other.find(o => o.id === c.def.id)
      out.measurements.push({ name: c.def.name, value: customDisplayValue(row?.value ?? null, c.def.unit), unit: c.defUnit })
    }
    if (entry.note) out.note = entry.note
  }
  // What a device's own save stamps (useStore persist), as log-workout.js does.
  S._ts = Math.max(now, (Number(S._ts) || 0) + 1)
  return out
}
