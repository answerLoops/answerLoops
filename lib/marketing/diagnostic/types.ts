export type DiagnosticPreviewPlatform = 'github' | 'discourse'
export type DiagnosticInput = { intent?: 'insights' | 'answer' | 'preview'; platform?: DiagnosticPreviewPlatform; communityUrl?: string; websiteUrl?: string; question?: string; docsUrl?: string }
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
