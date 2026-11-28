import { describe, it, expect } from 'vitest'
import {
  INBODY_FIELDS, INBODY_PARTS, parseInbodyCsv, importInbody, inbodyScans, removeInbodyScan, inbodyDelta,
  inbodyRange, inbodyPosition, inbodyLevel, inbodyBalance, inbodyParts, inbodyFinding, inbodyCoverage,
  inbodyFigure, inbodyText, inbodyField,
} from './inbody.js'
import { normalizeMeasurementsState, measurementEntryHasValues } from './measurements.js'

// The header of a real export, with made-up people in the rows.
const HEAD = 'Date,Measurement device.,Weight(kg),Skeletal Muscle Mass(kg),Soft Lean Mass(kg),Body Fat Mass(kg),BMI(kg/m²),Percent Body Fat(%),Basal Metabolic Rate(kcal),InBody Age,InBody Score,Right Arm Lean Mass(kg),Left Arm Lean Mass(kg),Trunk Lean Mass(kg),Right Leg Lean Mass(kg),Left leg Lean Mass(kg),Right Arm Fat Mass(kg),Left Arm Fat Mass(kg),Trunk Fat Mass(kg),Right Leg Fat Mass(kg),Left Leg Fat Mass(kg),Right Arm ECW Ratio,Left Arm ECW Ratio,Trunk ECW Ratio,Right Leg ECW Ratio,Left Leg ECW Ratio,Waist Hip Ratio,Waist Circumference(cm),Visceral Fat Area(cm²),Visceral Fat Level(Level),Total Body Water(L),Intracellular Water(L),Extracellular Water(L),ECW Ratio,Upper-Lower,Upper,Lower,Leg Muscle Level(Level),Leg Lean Mass(kg),Protein(kg),Mineral(kg),Bone Mineral Content(kg),Body Cell Mass(kg),SMI(kg/m²),Whole Body Phase Angle(°)'
const ROW_NEW = '20260310071500,270,70.0,30.0,-,14.0,23.1,20.0,1580,-,78.0,3.10,3.00,24.0,8.50,8.40,0.8,0.9,7.0,2.3,2.4,-,-,-,-,-,-,-,-,5.0,41.0,-,-,-,1,0,0,-,-,11.2,3.80,-,-,7.9,-'
const ROW_OLD = '20260105183000,270,71.5,29.2,-,16.3,23.6,22.8,1560,-,74.0,3.00,2.95,23.6,8.30,8.35,1.0,1.0,8.1,2.6,2.6,-,-,-,-,-,-,-,-,6.0,40.4,-,-,-,0,0,0,-,-,11.0,3.80,-,-,7.7,-'
const CSV = [HEAD, ROW_NEW, ROW_OLD].join('\n') + '\n'
const NOW = new Date('2026-03-20T10:00:00').getTime()
const fresh = () => ({ unit: 'kg', bodyweight: [], measurements: [], customMeasurements: [] })

