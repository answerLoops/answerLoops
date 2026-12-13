import type { ReactNode } from 'react'
import type { Metadata } from 'next'
import { LogoMark } from '@/components/logo'
import { SIGNIN_HREF, SIGNIN_LABEL, START_HREF, START_LABEL } from '@/components/marketing/nav-shared'
import { RootProvider } from 'fumadocs-ui/provider/next'
import { DocsLayout } from 'fumadocs-ui/layouts/docs'
import { docsSource } from '@/lib/docs/source'
import { GITHUB_SOURCE_URL } from '@/lib/site'
import { resolveChangelogUrl } from '@/lib/marketing/changelog-link'
import { DocsSidebarFooter } from '@/components/docs/docs-sidebar-footer'
import './docs.css'
import { GitHubIcon } from '@/components/docs/github-icon'
import { SiteChatWidget } from '@/components/site-chat-widget'

// Rendered per request, not at build time. The changelog link in the sidebar
// footer depends on the deployment flag, which is resolved at request time — a value
// the build machine does not have. Without this, the link would be baked in
// (or baked out) by whatever the build environment happened to be, so the
// managed deployment would ship docs with no Changelog entry. Same treatment
// as the dashboard layout, which resolves the same link per request.
//
// The cost is real and worth stating: the docs pages stop being statically
// generated. That is a deliberate trade for a correct link, not an oversight.
// The gate test in marketing-surface-gate.test.ts still holds — this file
// never names the flag, it only says why it must be read late.
export const dynamic = 'force-dynamic'

// Every docs page title carries the site name in the browser tab and in search
// results, so a page titled "Team" reads "Team | answerLoops Docs" rather than
// a bare word. Next applies a layout's template to child segments only, so the
// docs home (app/docs/page.tsx, same segment as this layout) keeps its own
// title, and Open Graph titles are left as each page sets them.
export const metadata: Metadata = {
  title: { template: '%s | answerLoops Docs', default: 'answerLoops docs' },
}

// Docs are intentionally outside the dashboard's session — this layout
// nests under the app-wide RootLayout (app/layout.tsx supplies <html>/
// <body> and Geist fonts) but never touches auth. auth.ts's PUBLIC_PATHS
// includes '/docs' so proxy.ts never redirects here to /login.
export default function DocsRootLayout({ children }: { children: ReactNode }) {
  // Null on a self-hosted install, which 404s /changelog. The gate lives in
  // the helper rather than here: documentation stays reachable on every
  // deployment, and only this one link is conditional. See the
  // marketing-surface-gate test, which asserts this file never mentions the
  // flag so a future refactor cannot quietly gate the whole docs tree.
  const changelogUrl = resolveChangelogUrl()

  return (
    <RootProvider
      search={{
        options: {
          api: '/docs/api/search',
        },
      }}
    >
      <DocsLayout
        tree={docsSource.pageTree}
        nav={{
          title: (
            <>
              <LogoMark size={28} alt="answerLoops" className="docs-logo-mark" />
              <span className="font-semibold">answerLoops</span>
              <span className="rounded-md bg-fd-accent px-1.5 py-0.5 text-xs font-medium text-fd-muted-foreground">
                Docs
              </span>
            </>
          ),
          // Absolute, not relative — this is the docs site's own logo/home
          // link, meant to take you to the marketing site, not reload the
          // docs intro page you may already be on (a relative '/docs/
          // introduction' does exactly that when clicked from within docs).
          url: 'https://answerloops.com',
        }}
        // The changelog sits at the foot of the sidebar, below the GitHub
        // button, not in the header: the header is for getting in. Fumadocs
        // renders the same footer in the mobile drawer.
        sidebar={{ footer: <DocsSidebarFooter changelogUrl={changelogUrl} /> }}
        links={[
          // Same entry points as the marketing header, so the docs are not a
          // dead end for someone who arrived from there. Absolute campaign
          // links in production, in-app routes in local/dev (nav-shared.ts).
          { type: 'button', text: SIGNIN_LABEL, url: SIGNIN_HREF },
          { type: 'button', text: START_LABEL, url: START_HREF },
          // The GitHub link, in the place Fumadocs' own githubUrl option puts it.
          // That option draws its icon as an unlabelled image inside the link;
          // this one hides the icon and lets the link's own label name it.
          {
            type: 'icon',
            text: 'GitHub',
            label: 'GitHub',
            icon: <GitHubIcon />,
            url: GITHUB_SOURCE_URL,
            external: true,
          },
        ]}
      >
        {/* The chat assistant, when SITE_CHAT_WIDGET_ID names one. It reads the
            id per request, which this layout already is (see `dynamic`). */}
        <SiteChatWidget />
        {children}
      </DocsLayout>
    </RootProvider>
  )
}
