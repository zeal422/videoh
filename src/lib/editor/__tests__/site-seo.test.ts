import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import nextConfig from '../../../../next.config'
import sitemap from '@/app/sitemap'
import {
  CONTACT_EMAIL,
  FAQ_ITEMS,
  GITHUB_URL,
  HOME_TITLE,
  INDEXABLE_ROUTES,
  LAST_CONTENT_UPDATE,
  LICENSE_URL,
  ROOT_METADATA,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
  canonicalUrl,
  faqJsonLd,
  pageMetadata,
  softwareApplicationJsonLd,
} from '@/lib/seo'

const ROOT = resolve(__dirname, '..', '..', '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/**
 * SEO locks: the root metadata is a single exported object, each non-root page
 * gets its own canonical and Open Graph URL, the sitemap lists only the five
 * indexable routes, the verification file is byte-exact, and preview
 * deployments are the only ones with X-Robots-Tag.
 */
describe('site metadata', () => {
  it('exports the exact root metadata', () => {
    expect(SITE_URL).toBe('https://videoh.vercel.app')
    expect(SITE_NAME).toBe('videoh')
    expect(SITE_TITLE).toBe('videoh, open-source video editing in your browser')
    expect(SITE_DESCRIPTION).toBe(
      'A powerful, open-source video editor that works entirely in your browser. Multi-track timeline, on-device auto captions, MP4 export. No uploads, no account.',
    )
    expect(CONTACT_EMAIL).toBe('vectormediagr@gmail.com')
    expect(GITHUB_URL).toBe('https://github.com/zeal422/videoh')
    expect(LICENSE_URL).toBe('https://github.com/zeal422/videoh/blob/main/LICENSE')
    expect(LAST_CONTENT_UPDATE).toBe('2026-12-04')
    expect(HOME_TITLE).toEqual({ absolute: SITE_TITLE })
    expect(ROOT_METADATA.metadataBase).toEqual(new URL(SITE_URL))
    expect(ROOT_METADATA.title).toEqual({
      default: SITE_TITLE,
      template: '%s | videoh',
    })
    expect(ROOT_METADATA.description).toBe(SITE_DESCRIPTION)
    expect(ROOT_METADATA.applicationName).toBe(SITE_NAME)
    expect(ROOT_METADATA.authors).toEqual([{ name: 'VectorMedia', url: GITHUB_URL }])
    expect(ROOT_METADATA.creator).toBe('VectorMedia')
    expect(ROOT_METADATA.robots).toEqual({ index: true, follow: true })
    expect(ROOT_METADATA.openGraph).toMatchObject({
      type: 'website',
      siteName: SITE_NAME,
      locale: 'en_US',
      url: SITE_URL,
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      images: [
        {
          url: '/opengraph-image',
          width: 1200,
          height: 630,
          alt: SITE_TITLE,
        },
      ],
    })
    expect(ROOT_METADATA.twitter).toMatchObject({
      card: 'summary_large_image',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      images: ['/opengraph-image'],
    })
    expect(ROOT_METADATA.icons).toEqual({ icon: '/icon.svg' })
  })

  it('builds page metadata with the page canonical and its own Open Graph URL', () => {
    const about = pageMetadata({ title: 'About', path: '/about' })
    expect(about.title).toBe('About')
    expect(about.description).toBe(SITE_DESCRIPTION)
    expect(about.alternates).toEqual({ canonical: '/about' })
    expect(about.openGraph).toMatchObject({
      type: 'website',
      siteName: SITE_NAME,
      locale: 'en_US',
      url: 'https://videoh.vercel.app/about',
      title: 'About',
      description: SITE_DESCRIPTION,
    })
    expect(about.twitter).toMatchObject({
      card: 'summary_large_image',
      title: 'About',
      description: SITE_DESCRIPTION,
    })
  })

  it('keeps the home title absolute and the social title exact', () => {
    const home = pageMetadata({
      title: HOME_TITLE,
      path: '/',
      openGraphTitle: SITE_TITLE,
    })
    expect(home.title).toEqual(HOME_TITLE)
    expect(home.openGraph).toMatchObject({ url: 'https://videoh.vercel.app/', title: SITE_TITLE })
  })

  it('falls back to the site title when an object title has no openGraphTitle', () => {
    const meta = pageMetadata({ title: HOME_TITLE, path: '/' })
    expect(meta.openGraph).toMatchObject({ title: SITE_TITLE })
    expect(meta.twitter).toMatchObject({ title: SITE_TITLE })
  })

  it('supports the editor robots directive without changing the root social fields', () => {
    const editor = pageMetadata({
      title: 'Editor',
      path: '/editor',
      robots: { index: false, follow: true },
    })
    expect(editor.robots).toEqual({ index: false, follow: true })
    expect(editor.openGraph).toMatchObject({
      siteName: SITE_NAME,
      type: 'website',
      locale: 'en_US',
      url: 'https://videoh.vercel.app/editor',
    })
  })

  it('lists only the five indexable routes with their metadata', () => {
    expect(INDEXABLE_ROUTES.map((route) => route.path)).toEqual([
      '/',
      '/about',
      '/privacy',
      '/terms',
      '/contact',
    ])
    // Each route carries the date its page renders: the legal pages are
    // October 25, privacy is November 16, and only the home page has no
    // rendered date (the site-wide content update).
    expect(
      Object.fromEntries(INDEXABLE_ROUTES.map((route) => [route.path, route.lastModified])),
    ).toEqual({
      '/': LAST_CONTENT_UPDATE,
      '/about': '2026-10-25',
      '/privacy': '2026-12-02',
      '/terms': '2026-10-25',
      '/contact': '2026-10-25',
    })
    for (const route of INDEXABLE_ROUTES) {
      expect(route.priority).toBeGreaterThan(0)
      expect(route.changeFrequency).toMatch(/^(weekly|monthly|yearly)$/)
    }
    expect(INDEXABLE_ROUTES.map((route) => route.path as string)).not.toContain('/editor')
  })

  it('keeps the sitemap dates in step with the rendered page copy', () => {
    expect(read('src/app/(site)/about/page.tsx')).toContain('lastUpdated="October 25, 2026"')
    expect(read('src/app/(site)/terms/page.tsx')).toContain('lastUpdated="October 25, 2026"')
    expect(read('src/app/(site)/contact/page.tsx')).toContain('lastUpdated="October 25, 2026"')
    expect(read('src/app/(site)/privacy/page.tsx')).toContain('lastUpdated="December 2, 2026"')
  })

  it('canonicalizes paths with the production origin', () => {
    expect(canonicalUrl('/')).toBe('https://videoh.vercel.app/')
    expect(canonicalUrl('/about')).toBe('https://videoh.vercel.app/about')
    expect(canonicalUrl('/editor')).toBe('https://videoh.vercel.app/editor')
  })

  it('exports the exact FAQ used by the hero and JSON-LD', () => {
    expect(FAQ_ITEMS).toEqual([
      {
        question: 'Is videoh free?',
        answer: 'Yes. videoh is free to use and MIT licensed.',
      },
      {
        question: 'Does videoh upload my videos?',
        answer:
          'No. Media is processed in your browser and is not uploaded to a videoh server. Caption generation downloads the speech model from Hugging Face once and caches it in your browser; your audio never leaves the device.',
      },
      {
        question: 'Can I add captions?',
        answer:
          "Yes. Generate Captions transcribes your video's audio on your device in 12 languages and adds editable, timed cues. You can also import SRT, download SRT or VTT, and burn captions into the MP4. The first run downloads about 107 MB of model and runtime files and caches them in your browser; your audio never leaves the device.",
      },
      {
        question: 'Does videoh track me?',
        answer:
          'The editor processes media locally. The public site uses optional, privacy-friendly GoatCounter analytics for page views and export events, with no media or account data.',
      },
      {
        question: 'What can I export?',
        answer: 'MP4 with H.264 video and AAC or Opus audio.',
      },
      {
        question: 'Which browsers work?',
        answer:
          'The full editor and export need a current Chromium, Edge, Firefox 130+, or Safari 26+. Playback may work in older browsers.',
      },
    ])
  })

  it('serializes both JSON-LD types', () => {
    const app = JSON.stringify(softwareApplicationJsonLd())
    const faq = JSON.stringify(faqJsonLd())
    expect(app).toContain('"@type":"SoftwareApplication"')
    expect(app).toContain(`"name":"${SITE_NAME}"`)
    expect(faq).toContain('"@type":"FAQPage"')
    expect(faq).toContain('"@type":"Question"')
    expect(faq).toContain('"@type":"Answer"')
  })
})

describe('site files', () => {
  it('renders the sitemap from the indexable routes only', () => {
    const entries = sitemap()
    expect(entries.map((entry) => entry.url)).toEqual([
      'https://videoh.vercel.app/',
      'https://videoh.vercel.app/about',
      'https://videoh.vercel.app/privacy',
      'https://videoh.vercel.app/terms',
      'https://videoh.vercel.app/contact',
    ])
    expect(entries.some((entry) => entry.url.endsWith('/editor'))).toBe(false)
    expect(entries[0].priority).toBe(1)
  })

  it('ships the crawler policy and the byte-exact verification file', () => {
    expect(read('public/robots.txt')).toBe(
      'User-agent: *\nAllow: /\nSitemap: https://videoh.vercel.app/sitemap.xml\n',
    )
    expect(read('public/google80671fa4533bcad3.html')).toBe(
      'google-site-verification: google80671fa4533bcad3.html',
    )
  })

  it('declares the social image size and alt text', () => {
    const source = read('src/app/opengraph-image.tsx')
    expect(source).toContain('width: 1200')
    expect(source).toContain('height: 630')
    expect(source).toContain("alt = 'videoh, open-source video editing in your browser'")
  })

  it('mounts the page-view beacon on the site layout and no third-party script in the root', () => {
    const layout = read('src/app/layout.tsx')
    expect(layout).toContain("import { ROOT_METADATA } from '@/lib/seo'")
    expect(layout).toContain('export const metadata = ROOT_METADATA')
    expect(layout).not.toContain('GoatCounter')
    expect(layout).not.toContain('gc.zgo.at')
    expect(layout).not.toContain('Web Video Editor')

    const siteLayout = read('src/app/(site)/layout.tsx')
    expect(siteLayout).toContain(
      "import { PageViewBeacon } from '@/components/site/PageViewBeacon'",
    )
    expect(siteLayout).toContain('<PageViewBeacon />')
  })
})

const SAFE_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
]

