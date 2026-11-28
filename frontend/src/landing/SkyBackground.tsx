import { useId } from 'react'

export function SkyBackground({ foreground = false }: { foreground?: boolean }) {
  const id = useId()
  const mist = `${id}-mist`
  const cloud = `${id}-cloud`
  const light = `${id}-light`

  return <div className={foreground ? 'landing-sky landing-sky-front' : 'landing-sky'} aria-hidden="true">
    <svg className="landing-clouds" viewBox="0 0 1440 640" preserveAspectRatio="xMidYMax slice" focusable="false">
      <defs>
        <linearGradient id={light} x2="0%" y2="100%">
          <stop stopColor="var(--cloud-light)" />
          <stop offset="1" stopColor="var(--cloud-blue)" stopOpacity=".65" />
        </linearGradient>
        <filter id={cloud} x="-24%" y="-52%" width="148%" height="204%" colorInterpolationFilters="sRGB">
          <feTurbulence baseFrequency=".016 .023" numOctaves="3" seed="11" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="69" xChannelSelector="R" yChannelSelector="G" />
          <feGaussianBlur stdDeviation="3.4" />
        </filter>
        <filter id={mist} x="-20%" y="-32%" width="140%" height="164%">
          <feGaussianBlur stdDeviation="20" />
        </filter>
      </defs>
      {foreground ? <g filter={`url(#${cloud})`} fill={`url(#${light})`} opacity=".64">
        <path d="M-125 568c58-16 72-12 101-33 22-15 46-15 67-7 12-30 43-47 78-42 43 6 54 38 89 42 58 6 83 43 114 54 47 17 102 21 160 26l107 40H-125Z" />
        <path d="M959 650c89-36 161-20 215-58 33-23 68-18 99-15 16-25 37-46 69-42 35 4 39 31 67 33 51 3 95-20 148 33v49Z" />
      </g> : <>
        <g fill="var(--cloud-light)" filter={`url(#${mist})`} opacity=".56">
          <ellipse cx="12" cy="434" rx="143" ry="60" />
          <ellipse cx="407" cy="594" rx="263" ry="58" />
          <ellipse cx="976" cy="606" rx="303" ry="60" />
          <ellipse cx="1440" cy="474" rx="211" ry="72" />
        </g>
        <g fill={`url(#${light})`} filter={`url(#${cloud})`} opacity=".91">
          <path d="M-120 484c28-24 67-41 104-36 4-35 51-58 83-39 24-7 55-1 76 19 18 17 39 28 53 54 36-8 76 16 100 43 58 9 93 24 107 52H-120Z" />
          <path d="M1084 548c29-17 53-37 85-34 15-26 38-47 66-50 24-4 49 6 68 19 18-21 37-43 64-45 48-12 54 13 81 22 46-19 70 2 110 24v109H1084Z" />
          <path d="M243 628c33-46 85-51 153-41 27-27 68-18 87-10 28-33 61-46 95-29 21 11 42 4 67 14 21 8 52 37 86 42 37 6 74 0 103 13v38H243Z" />
          <path d="M760 631c31-23 66-36 110-26 17-19 48-37 77-26 24-16 42-20 66-12 21 8 43 38 80 39 40 0 83 14 104 33H760Z" />
        </g>
      </>}
    </svg>
  </div>
}
