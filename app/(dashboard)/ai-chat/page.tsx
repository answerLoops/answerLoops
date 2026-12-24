'use client'

import { WidgetSection } from '@/components/settings/widget'
import { Page, PageHeader } from '@/components/dashboard/page-shell'

/**
 * AI Chat: the chat visitors use on the business's own website. Install
 * snippet, appearance and live preview, what it answers from, email capture
 * and the daily limit, all on one page with its own link in the sidebar.
 * It used to be the Widget tab under Settings; /settings?tab=widget lands here.
 */
export default function AiChatPage() {
  return (
    <Page>
      <PageHeader
        title="AI Chat"
        description="The assistant you add to your website. Install it, set how it looks, and choose what it answers from."
      />
      <section>
        <WidgetSection />
      </section>
    </Page>
  )
}
