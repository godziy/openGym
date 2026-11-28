import { describe, expect, it } from 'vitest'
import { logBody, BODY_FIELDS } from './log-body.js'
import { normalizeMeasurementsState, measurementValue, enabledMeasurementFields } from './measurements.js'
import { readingsOf } from './weigh-ins.js'

// Pinned to a morning, local time.
const NOW = new Date('2026-10-20T07:45:00').getTime()
const TODAY = '2026-10-20'
const profile = (over = {}) => ({ unit: 'kg', bodyweight: [], measurements: [], customMeasurements: [], ...over })
const log = (S, input, now = NOW) => logBody(S, { date: TODAY, ...input }, { now })

describe('a weigh-in, as the check-in before a workout logs one', () => {
  it('today without a time was taken now', () => {
    const S = profile()
    const r = log(S, { weight: 72.44 })
    expect(r.weight).toEqual({ value: 72.4, unit: 'kg', time: '07:45' })
    expect(S.bodyweight).toHaveLength(1)
    expect(S.bodyweight[0]).toMatchObject({ d: TODAY, w: 72.4, t: NOW })
    expect(readingsOf(S.bodyweight[0])[0].at).toBe('07:45')
  })
  it('an earlier day has no time unless one is given, and days stay sorted', () => {
    const S = profile({ bodyweight: [{ d: '2026-10-19', w: 73, t: 1 }] })
    log(S, { date: '2026-10-12', weight: 74 })
    expect(S.bodyweight.map(b => b.d)).toEqual(['2026-10-12', '2026-10-19'])
    expect(readingsOf(S.bodyweight[0])[0].at).toBe(null)
    log(S, { date: '2026-10-13', weight: 73.8, time: '06:30' })
    expect(readingsOf(S.bodyweight[1])[0].at).toBe('06:30')
  })
  it('pounds given to a kg profile are converted; the same time again corrects the reading', () => {
    const S = profile()
    expect(log(S, { weight: 160, unit: 'lb', time: '07:00' }).weight.value).toBe(72.6)
    log(S, { weight: 72.1, time: '07:00' })
    expect(readingsOf(S.bodyweight[0])).toHaveLength(1)
    expect(S.bodyweight[0].w).toBe(72.1)
  })
  it('refuses a weight no body has, a date that is not one, the future, and nothing at all', () => {
    const S = profile()
    expect(log(S, { weight: 0 }).problems[0].field).toBe('weight')
    expect(log(S, { weight: 900 }).problems[0].field).toBe('weight')
    expect(log(S, { date: '2026-02-31', weight: 70 }).problems[0].field).toBe('date')
    expect(log(S, { date: '2026-10-21', weight: 70 }).problems[0].problem).toMatch(/future/)
    expect(log(S, {}).problems[0].problem).toMatch(/nothing to log/)
    expect(S.bodyweight).toEqual([])
  })
})

