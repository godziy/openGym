import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, dateLocale } from '../lib/i18n.js'
import { fmtDate, fmtDateRange, fmtNum, fmtClock, isoOf } from '../lib/format.js'
import { reviewOf, reviewsOf, weekFigures } from '../lib/week-review.js'
import { goalStatus } from '../lib/body-goals.js'
import Icon from './Icon.jsx'
import { useSeen, reducedMotion } from './BodyScan.jsx'
import './WeekReview.css'

// The weekly review an assistant wrote into the profile (lib/week-review.js, the MCP tool
// save_weekly_review), on Home: the headline, three figures of the week against the one before,
// what changed and, behind Show all, what to do next week. The earlier weeks open in a sheet.
// Every line is text an AI wrote, so it is only ever shown as text (React escapes it), never as HTML.

const DAY = 86400000
const EARLIER = 3
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoOf(d) }
const rangeOf = r => fmtDateRange(r.week, addDays(r.week, 6))
// Who wrote it, as the assistant calls itself.
const NAMES = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini' }
const writer = by => NAMES[String(by).toLowerCase()] || String(by || 'claude').replace(/^\p{Ll}/u, c => c.toUpperCase())
// The weekday and time in the last few days, the date and time before that.
function writtenAt(at, now = Date.now()) {
  if (!(at > 0)) return ''
  const d = new Date(at)
  const day = now - at < 6 * DAY ? d.toLocaleDateString(dateLocale(), { weekday: 'short' }) : fmtDate(isoOf(d))
  return day + ' ' + fmtClock(at)
}
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '')

/** The way a weight change is better: -1 to lose, 1 to gain, 0 with no weight goal. */
function weightWay(S) {
  const g = goalStatus(S).find(x => x.metric === 'weight')
  if (!g) return 0
  return Math.sign(g.base ? g.target - g.base.value : g.toGo || 0)
}

/** Sessions, working sets and the mean weigh-in, each against the week before. */
function Figures({ S, week }) {
  const f = weekFigures(S, week)
  if (!f) return null
  const way = weightWay(S)
  const wc = f.weight.change
  const wTone = !way || !wc ? 'flat' : Math.sign(wc) === way ? 'good' : 'bad'
  return <div className="wr-kpis num">
    <div><div className="wr-kl">{t('Sessions')}</div><div className="wr-kv">{f.sessions.count}</div>
      <div className="wr-kd bs-flat">{t('{0} last week', f.sessions.last)}</div></div>
    <div><div className="wr-kl">{t('Working sets')}</div><div className="wr-kv">{f.sets.count}</div>
      {/* More sets is not better or worse by itself: grey whichever way it went. */}
      <div className="wr-kd bs-flat">{f.sets.change ? sign(f.sets.change) + Math.abs(f.sets.change) : t('no change')}</div></div>
    <div><div className="wr-kl">{t('Avg weight')}</div><div className="wr-kv">{f.weight.avg == null ? '–' : fmtNum(f.weight.avg) + ' ' + S.unit}</div>
      {wc != null && <div className={'wr-kd bs-' + wTone}>{wc ? sign(wc) + fmtNum(Math.abs(wc)) + ' ' + S.unit : t('no change')}</div>}</div>
  </div>
}

function Lines({ lines, next, animate }) {
  return <ul className={'wr-list' + (next ? ' next' : '')}>
    {lines.map((line, n) => <li key={n} style={animate ? { transitionDelay: 120 + n * 70 + 'ms' } : undefined}><i aria-hidden="true" /><span>{line}</span></li>)}
  </ul>
}

/** One review: the parts after the head, open or folded at "Next week". */
function ReviewBody({ S, r, open, animate, onGoal }) {
  return <>
    <h2 className="wr-h">{r.headline}</h2>
    <Figures S={S} week={r.week} />
    {r.changed.length > 0 && <><div className="wr-sec">{t('What changed')}</div><Lines lines={r.changed} animate={animate} /></>}
    {open && <div className="wr-more">
      {r.next.length > 0 && <><div className="wr-sec">{t('Next week')}</div><Lines lines={r.next} next /></>}
      {/* The goal lines open the targets on their paths (views/Targets.jsx). */}
      {(r.goals || []).length > 0 && <div className="wr-goals">{r.goals.map((line, n) => <button type="button" className="wr-goal" key={n} onClick={onGoal}>
        <span>{line}</span><Icon name="chevronRight" /></button>)}</div>}
    </div>}
  </>
}

function ReviewSheet({ week, close }) {
  const S = useStore(s => s.S)
  const nav = useNavigate()
  const r = reviewOf(S, week)
  if (!r) return null
  return <div className="bs wr wr-sheet in">
    <h3>{t('Weekly review')}</h3>
    <div className="wr-by"><span>{rangeOf(r)}</span></div>
    <ReviewBody S={S} r={r} open onGoal={() => { close(); nav('/targets', { state: { from: '/home' } }) }} />
    <div className="wr-foot"><span>{t('Written by {0}', writer(r.by))}{r.at ? ' · ' + writtenAt(r.at) : ''}</span></div>
  </div>
}

/** An earlier week's review, in a sheet of its own. */
export const weekReviewSheet = week => useUI.getState().openSheet(close => <ReviewSheet week={week} close={close} />)

/** The newest review on Home, and the few weeks before it. Nothing at all without a review. */
export default function WeekReviewCard({ S }) {
  const reviews = useMemo(() => reviewsOf(S), [S.weekReviews])
  if (!reviews.length || S.homeWeekReview === false) return null
  // Its own component, so a review that arrives with a sync while Home is open still plays.
  return <Latest key={reviews[0].week} S={S} r={reviews[0]} earlier={reviews.slice(1, 1 + EARLIER)} />
}

function Latest({ S, r, earlier }) {
  const nav = useNavigate()
  const [open, setOpen] = useState(false)
  const [ref, seen] = useSeen(0.25)
  const more = r.next.length > 0 || (r.goals || []).length > 0
  const still = reducedMotion()
  return <>
    <div className={'card bs wr' + (seen || still ? ' in' : '')} ref={ref} data-week-review>
      <div className="wr-by">
        <span className="wr-mark" aria-hidden="true"><Icon name="sparkles" /></span>
        <span>{t('Weekly review')} · {rangeOf(r)}</span>
      </div>
      <ReviewBody S={S} r={r} open={open} animate={!still} onGoal={() => nav('/targets', { state: { from: '/home' } })} />
      <div className="wr-foot">
        <span>{t('Written by {0}', writer(r.by))}{r.at ? ' · ' + writtenAt(r.at) : ''}</span>
        {more && <button type="button" className="wr-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? t('Show less') : t('Show all')}</button>}
      </div>
    </div>
    {earlier.length > 0 && <>
      <h4 className="wr-cap">{t('Earlier reviews')}</h4>
      <div className="wr-prevs">{earlier.map(x => <button type="button" className="wr-prev" key={x.week} onClick={() => weekReviewSheet(x.week)}>
        <span className="wr-prev-t"><span className="wr-prev-d">{rangeOf(x)}</span><span className="wr-prev-h">{x.headline}</span></span>
        <Icon name="chevronRight" />
      </button>)}</div>
    </>}
  </>
}
