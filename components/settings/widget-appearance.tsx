'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { WidgetPreview } from '@/components/settings/widget-preview'
import { resetWidgetAppearanceAction, saveWidgetAppearanceAction } from '@/lib/actions/widget'
import { LOGO_ERROR_MESSAGES, LOGO_MAX_BYTES } from '@/lib/images/logo-limits'
import {
  DEFAULT_WIDGET_BRAND_COLOR,
  STARTER_QUESTIONS_LIMIT_MESSAGE,
  WIDGET_STARTER_QUESTIONS_MAX,
  WIDGET_STARTER_QUESTION_MAX_CHARS,
  WIDGET_TITLE_MAX_CHARS,
  WIDGET_WELCOME_MAX_CHARS,
  isValidBrandColor,
  normalizeStarterQuestions,
  readableTextColor,
  WIDGET_WINDOW_PIXELS,
  WIDGET_WINDOW_SIZES,
  WIDGET_BUBBLE_SIDES,
  type WidgetAppearance,
  type WidgetBubbleSide,
  type WidgetWindowSize,
} from '@/lib/widget/appearance'

/**
 * Widget appearance: the chat title, the welcome message, the starter questions and the brand color,
 * shown inside the widget section of Settings. Pro and above; on Standard the
 * controls are shown locked with a short explanation, and the server refuses a
 * save from Standard regardless of what this screen shows.
 */

const WINDOW_SIZE_LABELS: Record<WidgetWindowSize, string> = { small: 'Small', medium: 'Medium', large: 'Large' }
const BUBBLE_SIDE_LABELS: Record<WidgetBubbleSide, string> = { right: 'Bottom right', left: 'Bottom left' }

type FieldName = 'title' | 'welcome' | 'brandColor' | 'starterQuestions'

