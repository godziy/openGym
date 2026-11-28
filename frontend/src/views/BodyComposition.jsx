import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, tn } from '../lib/i18n.js'
import { fmtDate, fmtDaysAgo, MONTHS } from '../lib/format.js'
import {
  INBODY_FIELDS, INBODY_PARTS, parseInbodyCsv, importInbody, inbodyScans, removeInbodyScan, inbodyField, inbodyDelta,
  inbodyRange, inbodyPosition, inbodyLevel, inbodyBalance, inbodyParts, inbodyCoverage, inbodyFigure,
} from '../lib/inbody.js'
import { normalizeMeasurementsState } from '../lib/measurements.js'
import Icon from '../components/Icon.jsx'
import { Button, Segmented } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'
import { ScanSummary, ScanFinding, scanNum, scanUnit, deltaText, useSeen, reducedMotion } from '../components/BodyScan.jsx'
import TargetsCard from '../components/BodyTargets.jsx'
import { readGoals } from '../lib/body-goals.js'
import './BodyComposition.css'

// Body composition (#inbody): the scans an InBody device wrote, read from the CSV its app exports.
// One scan at a time, against the one before it: the score and the three headline figures, what
// the weight is made of, each part of the body on the figure, every value over time, and then
// every value in the file. What it shows is worked out in lib/inbody.js.

const update = fn => useStore.getState().update(s => { fn(s); normalizeMeasurementsState(s) })
const toast = message => useUI.getState().toast(message)
const dayText = (d, withYear = true) => fmtDate(d, false, withYear)

// The file's reference ranges that hold for anyone: the device prints these on its result sheet.
const refOf = (key, S) => key === 'bmi' ? t('WHO healthy range: 18.5 to 24.9')
  : key === 'vfl' ? t('InBody range: 1 to 9')
  : key === 'pbf' ? (S.body === 'female' ? t('InBody range for women: 18 to 28%') : t('InBody range for men: 10 to 20%'))
  : null

const PART_TONE = { tbw: 'var(--bs-water)', prot: 'var(--acc)', min: 'var(--grey)', fat: 'var(--bs-fat)' }

/** Plays the hero's entrance once: 'bs-pre' for the first two frames, then nothing. */
function useEntrance() {
  const [pre, setPre] = useState(!reducedMotion())
  useEffect(() => {
    if (!pre) return
    let b = 0
    const a = requestAnimationFrame(() => { b = requestAnimationFrame(() => setPre(false)) })
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b) }
  }, [])
  return pre
}

function Delta({ k, scan, prev, withUnit }) {
  const d = inbodyDelta(k, scan, prev)
  if (!prev) return <span className="bs-flat">{t('first scan')}</span>
  if (!d) return null
  return <span className={'num bs-' + d.tone}>{deltaText(k, d, withUnit)}</span>
}

/** What the weight is made of: water, protein, mineral and fat, which add up to it. */
function Parts({ scan, first }) {
  const parts = inbodyParts(scan)
  if (!parts) return null
  return <>
    <div className="bc-comp-h"><span>{t('What the weight is made of')}</span><span className="num">{scanNum(scan.v.w, 1)} kg</span></div>
    <div className="bc-bar" role="img" aria-label={parts.map(p => `${t(inbodyField(p.key).short || inbodyField(p.key).label)} ${scanNum(p.value, inbodyField(p.key).dp)} ${inbodyField(p.key).unit}`).join(', ')}>
      {parts.map(p => <i key={p.key} style={{ flex: `${p.value} 0 0`, background: PART_TONE[p.key] }} />)}
    </div>
    <div className="bc-leg">{parts.map((p, n) => {
      const f = inbodyField(p.key)
      return <div key={p.key} style={first ? { transitionDelay: 700 + n * 70 + 'ms' } : undefined}>
        <span className="bc-dot" style={{ background: PART_TONE[p.key] }} />
        <span className="bc-leg-n">{t(f.short || f.label)}</span>
        <span className="bc-leg-v num">{scanNum(p.value, f.dp)} {f.unit}</span>
      </div>
    })}</div>
  </>
}

