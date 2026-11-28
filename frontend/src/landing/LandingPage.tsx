import { Activity, ArrowRight, ArrowUpRight, BarChart3, Check, ChevronDown, CirclePlay, Dna, FlaskConical, GitBranch, Menu, Pause, Play, ShieldCheck, X } from 'lucide-react'
import { animate, domAnimation, LazyMotion, m, useInView, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import measured from '../data/measured.json'
import { CardArc, LineageArt } from './CardArc'
import { SkyBackground } from './SkyBackground'
import './tokens.css'
import './landing.css'

const github = import.meta.env.VITE_GITHUB_URL || 'https://github.com/search?q=darwin+flagsmith&type=repositories'
const githubLabel = import.meta.env.VITE_GITHUB_URL ? undefined : 'Search GitHub for Darwin Flagsmith repositories'
const demo = import.meta.env.VITE_DEMO_URL || '/darwin-demo.webm'
const hackathon = 'https://www.wemakedevs.org/hackathons/flagsmith'
const technologies = ['Flagsmith', 'FastAPI', 'React', 'Ollama', 'Docker', 'SQLite', 'pytest']

function HeadlineLine({ words, light }: { words: string[]; light?: boolean }) {
  return <span className={light ? 'headline-line headline-light' : 'headline-line'} aria-hidden="true">
    {words.map((word, index) => <span className="headline-word" data-word={word} key={word}>{index > 0 && ' '}{word}</span>)}
  </span>
}

function Brand() {
  return <a className="landing-brand" href="#home"><Dna aria-hidden="true" />Darwin</a>
}

function GithubLink({ pill = false }: { pill?: boolean }) {
  return <a className={pill ? 'landing-button landing-primary' : 'landing-text-link'} href={github} title={githubLabel} target="_blank" rel="noreferrer">
    {pill ? 'View on GitHub' : 'GitHub'} <ArrowUpRight aria-hidden="true" />
  </a>
}

function StartLink() {
  return <a className="landing-button landing-primary landing-start" href="#patchreplay">Open PatchReplay <span><ArrowUpRight aria-hidden="true" /></span></a>
}

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  return <><a href="#home" onClick={onNavigate}>Home</a><a href="#patchreplay" onClick={onNavigate}>PatchReplay</a><a href="#how-it-works" onClick={onNavigate}>How it works</a></>
}

function ExtraLinks({ onNavigate }: { onNavigate: () => void }) {
  return <><a href="#about" onClick={onNavigate}>About Darwin</a><a href="#releases" onClick={onNavigate}>Releases</a><a href="#simulator" onClick={onNavigate}>Policy simulator</a></>
}

function Navbar() {
  const more = useRef<HTMLDetailsElement>(null)
  const mobile = useRef<HTMLDetailsElement>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  function closeOnEscape(event: KeyboardEvent<HTMLDetailsElement>) {
    if (event.key !== 'Escape' || !event.currentTarget.open) return
    event.currentTarget.open = false
    event.currentTarget.querySelector('summary')?.focus()
  }

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (!(event.target instanceof Node)) return
      for (const menu of [more.current, mobile.current]) {
        if (menu?.open && !menu.contains(event.target)) menu.open = false
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])

  return <header className="landing-nav">
    <Brand />
    <nav className="landing-nav-links" aria-label="Main navigation">
      <NavLinks />
      <details ref={more} onKeyDown={closeOnEscape} onToggle={event => setMoreOpen(event.currentTarget.open)}>
        <summary role="button" aria-expanded={moreOpen}>More <ChevronDown aria-hidden="true" /></summary>
        <div className="landing-menu"><ExtraLinks onNavigate={() => { if (more.current) more.current.open = false }} /></div>
      </details>
    </nav>
    <GithubLink pill />
    <details className="landing-mobile-nav" ref={mobile} onKeyDown={closeOnEscape} onToggle={event => setMobileOpen(event.currentTarget.open)}>
      <summary role="button" aria-label="Navigation menu" aria-expanded={mobileOpen}><Menu aria-hidden="true" /></summary>
      <nav className="landing-menu" aria-label="Mobile navigation">
        <NavLinks onNavigate={() => { if (mobile.current) mobile.current.open = false }} />
        <ExtraLinks onNavigate={() => { if (mobile.current) mobile.current.open = false }} />
        <GithubLink />
      </nav>
    </details>
  </header>
}

