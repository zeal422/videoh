import { LegalPage } from '@/components/site/LegalPage'
import { AnalyticsToggle } from '@/components/site/AnalyticsToggle'
import { CONTACT_EMAIL, GITHUB_URL, pageMetadata } from '@/lib/seo'

export const metadata = pageMetadata({
  title: 'Privacy',
  path: '/privacy',
})

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy"
      intro="This page describes what videoh stores in your browser and what leaves your device. It is written to match how the app works, not to claim legal sufficiency."
      lastUpdated="December 2, 2026"
    >
      <h2>Your media stays local</h2>
      <p>
        videoh does not upload your video, audio, images, captions, or project files. Local media is
        read in the browser through object URLs and processed with canvas, Web Audio, and WebCodecs.
        When you close the tab, the browser releases those object URLs.
      </p>

      <h2>On-device captions</h2>
      <p>
        Generate Captions runs an on-device Whisper speech-to-text file. The first time you choose
        captions, the app downloads about 80 MB of model files from Hugging Face, which receives the
        standard request data any host receives, such as IP address, user agent, request path, and
        timestamp, and serves about 27 MB of runtime from its own origin. The total is about 107 MB.
        Your audio is never sent. The model files are stored in your browser cache, not installed as
        an app, and later runs use them without another download. The Captions dialog has a Remove
        speech-to-text button that deletes them; clearing site data does too.
      </p>

      <h2>What the browser stores</h2>
      <p>videoh uses browser storage for the editor, not for a server-side profile:</p>
      <ul>
        <li>
          Autosave keeps the current project in a localStorage slot shared by open editor tabs. A
          small IndexedDB database (<code>web-video-editor-autosave</code>) coordinates those tabs.
        </li>
        <li>
          Stored project media and fonts live in the browser&apos;s origin-private file system
          (OPFS), keyed by content hash, so a project can reopen, relink, and export without the
          original file.
        </li>
        <li>
          The template library is an IndexedDB database (<code>videoh-template-library</code>)
          containing templates you save.
        </li>
        <li>
          About 80 MB of speech-to-text model files are stored in the browser Cache API. The about
          27 MB ONNX runtime is served from the app origin and cached by the browser&apos;s HTTP
          cache. Remove speech-to-text deletes the model cache; the runtime is app code, not user
          data. Neither contains your audio or project.
        </li>
        <li>
          Install and recovery records in localStorage remember completed bundle imports, pending
          installs, and whether install history was lost, so a crashed import cannot delete media
          another copy still needs.
        </li>
        <li>Appearance and workspace preferences remember your palette and panel layout.</li>
        <li>
          A first-export marker remembers that this browser profile has already produced a
          successful export. Clearing site data resets it.
        </li>
        <li>
          A release-notes marker remembers the last version whose notes were shown, so the
          What&apos;s New dialog does not open on every visit. Clearing site data resets it.
        </li>
        <li>Project files you download remain wherever you save them.</li>
      </ul>
      <p>
        You can clear this data through your browser settings. Clearing site data removes the
        browser-stored data listed above, including the autosave, stored media and fonts, the
        template library, preferences, install records, and the first-export and release-notes
        markers. It does not delete project files you downloaded.
      </p>

      <h2>Analytics</h2>
      <p>
        videoh uses GoatCounter, a cookieless analytics service, to count page views and a small set
        of custom events: editor opens, source clicks, contact email clicks, first exports, and
        successful exports. These events help show whether the editor is useful. They are not used
        for advertising, and videoh does not run advertising pixels or a cookie banner.
      </p>
      <p>
        GoatCounter receives the page path, the event name, the referring page, the page title, the
        screen width, a browser bot flag, the query string, and a random request id. It does not
        receive your media or project contents. Ad blockers can prevent these requests, so the
        numbers are a lower bound.
      </p>
      <div id="analytics-settings" className="flex flex-col gap-3">
        <p>
          Analytics are optional. Use the footer control, or open <code>#toggle-goatcounter</code>{' '}
          on this page, to opt out. The preference is stored in your browser as{' '}
          <code>localStorage.skipgc</code>; while it is set to <code>t</code>, the app sends no page
          views, click events, export events, or first-export marker.
        </p>
        <AnalyticsToggle />
      </div>

      <h2>Hosting</h2>
      <p>
        The site is hosted on Vercel. Vercel processes standard request logs, such as IP address,
        user agent, request path, and timestamp, to serve the app, keep it available, and protect it
        from abuse. videoh does not add a separate server-side database or user profile.
      </p>

      <h2>Contact</h2>
      <p>
        Privacy questions can go to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. The
        source is public on{' '}
        <a href={GITHUB_URL} target="_blank" rel="noreferrer">
          GitHub
        </a>
        .
      </p>
    </LegalPage>
  )
}