/** A small line of one value across the scans, oldest on the left, the scan in hand marked. */
function Spark({ scans, k, i, tone, draw }) {
  const [box, setBox] = useState(283)
  const ref = useRef(null)
  useEffect(() => { const w = ref.current?.parentNode?.clientWidth; if (w > 120) setBox(w) }, [])
  const pts = scans.map((s, n) => ({ n, v: s.v[k] })).filter(p => p.v != null)
  if (pts.length < 2) return <svg ref={ref} className="bc-spark" aria-hidden="true" />
  const H = 44, lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v)), last = scans.length - 1
  const x = n => 6 + (last - n) * (box - 12) / Math.max(1, last), y = v => (hi === lo ? H / 2 : 6 + (hi - v) * (H - 12) / (hi - lo))
  const here = pts.find(p => p.n === i)
  return <svg ref={ref} className={'bc-spark ' + draw} viewBox={`0 0 ${box} ${H}`} aria-hidden="true">
    <polyline className="bc-ln" pathLength="1" points={[...pts].reverse().map(p => x(p.n) + ',' + y(p.v)).join(' ')} fill="none" stroke={tone} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    {here && <circle className="bc-pt" style={{ '--d': 420 }} cx={x(here.n)} cy={y(here.v)} r="4" fill="var(--label)" />}
  </svg>
}

/**
 * The body figure in the five parts the device measures. A light passes down it once, and each
 * part takes its shade as the light reaches it: lean or fat mass, lowest to highest on file.
 */
