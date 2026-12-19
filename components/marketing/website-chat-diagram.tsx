import { ArrowRight, BookOpen, Mail, MessageCircle, SendHorizontal } from 'lucide-react'

// Mirrors the "How it works" flow on the AI Chat docs page. AI Chat answers
// have no review step or approval queue, so this must not borrow the
// draft-and-review steps from WorkflowDiagram.
const STEPS = [
  {
    title: 'A visitor asks a question on your website',
    body: 'They open the chat bubble on your site or docs. No account or sign-up needed.',
  },
  {
    title: 'answerLoops searches your articles',
    body: 'Only the knowledge-base articles you publish. Past tickets and internal notes are never used.',
  },
  {
    title: 'The answer appears in the chat right away',
    body: 'Written in the visitor’s language, with steps, links, or contact options when they help.',
  },
]

export function WebsiteChatSteps() {
  return (
    <>
      <ol className="chat-steps">
        {STEPS.map((step, index) => (
          <li key={step.title}>
            <span className="chat-steps-number" aria-hidden="true">
              {index + 1}
            </span>
            <div>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="chat-steps-miss">
        <strong>Not covered by your articles?</strong> The chat offers to take
        the visitor’s email so your team can follow up. On Pro and Enterprise,
        the question also lands in your Review queue so you can write the
        missing article.
      </p>
    </>
  )
}

// Unlike community replies, AI Chat answers are delivered directly from
// published articles, without the draft-and-approval workflow.
export function WebsiteChatBenefits() {
  return (
    <div className="widget-benefits">
      <div className="widget-benefit">
        <span className="widget-benefit-icon"><BookOpen size={21} strokeWidth={1.75} aria-hidden="true" /></span>
        <div>
          <h3>Put your existing guides to work</h3>
          <p>Use the same knowledge base as your community channels. Only published articles are available to website visitors.</p>
        </div>
      </div>
      <div className="widget-benefit">
        <span className="widget-benefit-icon"><Mail size={21} strokeWidth={1.75} aria-hidden="true" /></span>
        <div>
          <h3>Be there when members need more help</h3>
          <p>If the guides don’t cover a question, visitors can leave their email for your team to follow up. Pro and Enterprise also surface unanswered questions for review.</p>
        </div>
      </div>
    </div>
  )
}

/** An illustrative website and chat exchange for a fictional member community. */
export function WebsiteChatMock() {
  return (
    <figure className="chat-mock" aria-label="Illustrative example: a member asks AI Chat how to change their email and receives steps and a link from the membership guide">
      <div className="chat-mock-stage" aria-hidden="true">
        <div className="chat-mock-browser">
          <div className="chat-mock-bar">
            <span /><span /><span />
            <p>community.example.com/help</p>
          </div>
          <div className="chat-mock-page">
            <div className="chat-mock-page-brand"><BookOpen size={17} strokeWidth={1.8} /> Member help center</div>
            <p className="chat-mock-breadcrumb">Help center / Account</p>
            <p className="chat-mock-page-title">Manage your membership</p>
            <p className="chat-mock-page-description">Keep your account and contact details up to date.</p>
            <div className="chat-mock-article">
              <p>Update your email</p>
              <ol>
                <li>Open your member profile.</li>
                <li>Select Account settings.</li>
                <li>Update your email and confirm the change.</li>
              </ol>
            </div>
          </div>
        </div>
        <div className="chat-mock-panel">
          <div className="chat-mock-head">
            <span className="chat-mock-avatar"><MessageCircle size={17} strokeWidth={2} /></span>
            <div>
              <p>Member support</p>
              <p className="chat-mock-subtitle">Answers from the help center</p>
            </div>
          </div>
          <div className="chat-mock-thread">
            <p className="chat-mock-visitor">How do I change the email on my membership?</p>
            <p className="chat-mock-answer">You can update it from your member profile. Here’s how:</p>
            <div className="chat-mock-card">
              <p className="chat-mock-card-title">Update your email</p>
              <ol>
                <li>Open your member profile.</li>
                <li>Select Account settings.</li>
                <li>Enter your new email and confirm the change.</li>
              </ol>
            </div>
            <div className="chat-mock-card chat-mock-link">
              <p className="chat-mock-host">community.example.com</p>
              <p className="chat-mock-card-title">Manage your membership</p>
              <span>Open guide <ArrowRight size={13} strokeWidth={2} /></span>
            </div>
          </div>
          <div className="chat-mock-input">
            <span>Ask a question…</span>
            <span className="chat-mock-send"><SendHorizontal size={14} strokeWidth={2.2} /></span>
          </div>
          <p className="chat-mock-powered">Powered by answerLoops</p>
        </div>
      </div>
      <figcaption>Illustrative website chat</figcaption>
    </figure>
  )
}