describe('parseInbodyCsv: the file the InBody app exports', () => {
  it('reads every measured column of every row, newest first', () => {
    const { scans, problems, unknown } = parseInbodyCsv(CSV, { now: NOW })
    expect(problems).toEqual([])
    expect(unknown).toEqual([])
    expect(scans.map(s => [s.d, s.at])).toEqual([['2026-03-10', '07:15'], ['2026-01-05', '18:30']])
    expect(scans[0].dev).toBe('270')
    expect(scans[0].v).toMatchObject({ w: 70, smm: 30, fat: 14, bmi: 23.1, pbf: 20, bmr: 1580, score: 78, ra: 3.1, la: 3, tr: 24, rl: 8.5, ll: 8.4, raf: 0.8, laf: 0.9, trf: 7, rlf: 2.3, llf: 2.4, vfl: 5, tbw: 41, ul: 1, up: 0, lo: 0, prot: 11.2, min: 3.8, smi: 7.9 })
  })
  it('leaves out what the device did not measure, never as a zero', () => {
    const { scans } = parseInbodyCsv(CSV, { now: NOW })
    for (const k of ['slm', 'age', 'rae', 'whr', 'waist', 'vfa', 'icw', 'ecw', 'ecwr', 'legm', 'legl', 'bmc', 'bcm', 'pha']) expect(k in scans[0].v).toBe(false)
  })
  it('takes a byte order mark, Windows line ends and quoted cells', () => {
    const { scans, problems } = parseInbodyCsv('﻿' + [HEAD, '"20260310071500","270","70.0",' + ROW_NEW.split(',').slice(3).join(',')].join('\r\n'), { now: NOW })
    expect(problems).toEqual([])
    expect(scans).toHaveLength(1)
    expect(scans[0].v.smm).toBe(30)
  })
  it('keeps the later scan of a day that has two', () => {
    const early = ROW_NEW.replace('20260310071500', '20260310060000').replace(',70.0,', ',69.0,')
    const { scans } = parseInbodyCsv([HEAD, early, ROW_NEW].join('\n'), { now: NOW })
    expect(scans).toHaveLength(1)
    expect(scans[0].at).toBe('07:15')
    expect(scans[0].v.w).toBe(70)
  })
  it('says what it could not read and reads the rest', () => {
    const bad = ROW_OLD.replace('20260105183000', 'last week')
    const future = ROW_OLD.replace('20260105183000', '20270101080000')
    const junk = ROW_OLD.replace(',29.2,', ',heavy,').replace('20260105183000', '20260106183000')
    const { scans, problems } = parseInbodyCsv([HEAD, ROW_NEW, bad, future, junk].join('\n'), { now: NOW })
    expect(scans.map(s => s.d)).toEqual(['2026-03-10', '2026-01-06'])
    expect(scans[1].v.smm).toBeUndefined()
    expect(problems).toHaveLength(3)
    expect(problems[0]).toMatch(/Row 3.*not a date/)
    expect(problems[1]).toMatch(/Row 4.*future/)
    expect(problems[2]).toMatch(/Row 5: Skeletal muscle mass "heavy"/)
  })
  it('refuses a file that is not an InBody export', () => {
    expect(parseInbodyCsv('date,weight\n2026-03-10,70', { now: NOW }).scans).toEqual([])
    expect(parseInbodyCsv('date,weight\n2026-03-10,70', { now: NOW }).problems[0]).toMatch(/not an InBody export/)
    expect(parseInbodyCsv('', { now: NOW }).problems[0]).toMatch(/no rows/)
    expect(parseInbodyCsv(HEAD + '\n', { now: NOW }).problems[0]).toMatch(/no rows/)
  })
  it('names a column it has no place for', () => {
    const { unknown, scans } = parseInbodyCsv([HEAD + ',Mood', ROW_NEW + ',fine'].join('\n'), { now: NOW })
    expect(unknown).toEqual(['mood'])
    expect(scans).toHaveLength(1)
  })
})

describe('importInbody: scans into the profile', () => {
  it('puts each scan into its day and its weight into the weight log', () => {
    const S = fresh()
    const res = importInbody(S, parseInbodyCsv(CSV, { now: NOW }).scans, { now: NOW })
    expect(res).toMatchObject({ added: 2, updated: 0, unchanged: 0, dates: ['2026-03-10', '2026-01-05'] })
    expect(S.measurements.map(e => e.d)).toEqual(['2026-01-05', '2026-03-10'])
    expect(S.measurements[1].scan).toMatchObject({ src: 'inbody', at: '07:15' })
    expect(S.measurements[1].scan.v.min).toBe(3.8)
    expect(S.bodyweight.map(b => [b.d, b.w, b.ins[0].at])).toEqual([['2026-01-05', 71.5, '18:30'], ['2026-03-10', 70, '07:15']])
    expect(S._ts).toBeGreaterThan(NOW)
  })
  it('a file read again adds nothing: only a new row lands', () => {
    const S = fresh()
    importInbody(S, parseInbodyCsv([HEAD, ROW_OLD].join('\n'), { now: NOW }).scans, { now: NOW })
    const stamp = S.measurements[0].t
    const res = importInbody(S, parseInbodyCsv(CSV, { now: NOW }).scans, { now: NOW + 5000 })
    expect(res).toMatchObject({ added: 1, unchanged: 1, dates: ['2026-03-10'] })
    expect(S.measurements.find(e => e.d === '2026-01-05').t).toBe(stamp)
    expect(S.bodyweight).toHaveLength(2)
    expect(S.bodyweight.every(b => b.ins.length === 1)).toBe(true)
  })
  it('a corrected scan replaces the day\'s scan and its weigh-in', () => {
    const S = fresh()
    importInbody(S, parseInbodyCsv(CSV, { now: NOW }).scans, { now: NOW })
    const fixed = ROW_NEW.replace(',70.0,', ',70.4,')
    const res = importInbody(S, parseInbodyCsv([HEAD, fixed].join('\n'), { now: NOW }).scans, { now: NOW + 9000 })
    expect(res).toMatchObject({ added: 0, updated: 1 })
    expect(S.measurements.find(e => e.d === '2026-03-10').scan.v.w).toBe(70.4)
    const day = S.bodyweight.find(b => b.d === '2026-03-10')
    expect(day.ins).toHaveLength(1)
    expect(day.w).toBe(70.4)
  })
  it('keeps the tape measurements already logged on that day', () => {
    const S = fresh()
    S.measurements = [{ d: '2026-03-10', t: 1, waist: 82, note: 'morning' }]
    importInbody(S, parseInbodyCsv(CSV, { now: NOW }).scans, { now: NOW })
    const e = S.measurements.find(x => x.d === '2026-03-10')
    expect(e.waist).toBe(82)
    expect(e.note).toBe('morning')
    expect(e.scan.v.smm).toBe(30)
  })
  it('a profile in pounds gets the weight in pounds and the scan as the device wrote it', () => {
    const S = { ...fresh(), unit: 'lb' }
    importInbody(S, parseInbodyCsv([HEAD, ROW_NEW].join('\n'), { now: NOW }).scans, { now: NOW })
    expect(S.bodyweight[0].w).toBe(154.3)
    expect(S.measurements[0].scan.v.w).toBe(70)
  })
  it('the scan survives the app putting its measurements in order', () => {
    const S = fresh()
    importInbody(S, parseInbodyCsv(CSV, { now: NOW }).scans, { now: NOW })
    normalizeMeasurementsState(S)
    expect(S.measurements).toHaveLength(2)
    expect(S.measurements[1].scan.v.score).toBe(78)
    expect(measurementEntryHasValues(S.measurements[1])).toBe(true)
    expect(inbodyScans(JSON.parse(JSON.stringify(S)))).toHaveLength(2)
  })
})

