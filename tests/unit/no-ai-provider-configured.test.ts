import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Roadmap item 11, revised for included platform AI usage: on managed cloud
// an org with no AI provider of its own never silently runs on the
// platform's key. It runs there only with a live subscription and included
// usage left (metered, see platform-ai-routing.test.ts); with no live
// subscription it gets NoAIProviderConfiguredError, on every surface,
// including simulation. Self-hosted deployments always may use the platform
// key (it is the self-hoster's own .env).

const { getOrgAIConfig, getBillingScope } = vi.hoisted(() => ({
  getOrgAIConfig: vi.fn(),
  getBillingScope: vi.fn(),
}))
vi.mock('@/lib/db/queries/ai-config', () => ({ getOrgAIConfig }))
vi.mock('@/lib/billing/platform-ai-budget', () => ({ getBillingScope, assertBudget: vi.fn() }))
vi.mock('@/lib/ai/embedding-pin', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/embedding-pin')>()),
  getPinnedModel: async () => null,
  ensurePin: async (_orgId: number, modelId: string) => modelId,
}))

async function models() {
  return import('@/lib/ai/models')
}

const SELF_HOSTED_ENV_VARS = [
  'DEFAULT_CHAT_PROVIDER',
  'DEFAULT_CHAT_MODEL',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GROQ_API_KEY',
  'MISTRAL_API_KEY',
] as const

function clearTestEnv() {
  delete process.env.DEPLOYMENT_MODE
  delete process.env.MOCK_EXTERNALS
  for (const key of SELF_HOSTED_ENV_VARS) {
    delete process.env[key]
  }
}

beforeEach(() => {
  getOrgAIConfig.mockReset()
  getBillingScope.mockReset().mockResolvedValue(null)
  clearTestEnv()
})

afterEach(() => {
  clearTestEnv()
})

describe('chatModel on managed cloud', () => {
  it('throws NoAIProviderConfiguredError when the org has no key and no live subscription', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel, NoAIProviderConfiguredError } = await models()

    await expect(chatModel('gpt-4o', 42)).rejects.toBeInstanceOf(NoAIProviderConfiguredError)
  })

  it('throws even when a config row exists but has no key and is not openai-compatible', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    getOrgAIConfig.mockResolvedValue({ chat_provider: 'openai', chat_api_key: null, chat_model: 'gpt-4o', chat_base_url: null })
    const { chatModel, NoAIProviderConfiguredError } = await models()

    await expect(chatModel('gpt-4o', 42)).rejects.toBeInstanceOf(NoAIProviderConfiguredError)
  })

  it('does not throw when the org has a configured key', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    getOrgAIConfig.mockResolvedValue({ chat_provider: 'anthropic', chat_api_key: 'org-key', chat_model: 'claude-sonnet-4-6', chat_base_url: null })
    const { chatModel } = await models()

    await expect(chatModel('gpt-4o', 42)).resolves.toBeTruthy()
    expect(getBillingScope).not.toHaveBeenCalled()
  })

  it('does not throw for an openai-compatible provider even with no explicit key (self-hosted proxy case)', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    getOrgAIConfig.mockResolvedValue({ chat_provider: 'openai-compatible', chat_api_key: null, chat_model: 'local-model', chat_base_url: 'http://localhost:11434' })
    const { chatModel } = await models()

    await expect(chatModel('gpt-4o', 42)).resolves.toBeTruthy()
  })

  it('a model simulation asks for does not get around it', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel, NoAIProviderConfiguredError } = await models()

    await expect(chatModel('claude-sonnet-4-6', 42)).rejects.toBeInstanceOf(NoAIProviderConfiguredError)
  })
})

describe('chatModel — self-hosted OpenAI environment fallback', () => {
  it('uses the self-hosted OpenAI environment key without billing when DEPLOYMENT_MODE is unset', async () => {
    process.env.OPENAI_API_KEY = 'self-hosted-openai-test-key'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel } = await models()

    await expect(chatModel('gpt-4o', 42)).resolves.toBeTruthy()
    expect(getBillingScope).not.toHaveBeenCalled()
  })
})

