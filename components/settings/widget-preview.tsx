'use client'

import { useRef, useState, type CSSProperties } from 'react'
import { DEFAULT_WIDGET_BRAND_COLOR, WIDGET_WINDOW_PIXELS, brandPalette, readableTextColor, type WidgetBubbleSide, type WidgetWindowSize } from '@/lib/widget/appearance'
import { FollowUpsCard, SourceLinksRow, StepsCard, WidgetActionsProvider } from '@/app/widget/[widgetToken]/genui-cards'
import { ChatMarkdown } from '@/app/widget/[widgetToken]/chat-markdown'
import { QuestionBox } from '@/app/widget/[widgetToken]/question-box'
import {
  AssistantAvatar,
  PoweredBy,
  REPLY_BUBBLE_CLASS,
  VISITOR_BUBBLE_CLASS,
  WelcomeCard,
  WidgetHeader,
} from '@/app/widget/[widgetToken]/widget-frame'

/**
 * A live preview of the chat widget on the Widget appearance page. It draws
 * the same parts visitors see (the header, the welcome card, the bubbles, an
 * answer card, the Sources row and the branding line) from the values on the
 * page as they are typed, before anything is saved. It is only a picture: it
 * never talks to the chat, so unsaved changes cannot reach the live widget,
 * and nothing in it can be clicked or focused.
 *
 * On a plan without customization it shows what visitors get there: the
 * answerLoops look and branding, whatever the locked controls hold.
 */

export interface WidgetPreviewProps {
  orgName: string
  /** The title as typed; blank means the default ("<workspace> Support"). */
  title: string
  /** The welcome message as typed; blank means the default greeting. */
  welcome: string
  /** The starter questions that would be shown, already cleaned; empty when switched off. */
  starterQuestions: string[]
  /** A valid brand color, or null for the answerLoops blue. */
  brandColor: string | null
  logoUrl: string | null
  followUps: boolean
  sourceLinks: boolean
  /** The chosen window size; the preview is drawn at it, shrinking to fit the page. */
  windowSize?: WidgetWindowSize
  /** The chosen bubble corner; the preview sits on that side with the bubble below it. */
  bubbleSide?: WidgetBubbleSide
  /** True on a plan without customization: the answerLoops look, with branding. */
  locked: boolean
}

type View = 'welcome' | 'conversation'

const SAMPLE_QUESTION = 'How do I add the chat to my website?'
const SAMPLE_REPLY = 'Copy the snippet from **Settings → Widget** and paste it into your site, just before the closing body tag.'
const SAMPLE_STEPS = {
  title: 'Add the chat to your site',
  steps: [
    { title: 'Copy the snippet', detail: 'Settings → Widget' },
    { title: 'Paste it before </body>' },
    { title: 'Reload your page' },
  ],
}
const SAMPLE_SOURCES = { links: [{ title: 'Installing the chat widget', url: 'https://example.com/docs/widget' }] }
const SAMPLE_FOLLOW_UPS_ID = 'preview-follow-ups'
const SAMPLE_FOLLOW_UPS = { questions: [{ label: 'Can I change its color?' }, { label: 'Does it work on phones?' }] }
const PREVIEW_ACTIONS = { send: () => {}, canReply: true, activeFollowUpId: SAMPLE_FOLLOW_UPS_ID }

/**
 * The answerLoops blue, as a widget without a brand color draws it: the
 * fallbacks in app/globals.css. Set explicitly because the dashboard's own
 * theme (app/(dashboard)/dashboard-theme.css) defines --brand-* for itself,
 * and the preview would otherwise inherit the dashboard's colors.
 */
export const DEFAULT_WIDGET_BRAND_TOKENS: Record<string, string> = {
  '--brand-50': '#eff6ff',
  '--brand-100': '#dbeafe',
  '--brand-200': '#bfdbfe',
  '--brand-300': '#93c5fd',
  '--brand-400': '#60a5fa',
  '--brand-500': '#3b82f6',
  '--brand-600': '#2563eb',
  '--brand-700': '#1d4ed8',
  '--brand-800': '#1e40af',
  '--brand-900': '#1e3a8a',
  '--brand-950': '#172554',
  '--brand-focus': '#2563eb',
  '--brand-link': '#2563eb',
  '--brand-on': '#ffffff',
}

