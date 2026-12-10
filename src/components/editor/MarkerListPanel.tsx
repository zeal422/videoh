'use client'

import * as React from 'react'

import { Input } from '@/components/ui/input'
import { findClip, findMedia, findSequence } from '@/lib/editor/factories'
import {
  allMarkersOnTimeline,
  markerColorValue,
  MARKER_COLORS,
  navigableMarkers,
  type MarkerSelection,
  type TimelineMarkerRef,
} from '@/lib/editor/markers'
import { playbackRef } from '@/lib/editor/playback/engine-ref'
import { useShortcutDisplay } from '@/lib/editor/shortcut-store'
import { useEditorStore } from '@/lib/editor/store'
import { formatTime } from '@/lib/editor/time'
import { UI_EVENTS } from '@/lib/editor/ui-contracts'
import type { MarkerColor } from '@/lib/editor/types'

type ScopeFilter = 'all' | 'sequence' | 'clip'

function markerKey(ref: TimelineMarkerRef): string {
  return `${ref.scope}:${ref.clipId ?? ''}:${ref.marker.id}`
}

function selectionOf(ref: TimelineMarkerRef): MarkerSelection {
  return ref.scope === 'sequence'
    ? { scope: 'sequence', markerId: ref.marker.id }
    : { scope: 'clip', clipId: ref.clipId!, markerId: ref.marker.id }
}

function ownerLabel(
  doc: ReturnType<typeof useEditorStore.getState>['doc'],
  ref: TimelineMarkerRef,
): string {
  if (ref.scope === 'sequence') return 'Sequence'
  const found = ref.clipId ? findClip(doc, ref.clipId) : undefined
  if (!found) return 'Clip'
  const clip = found.clip
  if (clip.text !== undefined) return clip.text.trim() || found.track.name
  const media = findMedia(doc, clip.mediaId)
  if (media) return media.name
  if (clip.shape) return 'Shape'
  if (clip.sequenceId) return findSequence(doc, clip.sequenceId)?.name ?? found.track.name
  return found.track.name
}

/**
 * The marker list tab (0.37.0). It uses the same collector as timeline
 * navigation: sequence markers at the root plus visible clip markers in the
 * open sequence. A marker past the sequence end stays listed and editable but
 * cannot be seeked (the playhead would pin at the end), matching the Marker
 * menu's navigability predicate.
 */
