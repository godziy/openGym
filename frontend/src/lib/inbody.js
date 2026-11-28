// Body-composition scans from an InBody device, read from the CSV its app exports ("InBody-<date>.csv",
// one row per scan) and kept inside the day's body check-in (lib/measurements.js `scan`), so they
// sync, back up and stay behind the same token category as every other measurement.
//
// Everything here is pure: the file's columns, reading a file, putting scans into a profile, and
// what the Body composition screen works out from them (changes, where a value stands among the
// scans on file, left against right, the parts of the weight). The numbers are the device's own:
// kilograms, litres and its own decimals, whatever unit the profile weighs in.
import { addWeighIn, cleanTime } from './weigh-ins.js'
import { normalizeMeasurementEntry, emptyMeasurement, cleanScan } from './measurements.js'

const LB_PER_KG = 2.2046226218
export const INBODY_SRC = 'inbody'
export const INBODY_LIMITS = { maxRows: 400, maxBytes: 400000 }

// `col` is the column's name in the file without its unit, lower case. `dir`: +1 a rise is good,
// -1 a fall is good, 0 neither. `du` is the unit of a change when it differs from the value's.
// `calc` fields are worked out here and never read from a file.
export const INBODY_FIELDS = [
  { key: 'w', col: 'weight', label: 'Body weight', unit: 'kg', dp: 1, dir: 0, group: 'composition' },
  { key: 'smm', col: 'skeletal muscle mass', label: 'Skeletal muscle mass', short: 'Muscle', unit: 'kg', dp: 1, dir: 1, group: 'composition' },
  { key: 'slm', col: 'soft lean mass', label: 'Soft lean mass', unit: 'kg', dp: 1, dir: 1, group: 'composition' },
  { key: 'fat', col: 'body fat mass', label: 'Body fat mass', short: 'Fat', unit: 'kg', dp: 1, dir: -1, group: 'composition' },
  { key: 'pbf', col: 'percent body fat', label: 'Percent body fat', short: 'Body fat', unit: '%', du: 'pts', dp: 1, dir: -1, group: 'composition' },
  { key: 'ffm', calc: true, label: 'Fat-free mass', unit: 'kg', dp: 1, dir: 1, group: 'composition' },
  { key: 'tbw', col: 'total body water', label: 'Total body water', short: 'Water', unit: 'L', dp: 1, dir: 0, group: 'composition' },
  { key: 'icw', col: 'intracellular water', label: 'Intracellular water', unit: 'L', dp: 1, dir: 0, group: 'composition' },
  { key: 'ecw', col: 'extracellular water', label: 'Extracellular water', unit: 'L', dp: 1, dir: 0, group: 'composition' },
  { key: 'ecwr', col: 'ecw ratio', label: 'Extracellular water ratio', unit: '', dp: 3, dir: 0, group: 'composition' },
  { key: 'prot', col: 'protein', label: 'Protein', unit: 'kg', dp: 1, dir: 0, group: 'composition' },
  { key: 'min', col: 'mineral', label: 'Mineral', unit: 'kg', dp: 2, dir: 0, group: 'composition' },
  { key: 'bmc', col: 'bone mineral content', label: 'Bone mineral content', unit: 'kg', dp: 2, dir: 0, group: 'composition' },
  { key: 'bcm', col: 'body cell mass', label: 'Body cell mass', unit: 'kg', dp: 1, dir: 1, group: 'composition' },

  { key: 'score', col: 'inbody score', label: 'InBody score', short: 'Score', unit: 'pts', dp: 0, dir: 1, group: 'indices' },
  { key: 'bmi', col: 'bmi', label: 'BMI', unit: 'kg/m²', dp: 1, dir: 0, group: 'indices' },
  { key: 'smi', col: 'smi', label: 'Skeletal muscle index', short: 'SMI', unit: 'kg/m²', dp: 1, dir: 1, group: 'indices' },
  { key: 'bmr', col: 'basal metabolic rate', label: 'Basal metabolic rate', short: 'BMR', unit: 'kcal', dp: 0, dir: 0, group: 'indices' },
  { key: 'vfl', col: 'visceral fat level', label: 'Visceral fat level', short: 'Visceral fat', unit: '', dp: 0, dir: -1, group: 'indices' },
  { key: 'vfa', col: 'visceral fat area', label: 'Visceral fat area', unit: 'cm²', dp: 1, dir: -1, group: 'indices' },
  { key: 'whr', col: 'waist hip ratio', label: 'Waist to hip ratio', unit: '', dp: 2, dir: 0, group: 'indices' },
  { key: 'waist', col: 'waist circumference', label: 'Waist circumference', unit: 'cm', dp: 1, dir: 0, group: 'indices' },
  { key: 'age', col: 'inbody age', label: 'InBody age', unit: '', dp: 0, dir: 0, group: 'indices' },
  { key: 'pha', col: 'whole body phase angle', label: 'Whole body phase angle', unit: '°', dp: 1, dir: 1, group: 'indices' },
  { key: 'mfr', calc: true, label: 'Muscle to fat ratio', unit: '', dp: 2, dir: 1, group: 'indices' },

  { key: 'ra', col: 'right arm lean mass', label: 'Right arm', unit: 'kg', dp: 2, dir: 1, group: 'lean' },
  { key: 'la', col: 'left arm lean mass', label: 'Left arm', unit: 'kg', dp: 2, dir: 1, group: 'lean' },
  { key: 'tr', col: 'trunk lean mass', label: 'Trunk', unit: 'kg', dp: 1, dir: 1, group: 'lean' },
  { key: 'rl', col: 'right leg lean mass', label: 'Right leg', unit: 'kg', dp: 2, dir: 1, group: 'lean' },
  { key: 'll', col: 'left leg lean mass', label: 'Left leg', unit: 'kg', dp: 2, dir: 1, group: 'lean' },
  { key: 'legl', col: 'leg lean mass', label: 'Both legs', unit: 'kg', dp: 1, dir: 1, group: 'lean' },
  { key: 'legm', col: 'leg muscle level', label: 'Leg muscle level', unit: '', dp: 0, dir: 1, group: 'lean' },

  { key: 'raf', col: 'right arm fat mass', label: 'Right arm', unit: 'kg', dp: 1, dir: -1, group: 'fat' },
  { key: 'laf', col: 'left arm fat mass', label: 'Left arm', unit: 'kg', dp: 1, dir: -1, group: 'fat' },
  { key: 'trf', col: 'trunk fat mass', label: 'Trunk', unit: 'kg', dp: 1, dir: -1, group: 'fat' },
  { key: 'rlf', col: 'right leg fat mass', label: 'Right leg', unit: 'kg', dp: 1, dir: -1, group: 'fat' },
  { key: 'llf', col: 'left leg fat mass', label: 'Left leg', unit: 'kg', dp: 1, dir: -1, group: 'fat' },

  { key: 'rae', col: 'right arm ecw ratio', label: 'Right arm', unit: '', dp: 3, dir: 0, group: 'water' },
  { key: 'lae', col: 'left arm ecw ratio', label: 'Left arm', unit: '', dp: 3, dir: 0, group: 'water' },
  { key: 'tre', col: 'trunk ecw ratio', label: 'Trunk', unit: '', dp: 3, dir: 0, group: 'water' },
  { key: 'rle', col: 'right leg ecw ratio', label: 'Right leg', unit: '', dp: 3, dir: 0, group: 'water' },
  { key: 'lle', col: 'left leg ecw ratio', label: 'Left leg', unit: '', dp: 3, dir: 0, group: 'water' },

  // The device's own balance verdicts, kept as the codes it writes.
  { key: 'up', col: 'upper', label: 'Upper body', unit: '', dp: 0, dir: 0, group: 'codes' },
  { key: 'lo', col: 'lower', label: 'Lower body', unit: '', dp: 0, dir: 0, group: 'codes' },
  { key: 'ul', col: 'upper-lower', label: 'Upper to lower', unit: '', dp: 0, dir: 0, group: 'codes' },
]
const BY_KEY = new Map(INBODY_FIELDS.map(f => [f.key, f]))
const BY_COL = new Map(INBODY_FIELDS.filter(f => f.col).map(f => [f.col, f]))
export const inbodyField = key => BY_KEY.get(key) || null
/** The five parts the device measures one by one. Lean mass is `<part>`, fat mass `<part>f`. */
export const INBODY_PARTS = ['ra', 'la', 'tr', 'rl', 'll']

