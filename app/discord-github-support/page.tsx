/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontal scroll regions need keyboard focus so arrow keys can reveal every column. */
import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { IntentPage } from '@/components/marketing/intent-page'
import { resolveNavState } from '@/lib/marketing/nav-state'
import { marketingSiteEnabled } from '@/lib/site'

export const dynamic = 'force-dynamic'

const DESCRIPTION =
  'Answer Discord questions and GitHub Issues from your repo docs, answered Discussions and source code. Bug reports go to your team; you decide what posts.'

export const metadata: Metadata = publicPageMetadata({
  title: 'Discord and GitHub support bot for developers | answerLoops',
  description: DESCRIPTION,
  path: '/discord-github-support',
})

// What happens to a question on each side. Every line here describes
// behavior in the ingest pipeline and the Discord and GitHub integrations;
// keep it in step with content/docs/integrations/discord.mdx and github.mdx.
const PATHS = [
  {
    title: 'A question in Discord',
    items: [
      'A member posts in a text channel or starts a forum post in a channel you selected. Channels you did not select are never read.',
      'The message becomes a ticket. Replies later in the same thread join that ticket instead of opening new ones.',
      'The answer is posted as a reply in the thread or forum post where the question was asked.',
      'Members can also ask directly with /ask, or use /summarize to catch up on a busy channel.',
    ],
  },
  {
    title: 'An Issue or Discussion on GitHub',
    items: [
      'New Issues, Discussions, or both become tickets, chosen per repository.',
      'Issues and Discussions opened by owners, organization members, and collaborators are skipped, so your own work tracking never becomes support.',
      'Maintainer comments on a tracked thread are kept in the ticket as context, labeled Maintainer.',
      'The answer is posted as a comment on the original Issue or Discussion.',
    ],
  },
]

// When a drafted answer posts, and when it waits. Mirrors postNeedsHumanReview
// and the repository-code hold in lib/ai/agent.ts.
const OUTCOMES = [
  {
    situation: 'Automatic Replies off (the default)',
    result: 'Every draft waits in the queue. Nothing is posted in Discord or GitHub until someone on your team approves or edits it.',
  },
  {
    situation: 'Automatic Replies on, answer clears your threshold',
    result: 'The answer is posted in the Discord thread or as a GitHub comment. The confidence threshold is 0.8 unless you change it.',
  },
  {
    situation: 'Automatic Replies on, answer below the threshold',
    result: 'The draft waits for your team. In Discord the member is told someone will follow up, with a mention of the escalation role if you set one. On GitHub nothing is posted until your team replies.',
  },
  {
    situation: 'The answer used your source code',
    result: 'It always waits for a person to approve it, even with Automatic Replies on.',
  },
  {
    situation: 'A bug report or feature request',
    result: 'No answer is generated from your docs. A likely duplicate is pointed at the ticket you already have, a confirmed workaround is offered as a workaround, and anything else goes to your team. With Automatic Replies off, these wait for approval too.',
  },
]

