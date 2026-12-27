import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ProofPage } from '@/components/marketing/proof-page'
import { resolveNavState } from '@/lib/marketing/nav-state'
import { WorkflowDiagram } from '@/components/marketing/workflow-diagram'
import { marketingSiteEnabled } from '@/lib/site'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Track community questions from first reply to resolution | answerLoops',
  description:
    'Track questions in one inbox, review drafts from your own knowledge, and stay in control of what gets posted. Automatic replies are off by default.',
  path: '/support-workflow',
})

export default async function SupportWorkflowPage() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ProofPage
      navState={await resolveNavState()}
      eyebrow="Support workflow"
      title="Every question tracked. Your team in control."
      intro="Keep questions from connected channels in one place, from the first message through resolution. answerLoops prepares and checks drafts from your own docs so your team can decide what gets posted."
      sections={[
        {
          title: '1. Connect a channel',
          body: 'Select the conversations answerLoops should receive.',
          details: [
            'Incoming questions appear in the shared ticket queue.',
            'Each ticket retains its source.',
            'Use category and priority to organize the work.',
          ],
        },
        {
          title: '2. Inspect the draft',
          body: 'Check the proposed answer against the question and the supporting documentation.',
          details: [
            'Correct outdated or incomplete source articles.',
            'Check whether the answer addresses the actual question.',
            'Edit the draft before sending when necessary.',
          ],
        },
        {
          title: '3. Decide what gets posted',
          body: 'Approve, edit, or dismiss the draft. Automatic replies are off by default and can be enabled per channel when your team is ready.',
          details: [
            'If automatic replies are enabled, the review agent’s check must meet your confidence threshold.',
            'A confidence score is a model assessment, not a guarantee of correctness.',
            'Questions that do not qualify remain in the team queue.',
          ],
        },
        {
          title: '4. Track the question to resolution',
          body: 'Track the ticket’s status and save useful answers for the next question.',
          details: [
            'Promote useful resolutions to the knowledge base.',
            'Keep one-off customer details out of general articles.',
            'Review answer feedback and update the underlying sources.',
          ],
        },
      ]}
      docs={[
        {
          label: 'AI configuration',
          href: '/docs/product/automatic-replies',
        },
        {
          label: 'Tickets',
          href: '/docs/product/tickets',
        },
        {
          label: 'Knowledge base',
          href: '/docs/product/knowledge-base',
        },
      ]}
      schema={{
        name: 'Track community questions from first reply to resolution',
        description:
          'Track questions in one inbox, review drafts from your own knowledge, and stay in control of what gets posted. Automatic replies are off by default.',
        path: '/support-workflow',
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