const colName = h => String(h || '').replace(/^﻿/, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\.$/, '').replace(/\s+/g, ' ').trim().toLowerCase()

// One line of a CSV: quoted cells, doubled quotes inside them.
function cells(line) {
  const out = []
  let cur = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++ } else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') quoted = true
    else if (c === ',') { out.push(cur); cur = '' } else cur += c
  }
  out.push(cur)
  return out.map(x => x.trim())
}

// "20260310071500": the device's stamp, local time, to the second.
function stampOf(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/.exec(String(raw || '').replace(/[-:T\s/.]/g, ''))
  if (!m) return null
  const [, y, mo, d, h, mi] = m
  const day = new Date(+y, +mo - 1, +d)
  if (day.getFullYear() !== +y || day.getMonth() !== +mo - 1 || day.getDate() !== +d || +y < 1990) return null
  const at = h != null ? cleanTime(`${h}:${mi}`) : null
  if (h != null && !at) return null
  return { d: `${y}-${mo}-${d}`, at }
}

/**
 * Reads an InBody CSV export. Returns { scans, problems, unknown }:
 *   scans     [{ d: 'YYYY-MM-DD', at: 'HH:MM' | null, dev?, v: { <key>: number } }], newest first,
 *             one per day (the later one of a day that has two)
 *   problems  what could not be read, in words, each naming its row
 *   unknown   the columns of the file this app has no place for
 * A cell with "-" or nothing in it is a value the device did not measure and is left out.
 */
