// Marketing video and image files are served from a separate media host
// rather than from public/, so large binaries never enter the repository.
// The content security policy in next.config.ts allows this origin for
// media-src; change both together.
export const MARKETING_MEDIA_ORIGIN = 'https://media.answerloops.com'

export interface DemoVideoSource {
  /** The video file on the media host. */
  src: string
  /** Still frame shown before playback starts and when motion is reduced. */
  poster: string
  /** Text alternative describing what the video shows. */
  description: string
  /**
   * loop: a short silent clip that plays on its own and repeats, like a
   *   moving screenshot.
   * film: a longer piece with a beginning and an end. It waits for the
   *   reader to press play and always shows controls.
   */
  playback: 'loop' | 'film'
  /** A title and length for the page's VideoObject structured data. */
  name?: string
  /** ISO 8601 duration, e.g. PT58S. */
  duration?: string
  /** ISO date the file was first published on the media host. */
  uploadDate?: string
}

const DISCORD_DRAFT_DEMO: DemoVideoSource = {
  src: `${MARKETING_MEDIA_ORIGIN}/video/discord-draft-loop.mp4`,
  poster: `${MARKETING_MEDIA_ORIGIN}/video/discord-draft-loop-poster.png`,
  description:
    'An AI draft answer is written from the docs on a ticket, a teammate clicks Approve, and the answer is posted in the Discord thread.',
  playback: 'loop',
  name: 'Approving an AI draft answer for a Discord thread',
  duration: 'PT9.5S',
  uploadDate: '2026-12-11',
}

const THREE_AM_FILM: DemoVideoSource = {
  src: `${MARKETING_MEDIA_ORIGIN}/video/three-am.mp4`,
  poster: `${MARKETING_MEDIA_ORIGIN}/video/three-am-poster.png`,
  description:
    'At 3:00 AM a member asks in a Discord help channel why deploys fail with a 401 error. One AI agent finds two articles in the knowledge base and drafts an answer, a second AI agent checks each claim against those articles and scores it 92%, and the answer is posted in the thread at 3:01 AM. In the morning the team sees what was answered overnight, or approves each held answer first.',
  playback: 'film',
  name: 'Answering a community question at 3 AM',
  duration: 'PT58S',
  uploadDate: '2026-12-12',
}

// The docs cut of the same film: it opens as a walkthrough ("How a question
// gets answered") and ends on connecting a channel instead of a trial button.
const THREE_AM_DOCS_FILM: DemoVideoSource = {
  ...THREE_AM_FILM,
  src: `${MARKETING_MEDIA_ORIGIN}/video/three-am-docs.mp4`,
  poster: `${MARKETING_MEDIA_ORIGIN}/video/three-am-docs-poster.png`,
  name: 'How answerLoops answers a community question',
  uploadDate: '2026-12-13',
}

// The cloud setup clicked through on real screens, for the cloud quickstart.
const CLOUD_QUICKSTART_FILM: DemoVideoSource = {
  src: `${MARKETING_MEDIA_ORIGIN}/video/cloud-quickstart.mp4`,
  poster: `${MARKETING_MEDIA_ORIGIN}/video/cloud-quickstart-poster.png`,
  description:
    'The four setup steps appear: Workspace, Connect, Seed KB and Go live. A pointer adds answerLoops to a Discord server, ticks the #support channel and connects it, then pastes a Notion access token and connects the team wiki as the knowledge base. A member asks whether RoverKit runs on macOS, and a notification says the answer is ready to send at 92% confidence. Opening it shows the ticket with an AI draft answer written from the docs. The pointer clicks Approve and the answer is posted to Discord.',
  playback: 'film',
  name: 'Cloud quickstart: from sign-in to your first answer',
  duration: 'PT45.4S',
  uploadDate: '2026-12-13',
}