describe('what the screen works out from the scans', () => {
  const S = fresh()
  importInbody(S, parseInbodyCsv(CSV, { now: NOW }).scans, { now: NOW })
  const scans = inbodyScans(S)
  const [cur, prev] = scans

  it('lists the scans newest first with fat-free mass and the muscle to fat ratio worked out', () => {
    expect(scans.map(s => s.d)).toEqual(['2026-03-10', '2026-01-05'])
    expect(cur.v.ffm).toBe(56)
    expect(cur.v.mfr).toBe(2.14)
    expect(new Date(cur.t).getHours()).toBe(7)
  })
  it('a change is the difference of the two values as printed, with better and worse told apart', () => {
    expect(inbodyDelta('w', cur, prev)).toEqual({ diff: -1.5, tone: 'flat' })
    expect(inbodyDelta('smm', cur, prev)).toEqual({ diff: 0.8, tone: 'good' })
    expect(inbodyDelta('fat', cur, prev)).toEqual({ diff: -2.3, tone: 'good' })
    expect(inbodyDelta('pbf', cur, prev)).toEqual({ diff: -2.8, tone: 'good' })
    expect(inbodyDelta('vfl', prev, cur)).toEqual({ diff: 1, tone: 'bad' })
    expect(inbodyDelta('min', cur, prev)).toEqual({ diff: 0, tone: 'flat' })
    expect(inbodyDelta('la', cur, prev)).toEqual({ diff: 0.05, tone: 'good' })
    expect(inbodyDelta('pha', cur, prev)).toBeNull()
    expect(inbodyDelta('w', cur, null)).toBeNull()
  })
  it('places a value between the lowest and highest on file', () => {
    const r = inbodyRange(scans, 'smm')
    expect(r).toEqual({ lo: 29.2, hi: 30, n: 2 })
    expect(inbodyPosition(r, 30)).toBe(1)
    expect(inbodyPosition(r, 29.2)).toBe(0)
    expect(inbodyPosition(inbodyRange(scans, 'min'), 3.8)).toBe(0.5)
    expect(inbodyRange(scans, 'pha')).toBeNull()
    expect(inbodyLevel(scans, 'tr', 24)).toBe(4)
    expect(inbodyLevel(scans, 'tr', 23.6)).toBe(1)
    expect(inbodyLevel(scans, 'pha', undefined)).toBe(0)
  })
  it('compares left with right', () => {
    expect(inbodyBalance(cur, 'arms')).toEqual({ side: 'right', diff: 0.1, pct: 3.3 })
    expect(inbodyBalance(cur, 'legs')).toEqual({ side: 'right', diff: 0.1, pct: 1.2 })
    expect(inbodyBalance(prev, 'legs').side).toBe('left')
    expect(inbodyBalance({ v: { la: 3, ra: 3 } }, 'arms')).toEqual({ side: 'even', diff: 0, pct: 0 })
    expect(inbodyBalance({ v: { la: 3 } }, 'arms')).toBeNull()
  })
  it('splits the weight into its parts only when they add up to it', () => {
    expect(inbodyParts(cur).map(p => [p.key, p.value])).toEqual([['tbw', 41], ['prot', 11.2], ['min', 3.8], ['fat', 14]])
    expect(inbodyParts({ v: { ...cur.v, fat: 20 } })).toBeNull()
    expect(inbodyParts({ v: { w: 70, fat: 14 } })).toBeNull()
  })
  it('names the one finding: how weight, muscle and fat moved', () => {
    expect(inbodyFinding(cur, prev)).toEqual({ weight: { diff: -1.5, tone: 'flat' }, muscle: { diff: 0.8, tone: 'good' }, fat: { diff: -2.3, tone: 'good' }, level: false })
    expect(inbodyFinding({ v: { w: 70.2, smm: 29, fat: 15 } }, { v: { w: 70, smm: 30, fat: 14 } })).toMatchObject({ level: true, muscle: { tone: 'bad' }, fat: { tone: 'bad' } })
    expect(inbodyFinding(cur, null)).toBeNull()
  })
  it('knows which fields the scans have and which the device leaves empty', () => {
    const { present, missing } = inbodyCoverage(scans)
    expect(present).toContain('smm')
    expect(present).toContain('ffm')
    expect(missing).toEqual(expect.arrayContaining(['slm', 'age', 'pha', 'rae', 'whr']))
    expect(missing).not.toContain('ffm')
    expect(present.length + missing.length).toBe(INBODY_FIELDS.length)
  })
  it('prints a value to its field\'s decimals', () => {
    expect(inbodyText('min', 3.7)).toBe('3.70')
    expect(inbodyText('score', 68)).toBe('68')
    expect(inbodyText('ra', 3.6)).toBe('3.60')
    expect(inbodyText('w', undefined)).toBe('')
    expect(inbodyField('smm').short).toBe('Muscle')
  })
  it('removes a scan and keeps the rest of the day', () => {
    const T = JSON.parse(JSON.stringify(S))
    T.measurements.find(e => e.d === '2026-03-10').waist = 81
    expect(removeInbodyScan(T, '2026-03-10', { now: NOW + 1 })).toBe(true)
    expect(inbodyScans(T).map(s => s.d)).toEqual(['2026-01-05'])
    expect(T.measurements.find(e => e.d === '2026-03-10').waist).toBe(81)
    expect(removeInbodyScan(T, '2026-03-10')).toBe(false)
  })
})

