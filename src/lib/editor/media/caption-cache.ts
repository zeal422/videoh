/**
 * Browser cache helpers for the caption speech-to-text files.
 *
 * Browser-bound by design: only the caption dialog imports this. The pure
 * caption pipeline in `caption-generation.ts` stays free of Cache Storage.
 */
import {
  CAPTION_CACHE_NAME,
  CAPTION_HASH_CACHE_NAME,
  CAPTION_MODEL_FILES,
  CAPTION_MODEL_ID,
  CAPTION_MODEL_REVISION,
} from '../caption-generation'

const MODEL_BASE = `https://huggingface.co/${CAPTION_MODEL_ID}/resolve/${CAPTION_MODEL_REVISION}/`

/**
 * True only when every file the q8 pipeline needs for the pinned revision is
 * cached. A single config file, or a different revision, is not enough.
 */
export async function hasCaptionEngineCache(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    if (!(await caches.has(CAPTION_CACHE_NAME))) return false
    const cache = await caches.open(CAPTION_CACHE_NAME)
    for (const file of CAPTION_MODEL_FILES) {
      if (!(await cache.match(MODEL_BASE + file))) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Delete the model cache and its small hash cache. Missing caches are not an
 * error: the user asked for the files to be gone, and they are.
 */
export async function removeCaptionEngineCache(): Promise<boolean> {
  if (typeof caches === 'undefined') return false
  try {
    await caches.delete(CAPTION_CACHE_NAME)
    await caches.delete(CAPTION_HASH_CACHE_NAME)
    return true
  } catch {
    return false
  }
}
