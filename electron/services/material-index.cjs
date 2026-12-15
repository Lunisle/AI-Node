'use strict'

/**
 * 材料索引：把外部材料的抽取结果缓存进工作区
 *   <root>/.ainote/data/materials/<id>.json  —— 元信息（类型、页数、字数、指纹）
 *   <root>/.ainote/data/materials/<id>.txt   —— 抽取出的纯文本
 *
 * 索引是派生数据：随时可以删掉重建，不参与版本控制，也不由 storage.cjs 管。
 * 指纹 = size + mtimeMs 的 sha1，材料文件一改就自动重建。
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { extractMaterial, detectKind, kindLabel } = require('./material-extract.cjs')

const INDEX_DIR = path.join('.ainote', 'data', 'materials')
const INDEX_VERSION = 1

function materialsDir(root) {
  return path.join(root, INDEX_DIR)
}

function indexPath(root, id) {
  return path.join(materialsDir(root), `${id}.json`)
}

function textPath(root, id) {
  return path.join(materialsDir(root), `${id}.txt`)
}

/** 读索引；不存在或损坏都当没有。 */
async function readIndex(root, id) {
  if (!root || !id) return null
  try {
    const raw = await fsp.readFile(indexPath(root, id), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.schemaVersion !== INDEX_VERSION) return null
    return parsed
  } catch {
    return null
  }
}

/** 删索引（含文本缓存），忽略不存在。 */
async function removeIndex(root, id) {
  if (!root || !id) return
  await fsp.rm(indexPath(root, id), { force: true }).catch(() => {})
  await fsp.rm(textPath(root, id), { force: true }).catch(() => {})
}

async function writeIndexAtomically(root, id, meta) {
  const dir = materialsDir(root)
  await fsp.mkdir(dir, { recursive: true })
  const target = indexPath(root, id)
  const temporary = `${target}.${process.pid}.tmp`
  await fsp.writeFile(temporary, JSON.stringify(meta, null, 2), 'utf8')
  await fsp.rename(temporary, target)
}

function sameFingerprint(meta, fingerprint) {
  return Boolean(meta) && meta.size === fingerprint.size && meta.fingerprint === fingerprint.fingerprint
}

/**
 * 为一份材料建立/刷新索引。
 * @param {string} root 工作区根
 * @param {{id: string, name: string, path: string, kind?: string}} item
 * @param {{force?: boolean}} [options]
 * @returns {Promise<object>} 写入的索引元信息
 */
async function syncMaterial(root, item, options = {}) {
  if (!root || !item || !item.id || typeof item.path !== 'string') {
    throw new Error('syncMaterial 需要工作区根和材料条目')
  }
  const stat = await fsp.stat(item.path)
  const fingerprint = {
    size: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    fingerprint: `${stat.size}:${Math.round(stat.mtimeMs)}`,
  }
  const previous = options.force ? null : await readIndex(root, item.id)
  if (previous && sameFingerprint(previous, fingerprint)) return previous

  const extracted = await extractMaterial(item.path)
  const text = extracted.text || ''
  if (text) {
    await fsp.mkdir(materialsDir(root), { recursive: true })
    await fsp.writeFile(textPath(root, item.id), text, 'utf8')
  } else {
    await fsp.rm(textPath(root, item.id), { force: true }).catch(() => {})
  }
  const meta = {
    schemaVersion: INDEX_VERSION,
    id: item.id,
    name: item.name,
    path: item.path,
    kind: extracted.kind,
    kindLabel: kindLabel(extracted.kind),
    title: extracted.title,
    pages: extracted.pages,
    chars: extracted.chars,
    hasTextLayer: extracted.hasTextLayer,
    truncated: extracted.truncated,
    note: extracted.note || '',
    size: stat.size,
    mtimeMs: Math.round(stat.mtimeMs),
    fingerprint: fingerprint.fingerprint,
    indexedAt: new Date().toISOString(),
  }
  await writeIndexAtomically(root, item.id, meta)
  return meta
}

/**
 * 批量建立索引：单个材料失败不影响其它材料，失败原因记在 failed 里。
 * @param {string} root
 * @param {Array<{id: string, name: string, path: string, kind?: string}>} materials
 * @param {{force?: boolean, onProgress?: (event: object) => void}} [options]
 */
async function syncAll(root, materials, options = {}) {
  const list = Array.isArray(materials) ? materials : []
  const result = { indexed: [], skipped: [], failed: [] }
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (!item || item.kind === 'dir') {
      result.skipped.push({ id: item?.id, reason: '目录不建索引' })
      continue
    }
    try {
      const before = options.force ? null : await readIndex(root, item.id)
      const meta = await syncMaterial(root, item, { force: options.force })
      if (before && meta.indexedAt === before.indexedAt) result.skipped.push({ id: item.id, reason: '未变化' })
      else result.indexed.push({ id: item.id, name: item.name, kind: meta.kind, pages: meta.pages, chars: meta.chars })
      options.onProgress?.({ phase: 'indexed', index: index + 1, total: list.length, id: item.id, name: item.name })
    } catch (error) {
      const failed = { id: item.id, name: item.name, error: error.message || String(error) }
      result.failed.push(failed)
      options.onProgress?.({ phase: 'failed', index: index + 1, total: list.length, ...failed })
    }
  }
  return result
}

const MEDIA_KINDS = new Set(['text', 'docx', 'pptx', 'pdf', 'image', 'unsupported', 'dir'])

/**
 * 生成给 MCP 进程看的授权条目：带上类型/页数/文本缓存路径。
 * 第三参数可以是索引元信息，也可以直接传 loadMaterials 合并后的材料条目。
 * @param {string} root
 * @param {object} item 材料条目
 * @param {object|null} [meta] 索引元信息（可省略）
 */
function grantOf(root, item, meta = null) {
  const source = meta || item
  const rawKind = source.mediaKind && MEDIA_KINDS.has(source.mediaKind) ? source.mediaKind : source.kind
  const mediaKind = MEDIA_KINDS.has(rawKind) ? rawKind : null
  const grant = {
    id: item.id,
    name: item.name,
    path: item.path,
    kind: item.kind === 'dir' ? 'dir' : 'file',
  }
  if (!mediaKind) return grant
  grant.mediaKind = mediaKind
  grant.kindLabel = source.kindLabel || kindLabel(mediaKind)
  grant.pages = Number.isInteger(source.pages) ? source.pages : 0
  grant.chars = Number.isInteger(source.chars) ? source.chars : 0
  grant.hasTextLayer = source.hasTextLayer === true
  if (mediaKind !== 'dir' && mediaKind !== 'image' && mediaKind !== 'unsupported' && grant.chars > 0) {
    const candidate = textPath(root, item.id)
    if (fs.existsSync(candidate)) grant.textPath = candidate
  }
  return grant
}

/** 读缓存文本（宿主自用，例如上下文摘要）。 */
async function readCachedText(root, id) {
  try {
    return await fsp.readFile(textPath(root, id), 'utf8')
  } catch {
    return ''
  }
}

module.exports = {
  INDEX_DIR,
  materialsDir,
  indexPath,
  textPath,
  readIndex,
  removeIndex,
  syncMaterial,
  syncAll,
  grantOf,
  readCachedText,
  detectKind,
}