describe('chatModel — self-hosted provider environment configuration', () => {
  it('throws a clear error when the selected provider has no environment key', async () => {
    process.env.DEFAULT_CHAT_PROVIDER = 'anthropic'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel } = await models()

    await expect(chatModel('claude-sonnet-4-6', 42))
      .rejects.toMatchObject({
        name: 'NoAIProviderConfiguredError',
        message: expect.stringContaining('anthropic'),
      })
    expect(getBillingScope).not.toHaveBeenCalled()
  })

  it('rejects unsupported self-hosted default providers', async () => {
    process.env.DEFAULT_CHAT_PROVIDER = 'xai'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel } = await models()

    await expect(chatModel('grok-3', 42))
      .rejects.toMatchObject({
        name: 'NoAIProviderConfiguredError',
        message: expect.stringContaining('Supported providers'),
      })
    expect(getBillingScope).not.toHaveBeenCalled()
  })
  it.each([
    ['openai', 'OPENAI_API_KEY', 'gpt-4o'],
    ['anthropic', 'ANTHROPIC_API_KEY', 'claude-sonnet-4-6'],
    ['google', 'GOOGLE_GENERATIVE_AI_API_KEY', 'gemini-2.5-flash'],
    ['groq', 'GROQ_API_KEY', 'llama-3.3-70b-versatile'],
    ['mistral', 'MISTRAL_API_KEY', 'mistral-large-latest'],
  ] as const)('uses the %s provider and its environment key', async (provider, keyName, modelId) => {
    process.env.DEFAULT_CHAT_PROVIDER = provider
    process.env[keyName] = 'self-hosted-provider-test-key'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel } = await models()

    const model = await chatModel(modelId, 42)

    expect(model).toHaveProperty('modelId', modelId)
    expect(getBillingScope).not.toHaveBeenCalled()
  })
})

describe('chatModel — workspace configuration precedence', () => {
  it('uses the workspace provider, key, and model instead of server defaults', async () => {
    process.env.DEFAULT_CHAT_PROVIDER = 'anthropic'
    process.env.ANTHROPIC_API_KEY = 'server-anthropic-key'
    process.env.DEFAULT_CHAT_MODEL = 'server-default-model'
    getOrgAIConfig.mockResolvedValue({
      chat_provider: 'groq',
      chat_api_key: 'workspace-groq-key',
      chat_model: 'llama-3.3-70b-versatile',
      chat_base_url: null,
    })
    const { chatModel } = await models()

    const model = await chatModel('caller-model-id', 42)

    expect(model).toHaveProperty('modelId', 'llama-3.3-70b-versatile')
    expect(getBillingScope).not.toHaveBeenCalled()
  })
})

describe('chatModel — self-hosted default model configuration', () => {
  it('uses DEFAULT_CHAT_MODEL instead of the caller model ID', async () => {
    process.env.DEFAULT_CHAT_PROVIDER = 'anthropic'
    process.env.ANTHROPIC_API_KEY = 'self-hosted-anthropic-test-key'
    process.env.DEFAULT_CHAT_MODEL = 'claude-sonnet-4-6'
    getOrgAIConfig.mockResolvedValue(null)
    const { chatModel } = await models()

    const model = await chatModel('caller-model-id', 42)

    expect(model).toHaveProperty('modelId', 'claude-sonnet-4-6')
    expect(getBillingScope).not.toHaveBeenCalled()
  })
})
describe('chatModel — no orgId given (no org context at all)', () => {
  it('uses the default OpenAI model when no orgId is provided', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    const { chatModel } = await models()

    await expect(chatModel('gpt-4o')).resolves.toBeTruthy()
    expect(getOrgAIConfig).not.toHaveBeenCalled()
  })
})

describe('embeddingModel — same contract as chatModel', () => {
  it('throws NoAIProviderConfiguredError on cloud with no org config and no live subscription', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    getOrgAIConfig.mockResolvedValue(null)
    const { embeddingModel, NoAIProviderConfiguredError } = await models()

    await expect(embeddingModel('text-embedding-3-small', 42)).rejects.toBeInstanceOf(NoAIProviderConfiguredError)
  })

  it('does not throw on self-hosted with no org config', async () => {
    getOrgAIConfig.mockResolvedValue(null)
    const { embeddingModel } = await models()

    await expect(embeddingModel('text-embedding-3-small', 42)).resolves.toBeTruthy()
  })
})
