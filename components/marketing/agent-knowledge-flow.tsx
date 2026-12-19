import Link from 'next/link'
import { ArrowRight, Blocks, Bot, FileCheck2, MessageSquarePlus, Search, Workflow } from 'lucide-react'
import { LogoMark } from '@/components/logo'

const CLIENTS = [
  { icon: Bot, title: 'AI assistants' },
  { icon: Workflow, title: 'Internal agents' },
  { icon: Blocks, title: 'Custom applications' },
]

const OUTCOMES = [
  { icon: Search, title: 'Find answers', description: 'Search your guides and FAQs.' },
  { icon: FileCheck2, title: 'Prepare reviewed replies', description: 'Draft and check against sources.' },
  { icon: MessageSquarePlus, title: 'Hand questions to your team', description: 'Create a ticket for follow-up.' },
]

function FlowRail({ direction }: { direction: 'in' | 'out' }) {
  return (
    <div className={`knowledge-flow-rail knowledge-flow-rail-${direction}`} aria-hidden="true">
      <span /><span /><span />
      <i className="knowledge-flow-dot knowledge-flow-dot-top" />
      <i className="knowledge-flow-dot knowledge-flow-dot-center" />
      <i className="knowledge-flow-dot knowledge-flow-dot-bottom" />
    </div>
  )
}

export function AgentKnowledgeFlow() {
  return (
    <section id="agent-knowledge" className="marketing-section agent-knowledge-section scroll-mt-20" aria-labelledby="agent-knowledge-title">
      <div className="marketing-container">
        <div className="agent-knowledge-heading">
          <h2 id="agent-knowledge-title">Give every AI tool access to the same knowledge</h2>
          <p>Connect the AI assistants, agents, and applications your team already uses. Keep your guides in one place instead of maintaining separate knowledge bases.</p>
        </div>

        <figure className="knowledge-flow" aria-label="AI tools connect to answerLoops through MCP or the REST API to find answers, prepare reviewed replies, and create tickets for your team.">
          <ul className="knowledge-flow-clients" aria-label="Connected AI tools">
            {CLIENTS.map(({ icon: Icon, title }) => (
              <li className="knowledge-flow-card" key={title}>
                <span className="knowledge-flow-icon"><Icon size={22} strokeWidth={1.8} aria-hidden="true" /></span>
                <span className="knowledge-flow-card-title">{title}</span>
              </li>
            ))}
          </ul>

          <FlowRail direction="in" />

          <div className="knowledge-flow-hub">
            <div className="knowledge-flow-logo"><LogoMark size={48} /></div>
            <p className="knowledge-flow-wordmark">answer<span>Loops</span></p>
            <p>Your shared knowledge</p>
            <div className="knowledge-flow-methods"><span>MCP</span><span>REST API</span></div>
          </div>

          <FlowRail direction="out" />

          <ul className="knowledge-flow-outcomes" aria-label="What connected tools can do">
            {OUTCOMES.map(({ icon: Icon, title, description }) => (
              <li className="knowledge-flow-card" key={title}>
                <span className="knowledge-flow-icon"><Icon size={22} strokeWidth={1.8} aria-hidden="true" /></span>
                <div>
                  <p className="knowledge-flow-card-title">{title}</p>
                  <p className="knowledge-flow-description">{description}</p>
                </div>
              </li>
            ))}
          </ul>
        </figure>

        <div className="agent-knowledge-actions">
          <div className="marketing-actions">
            <Link href="/mcp-support-agents" className="marketing-button">Connect your AI tools <ArrowRight size={16} aria-hidden="true" /></Link>
            <Link href="/docs/integrations/mcp" className="marketing-button marketing-button-secondary">Explore the MCP guide</Link>
          </div>
          <p>Available on every hosted plan.</p>
        </div>
      </div>
    </section>
  )
}
