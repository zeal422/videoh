#!/usr/bin/env node
/**
 * Copy the ONNX Runtime Web assets the caption worker loads into public/ort/.
 *
 * The pinned runtime defaults its factory URLs to the jsdelivr CDN, which the
 * production CSP blocks. A string `wasmPaths = '/ort/'` keeps every fetch
 * same-origin. Captions use the single-threaded WASM path only, so the
 * asyncify pair is the only runtime pair shipped. The script is idempotent and
 * removes stale runtime files, so `predev` and `prebuild` keep the directory
 * in sync even after a path change.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'node_modules', 'onnxruntime-web', 'dist')
const targetDir = join(root, 'public', 'ort')

const FILES = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']

if (!existsSync(sourceDir)) {
  console.error(`copy-ort-wasm: missing ${sourceDir}; run bun install first`)
  process.exit(1)
}
mkdirSync(targetDir, { recursive: true })

let copied = 0
for (const name of FILES) {
  const source = join(sourceDir, name)
  const target = join(targetDir, name)
  if (!existsSync(source)) {
    console.error(`copy-ort-wasm: missing ${source}`)
    process.exit(1)
  }
  const current = existsSync(target) ? statSync(target) : null
  const next = statSync(source)
  // Equal size is not enough: a rebuilt runtime can have different bytes at
  // the same length. Compare contents so prebuild never packages a stale file.
  if (
    current &&
    current.size === next.size &&
    readFileSync(target).equals(readFileSync(source))
  ) {
    continue
  }
  copyFileSync(source, target)
  copied++
}

let removed = 0
for (const name of readdirSync(targetDir)) {
  if (FILES.includes(name)) continue
  unlinkSync(join(targetDir, name))
  removed++
}

console.log(
  copied === 0 && removed === 0
    ? 'copy-ort-wasm: public/ort/ is up to date'
    : `copy-ort-wasm: copied ${copied} file${copied === 1 ? '' : 's'}, removed ${removed} stale file${removed === 1 ? '' : 's'}`,
)
