import { defineConfig } from 'vitest/config'
import { resolve } from 'path'

/**
 * Unit tests run in a plain Node environment — the state core (commands, store,
 * snap, serialization, transition math) is deliberately pure so it can be tested
 * without a browser.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  test: {
    environment: 'node',
    // Pinned, not the framework default: mock history must not leak
    // between tests in one file (the render suite asserts absence).
    clearMocks: true,
    // React component tests opt into jsdom with a per-file
    // `// @vitest-environment jsdom` comment (environmentMatchGlobs was
    // removed in vitest 4).
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      include: [
        'src/lib/editor/bezier.ts',
        'src/lib/editor/ease-segment.ts',
        'src/lib/editor/chroma-key.ts',
        'src/lib/editor/color.ts',
        'src/lib/editor/effects.ts',
        'src/lib/editor/lut.ts',
        'src/lib/editor/frame-blend.ts',
        'src/lib/editor/filmstrip.ts',
        'src/lib/editor/clip-gesture.ts',
        'src/lib/editor/volume-automation.ts',
        'src/lib/editor/audio-mixer.ts',
        'src/lib/editor/pen.ts',
        'src/lib/editor/playback/denoise.ts',
        'src/lib/editor/playback/audio-chain.ts',
        'src/lib/editor/playback/monitor-geometry.ts',
        'src/lib/editor/commands.ts',
        'src/lib/editor/clip-invariants.ts',
        'src/lib/editor/trim.ts',
        'src/lib/editor/ripple-trim.ts',
        'src/lib/editor/slip.ts',
        'src/lib/editor/sequence-ops.ts',
        'src/lib/editor/sequence-range.ts',
        'src/lib/editor/placement.ts',
        'src/lib/editor/action-executor.ts',
        'src/lib/editor/keyframe-graph-gesture.ts',
        'src/lib/editor/factories.ts',
        'src/lib/editor/snap.ts',
        'src/lib/editor/srt.ts',
        'src/lib/editor/caption-generation.ts',
        'src/lib/editor/caption-dialog-store.ts',
        'src/lib/editor/vtt.ts',
        'src/lib/editor/time.ts',
        'src/lib/editor/transition.ts',
        'src/lib/editor/tracks.ts',
        'src/lib/editor/timeline-scroll.ts',
        'src/lib/editor/marquee.ts',
        'src/lib/editor/markers.ts',
        'src/lib/editor/offline.ts',
        'src/lib/editor/export/options.ts',
        'src/lib/editor/proxy.ts',
        'src/lib/editor/serialization.ts',
        'src/lib/editor/project-validation.ts',
        'src/lib/editor/project-bundle.ts',
        'src/lib/editor/bundle-zip.ts',
        'src/lib/editor/store.ts',
        'src/lib/editor/ui-contracts.ts',
        'src/lib/editor/persistence.ts',
        'src/lib/editor/workspace.ts',
        'src/lib/editor/theme.ts',
        'src/lib/editor/menus.ts',
        'src/lib/editor/timeline-edit-plan.ts',
        'src/lib/editor/freeze-plan.ts',
        'src/lib/editor/transform.ts',
        'src/lib/editor/fonts.ts',
        'src/lib/editor/shapes.ts',
        'src/lib/editor/track-groups.ts',
        'src/lib/editor/brand-kit.ts',
        'src/lib/editor/templates.ts',
        'src/lib/editor/text-animations.ts',
        'src/lib/editor/media-cleanup-plan.ts',
        'src/lib/editor/media-library.ts',
        'src/lib/editor/sequence-browser.ts',
        'src/lib/editor/media/stickers.ts',
        'src/lib/releases.ts',
        'src/lib/seo.ts',
      ],
      thresholds: {
        statements: 98.5,
        branches: 98.5,
        functions: 98.5,
        lines: 98.5,
      },
    },
  },
})