export function parseInbodyCsv(text, { now = Date.now() } = {}) {
  const problems = []
  const src = String(text ?? '')
  if (src.length > INBODY_LIMITS.maxBytes) return { scans: [], problems: ['The file is too large to be an InBody export.'], unknown: [] }
  const lines = src.split(/\r\n|\n|\r/).filter(l => l.trim() !== '')
  if (lines.length < 2) return { scans: [], problems: ['The file has no rows.'], unknown: [] }
  const head = cells(lines[0]).map(colName)
  const dateAt = head.indexOf('date')
  const fields = head.map(h => BY_COL.get(h) || null)
  if (dateAt < 0 || !fields.some(f => f && f.key !== 'w')) {
    return { scans: [], problems: ['This is not an InBody export: it needs a Date column and the InBody measurements.'], unknown: [] }
  }
  const devAt = head.indexOf('measurement device')
  const unknown = head.filter((h, i) => h && i !== dateAt && i !== devAt && !fields[i])
  const today = new Date(now)
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const byDay = new Map()
  lines.slice(1, 1 + INBODY_LIMITS.maxRows).forEach((line, n) => {
    const row = cells(line), rowNo = n + 2
    const stamp = stampOf(row[dateAt])
    if (!stamp) { problems.push(`Row ${rowNo}: "${String(row[dateAt] || '').slice(0, 24)}" is not a date.`); return }
    if (stamp.d > todayIso) { problems.push(`Row ${rowNo}: ${stamp.d} is in the future.`); return }
    const v = {}
    fields.forEach((f, i) => {
      if (!f) return
      const cell = row[i]
      if (cell == null || cell === '' || cell === '-') return
      const x = Number(cell)
      if (!Number.isFinite(x) || x < 0) { problems.push(`Row ${rowNo}: ${f.label} "${String(cell).slice(0, 16)}" is not a number.`); return }
      v[f.key] = x
    })
    if (!Object.keys(v).some(k => k !== 'w')) { problems.push(`Row ${rowNo}: no measurements.`); return }
    const scan = { ...stamp, v }
    const dev = devAt >= 0 ? String(row[devAt] || '').slice(0, 20) : ''
    if (dev) scan.dev = dev
    const had = byDay.get(stamp.d)
    if (!had || String(had.at || '') <= String(stamp.at || '')) byDay.set(stamp.d, scan)
  })
  if (lines.length - 1 > INBODY_LIMITS.maxRows) problems.push(`Only the first ${INBODY_LIMITS.maxRows} rows were read.`)
  const scans = [...byDay.values()].sort((a, b) => (b.d + (b.at || '')).localeCompare(a.d + (a.at || '')))
  return { scans, problems, unknown }
}

const sameScan = (a, b) => !!a && !!b && a.at === b.at && JSON.stringify(Object.entries(a.v).sort()) === JSON.stringify(Object.entries(b.v).sort())

/**
 * Puts scans (parseInbodyCsv's) into profile `S` (mutated): each into its day's check-in, and its
 * weight into the weight log at the scan's time. A scan already there unchanged is left alone, so
 * a file with the whole history can be imported again and only the new row lands.
 * Returns { added, updated, unchanged, dates } (dates: the days written, newest first).
 */
