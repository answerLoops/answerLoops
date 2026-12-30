import Link from 'next/link'
import { ArrowDown, ArrowRight } from 'lucide-react'
import { IntegrationLogo } from '@/components/docs/integration-logo'
import { LogoMark } from '@/components/logo'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'

type Integration = { name: string; href: string; logo?: string }

const groups: { title: string; description: string; items: readonly Integration[] }[] = [
  {
    title: 'Channels',
    description: 'Where questions come in and replies go back.',
    items: MARKETED_CHANNELS.map(({ name, href }) => ({ name, href, logo: name === 'AI Chat' ? 'channels' : name })),
  },
  {
    title: 'AI providers',
    description: 'Use included AI on Cloud or connect your own provider.',
    items: [
      { name: 'OpenAI', href: '/docs/integrations/openai' },
      { name: 'Anthropic', href: '/docs/integrations/anthropic' },
      { name: 'Google Gemini', href: '/docs/integrations/google-gemini', logo: 'gemini' },
      { name: 'Groq', href: '/docs/integrations/groq' },
      { name: 'Mistral', href: '/docs/integrations/mistral' },
      { name: 'Ollama', href: '/docs/integrations/ollama' },
    ],
  },
  {
    title: 'Knowledge sources',
    description: 'Where answerLoops gets the information it uses in drafts.',
    items: [
      { name: 'GitHub', href: '/docs/integrations/github' },
      { name: 'Notion', href: '/docs/integrations/notion' },
      { name: 'Web pages and sites', href: '/docs/product/knowledge-base#add-content', logo: 'web-import' },
      { name: 'File uploads', href: '/docs/product/knowledge-base#add-content', logo: 'file-upload' },
      { name: 'Written answers', href: '/docs/product/knowledge-base#write-an-answer-by-hand', logo: 'manual-answer' },
      { name: 'Resolved tickets', href: '/docs/product/knowledge-base#promote-a-resolved-ticket', logo: 'resolved-ticket' },
      { name: 'Review queue (Pro+)', href: '/docs/product/knowledge-base#review-queue', logo: 'review-queue' },
    ],
  },
]

export function IntegrationsMap() {
  return (
    <figure aria-label="What connects to answerLoops" className="not-prose my-6 min-w-0 rounded-2xl border border-fd-border bg-fd-muted/50 p-3 sm:p-4">
      <div className="grid items-center gap-3 xl:grid-cols-[minmax(0,1fr)_auto_9rem]">
        <div className="grid gap-2">
          {groups.map(({ title, description, items }) => (
            <section key={title} aria-label={title} className="min-w-0 rounded-xl border border-fd-border bg-fd-card px-3 py-3 sm:px-4">
              <p className="text-sm font-semibold text-fd-foreground">{title}</p>
              <p className="mt-0.5 text-xs text-fd-muted-foreground">{description}</p>
              <ul className="mt-2 flex flex-wrap gap-x-1 gap-y-1.5" aria-label={`${title} setup guides`}>
                {items.map(({ name, href, logo }) => (
                  <li key={name}>
                    <Link href={href} className="flex min-h-11 flex-col items-center gap-1 rounded-lg px-1.5 py-1 text-center text-[0.6875rem] font-medium leading-tight text-fd-foreground hover:bg-fd-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fd-ring">
                      <span aria-hidden="true"><IntegrationLogo name={logo ?? name} size={32} /></span>
                      {name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <div aria-hidden="true" className="flex justify-center text-fd-muted-foreground">
          <ArrowDown size={18} className="xl:hidden" />
          <ArrowRight size={18} className="hidden xl:block" />
        </div>
        <div className="flex flex-col items-center gap-1.5 rounded-xl border border-fd-primary/30 bg-fd-card p-3 text-center">
          <LogoMark size={30} />
          <p className="text-sm font-semibold text-fd-foreground">answerLoops</p>
          <p className="text-xs leading-relaxed text-fd-muted-foreground">Draft, check, and review replies in one queue.</p>
        </div>
      </div>
    </figure>
  )
}
