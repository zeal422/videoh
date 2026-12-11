import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EFFECT_PRESET_LIBRARY_BYTES, EFFECT_PRESET_LIMIT } from '../constants'
import {
  deleteEffectPreset,
  effectPresetByteLength,
  effectPresetsSupported,
  listEffectPresets,
  saveEffectPreset,
  updateEffectPreset,
} from '../effect-preset-store'
import type { EffectPreset } from '../effect-presets'

// The fake store intentionally holds corrupt, null, and valid rows.
type Row = any
type Failure = { kind: 'request' | 'transaction' | 'abort'; error?: Error }

const NOW = '2026-12-08T00:00:00.000Z'

function basePreset(overrides: Partial<EffectPreset> = {}): EffectPreset {
  return {
    id: 'preset-1',
    name: 'My preset',
    createdAt: NOW,
    updatedAt: NOW,
    favorite: false,
    entries: [{ id: 'crop-1', type: 'crop', left: 10 }],
    matteSources: {},
    ...overrides,
  }
}

/** One real keyframe-heavy preset above the 5 MB library budget, built once. */
const LARGE_PRESET = basePreset({
  id: 'large',
  name: 'Large preset',
  entries: Array.from({ length: 32 }, (_, entryIndex) => ({
    id: `fx-${entryIndex}`,
    type: 'crop' as const,
    keyframes: {
      left: Array.from({ length: 5000 }, (_, index) => ({
        time: index,
        value: 12.3456789,
      })),
    },
  })),
})

function presetAt(index: number, overrides: Partial<EffectPreset> = {}): EffectPreset {
  return basePreset({
    id: `preset-${index}`,
    name: `Preset ${index}`,
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    ...overrides,
  })
}

let rows: Row[]
let nextFailure: Failure | null = null
let openFailure: { error?: Error } | null = null
let needsUpgrade = false
let storeExistsOnUpgrade = false
let malformedGetAll: 'undefined' | 'throw-string' | null = null
let createStoreCalls = 0

function malformedResult(): unknown {
  if (malformedGetAll === 'undefined') return undefined
  if (malformedGetAll === 'throw-string') {
    return {
      [Symbol.iterator]() {
        throw 'boom'
      },
      find() {
        throw 'boom'
      },
    }
  }
  return null
}