// Every connected channel answering from the same knowledge base: a Discord
// answer is saved, then reused in Slack, GitHub and AI Chat on a website.
const ONE_KNOWLEDGE_BASE_FILM: DemoVideoSource = {
  src: `${MARKETING_MEDIA_ORIGIN}/video/one-knowledge-base.mp4`,
  poster: `${MARKETING_MEDIA_ORIGIN}/video/one-knowledge-base-poster.png`,
  description:
    'Discord, Slack, GitHub and a website chat all connect to one knowledge base. A member asks in Discord why their lidar reads 0 after a firmware update, and a team member answers in the thread. The team saves that answer to the knowledge base from the resolved ticket. The same question then arrives in Slack, where a teammate approves the drafted answer, in a GitHub issue, where answerLoops replies, and in the AI Chat window on a docs site, where a visitor opens the chat, asks, and gets the same answer. Each reply is marked as a saved answer from Discord. The knowledge base holds saved team answers alongside synced GitHub docs and imported pages, and checks the GitHub repository for changes so it stays up to date.',
  playback: 'film',
  name: 'One knowledge base for every channel',
  duration: 'PT38S',
  uploadDate: '2026-12-16',
}

/** Demos by name, so MDX pages can embed one with <DemoVideo demo="..." />. */
export const DEMO_VIDEOS = {
  'discord-draft': DISCORD_DRAFT_DEMO,
  'three-am': THREE_AM_FILM,
  'three-am-docs': THREE_AM_DOCS_FILM,
  'cloud-quickstart': CLOUD_QUICKSTART_FILM,
  'one-knowledge-base': ONE_KNOWLEDGE_BASE_FILM,
} satisfies Record<string, DemoVideoSource>

export type DemoVideoName = keyof typeof DEMO_VIDEOS

export function isDemoVideoName(name: string): name is DemoVideoName {
  return Object.prototype.hasOwnProperty.call(DEMO_VIDEOS, name)
}

/**
 * Looks up the films a page lists by name. An unknown name throws rather
 * than being skipped, so a typo in a page's frontmatter fails the build
 * instead of silently dropping the video from structured data and the sitemap.
 */
export function demoVideosByName(names: readonly string[] = []): DemoVideoSource[] {
  return names.map((name) => {
    if (!isDemoVideoName(name)) throw new Error(`Unknown demo video "${name}". Add it to DEMO_VIDEOS in lib/marketing/media.ts.`)
    return DEMO_VIDEOS[name]
  })
}

/** An ISO 8601 duration such as PT38S or PT1M5.5S, in whole seconds (rounded up). */
export function durationSeconds(iso: string): number {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso)
  if (!match || iso === 'PT') throw new Error(`Not an ISO 8601 duration: "${iso}"`)
  const [, h = '0', m = '0', sec = '0'] = match
  return Math.ceil(Number(h) * 3600 + Number(m) * 60 + Number(sec))
}

/**
 * A schema.org VideoObject for a film shown on a page, so search engines can
 * list the page as a video result. `pageUrl` is the absolute page URL; the
 * node's @id is `${pageUrl}#video-<n>` for the nth film on the page.
 */
export function videoObjectJsonLd(
  video: DemoVideoSource,
  { id, fallbackName, fallbackDate, isPartOf }: { id: string; fallbackName: string; fallbackDate?: string; isPartOf: string },
) {
  return {
    '@type': 'VideoObject',
    '@id': id,
    name: video.name ?? fallbackName,
    description: video.description,
    thumbnailUrl: video.poster,
    contentUrl: video.src,
    ...(video.uploadDate ?? fallbackDate ? { uploadDate: video.uploadDate ?? fallbackDate } : {}),
    ...(video.duration ? { duration: video.duration } : {}),
    isPartOf: { '@id': isPartOf },
  }
}

/** The same film as a video sitemap entry (Next.js MetadataRoute.Sitemap `videos`). */
export function videoSitemapEntry(video: DemoVideoSource, fallbackTitle: string) {
  return {
    title: video.name ?? fallbackTitle,
    description: video.description,
    thumbnail_loc: video.poster,
    content_loc: video.src,
    ...(video.duration ? { duration: durationSeconds(video.duration) } : {}),
    ...(video.uploadDate ? { publication_date: video.uploadDate } : {}),
    family_friendly: 'yes' as const,
  }
}
