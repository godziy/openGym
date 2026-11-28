import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { t, tn } from '../lib/i18n.js'
import { fmtDate, fmtDur, todayISO, MONTHS } from '../lib/format.js'
import { goalPaths, pathGroups, pathAt, addDays, daysFrom, monthEnd } from '../lib/goal-path.js'
import Icon from '../components/Icon.jsx'
import { useSeen, reducedMotion, fill, scanNum } from '../components/BodyScan.jsx'
import { stateWord, shortName, valueText, targetText, changeUnit, signed, daysAgo, listOf, Hint } from '../components/BodyTargets.jsx'
import './Targets.css'

// Targets (#targets): one body target at a time on its path, the straight line from where it stood
// on the day it was set to the target on its deadline, with the readings against it, how far off
// it today's reading is, and a checkpoint at every month end. Everything it shows is worked out in
// lib/goal-path.js; the targets are set by talking to Claude, so nothing here edits them.

const name = g => t(g.label)

/** The finding first: which targets are on their path, which are not, which need a reading. */
function Lead({ paths }) {
  const g = pathGroups(paths)
  const names = xs => listOf(xs.map(name))
  const good = [], rest = []
  if (g.onPath.length) good.push(g.onPath.length > 1 ? t('{0} are on their path.', names(g.onPath)) : t('{0} is on its path.', names(g.onPath)))
  if (g.reached.length) good.push(g.reached.length > 1 ? t('{0}: targets reached.', names(g.reached)) : t('{0}: target reached.', names(g.reached)))
  if (g.behind.length) rest.push(g.behind.length > 1 ? t('{0} are behind.', names(g.behind)) : t('{0} is behind.', names(g.behind)))
  if (g.needsReading.length) {
    const one = g.needsReading[0]
    rest.push(g.needsReading.length > 1 ? t('{0} have had no reading since their targets were set.', names(g.needsReading))
      : one.state === 'needs a weigh-in' ? t('{0} has had no weigh-in since the target was set.', name(one)) : t('{0} has had no scan since the target was set.', name(one)))
  }
  if (!good.length && !rest.length) return null
  return <p className="tp-lead">{good.join(' ')}{good.length && rest.length ? ' ' : ''}{rest.length > 0 && <span>{rest.join(' ')}</span>}</p>
}

/** The targets as tabs: one container split by hairlines, the chosen one filled. */
function Tabs({ paths, sel, onPick }) {
  const cols = paths.length === 4 ? 2 : Math.min(3, paths.length)
  return <div className="tp-tabs" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} role="group" aria-label={t('Targets')}>
    {paths.map(g => <button type="button" key={g.metric} className={'tp-tab' + (g.metric === sel ? ' on' : '')} aria-pressed={g.metric === sel} onClick={() => onPick(g.metric)}>
      <span className="tp-tab-l">{shortName(g)}</span>
      <span className="tp-tab-v num">{g.now ? <>{scanNum(g.now.value, 1)}<Unit g={g} /></> : '–'}</span>
      <span className={'tp-tab-s bs-' + g.tone}>{stateWord(g.state)}</span>
    </button>)}
  </div>
}

/** The unit after a value, and a small "est." when the value is today's estimate. */
const Unit = ({ g }) => <small>{g.unit}{g.now?.estimated ? ' ' + t('est.') : ''}</small>

// Up to this many readings in view each gets a point; past it, the line alone.
const MANY = 12
const W0 = 326, H = 210, L = 36, R = 12, T = 16, B = 22
/**
 * The path chart: gridlines, months, today, the dashed path with its target, the readings, the
 * gap at today. Dragging across it reads the path on that day (`onScrub` gets the day, or null).
 * Drawn left to right in every language, like the body figure.
 */