function installDatabase(): void {
  createStoreCalls = 0
  const created = new Set<string>()
  if (!needsUpgrade || storeExistsOnUpgrade) created.add('presets')
  const database = {
    objectStoreNames: { contains: (name: string) => created.has(name) },
    createObjectStore: (name: string) => {
      createStoreCalls += 1
      created.add(name)
      return {}
    },
    transaction: (_name: string, mode: 'readonly' | 'readwrite' = 'readonly') => {
      const requestedMode = mode
      const transaction: {
        error: Error | undefined
        objectStore: (name: string) => unknown
        oncomplete: (() => void) | null
        onerror: (() => void) | null
        onabort: (() => void) | null
      } = {
        error: undefined,
        objectStore: (name: string) => {
          if (!created.has(name)) throw new Error(`missing object store ${name}`)
          return store
        },
        oncomplete: null,
        onerror: null,
        onabort: null,
      }
      let finished = false
      const pendingPuts: Row[] = []
      const pendingDeletes: string[] = []
      const commit = () => {
        for (const id of pendingDeletes) rows = rows.filter((row) => row?.id !== id)
        for (const value of pendingPuts) {
          rows = [...rows.filter((row) => row?.id !== value.id), structuredClone(value)]
        }
      }
      const finish = () => {
        if (finished) return
        finished = true
        const failure = nextFailure
        nextFailure = null
        if (failure?.kind === 'transaction') {
          transaction.error = failure.error
          queueMicrotask(() => transaction.onerror?.())
          return
        }
        if (failure?.kind === 'abort') {
          transaction.error = failure.error
          queueMicrotask(() => transaction.onabort?.())
          return
        }
        commit()
        queueMicrotask(() => transaction.oncomplete?.())
      }
      const request = (result: unknown) => {
        const req: {
          result: unknown
          error: Error | undefined
          onsuccess: ((value?: unknown) => void) | null
          onerror: (() => void) | null
        } = { result, error: undefined, onsuccess: null, onerror: null }
        queueMicrotask(() => {
          const failure = nextFailure
          if (failure?.kind === 'request') {
            nextFailure = null
            req.error = failure.error
            transaction.error = failure.error
            req.onerror?.()
            return
          }
          req.onsuccess?.(result)
          finish()
        })
        return req
      }
      const store = {
        getAll: () => {
          const malformed = malformedResult()
          return request(malformedGetAll ? malformed : rows.map((row) => structuredClone(row)))
        },
        put: (value: Row) => {
          if (requestedMode !== 'readwrite') throw new Error('write in a readonly transaction')
          pendingPuts.push(structuredClone(value))
          queueMicrotask(finish)
          return { result: undefined }
        },
        delete: (id: string) => {
          if (requestedMode !== 'readwrite') throw new Error('write in a readonly transaction')
          pendingDeletes.push(id)
          queueMicrotask(finish)
          return { result: undefined }
        },
      }
      return transaction
    },
    close: () => undefined,
  }
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request: {
        result: typeof database
        error: Error | undefined
        onupgradeneeded: (() => void) | null
        onsuccess: (() => void) | null
        onerror: (() => void) | null
      } = {
        result: database,
        error: undefined,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      }
      queueMicrotask(() => {
        const failure = openFailure
        openFailure = null
        if (failure) {
          request.error = failure.error
          request.onerror?.()
          return
        }
        if (needsUpgrade) {
          needsUpgrade = false
          request.onupgradeneeded?.()
        }
        request.onsuccess?.()
      })
      return request
    },
  })
}