function Figure({ S, scans, i }) {
  const scan = scans[i], prev = scans[i + 1] || null
  const [mode, setMode] = useState('lean')
  const [part, setPart] = useState('tr')
  const [geo, setGeo] = useState(null)
  const [lit, setLit] = useState(() => (reducedMotion() ? Object.fromEntries(INBODY_PARTS.map(p => [p, true])) : {}))
  const [after, setAfter] = useState(reducedMotion())   // the scan has passed: balance and sparkline
  const [sparkRun, setSparkRun] = useState(0)
  const [cardRef, seen] = useSeen(0.35)
  const wrap = useRef(null), bar = useRef(null), played = useRef(reducedMotion())

  useEffect(() => { let on = true; import('../lib/body-geometry.js').then(m => { if (on) setGeo(m.default) }).catch(() => {}); return () => { on = false } }, [])
  const figure = useMemo(() => (geo ? inbodyFigure((geo[S.body === 'female' ? 'female' : 'male'] || geo.male).front) : null), [geo, S.body])

  useEffect(() => {
    if (!seen || !figure || played.current) return
    played.current = true
    const timers = []
    const h = wrap.current?.offsetHeight || 240
    bar.current?.animate?.(
      [{ transform: 'translateY(0)', opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.88 }, { transform: `translateY(${h}px)`, opacity: 0 }],
      { duration: 1100, easing: 'cubic-bezier(.45,0,.55,1)' })
    const light = (keys, at) => timers.push(setTimeout(() => setLit(l => ({ ...l, ...Object.fromEntries(keys.map(k => [k, true])) })), at))
    light(['tr', 'ra', 'la'], 300); light(['rl', 'll'], 620)
    timers.push(setTimeout(() => { setAfter(true); setSparkRun(n => n + 1) }, 950))
    return () => timers.forEach(clearTimeout)
  }, [seen, figure])

  const key = p => p + (mode === 'fat' ? 'f' : '')
  const tone = mode === 'fat' ? 'var(--bs-fat)' : 'var(--acc)'
  const has = INBODY_PARTS.some(p => scan.v[p] != null || scan.v[p + 'f'] != null)
  if (!has) return null
  const pick = p => { setPart(p); if (after) setSparkRun(n => n + 1) }
  const call = (p, cls) => {
    const k = key(p), f = inbodyField(k), v = scan.v[k]
    return <button className={cls + (part === p ? ' sel' : '') + (lit[p] ? ' show' : '')} onClick={() => pick(p)} aria-pressed={part === p} key={p}>
      <span className="bc-call-n">{t(f.label)}</span>
      <span className="bc-call-v num">{v == null ? '–' : scanNum(v, f.dp)}<small>kg</small></span>
      <span className="bc-call-d"><Delta k={k} scan={scan} prev={prev} /></span>
    </button>
  }
  const best = k => { const xs = scans.filter(s => s.v[k] != null); return xs.length ? xs.reduce((a, b) => (b.v[k] > a.v[k] ? b : a)) : null }
  const least = k => { const xs = scans.filter(s => s.v[k] != null); return xs.length ? xs.reduce((a, b) => (b.v[k] < a.v[k] ? b : a)) : null }
  const top = best(part), low = least(part + 'f')
  const lf = inbodyField(part), ff = inbodyField(part + 'f')
  const balance = ['arms', 'legs'].map(limbs => ({ limbs, b: inbodyBalance(scan, limbs) })).filter(x => x.b)

  return <div className={'card bc-figcard' + (after ? ' after' : '')} ref={cardRef} style={{ '--tone': tone }}>
    <div className="bc-top">
      <h2>{t('By body part')}</h2>
      <Segmented className="bc-mode" of={t('By body part')} value={mode} onChange={m => { setMode(m); if (after) setSparkRun(n => n + 1) }}
        options={[{ value: 'lean', label: t('Lean') }, { value: 'fat', label: t('Fat') }]} />
    </div>
    {/* The figure faces the reader, so its right side is drawn on the left in every language. */}
    <div className="bc-body" dir="ltr">
      <div className="bc-col lft">{call('ra', 'bc-call arm')}{call('rl', 'bc-call leg')}</div>
      <div className="bc-figwrap" ref={wrap}>
        <div className="bc-scanbar" ref={bar} aria-hidden="true" />
        {figure ? <svg className="bc-figure" viewBox={figure.vb} role="group" aria-label={t('Body figure, front view')}>
          {figure.still.map((d, n) => <path key={n} className="bc-sil" d={d} />)}
          {INBODY_PARTS.map(p => <g key={p} className={'bc-sg l' + (lit[p] ? inbodyLevel(scans, key(p), scan.v[key(p)]) : 0) + (part === p ? ' sel' : ' dim')} onClick={() => pick(p)}>
            {figure.parts[p].map((d, n) => <path key={n} d={d} />)}
          </g>)}
        </svg> : <div className="bc-figure bc-figure-ph" aria-hidden="true" />}
      </div>
      <div className="bc-col rgt">{call('la', 'bc-call arm')}{call('ll', 'bc-call leg')}</div>
    </div>
    <div className="bc-trunkrow">{call('tr', 'bc-trunk')}</div>
    <div className="bc-shade">{t('Lowest')} <i className="l1" /><i className="l2" /><i className="l3" /><i className="l4" /> {tn('highest of your {0} scan', 'highest of your {0} scans', scans.length)}</div>

    <div className="bc-detail">
      <div className="bc-detail-h"><b>{t(lf.label)}</b><span>{mode === 'fat' ? tn('Fat mass over {0} scan', 'Fat mass over {0} scans', scans.length) : tn('Lean mass over {0} scan', 'Lean mass over {0} scans', scans.length)}</span></div>
      <div className="bc-two">
        <div><div className="bc-two-l">{t('Lean')}</div><div className="bc-two-v num">{scan.v[part] == null ? '–' : scanNum(scan.v[part], lf.dp) + ' kg'}</div>
          {top && <div className="bc-two-s num">{t('most {0} on {1}', scanNum(top.v[part], lf.dp), dayText(top.d))}</div>}</div>
        <div><div className="bc-two-l">{t('Fat')}</div><div className="bc-two-v num">{scan.v[part + 'f'] == null ? '–' : scanNum(scan.v[part + 'f'], ff.dp) + ' kg'}</div>
          {low && <div className="bc-two-s num">{t('least {0} on {1}', scanNum(low.v[part + 'f'], ff.dp), dayText(low.d))}</div>}</div>
      </div>
      <Spark key={part + mode + sparkRun} scans={scans} k={key(part)} i={i} tone={tone} draw={!after ? '' : reducedMotion() ? 'drawn' : 'draw'} />
    </div>

    {balance.length > 0 && <div className="bc-sym" dir="ltr">{balance.map(({ limbs, b }) => {
      const w = Math.min(50, b.pct * 5)
      return <div className="bc-sym-r" key={limbs}>
        <span className="bc-sym-n">{limbs === 'arms' ? t('Arms') : t('Legs')}</span>
        <span className="bc-bal"><i style={b.side === 'left' ? { left: '50%', width: w + '%', transformOrigin: 'left' } : { left: 50 - w + '%', width: w + '%', transformOrigin: 'right' }} /></span>
        <span className="bc-sym-t num">{b.side === 'even' ? t('Even') : (b.side === 'left' ? t('Left') : t('Right')) + ` +${scanNum(b.diff, 2)} kg (${scanNum(b.pct, 1)}%)`}</span>
      </div>
    })}</div>}
  </div>
}