describe('inbodyFigure: the body figure in five measured parts', () => {
  const view = { vb: '0 0 100 200', p: {
    head: ['M50 5z'], biceps: ['M20 60z', 'M80 60z'], forearm: ['M15 90z', 'm 85,90 z'], chest: ['M40 50z', 'M60 50z'], abs: ['M50 80z'],
    quadriceps: ['M40 130z', 'M60 130z'], calves: ['M38 170z', 'M62 170z'], hands: ['M10 110z', 'M90 110z'],
  } }
  it('gives every region to one part, split left and right by where it is drawn', () => {
    const f = inbodyFigure(view)
    expect(Object.keys(f.parts)).toEqual(INBODY_PARTS)
    expect(f.parts.ra).toEqual(['M20 60z', 'M15 90z'])
    expect(f.parts.la).toEqual(['M80 60z', 'm 85,90 z'])
    expect(f.parts.tr).toEqual(['M40 50z', 'M60 50z', 'M50 80z'])
    expect(f.parts.rl).toEqual(['M40 130z', 'M38 170z'])
    expect(f.parts.ll).toEqual(['M60 130z', 'M62 170z'])
    expect(f.still).toEqual(['M50 5z', 'M10 110z', 'M90 110z'])
    expect(f.vb).toBe('0 0 100 200')
  })
  it('covers every region of the app\'s real figure, both bodies and both sides', async () => {
    const geo = (await import('./body-geometry.js')).default
    for (const body of ['male', 'female']) for (const side of ['front', 'back']) {
      const f = inbodyFigure(geo[body][side])
      for (const part of INBODY_PARTS) expect(f.parts[part].length, `${body} ${side} ${part}`).toBeGreaterThan(0)
      const total = Object.values(geo[body][side].p).reduce((n, ps) => n + ps.length, 0)
      expect(Object.values(f.parts).reduce((n, ps) => n + ps.length, 0) + f.still.length).toBe(total)
    }
  })
})