beforeEach(() => {
  rows = []
  nextFailure = null
  openFailure = null
  needsUpgrade = false
  storeExistsOnUpgrade = false
  malformedGetAll = null
  installDatabase()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('effect preset store', () => {
  it('lists valid presets newest first', async () => {
    rows = [
      basePreset({ id: 'older', updatedAt: '2026-01-01T00:00:00.000Z' }),
      basePreset({ id: 'newer', updatedAt: '2026-01-02T00:00:00.000Z' }),
    ]
    const listed = await listEffectPresets()
    expect(listed.map((preset) => preset.id)).toEqual(['newer', 'older'])
  })

  it('skips a corrupt row and leaves it in storage', async () => {
    const invalid = basePreset({
      id: 'invalid',
      entries: [{ id: 'crop-1', type: 'crop', left: 999 }],
    })
    rows = [null, { id: 'broken' }, invalid, basePreset()]
    const before = structuredClone(rows)
    const listed = await listEffectPresets()
    expect(listed.map((preset) => preset.id)).toEqual(['preset-1'])
    expect(rows).toEqual(before)
  })

  it.each([undefined, new Error('boom')])(
    'rejects when the list read fails (error payload: %s)',
    async (error) => {
      nextFailure = { kind: 'request', error }
      await expect(listEffectPresets()).rejects.toThrow(
        error ? 'boom' : 'Effect preset storage failed',
      )
    },
  )

  it('saves a valid preset', async () => {
    const preset = basePreset()
    await saveEffectPreset(preset)
    expect(rows).toEqual([preset])
    await expect(listEffectPresets()).resolves.toEqual([preset])
  })

  it('rejects invalid preset input before opening storage', async () => {
    const openSpy = vi.spyOn(indexedDB, 'open')
    const invalid = {
      ...basePreset(),
      entries: [{ id: 'crop-1', type: 'crop', left: 999 }],
    } as EffectPreset
    await expect(saveEffectPreset(invalid)).rejects.toThrow()
    expect(openSpy).not.toHaveBeenCalled()
    expect(rows).toEqual([])
  })

  it('rejects a single preset over the library budget without evicting', async () => {
    expect(effectPresetByteLength(LARGE_PRESET)).toBeGreaterThan(EFFECT_PRESET_LIBRARY_BYTES)
    rows = [basePreset()]
    await expect(saveEffectPreset(LARGE_PRESET)).rejects.toThrow('too large')
    expect(rows).toEqual([basePreset()])
  })

  it('evicts the oldest preset over the count limit', async () => {
    rows = Array.from({ length: EFFECT_PRESET_LIMIT }, (_, index) => presetAt(index))
    const incoming = basePreset({
      id: 'incoming',
      updatedAt: '2026-02-01T00:00:00.000Z',
    })
    await saveEffectPreset(incoming)
    expect(rows).toHaveLength(EFFECT_PRESET_LIMIT)
    expect(rows.some((row) => row.id === 'preset-0')).toBe(false)
    expect(rows.some((row) => row.id === 'incoming')).toBe(true)
  })

  it('refuses a full library when the incoming preset is the oldest', async () => {
    rows = Array.from({ length: EFFECT_PRESET_LIMIT }, (_, index) =>
      presetAt(index, {
        updatedAt: `2026-02-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
      }),
    )
    const before = structuredClone(rows)
    const incoming = basePreset({ id: 'incoming', updatedAt: '2020-01-01T00:00:00.000Z' })
    await expect(saveEffectPreset(incoming)).rejects.toThrow('full')
    expect(rows).toEqual(before)
  })

  it('skips corrupt rows in the save plan and leaves them in place', async () => {
    rows = [null, { id: 'broken' }, basePreset()]
    await saveEffectPreset(basePreset({ id: 'new', updatedAt: '2026-02-01T00:00:00.000Z' }))
    expect(rows.some((row) => row === null)).toBe(true)
    expect(rows.some((row) => row?.id === 'broken')).toBe(true)
    expect(rows.some((row) => row?.id === 'new')).toBe(true)
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects a save when the %s event fires (%s)', async (kind, error) => {
    rows = [basePreset()]
    const before = structuredClone(rows)
    nextFailure = { kind, error }
    await expect(saveEffectPreset(basePreset({ name: 'Incoming' }))).rejects.toThrow()
    expect(nextFailure).toBeNull()
    expect(rows).toEqual(before)
  })

  it('updates a name and a favorite flag', async () => {
    rows = [basePreset()]
    await updateEffectPreset('preset-1', { name: 'Renamed' })
    expect(rows[0]?.name).toBe('Renamed')
    await updateEffectPreset('preset-1', { favorite: true })
    expect(rows[0]?.favorite).toBe(true)
  })

  it('treats an empty patch as a timestamp-only change', async () => {
    const original = '2020-01-01T00:00:00.000Z'
    rows = [basePreset({ updatedAt: original })]
    await updateEffectPreset('preset-1', {})
    expect(rows[0]?.name).toBe('My preset')
    expect(rows[0]?.updatedAt).not.toBe(original)
  })

  it('rejects an update for an absent id and writes nothing', async () => {
    rows = [basePreset()]
    const before = structuredClone(rows)
    await expect(updateEffectPreset('missing', { name: 'Renamed' })).rejects.toThrow(
      'Preset no longer exists',
    )
    expect(rows).toEqual(before)
  })

  it('refuses growth past the library budget but keeps a size-neutral rename valid', async () => {
    rows = [LARGE_PRESET]
    await expect(updateEffectPreset(LARGE_PRESET.id, { name: 'x'.repeat(80) })).rejects.toThrow(
      'full',
    )
    await updateEffectPreset(LARGE_PRESET.id, { name: 'Other preset' })
    expect(rows[0]?.name).toBe('Other preset')
    expect(effectPresetByteLength(rows[0] as EffectPreset)).toBe(
      effectPresetByteLength(LARGE_PRESET),
    )
  })

  it('skips corrupt rows in the update byte sum', async () => {
    rows = [null, { id: 'broken' }, basePreset()]
    await updateEffectPreset('preset-1', { name: 'Renamed' })
    expect(rows.find((row) => row?.id === 'preset-1')?.name).toBe('Renamed')
  })

  it('walks corrupt records before finding the update target', async () => {
    rows = [null, [], { id: 'other' }, basePreset()]
    await updateEffectPreset('preset-1', { name: 'Renamed' })
    expect(rows.find((row) => row?.id === 'preset-1')?.name).toBe('Renamed')
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects an update when the %s event fires (%s)', async (kind, error) => {
    rows = [basePreset()]
    const before = structuredClone(rows)
    nextFailure = { kind, error }
    await expect(updateEffectPreset('preset-1', { name: 'Renamed' })).rejects.toThrow()
    expect(nextFailure).toBeNull()
    expect(rows).toEqual(before)
  })

  it('deletes a preset by id and resolves for a missing id', async () => {
    rows = [basePreset(), basePreset({ id: 'preset-2' })]
    await deleteEffectPreset('preset-1')
    expect(rows.map((row) => row.id)).toEqual(['preset-2'])
    await expect(deleteEffectPreset('missing')).resolves.toBeUndefined()
  })

  it.each([
    ['transaction', undefined],
    ['transaction', new Error('boom')],
    ['abort', undefined],
    ['abort', new Error('boom')],
  ] as const)('rejects a delete when the %s event fires (%s)', async (kind, error) => {
    rows = [basePreset()]
    const before = structuredClone(rows)
    nextFailure = { kind, error }
    await expect(deleteEffectPreset('preset-1')).rejects.toThrow()
    expect(nextFailure).toBeNull()
    expect(rows).toEqual(before)
  })

  it('rejects every operation in a browser without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined)
    expect(effectPresetsSupported()).toBe(false)
    await expect(listEffectPresets()).rejects.toThrow('cannot store effect presets')
    await expect(saveEffectPreset(basePreset())).rejects.toThrow('cannot store effect presets')
    await expect(updateEffectPreset('preset-1', {})).rejects.toThrow('cannot store effect presets')
    await expect(deleteEffectPreset('preset-1')).rejects.toThrow('cannot store effect presets')
  })

  it('creates the object store during an upgrade', async () => {
    needsUpgrade = true
    installDatabase()
    await expect(listEffectPresets()).resolves.toEqual([])
    expect(createStoreCalls).toBe(1)
  })

  it('keeps an object store that already exists during an upgrade', async () => {
    needsUpgrade = true
    storeExistsOnUpgrade = true
    installDatabase()
    await expect(listEffectPresets()).resolves.toEqual([])
    expect(createStoreCalls).toBe(0)
  })

  it.each(['undefined', 'throw-string'] as const)(
    'rejects a save when the read result is %s',
    async (kind) => {
      malformedGetAll = kind
      await expect(saveEffectPreset(basePreset())).rejects.toThrow()
    },
  )

  it.each(['undefined', 'throw-string'] as const)(
    'rejects an update when the read result is %s',
    async (kind) => {
      malformedGetAll = kind
      await expect(updateEffectPreset('preset-1', { name: 'Renamed' })).rejects.toThrow()
    },
  )

  it.each([undefined, new Error('boom')])(
    'rejects when the database open fails (error payload: %s)',
    async (error) => {
      openFailure = { error }
      await expect(listEffectPresets()).rejects.toThrow(
        error ? 'boom' : 'Could not open the effect preset library',
      )
    },
  )

  it('falls back to string length when TextEncoder is unavailable', () => {
    vi.stubGlobal('TextEncoder', undefined)
    expect(effectPresetByteLength(basePreset())).toBeGreaterThan(0)
  })
})