const TRENDS = ['mf', 'w', 'pbf', 'score', 'vfl', 'bmi', 'bmr', 'tbw', 'prot', 'min', 'smi', 'ffm']
/** Every value over time. The line draws itself the first time the card is on screen. */
function Trends({ scans, i }) {
  const [pick, setPick] = useState('mf')
  const [run, setRun] = useState(0)
  const [cardRef, seen] = useSeen(0.7)
  const [w, setW] = useState(311)
  const svg = useRef(null)
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const read = () => { if (el.clientWidth > 120) setW(el.clientWidth) }
    read()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(read); ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const has = new Set(scans.flatMap(s => Object.keys(s.v)))
  const options = TRENDS.filter(k => (k === 'mf' ? has.has('smm') && has.has('fat') : has.has(k)))
  const cur = options.includes(pick) ? pick : options[0]
  if (!cur || scans.length < 2) return null
  const series = cur === 'mf' ? [['smm', 'var(--acc)'], ['fat', 'var(--bs-fat)']] : [[cur, 'var(--acc)']]
  const first = scans[scans.length - 1], last = scans[0]
  const H = 190, L = 36, R = 10, T = 10, B = 24
  const all = series.flatMap(([k]) => scans.map(s => s.v[k]).filter(v => v != null))
  const mn = Math.min(...all), mx = Math.max(...all), span = (mx - mn) || 1
  const dp = span < 1 ? 2 : span < 12 ? 1 : 0
  const lo = mn - span * 0.12, hi = mx + span * 0.12, dur = (last.t - first.t) || 1
  const x = ts => L + (ts - first.t) / dur * (w - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B)
  const month = ts => { const d = new Date(ts); return t(MONTHS[d.getMonth()]) + ' ' + String(d.getFullYear()).slice(2) }
  // Up to four dates along the axis, far enough apart to read.
  const ticks = []
  for (const s of [first, ...scans.slice(1, -1).reverse(), last]) if (!ticks.length || (x(s.t) - x(ticks[ticks.length - 1].t) > 62 && x(last.t) - x(s.t) > 62) || s === last) ticks.push(s)
  const k0 = series[0][0], f0 = inbodyField(k0)
  const withV = scans.filter(s => s.v[k0] != null)
  const lowest = withV.reduce((a, b) => (b.v[k0] < a.v[k0] ? b : a)), highest = withV.reduce((a, b) => (b.v[k0] > a.v[k0] ? b : a))
  const since = +(withV[0].v[k0] - withV[withV.length - 1].v[k0]).toFixed(f0.dp)
  const lab = series.length > 1
  const name = k => (k === 'mf' ? t('Muscle and fat') : k === 'pbf' ? t('Body fat %') : t(inbodyField(k).short || inbodyField(k).label))
  const draw = !seen ? '' : reducedMotion() ? 'drawn' : 'draw'
  return <div className="card bc-trend" ref={cardRef}>
    <div className="bc-top"><h2>{t('Trends')}</h2><span className="bc-top-s">{month(first.t)} {t('to')} {month(last.t)}</span></div>
    <div className="bc-chips">{options.map(k => <button key={k} className={'bc-chip' + (k === cur ? ' on' : '')} aria-pressed={k === cur} onClick={() => { setPick(k); setRun(n => n + 1) }}>{name(k)}</button>)}</div>
    <div className="bc-clegend">{series.map(([k, col]) => <span key={k}>{lab && <i style={{ background: col }} />}{t(lab ? inbodyField(k).short : inbodyField(k).label)}{inbodyField(k).unit ? ' (' + scanUnit(inbodyField(k).unit) + ')' : ''}</span>)}</div>
    <svg ref={svg} key={cur + run} className={'bc-chart ' + draw} viewBox={`0 0 ${w} ${H}`} role="img"
      aria-label={series.map(([k]) => `${t(inbodyField(k).label)}: ${[...scans].reverse().filter(s => s.v[k] != null).map(s => scanNum(s.v[k], inbodyField(k).dp)).join(', ')} ${inbodyField(k).unit}`).join('. ')}>
      {[mn, (mn + mx) / 2, mx].map((v, n) => <g key={n}>
        <line x1={L} x2={w - R} y1={y(v)} y2={y(v)} className="bc-grid" />
        <text x={L - 6} y={y(v) + 4} textAnchor="end">{scanNum(v, dp)}</text>
      </g>)}
      {ticks.map((s, n) => <text key={s.d} x={x(s.t)} y={H - 6} textAnchor={s === last ? 'end' : n === 0 ? 'start' : 'middle'}>{month(s.t)}</text>)}
      <line className="bc-mark" x1={x(scans[i].t)} x2={x(scans[i].t)} y1={T} y2={H - B} />
      {series.map(([k, col]) => <g key={k}>
        <polyline className="bc-ln" pathLength="1" points={[...scans].reverse().filter(s => s.v[k] != null).map(s => x(s.t) + ',' + y(s.v[k])).join(' ')} fill="none" stroke={col} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {/* A point appears as the line reaches it: its delay follows its place along the axis. */}
        {scans.map((s, n) => s.v[k] != null && <circle key={s.d} className="bc-pt" style={{ '--d': Math.round(120 + 620 * (s.t - first.t) / dur) }}
          cx={x(s.t)} cy={y(s.v[k])} r={n === i ? 5 : 3} fill={n === i ? 'var(--label)' : col} stroke={n === i ? col : 'none'} strokeWidth="2" />)}
      </g>)}
    </svg>
    <div className="bc-strip">
      <div><div className="bc-strip-l">{lab ? t('{0} lowest', t(f0.short)) : t('Lowest')}</div><div className="bc-strip-v num">{scanNum(lowest.v[k0], f0.dp)}</div><div className="bc-strip-s">{dayText(lowest.d)}</div></div>
      <div><div className="bc-strip-l">{lab ? t('{0} highest', t(f0.short)) : t('Highest')}</div><div className="bc-strip-v num">{scanNum(highest.v[k0], f0.dp)}</div><div className="bc-strip-s">{dayText(highest.d)}</div></div>
      <div><div className="bc-strip-l">{t('Since first scan')}</div><div className="bc-strip-v num">{(since > 0 ? '+' : since < 0 ? '−' : '') + scanNum(Math.abs(since), f0.dp)}</div><div className="bc-strip-s">{scanUnit(f0.du || f0.unit) || ' '}</div></div>
    </div>
  </div>
}

