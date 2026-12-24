import { describe, it, expect, vi, afterEach } from 'vitest'
import nextConfig from '@/next.config'

type HeaderRule = { source: string; headers: { key: string; value: string }[] }

async function cspFor(match: (r: HeaderRule) => boolean): Promise<string | undefined> {
  const rules = (await nextConfig.headers?.()) as HeaderRule[]
  const rule = rules.find(match)
  return rule?.headers.find((h) => h.key.toLowerCase() === 'content-security-policy')?.value
}

const catchAll = (r: HeaderRule) =>
  r.headers.some((h) => h.key.toLowerCase() === 'x-frame-options')

function directives(csp: string): Map<string, string> {
  return new Map(
    csp.split(';').map((d) => {
      const [name, ...rest] = d.trim().split(/\s+/)
      return [name, rest.join(' ')] as [string, string]
    })
  )
}

describe('next.config: content security policy on ordinary routes', () => {
  it('restricts resources with default-src and script-src', async () => {
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.get('default-src')).toBe("'self'")
    expect(csp.get('script-src')).toContain("'self'")
  })

  it('keeps the existing frame-ancestors directive exactly', async () => {
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.get('frame-ancestors')).toBe("'none'")
  })

  it('allows Stripe origins that embedded Checkout needs', async () => {
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.get('script-src')).toContain('https://js.stripe.com')
    expect(csp.get('frame-src')).toContain('https://js.stripe.com')
    expect(csp.get('connect-src')).toContain('https://api.stripe.com')
  })

  it('lets a page open the chat assistant’s own panel, and nothing else, in a frame', async () => {
    // The assistant is an iframe onto /widget/<token> on the same origin. With
    // frame-src limited to Stripe the browser refuses to draw it, and the panel
    // opens blank. Same-origin frames are safe to allow because every page this
    // policy covers also forbids being framed at all.
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.get('frame-src')).toContain("'self'")
    expect(csp.get('frame-ancestors')).toBe("'none'")
    expect(csp.get('frame-src')).not.toMatch(/\*(?!\.js\.stripe\.com)|https:(?!\/\/)|\bdata:/)
  })

  it('allows video only from this origin and the marketing media host', async () => {
    // Marketing videos are served from the media host rather than public/.
    // Without this directive media falls back to default-src 'self' and the
    // browser refuses to load the video.
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.get('media-src')).toBe("'self' https://media.answerloops.com")
  })

  it('forbids plugins and base-tag injection', async () => {
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.get('object-src')).toBe("'none'")
    expect(csp.get('base-uri')).toBe("'self'")
  })

  it('does not set form-action, which would also block OAuth redirects after a form post', async () => {
    const csp = directives((await cspFor(catchAll))!)
    expect(csp.has('form-action')).toBe(false)
  })

  describe('per environment', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
      vi.resetModules()
    })

    async function catchAllCsp(env: string) {
      vi.stubEnv('NODE_ENV', env)
      vi.resetModules()
      const cfg = (await import('@/next.config')).default
      const rules = (await cfg.headers?.()) as HeaderRule[]
      return directives(
        rules.find(catchAll)!.headers.find((h) => h.key.toLowerCase() === 'content-security-policy')!.value
      )
    }

    it('does not allow eval or websockets in production', async () => {
      const csp = await catchAllCsp('production')
      expect(csp.get('script-src')).not.toContain('unsafe-eval')
      expect(csp.get('connect-src')).not.toContain('ws:')
    })

    it('allows eval and websockets only in development for hot reload', async () => {
      const csp = await catchAllCsp('development')
      expect(csp.get('script-src')).toContain("'unsafe-eval'")
      expect(csp.get('connect-src')).toContain('ws:')
    })
  })

  describe('Cloudflare Web Analytics', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
      vi.resetModules()
    })

    async function productionCsp(flag: string | undefined) {
      vi.stubEnv('NODE_ENV', 'production')
      if (flag === undefined) vi.stubEnv('CLOUDFLARE_WEB_ANALYTICS', '')
      else vi.stubEnv('CLOUDFLARE_WEB_ANALYTICS', flag)
      vi.resetModules()
      const cfg = (await import('@/next.config')).default
      const rules = (await cfg.headers?.()) as HeaderRule[]
      return directives(
        rules.find(catchAll)!.headers.find((h) => h.key.toLowerCase() === 'content-security-policy')!.value
      )
    }

    it('allows the beacon script and its report only when the flag is on', async () => {
      const csp = await productionCsp('true')
      expect(csp.get('script-src')).toContain('https://static.cloudflareinsights.com')
      expect(csp.get('connect-src')).toContain('https://cloudflareinsights.com')
    })

    it.each([undefined, 'false', 'TRUE', '1'])('keeps the stricter policy when the flag is %s', async (flag) => {
      const csp = await productionCsp(flag)
      expect(csp.get('script-src')).not.toContain('cloudflareinsights')
      expect(csp.get('connect-src')).not.toContain('cloudflareinsights')
    })

    it('still allows Stripe and nothing broader when the flag is on', async () => {
      const csp = await productionCsp('true')
      expect(csp.get('script-src')).toBe("'self' 'unsafe-inline' https://js.stripe.com https://*.js.stripe.com https://static.cloudflareinsights.com")
      expect(csp.get('connect-src')).toBe("'self' https://api.stripe.com https://cloudflareinsights.com")
    })
  })

  describe('website analytics', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
      vi.resetModules()
    })

    async function connectSrc(key: string, host: string) {
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', key)
      vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', host)
      vi.resetModules()
      const cfg = (await import('@/next.config')).default
      const rules = (await cfg.headers?.()) as HeaderRule[]
      return directives(
        rules.find(catchAll)!.headers.find((h) => h.key.toLowerCase() === 'content-security-policy')!.value
      ).get('connect-src')
    }

    it('allows the ingestion origin only when a key is set', async () => {
      expect(await connectSrc('', '')).not.toContain('posthog')
      expect(await connectSrc('phc_test', '')).toContain('https://us.i.posthog.com')
      expect(await connectSrc('phc_test', 'https://eu.i.posthog.com/')).toContain('https://eu.i.posthog.com')
    })
  })

  it('leaves the embeddable widget route without a CSP so customer sites can frame it', async () => {
    const csp = await cspFor((r) => r.source.startsWith('/widget/'))
    expect(csp).toBeUndefined()
  })
})