export function importInbody(S, scans, { now = Date.now() } = {}) {
  const out = { added: 0, updated: 0, unchanged: 0, dates: [] }
  const list = (Array.isArray(scans) ? scans : []).filter(s => s && /^\d{4}-\d{2}-\d{2}$/.test(s.d || ''))
  if (!list.length) return out
  S.measurements = Array.isArray(S.measurements) ? S.measurements : []
  const custom = Array.isArray(S.customMeasurements) ? S.customMeasurements : []
  const lb = S.unit === 'lb'
  let stamp = Math.max(now, (Number(S._ts) || 0) + 1)
  for (const s of list) {
    const scan = cleanScan({ src: INBODY_SRC, at: s.at, v: s.v })
    if (!scan) continue
    const i = S.measurements.findIndex(e => e?.d === s.d)
    const had = i >= 0 ? cleanScan(S.measurements[i].scan) : null
    if (sameScan(had, scan)) { out.unchanged++; continue }
    const base = i >= 0 ? normalizeMeasurementEntry(S.measurements[i], custom) : emptyMeasurement(s.d, custom)
    const entry = normalizeMeasurementEntry({ ...base, scan, t: stamp }, custom)
    if (i >= 0) S.measurements[i] = entry; else S.measurements.push(entry)
    if (scan.v.w > 0) {
      // Its own id, so the same scan read again corrects its reading and never adds a second one.
      const id = 'ib' + s.d.replace(/-/g, '') + (scan.at || '').replace(':', '')
      addWeighIn(S, { d: s.d, at: scan.at || null, w: lb ? scan.v.w * LB_PER_KG : scan.v.w, t: stamp, id })
    }
    if (had) out.updated++; else out.added++
    out.dates.push(s.d)
    stamp++
  }
  if (out.dates.length) {
    S.measurements.sort((a, b) => String(a.d).localeCompare(String(b.d)))
    out.dates.sort().reverse()
    // What a device's own save stamps (useStore persist), as log-body.js does.
    S._ts = stamp
  }
  return out
}

const round = (x, dp) => +x.toFixed(dp)

/**
 * The scans of a profile, newest first: [{ d, at, t, v }]. `t` is the scan's local time in ms and
 * `v` its values with the two worked out here beside them: fat-free mass (weight less fat) and
 * the muscle to fat ratio.
 */
export function inbodyScans(S) {
  const out = []
  for (const e of Array.isArray(S?.measurements) ? S.measurements : []) {
    const scan = e?.scan?.src === INBODY_SRC ? cleanScan(e.scan) : null
    if (!scan) continue
    const v = { ...scan.v }
    if (v.w > 0 && v.fat >= 0 && v.fat != null) v.ffm = round(round(v.w, 1) - round(v.fat, 1), 1)
    if (v.smm > 0 && v.fat > 0) v.mfr = round(v.smm / v.fat, 2)
    out.push({ d: e.d, at: scan.at || null, t: new Date(`${e.d}T${scan.at || '12:00'}:00`).getTime(), v })
  }
  return out.sort((a, b) => b.t - a.t)
}

/** Removes the scan of day `d` from `S` (mutated); the day's other measurements stay. */
export function removeInbodyScan(S, d, { now = Date.now() } = {}) {
  const i = (Array.isArray(S?.measurements) ? S.measurements : []).findIndex(e => e?.d === d && e.scan)
  if (i < 0) return false
  const custom = Array.isArray(S.customMeasurements) ? S.customMeasurements : []
  const { scan, ...rest } = normalizeMeasurementEntry(S.measurements[i], custom)
  S.measurements[i] = { ...rest, t: Math.max(now, (Number(rest.t) || 0) + 1) }
  return true
}

/** A value as the screen prints it: to its field's decimals. */
export const inbodyText = (key, v) => (v == null || !Number.isFinite(v) ? '' : v.toFixed(BY_KEY.get(key)?.dp ?? 1))

/**
 * The change of `key` from scan `prev` to `cur`: { diff, tone } or null when either has no value.
 * `diff` is the difference of the two values as they are printed, never of longer decimals, so the
 * screen's own figures always add up. `tone`: 'good', 'bad' or 'flat' (no change, or a field where
 * neither direction is better).
 */
export function inbodyDelta(key, cur, prev) {
  const f = BY_KEY.get(key), a = cur?.v?.[key], b = prev?.v?.[key]
  if (!f || a == null || b == null) return null
  const diff = round(round(a, f.dp) - round(b, f.dp), f.dp)
  const tone = diff === 0 || !f.dir ? 'flat' : (diff > 0) === (f.dir > 0) ? 'good' : 'bad'
  return { diff, tone }
}

/** Lowest and highest of `key` across the scans, or null when none has it. */
export function inbodyRange(scans, key) {
  const xs = scans.map(s => s.v[key]).filter(x => x != null)
  return xs.length ? { lo: Math.min(...xs), hi: Math.max(...xs), n: xs.length } : null
}

