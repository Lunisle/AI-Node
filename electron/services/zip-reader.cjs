'use strict'

/**
 * 最小 ZIP 读取器：只做 office 文档（docx/pptx）需要的两件事——
 * 列出中央目录、按名字取出一项并解压。
 *
 * 设计取舍：
 * - 不引第三方依赖，主进程（Electron asar）里可以直接跑；
 * - 只支持 stored(0) 与 deflate(8)，不支持加密、ZIP64、多卷；
 * - 所有尺寸都设上限，避免被畸形压缩包炸内存。
 */

const fs = require('node:fs')
const zlib = require('node:zlib')

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const EOCD_MIN_SIZE = 22
const EOCD_SEARCH_LIMIT = 65557
const DEFAULT_MAX_ENTRY_BYTES = 24 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 48 * 1024 * 1024

class ZipError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ZipError'
  }
}

/** 从缓冲区尾部找 EOCD 记录。 */
function findEndOfCentralDirectory(buffer) {
  const start = Math.max(0, buffer.length - EOCD_SEARCH_LIMIT)
  for (let offset = buffer.length - EOCD_MIN_SIZE; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  return -1
}

/**
 * 读取 ZIP 中央目录。
 * @param {Buffer} buffer
 * @returns {{ entries: Array<{name: string, method: number, compressedSize: number, size: number, localHeaderOffset: number}>, comment: string }}
 */
function readDirectory(buffer) {
  const eocd = findEndOfCentralDirectory(buffer)
  if (eocd < 0) throw new ZipError('不是有效的 ZIP 文件（找不到中央目录结束标记）')
  const total = buffer.readUInt16LE(eocd + 10)
  const directorySize = buffer.readUInt32LE(eocd + 12)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new ZipError('不支持 ZIP64 文档')
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new ZipError('ZIP 中央目录越界，文件可能已损坏')
  }

  const entries = []
  let cursor = directoryOffset
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new ZipError('ZIP 中央目录项损坏')
    }
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const size = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42)
    const nameStart = cursor + 46
    const name = buffer.toString('utf8', nameStart, nameStart + nameLength)
    entries.push({ name, method, compressedSize, size, localHeaderOffset })
    cursor = nameStart + nameLength + extraLength + commentLength
  }
  return { entries, comment: '' }
}

/**
 * 取出并解压单个条目。
 * @param {Buffer} buffer
 * @param {{name: string, method: number, compressedSize: number, size: number, localHeaderOffset: number}} entry
 * @returns {Buffer}
 */
function readEntry(buffer, entry) {
  const header = entry.localHeaderOffset
  if (header + 30 > buffer.length || buffer.readUInt32LE(header) !== LOCAL_SIGNATURE) {
    throw new ZipError(`ZIP 条目头损坏：${entry.name}`)
  }
  const nameLength = buffer.readUInt16LE(header + 26)
  const extraLength = buffer.readUInt16LE(header + 28)
  const dataStart = header + 30 + nameLength + extraLength
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > buffer.length) throw new ZipError(`ZIP 条目越界：${entry.name}`)
  const raw = buffer.subarray(dataStart, dataEnd)
  if (entry.method === 0) return Buffer.from(raw)
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, DEFAULT_MAX_ENTRY_BYTES) })
    } catch (error) {
      throw new ZipError(`解压失败：${entry.name}（${error.message}）`)
    }
  }
  throw new ZipError(`不支持的压缩方式 ${entry.method}：${entry.name}`)
}

/**
 * 打开一个 ZIP 文件，返回按名字读取条目的句柄。
 * @param {string} filePath
 * @param {{ maxEntryBytes?: number, maxTotalBytes?: number }} [options]
 */
function openZip(filePath, options = {}) {
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES
  const buffer = fs.readFileSync(filePath)
  const { entries } = readDirectory(buffer)
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  let inflatedBytes = 0

  return {
    names: entries.map((entry) => entry.name),
    has: (name) => byName.has(name),
    /** 读取并解压一个条目；不存在返回 null。 */
    read(name) {
      const entry = byName.get(name)
      if (!entry) return null
      if (entry.size > maxEntryBytes) {
        throw new ZipError(`压缩包内文件过大：${name}（${entry.size} 字节）`)
      }
      inflatedBytes += entry.size
      if (inflatedBytes > maxTotalBytes) {
        throw new ZipError('压缩包解压总量超过上限，已中止')
      }
      return readEntry(buffer, entry)
    },
    /** 按谓词筛出条目名，返回保持中央目录顺序的数组。 */
    match(pattern) {
      return entries.filter((entry) => pattern.test(entry.name)).map((entry) => entry.name)
    },
  }
}

module.exports = { openZip, readDirectory, readEntry, ZipError }