/** One value: where it stands between the lowest and highest on file, and its change. */
function MetricRow({ k, S, scans, i }) {
  const [ref, seen] = useSeen(0.35)
  const f = inbodyField(k), scan = scans[i], v = scan.v[k]
  if (v == null) return null
  const range = inbodyRange(scans, k), pos = inbodyPosition(range, v), ref2 = refOf(k, S)
  return <div className={'bc-row' + (seen ? ' in' : '')} ref={ref}>
    <div className="bc-row-a">
      <span className="bc-row-n">{t(f.label)}{f.calc && <em>{t('calculated')}</em>}</span>
      <span className="bc-row-v num">{scanNum(v, f.dp)}{f.unit && <small>{scanUnit(f.unit)}</small>}</span>
    </div>
    <div className="bc-row-b">
      {range.n > 1 ? <span className="bc-rng num" dir="ltr">{scanNum(range.lo, f.dp)}<span className="bc-trk"><i style={{ '--p': pos * 100 + '%' }} /></span>{scanNum(range.hi, f.dp)}</span> : <span />}
      <span className="bc-row-d"><Delta k={k} scan={scan} prev={scans[i + 1] || null} withUnit /></span>
    </div>
    {ref2 && <div className="bc-row-ref">{ref2}</div>}
  </div>
}