export function MarkerListPanel({ active = true }: { active?: boolean } = {}) {
  // A hidden tab keeps its local search and filters mounted, but it must not
  // rescan the document on every transient drag frame. The selector returns
  // null while inactive, so the hidden tree renders without markers and the
  // next activation repopulates it.
  const doc = useEditorStore((s) => (active ? s.doc : null))
  const activeSequencePath = useEditorStore((s) => s.activeSequencePath)
  const selectedMarker = useEditorStore((s) => s.selectedMarker)
  const shortcut = useShortcutDisplay()
  const addMarkerKey = shortcut('marker.add') || 'M'
  const [search, setSearch] = React.useState('')
  const [scope, setScope] = React.useState<ScopeFilter>('all')
  const [colors, setColors] = React.useState<Set<MarkerColor>>(() => new Set())
  const markers = doc ? allMarkersOnTimeline(doc, activeSequencePath) : []
  const navigable = new Set(doc ? navigableMarkers(doc, activeSequencePath).map(markerKey) : [])
  const needle = search.trim().toLowerCase()
  const filtered = markers.filter((ref) => {
    if (scope !== 'all' && ref.scope !== scope) return false
    if (colors.size > 0 && !colors.has(ref.marker.color ?? 'green')) return false
    if (needle) {
      const haystack = `${ref.marker.name ?? ''} ${ref.marker.notes ?? ''}`.toLowerCase()
      if (!haystack.includes(needle)) return false
    }
    return true
  })

  const toggleColor = (color: MarkerColor) => {
    setColors((current) => {
      const next = new Set(current)
      if (next.has(color)) next.delete(color)
      else next.add(color)
      return next
    })
  }

  const selectRow = (ref: TimelineMarkerRef) => {
    const store = useEditorStore.getState()
    store.selectMarker(selectionOf(ref))
    if (navigable.has(markerKey(ref))) playbackRef.current?.seek(ref.timelineTime)
  }

  const editRow = (ref: TimelineMarkerRef) => {
    const store = useEditorStore.getState()
    store.selectMarker(selectionOf(ref))
    window.dispatchEvent(new CustomEvent(UI_EVENTS.MARKER_EDIT))
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="marker-list-panel">
      <div className="flex shrink-0 flex-col gap-1.5 border-b px-2 py-1.5">
        <Input
          value={search}
          placeholder="Search markers"
          aria-label="Search markers"
          className="h-6 px-1.5 text-xs"
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="flex items-center gap-1" role="group" aria-label="Marker scope filter">
          {(['all', 'sequence', 'clip'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={scope === value}
              data-testid={`marker-scope-${value}`}
              className={`rounded border px-1.5 py-0.5 text-[10px] capitalize ${
                scope === value
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border text-muted-foreground'
              }`}
              onClick={() => setScope(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Marker color filter">
          {MARKER_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Filter ${color}`}
              aria-pressed={colors.has(color)}
              data-testid={`marker-filter-color-${color}`}
              className={`size-3.5 rounded-full border-2 ${
                colors.has(color) ? 'border-foreground' : 'border-transparent'
              }`}
              style={{ backgroundColor: markerColorValue(color) }}
              onClick={() => toggleColor(color)}
            />
          ))}
        </div>
      </div>
      {filtered.length === 0 ? (
        <p className="text-muted-foreground px-3 py-4 text-xs" data-testid="marker-list-empty">
          {markers.length === 0
            ? `No markers in this sequence. Press ${addMarkerKey} to add one at the playhead.`
            : 'No markers match the current filters.'}
        </p>
      ) : (
        <ul className="editor-scroll min-h-0 flex-1 overflow-y-auto" data-testid="marker-list">
          {filtered.map((ref) => {
            const canSeek = navigable.has(markerKey(ref))
            const markerId = markerKey(ref)
            const selected =
              selectedMarker?.markerId === ref.marker.id &&
              selectedMarker.scope === ref.scope &&
              (ref.scope === 'sequence' ||
                (selectedMarker.scope === 'clip' && selectedMarker.clipId === ref.clipId))
            return (
              <li key={markerId}>
                <div
                  className={`flex items-center gap-1.5 border-b border-border/60 px-2 py-1 ${
                    selected ? 'bg-primary/10' : ''
                  }`}
                  data-testid={`marker-row-${markerId}`}
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: markerColorValue(ref.marker.color) }}
                  />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    aria-label={`Select marker ${ref.marker.name ?? ''} at ${formatTime(ref.timelineTime)}`}
                    onClick={() => selectRow(ref)}
                  >
                    <span className="block truncate text-xs">
                      {ref.marker.name ?? 'Marker'}{' '}
                      <span className="text-muted-foreground tabular-nums">
                        {formatTime(ref.timelineTime)}
                      </span>
                    </span>
                    <span className="text-muted-foreground block truncate text-[10px]">
                      {ref.scope === 'sequence' ? 'Sequence' : 'Clip'} ·{' '}
                      {doc ? ownerLabel(doc, ref) : 'Clip'}
                      {canSeek ? '' : ' · beyond sequence end'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground shrink-0 text-[10px] underline"
                    aria-label={`Edit marker ${ref.marker.name ?? ''}`}
                    data-testid={`marker-edit-${markerId}`}
                    onClick={() => editRow(ref)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground shrink-0 text-[10px] underline disabled:opacity-40"
                    aria-label={`Seek to marker ${ref.marker.name ?? ''}`}
                    data-testid={`marker-seek-${markerId}`}
                    disabled={!canSeek}
                    onClick={() => selectRow(ref)}
                  >
                    Seek
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