const FULL_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: data:",
  "font-src 'self'",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: https://huggingface.co https://*.cdn.hf.co",
  "frame-src 'none'",
  "manifest-src 'self'",
].join('; ')

const NARROW_POLICY = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"

async function headerEntries() {
  const rules = await nextConfig.headers?.()
  return rules?.[0]?.headers ?? []
}

async function headerMap(): Promise<Map<string, string>> {
  return new Map((await headerEntries()).map(({ key, value }) => [key, value]))
}

describe('security headers', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('enforces the safe headers in every environment', async () => {
    for (const nodeEnv of ['development', 'test', 'production', '']) {
      vi.stubEnv('NODE_ENV', nodeEnv)
      const entries = await headerEntries()
      const headers = new Map(entries.map(({ key, value }) => [key, value]))
      for (const { key, value } of SAFE_HEADERS) expect(headers.get(key)).toBe(value)
      expect(headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
      const names = entries.map(({ key }) => key.toLowerCase())
      expect(new Set(names).size).toBe(names.length)
      expect(
        entries.filter(({ key }) => key.toLowerCase() === 'content-security-policy'),
      ).toHaveLength(1)
      expect(
        entries.filter(({ key }) => key.toLowerCase() === 'content-security-policy-report-only'),
      ).toHaveLength(0)
    }
    expect(nextConfig.poweredByHeader).toBe(false)
  })

  it('adds X-Robots-Tag only for preview deployments', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    vi.stubEnv('NODE_ENV', 'production')
    const preview = await headerMap()
    expect(preview.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(preview.get('Content-Security-Policy')).toBe(FULL_POLICY)
    expect(preview.has('Content-Security-Policy-Report-Only')).toBe(false)

    for (const env of ['production', 'development', '']) {
      vi.stubEnv('VERCEL_ENV', env)
      expect((await headerMap()).has('X-Robots-Tag')).toBe(false)
    }
  })

  it('enforces the full policy in production and the narrow policy elsewhere', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NODE_ENV', 'production')
    const production = await headerMap()
    expect(production.get('Content-Security-Policy')).toBe(FULL_POLICY)
    expect(production.has('Content-Security-Policy-Report-Only')).toBe(false)

    for (const nodeEnv of ['development', 'test', '']) {
      vi.stubEnv('NODE_ENV', nodeEnv)
      const headers = await headerMap()
      expect(headers.get('Content-Security-Policy')).toBe(NARROW_POLICY)
      expect(headers.has('Content-Security-Policy-Report-Only')).toBe(false)
    }
  })

  it('allows only the caption model origins and wasm compilation', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NODE_ENV', 'production')
    const policy = (await headerMap()).get('Content-Security-Policy') ?? ''
    expect(policy).toContain("'wasm-unsafe-eval'")
    expect(policy).toContain('https://huggingface.co')
    expect(policy).toContain('https://*.cdn.hf.co')
    const connectSrc = policy.slice(policy.indexOf('connect-src'), policy.indexOf('frame-src'))
    expect(connectSrc).not.toContain('jsdelivr')
    const scriptSrc = policy.slice(policy.indexOf('script-src'), policy.indexOf('style-src'))
    expect(scriptSrc).not.toContain('huggingface')
  })

  it('adds the configured GoatCounter origin to connect-src only', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_GOATCOUNTER_URL', 'https://videoh.goatcounter.com/count')
    const policy = (await headerMap()).get('Content-Security-Policy') ?? ''
    expect(policy).toMatch(/connect-src[^;]*https:\/\/videoh\.goatcounter\.com/)
    expect(policy).not.toContain('gc.zgo.at')
    const scriptSrc = policy.slice(policy.indexOf('script-src'), policy.indexOf('style-src'))
    expect(scriptSrc).not.toContain('goatcounter')
  })
})