export default async function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <IntentPage
      navState={await resolveNavState()}
      eyebrow="Discord + GitHub"
      title="Answer your Discord and GitHub questions from your docs and your code"
      intro="Developers ask the same questions in your Discord server and your GitHub Issues. answerLoops drafts each answer from your repository docs, answered Discussions and source code, has a second AI check it, and posts it where the question was asked, or holds it for your team."
      demo="three-am-docs"
      audience="Open source maintainers and developer-tool teams who answer questions in Discord and GitHub, and keep finding the same answer in an old thread."
      highlightsHeading="Why connect both"
      highlights={[
        {
          title: 'Answers can read your code',
          body: 'With a repository connected, the AI can search and read its source files and cite the files it used. Those answers always wait for a person before they post.',
        },
        {
          title: 'Your docs stay current',
          body: 'Pick the docs folders in a repository. Each push to the default branch re-syncs the files that changed, so a Discord answer reflects the docs you merged this morning.',
        },
        {
          title: 'Accepted answers are reused',
          body: 'When a maintainer marks a Discussion answer as accepted, it becomes a knowledge base article, credited to the person who wrote it. Unmark it and the article is removed.',
        },
        {
          title: 'Bug reports reach your team',
          body: 'Questions are classified first. A bug report or feature request is never explained away from the docs, because the fix may not exist yet.',
        },
      ]}
      workflow={[
        {
          step: '01',
          title: 'Add the bot and pick channels',
          body: 'Add answerLoops to your Discord server and choose the text and forum channels it should read. You can connect more than one server.',
        },
        {
          step: '02',
          title: 'Connect your repositories',
          body: 'Install the GitHub App, then choose per repository whether Issues, Discussions, or both become tickets, and which docs folders feed the knowledge base.',
        },
        {
          step: '03',
          title: 'Review drafts, then decide',
          body: 'Every draft waits for approval at first. Once the answers hold up, turn on Automatic Replies for the channels and repositories you trust.',
        },
      ]}
      comparison={[
        {
          question: 'Do I need to create my own Discord bot?',
          answer:
            'No. On the hosted product you add the answerLoops bot to your server from Integrations → Discord and pick the channels. There is no token to copy and no Developer Portal setup.',
        },
        {
          question: 'Will the bot reply to my own team’s GitHub issues?',
          answer:
            'No. Issues and Discussions opened by repository owners, organization members and collaborators are skipped. Their comments on a tracked thread are kept as context instead.',
        },
        {
          question: 'Can it answer questions about our source code?',
          answer:
            'Yes, once a repository is connected. The AI can search and read the code and cite files. Because code changes faster than docs, an answer that used the code always waits for someone on your team to approve it.',
        },
        {
          question: 'What happens when someone reports a bug in Discord?',
          answer:
            'It is classified as a bug report, so no answer is generated from your docs. If it looks like a report you already have, the member is pointed to that ticket; if a workaround was confirmed before, it is offered as a workaround; otherwise your team is notified.',
        },
        {
          question: 'Does a forum post get one ticket or many?',
          answer:
            'One. The forum post opens the ticket, and every reply inside that post is added to the same ticket, so your team sees the whole conversation.',
        },
        {
          question: 'Can I turn on automatic replies for only some channels?',
          answer:
            'Yes. Automatic Replies is switched on per Discord connection and per GitHub repository, and it is off by default everywhere.',
        },
        {
          question: 'Can I add other channels later?',
          answer:
            'Yes. Slack, Discourse, Circle, Telegram, email, Google Chat, and AI Chat on your website use the same workspace knowledge base.',
        },
      ]}
      docs={[
        {
          label: 'Discord setup',
          href: '/docs/integrations/discord',
        },
        {
          label: 'GitHub setup',
          href: '/docs/integrations/github',
        },
        {
          label: 'Walkthrough: a 3 AM question, step by step',
          href: '/blog/answering-community-questions-at-3am',
        },
        {
          label: 'Discord support bot: turn messages into tracked tickets',
          href: '/blog/discord-community-support',
        },
        {
          label: 'GitHub support for open source maintainers',
          href: '/blog/github-open-source-support',
        },
      ]}
      schema={{
        name: 'Discord and GitHub support bot for developer communities',
        description: DESCRIPTION,
        path: '/discord-github-support',
      }}
    >
      <section className="marketing-section">
        <div className="marketing-container">
          <h2>What happens to a question</h2>
          <div className="marketing-grid">
            {PATHS.map((path) => (
              <article className="marketing-card" key={path.title}>
                <h3>{path.title}</h3>
                <ul className="marketing-list">
                  {path.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>
      <section className="marketing-section">
        <div className="marketing-container marketing-reading">
          <h2>You decide what gets posted</h2>
          <p>
            Each draft is written from your knowledge base, then a second AI checks every claim against
            the sources it used and scores the answer. What happens next depends on your settings:
          </p>
          <div
            className="marketing-table-wrap"
            role="region"
            aria-label="When an answer posts and when it waits"
            tabIndex={0}
          >
            <table className="marketing-table">
              <thead>
                <tr>
                  <th scope="col">Situation</th>
                  <th scope="col">What happens</th>
                </tr>
              </thead>
              <tbody>
                {OUTCOMES.map((o) => (
                  <tr key={o.situation}>
                    <th scope="row">{o.situation}</th>
                    <td>{o.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </IntentPage>
  )
}
