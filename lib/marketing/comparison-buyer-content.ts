import { annualTotalPrice, PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { STARTING_ANNUAL_MONTHLY_PRICE, STARTING_MONTHLY_PRICE } from './plan-summary'
import { formatPrice } from './pricing'

export interface ComparisonProofLink {
  label: string
  href: string
}

export interface ComparisonBuyerReason {
  title: string
  body: string
  proof: ComparisonProofLink
}

export interface ComparisonBuyerQuestion {
  question: string
  answer: string
  proof?: ComparisonProofLink
}

export interface ComparisonBuyerContent {
  title: string
  description: string
  directAnswer: string
  reasons: [ComparisonBuyerReason, ComparisonBuyerReason, ComparisonBuyerReason]
  questions: ComparisonBuyerQuestion[]
}

const proof = {
  example: { label: 'Explore an interactive example', href: '/support-example' },
  workflow: { label: 'See the support workflow', href: '/support-workflow' },
  tickets: { label: 'See how tickets work', href: '/docs/product/tickets' },
  review: { label: 'Read the reply settings', href: '/docs/product/automatic-replies' },
  knowledge: { label: 'See how to import knowledge', href: '/docs/product/knowledge-base' },
  gaps: { label: 'Explore knowledge gaps', href: '/docs/product/knowledge-gaps' },
  team: { label: 'See workspace roles', href: '/docs/product/team' },
  billing: { label: 'Read the billing guide', href: '/docs/product/billing' },
  pricing: { label: 'Compare hosted plans', href: '/pricing' },
  quickstart: { label: 'Follow the cloud quickstart', href: '/docs/quickstart-cloud' },
  sim: { label: 'See how simulation works', href: '/docs/product/simulation' },
  integrations: { label: 'Explore channel integrations', href: '/docs/integrations' },
  discord: { label: 'Read the Discord setup guide', href: '/docs/integrations/discord' },
  github: { label: 'Read the GitHub setup guide', href: '/docs/integrations/github' },
  discourse: { label: 'Read the Discourse setup guide', href: '/docs/integrations/discourse' },
  circle: { label: 'Read the Circle setup guide', href: '/docs/integrations/circle' },
  chat: { label: 'See the website AI Chat guide', href: '/docs/product/ai-chat' },
  hosting: { label: 'See deployment requirements', href: '/self-hosting-proof' },
  architecture: { label: 'Inspect the architecture', href: '/architecture' },
  mcp: { label: 'Explore the MCP integration', href: '/docs/integrations/mcp' },
  source: { label: 'Inspect the source code', href: 'https://github.com/answerLoops/answerLoops' },
} satisfies Record<string, ComparisonProofLink>

const workspacePrice = `Hosted plans start at ${STARTING_ANNUAL_MONTHLY_PRICE}/month billed annually (${formatPrice(annualTotalPrice(PLANS.standard))} per year) or ${STARTING_MONTHLY_PRICE}/month billed monthly, per workspace rather than per seat. Included AI usage and reply allowances apply; review your plan and usage needs before committing.`
const trial = `Try every feature for ${TRIAL_DAYS} days with no card required. Connect a supported channel, add your guides, and test the draft workflow with your team before choosing a paid plan.`
const review = 'For community tickets, a drafting agent prepares an answer from your knowledge. A separate reviewing agent checks it against the sources, and your team can approve, edit or dismiss it. Automatic community replies are off by default. A review is not a guarantee of accuracy.'
const simulate = 'Pro and higher plans include simulation mode (also available during the trial). Replay up to 100 recent tickets without creating or changing tickets or posting replies. It approximates live behavior and uses AI usage.'
const selfHost = 'Yes. answerLoops is open source under AGPL-3.0, and you can run the application on your infrastructure. Your team maintains that deployment, while connected model and channel services may still process relevant content.'
const separateWorkspace = 'Start with a supported community channel alongside your existing helpdesk. answerLoops has its own ticket workspace; evaluate any data import, routing or native connection your existing process depends on before switching.'
const existingCommunity = 'Connect a supported channel where members already ask questions, and manage received questions in the answerLoops ticket workspace. Members do not need to move to a new community platform.'
const billingQuestion = (question: string): ComparisonBuyerQuestion => ({ question, answer: workspacePrice, proof: proof.billing })
const trialQuestion = (question: string): ComparisonBuyerQuestion => ({ question, answer: trial, proof: proof.quickstart })
const reviewQuestion = (question: string): ComparisonBuyerQuestion => ({ question, answer: review, proof: proof.review })
const hostingQuestion = (question: string): ComparisonBuyerQuestion => ({ question, answer: selfHost, proof: proof.hosting })

export const COMPARISON_BUYER_CONTENT = {
  pylon: {
    title: 'Pylon Alternative for Community Support | answerLoops',
    description: 'Compare Pylon with answerLoops for Slack, Discord and GitHub support. Review AI drafts, track questions to resolution and pay per workspace.',
    directAnswer: 'Choose answerLoops as a Pylon alternative if your team spends time answering repeat questions in community channels, rather than managing B2B customer accounts. Use your existing guides to prepare reviewed answers, keep every captured question in a shared ticket inbox, and invite teammates without paying per seat.',
    reasons: [
      { title: 'Support members, not just accounts', body: 'Give members answers where they ask, from Discord and Slack to Discourse, Circle and GitHub. Keep received questions and their sources together.', proof: proof.integrations },
      { title: 'Make each team member more effective', body: 'Share the draft review and follow-up work across the workspace. Team invitations and role management are included on every plan.', proof: proof.team },
      { title: 'Test answers before trusting automation', body: 'See the question, supporting sources and separate AI review before deciding what to post. Automatic community replies start off.', proof: proof.example },
    ],
    questions: [
      { question: 'Can answerLoops support my Slack, Discord and GitHub communities in one workspace?', answer: 'Yes. Connect the supported channels you use and review incoming tickets, their sources, proposed answers and statuses in one workspace. Your team chooses what gets posted by default.', proof: proof.workflow },
      billingQuestion('How does answerLoops pricing work for a team evaluating Pylon?'),
      { question: 'Can I evaluate answerLoops without replacing Pylon on day one?', answer: separateWorkspace, proof: proof.quickstart },
      { question: 'Can we test AI on past questions before enabling replies?', answer: simulate, proof: proof.sim },
      hostingQuestion('Is there an open-source, self-hosted Pylon alternative?'),
    ],
  },
  'zendesk-ai': {
    title: 'Zendesk AI Alternative for Community Teams | answerLoops',
    description: 'Need a focused Zendesk AI alternative? Answer from your docs, review AI drafts and track community support with workspace pricing.',
    directAnswer: 'Choose answerLoops as a Zendesk AI alternative if your main support workload comes from online communities and you want a focused workflow: questions become tickets, your guides become reviewed drafts, and your team retains the final say. You can evaluate this workflow in a single channel before considering a wider switch.',
    reasons: [
      { title: 'Start with community support', body: 'Give your team one queue for captured questions from your forums, chat channels and GitHub without starting a full helpdesk migration.', proof: proof.tickets },
      { title: 'Make human approval the default', body: 'Inspect the AI draft and review before approving a reply. Choose when to enable automatic community replies, per channel.', proof: proof.review },
      { title: 'Know the cost for your workspace', body: 'Hosted pricing is published per workspace, not per agent. AI usage limits are explained separately so you can evaluate your team cost.', proof: proof.billing },
    ],
    questions: [
      { question: 'Can answerLoops replace Zendesk AI for a small community support team?', answer: 'It is a focused option for support through connected community channels, with a shared ticket queue and AI drafts checked against your knowledge. If you depend on broader helpdesk functions, assess those requirements before replacing your existing system.', proof: proof.workflow },
      billingQuestion('Is answerLoops priced per agent like Zendesk?'),
      reviewQuestion('What happens if an AI answer is wrong or incomplete?'),
      { question: 'Can I trial community support without migrating my Zendesk data?', answer: separateWorkspace, proof: proof.quickstart },
      hostingQuestion('Can I self-host an alternative to Zendesk AI?'),
    ],
  },
  plain: {
    title: 'Plain Alternative for Community Support | answerLoops',
    description: 'Compare Plain and answerLoops for Slack, Discord and GitHub. Bring your team together with reviewed replies, ticket tracking and workspace pricing.',
    directAnswer: 'Choose answerLoops as a Plain alternative when community questions are the priority. Bring your supported channels into one shared ticket queue, let your docs handle answer preparation, and let maintainers or support teammates review and resolve questions together on a workspace-priced plan.',
    reasons: [
      { title: 'Share the work across your community team', body: 'Invite teammates to review drafts, handle tickets and improve articles with workspace roles on every plan.', proof: proof.team },
      { title: 'Handle repeat questions from your docs', body: 'Import existing articles and connect your channels so your team can work from proposed answers rather than starting from an empty reply.', proof: proof.knowledge },
      { title: 'Keep each conversation traceable', body: 'Retain a ticket’s source and status through follow-up and resolution. Promote useful resolutions into knowledge for the next question.', proof: proof.workflow },
    ],
    questions: [
      { question: 'Is answerLoops a Plain alternative for Slack, Discord and GitHub support?', answer: 'Yes, for teams focused on community support. Connect your channels, track their questions through resolution, and approve AI drafts sourced from your guides. Assess any separate B2B account workflows you rely on before switching.', proof: proof.integrations },
      billingQuestion('Do I pay for each maintainer or teammate when choosing answerLoops instead of Plain?'),
      { question: 'Can a team use existing documentation rather than rewriting it?', answer: 'Yes. Bring supported sources such as web pages, files, GitHub content and Notion into your knowledge base. Your team can review and correct answers against those sources.', proof: proof.knowledge },
      reviewQuestion('Can we keep human approval for community replies?'),
      hostingQuestion('Is there a self-hosted alternative to Plain?'),
    ],
  },
  chatbase: {
    title: 'Chatbase Alternative for Community Support | answerLoops',
    description: 'Looking beyond AI chatbots? Compare Chatbase with answerLoops for community tickets, source-checked drafts and human approval.',
    directAnswer: 'Choose answerLoops as a Chatbase alternative if your team needs to manage questions beyond the website chat window. Bring your existing community channels into a shared support workflow, use your docs to prepare replies, and track captured questions until they are resolved.',
    reasons: [
      { title: 'Follow questions beyond site chat', body: 'Connect existing communities across chat, forums and GitHub alongside a website AI Chat widget.', proof: proof.integrations },
      { title: 'See what supports each reply', body: 'Follow an interactive example from the member’s question to its source documents, draft and separate AI review.', proof: proof.example },
      { title: 'Turn useful answers into future knowledge', body: 'Save useful ticket resolutions to your knowledge base, so your team has a reusable answer for the next similar question.', proof: proof.workflow },
    ],
    questions: [
      { question: 'Can answerLoops work as a website chatbot and a community support tool?', answer: 'Yes. The website AI Chat widget uses published knowledge-base articles, while connected community questions arrive in the ticket workspace for source-checked drafts and team approval by default.', proof: proof.chat },
      reviewQuestion('Can I approve community replies before they post?'),
      { question: 'What happens when my team cannot answer a question from its docs?', answer: 'Questions that need human judgment or lack sufficient knowledge remain for your team. On Pro and above, the Knowledge Gaps view helps identify gaps ranked by frequency.', proof: proof.gaps },
      billingQuestion('How is answerLoops priced for teams comparing Chatbase?'),
      hostingQuestion('Can I self-host a Chatbase alternative?'),
    ],
  },
  'kapa-ai': {
    title: 'Kapa.ai Alternative for Community AI Support | answerLoops',
    description: 'Compare Kapa.ai with an open-source community support workspace. Connect your docs and channels, review AI drafts and track resolutions.',
    directAnswer: 'Choose answerLoops as a Kapa.ai alternative if you want documentation-based support inside a broader community workflow. Connect the channels your members use, track received questions in a ticket workspace and decide what AI-assisted answer gets posted by default.',
    reasons: [
      { title: 'Support technical and nontechnical members', body: 'Use sources such as guides, FAQs, GitHub content and help articles for communities on Discord, Discourse, Circle, Slack and other supported channels.', proof: proof.integrations },
      { title: 'Go from question to resolution', body: 'Review drafts, reply from a ticket and preserve its source and status for follow-up instead of treating the question as a one-off answer.', proof: proof.tickets },
      { title: 'Inspect what runs under the hood', body: 'Review the public architecture and source code, or deploy the AGPL-3.0 application yourself if your requirements call for it.', proof: proof.architecture },
    ],
    questions: [
      { question: 'Can answerLoops answer questions from technical documentation?', answer: 'Yes. Import supported documentation sources including web pages, files, GitHub content and Notion, then use that knowledge to generate community ticket drafts.', proof: proof.knowledge },
      { question: 'Can I use an AI support platform for communities outside GitHub and Discord?', answer: existingCommunity, proof: proof.integrations },
      reviewQuestion('How does answerLoops check AI-generated support answers?'),
      trialQuestion('Can I try answerLoops with my own documentation before paying?'),
      hostingQuestion('Is answerLoops an open-source alternative to Kapa.ai?'),
    ],
  },
  intercom: {
    title: 'Intercom Fin Alternative for Community Support | answerLoops',
    description: 'Explore an Intercom Fin alternative for community teams. Get source-checked drafts, human approval and question tracking with workspace pricing.',
    directAnswer: 'Choose answerLoops as an Intercom Fin alternative for teams that need to bring community questions into a single support workflow. Prepare answers from existing guides, retain control over what gets posted and use ticket status to manage unresolved questions.',
    reasons: [
      { title: 'Start where members ask questions', body: 'Connect your community channels and see incoming questions in one place, including the channel where each ticket originated.', proof: proof.workflow },
      { title: 'Use AI without delegating every decision', body: 'A separate AI review checks each community draft before your team acts. Automatic community replies are an opt-in setting.', proof: proof.review },
      { title: 'Evaluate the real workload', body: 'Test your own community questions during the trial and assess which kinds of documented questions need less preparation time.', proof: proof.quickstart },
    ],
    questions: [
      { question: 'Is answerLoops a Fin alternative for teams that need community support rather than a broad helpdesk?', answer: 'It is a focused choice for connected community channels and website AI Chat, with an AI-assisted ticket workspace. Evaluate any broader customer-service operations you need separately.', proof: proof.workflow },
      reviewQuestion('Can my team decide which AI answers are actually posted?'),
      billingQuestion('How do answerLoops workspace plans work for teams evaluating Intercom Fin?'),
      { question: 'Can I evaluate answerLoops without moving my existing helpdesk?', answer: separateWorkspace, proof: proof.quickstart },
      hostingQuestion('Can I self-host a community support alternative to Intercom Fin?'),
    ],
  },
  bettermode: {
    title: 'Bettermode Alternative for Existing Communities | answerLoops',
    description: 'Need a Bettermode alternative? Add AI-assisted support to your existing Discord, Slack, Circle or Discourse community without moving members.',
    directAnswer: 'Choose answerLoops as a Bettermode alternative when you want to improve support in a community you already run rather than build a new community destination. Use your guides to help answer members, keep follow-up visible and leave your team in charge of community replies.',
    reasons: [
      { title: 'Keep the community you built', body: 'Work with supported platforms, including Discord, Circle and Discourse, so members can continue using their existing community.', proof: proof.integrations },
      { title: 'Spend more time engaging members', body: 'Review a prepared answer instead of researching a repeat question from scratch. Explore how the draft and review process works.', proof: proof.example },
      { title: 'Spot content your community needs', body: 'On Pro and above, see which questions are missing useful knowledge-base coverage and turn a knowledge gap into an article.', proof: proof.gaps },
    ],
    questions: [
      { question: 'Do I have to move my members to use answerLoops instead of a new community platform?', answer: existingCommunity, proof: proof.integrations },
      { question: 'Does answerLoops replace the community hosting, feeds and groups a platform provides?', answer: 'No. answerLoops is a community support workspace that connects to supported communities you already run; continue to use the community platform for its member experience and community management.', proof: proof.workflow },
      { question: 'Can answerLoops use the guides we have already written?', answer: 'Yes. Import supported web pages, sites, files and other documentation sources into the workspace knowledge base to prepare future answers.', proof: proof.knowledge },
      trialQuestion('Can I test support for my existing community before subscribing?'),
      hostingQuestion('Can I run my own support workspace?'),
    ],
  },
  'khoros-aurora-ai': {
    title: 'Khoros Aurora AI Alternative for Communities | answerLoops',
    description: 'Compare Khoros Aurora AI with support for your existing community. Review drafts from your docs, track tickets, and choose hosted or self-hosted.',
    directAnswer: 'Choose answerLoops when you are evaluating Khoros Aurora AI but want support for existing connected community platforms. Bring member questions into a shared ticket workspace, draft from documentation, and give your team the ability to approve replies before they post.',
    reasons: [
      { title: 'Build on existing channels', body: 'Connect supported chat and forum communities where members already ask for help.', proof: proof.integrations },
      { title: 'Keep support decisions traceable', body: 'Track the question, its source, review and ticket status. Your team controls whether automatic community replies are enabled.', proof: proof.workflow },
      { title: 'Check deployment requirements upfront', body: 'Start on the hosted service or evaluate self-hosting, including the model, channel and operational services your team must configure.', proof: proof.hosting },
    ],
    questions: [
      { question: 'Can I use answerLoops with my existing Discourse or Slack community?', answer: existingCommunity, proof: proof.integrations },
      { question: 'Does answerLoops replace all community management and moderation functions?', answer: 'No. Its focus is support questions, knowledge, replies and ticket follow-up. Assess separate moderation and community platform requirements before choosing an overall community management tool.', proof: proof.workflow },
      reviewQuestion('How can I keep my community support team in control of AI?'),
      billingQuestion('Can I see hosted pricing before talking to sales?'),
      hostingQuestion('Can my organization run the support application itself?'),
    ],
  },
  helpcrunch: {
    title: 'HelpCrunch Alternative for Community Support | answerLoops',
    description: 'Compare HelpCrunch with a community support workflow for Discord, Slack, forums and GitHub. Reviewed AI replies, tickets and published plans.',
    directAnswer: 'Choose answerLoops as a HelpCrunch alternative if repeat questions across your community are the main workload. Bring conversations into one ticket workspace, prepare answers from the knowledge you already have and review replies with your team before posting.',
    reasons: [
      { title: 'Bring community conversations together', body: 'Connect forum and chat platforms alongside email, GitHub and website AI Chat to support members where they ask.', proof: proof.integrations },
      { title: 'Use your existing support content', body: 'Import your guides, help pages and supported documentation so the drafting agent can refer to your own knowledge.', proof: proof.knowledge },
      { title: 'Retain context when people take over', body: 'Review the ticket, its source and draft to decide what should happen next; preserve the resolution for future support.', proof: proof.tickets },
    ],
    questions: [
      { question: 'Is answerLoops a fit if my support questions mostly come from community channels?', answer: existingCommunity, proof: proof.integrations },
      { question: 'Does answerLoops offer website AI Chat as well as community ticketing?', answer: 'Yes. Add the AI Chat widget to your website or docs, and use the connected community ticket workflow for questions from supported channels.', proof: proof.chat },
      reviewQuestion('Can my team edit an AI draft before posting a community reply?'),
      billingQuestion('What does a workspace cost if multiple teammates need access?'),
      trialQuestion('How do we evaluate answerLoops before making a decision?'),
    ],
  },
  olark: {
    title: 'Olark Alternative for Community and AI Support | answerLoops',
    description: 'Looking for an Olark alternative beyond website live chat? Connect your community questions, website AI Chat and documentation-based tickets.',
    directAnswer: 'Choose answerLoops as an Olark alternative if your support needs stretch beyond a website conversation. Combine website AI Chat with support for existing communities and give your team a shared ticket queue for received community questions, reviewed drafts and resolution.',
    reasons: [
      { title: 'Help visitors using published guides', body: 'Add website AI Chat that draws on published knowledge-base articles, giving visitors a way to find information before asking the community.', proof: proof.chat },
      { title: 'Follow questions in existing communities', body: 'Receive questions from supported community channels in a shared ticket workspace with their source preserved.', proof: proof.tickets },
      { title: 'Choose what the AI sends', body: 'Community support drafts are reviewed against your sources and held for people by default.', proof: proof.review },
    ],
    questions: [
      { question: 'Can answerLoops help visitors on my website as well as members in Discord and Slack?', answer: 'Yes. Its website widget uses published knowledge-base articles. Connected community channels use the ticket and draft-review workflow, which keeps people in control of community posts by default.', proof: proof.chat },
      { question: 'Will a community question still be visible if the AI cannot resolve it?', answer: 'Yes. Review and follow up on unresolved community tickets in the shared queue, then update your knowledge when a useful answer becomes available.', proof: proof.workflow },
      reviewQuestion('Can I turn automatic community replies off?'),
      trialQuestion('Can I try the widget and community workflow before paying?'),
      hostingQuestion('Can I self-host an AI support alternative to Olark?'),
    ],
  },
  'respond-io': {
    title: 'respond.io Alternative for Community Support | answerLoops',
    description: 'Compare respond.io with a focused AI community support workspace. Answer from guides, approve drafts and follow questions through resolution.',
    directAnswer: 'Choose answerLoops as a respond.io alternative when the conversations you need to manage are member questions across existing communities. Connect supported community channels, prepare answers from your guides and give your support team one place to review and follow up.',
    reasons: [
      { title: 'Focus on member support work', body: 'Connect the supported channels where your members ask product or community questions, including Telegram, Discord, Slack and forums.', proof: proof.integrations },
      { title: 'Get a draft your team can inspect', body: 'See the source-grounded answer and review before sending a reply, instead of handing every community response to automation.', proof: proof.example },
      { title: 'Follow up on questions needing people', body: 'Organize tickets by category and priority, update status and record useful resolutions for future support.', proof: proof.workflow },
    ],
    questions: [
      { question: 'Can answerLoops support members on Telegram, Discord and Slack?', answer: existingCommunity, proof: proof.integrations },
      { question: 'Is answerLoops meant to replace all sales messaging and outreach workflows?', answer: 'No. Its focus is documentation-based answers and community support tickets. Evaluate any sales or social messaging features your team needs as a separate requirement.', proof: proof.workflow },
      reviewQuestion('Can my team control automatic replies in each connected community?'),
      billingQuestion('How are plans priced for teams comparing respond.io?'),
      hostingQuestion('Can we run the application on infrastructure we manage?'),
    ],
  },
  ticketcord: {
    title: 'TicketCord Alternative for Discord and Beyond | answerLoops',
    description: 'Evaluate a TicketCord alternative for Discord and other community channels. Review AI drafts, track tickets and reuse answers from your guides.',
    directAnswer: 'Choose answerLoops as a TicketCord alternative if you support members through Discord and other community channels, and want a shared ticket and knowledge workflow. Prepare replies from your guides, review drafts with your team and follow questions to resolution.',
    reasons: [
      { title: 'Keep Discord support in Discord', body: 'Connect the supported Discord channels where members need help and keep the incoming source visible in the ticket workspace.', proof: proof.discord },
      { title: 'Give your team control before posting', body: 'Check the proposed answer against your documentation and approve or edit it. Automatic community replies are off by default.', proof: proof.review },
      { title: 'Carry useful answers across communities', body: 'Promote useful resolutions into the knowledge base and use that shared knowledge across supported channels.', proof: proof.knowledge },
    ],
    questions: [
      { question: 'Can answerLoops connect to my existing Discord community?', answer: 'Yes. Follow the Discord integration guide to connect your bot and select the conversations you want to receive. Your team can review incoming questions from the dashboard.', proof: proof.discord },
      { question: 'Can the same team also support members in Slack, GitHub or a forum?', answer: 'Yes. Supported channel questions can share the ticket workspace, with each ticket retaining its source.', proof: proof.integrations },
      reviewQuestion('How do I prevent unapproved AI replies in Discord?'),
      trialQuestion('Can I try this workflow in my own Discord server first?'),
      hostingQuestion('Is there an open-source TicketCord alternative?'),
    ],
  },
  ada: {
    title: 'Ada AI Alternative for Community Support | answerLoops',
    description: 'Looking for an Ada AI alternative? Explore answerLoops for community teams with reviewed documentation-based drafts, tickets and hosted plans.',
    directAnswer: 'Choose answerLoops as an Ada alternative if your priority is saving a community team time answering documented questions while keeping a person in control. Start with connected channels and a shared ticket inbox, then evaluate which questions AI can safely help prepare.',
    reasons: [
      { title: 'Review answers before they reach members', body: 'A drafting agent uses your knowledge, a separate agent reviews its work, and team approval is the default for community replies.', proof: proof.review },
      { title: 'Trial the workflow with real questions', body: 'Use the cloud quickstart to connect a supported channel and add your documentation before you choose a paid plan.', proof: proof.quickstart },
      { title: 'Make gaps in knowledge actionable', body: 'Use the Knowledge Gaps view on Pro and above to identify common questions without adequate coverage and prepare articles for next time.', proof: proof.gaps },
    ],
    questions: [
      { question: 'Is answerLoops an Ada alternative for teams focused on community support?', answer: 'Yes, if your questions are received from supported community channels and you want documentation-based draft review plus ticket tracking. Assess broader enterprise customer-service requirements separately.', proof: proof.workflow },
      reviewQuestion('Can my team correct an AI-generated answer before it posts?'),
      { question: 'Can I test the workflow without automatically replying to members?', answer: simulate, proof: proof.sim },
      billingQuestion('What is the starting cost of a hosted answerLoops workspace?'),
      { question: 'Can our technical team inspect the application before deployment?', answer: 'Yes. The AGPL-3.0 application source code and architecture are public, and a deployment guide explains the responsibilities of self-hosting.', proof: proof.source },
    ],
  },
  forethought: {
    title: 'Forethought Alternative for Community Support | answerLoops',
    description: 'Explore a Forethought alternative for community support. Draft answers from guides, review replies, track follow-up and test before automation.',
    directAnswer: 'Choose answerLoops as a Forethought alternative when your support team wants a dedicated workflow for community questions. Connect the channels where members ask, prepare reviewed answers from existing knowledge and track the question through resolution in a shared queue.',
    reasons: [
      { title: 'Keep community support in one place', body: 'Connect supported communities and preserve the original source of each incoming ticket for context and follow-up.', proof: proof.tickets },
      { title: 'See how a separate AI review works', body: 'Follow an interactive example showing the underlying sample documents, draft, review and what happens when a person is needed.', proof: proof.example },
      { title: 'Evaluate before enabling automation', body: 'Use simulation on Pro and above to replay recent tickets and compare approximate results without sending messages to customers.', proof: proof.sim },
    ],
    questions: [
      { question: 'Can I trial answerLoops alongside my existing support system?', answer: separateWorkspace, proof: proof.quickstart },
      { question: 'What does answerLoops do when a question needs human judgment?', answer: 'Your team can follow up in the shared ticket queue. Automatic community replies are off by default; if enabled, the review score must meet the configured threshold and the question must qualify.', proof: proof.workflow },
      { question: 'Can I test AI using previous questions without changing live tickets?', answer: simulate, proof: proof.sim },
      billingQuestion('How much does answerLoops cost for a community support team?'),
      hostingQuestion('Can I self-host the answerLoops support application?'),
    ],
  },
  chatwoot: {
    title: 'Chatwoot Alternative for Community AI Support | answerLoops',
    description: 'Compare open-source community support with Chatwoot. Draft AI replies from your docs, approve before posting and track questions to resolution.',
    directAnswer: 'Choose answerLoops as a Chatwoot alternative if your team spends its time supporting members in online communities. Both have self-hosted options, but answerLoops is designed around community questions, AI drafts checked against your documentation, human approval by default, and tickets tracked through resolution.',
    reasons: [
      { title: 'Support the communities you already run', body: 'Connect Slack, Discord, Discourse, Circle, GitHub and other supported channels. Follow questions and their sources in a purpose-built ticket workspace.', proof: proof.integrations },
      { title: 'Review answers before your community sees them', body: 'A drafting agent uses your guides. A separate reviewing agent checks the response, and your team decides what to post by default.', proof: proof.example },
      { title: 'Choose hosting and pricing that fit your team', body: 'Hosted plans are priced per workspace, not per support agent. The AGPL-3.0 application can also be operated with your own AI provider and infrastructure.', proof: proof.hosting },
    ],
    questions: [
      { question: 'Why choose answerLoops instead of Chatwoot?', answer: 'Choose answerLoops when community support, source-checked drafts, and human approval are the main needs. Chatwoot is a strong option for broader customer messaging, including website chat, email, WhatsApp and social inboxes.', proof: proof.workflow },
      billingQuestion('Does answerLoops charge per agent like Chatwoot Cloud?'),
      reviewQuestion('Can my team approve AI answers before they are posted?'),
      hostingQuestion('Is there an open-source, self-hosted Chatwoot alternative with AI?'),
      trialQuestion('Can I evaluate answerLoops before replacing my existing Chatwoot inbox?'),
    ],
  },
  inkeep: {
    title: 'Inkeep Alternative for Community AI Support | answerLoops',
    description: 'Compare Inkeep with answerLoops for documentation-based AI replies, shared community tickets, human approval and published workspace pricing.',
    directAnswer: 'Choose answerLoops as an Inkeep alternative when the goal is to reduce repeat community support work and track questions through resolution. Connect your existing communities, draft answers from your guides, have a separate agent check them, and let your team approve community replies by default.',
    reasons: [
      { title: 'Give your team a ready-to-use support workflow', body: 'Receive captured questions from connected community channels in one workspace, with a source, status and follow-up history.', proof: proof.tickets },
      { title: 'Evaluate the answer before sending it', body: 'Explore how drafting, source review and team approval work together, including cases that need a person rather than an automatic reply.', proof: proof.example },
      { title: 'Improve your guides from real questions', body: 'Promote useful resolutions to your knowledge base; on Pro and Enterprise, use the knowledge gaps view to help identify missing content.', proof: proof.gaps },
    ],
    questions: [
      { question: 'Is answerLoops a good Inkeep alternative for documentation-based community support?', answer: 'It is a focused choice for teams that want documentation-based community replies and ticket tracking in the same workspace. Inkeep also offers customer-facing AI, support copilots and tools for building custom AI agents.', proof: proof.workflow },
      { question: 'Can I use GitHub, FAQs and documentation I already maintain?', answer: 'Yes. Import supported web pages, documents, GitHub content and Notion pages into your knowledge base. The team can check proposed replies against sources before posting to community channels.', proof: proof.knowledge },
      reviewQuestion('Can I control what the AI posts in my community?'),
      billingQuestion('What does answerLoops cost compared with an AI agent platform?'),
      trialQuestion('Can I test answerLoops with my existing community before committing?'),
    ],
  },
} satisfies Record<string, ComparisonBuyerContent>

export type ComparisonBuyerSlug = keyof typeof COMPARISON_BUYER_CONTENT

export function getComparisonBuyerContent(slug: string): ComparisonBuyerContent | undefined {
  if (!Object.prototype.hasOwnProperty.call(COMPARISON_BUYER_CONTENT, slug)) return undefined
  return COMPARISON_BUYER_CONTENT[slug as ComparisonBuyerSlug]
}