describe('a scale report: body fat, and numbers the app has no built-in for', () => {
  const report = {
    weight: 72.4,
    measurements: { bodyFat: 18.2 },
    custom: [
      { name: 'Skeletal muscle mass', value: 34.1, unit: 'kg' },
      { name: 'Visceral fat level', value: 6, unit: 'none' },
      { name: 'Body water', value: 58.3, unit: '%' },
    ],
  }
  it('body fat is the built-in, switched on; the rest become fields of the profile\'s own', () => {
    const S = profile()
    const r = log(S, report)
    expect(r.problems).toBeUndefined()
    expect(r.created).toEqual(['Skeletal muscle mass', 'Visceral fat level', 'Body water'])
    expect(S.customMeasurements.map(c => [c.name, c.unit, c.enabled])).toEqual([
      ['Skeletal muscle mass', 'kg', true], ['Visceral fat level', 'none', true], ['Body water', '%', true],
    ])
    const e = S.measurements[0]
    expect(e.d).toBe(TODAY)
    expect(e.bodyFat).toBe(18.2)
    expect(measurementValue(e, 'other:' + S.customMeasurements[0].id)).toBe(34.1)
    expect(S.measurementEnabled).toContain('bodyFat')
    expect(enabledMeasurementFields(S).map(f => f.label)).toEqual(expect.arrayContaining(['Body fat', 'Skeletal muscle mass']))
    expect(r.measurements).toEqual([
      { key: 'bodyFat', value: 18.2, unit: '%' },
      { name: 'Skeletal muscle mass', value: 34.1, unit: 'kg' },
      { name: 'Visceral fat level', value: 6, unit: 'none' },
      { name: 'Body water', value: 58.3, unit: '%' },
    ])
    // the shape the app's own normalising keeps as it is
    const again = normalizeMeasurementsState(JSON.parse(JSON.stringify(S)))
    expect(again.measurements).toEqual(S.measurements)
    expect(again.customMeasurements).toEqual(S.customMeasurements)
  })
  it('the next report reuses the fields by name, whatever the case, and makes none', () => {
    const S = profile()
    log(S, report)
    const r = log(S, { date: '2026-10-19', custom: [{ name: 'skeletal muscle MASS', value: 33.9 }] })
    expect(r.created).toEqual([])
    expect(S.customMeasurements).toHaveLength(3)
    expect(S.measurements.map(e => e.d)).toEqual(['2026-10-19', TODAY])
  })
  it('a second call for the day fills in what it names and keeps the rest', () => {
    const S = profile()
    log(S, report)
    log(S, { measurements: { waist: 82 }, note: 'after breakfast' })
    const e = S.measurements[0]
    expect(S.measurements).toHaveLength(1)
    expect(e.bodyFat).toBe(18.2)
    expect(e.waist).toBe(82)
    expect(e.note).toBe('after breakfast')
    expect(measurementValue(e, 'other:' + S.customMeasurements[0].id)).toBe(34.1)
  })
  it('pounds into a kg field and inches into a length are converted; the kind has to fit', () => {
    const S = profile()
    log(S, report)
    log(S, { custom: [{ name: 'Skeletal muscle mass', value: 75, unit: 'lb' }], measurements: { waist: 32 }, lengthUnit: 'in' })
    const e = S.measurements[0]
    expect(measurementValue(e, 'other:' + S.customMeasurements[0].id)).toBeCloseTo(34.019, 2)
    expect(e.waist).toBe(81.3)
    const bad = log(S, { custom: [{ name: 'Skeletal muscle mass', value: 40, unit: '%' }] })
    expect(bad.problems[0].problem).toMatch(/another kind/)
  })
  it('asks instead of guessing: an unknown built-in, a new field without a unit, a built-in given as custom', () => {
    const S = profile()
    expect(log(S, { measurements: { muscle: 30 } }).problems[0].problem).toMatch(/no such built-in/)
    expect(log(S, { custom: [{ name: 'Bone mass', value: 3.1 }] }).problems[0].field).toBe('custom[0].unit')
    expect(log(S, { custom: [{ name: 'body fat', value: 18, unit: '%' }] }).problems[0].problem).toMatch(/measurements\.bodyFat/)
    expect(log(S, { measurements: { bodyFat: 140 } }).problems[0].problem).toMatch(/0–100/)
    expect(S.measurements).toEqual([])
    expect(S.customMeasurements).toEqual([])
  })
  it('blood pressure is both numbers, the higher one first, with its three keys switched on', () => {
    const S = profile()
    expect(log(S, { measurements: { bpSys: 120 } }).problems[0].problem).toMatch(/both numbers/)
    expect(log(S, { measurements: { bpSys: 80, bpDia: 120 } }).problems[0].problem).toMatch(/higher/)
    expect(log(S, { measurements: { bpSys: 122, bpDia: 78, pulse: 58 } }).problems).toBeUndefined()
    expect(S.measurementEnabled).toEqual(expect.arrayContaining(['bpSys', 'bpDia', 'pulse']))
  })
  it('the fields a caller can name are the app\'s own', () => {
    expect(BODY_FIELDS.find(f => f.key === 'bodyFat').unit).toBe('%')
    expect(BODY_FIELDS.find(f => f.key === 'waist').unit).toBe('length')
  })
})