function PathChart({ g, onScrub }) {
  const svg = useRef(null)
  const [w, setW] = useState(W0)
  const [scrub, setScrub] = useState(null)
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const read = () => { if (el.clientWidth > 120) setW(el.clientWidth) }
    read()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(read); ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const today = todayISO()
  const { span, path, readings, current: cur, gap, estimate: est, now } = g
  const days = Math.max(1, daysFrom(span.from, span.to))
  const x = iso => L + daysFrom(span.from, iso) / days * (w - L - R)
  const shown = readings.filter(r => r.date >= span.from)
  const ys = [...shown.map(r => r.value), g.target, ...(g.base ? [g.base.value] : []), ...(path ? [path.today] : []), ...(est ? [est.value + est.range, est.value - est.range] : [])]
  const lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo) * 0.14 || 1
  const y = v => T + (hi + pad - v) / (hi - lo + 2 * pad) * (H - T - B)
  const ticks = []
  for (let d = addDays(monthEnd(span.from), 1), last = -99; d <= span.to; d = addDays(monthEnd(d), 1)) {
    const px = x(d)
    if (px - last > 46 && w - R - px > 14) { ticks.push([d, px]); last = px }
  }
  const tx = today >= span.from && today <= span.to ? x(today) : null
  const old = cur && cur.ageDays > 3
  const gapOn = gap && Math.abs(gap.value) >= 0.1 && tx != null
  const gapTone = gap?.side === 'off' ? 'bad' : 'good'

  const dayAt = e => {
    const r = svg.current?.getBoundingClientRect()
    if (!r || !r.width) return null
    const px = Math.max(L, Math.min(w - R, (e.clientX - r.left) / r.width * w))
    return addDays(span.from, Math.round((px - L) / (w - L - R) * days))
  }
  const move = e => { const d = dayAt(e); if (!d) return; setScrub(d); onScrub(d) }
  const stop = () => { setScrub(null); onScrub(null) }
  // A few readings are each a point and each said; many (daily weigh-ins) are the line alone, and
  // said by their first, lowest, highest and latest.
  const few = shown.length <= MANY
  const said = r => fmtDate(r.date) + ': ' + valueText(r.value, g.unit)
  const pickBy = f => shown.reduce((a, b) => (f(b.value, a.value) ? b : a))
  const label = (few ? t('{0}, readings: {1}.', name(g), shown.map(said).join(', ') || '–')
    : t('{0}: first {1}, lowest {2}, highest {3}, latest {4}.', name(g), said(shown[0]), said(pickBy((a, b) => a < b)), said(pickBy((a, b) => a > b)), said(shown.at(-1))))
    + ' ' + (g.by ? t('Target {0} by {1}', targetText(g), fmtDate(g.by)) : t('Target {0}', targetText(g))) + '.'
    + (est ? ' ' + t('Estimated today, not measured: {0}, give or take {1}.', valueText(est.value, g.unit), scanNum(est.range, 1) + ' ' + changeUnit(g)) : '')
  // The estimate's dotted line: from the last measured point through the estimated days to today.
  const estLine = est && cur ? [{ date: cur.date, value: cur.value }, ...est.series.filter(p => p.date > cur.date)] : null

  return <svg ref={svg} className={'tp-chart' + (scrub ? ' scrubbing' : '')} dir="ltr" viewBox={`0 0 ${w} ${H}`} role="img" aria-label={label}
    onPointerDown={e => { try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* not every pointer can be held */ } move(e) }}
    onPointerMove={e => { if (e.buttons || e.pointerType === 'mouse') move(e) }}
    onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}>
    {[lo, (lo + hi) / 2, hi].map((v, n) => <g key={n}>
      <line className="tp-grid" x1={L} x2={w - R} y1={y(v)} y2={y(v)} />
      <text x={L - 6} y={y(v) + 4} textAnchor="end">{scanNum(v, 1)}</text>
    </g>)}
    {ticks.map(([d, px]) => <text key={d} x={px} y={H - 5} textAnchor="middle">{t(MONTHS[+d.slice(5, 7) - 1])}</text>)}
    {tx != null && <>
      <line className="tp-today" x1={tx} x2={tx} y1={T - 4} y2={H - B} />
      <text className="tp-fade" x={tx} y={T - 6} textAnchor="middle">{t('Today')}</text>
    </>}
    {path ? <>
      {/* A solid line that draws itself, with gaps in the card's colour laid over it: a dashed line that draws. */}
      <path className="tp-pline tp-draw" pathLength="1" d={`M${x(path.from.date)} ${y(path.from.value)}L${x(path.to.date)} ${y(path.to.value)}`} />
      <path className="tp-pdash" d={`M${x(path.from.date)} ${y(path.from.value)}L${x(path.to.date)} ${y(path.to.value)}`} />
      <circle className="tp-fade tp-ring" cx={x(path.to.date)} cy={y(g.target)} r="4" />
      <text className="tp-ink tp-fade" x={x(path.to.date) - 8} y={y(g.target) + (g.way < 0 ? -8 : 16)} textAnchor="end">{targetText(g)}</text>
      {tx != null && <circle className="tp-fade tp-ptoday" cx={tx} cy={y(path.today)} r="3.5" />}
    </> : <>
      <line className="tp-level" x1={L} x2={w - R} y1={y(g.target)} y2={y(g.target)} />
      <text className="tp-ink tp-fade" x={L + 4} y={y(g.target) - 7} textAnchor="start">{t('Target {0}', targetText(g))}</text>
    </>}
    {shown.length > 1 && <polyline className="tp-you tp-draw b" pathLength="1" points={shown.map(r => x(r.date) + ',' + y(r.value)).join(' ')} />}
    {shown.map((r, n) => {
      const me = cur && r.date === cur.date && n === shown.length - 1
      if (!me && !few) return null
      return <circle key={r.date} className={'tp-fade ' + (me ? 'tp-me' : 'tp-pt')} cx={x(r.date)} cy={y(r.value)} r={me ? 5 : 3} />
    })}
    {/* Between scans: the estimate as a dotted line to today, its give-or-take as a soft band
        and a hollow marker, never a measured point. Without one, an old reading is carried
        forward flat, not as a fact. */}
    {estLine && estLine.length > 1 && <polyline className="tp-proj tp-est tp-fade" points={estLine.map(p => x(p.date) + ',' + y(p.value)).join(' ')} />}
    {est && tx != null && <>
      <line className="tp-band tp-fade" x1={tx} x2={tx} y1={y(est.value + est.range)} y2={y(est.value - est.range)} />
      <circle className="tp-estpt tp-fade" cx={tx} cy={y(est.value)} r="4.5" />
    </>}
    {!est && old && tx != null && <line className="tp-proj tp-fade" x1={x(cur.date)} x2={tx} y1={y(cur.value)} y2={y(cur.value)} />}
    {gapOn && <>
      <line className={'tp-gap tp-fade ' + gapTone} x1={tx} x2={tx} y1={y(path.today)} y2={y(now.value)} />
      <text className={'tp-gap-t tp-fade ' + gapTone} x={tx > w - 80 ? tx - 10 : tx + 10} textAnchor={tx > w - 80 ? 'end' : 'start'}
        y={(y(path.today) + y(now.value)) / 2 + 4}>{signed(gap.value) + ' ' + changeUnit(g)}</text>
    </>}
    {scrub && <line className="tp-scrub" x1={x(scrub)} x2={x(scrub)} y1={T} y2={H - B} />}
  </svg>
}

