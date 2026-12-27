import { IntegrationIcon } from '@/components/marketing/integration-icon'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'

/**
 * The right-hand side of the returning-visitor sign-in screen: a short line
 * on what answerLoops is for, and every channel it answers in, large enough
 * to recognize at a glance. Sits on the brand aqua background.
 */
export function SignInShowcase() {
  return (
    <section aria-label="Where answerLoops works" className="w-full max-w-lg">
      <h2 className="text-3xl font-semibold leading-tight tracking-tight text-logo-navy xl:text-4xl">
        Every question answered, wherever your community asks.
      </h2>
      <p className="mt-4 text-base leading-relaxed text-logo-navy/70">
        One place for every channel, with each reply checked against your docs.
      </p>

      <ul className="mt-10 grid grid-cols-3 gap-4" aria-label="Supported channels">
        {MARKETED_CHANNELS.map(({ name, color }) => (
          <li
            key={name}
            className="flex flex-col items-center gap-3 rounded-2xl bg-white/70 px-3 py-5 ring-1 ring-brand-aqua-line shadow-[0_20px_40px_-28px_rgba(8,46,80,0.35)]"
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white ring-1 ring-brand-aqua-line shadow-[0_12px_30px_-16px_rgba(8,46,80,0.35)] [&_svg]:h-9 [&_svg]:w-9">
              <IntegrationIcon name={name} color={color} />
            </span>
            <span className="text-center text-sm font-medium text-logo-navy/80">{name}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Large teal loops drawn in the logo's stroke weight, cropped off the page
 * edges. Decoration only.
 */
export function LoopBackdrop() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
      preserveAspectRatio="xMidYMid slice"
      viewBox="0 0 1440 900"
      fill="none"
    >
      <g stroke="var(--color-logo-teal)" strokeLinecap="round">
        <path d="M1500 120c-260-60-470 60-500 270s120 360 330 360 300-150 260-300" strokeWidth="56" opacity="0.16" />
        <path d="M-80 760c160 40 300-30 320-170s-90-240-220-240" strokeWidth="44" opacity="0.12" />
        <circle cx="1210" cy="470" r="34" fill="var(--color-logo-teal)" stroke="none" opacity="0.28" />
      </g>
    </svg>
  )
}