function Hero({ onDemo }: { onDemo: () => void }) {
  return <section id="home" className="landing-hero landing-sky-panel" aria-labelledby="landing-hero-title">
    <SkyBackground />
    <Navbar />
    <div className="landing-hero-copy" id="landing-content" tabIndex={-1}>
      <h1 id="landing-hero-title" aria-label="Replay real bugs before you roll out">
        <HeadlineLine words={['Replay', 'real', 'bugs']} />
        <HeadlineLine light words={['before', 'you', 'roll', 'out']} />
      </h1>
      <p>Compare what two coding agents fix and what they break. Replay the patches, check unseen bugs, and make the rollout decision with Flagsmith.</p>
      <div className="landing-actions">
        <button type="button" className="landing-button landing-secondary" onClick={onDemo}><CirclePlay aria-hidden="true" /> View demo</button>
        <StartLink />
      </div>
    </div>
    <CardArc />
    <SkyBackground foreground />
    <a className="landing-hero-note" href={hackathon} target="_blank" rel="noreferrer">Built for the Flagsmith Toggle Wars hackathon <ArrowUpRight aria-hidden="true" /></a>
  </section>
}

function Marquee() {
  const [paused, setPaused] = useState(false)
  return <section className="landing-marquee" aria-label="Built with" data-paused={paused}>
    <span className="landing-kicker">Built with</span>
    <ul className="landing-sr-only">{technologies.map(technology => <li key={technology}>{technology}</li>)}</ul>
    <div className="marquee-window" aria-hidden="true"><div className="marquee-track">
      {[false, true].map(duplicate => <div className="marquee-group" key={String(duplicate)}>
        {technologies.map(technology => <span key={technology}>{technology}</span>)}
      </div>)}
    </div></div>
    <button className="marquee-toggle" type="button" onClick={() => setPaused(value => !value)} aria-label={paused ? 'Play technology marquee' : 'Pause technology marquee'}>
      {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
    </button>
  </section>
}

function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const reduced = useReducedMotion()
  return <m.div className={className} initial={reduced ? false : 'hidden'} whileInView="visible" viewport={{ once: true }}
    variants={{ hidden: { opacity: 0, y: 'var(--reveal-distance)' }, visible: { opacity: 1, y: 0 } }} transition={{ duration: .42 }}>
    {children}
  </m.div>
}

function AboutStatement() {
  return <section className="landing-about landing-width" id="about" aria-labelledby="landing-about-title">
    <Reveal>
      <span className="landing-kicker landing-dot">About Darwin</span>
      <h2 id="landing-about-title">An experimentation platform<br className="about-break" /> dedicated to building{' '}
        <span className="about-phrase"><span className="about-icon about-blue"><Activity aria-hidden="true" /></span> provable agents</span>
        <br className="about-break" />{' '}<span className="about-muted">and{' '}<span className="about-phrase"><span className="about-icon about-lime"><ShieldCheck aria-hidden="true" /></span> safer releases</span></span>
      </h2>
    </Reveal>
  </section>
}

function Metric({ value, suffix = '' }: { value: number | null; suffix?: string }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const visible = useInView(anchor, { once: true })
  const reduced = useReducedMotion()
  const [animated, setAnimated] = useState<number | null>(null)

  useEffect(() => {
    if (!visible || reduced || value === null) return
    const playback = animate(0, value, { duration: .75, ease: 'easeOut', onUpdate: latest => setAnimated(Math.round(latest)) })
    return () => playback.stop()
  }, [reduced, value, visible])

  return <span className="bento-value" ref={anchor}>
    {value === null ? <><span>—</span><small className="bento-sample">Sample data</small></> : <>
      <span aria-hidden="true">{(reduced ? value : animated ?? value).toLocaleString('en-US')}{suffix}</span>
      <span className="landing-sr-only">{value.toLocaleString('en-US')}{suffix}</span>
    </>}
  </span>
}