/** One target on its path: the answer, the chart, the read-out and three figures. */
function PathCard({ g }) {
  const [ref, seen] = useSeen(0.25)
  const [scrub, setScrub] = useState(null)
  const cur = g.current, path = g.path, est = g.estimate, now = g.now
  const gapText = !g.gap ? null : g.gap.side === 'on' ? t('on its path')
    : g.gap.side === 'ahead' ? t('{0} ahead of today’s path', signed(g.gap.value) + ' ' + changeUnit(g)) : t('{0} off today’s path', signed(g.gap.value) + ' ' + changeUnit(g))
  const SOURCE = { scan: d => t('Scan of {0}', d), 'weigh-in': d => t('Weigh-in of {0}', d), measurement: d => t('Check-in of {0}', d) }
  const LAST = {
    scan: (v, d) => t('last scan {0} on {1}', v, d), 'weigh-in': (v, d) => t('last weigh-in {0} on {1}', v, d), measurement: (v, d) => t('last check-in {0} on {1}', v, d),
  }
  const when = !cur ? t('No reading yet')
    : now.estimated ? t('Estimated today, give or take {0}', scanNum(est.range, 1) + ' ' + changeUnit(g)) + ' · ' + (LAST[cur.source] || LAST.scan)(valueText(cur.value, g.unit), fmtDate(cur.date))
    : (SOURCE[cur.source] || SOURCE.scan)(fmtDate(cur.date) + (cur.ageDays > 3 ? ', ' + daysAgo(cur.ageDays) : ''))
  const toGo = now && now.toGo && g.verdict !== 'reached' ? ' · ' + t('{0} to go', scanNum(Math.abs(now.toGo), 1) + ' ' + changeUnit(g)) : ''
  const idle = path ? fill(t('Path today: {0}. Drag across the chart for any date.'), [<b key="v">{valueText(path.today, g.unit)}</b>])
    : t('No date on this target, so there is no path to follow, only the line to reach.')
  const read = !scrub || !path ? idle : scrub < path.from.date ? t('Before the target was set ({0}).', fmtDate(path.from.date))
    : fill(t('On {0} the path is at {1}.'), [<b key="d">{fmtDate(scrub)}</b>, <b key="v">{valueText(pathAt(path, scrub), g.unit)}</b>])
  const doing = g.pace.perWeek
  const doingTone = doing == null || !g.way || !doing ? 'flat' : Math.sign(doing) === g.way ? 'good' : 'bad'
  const u = changeUnit(g)
  const doingWhat = g.pace.estimated ? t('{0} a week, estimated since the scan', u) : g.metric === 'weight' ? t('{0} a week, last four weeks', u) : cur?.source === 'measurement' ? t('{0} a week, last two check-ins', u) : t('{0} a week, last two scans', u)
  const head = g.way > 0 ? t('{0} up to {1}', name(g), targetText(g)) : t('{0} down to {1}', name(g), targetText(g))
  const due = !g.by ? t('no date set') : t('by {0}', fmtDate(g.by)) + ' · ' + (g.daysLeft > 0 ? tn('{0} day left', '{0} days left', g.daysLeft) : t('the deadline has passed'))

  return <div className={'card tp-card' + (seen || reducedMotion() ? ' in' : '')} ref={ref} data-path-card={g.metric}>
    <div className="tp-head"><h2>{head}</h2><span className="tp-due num">{due}</span></div>
    <div className="tp-answer">
      <span className="tp-v num">{now ? <>{scanNum(now.value, 1)}<Unit g={g} /></> : '–'}</span>
      {gapText && <span className={'tp-g num bs-' + (g.gap.side === 'off' ? 'bad' : 'good')}>{gapText}</span>}
    </div>
    <div className="tp-answer-s num">{when}{toGo}</div>
    <PathChart g={g} onScrub={setScrub} />
    <div className="tp-legend">
      <span><i className="you" />{t('You')}</span>
      <span><i className="path" />{path ? t('The path') : t('Target')}</span>
      {est ? <span><i className="proj" />{t('Estimate between scans')}</span> : cur && cur.ageDays > 3 && <span><i className="proj" />{t('Not measured since')}</span>}
    </div>
    <div className="tp-readout num" aria-live="polite">{read}</div>
    <div className="tp-strip num">
      <div><div className="tp-sl">{path ? t('Path today') : t('Target')}</div><div className="tp-sv">{path ? valueText(path.today, g.unit) : targetText(g)}</div>
        <div className="tp-ss">{path ? t('{0}% of the time gone', path.timeGonePct) : t('No deadline')}</div></div>
      <div><div className="tp-sl">{t('Needed')}</div><div className="tp-sv">{g.neededPerWeek == null ? '–' : signed(g.neededPerWeek, 2)}</div>
        <div className="tp-ss">{g.neededPerWeek == null ? '' : t('{0} a week from here', u)}</div></div>
      <div><div className="tp-sl">{t('Doing')}</div><div className={'tp-sv bs-' + doingTone}>{doing == null ? '–' : signed(doing, 2)}</div>
        <div className="tp-ss">{doingWhat}</div></div>
    </div>
  </div>
}

