'use strict'

/**
 * 材料文本抽取：把 docx / pptx / pdf / 纯文本 变成可检索、可注入的纯文本。
 * 图片不在这里抽取——图片走视觉通道（material_view），由模型直接看。
 *
 * 返回值统一为：
 *   { kind, title, pages, chars, hasTextLayer, text, truncated, note }
 * 其中 kind 是材料类型（text/docx/pptx/pdf/image/unsupported/dir），
 * pages 对 docx 是段落数、对 pptx 是幻灯片数、对 pdf 是页数、对 text/image 是 1。
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { openZip } = require('./zip-reader.cjs')

const TEXT_EXT = new Set([
  '.md', '.markdown', '.txt', '.text', '.json', '.csv', '.tsv', '.log',
  '.js', '.mjs', '.cjs', '.ts', '.css', '.html', '.htm', '.xml', '.yml', '.yaml',
  '.py', '.java', '.c', '.h', '.cpp', '.cs', '.go', '.rs', '.sql', '.tex',
])
const DOCX_EXT = new Set(['.docx'])
const PPTX_EXT = new Set(['.pptx'])
const PDF_EXT = new Set(['.pdf'])
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const UNSUPPORTED_EXT = new Set(['.doc', '.ppt', '.xls', '.xlsx', '.docm', '.pptm', '.zip', '.rar', '.7z'])

const MAX_TEXT_CHARS = 400000
const MAX_SOURCE_BYTES = 80 * 1024 * 1024
const MAX_PDF_PAGES = 200
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024
const MIN_TEXT_LAYER_CHARS_PER_PAGE = 20

const KIND_LABELS = {
  text: '文本',
  docx: 'Word 文档',
  pptx: 'PowerPoint 演示文稿',
  pdf: 'PDF',
  image: '图片',
  unsupported: '暂不支持的格式',
  dir: '目录',
}

/** 按扩展名判断材料类型。 */
function detectKind(filePath) {
  const extension = path.extname(filePath).toLowerCase()
  if (DOCX_EXT.has(extension)) return 'docx'
  if (PPTX_EXT.has(extension)) return 'pptx'
  if (PDF_EXT.has(extension)) return 'pdf'
  if (IMAGE_EXT.has(extension)) return 'image'
  if (UNSUPPORTED_EXT.has(extension)) return 'unsupported'
  if (!extension || TEXT_EXT.has(extension)) return 'text'
  return 'unsupported'
}

function kindLabel(kind) {
  return KIND_LABELS[kind] || '文件'
}

const XML_ENTITIES = new Map([
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&apos;', "'"],
  ['&amp;', '&'],
])

/** 解 XML 实体（含数字实体）。 */
function decodeXml(text) {
  return String(text).replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (match, hex, dec, name) => {
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10))
    return XML_ENTITIES.get(`&${name};`) ?? match
  })
}

/** 把连续空行压掉，保持段落结构。 */
function tidyText(text) {
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/**
 * docx：word/document.xml 里的 w:p 段落。
 * 标题按 w:pStyle 的 Heading 级别或 w:outlineLvl 转成 Markdown 井号。
 */
function extractDocx(filePath) {
  const zip = openZip(filePath)
  const xml = zip.read('word/document.xml')
  if (!xml) throw new Error('不是有效的 docx：缺少 word/document.xml')
  const source = xml.toString('utf8')
  const paragraphs = []
  const blockPattern = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g
  let match
  while ((match = blockPattern.exec(source)) !== null) {
    const body = match[1]
    let level = 0
    const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(body)
    if (styleMatch) {
      const heading = /^heading\s*(\d)$/i.exec(styleMatch[1].trim())
      if (heading) level = Number(heading[1])
    }
    if (level === 0) {
      const outline = /<w:outlineLvl\b[^>]*w:val="(\d+)"/.exec(body)
      if (outline) level = Number(outline[1]) + 1
      if (level > 6) level = 0
    }
    const pieces = []
    const runPattern = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g
    let run
    while ((run = runPattern.exec(body)) !== null) {
      if (run[1] !== undefined) pieces.push(decodeXml(run[1]))
      else if (run[0].startsWith('<w:tab')) pieces.push('\t')
      else pieces.push('\n')
    }
    const line = pieces.join('').trim()
    if (!line) {
      paragraphs.push('')
      continue
    }
    paragraphs.push(level > 0 ? `${'#'.repeat(Math.min(level, 6))} ${line}` : line)
  }
  const text = tidyText(paragraphs.join('\n'))
  const title = firstHeading(paragraphs) || path.parse(filePath).name
  return {
    kind: 'docx',
    title,
    pages: paragraphs.filter((line) => line.trim()).length,
    chars: text.length,
    hasTextLayer: true,
    text,
    truncated: false,
    note: '',
  }
}

function firstHeading(lines) {
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line.trim())
    if (heading) return heading[1].trim().slice(0, 120)
  }
  return ''
}

