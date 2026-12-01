import { IntegrationIcon } from '@/components/marketing/integration-icon'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'

/**
 * The right-hand side of the returning-visitor sign-in screen: a short line
 * on what answerLoops is for, and every channel it answers in, large enough
 * to recognize at a glance. Sits on the logo-navy background.
 */
export function SignInShowcase() {
  return (
    <section aria-label="Where answerLoops works" className="w-full max-w-lg">
      <h2 className="text-3xl font-semibold leading-tight tracking-tight text-white xl:text-4xl">
        Every question answered, wherever your community asks.
      </h2>
      <p className="mt-4 text-base leading-relaxed text-white/70">
        One place for every channel, with each reply checked against your docs.
      </p>

      <ul className="mt-10 grid grid-cols-3 gap-4" aria-label="Supported channels">
        {MARKETED_CHANNELS.map(({ name, color }) => (
          <li
            key={name}
            className="flex flex-col items-center gap-3 rounded-2xl bg-logo-navy-raised px-3 py-5 ring-1 ring-white/10 shadow-[0_20px_40px_-24px_rgba(0,0,0,0.7)]"
          >
            <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-[0_12px_30px_-12px_rgba(0,0,0,0.6)] [&_svg]:h-9 [&_svg]:w-9">
              <IntegrationIcon name={name} color={color} />
            </span>
            <span className="text-center text-sm font-medium text-white/80">{name}</span>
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
