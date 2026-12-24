import { auth } from '@/auth'
import { DEFAULT_ORG_ID } from '@/lib/db/schema'
import { planRequiredFor } from '@/lib/billing/entitlements'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { LockedFeature } from '@/components/billing/locked-feature'
import { getOrgAIConfig } from '@/lib/db/queries/ai-config'
import { getDeploymentMode } from '@/lib/billing/plans'
import { getPlatformModel } from '@/lib/ai/platform-models'
import SimulationClient from './simulation-client'

export const dynamic = 'force-dynamic'

export default async function SimulationPage() {
  const session = await auth()
  const orgId = session?.orgId ?? DEFAULT_ORG_ID

  if (!(await orgHasFeature(orgId, 'simulation'))) {
    return (
      <div className="dashboard-page max-w-6xl">
        <LockedFeature requiredPlan={planRequiredFor('simulation')} featureLabel="Simulation / dry-run mode" />
      </div>
    )
  }

  // The model picker only offers models that can actually run. Workspace
  // provider settings take precedence. Without workspace credentials, hosted
  // deployments use the included platform model; self-hosted deployments
  // use the operator's configured default provider and model.
  const cfg = await getOrgAIConfig(orgId).catch(() => null)
  const hasOrgKey = !!cfg?.chat_api_key || cfg?.chat_provider === 'openai-compatible'
  const deploymentMode = getDeploymentMode()
  const includedModel = !hasOrgKey && deploymentMode === 'cloud' ? getPlatformModel('chat') : null
  const selfHostedDefaultProvider = !hasOrgKey && deploymentMode === 'self-hosted'
    ? process.env.DEFAULT_CHAT_PROVIDER?.trim().toLowerCase() || 'openai'
    : null
  const selfHostedDefaultModel = !hasOrgKey && deploymentMode === 'self-hosted'
    ? process.env.DEFAULT_CHAT_MODEL?.trim() || null
    : null

  return (
    <SimulationClient
      configuredProvider={hasOrgKey ? cfg!.chat_provider : null}
      configuredModel={hasOrgKey ? cfg!.chat_model : null}
      includedModel={includedModel}
      selfHostedDefaultProvider={selfHostedDefaultProvider}
      selfHostedDefaultModel={selfHostedDefaultModel}
    />
  )
}
