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

/** Demos by name, so MDX pages can embed one with <DemoVideo demo="..." />. */
export const DEMO_VIDEOS = {
  'discord-draft': DISCORD_DRAFT_DEMO,
  'three-am': THREE_AM_FILM,
  'three-am-docs': THREE_AM_DOCS_FILM,
  'cloud-quickstart': CLOUD_QUICKSTART_FILM,
} satisfies Record<string, DemoVideoSource>

export type DemoVideoName = keyof typeof DEMO_VIDEOS
