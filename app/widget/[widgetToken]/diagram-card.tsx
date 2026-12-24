'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { diagramToMermaid, type DiagramData } from '@/lib/widget/genui'
import { cardBase } from './genui-cards'

/**
 * A small flowchart drawn in the chat's brand colors.
 *
 * The assistant only supplies boxes and arrows as data (lib/widget/genui.ts);
 * the diagram text is built here by diagramToMermaid, with the widget's own
 * ids and every label in a quoted string. Mermaid runs in strict mode with
 * HTML labels off, so a label is drawn as SVG text and never read as markup.
 *
 * Mermaid is large, so it is loaded only the first time a diagram appears in a
 * conversation, never with the chat itself. While it loads the card shows a
 * placeholder; if drawing fails, the same boxes and arrows are listed as text,
 * so the visitor still gets the answer. Screen readers always get that list.
 */

// Read from the chat panel's brand tokens (lib/widget/appearance.ts), with the
// defaults from app/globals.css when the workspace has no brand color.
const COLOR_FALLBACKS = {
  '--brand-50': '#eff6ff',
  '--brand-200': '#bfdbfe',
  '--brand-600': '#2563eb',
  '--brand-900': '#1e3a8a',
} as const

const HEX = /^#[0-9a-f]{6}$/i

function brandColor(el: Element, token: keyof typeof COLOR_FALLBACKS): string {
  const value = getComputedStyle(el).getPropertyValue(token).trim()
  return HEX.test(value) ? value : COLOR_FALLBACKS[token]
}

async function drawDiagram(id: string, source: string, colorsFrom: Element): Promise<string> {
  const mermaid = (await import('mermaid')).default
  // Set on every draw: the settings are global to Mermaid, and every diagram
  // in one chat uses the same colors, so re-applying them is harmless.
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    theme: 'base',
    fontFamily: 'inherit',
    flowchart: { useMaxWidth: true, wrappingWidth: 160, padding: 8 },
    themeVariables: {
      primaryColor: brandColor(colorsFrom, '--brand-50'),
      primaryBorderColor: brandColor(colorsFrom, '--brand-600'),
      primaryTextColor: brandColor(colorsFrom, '--brand-900'),
      lineColor: brandColor(colorsFrom, '--brand-600'),
      edgeLabelBackground: '#ffffff',
      tertiaryColor: '#ffffff',
      clusterBkg: brandColor(colorsFrom, '--brand-50'),
      clusterBorder: brandColor(colorsFrom, '--brand-200'),
      fontSize: '12px',
    },
  })
  const { svg } = await mermaid.render(id, source)
  return svg
}

/** Each arrow in words, such as "Question → Search (finds articles)". */
function connections(data: DiagramData): string[] {
  const labels = new Map(data.nodes.map((n) => [n.id, n.label]))
  return data.edges.map((e) => `${labels.get(e.from)} → ${labels.get(e.to)}${e.label ? ` (${e.label})` : ''}`)
}

export function DiagramCard({ data }: { data: DiagramData }) {
  const rawId = useId()
  const ref = useRef<HTMLElement>(null)
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const source = diagramToMermaid(data)
  const steps = connections(data)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let cancelled = false
    // Mermaid puts the id in CSS selectors, and useId contains colons.
    const id = `diagram-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
    drawDiagram(id, source, el)
      .then((out) => {
        if (!cancelled) setSvg(out)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [source, rawId])

  return (
    <section ref={ref} className={`${cardBase} p-3`} aria-label={data.title} data-testid="diagram-card">
      <h3 className="mb-2 break-words text-xs font-semibold text-gray-900">{data.title}</h3>
      {failed ? (
        <ul className="space-y-1" data-testid="diagram-fallback">
          {steps.map((step, i) => (
            <li key={i} className="break-words text-xs leading-5 text-gray-700">
              {step}
            </li>
          ))}
        </ul>
      ) : (
        <>
          {svg ? (
            <div
              aria-hidden="true"
              data-testid="diagram-drawing"
              // Arrow labels get a solid white backing; Mermaid's own is half
              // transparent, so the arrow line showed through the words.
              className="[&>svg]:mx-auto [&>svg]:h-auto [&>svg]:max-w-full [&_.edgeLabel_rect]:!fill-white [&_.edgeLabel_rect]:!opacity-100"
              // Mermaid's own output in strict mode, from text this card built (see above).
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          ) : (
            <div className="h-32 animate-pulse rounded-lg bg-gray-100 motion-reduce:animate-none" aria-hidden="true" />
          )}
          <ul className="sr-only">
            {steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
