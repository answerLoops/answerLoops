export type ReportPeriod = '30d' | '60d' | '90d'
export type ReportGrade = 'A' | 'B' | 'C' | 'D' | 'F'
export type ResponseReportQuestion = {
  title: string
  url: string
  postedAt: string
  firstReplyAt: string | null
  status: 'within-24h' | 'after-24h' | 'no-public-reply'
}
export type PublicSearchFinding = { title: string; url: string; postedAt: string; replySeenAt?: string }
export type PublicCommunitySearch = { state: 'checked' | 'unavailable'; findings: PublicSearchFinding[]; gradeMinimum: number }
export type ReportSupportLocation = {
  channel: 'Discord' | 'Slack' | 'Circle' | 'Telegram' | 'Email' | 'Google Chat'
  evidence: 'official' | 'submitted'
  sourceUrl?: string
}
export type ReportIssueSample = {
  sourceUrl: string
  issuesRead: number
  historiesChecked: number
  issuesWithReply: number
  noPublicReply: number
  medianFirstReplyMinutes: number | null
}
export type ReportForumAccess = { url: string; state: 'blocked' | 'unavailable' }
export type ResponseReport = {
  fixture?: true
  period: ReportPeriod
  startAt: string
  endAt: string
  sourceUrl: string
  threadsRead: number
  windowsRead: number
  windowsRequested: number
  eligible: number
  classificationUnknown?: number
  within24h: number
  after24h: number
  noPublicReply: number
  unknown: number
  medianFirstReplyMinutes: number | null
  grade: ReportGrade | null
  examples: ResponseReportQuestion[]
  publicSearch?: PublicCommunitySearch
  supportLocation?: ReportSupportLocation
  forumAccess?: ReportForumAccess
  publicIssueSample?: ReportIssueSample
  sampledSource?: 'github' | 'discourse' | 'stack-exchange'
}
export type DiagnosticPreviewPlatform = 'github' | 'discourse'
export type DiagnosticReportPlatform = DiagnosticPreviewPlatform | 'other'
export type DiagnosticInput = { intent?: 'insights' | 'answer' | 'preview' | 'report'; period?: ReportPeriod; platform?: DiagnosticReportPlatform; communityUrl?: string; websiteUrl?: string; question?: string; docsUrl?: string }
export type DiagnosticSourcePlatform = 'github' | 'discourse' | 'nodebb' | 'wordpress' | 'website' | 'x'
export type DiagnosticSampleSource = { sourceUrl?: string; sourcePlatform?: DiagnosticSourcePlatform }
export type DiagnosticReview = 'checked' | 'partial' | 'needs-human' | 'no-source' | 'no-question' | 'not-completed'
export type DiagnosticSource = { url: string; title: string; excerpt: string; quote?: string; quotes?:string[];
  /** Absent for published documentation. */
  kind?: 'community-reply' }
export type DiagnosticAnswer = {
  question: string | null
  questionUrl: string | null
  answer: string | null
  source: DiagnosticSource | null
  sources?: DiagnosticSource[]
  review: DiagnosticReview
  originalContext?: string
  unanswered?: string
  publicReplies?: number
  ageHours?: number
  firstReplyMinutes?: number
  /** The community already accepted an answer to this question. */
  acceptedAnswer?: boolean
}
export type DiagnosticInsights = {
  replySampleSize: number
  noReplyAfterDay: number
  noReplyEligible?: number
  firstReplySampleSize?: number
  medianFirstReplyMinutes?: number
  oldestNoReply?: { question: string; url: string; ageHours: number }
}
export type DiagnosticOpportunity = {
  kind:'check-coverage'|'improve-discoverability'|'investigate-question'
  questions:{question:string;url:string}[]
  guide?:{url:string;title:string}
}
export type DiagnosticThreadKind = 'support' | 'bug' | 'documentation' | 'feature' | 'other'
export type DiagnosticThreadBreakdown = {
  counts: Record<DiagnosticThreadKind, number>
  documentationReports: { text: string; url: string }[]
}
export type DiagnosticObservedQuestion = { text: string; url: string; publicReplies?: number; ageHours?: number; firstReplyMinutes?: number; acceptedAnswer?: boolean }
/** A question whose accepted or team reply linked a published guide we opened. */
export type DiagnosticLinkedGuide = {
  question: string
  questionUrl: string
  publicReplies?: number
  ageHours?: number
  guide: { url: string; title: string }
  accepted: boolean
  /** How many of the threads we read have such a reply. */
  threads: number
}
export type DiagnosticResult = DiagnosticAnswer & DiagnosticSampleSource & {
  linkedGuide?: DiagnosticLinkedGuide
  threadBreakdown?: DiagnosticThreadBreakdown
  intent?: DiagnosticInput['intent']
  responseReport?: ResponseReport
  observedQuestions?: DiagnosticObservedQuestion[]
  sampled: number
  sampleLabel: string
  guidesRead?: number
  questionsFound?: number
  answers?: DiagnosticAnswer[]
  elapsedMs?: number
  incomplete?: boolean
  sampleIncomplete?: boolean
  guideDiscoveryIncomplete?: boolean
  accessLimited?: boolean
  insights?: DiagnosticInsights
  similarQuestions?: [{question:string;url:string},{question:string;url:string}]
  recurringTopics?: {question:string;url:string}[][]
  opportunity?: DiagnosticOpportunity
}
export type DiagnosticProgress =
  | { stage: 'report'; report: ResponseReport }
  | (DiagnosticSampleSource & { stage: 'community'; sampled: number; sampleLabel: string; questionsFound: number; questions?: {text:string;url:string|null}[]; observedQuestions?: DiagnosticObservedQuestion[]; insights?: DiagnosticInsights; accessLimited?: boolean })
  | { stage: 'guides'; guidesRead: number; guides?: {url:string;title:string}[] }
  | { stage: 'drafting'; questions: number }
  | { stage: 'reviewing'; drafts: number }
export type DiagnosticEvent =
  | { type: 'progress'; progress: DiagnosticProgress }
  | { type: 'result'; result: DiagnosticResult }
  | { type: 'error'; error: string }
export type ReportProgress = (progress: DiagnosticProgress) => void

// Payload contract only; validation and mail delivery are server-side.
export type DiagnosticLead = {
  email: string; consent: true; platform: string
  communityUrl?: string; docsUrl?: string; questionUrl?: string
  review: DiagnosticReview; sampled: number; questionsFound?: number
  insights?: Pick<DiagnosticInsights, 'noReplyAfterDay' | 'noReplyEligible' | 'firstReplySampleSize' | 'medianFirstReplyMinutes'>
  estimate?: { questions: number; coverage: number; manual: number; review: number }
}