/** pptx：按幻灯片编号取 a:t 文本；有备注时附在页尾。 */
function extractPptx(filePath) {
  const zip = openZip(filePath)
  const slideNames = zip
    .match(/^ppt\/slides\/slide\d+\.xml$/)
    .sort((a, b) => slideNumber(a) - slideNumber(b))
  if (slideNames.length === 0) throw new Error('不是有效的 pptx：找不到幻灯片')
  const notesByName = new Map(
    zip.match(/^ppt\/notesSlides\/notesSlide\d+\.xml$/).map((name) => [slideNumber(name), name]),
  )
  const sections = []
  for (let index = 0; index < slideNames.length; index += 1) {
    const xml = zip.read(slideNames[index])
    const slideText = xml ? shapeText(xml.toString('utf8')) : ''
    const notesXml = notesByName.get(index + 1) ? zip.read(notesByName.get(index + 1)) : null
    const notes = notesXml ? shapeText(notesXml.toString('utf8')) : ''
    const header = `### 第 ${index + 1} 页`
    const parts = [header]
    if (slideText) parts.push(slideText)
    if (notes) parts.push(`> 备注：${notes.replace(/\n/g, '\n> ')}`)
    sections.push(parts.join('\n'))
  }
  const text = tidyText(sections.join('\n\n'))
  const firstSlide = shapeText(zip.read(slideNames[0]).toString('utf8'))
  const title = (firstSlide.split('\n')[0] || path.parse(filePath).name).slice(0, 120)
  return {
    kind: 'pptx',
    title,
    pages: slideNames.length,
    chars: text.length,
    hasTextLayer: true,
    text,
    truncated: false,
    note: '',
  }
}

function slideNumber(name) {
  const match = /(\d+)\.xml$/.exec(name)
  return match ? Number(match[1]) : 0
}

/** 从 DrawingML 里按 a:p 取段落，a:t 取文本。 */
function shapeText(xml) {
  const paragraphs = []
  const blockPattern = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g
  let match
  while ((match = blockPattern.exec(xml)) !== null) {
    const body = match[1]
    const pieces = []
    const runPattern = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g
    let run
    while ((run = runPattern.exec(body)) !== null) {
      if (run[1] !== undefined) pieces.push(decodeXml(run[1]))
      else pieces.push('\n')
    }
    const line = pieces.join('').trim()
    if (line) paragraphs.push(line)
  }
  return paragraphs.join('\n')
}

let pdfjsPromise = null

/** 延迟加载 pdfjs-dist（ESM），只在真正要解析 PDF 时付出代价。 */
async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      let entry
      try {
        entry = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'legacy', 'build', 'pdf.mjs')
      } catch {
        entry = path.join(__dirname, '..', '..', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')
      }
      if (!fs.existsSync(entry)) throw new Error('缺少 pdfjs-dist，无法解析 PDF')
      return import(pathToFileURL(entry).href)
    })()
  }
  return pdfjsPromise
}

