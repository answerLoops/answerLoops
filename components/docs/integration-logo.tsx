import { ClipboardCheck, Code, FileUp, Globe, Mail, MessagesSquare, PenLine, TicketCheck, type LucideIcon } from 'lucide-react'
import { SLACK_LOGO } from '@/lib/marketing/slack-logo'
import { LOGO_GLYPHS } from './integration-logo-data'

/** Display names for the logos, used for alt text and the monogram fallback. */
const NAMES: Record<string, string> = {
  discourse: 'Discourse',
  discord: 'Discord',
  slack: 'Slack',
  circle: 'Circle',
  'google-chat': 'Google Chat',
  telegram: 'Telegram',
  email: 'Email',
  github: 'GitHub',
  notion: 'Notion',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  groq: 'Groq',
  mistral: 'Mistral',
  ollama: 'Ollama',
  mcp: 'MCP',
  'agent-skills': 'Agent skills',
  stripe: 'Stripe',
  channels: 'Your channels',
  'agent-api': 'Agent API',
  'web-import': 'Web import',
  'file-upload': 'File upload',
  'manual-answer': 'Written answer',
  'resolved-ticket': 'Resolved ticket',
  'review-queue': 'Review queue',
}

const PICTOGRAMS: Partial<Record<string, LucideIcon>> = {
  email: Mail,
  channels: MessagesSquare,
  'agent-api': Code,
  'web-import': Globe,
  'file-upload': FileUp,
  'manual-answer': PenLine,
  'resolved-ticket': TicketCheck,
  'review-queue': ClipboardCheck,
}

/** Accept 'Google Chat', 'google-chat' or 'googlechat' alike. */
function normalize(name: string): string {
  const key = name.trim().toLowerCase().replace(/\s+/g, '-')
  return key === 'googlechat' ? 'google-chat' : key
}

/**
 * An integration's mark on a white, bordered tile, so dark and light brands
 * read the same on the docs background. Integrations without a brand mark
 * (such as Groq) render a neutral monogram instead.
 */
export function IntegrationLogo({
  name,
  size = 40,
  className = '',
}: {
  name: string
  size?: number
  className?: string
}) {
  const key = normalize(name)
  const label = NAMES[key] ?? name
  const glyph = LOGO_GLYPHS[key]
  const Pictogram = PICTOGRAMS[key]
  const inner = Math.round(size * 0.58)

  return (
    <span
      role="img"
      aria-label={`${label} logo`}
      className={`docs-integration-logo ${key === 'groq' || Pictogram ? 'docs-integration-logo-generic' : ''} inline-flex shrink-0 items-center justify-center rounded-xl border border-fd-border bg-white shadow-sm ${className}`}
      style={{ width: size, height: size }}
    >
      {Pictogram ? (
        <Pictogram width={inner} height={inner} className="text-black" aria-hidden="true" />
      ) : key === 'slack' ? (
        <svg width={inner} height={inner} viewBox={SLACK_LOGO.viewBox} aria-hidden="true">
          {SLACK_LOGO.paths.map((p) => (
            <path key={p.d} fill={p.fill} d={p.d} />
          ))}
        </svg>
      ) : glyph ? (
        <svg width={inner} height={inner} viewBox={glyph.viewBox ?? '0 0 24 24'} fill={glyph.color} aria-hidden="true">
          <path d={glyph.d} />
        </svg>
      ) : (
        <span
          aria-hidden="true"
          className="font-semibold text-black"
          style={{ fontSize: Math.round(size * 0.42) }}
        >
          {label.charAt(0)}
        </span>
      )}
    </span>
  )
}
