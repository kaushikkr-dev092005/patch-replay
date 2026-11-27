import { AlertTriangle, ArrowUpRight, CircleDot, Radio } from 'lucide-react'
import type { ReactNode } from 'react'

export const colors = ['#C8F53C', '#B9A6F5', '#71DBBF']
export const number = (n: number | null | undefined, precision = 0) => n == null ? '—' : new Intl.NumberFormat('en', { maximumFractionDigits: precision }).format(n)
export const percent = (n: number | null | undefined, precision = 1) => n == null ? '—' : `${(100 * n).toFixed(precision)}%`
export const words = (s: string) => s.replaceAll('_', ' ')
export const timestamp = (s: string) => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s))

export function Chip({ children, tone = 'neutral' }: { children: ReactNode; tone?: string }) {
  return <span className={`chip chip-${tone}`}>{children}</span>
}

export function statusTone(status: string) {
  if (['Champion', 'Eligible', 'released', 'applied', 'running', 'passed'].includes(status)) return 'lime'
  if (['Rejected', 'holdout_failed', 'interrupted', 'failed'].includes(status)) return 'red'
  return 'violet'
}

export function Panel({ title, subtitle, action, children, className = '' }: {
  title: string; subtitle?: string; action?: ReactNode; children: ReactNode; className?: string
}) {
  return <section className={`glass panel ${className}`}>
    <div className="panel-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>
    {children}
  </section>
}

export function Empty({ title, detail, icon = <Radio size={22} /> }: { title: string; detail: string; icon?: ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon}</div><h3>{title}</h3><p>{detail}</p></div>
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={`notice ${error ? 'notice-error' : ''}`} role={error ? 'alert' : 'status'}>
    {error ? <AlertTriangle size={18} /> : <CircleDot size={17} />}<div>{children}</div>
  </div>
}

export function FlagsmithLink({ href }: { href: string | null | undefined }) {
  return href ? <a className="button secondary" href={href} target="_blank" rel="noreferrer">Flagsmith <ArrowUpRight size={15} /></a> : null
}