/**
 * How today's estimate was made, step by step as lib/goal-path.js prints it (the changes add up
 * to the result as shown), how far to trust it, and whether today's training is in it. Only for
 * a value that is an estimate.
 */
function HowMade({ g }) {
  const est = g.estimate
  if (!g.now?.estimated || !est?.working.length) return null
  const u = changeUnit(g)
  const tone = c => (!c || !g.way ? 'bs-flat' : Math.sign(c) === g.way ? 'bs-good' : 'bs-bad')
  const training = r => [tn('{0} session', '{0} sessions', r.sessions),
    ...(g.metric === 'smm' ? [tn('{0} working set', '{0} working sets', r.sets)] : r.cardioMin > 0 ? [t('{0} of cardio', fmtDur(r.cardioMin * 60000))] : [])].join(', ')
  const label = r => r.step === 'scan' ? t('Last scan, {0}', fmtDate(r.date)) : r.step === 'training' ? t('Training since: {0}', training(r))
    : r.step === 'drift' ? t('Your usual drift between scans') : r.step === 'weigh-in' ? t('Weigh-in of {0}', fmtDate(r.date)) : t('Estimate today')
  const miss = est.trust.miss == null ? '–' : scanNum(est.trust.miss, 1) + ' ' + u
  return <>
    <h4 className="tp-cap">{t('How today’s estimate was made')}</h4>
    <div className="tp-list tp-how" data-how>
      {est.working.map((r, n) => <div key={n} className={'tp-cp tp-step' + (r.step === 'result' ? ' now' : '')} data-step={r.step}>
        <div className="tp-cp-d">{label(r)}</div>
        <div className={'tp-cp-v num' + ('change' in r ? ' ' + tone(r.change) : '')}>{'change' in r ? (r.change ? signed(r.change) : '0') + ' ' + u : valueText(r.value, g.unit)}</div>
      </div>)}
      <div className="tp-cp tp-note" data-trust>{est.trust.checked
        ? tn('Checked against {0} earlier scan: off by {1} on average.', 'Checked against {0} earlier scans: off by {1} on average.', est.trust.checked, miss)
        : t('No scan has been checked against an estimate yet. The next one sets how far to trust it.')}</div>
      <div className="tp-cp tp-note" data-today>{est.todaySession.included ? t('Today’s training is counted.') : t('Nothing from today is counted yet.')}</div>
    </div>
  </>
}