export function WidgetAppearanceSettings({
  canManage,
  customizationAvailable,
  initialAppearance,
  initialLogoUrl = null,
  orgName = 'Your workspace',
}: {
  canManage: boolean
  customizationAvailable: boolean
  initialAppearance: WidgetAppearance
  /** The address of the workspace's current logo, or null for the answerLoops mark. */
  initialLogoUrl?: string | null
  /** The workspace's name, for the default chat title in the preview. */
  orgName?: string
}) {
  const [saved, setSaved] = useState<WidgetAppearance>(initialAppearance)
  const [title, setTitle] = useState(initialAppearance.title ?? '')
  const [welcome, setWelcome] = useState(initialAppearance.welcome ?? '')
  // One question per line, exactly as typed. Cleaned and limited on save.
  const [starters, setStarters] = useState(initialAppearance.starterQuestions.join('\n'))
  // Off hides the buttons on the live widget and keeps the questions saved.
  const [startersOn, setStartersOn] = useState(initialAppearance.starterEnabled)
  // Whether the assistant may suggest follow-up questions after an answer.
  const [followUpsOn, setFollowUpsOn] = useState(initialAppearance.followUpsEnabled)
  const [sourceLinksOn, setSourceLinksOn] = useState(initialAppearance.sourceLinksEnabled)
  const [windowSize, setWindowSize] = useState<WidgetWindowSize>(initialAppearance.windowSize)
  const [bubbleSide, setBubbleSide] = useState<WidgetBubbleSide>(initialAppearance.bubbleSide)
  // The hex field holds what is typed, including a half-typed value. An empty
  // field means the answerLoops blue.
  const [color, setColor] = useState(initialAppearance.brandColor ?? '')
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // The logo is applied the moment it is uploaded or removed; it is not part of Save.
  const [logoUrl, setLogoUrl] = useState<string | null>(initialLogoUrl)
  const [logoBusy, setLogoBusy] = useState<'uploading' | 'removing' | null>(null)
  const [logoError, setLogoError] = useState<string | null>(null)
  const [logoNote, setLogoNote] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [fieldError, setFieldError] = useState<{ field: FieldName; error: string } | null>(null)

  const locked = !customizationAvailable
  const editable = canManage && customizationAvailable

  const colorTrimmed = color.trim()
  const colorValid = colorTrimmed === '' || isValidBrandColor(colorTrimmed)
  const previewColor = isValidBrandColor(colorTrimmed) ? colorTrimmed.toLowerCase() : DEFAULT_WIDGET_BRAND_COLOR
  const previewText = readableTextColor(previewColor)

  const startersResult = normalizeStarterQuestions(starters)
  const starterCount = starters.split(/\r?\n/).filter((line) => line.trim() !== '').length
  const startersValid = startersResult.ok
  // What the preview shows while typing: the cleaned questions once they are
  // valid, otherwise the first few lines as typed, so it keeps up with every key.
  const previewStarters = startersResult.ok
    ? startersResult.value
    : starters
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .slice(0, WIDGET_STARTER_QUESTIONS_MAX)

  const unchanged =
    title.trim() === (saved.title ?? '') &&
    welcome.trim() === (saved.welcome ?? '') &&
    colorTrimmed.toLowerCase() === (saved.brandColor ?? '') &&
    startersResult.ok &&
    startersResult.value.join('\n') === saved.starterQuestions.join('\n') &&
    startersOn === saved.starterEnabled &&
    followUpsOn === saved.followUpsEnabled &&
    sourceLinksOn === saved.sourceLinksEnabled &&
    windowSize === saved.windowSize &&
    bubbleSide === saved.bubbleSide

  function applyStored(appearance: WidgetAppearance) {
    // Show what was actually stored, which may differ from what was typed
    // (trimmed, collapsed spaces, lowercased color).
    setSaved(appearance)
    setTitle(appearance.title ?? '')
    setWelcome(appearance.welcome ?? '')
    setStarters(appearance.starterQuestions.join('\n'))
    setStartersOn(appearance.starterEnabled)
    setFollowUpsOn(appearance.followUpsEnabled)
    setSourceLinksOn(appearance.sourceLinksEnabled)
    setWindowSize(appearance.windowSize)
    setBubbleSide(appearance.bubbleSide)
    setColor(appearance.brandColor ?? '')
  }

  async function save() {
    setSaving(true)
    setMessage(null)
    setFieldError(null)
    const fd = new FormData()
    fd.set('title', title)
    fd.set('welcome', welcome)
    fd.set('starterQuestions', starters)
    fd.set('starterEnabled', startersOn ? 'true' : 'false')
    fd.set('followUpsEnabled', followUpsOn ? 'true' : 'false')
    fd.set('sourceLinksEnabled', sourceLinksOn ? 'true' : 'false')
    fd.set('windowSize', windowSize)
    fd.set('bubbleSide', bubbleSide)
    fd.set('brandColor', colorTrimmed)
    const result = await saveWidgetAppearanceAction(null, fd)
    if (result.error) {
      if (result.field) setFieldError({ field: result.field, error: result.error })
      else setMessage(result.error)
    } else if (result.appearance) {
      applyStored(result.appearance)
      setMessage('Saved. The widget on your site picks this up within about a minute.')
    }
    setSaving(false)
  }

  async function reset() {
    setResetting(true)
    setMessage(null)
    setFieldError(null)
    const result = await resetWidgetAppearanceAction()
    if (result.error) {
      setMessage(result.error)
    } else if (result.appearance) {
      applyStored(result.appearance)
      setLogoUrl(null)
      setLogoError(null)
      setLogoNote(null)
      setMessage('Back to the answerLoops look. The widget on your site picks this up within about a minute.')
    }
    setResetting(false)
  }

  async function uploadLogo(file: File) {
    setLogoError(null)
    setLogoNote(null)
    if (file.size > LOGO_MAX_BYTES) {
      setLogoError(LOGO_ERROR_MESSAGES['too-large'])
      return
    }
    setLogoBusy('uploading')
    try {
      const fd = new FormData()
      fd.set('file', file)
      const res = await fetch('/api/settings/widget-logo', { method: 'POST', body: fd })
      const data = (await res.json().catch(() => ({}))) as { logoUrl?: string; error?: string }
      if (!res.ok || !data.logoUrl) {
        setLogoError(data.error ?? 'We could not save that logo. Try again.')
      } else {
        setLogoUrl(data.logoUrl)
        setLogoNote('Logo saved. The widget on your site picks it up within about a minute.')
      }
    } catch {
      setLogoError('We could not save that logo. Check your connection and try again.')
    } finally {
      setLogoBusy(null)
      // So choosing the same file again still counts as a change.
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  async function removeLogo() {
    setLogoError(null)
    setLogoNote(null)
    setLogoBusy('removing')
    try {
      const res = await fetch('/api/settings/widget-logo', { method: 'DELETE' })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setLogoError(data.error ?? 'We could not remove that logo. Try again.')
      } else {
        setLogoUrl(null)
        setLogoNote('Logo removed. The chat is back to the answerLoops mark.')
      }
    } catch {
      setLogoError('We could not remove that logo. Check your connection and try again.')
    } finally {
      setLogoBusy(null)
    }
  }

  const nothingCustomized =
    !saved.title &&
    !saved.welcome &&
    !saved.brandColor &&
    saved.starterQuestions.length === 0 &&
    saved.starterEnabled &&
    saved.followUpsEnabled &&
    !saved.sourceLinksEnabled &&
    saved.windowSize === 'small' &&
    saved.bubbleSide === 'right' &&
    !logoUrl
  const inputClass =
    'w-full rounded border border-gray-200 bg-white px-3 py-2 text-base text-gray-700 disabled:bg-gray-50 disabled:text-gray-400 sm:text-xs'

  return (
    // The preview sits beside the controls on a wide screen and below them otherwise.
    <div className="grid gap-6 border-t border-gray-100 pt-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,520px)] xl:items-start" data-testid="widget-appearance">
      <div className="min-w-0 space-y-3">
        <div>
          <p className="text-xs font-medium text-gray-900">Widget appearance</p>
          <p className="text-[0.6875rem] text-gray-500">
            Make the chat look like your own: the title in its header, the first thing visitors see, and your brand color.
          </p>
        </div>

        {locked && (
          <div
            className="space-y-2 rounded-md border border-brand-100 bg-brand-50 px-3 py-2.5"
            data-testid="widget-appearance-locked"
          >
            <p className="text-[0.6875rem] text-gray-700">
              Customizing the widget is included with Pro and above. On your current plan the chat keeps the answerLoops look.
            </p>
            <Link
              href="/billing"
              className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand-600 px-4 text-xs font-medium text-white hover:bg-brand-700 sm:min-h-8 sm:w-auto"
            >
              Upgrade to customize
            </Link>
          </div>
        )}

        {!canManage && !locked && (
          <p className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-[0.6875rem] text-gray-600">
            Only owners and admins can change this.
          </p>
        )}

        <div className="space-y-2" data-testid="widget-logo-control">
          <p className="text-[0.6875rem] font-medium text-gray-700" id="widget-logo-label">
            Logo
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <div
              className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-gray-200 bg-brand-50"
              data-testid="widget-logo-preview"
            >
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={logoUrl} src={logoUrl} alt="Your chat logo" width={64} height={64} className="h-full w-full object-cover" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img key="default-mark" src="/logo.png" alt="The answerLoops mark" width={36} height={36} className="h-9 w-9 object-contain" />
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:flex-wrap">
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                tabIndex={-1}
                aria-labelledby="widget-logo-label"
                data-testid="widget-logo-file"
                disabled={!editable || logoBusy !== null}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void uploadLogo(file)
                }}
              />
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={!editable || logoBusy !== null}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-gray-300 bg-white px-4 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 sm:w-auto"
              >
                {logoBusy === 'uploading' ? 'Uploading…' : logoUrl ? 'Replace logo' : 'Upload logo'}
              </button>
              {logoUrl && (
                <button
                  type="button"
                  onClick={removeLogo}
                  disabled={!editable || logoBusy !== null}
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-gray-200 bg-white px-4 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 sm:w-auto"
                >
                  {logoBusy === 'removing' ? 'Removing…' : 'Remove'}
                </button>
              )}
            </div>
          </div>
          <p className="text-[0.6875rem] text-gray-500">
            Shown in the chat header, beside each reply and on the chat bubble. PNG, JPEG or WebP, up to 1 MB. We crop it to a square and shrink it.
          </p>
          {logoError && (
            <p className="break-words text-[0.6875rem] text-red-600" role="alert">
              {logoError}
            </p>
          )}
          {logoNote && (
            <p className="break-words text-[0.6875rem] text-gray-600" role="status">
              {logoNote}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="widget-title" className="block text-[0.6875rem] font-medium text-gray-700">
            Chat title
          </label>
          <input
            id="widget-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={WIDGET_TITLE_MAX_CHARS}
            disabled={!editable}
            placeholder="Acme Support"
            className={inputClass}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[0.6875rem] text-gray-500">
              {title.length} / {WIDGET_TITLE_MAX_CHARS}
            </span>
            {fieldError?.field === 'title' && (
              <p className="break-words text-[0.6875rem] text-red-600">{fieldError.error}</p>
            )}
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="widget-welcome" className="block text-[0.6875rem] font-medium text-gray-700">
            Welcome message
          </label>
          <textarea
            id="widget-welcome"
            value={welcome}
            onChange={(e) => setWelcome(e.target.value)}
            maxLength={WIDGET_WELCOME_MAX_CHARS}
            rows={3}
            disabled={!editable}
            placeholder="Hi! Ask us anything about your order."
            className={`${inputClass} resize-y`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[0.6875rem] text-gray-500">
              {welcome.length} / {WIDGET_WELCOME_MAX_CHARS}
            </span>
            {fieldError?.field === 'welcome' && (
              <p className="break-words text-[0.6875rem] text-red-600">{fieldError.error}</p>
            )}
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="widget-starter-questions" className="block text-[0.6875rem] font-medium text-gray-700">
            Starter questions
          </label>
          <label
            htmlFor="widget-starter-enabled"
            className={`flex min-h-11 items-center gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2 ${editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
          >
            <input
              id="widget-starter-enabled"
              type="checkbox"
              role="switch"
              aria-checked={startersOn}
              checked={startersOn}
              onChange={(e) => setStartersOn(e.target.checked)}
              disabled={!editable}
              className="h-5 w-5 shrink-0 accent-brand-600"
            />
            <span className="min-w-0 text-xs text-gray-800">
              Show starter questions
              <span className="block text-[0.6875rem] text-gray-500">
                Switch off to hide the buttons without deleting your questions.
              </span>
            </span>
          </label>
          <textarea
            id="widget-starter-questions"
            value={starters}
            onChange={(e) => setStarters(e.target.value)}
            rows={4}
            disabled={!editable}
            placeholder={'How does it work?\nWhat does it cost?'}
            spellCheck={false}
            className={`${inputClass} resize-y`}
          />
          <p className="text-[0.6875rem] text-gray-500">
            One question per line. They appear as buttons under the greeting; tapping one sends it. Up to {WIDGET_STARTER_QUESTIONS_MAX}, {WIDGET_STARTER_QUESTION_MAX_CHARS} characters each.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[0.6875rem] text-gray-500">
              {starterCount} / {WIDGET_STARTER_QUESTIONS_MAX} questions
            </span>
            {!startersValid && (
              <p className="break-words text-[0.6875rem] text-red-600">{STARTER_QUESTIONS_LIMIT_MESSAGE}</p>
            )}
            {fieldError?.field === 'starterQuestions' && startersValid && (
              <p className="break-words text-[0.6875rem] text-red-600">{fieldError.error}</p>
            )}
          </div>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="widget-follow-ups-enabled"
            className={`flex min-h-11 items-center gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2 ${editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
          >
            <input
              id="widget-follow-ups-enabled"
              type="checkbox"
              role="switch"
              aria-checked={followUpsOn}
              checked={followUpsOn}
              onChange={(e) => setFollowUpsOn(e.target.checked)}
              disabled={!editable}
              className="h-5 w-5 shrink-0 accent-brand-600"
            />
            <span className="min-w-0 text-xs text-gray-800">
              Suggest follow-up questions
              <span className="block text-[0.6875rem] text-gray-500">
                After some answers, the chat offers a few questions the visitor might ask next, taken from your knowledge base.
              </span>
            </span>
          </label>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="widget-source-links-enabled"
            className={`flex min-h-11 items-center gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2 ${editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
          >
            <input
              id="widget-source-links-enabled"
              type="checkbox"
              role="switch"
              aria-checked={sourceLinksOn}
              checked={sourceLinksOn}
              onChange={(e) => setSourceLinksOn(e.target.checked)}
              disabled={!editable}
              className="h-5 w-5 shrink-0 accent-brand-600"
            />
            <span className="min-w-0 text-xs text-gray-800">
              Show source links under answers
              <span className="block text-[0.6875rem] text-gray-500">
                Each answer lists up to three of your published pages it drew on. Only articles imported from a web page have a link.
              </span>
            </span>
          </label>
        </div>

        <fieldset className="space-y-1">
          <legend className="block text-[0.6875rem] font-medium text-gray-700">Window size</legend>
          <div className="grid grid-cols-3 gap-2">
            {WIDGET_WINDOW_SIZES.map((size) => {
              const px = WIDGET_WINDOW_PIXELS[size]
              const selected = windowSize === size
              return (
                <label
                  key={size}
                  className={`relative flex min-h-11 flex-col items-center justify-center rounded-lg px-2 py-1.5 text-center ${
                    selected ? 'border-2 border-brand-600 bg-brand-50' : 'border border-gray-200 bg-white'
                  } ${editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-600`}
                >
                  <input
                    type="radio"
                    name="widget-window-size"
                    value={size}
                    checked={selected}
                    onChange={() => setWindowSize(size)}
                    disabled={!editable}
                    aria-describedby="widget-window-size-help"
                    className="sr-only"
                  />
                  {/* Marked by a check as well as color, so the choice is clear without color. */}
                  {selected && (
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="absolute right-1.5 top-1.5 text-brand-600" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  )}
                  <span className={`text-xs text-gray-800 ${selected ? 'font-semibold' : 'font-medium'}`}>{WINDOW_SIZE_LABELS[size]}</span>
                  <span className="text-[0.625rem] text-gray-500" aria-hidden="true">
                    {px.width} × {px.height}
                  </span>
                  <span className="sr-only">
                    {px.width} by {px.height} pixels
                  </span>
                </label>
              )
            })}
          </div>
          <p id="widget-window-size-help" className="text-[0.6875rem] text-gray-500">
            The chat window on your site. It always shrinks to fit the visitor&apos;s screen, and fills the screen on a phone.
          </p>
        </fieldset>

        <fieldset className="space-y-1">
          <legend className="block text-[0.6875rem] font-medium text-gray-700">Bubble position</legend>
          <div className="grid grid-cols-2 gap-2">
            {WIDGET_BUBBLE_SIDES.map((side) => {
              const selected = bubbleSide === side
              return (
                <label
                  key={side}
                  className={`relative flex min-h-11 items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-center ${
                    selected ? 'border-2 border-brand-600 bg-brand-50' : 'border border-gray-200 bg-white'
                  } ${editable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'} has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-600`}
                >
                  <input
                    type="radio"
                    name="widget-bubble-side"
                    value={side}
                    checked={selected}
                    onChange={() => setBubbleSide(side)}
                    disabled={!editable}
                    aria-describedby="widget-bubble-side-help"
                    className="sr-only"
                  />
                  {/* A small page with the bubble in the chosen corner. */}
                  <span aria-hidden="true" className="relative h-5 w-7 shrink-0 rounded-sm border border-gray-300 bg-white">
                    <span className={`absolute bottom-0.5 h-1.5 w-1.5 rounded-full bg-brand-600 ${side === 'left' ? 'left-0.5' : 'right-0.5'}`} />
                  </span>
                  {/* Marked by a check as well as color, so the choice is clear without color. */}
                  {selected && (
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="absolute right-1.5 top-1.5 text-brand-600" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  )}
                  <span className={`text-xs text-gray-800 ${selected ? 'font-semibold' : 'font-medium'}`}>{BUBBLE_SIDE_LABELS[side]}</span>
                </label>
              )
            })}
          </div>
          <p id="widget-bubble-side-help" className="text-[0.6875rem] text-gray-500">
            Which corner of your site the chat button sits in. Pick the left if something else already uses the bottom right.
          </p>
        </fieldset>

        <div className="space-y-1">
          <label htmlFor="widget-brand-color" className="block text-[0.6875rem] font-medium text-gray-700">
            Brand color
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="color"
              aria-label="Pick a brand color"
              value={previewColor}
              onChange={(e) => setColor(e.target.value)}
              disabled={!editable}
              className="h-11 w-14 shrink-0 cursor-pointer rounded border border-gray-200 bg-white p-1 disabled:cursor-not-allowed disabled:opacity-50 sm:h-9"
            />
            <input
              id="widget-brand-color"
              type="text"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              maxLength={7}
              disabled={!editable}
              placeholder={DEFAULT_WIDGET_BRAND_COLOR}
              spellCheck={false}
              autoCapitalize="off"
              aria-invalid={!colorValid}
              className={`${inputClass} min-w-0 flex-1 font-mono sm:max-w-[10rem]`}
            />
          </div>
          <p className="mt-2 text-[0.6875rem] font-medium text-gray-500">Preview</p>
          <div
            aria-hidden="true"
            className="mt-1 flex min-h-10 cursor-default select-none items-center justify-center rounded-lg px-3 py-2 text-center text-xs font-medium sm:max-w-xs"
            style={{ backgroundColor: previewColor, color: previewText }}
            data-testid="widget-brand-preview"
          >
            Sample button
          </div>
          <p className="pt-1 text-[0.6875rem] text-gray-500">
            The text on your color is chosen automatically ({previewText === '#ffffff' ? 'white' : 'dark'}) so it is always readable. Leave empty for the answerLoops blue.
          </p>
          {!colorValid && (
            <p className="break-words text-[0.6875rem] text-red-600">Choose a color like #1a73e8.</p>
          )}
          {fieldError?.field === 'brandColor' && colorValid && (
            <p className="break-words text-[0.6875rem] text-red-600">{fieldError.error}</p>
          )}
        </div>

        {editable && (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <Button
              size="sm"
              onClick={save}
              disabled={saving || resetting || unchanged || !colorValid || !startersValid}
              className="min-h-11 w-full sm:min-h-0 sm:w-auto"
            >
              {saving ? 'Saving…' : 'Save appearance'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={reset}
              disabled={saving || resetting || nothingCustomized}
              className="min-h-11 w-full sm:min-h-0 sm:w-auto"
            >
              {resetting ? 'Resetting…' : 'Reset to default'}
            </Button>
          </div>
        )}
        {message && (
          <p className="break-words text-[0.6875rem] text-gray-600" role="status">
            {message}
          </p>
        )}
      </div>

      <div className="min-w-0 xl:sticky xl:top-4">
        <WidgetPreview
          orgName={orgName}
          title={title}
          welcome={welcome}
          starterQuestions={startersOn ? previewStarters : []}
          brandColor={isValidBrandColor(colorTrimmed) ? colorTrimmed.toLowerCase() : null}
          logoUrl={logoUrl}
          followUps={followUpsOn}
          sourceLinks={sourceLinksOn}
          windowSize={windowSize}
          bubbleSide={bubbleSide}
          locked={locked}
        />
      </div>
    </div>
  )
}