function BentoStats() {
  return <section className="landing-width landing-bento" aria-label="Darwin experiment and release figures">
    <Reveal className="bento-layout">
      <article className="bento-card bento-trials">
        <SkyBackground />
        <div className="bento-trials-top"><Brand /><a href="#arena" className="bento-icon-link" aria-label="Open the live experiment arena"><BarChart3 aria-hidden="true" /></a></div>
        <LineageArt className="bento-tree" />
        <div className="bento-trials-stat"><Metric value={measured.trialsRun} /><h3>Arena trials run</h3><p>Completed trials across reconciled Flagsmith experiments.</p></div>
      </article>
      <article className="bento-card bento-approval">
        <h3>Releases needing human approval</h3><Metric value={100} suffix="%" />
        <div className="bento-approval-proof">
          <div className="approval-icons" aria-hidden="true"><FlaskConical /><ArrowRight /><ShieldCheck /><ArrowRight /><Check /></div>
          <p>Nothing ships without a human approving the evidence.</p>
        </div>
      </article>
      <div className="bento-side">
        <article className="bento-card bento-strategies"><h3>Strategies evaluated</h3><Metric value={measured.strategiesEvaluated} /><p>Distinct genomes tested on real coding tasks.</p></article>
        <article className="bento-card bento-holdout"><h3>Holdout tasks verified</h3><Metric value={measured.holdoutTasksVerified} /></article>
      </div>
    </Reveal>
  </section>
}

const steps = [
  { title: 'Replay a merged bug', detail: 'Verify the upstream regression on the pre-fix and merged revisions.', icon: GitBranch },
  { title: 'Compare patches', detail: 'Run both agents on the same checkout and inspect which fixes they gain or lose.', icon: FlaskConical },
  { title: 'Check unseen bugs', detail: 'Freeze the candidates and budget, then evaluate a separate set of bugs.', icon: Activity },
  { title: 'Decide whether to ship', detail: 'Review the Flagsmith result and test evidence before approving a rollout.', icon: ShieldCheck },
]

function HowItWorks() {
  return <section className="landing-width landing-workflow" id="how-it-works" aria-labelledby="landing-flow-title">
    <Reveal>
      <span className="landing-kicker landing-dot">How it works</span>
      <h2 id="landing-flow-title">From a repository bug to a rollout decision.</h2>
      <div className="landing-steps">{steps.map(({ title, detail, icon: Icon }) => <article className="landing-step" key={title}>
        <span><Icon aria-hidden="true" /></span><h3>{title}</h3><p>{detail}</p>
      </article>)}</div>
    </Reveal>
  </section>
}

function CtaPanel() {
  return <section className="landing-cta landing-sky-panel" aria-labelledby="landing-cta-title">
    <SkyBackground />
    <Reveal className="landing-cta-copy"><h2 id="landing-cta-title">See what your upgrade would fix.</h2>
      <div className="landing-actions"><StartLink /><GithubLink /></div>
    </Reveal>
  </section>
}

function Footer({ onDemo }: { onDemo: () => void }) {
  return <footer className="landing-footer landing-width"><Brand />
    <nav aria-label="Footer navigation"><GithubLink /><button className="landing-text-link" type="button" onClick={onDemo}>Demo video</button>
      <a className="landing-text-link" href={hackathon} target="_blank" rel="noreferrer">Hackathon <ArrowUpRight aria-hidden="true" /></a>
    </nav>
  </footer>
}

export function LandingPage() {
  const dialog = useRef<HTMLDialogElement>(null)
  const [showDemo, setShowDemo] = useState(false)

  function openDemo() {
    dialog.current?.showModal()
    setShowDemo(true)
  }

  return <LazyMotion features={domAnimation} strict><div className="darwin-landing">
    <a className="landing-skip" href="#landing-content">Skip to content</a>
    <main><Hero onDemo={openDemo} /><Marquee /><AboutStatement /><BentoStats /><HowItWorks /><CtaPanel /></main>
    <Footer onDemo={openDemo} />
    <dialog className="landing-demo" ref={dialog} onClose={() => setShowDemo(false)} aria-labelledby="landing-demo-title">
      <div className="landing-demo-header"><h2 id="landing-demo-title">Darwin experiment walkthrough</h2><button type="button" aria-label="Close demo" onClick={() => dialog.current?.close()}><X aria-hidden="true" /></button></div>
      {showDemo && <video controls playsInline preload="metadata" src={demo} aria-label="Recorded Darwin console walkthrough" />}
      <details className="landing-transcript"><summary>Read the walkthrough</summary>
        <ol>
          <li>Flagsmith assigned the standard-budget arena’s predefined trials. The agent generated Python, which isolated pytest scored.</li>
          <li>In a separate arena, G07 cleared the quality and sandbox gates. The completion-token budget blocked its advancement.</li>
          <li>G05 passed the paired holdout. A human approved its release, and an ordinary runtime request confirmed that Flagsmith served G05.</li>
          <li>The approved rollback restored G01 through the same flag. The lineage view records both strategies.</li>
        </ol>
      </details>
    </dialog>
  </div></LazyMotion>
}
