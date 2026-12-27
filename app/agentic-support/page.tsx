import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ProofPage } from '@/components/marketing/proof-page'
import { resolveNavState } from '@/lib/marketing/nav-state'
import { WorkflowDiagram } from '@/components/marketing/workflow-diagram'
import { marketingSiteEnabled } from '@/lib/site'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'AI support replies with source review | answerLoops',
  description:
    'The answerLoops agent writes a reply from your knowledge base. A Review agent checks it against its sources. Replies wait for your team by default, and you can turn on automatic replies for a channel.',
  path: '/agentic-support',
})

export default async function AgenticSupportPage() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ProofPage
      navState={await resolveNavState()}
      eyebrow="Answer preparation"
      title="Spend less time preparing answers. More time helping members."
      intro="answerLoops drafts answers from your guides and a separate AI agent checks them against their sources. Your team decides what gets posted by default, freeing up time for questions that need a person."
      sections={[
        {
          title: 'Draft from your documentation',
          body: 'Import the material your team uses to answer support questions.',
          details: [
            'Connect documents, URLs, GitHub content, and Notion pages.',
            'Search the same workspace knowledge across channels.',
            'Review and update the sources as your product changes.',
          ],
        },
        {
          title: 'Check the proposed answer',
          body: 'The review agent compares the draft with the available evidence.',
          details: [
            'Configure a confidence threshold in the channel settings.',
            'Test representative questions before enabling automation.',
            'Keep questions needing judgment in the team queue.',
          ],
        },
        {
          title: 'Reply in the original conversation',
          body: 'Connect Discord, Slack, Discourse, Circle, GitHub, Telegram, email, and Google Chat. AI Chat on your website is separate: it answers visitors right away from your published articles.',
          details: [
            'See incoming tickets in one queue.',
            'Automatic replies are off by default and can be enabled per channel.',
            'Review drafts when automatic replies are disabled or the score is too low.',
          ],
        },
        {
          title: 'Connect your own agents',
          body: 'Use MCP or the REST API to search knowledge, generate answers, and create tickets.',
          details: [
            'Choose the permissions for each API key.',
            'Use the same workspace knowledge as channel support.',
            'Follow the integration guide for client setup.',
          ],
        },
      ]}
      docs={[
        {
          label: 'See an example',
          href: '/support-example',
        },
        {
          label: 'What is dual-agent AI support?',
          href: '/dual-agent-ai-support',
        },
        {
          label: 'Configure answer review',
          href: '/docs/product/automatic-replies',
        },
        {
          label: 'Connect an agent',
          href: '/docs/integrations/mcp',
        },
      ]}
      schema={{
        name: 'How answerLoops drafts and checks a reply',
        description:
          'The answerLoops agent writes a reply from your knowledge base. A Review agent checks it against its sources. Replies wait for your team by default, and you can turn on automatic replies for a channel.',
        path: '/agentic-support',
      }}
    >
      <section className="marketing-section marketing-soft">
        <div className="marketing-container">
          <WorkflowDiagram />
        </div>
      </section>
    </ProofPage>
  )
}
