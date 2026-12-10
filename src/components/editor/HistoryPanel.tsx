'use client'

import { useEditorStore } from '@/lib/editor/store'

/**
 * The undo-history list (0.37.0). It renders the parallel label arrays beside
 * the Doc snapshots: past rows are applied edits, the current row is the live
 * state, and future rows are redoable. Clicking any row jumps the document
 * atomically through `jumpToHistory`, including a drag rollback.
 */
export function HistoryPanel() {
  const pastLabels = useEditorStore((s) => s.pastLabels)
  const futureLabels = useEditorStore((s) => s.futureLabels)
  const jumpToHistory = useEditorStore((s) => s.jumpToHistory)
  const current = pastLabels.length
  const empty = pastLabels.length === 0 && futureLabels.length === 0
  // The state after the newest edit IS the live document. Keep its label on
  // the current row instead of rendering a second row that jumps nowhere.
  const latestEditLabel = pastLabels[pastLabels.length - 1]

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="history-panel">
      <div className="flex shrink-0 items-center justify-between border-b px-2 py-1.5">
        <span className="text-xs font-medium">History</span>
        <span className="text-muted-foreground text-[10px]">
          {pastLabels.length} edit{pastLabels.length === 1 ? '' : 's'}
        </span>
      </div>
      {empty ? (
        <p className="text-muted-foreground px-3 py-4 text-xs" data-testid="history-empty">
          No edits yet. Committed changes appear here, and clicking a row restores that state.
        </p>
      ) : (
        <ol
          className="editor-scroll min-h-0 flex-1 overflow-y-auto py-1"
          data-testid="history-list"
        >
          {pastLabels.length > 0 ? (
            <li key="original">
              <HistoryRow
                label="Oldest retained state"
                selected={false}
                future={false}
                testId="history-original"
                onClick={() => jumpToHistory(0)}
              />
            </li>
          ) : null}
          {pastLabels.slice(0, -1).map((label, index) => (
            <li key={`past-${index}`}>
              <HistoryRow
                label={label}
                selected={false}
                future={false}
                onClick={() => jumpToHistory(index + 1)}
              />
            </li>
          ))}
          <li key="current">
            <HistoryRow
              label={latestEditLabel ? `Current state: ${latestEditLabel}` : 'Current state'}
              selected
              future={false}
              onClick={() => undefined}
            />
          </li>
          {futureLabels.map((label, index) => (
            <li key={`future-${index}`}>
              <HistoryRow
                label={label}
                selected={false}
                future
                onClick={() => jumpToHistory(current + index + 1)}
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function HistoryRow({
  label,
  selected,
  future,
  testId,
  onClick,
}: {
  label: string
  selected: boolean
  future: boolean
  testId?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-current={selected ? 'step' : undefined}
      data-testid={
        testId ?? (selected ? 'history-current' : future ? 'history-future' : 'history-row')
      }
      className={`flex w-full items-center gap-2 px-3 py-1 text-left text-xs ${
        selected
          ? 'bg-primary/15 text-foreground font-medium'
          : future
            ? 'text-muted-foreground italic hover:bg-muted/50'
            : 'text-foreground hover:bg-muted/50'
      }`}
      onClick={onClick}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${
          selected ? 'bg-primary' : future ? 'bg-muted-foreground/40' : 'bg-chart-2'
        }`}
      />
      <span className="truncate">{label}</span>
    </button>
  )
}