/** Where `v` stands in its range, 0 to 1 (a half when every scan has the same value). */
export const inbodyPosition = (range, v) => (!range || v == null ? null : range.hi === range.lo ? 0.5 : (v - range.lo) / (range.hi - range.lo))

/** The shade step of a body part, 1 (the lowest on file) to 4 (the highest); 0 with no value. */
export function inbodyLevel(scans, key, v) {
  const p = inbodyPosition(inbodyRange(scans, key), v)
  return p == null ? 0 : 1 + Math.round(3 * p)
}

/**
 * Left against right for 'arms' or 'legs' (lean mass): { side: 'left' | 'right' | 'even', diff, pct },
 * `diff` in kg and `pct` of the two sides' mean, or null when a side is missing.
 */
export function inbodyBalance(scan, limbs) {
  const [L, R] = limbs === 'arms' ? ['la', 'ra'] : ['ll', 'rl']
  const l = scan?.v?.[L], r = scan?.v?.[R]
  if (!(l > 0) || !(r > 0)) return null
  const diff = round(round(l, 2) - round(r, 2), 2)
  return { side: diff > 0 ? 'left' : diff < 0 ? 'right' : 'even', diff: Math.abs(diff), pct: round(Math.abs(diff) / ((l + r) / 2) * 100, 1) }
}

/**
 * What the weight is made of, as the device splits it: water, protein, mineral and fat. Null when
 * a part is missing, or when the parts do not add up to the weight (to the file's own rounding),
 * because a bar that does not sum to its total is worse than no bar.
 */
export function inbodyParts(scan) {
  const v = scan?.v || {}
  const parts = ['tbw', 'prot', 'min', 'fat'].map(key => ({ key, value: v[key] }))
  if (parts.some(p => !(p.value >= 0) || p.value == null) || !(v.w > 0)) return null
  const sum = parts.reduce((n, p) => n + p.value, 0)
  return Math.abs(sum - v.w) <= 0.15 ? parts : null
}

/**
 * The one thing to say about a scan against the one before: how weight, muscle and fat moved.
 * { weight, muscle, fat } each { diff, tone } (inbodyDelta), `level` true when the weight moved
 * by 0.3 kg or less. Null with no earlier scan or when one of the three is missing.
 */
export function inbodyFinding(cur, prev) {
  const weight = inbodyDelta('w', cur, prev), muscle = inbodyDelta('smm', cur, prev), fat = inbodyDelta('fat', cur, prev)
  if (!weight || !muscle || !fat) return null
  return { weight, muscle, fat, level: Math.abs(weight.diff) <= 0.3 }
}

/** The keys with a value in at least one scan, and the file's fields no scan has. */
export function inbodyCoverage(scans) {
  const has = new Set(scans.flatMap(s => Object.keys(s.v)))
  return {
    present: INBODY_FIELDS.filter(f => has.has(f.key)).map(f => f.key),
    missing: INBODY_FIELDS.filter(f => !f.calc && !has.has(f.key)).map(f => f.key),
  }
}

/**
 * Which of the body figure's regions (lib/body-geometry.js slugs) belong to which measured part.
 * A region drawn on both sides of the body is split by where its path starts: the figure faces
 * the reader, so what is drawn on the left is the body's right side.
 */
const PART_REGIONS = {
  arm: ['biceps', 'triceps', 'forearm', 'front-delts', 'rear-delts', 'side-delts'],
  trunk: ['chest', 'abs', 'obliques', 'trapezius', 'serratus', 'hip-flexors', 'upper-back', 'lats', 'lower-back'],
  leg: ['quadriceps', 'calves', 'adductors', 'tibialis', 'hamstring', 'gluteal', 'abductors'],
}
export function inbodyFigure(view) {
  const [x0, , w] = String(view?.vb || '0 0 100 100').split(/\s+/).map(Number)
  const mid = x0 + w / 2
  const parts = { ra: [], la: [], tr: [], rl: [], ll: [] }, still = []
  const startX = d => +(/[Mm]\s*(-?[\d.]+)/.exec(d)?.[1] ?? mid)
  for (const [slug, paths] of Object.entries(view?.p || {})) {
    for (const d of paths) {
      if (PART_REGIONS.arm.includes(slug)) parts[startX(d) < mid ? 'ra' : 'la'].push(d)
      else if (PART_REGIONS.trunk.includes(slug)) parts.tr.push(d)
      else if (PART_REGIONS.leg.includes(slug)) parts[startX(d) < mid ? 'rl' : 'll'].push(d)
      else still.push(d)
    }
  }
  return { vb: view?.vb || '0 0 100 100', parts, still }
}
