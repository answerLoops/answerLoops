'use client'

import type { ReactNode } from 'react'
import { LogoAvatar, WelcomeAvatar } from './welcome-avatar'

/**
 * The visible frame of the chat panel: the header, the welcome card with its
 * starter questions, the reply and question bubbles, and the branding line.
 * The live widget (widget-chat.tsx) and the preview on the Widget appearance
 * settings page (components/settings/widget-preview.tsx) both draw these, so
 * the preview shows exactly what visitors see.
 */

/** The workspace's logo, or the answerLoops mark, beside a reply. */
export function AssistantAvatar({ logoUrl }: { logoUrl: string | null }) {
  return <LogoAvatar logoUrl={logoUrl} size={24} className="mr-2 mt-0.5 self-start" testId="reply-avatar" />
}

/** The visitor's question, in the brand color. */
export const VISITOR_BUBBLE_CLASS =
  'max-w-[min(80%,28rem)] rounded-2xl rounded-br-sm bg-brand-600 px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words text-on-brand'

/** A reply's text. Capped so lines stay a comfortable length on a wide panel; at phone width it uses the full row. */
export const REPLY_BUBBLE_CLASS =
  'max-w-[min(calc(100%-2rem),28rem)] rounded-2xl rounded-bl-sm bg-gray-100 px-3.5 py-2.5 text-xs leading-relaxed break-words text-gray-800'

/** The panel's top bar: logo, title (the workspace name when none is set) and status, with room for an action. */
export function WidgetHeader({
  title,
  orgName,
  logoUrl,
  children,
  reserveCloseCorner = false,
}: {
  title: string | null
  orgName: string
  logoUrl: string | null
  /** An action at the end of the bar, such as New chat. */
  children?: ReactNode
  /**
   * Leaves the top-right corner empty for the close button the embed script
   * places over it when the chat fills a phone screen (public/widget.js).
   */
  reserveCloseCorner?: boolean
}) {
  return (
    <div
      className={`flex items-center gap-2.5 py-3 border-b border-gray-100 bg-white shrink-0 ${reserveCloseCorner ? 'pl-4 pr-[68px]' : 'px-4'}`}
      data-close-corner={reserveCloseCorner ? 'reserved' : undefined}
    >
      {/* A light tint of the brand color, like the reply avatars: the logo mark is dark,
            so it stays visible on any brand color, including a very dark one. */}
      <LogoAvatar logoUrl={logoUrl} size={28} testId="header-avatar" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-gray-900 text-sm truncate">{title ?? `${orgName} Support`}</p>
        <p className="text-xs text-green-500 font-medium">Online</p>
      </div>
      {children}
    </div>
  )
}

/** What an empty chat opens with: the welcome message and, when there are any, the starter questions. */
export function WelcomeCard({
  welcome,
  logoUrl,
  starterQuestions,
  onPick,
  disabled = false,
}: {
  welcome: string | null
  logoUrl: string | null
  starterQuestions: string[]
  /** Sends a starter question. */
  onPick?: (question: string) => void
  disabled?: boolean
}) {
  return (
    <div className="-mx-4 -mt-4 bg-gradient-to-b from-brand-50 to-white px-5 pb-5 pt-9 text-center" data-testid="welcome-card">
      <div className="mb-3">
        <WelcomeAvatar logoUrl={logoUrl} />
      </div>
      <h2 className="mx-auto max-w-[20rem] break-words text-base font-semibold leading-snug text-gray-900">
        {welcome ?? '👋 Hi! How can I help you today?'}
      </h2>
      {starterQuestions.length > 0 && (
        <div className="mt-5 flex flex-wrap justify-center gap-2" data-testid="starter-questions">
          {starterQuestions.map((question) => (
            <button
              key={question}
              type="button"
              onClick={() => onPick?.(question)}
              disabled={disabled}
              className="min-h-11 max-w-full break-words rounded-2xl border border-brand-300 bg-white px-3.5 py-2.5 text-center text-xs font-medium leading-snug text-gray-800 shadow-sm transition-colors hover:border-brand-400 hover:bg-brand-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2 disabled:opacity-50"
            >
              {question}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The line under the question box on a plan that keeps the answerLoops branding. */
export function PoweredBy() {
  return <p className="text-center text-[0.625rem] text-gray-300 mt-2">Powered by answerLoops</p>
}
