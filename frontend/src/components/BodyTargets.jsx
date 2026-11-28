import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { t, dateLocale } from '../lib/i18n.js'
import { goalPaths, pathGroups } from '../lib/goal-path.js'
import { tappable } from '../lib/use-sheet-keyboard.js'
import Icon from './Icon.jsx'
import { scanNum, scanUnit, useSeen, reducedMotion } from './BodyScan.jsx'
import './BodyTargets.css'

// The way in to Targets (views/Targets.jsx): a compact card at the top of Stats → Body and of the
// Body composition screen. One row per target with a small track: the fill is the share of the
// way done, the tick where the path says today should be. Targets are set and changed by talking
// to Claude, so the card only reads them. Also the words and numbers the Targets screen shares.

/** A goal's state in words. Calls, so check-source-strings sees each one. */
const STATE = {
  reached: () => t('Reached'), ahead: () => t('Ahead'), 'on track': () => t('On track'), behind: () => t('Behind'),
  'no deadline': () => t('No deadline'), 'no data': () => t('No data'),
  'needs a scan': () => t('Needs a scan'), 'needs a weigh-in': () => t('Needs a weigh-in'),
}
export const stateWord = state => (STATE[state] || STATE['no data'])()
/** A goal's name where room is short (the tabs, the card's rows): the two long ones cut down. */
const SHORT = { smm: () => t('Muscle'), fat: () => t('Fat mass') }
export const shortName = g => (SHORT[g.metric] ? SHORT[g.metric]() : t(g.label))

/** A number with up to `max` decimals and at least `min`, in the app's language. */
export function numUpTo(v, min, max) {
  try { return new Intl.NumberFormat(dateLocale(), { minimumFractionDigits: min, maximumFractionDigits: max }).format(v + 0) } catch { return String(v) }
}
const withUnit = (n, unit) => (unit === '%' ? n + '%' : n + ' ' + unit)
/** A reading with its unit: "20.1%", "84.5 kg". */
export const valueText = (v, unit) => withUnit(scanNum(v, 1), unit)
/** A target as it was said: "25%", "82 kg", never "25.0%". */
export const targetText = g => withUnit(numUpTo(g.target, 0, 1), g.unit)
/** A change is said in points for body fat, in the goal's own unit for the rest. */
export const changeUnit = g => (g.unit === '%' ? scanUnit('pts') : g.unit)
/** A signed number: "+0.3", "−1.25". */
export const signed = (v, dp = 1) => (v > 0 ? '+' : v < 0 ? '−' : '') + scanNum(Math.abs(v), dp)
export const daysAgo = n => { try { return new Intl.RelativeTimeFormat(dateLocale(), { numeric: 'auto' }).format(-n, 'day') } catch { return String(n) } }
export const listOf = names => { try { return new Intl.ListFormat(dateLocale(), { type: 'conjunction' }).format(names) } catch { return names.join(', ') } }

/** How to set a target: there is no form, Claude does it. */
export const Hint = ({ className = 'tg-hint' }) => <p className={className}>{t('To set or change a target, tell Claude what you want to reach and by when.')}</p>

function Row({ g }) {
  const p = g.progressPct == null ? 0 : Math.max(0, Math.min(100, g.progressPct))
  return <div className="tg-row" data-metric={g.metric}>
    <div className="tg-row-a num">
      <span className="tg-row-n"><b>{shortName(g)}</b> {g.now ? <>{valueText(g.now.value, g.unit)}{g.now.estimated && <small className="tg-est"> {t('est.')}</small>}</> : '–'} <span className="tg-arrow" aria-hidden="true">→</span> {targetText(g)}</span>
      <span className={'tg-row-s bs-' + g.tone}>{stateWord(g.state)}</span>
    </div>
    {/* Left to right in every language, like the chart it stands for. */}
    <div className="tg-mini" dir="ltr" aria-hidden="true">
      <i style={{ width: p + '%' }} />
      {g.path && <u style={{ left: g.path.timeGonePct + '%' }} />}
    </div>
  </div>
}

/**
 * The Targets card for profile `S`: opens the Targets screen, telling it where it came from
 * (`from`, the way Muscles is opened) so its back button returns there. With no goals it says
 * how to set one, unless `quiet` (Home), where it is then left out.
 */
export default function TargetsCard({ S, from, quiet = false }) {
  const nav = useNavigate()
  const paths = useMemo(() => goalPaths(S), [S.bodyGoals, S.targetW, S.unit, S.measurements, S.bodyweight, S.workouts]) // eslint-disable-line react-hooks/exhaustive-deps
  const open = () => nav('/targets', from ? { state: { from } } : undefined)
  if (!paths.length && quiet) return null
  if (!paths.length) return <div className="card bs tg-card tg-empty" data-targets-card {...tappable(open)}>
    <div className="tg-top"><h2>{t('Targets')}</h2><Icon name="chevronRight" className="tg-chev" /></div>
    <Hint />
  </div>
  // Its own component, so the first goal that arrives with a sync still plays its entrance.
  return <Filled paths={paths} open={open} />
}

function Filled({ paths, open }) {
  const [ref, seen] = useSeen(0.25)
  const g = pathGroups(paths)
  return <div className={'card bs tg-card' + (seen || reducedMotion() ? ' in' : '')} ref={ref} data-targets-card {...tappable(open)}>
    <div className="tg-top">
      <h2>{t('Targets')}</h2>
      <span className="tg-top-s">{t('{0} of {1} on their path', g.onPath.length + g.reached.length, paths.length)}<Icon name="chevronRight" className="tg-chev" /></span>
    </div>
    {paths.map(p => <Row key={p.metric} g={p} />)}
  </div>
}
