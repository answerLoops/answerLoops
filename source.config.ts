import { defineDocs, defineConfig } from 'fumadocs-mdx/config'
import { pageSchema } from 'fumadocs-core/source/schema'
import { z } from 'zod'

// Single collection backing the whole docs/ tree — mirrors the old
// docs/docs.json nav (one flat page collection + meta.json per folder
// for group ordering, same shape Mintlify used).
export const docs = defineDocs({
  dir: 'content/docs',
  docs: {
    schema: pageSchema.extend({
      // Optional title for the browser tab and search results only. `title`
      // stays the short label used for the H1 and the sidebar ("Discourse");
      // this lets a page carry the longer phrase people search for ("Discourse
      // API and webhook integration") without crowding the navigation.
      metaTitle: z.string().optional(),
      // Questions readers search for about this page's topic, answered in
      // plain text. app/docs/[...slug]/page.tsx renders them as a "Common
      // questions" section after the page body and emits the same list as a
      // FAQPage node in the page's JSON-LD, so the visible answer and the
      // structured one are always the same words. Same shape as the blog's.
      faq: z
        .array(z.object({ question: z.string().min(1), answer: z.string().min(1) }))
        .optional(),
      // Names of the films from lib/marketing/media.ts that the page embeds
      // with <DemoVideo>, in page order. Each becomes a VideoObject in the
      // page's JSON-LD and a video entry in the sitemap. A test checks this
      // list against the page's <DemoVideo> tags so the two never drift.
      videos: z.array(z.string()).optional(),
    }),
  },
})

// SEO/marketing blog. Flat under content/blog/ — every post, whatever its
// topic (thought leadership, an integration writeup, a comparison), gets a
// URL directly under /blog/<slug> rather than a topic-prefixed path, and
// `category` groups posts on the index page instead of the URL. Rendered
// through the marketing site's own layout (MarketingPage/PageHero), not
// fumadocs-ui's docs shell — see app/blog/[slug]/page.tsx.
export const blog = defineDocs({
  dir: 'content/blog',
  docs: {
    schema: pageSchema.extend({
      // pageSchema leaves `description` optional (fine for a docs page); a
      // blog post always needs one for its meta tag and JSON-LD.
      description: z.string(),
      // Sub-title shown under the H1, distinct from `description` (meta tag).
      subtitle: z.string(),
      // A short, direct-answer paragraph rendered in its own box right after
      // the header — written to be liftable by Google's featured snippets /
      // AI Overviews, not just the human-readable lede.
      overview: z.string(),
      author: z.string(),
      // ISO date strings, not z.date() — MDX frontmatter is YAML text, and a
      // bare `2026-09-10` parses as UTC midnight; keeping it a string and
      // formatting explicitly (see lib/blog/format.ts) avoids the timezone
      // shift a Date round-trip would introduce.
      datePublished: z.string(),
      dateModified: z.string().optional(),
      // Free string, not a hardcoded enum: a new content category (a new
      // integration, a new comparison target) should never need a code
      // change here, only a new post.
      category: z.string(),
      // Optional: supply a real image, or omit it and let
      // app/blog/[slug]/opengraph-image.tsx generate one from title+category.
      coverImage: z.string().optional(),
      coverImageAlt: z.string().optional(),
      // Absolute URL. Set only when this post's canonical version lives
      // elsewhere — content syndicated from (or to) another site, or a
      // near-duplicate of another post of ours that should defer to it.
      // Omitted, a post canonicalizes to itself (the default every other
      // page on the site gets from publicPageMetadata).
      canonicalUrl: z.string().url().optional(),
      draft: z.boolean().optional(),
      // Free-form topic tags, finer-grained than `category` — drives the
      // "Related articles" matching in lib/blog/posts.ts (shared tags, not
      // just same category). Keep these consistent across posts covering the
      // same theme (e.g. "confidence-review", "knowledge-base") so the
      // overlap actually finds related posts instead of each post minting
      // its own one-off tag.
      tags: z.array(z.string()).optional(),
      // Docs pages this post is about, as site paths ("/docs/integrations/
      // slack"), most important first. Drives the cross-links in both
      // directions (lib/blog/crosslinks.ts): the first entry is the "Set it
      // up" box at the top of the post and every entry is listed under "In the
      // docs" at its end, and each listed docs page shows this post under
      // "From the blog". Required so a new post can't ship without a path
      // into the docs; a test checks every entry resolves to a real page.
      docs: z.array(z.string().regex(/^\/docs(\/[a-z0-9-]+)*$/)).min(1),
      // Name of a film from lib/marketing/media.ts that the post embeds with
      // <DemoVideo>. Adds a VideoObject to the post's JSON-LD so the film can
      // appear as a video result.
      video: z.string().optional(),
      // Questions readers search for, answered in plain text. Rendered as a
      // "Common questions" section at the end of the post and emitted as a
      // FAQPage node in the post's JSON-LD, so the visible answer and the
      // structured one are always the same words.
      faq: z
        .array(z.object({ question: z.string().min(1), answer: z.string().min(1) }))
        .optional(),
    }),
  },
})

// Release notes, one plain-markdown file per GitHub release under
// content/changelog/. Never hand-edited: `pnpm changelog:sync`
// (scripts/sync-changelog.mjs) regenerates every file from the GitHub release,
// so the /changelog page is always a mirror of the releases page. Rendered by
// app/changelog/page.tsx on the marketing layout, not a docs shell.
export const changelog = defineDocs({
  dir: 'content/changelog',
  docs: {
    schema: pageSchema.extend({
      // Git tag, e.g. "v0.6.6". `title` is the release name, which is usually
      // the same string but is whatever the release author typed on GitHub.
      tag: z.string(),
      // Full ISO timestamp of when the release was published on GitHub; the
      // page orders by it, newest first, exactly like the releases page.
      datePublished: z.string(),
      // The release's own page on GitHub.
      url: z.string().url(),
      prerelease: z.boolean(),
      // First paragraph of the notes as plain text, for the page's meta
      // description and structured data.
      summary: z.string(),
    }),
  },
})

export default defineConfig({
  mdxOptions: {
    // Mintlify's `<Note>` etc. compiled fine without extra remark/rehype
    // plugins; the Fumadocs equivalents (Callout, Cards, Tabs, Steps) are
    // plain React components registered in mdx-components.tsx, so no extra
    // MDX processing config is required beyond the defaults.
  },
})