/** pdf：按页取文本层；页数/字数都设上限，扫描版会标 hasTextLayer=false。 */
async function extractPdf(filePath) {
  const pdfjs = await loadPdfjs()
  const data = new Uint8Array(fs.readFileSync(filePath))
  const doc = await pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    disableAutoFetch: true,
    verbosity: 0,
  }).promise
  try {
    const total = doc.numPages
    const limit = Math.min(total, MAX_PDF_PAGES)
    const sections = []
    let chars = 0
    for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent()
      let pageText = ''
      for (const item of content.items) {
        if (typeof item.str !== 'string' || item.str.length === 0) continue
        pageText += item.str
        pageText += item.hasEOL ? '\n' : ' '
      }
      pageText = tidyText(pageText)
      chars += pageText.length
      sections.push(`### 第 ${pageNumber} 页\n${pageText || '（本页没有文本层）'}`)
      page.cleanup()
      if (chars >= MAX_TEXT_CHARS) break
    }
    const text = tidyText(sections.join('\n\n')).slice(0, MAX_TEXT_CHARS)
    const hasTextLayer = chars >= MIN_TEXT_LAYER_CHARS_PER_PAGE * Math.max(1, Math.min(limit, 3))
    const meta = await doc.getMetadata().catch(() => null)
    const metaTitle = meta?.info?.Title?.trim?.() || ''
    const title = (metaTitle || firstHeading([text.slice(0, 200)]) || path.parse(filePath).name).slice(0, 120)
    return {
      kind: 'pdf',
      title,
      pages: total,
      chars: text.length,
      hasTextLayer,
      text,
      truncated: total > limit || chars >= MAX_TEXT_CHARS,
      note: hasTextLayer ? '' : '这份 PDF 没有可用的文本层（可能是扫描件），只能读到页数，读不到文字。',
    }
  } finally {
    try {
      if (typeof doc.destroy === 'function') await doc.destroy()
      else if (typeof doc.cleanup === 'function') await doc.cleanup()
    } catch {
      /* 关文档失败不影响抽取结果 */
    }
  }
}

/** 纯文本文件：直接读，去掉 BOM，超过上限则截断。 */
function extractPlainText(filePath) {
  const stat = fs.statSync(filePath)
  if (stat.size > MAX_TEXT_FILE_BYTES) {
    const buffer = fs.readFileSync(filePath).subarray(0, MAX_TEXT_FILE_BYTES)
    const text = tidyText(buffer.toString('utf8').replace(/^\uFEFF/, ''))
    return {
      kind: 'text',
      title: path.parse(filePath).name,
      pages: 1,
      chars: text.length,
      hasTextLayer: true,
      text,
      truncated: true,
      note: `文件超过 ${Math.round(MAX_TEXT_FILE_BYTES / 1024 / 1024)} MB，已截断。`,
    }
  }
  const text = tidyText(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
  return {
    kind: 'text',
    title: path.parse(filePath).name,
    pages: 1,
    chars: text.length,
    hasTextLayer: true,
    text,
    truncated: false,
    note: '',
  }
}

/**
 * 抽取一份材料的文本与元信息。
 * @param {string} filePath 绝对路径
 */
async function extractMaterial(filePath) {
  const stat = await fsp.stat(filePath)
  if (stat.isDirectory()) {
    return {
      kind: 'dir',
      title: path.basename(filePath),
      pages: 0,
      chars: 0,
      hasTextLayer: false,
      text: '',
      truncated: false,
      note: '目录需要用户自己展开选择具体文件。',
    }
  }
  if (stat.size > MAX_SOURCE_BYTES) {
    throw new Error(`文件过大（${Math.round(stat.size / 1024 / 1024)} MB），材料上限 ${MAX_SOURCE_BYTES / 1024 / 1024} MB`)
  }
  const kind = detectKind(filePath)
  if (kind === 'docx') return extractDocx(filePath)
  if (kind === 'pptx') return extractPptx(filePath)
  if (kind === 'pdf') return extractPdf(filePath)
  if (kind === 'image') {
    return {
      kind: 'image',
      title: path.basename(filePath),
      pages: 1,
      chars: 0,
      hasTextLayer: false,
      text: '',
      truncated: false,
      note: '图片没有文本层，用 material_view 让模型直接看图。',
    }
  }
  if (kind === 'text') return extractPlainText(filePath)
  const extension = path.extname(filePath).toLowerCase() || '无扩展名'
  return {
    kind: 'unsupported',
    title: path.basename(filePath),
    pages: 0,
    chars: 0,
    hasTextLayer: false,
    text: '',
    truncated: false,
    note: `暂不支持 ${extension}：目前能读 docx、pptx、pdf、图片和纯文本。`,
  }
}

/** 材料文件的内容指纹，用于判断索引是否过期。 */
function fileFingerprint(filePath) {
  const stat = fs.statSync(filePath)
  const hash = crypto.createHash('sha1')
  hash.update(`${stat.size}:${Math.round(stat.mtimeMs)}`)
  return { size: stat.size, mtimeMs: stat.mtimeMs, fingerprint: hash.digest('hex') }
}

module.exports = {
  detectKind,
  kindLabel,
  extractMaterial,
  fileFingerprint,
  KIND_LABELS,
  MAX_PDF_PAGES,
  MAX_TEXT_CHARS,
}
