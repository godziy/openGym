import { useEffect, useRef, useState } from 'react'
import { t, dateLocale } from '../lib/i18n.js'
import { fmtDate } from '../lib/format.js'
import { inbodyField, inbodyDelta, inbodyFinding } from '../lib/inbody.js'
import './BodyScan.css'

// The pieces of a body-composition scan that Stats and the Body composition screen both show:
// the score ring, the three headline figures and the one sentence on what changed.

export const reducedMotion = () => { try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches } catch { return false } }

/** A value to its field's decimals, in the app's language. */
export function scanNum(v, dp = 1) {
  if (v == null || !Number.isFinite(v)) return ''
  try { return new Intl.NumberFormat(dateLocale(), { minimumFractionDigits: dp, maximumFractionDigits: dp }).format(v + 0) } catch { return v.toFixed(dp) }
}
const UNIT_WORDS = { pts: 'pts' }
export const scanUnit = u => (UNIT_WORDS[u] ? t(UNIT_WORDS[u]) : u || '')

/** "+0.8", "−2.2 kg", or the word for no change. */
export function deltaText(key, delta, withUnit = false) {
  const f = inbodyField(key)
  if (!delta || !f) return ''
  if (delta.diff === 0) return t('no change')
  const u = scanUnit(f.du || f.unit)
  return (delta.diff > 0 ? '+' : '−') + scanNum(Math.abs(delta.diff), f.dp) + (withUnit && u ? ' ' + u : '')
}

/** True once the element has come on screen (and stays true). Without an observer: at once. */
export function useSeen(threshold = 0.35) {
  const ref = useRef(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (seen || !el) return
    if (typeof IntersectionObserver !== 'function') { setSeen(true); return }
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting && e.intersectionRatio >= threshold)) setSeen(true) }, { threshold: [threshold] })
    io.observe(el)
    return () => io.disconnect()
  }, [seen, threshold])
  return [ref, seen]
}

/**
 * A figure that rolls from the value it showed to the new one, from zero the first time. The
 * finished value is always in the markup, so a reader that does not wait for the roll, and
 * anyone who asked for less motion, gets the number itself.
 */
export function Count({ value, dp = 0, ms = 450, delay = 0 }) {
  const el = useRef(null), shown = useRef(null)
  useEffect(() => {
    const node = el.current
    if (!node || value == null) return
    const from = shown.current ?? 0
    shown.current = value
    if (reducedMotion() || from === value || typeof requestAnimationFrame !== 'function') { node.textContent = scanNum(value, dp); return }
    let raf = 0, timer = 0
    node.textContent = scanNum(from, dp)
    const run = () => {
      const t0 = performance.now()
      const step = now => {
        const p = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - p, 4)
        node.textContent = scanNum(from + (value - from) * e, dp)
        if (p < 1) raf = requestAnimationFrame(step)
      }
      raf = requestAnimationFrame(step)
    }
    if (delay) timer = setTimeout(run, delay); else run()
    return () => { clearTimeout(timer); cancelAnimationFrame(raf); node.textContent = scanNum(value, dp) }
  }, [value, dp, ms, delay])
  return <span ref={el} className="num" aria-label={scanNum(value, dp)}>{scanNum(value, dp)}</span>
}

const R = 49, C = 2 * Math.PI * R
/** The device's own score out of 100 as a ring that sweeps in. */
export function ScoreRing({ score, delta, first }) {
  const [on, setOn] = useState(reducedMotion())
  useEffect(() => { const id = requestAnimationFrame(() => setOn(true)); return () => cancelAnimationFrame(id) }, [])
  const has = score != null
  return <div className={'bs-ring' + (first ? '' : ' quick')}>
    <svg viewBox="0 0 112 112" aria-hidden="true">
      <circle className="bs-trk" cx="56" cy="56" r={R} />
      {has && <circle className="bs-arc" cx="56" cy="56" r={R} style={{ strokeDasharray: C, strokeDashoffset: on ? C * (1 - Math.max(0, Math.min(100, score)) / 100) : C }} />}
    </svg>
    <div className="bs-ring-in">
      <div className="bs-ring-v">{has ? <Count value={score} dp={0} ms={first ? 1100 : 450} /> : '–'}</div>
      <div className="bs-ring-l">{t('InBody score')}</div>
      {delta && <div className={'bs-ring-d bs-late num bs-' + delta.tone}>{deltaText('score', delta)}</div>}
    </div>
  </div>
}

// A translated sentence with its {n} places filled by elements, so a figure inside it can be
// coloured without cutting the sentence into words a translator cannot reorder.
export function fill(template, parts) {
  return String(template).split(/(\{\d\})/).map((bit, i) => {
    const m = /^\{(\d)\}$/.exec(bit)
    return m ? <span key={i}>{parts[+m[1]]}</span> : bit
  })
}

/** The one finding of a scan against the one before it. */
export function ScanFinding({ scan, prev, className = '' }) {
  const f = inbodyFinding(scan, prev)
  if (!prev) return <p className={'bs-finding ' + className}>{t('This is the first scan on file, so there is nothing to compare it with yet.')}</p>
  if (!f) return null
  const kg = d => (d.diff > 0 ? '+' : '−') + scanNum(Math.abs(d.diff), 1) + ' kg'
  const part = d => (d.diff === 0 ? t('unchanged') : <b className={'num bs-' + d.tone}>{kg(d)}</b>)
  const when = fmtDate(prev.d, false, prev.d.slice(0, 4) !== scan.d.slice(0, 4))
  const template = f.level ? t('Since {0}: weight is level ({1}), muscle is {2} and fat is {3}.')
    : f.weight.diff > 0 ? t('Since {0}: weight is up {1}, muscle is {2} and fat is {3}.')
    : t('Since {0}: weight is down {1}, muscle is {2} and fat is {3}.')
  const weight = f.level ? (f.weight.diff === 0 ? '0 kg' : kg(f.weight)) : scanNum(Math.abs(f.weight.diff), 1) + ' kg'
  return <p className={'bs-finding ' + className}>{fill(template, [when, <span className="num" key="w">{weight}</span>, part(f.muscle), part(f.fat)])}</p>
}

const THREE = ['w', 'smm', 'pbf']
/** The ring beside weight, muscle and body fat, each with its change since `prev`. */
export function ScanSummary({ scan, prev, first = false }) {
  return <div className="bs-hero">
    <ScoreRing score={scan.v.score} delta={inbodyDelta('score', scan, prev)} first={first} />
    <div className="bs-figs">{THREE.filter(k => scan.v[k] != null).map((k, n) => {
      const f = inbodyField(k), d = inbodyDelta(k, scan, prev)
      return <div className="bs-fig" key={k}>
        <span className="bs-fig-l">{t(f.short || f.label)}</span>
        <span className="bs-fig-r">
          <span className="bs-fig-v"><Count value={scan.v[k]} dp={f.dp} ms={first ? 800 : 400} delay={first ? 120 + n * 70 : 0} /></span>
          <span className="bs-fig-u">{scanUnit(f.unit)}</span>
          {d && <span className={'bs-fig-d bs-late num bs-' + d.tone}>{deltaText(k, d)}</span>}
        </span>
      </div>
    })}</div>
  </div>
}
