/**
 * effect-preset-store.ts (0.37.0): the browser-bound IndexedDB library for
 * global effect presets.
 *
 * Presets are global across projects and outside the Doc. Every record is
 * re-parsed by `parseEffectPreset` on read and write, so a hand-edited record
 * can never inject an invalid effect stack. Corrupt records are skipped, not
 * deleted.
 */
import { EFFECT_PRESET_LIMIT, EFFECT_PRESET_LIBRARY_BYTES } from './constants'
import { comparePresetUpdatedAtDesc, parseEffectPreset, type EffectPreset } from './effect-presets'

const DB_NAME = 'videoh-effect-presets'
const DB_VERSION = 1
const STORE_NAME = 'presets'

export function effectPresetsSupported(): boolean {
  return typeof indexedDB !== 'undefined'
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!effectPresetsSupported()) {
      reject(new Error('This browser cannot store effect presets'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(request.error ?? new Error('Could not open the effect preset library'))
  })
}

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return text.length
}

/** The UTF-8 size of a preset's stored JSON, shared by save and update. */
export function effectPresetByteLength(preset: EffectPreset): number {
  return byteLength(JSON.stringify(preset))
}

const recordBytes = effectPresetByteLength

/**
 * Evict from the oldest end until both budgets hold. `presets` is sorted
 * newest-first and includes the incoming record. Returning null means the
 * incoming preset itself would be evicted, so the caller must refuse the
 * write and leave every existing record in place.
 */
export function planPresetRetention<T extends { id: string; updatedAt: string }>(
  presets: readonly T[],
  incomingId: string,
  bytesOf: (preset: T) => number,
  limit = EFFECT_PRESET_LIMIT,
  maxBytes = EFFECT_PRESET_LIBRARY_BYTES,
): { keep: T[]; evict: T[] } | null {
  const keep = [...presets]
  const evict: T[] = []
  let bytes = keep.reduce((total, candidate) => total + bytesOf(candidate), 0)
  while (keep.length > limit || bytes > maxBytes) {
    const removed = keep.pop()!
    bytes -= bytesOf(removed)
    if (removed.id === incomingId) return null
    evict.push(removed)
  }
  return { keep, evict }
}

function isRecordWithId(value: unknown, id: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as { id?: unknown }).id === id
  )
}

/** Every valid saved preset, newest first. Corrupt rows are skipped. */
export async function listEffectPresets(): Promise<EffectPreset[]> {
  const database = await openDatabase()
  try {
    const raw = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      const request = transaction.objectStore(STORE_NAME).getAll()
      request.onsuccess = () => resolve(request.result as unknown[])
      request.onerror = () => reject(transaction.error ?? new Error('Effect preset storage failed'))
    })
    const presets: EffectPreset[] = []
    for (const entry of raw) {
      try {
        presets.push(parseEffectPreset(entry))
      } catch {
        // A corrupt record is skipped; unrelated presets stay usable.
      }
    }
    return presets.sort(comparePresetUpdatedAtDesc)
  } finally {
    database.close()
  }
}

/**
 * Validate and store one preset, evicting the oldest records until both the
 * count and byte budgets hold. The write, read, eviction, and put share ONE
 * transaction, so a concurrent save cannot interleave. A single preset larger
 * than the whole budget is refused instead of evicting the entire library.
 */
export async function saveEffectPreset(preset: EffectPreset): Promise<void> {
  const parsed = parseEffectPreset(preset)
  if (recordBytes(parsed) > EFFECT_PRESET_LIBRARY_BYTES) {
    throw new Error('This preset is too large to store')
  }
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const getAll = store.getAll()
      let failure: Error | null = null
      getAll.onsuccess = () => {
        try {
          const existing: EffectPreset[] = []
          for (const entry of getAll.result as unknown[]) {
            try {
              existing.push(parseEffectPreset(entry))
            } catch {
              // Skip corrupt rows in the eviction plan; leave them in place.
            }
          }
          const merged = [
            parsed,
            ...existing.filter((candidate) => candidate.id !== parsed.id),
          ].sort(comparePresetUpdatedAtDesc)
          // Evict from the oldest end until both budgets hold. A refused save
          // must not commit its evictions, so only schedule deletes once the
          // incoming preset is known to fit.
          const plan = planPresetRetention(merged, parsed.id, recordBytes)
          if (!plan) {
            failure = new Error('The preset library is full')
            return
          }
          for (const candidate of plan.evict) store.delete(candidate.id)
          store.put(parsed)
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
        }
      }
      transaction.oncomplete = () => {
        if (failure) reject(failure)
        else resolve()
      }
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Effect preset save failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Effect preset save aborted'))
    })
  } finally {
    database.close()
  }
}

/** Delete one preset by id. */
export async function deleteEffectPreset(id: string): Promise<void> {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).delete(id)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Effect preset delete failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Effect preset delete aborted'))
    })
  } finally {
    database.close()
  }
}

/**
 * Patch a preset's name or favorite flag. The read, validation, and write
 * share one transaction; an absent record writes nothing.
 */
export async function updateEffectPreset(
  id: string,
  patch: { name?: string; favorite?: boolean },
): Promise<void> {
  const database = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const getAll = store.getAll()
      let failure: Error | null = null
      getAll.onsuccess = () => {
        try {
          const records = getAll.result as unknown[]
          const raw = records.find((entry) => isRecordWithId(entry, id))
          if (!raw) {
            failure = new Error('Preset no longer exists')
            return
          }
          const parsed = parseEffectPreset(raw)
          const next = parseEffectPreset({
            ...parsed,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
            updatedAt: new Date().toISOString(),
          })
          // The update shares saveEffectPreset's byte budget. Reject growth
          // that would exceed the library limit, but keep size-neutral (or
          // shrinking) renames valid even when the stored set is already full.
          let bytes = 0
          for (const entry of records) {
            try {
              bytes += recordBytes(parseEffectPreset(entry))
            } catch {
              // Corrupt rows are skipped exactly like the save path.
            }
          }
          const projected = bytes - recordBytes(parsed) + recordBytes(next)
          if (recordBytes(next) > recordBytes(parsed) && projected > EFFECT_PRESET_LIBRARY_BYTES) {
            failure = new Error('The preset library is full')
            return
          }
          store.put(next)
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
        }
      }
      transaction.oncomplete = () => {
        if (failure) reject(failure)
        else resolve()
      }
      transaction.onerror = () =>
        reject(transaction.error ?? new Error('Effect preset update failed'))
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Effect preset update aborted'))
    })
  } finally {
    database.close()
  }
}
