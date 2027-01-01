import { auth } from '@/auth'
import { getOrg } from '@/lib/db/queries/orgs'
import { DEFAULT_ORG_ID } from '@/lib/db/schema'
import { TrackOnMount } from '@/components/analytics/track-on-mount'
import { logger } from '@/lib/logger'
import { getSetupChannels } from '@/lib/onboarding/setup-channels'
import { NO_SETUP_CHANNELS } from '@/lib/onboarding/setup-state'
import OnboardingWizard from './wizard'

export default async function OnboardingPage() {
  const session = await auth()
  const orgId = session?.orgId ?? DEFAULT_ORG_ID
  const [org, savedChannels] = await Promise.all([
    getOrg(orgId),
    // Setup works without this, it just can't show what is connected already.
    getSetupChannels(orgId).catch((err) => {
      logger.error('could not load connected channels for setup', { module: 'onboarding', orgId, error: err })
      return NO_SETUP_CHANNELS
    }),
  ])
  const initialName = org?.name && org.name !== 'My Workspace' ? org.name : 'My Workspace'

  return (
    <>
      {/* Only new workspaces reach onboarding, so this marks a finished sign-up. */}
      <TrackOnMount event="signed_up" />
      <OnboardingWizard initialName={initialName} savedChannels={savedChannels} />
    </>
  )
}