const GROUPS = [['composition', 'Composition'], ['indices', 'Indices'], ['lean', 'Lean mass by body part'], ['fat', 'Fat mass by body part'], ['water', 'Extracellular water ratio by body part']]

export default function BodyComposition() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const scans = useMemo(() => inbodyScans(S), [S.measurements])
  const [at, setAt] = useState(0)
  const [openMissing, setOpenMissing] = useState(false)
  const file = useRef(null)
  const pre = useEntrance()
  const i = Math.min(at, Math.max(0, scans.length - 1))
  const scan = scans[i], prev = scans[i + 1] || null
  const first = useRef(true)
  useEffect(() => { const id = setTimeout(() => { first.current = false }, 1600); return () => clearTimeout(id) }, [])

  const onFile = async e => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    let text = ''
    try { text = await f.text() } catch { toast(t('That file could not be read.')); return }
    const { scans: read, problems } = parseInbodyCsv(text)
    if (!read.length) { toast(problems.length ? t('This is not an InBody file. Export the CSV from the InBody app and choose that.') : t('That file has no scans.')); return }
    let res = null
    update(s => { res = importInbody(s, read) })
    setAt(0)
    const skipped = problems.length ? ' ' + tn('{0} row could not be read.', '{0} rows could not be read.', problems.length) : ''
    toast((res.added + res.updated ? tn('{0} scan imported', '{0} scans imported', res.added + res.updated) : t('Nothing new in that file.')) + skipped)
  }
  const remove = s => confirmSheet({
    title: t('Delete this scan?'),
    message: t('Deletes the InBody scan of {0}. The weight it logged stays in your weight log.', dayText(s.d)),
    confirmText: t('Delete'), danger: true,
    onConfirm: () => { update(st => removeInbodyScan(st, s.d)); setAt(0); toast(t('Scan deleted')) },
  })
  const picker = <input ref={file} type="file" accept=".csv,text/csv,text/comma-separated-values,text/plain" hidden onChange={onFile} data-inbody-input />
  const header = <div className="hdr">
    <button className="iconbtn" data-back="/stats" onClick={() => nav('/stats')} aria-label={t('Stats')}><Icon name="chevronLeft" /></button>
    <div style={{ flex: 1, marginInlineStart: 12 }}><h1>{t('Body composition')}</h1><div className="sub">{t('Your InBody scans')}</div></div>
  </div>

  if (!scan) return <div className="narrow bs bc">
    {header}{picker}
    {/* A weight goal needs no scan, so the targets show before the first one. */}
    {readGoals(S).length > 0 && <TargetsCard S={S} from="/body-composition" />}
    <div className="card">
      <h2 style={{ margin: '0 0 6px' }}>{t('No scans yet')}</h2>
      <p className="muted small" style={{ margin: '0 0 14px' }}>{t('In the InBody app, export your results as a CSV file, then choose that file here. Every row becomes a scan, and a file you import again only adds what is new.')}</p>
      <Button variant="primary" icon="plus" onClick={() => file.current?.click()}>{t('Import InBody CSV')}</Button>
    </div>
  </div>

  const { missing } = inbodyCoverage(scans)
  const groups = GROUPS.map(([g, title]) => ({ title, keys: INBODY_FIELDS.filter(f => f.group === g && scan.v[f.key] != null).map(f => f.key) })).filter(g => g.keys.length)
  const codes = ['up', 'lo', 'ul'].filter(k => scan.v[k] != null)
  const balance = ['arms', 'legs'].map(limbs => ({ limbs, b: inbodyBalance(scan, limbs) })).filter(x => x.b)
  const side = b => (b.side === 'even' ? t('Even') : b.side === 'left' ? t('Left side {0}% more', scanNum(b.pct, 1)) : t('Right side {0}% more', scanNum(b.pct, 1)))

  return <div className="narrow bs bc">
    {header}{picker}

    <div className={'card bc-hero' + (pre ? ' bs-pre' : '')}>
      <div className="bc-top">
        <span className="bc-top-s">{i === 0 ? t('Latest InBody scan') + ' · ' + fmtDaysAgo(scan.d) : t('InBody scan {0} of {1}', scans.length - i, scans.length)}</span>
        <Button size="sm" icon="plus" onClick={() => file.current?.click()}>{t('Import')}</Button>
      </div>
      <div className="bc-switch">
        <button className="bc-step" disabled={i >= scans.length - 1} onClick={() => setAt(i + 1)} aria-label={t('Older scan')}><Icon name="chevronLeft" /></button>
        <div className="bc-switch-m">
          <div className="bc-switch-d">{dayText(scan.d)}</div>
          <div className="bc-switch-s">{prev ? t('Compared with {0}', dayText(prev.d)) : t('Your first scan')}</div>
        </div>
        <button className="bc-step" disabled={i <= 0} onClick={() => setAt(i - 1)} aria-label={t('Newer scan')}><Icon name="chevronRight" /></button>
      </div>
      <ScanSummary scan={scan} prev={prev} first={first.current} />
      <ScanFinding scan={scan} prev={prev} />
      <Parts scan={scan} first={first.current} />
    </div>

    {/* The way in to the targets (views/Targets.jsx), with or without any. */}
    <TargetsCard S={S} from="/body-composition" />

    <Figure S={S} scans={scans} i={i} />
    <Trends scans={scans} i={i} />

    {groups.map(g => <div key={g.title}>
      <h4 className="bc-cap">{t(g.title)}</h4>
      <div className="bc-list">{g.keys.map(k => <MetricRow key={k} k={k} S={S} scans={scans} i={i} />)}</div>
    </div>)}

    {(balance.length > 0 || codes.length > 0) && <>
      <h4 className="bc-cap">{t('Balance')}</h4>
      <div className="bc-list">
        {balance.map(({ limbs, b }) => <div className="bc-row" key={limbs}><div className="bc-row-a">
          <span className="bc-row-n">{limbs === 'arms' ? t('Arms, lean mass') : t('Legs, lean mass')}</span><span className="bc-row-w num">{side(b)}</span>
        </div></div>)}
        {codes.length > 0 && <div className="bc-row"><div className="bc-row-a"><span className="bc-row-n">{t('InBody balance codes')}</span></div>
          <div className="bc-row-ref num">{codes.map(k => `${t(inbodyField(k).label)} ${scanNum(scan.v[k], 0)}`).join(' · ')}{t(', as written in the file')}</div></div>}
      </div>
    </>}

    {missing.length > 0 && <div className="bc-list">
      <button className="bc-nav" aria-expanded={openMissing} onClick={() => setOpenMissing(o => !o)}>
        <span><span className="bc-nav-n">{t('Not in your InBody file')}</span><span className="bc-nav-s">{tn('{0} field this device leaves empty', '{0} fields this device leaves empty', missing.length)}</span></span>
        <Icon name="chevronDown" />
      </button>
      {openMissing && <p className="bc-miss">{missing.map(k => { const f = inbodyField(k); return f.group === 'water' ? t(f.label) + ' (' + t('extracellular water ratio') + ')' : t(f.label) }).join(', ')}. {t('They appear here by themselves when a later file has them.')}</p>}
    </div>}

    <h4 className="bc-cap">{t('Scans')}</h4>
    <div className="bc-list">{scans.map((s, n) => <div className={'bc-hrow' + (n === i ? ' on' : '')} key={s.d}>
      <button className="bc-hrow-m" onClick={() => { setAt(n); window.scrollTo?.({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' }) }} aria-pressed={n === i}>
        <span className="bc-tick" />
        <span className="bc-hrow-t"><span className="bc-hrow-d">{dayText(s.d)}</span>
          <span className="bc-hrow-x num">{[s.v.w != null && scanNum(s.v.w, 1) + ' kg', s.v.smm != null && t('{0} kg muscle', scanNum(s.v.smm, 1)), s.v.pbf != null && t('{0}% fat', scanNum(s.v.pbf, 1))].filter(Boolean).join(' · ')}</span></span>
        {s.v.score != null && <span className="bc-hrow-sc num">{scanNum(s.v.score, 0)}<small>{t('score')}</small></span>}
      </button>
      <button className="iconbtn bc-hrow-del" onClick={() => remove(s)} aria-label={t('Delete') + ' ' + dayText(s.d)}><Icon name="trash" /></button>
    </div>)}</div>
  </div>
}