export function WidgetPreview(props: WidgetPreviewProps) {
  const [view, setView] = useState<View>('welcome')
  const questionBox = useRef<HTMLTextAreaElement>(null)
  const { orgName, locked } = props
  // What visitors would see: on a locked plan, the defaults whatever the fields hold.
  const title = locked ? null : props.title.trim() || null
  const welcome = locked ? null : props.welcome.trim() || null
  const starterQuestions = locked ? [] : props.starterQuestions
  const custom = !locked && props.brandColor !== null
  const brandStyle = (custom ? { ...DEFAULT_WIDGET_BRAND_TOKENS, ...brandPalette(props.brandColor!) } : DEFAULT_WIDGET_BRAND_TOKENS) as CSSProperties
  const logoUrl = locked ? null : props.logoUrl
  const followUps = !locked && props.followUps
  const sourceLinks = !locked && props.sourceLinks
  // Standard always gets small, like the live widget.
  const size = WIDGET_WINDOW_PIXELS[locked ? 'small' : (props.windowSize ?? 'small')]
  // Standard always gets the right, like the live widget.
  const side: WidgetBubbleSide = locked ? 'right' : (props.bubbleSide ?? 'right')
  const bubbleColor = custom ? props.brandColor! : DEFAULT_WIDGET_BRAND_COLOR

  const tab = (value: View, label: string) => (
    <button
      type="button"
      aria-pressed={view === value}
      onClick={() => setView(value)}
      className={`min-h-11 rounded-md px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1 pointer-fine:min-h-8 ${
        view === value ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'
      }`}
    >
      {label}
    </button>
  )

  return (
    <section aria-label="Live preview of your chat" className="space-y-2" data-testid="widget-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[0.6875rem] font-medium text-gray-700">Live preview</p>
        <div className="flex gap-1 rounded-lg bg-gray-100 p-0.5">
          {tab('welcome', 'Welcome')}
          {tab('conversation', 'Conversation')}
        </div>
      </div>
      <p className="text-[0.6875rem] text-gray-500">
        {locked
          ? 'Your plan shows the answerLoops look. Upgrade to see your changes here.'
          : 'Updates as you type. Nothing changes on your site until you save.'}
      </p>
      {/* Inert: a picture of the chat, so nothing in it can be clicked, focused or read out twice. */}
      <div
        inert
        className={`${side === 'left' ? 'mr-auto' : 'ml-auto'} flex w-full flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white font-sans text-sm shadow-sm`}
        // The chosen size, never wider than the column it sits in, and never
        // taller than most of a phone's screen; it grows if its content needs room.
        style={{ ...brandStyle, maxWidth: size.width, minHeight: `min(${size.height}px, 75svh)` }}
        data-window-size={locked ? 'small' : (props.windowSize ?? 'small')}
        data-bubble-side={side}
        data-brand-colored={custom ? 'true' : undefined}
        data-testid="widget-preview-panel"
      >
        <WidgetHeader title={title} orgName={orgName} logoUrl={logoUrl} />
        {/* Grows with what it shows, so nothing is cut off on a narrow screen. */}
        <div className="flex-1 px-4 py-4">
          {view === 'welcome' ? (
            <WelcomeCard welcome={welcome} logoUrl={logoUrl} starterQuestions={starterQuestions} />
          ) : (
            <WidgetActionsProvider value={PREVIEW_ACTIONS}>
              <div className="space-y-3" data-testid="widget-preview-conversation">
                <div className="flex justify-end">
                  <div className={VISITOR_BUBBLE_CLASS}>{SAMPLE_QUESTION}</div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-end justify-start">
                    <AssistantAvatar logoUrl={logoUrl} />
                    <div className={REPLY_BUBBLE_CLASS}>
                      <ChatMarkdown text={SAMPLE_REPLY} />
                    </div>
                  </div>
                  {sourceLinks && <SourceLinksRow data={SAMPLE_SOURCES} />}
                  <div className="space-y-2 pl-8">
                    <div className="flex justify-start">
                      <StepsCard data={SAMPLE_STEPS} />
                    </div>
                    {followUps && (
                      <div className="flex justify-start">
                        <FollowUpsCard data={SAMPLE_FOLLOW_UPS} toolCallId={SAMPLE_FOLLOW_UPS_ID} />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </WidgetActionsProvider>
          )}
        </div>
        <div className="border-t border-gray-100 px-3 py-3 shrink-0">
          <QuestionBox value="" onChange={() => {}} onSend={() => {}} busy={false} boxRef={questionBox} />
          {locked && <PoweredBy />}
        </div>
      </div>
      {/* The chat button, in the corner it will sit in on your site. */}
      <div
        aria-hidden="true"
        className={`flex ${side === 'left' ? 'justify-start' : 'justify-end'}`}
        data-testid="widget-preview-bubble"
        data-bubble-side={side}
      >
        <span
          className="flex h-11 w-11 items-center justify-center rounded-full shadow-md"
          style={{ backgroundColor: bubbleColor, color: readableTextColor(bubbleColor) }}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z" />
          </svg>
        </span>
      </div>
    </section>
  )
}
