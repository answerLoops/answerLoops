// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { IntegrationsMap } from '@/components/docs/integrations-map'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'

afterEach(cleanup)

it('links every marketed channel and separates providers from knowledge sources', () => {
  render(<IntegrationsMap />)

  const channels = within(screen.getByRole('region', { name: 'Channels' }))
  expect(channels.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(
    MARKETED_CHANNELS.map(({ href }) => href),
  )

  const providers = within(screen.getByRole('region', { name: 'AI providers' }))
  expect(providers.getByRole('link', { name: 'OpenAI' }).getAttribute('href')).toBe('/docs/integrations/openai')
  expect(providers.getByRole('link', { name: 'Ollama' }).getAttribute('href')).toBe('/docs/integrations/ollama')

  const knowledge = within(screen.getByRole('region', { name: 'Knowledge sources' }))
  expect(knowledge.getByRole('link', { name: 'GitHub' }).getAttribute('href')).toBe('/docs/integrations/github')
  expect(knowledge.getByRole('link', { name: 'Notion' }).getAttribute('href')).toBe('/docs/integrations/notion')
})