/** Month by month: where the path says the target should be, and what was measured near it. */
function Checkpoints({ g }) {
  if (!g.checkpoints.length) return null
  return <>
    <h4 className="tp-cap">{t('Checkpoints')}</h4>
    <div className="tp-list">{g.checkpoints.map(c => <div key={c.date} className={'tp-cp' + (c.past ? ' past' : '') + (c.next ? ' now' : '')} data-checkpoint={c.date}>
      <div className="tp-cp-d">{fmtDate(c.date)}{c.next ? <small>{t('next checkpoint')}</small> : c.deadline ? <small>{t('the target')}</small> : null}</div>
      <div className="tp-cp-v num">{valueText(c.value, g.unit)}</div>
      <div className={'tp-cp-got num ' + (c.reading ? (c.hit ? 'bs-good' : 'bs-bad') : 'bs-flat')}>
        {c.reading ? t('you: {0}', valueText(c.reading.value, g.unit)) : c.past ? t('not measured') : ''}</div>
    </div>)}</div>
  </>
}

// Where an old reading comes from: the day, how long ago, and the goals that read it.
const STALE = {
  scan: (d, ago, names) => t('From the scan of {0}, {1}: {2}.', d, ago, names),
  'weigh-in': (d, ago, names) => t('From the weigh-in of {0}, {1}: {2}.', d, ago, names),
  measurement: (d, ago, names) => t('From the check-in of {0}, {1}: {2}.', d, ago, names),
}
/** One notice for every goal whose reading is old, grouped by the reading it comes from. */
function Stale({ paths }) {
  const old = paths.filter(g => g.stale && g.current)
  if (!old.length) return null
  const groups = []
  for (const g of old) {
    const key = g.current.source + ' ' + g.current.date
    const have = groups.find(x => x.key === key)
    if (have) have.goals.push(g); else groups.push({ key, source: g.current.source, date: g.current.date, age: g.current.ageDays, goals: [g] })
  }
  const scans = old.filter(g => g.current.source === 'scan').length
  // While an estimate stands in for an old scan, the notice says what the dotted line is.
  const estimated = old.some(g => g.now?.estimated)
  return <div className="tp-notice">
    <Icon name="info" />
    <span>
      {groups.map(x => (STALE[x.source] || STALE.scan)(fmtDate(x.date, false, true), daysAgo(x.age), listOf(x.goals.map(name)))).join(' ')}
      {estimated ? ' ' + t('Until the next scan the dotted line is an estimate, and the scan then corrects it.')
        : scans > 0 && ' ' + (scans > 1 ? t('A new scan brings these up to date.') : t('A new scan brings it up to date.'))}
    </span>
  </div>
}

// The screens Targets is opened from, and the name its back button says.
const BACK = { '/home': () => t('Home'), '/stats': () => t('Stats'), '/body-composition': () => t('Body composition') }

export default function Targets() {
  const nav = useNavigate()
  const loc = useLocation()
  const S = useStore(s => s.S)
  // Back goes where it was opened from, the way Muscles does (router state `from`); Home by default.
  const back = BACK[loc.state?.from] ? loc.state.from : '/home'
  const paths = useMemo(() => goalPaths(S), [S.bodyGoals, S.targetW, S.unit, S.measurements, S.bodyweight, S.workouts]) // eslint-disable-line react-hooks/exhaustive-deps
  const [pick, setPick] = useState(null)
  const g = paths.find(p => p.metric === pick) || paths[0]
  const header = <div className="hdr">
    <button className="iconbtn" data-back={back} onClick={() => nav(back)} aria-label={BACK[back]()}><Icon name="chevronLeft" /></button>
    <div style={{ flex: 1, marginInlineStart: 12 }}><h1>{t('Targets')}</h1><div className="sub">{t('Set with Claude')}</div></div>
  </div>
  if (!g) return <div className="narrow bs tp">
    {header}
    <div className="card tp-empty"><Hint className="tp-hint-in" /></div>
  </div>
  return <div className="narrow bs tp">
    {header}
    <Lead paths={paths} />
    <Tabs paths={paths} sel={g.metric} onPick={setPick} />
    {/* Keyed by the target, so choosing another plays its chart again. */}
    <PathCard key={g.metric} g={g} />
    <HowMade g={g} />
    <Checkpoints g={g} />
    <Stale paths={paths} />
    <Hint className="tp-hint" />
  </div>
}
