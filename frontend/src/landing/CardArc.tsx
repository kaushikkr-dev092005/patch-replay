import { Activity, ArrowDownRight, Check, CirclePlus, Fingerprint, GitFork, Network, ShieldCheck, Wallet } from 'lucide-react'
import { m, useMotionValue, useReducedMotion, useSpring } from 'motion/react'
import type { CSSProperties, PointerEvent, ReactNode } from 'react'

export function LineageArt({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 300 164" fill="none" aria-hidden="true" focusable="false">
    <g stroke="currentColor" strokeWidth="1.2" opacity=".58">
      <path d="M150 22v32m0 0c0 22-66 17-66 41m66-41c0 22 66 17 66 41M84 95c0 23-48 16-48 47m48-47c0 23 18 16 18 47m114-47c0 23-18 16-18 47m18-47c0 23 48 16 48 47" />
      <path d="M0 104h300M0 48h300m-194-48v164m89-164v164" opacity=".28" strokeDasharray="3 6" />
    </g>
    <g className="lineage-art-dots">
      <circle cx="150" cy="23" r="13" /><circle cx="84" cy="95" r="8" /><circle cx="216" cy="95" r="8" />
      <circle cx="36" cy="142" r="5" /><circle cx="102" cy="142" r="5" /><circle cx="198" cy="142" r="5" /><circle cx="264" cy="142" r="5" />
    </g>
    <path d="m146 23 3 3 6-7" stroke="var(--ink)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function Trend() {
  return <svg viewBox="0 0 138 76" fill="none" className="arc-trend" aria-hidden="true" focusable="false">
    <path d="M6 14h126M6 36h126M6 58h126" stroke="var(--chart-grid)" strokeDasharray="3 4" />
    <path d="m6 57 18-5 17 2 14-12 17 1 17-16 11 3 17-18 15-5v63H6Z" fill="var(--chart-fill)" />
    <path d="m6 57 18-5 17 2 14-12 17 1 17-16 11 3 17-18 15-5" stroke="var(--chart-blue)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    <path d="m6 66 18-3 17 2 14-5 17 3 17-7 11 3 17-8 15 2" stroke="var(--chart-secondary)" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
}

type Card = { tone: string; title: string; icon: ReactNode; content: ReactNode }

const cards: Card[] = [
  { tone: 'white', title: 'Token budget', icon: <Wallet />, content: <><div className="arc-budget"><ArrowDownRight /> Budget enforced</div><div className="arc-rule" /><div className="arc-rule arc-rule-short" /></> },
  { tone: 'art', title: 'Genome lineage', icon: <GitFork />, content: <><LineageArt className="arc-tree" /><p>Every change<br />has a history.</p></> },
  { tone: 'white', title: 'Win probability', icon: <Activity />, content: <><div className="arc-meter"><span /></div><div className="arc-meter-note"><span>Control</span><span>Candidate</span></div><div className="arc-rule" /></> },
  { tone: 'dark', title: 'PatchReplay', icon: <Fingerprint />, content: <><strong>Evidence before release.</strong><div className="arc-dark-mark"><Network /></div></> },
  { tone: 'white', title: 'Arena pass rate', icon: <Activity />, content: <><Trend /><div className="arc-chart-label"><i />Candidate <i />Control</div></> },
  { tone: 'glass', title: 'New experiment', icon: <CirclePlus />, content: <><div className="arc-plus"><CirclePlus /></div><p>Test a strategy</p></> },
  { tone: 'white', title: 'Holdout verified', icon: <ShieldCheck />, content: <><div className="arc-check"><Check /></div><p>Ready for<br />human review.</p></> },
]

export function CardArc() {
  const reduceMotion = useReducedMotion()
  const targetX = useMotionValue(0)
  const targetY = useMotionValue(0)
  const x = useSpring(targetX, { stiffness: 90, damping: 25 })
  const y = useSpring(targetY, { stiffness: 90, damping: 25 })

  function parallax(event: PointerEvent<HTMLDivElement>) {
    if (reduceMotion || event.pointerType !== 'mouse') return
    const bounds = event.currentTarget.getBoundingClientRect()
    const limit = Number(getComputedStyle(event.currentTarget).getPropertyValue('--arc-parallax'))
    targetX.set(((event.clientX - bounds.left) / bounds.width * 2 - 1) * limit)
    targetY.set(((event.clientY - bounds.top) / bounds.height * 2 - 1) * limit)
  }

  return <div className="landing-arc" role="group" aria-label="Illustrative PatchReplay interfaces" tabIndex={0} onPointerMove={parallax}
    onPointerLeave={() => { targetX.set(0); targetY.set(0) }}>
    <m.div className="landing-arc-rig" style={reduceMotion ? undefined : { x, y }}>
      {cards.map((card, index) => {
        const step = index - Math.floor(cards.length / 2)
        const distance = Math.abs(step)
        const position = { '--arc-step': step, '--arc-distance': distance, '--arc-order': index } as CSSProperties

        return <div className="arc-position" key={card.title} style={position}>
          <div className="arc-arrival"><div className={`arc-tile arc-${card.tone}`}>
            <div className="arc-heading"><span>{card.title}</span>{card.icon}</div>
            <div className="arc-content">{card.content}</div>
            <span className="arc-caption">Illustrative</span>
          </div></div>
        </div>
      })}
    </m.div>
  </div>
}
