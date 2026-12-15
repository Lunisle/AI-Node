'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

/**
 * 记录文件（`{version, updatedAt, value}`）的通用读写实现。
 *
 * 工作区内部记录（`.ainote/data/*.json`）与全局库（`userData/library/*.json`）
 * 共用这一份：原子写、版本比较、单实例内写队列。两边只差一个错误类型与
 * 文案前缀，避免两套原子写代码各自腐化。
 */

class RecordError extends Error {
  constructor(reason, message) {
    super(message || reason)
    this.name = 'RecordError'
    this.reason = reason
  }
}

function isRecord(value) {
  return Boolean(value)
    && typeof value === 'object'
    && Number.isInteger(value.version)
    && value.version > 0
    && Object.prototype.hasOwnProperty.call(value, 'value')
}

async function replaceFile(temp, target) {
  try {
    await fs.rename(temp, target)
  } catch (error) {
    if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error
    // Windows 上目标文件偶尔不允许直接覆盖；退化为先删后改名。
    // 这一分支不是原子的，但只在系统拒绝覆盖时走。
    await fs.rm(target, { force: true })
    await fs.rename(temp, target)
  }
}

async function atomicWriteFile(target, text) {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  let handle
  try {
    handle = await fs.open(temp, 'wx', 0o600)
    await handle.writeFile(text, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await replaceFile(temp, target)
  } catch (error) {
    if (handle) {
      try { await handle.close() } catch { /* 已关闭 */ }
    }
    try { await fs.rm(temp, { force: true }) } catch { /* 清理失败不掩盖原错误 */ }
    throw error
  }
}

/**
 * @param {string} baseDir 记录目录（绝对路径）
 * @param {{label?: string, errorClass?: Function, corruptPrefix?: string}} options
 *   label 用于错误文案，如“工作区记录”“全局技能库”；errorClass 由调用方传入，
 *   保证 `instanceof` 判断不变。
 */
function createRecordStore(baseDir, options = {}) {
  const errorClass = options.errorClass || RecordError
  const label = options.label || '记录'
  const fail = (reason, message) => {
    const error = new errorClass(reason, message)
    return error
  }
  const base = path.resolve(baseDir)
  let queue = Promise.resolve()

  function resolve(relative) {
    if (typeof relative !== 'string' || !relative.trim()) {
      throw fail('INVALID_INPUT', '缺少记录路径')
    }
    const target = path.resolve(base, relative)
    const rel = path.relative(base, target)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw fail('PERMISSION_DENIED', `${label}路径超出了存储目录`)
    }
    return target
  }

  async function read(relative) {
    const target = resolve(relative)
    let text
    try {
      text = await fs.readFile(target, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return null
      if (error.code === 'EACCES' || error.code === 'EPERM') {
        throw fail('PERMISSION_DENIED', `没有权限读取${label}`)
      }
      throw error
    }

    let record
    try {
      record = JSON.parse(text)
    } catch {
      await backupCorrupt(target)
      throw fail('CONFLICT', `${label}损坏：${relative}`)
    }
    if (!isRecord(record)) {
      await backupCorrupt(target)
      throw fail('CONFLICT', `${label}格式不正确：${relative}`)
    }
    return record
  }

  async function backupCorrupt(target) {
    try {
      // 固定后缀，避免反复读取同一份坏文件时堆出许多备份。
      await fs.copyFile(target, `${target}.corrupt`)
    } catch {
      // 备份是尽力而为，失败不掩盖原始错误。
    }
  }

  function write(relative, value, writeOptions = {}) {
    const run = queue.then(() => writeNow(relative, value, writeOptions))
    queue = run.then(() => {}, () => {})
    return run
  }

  async function writeNow(relative, value, { expectedVersion = 0 } = {}) {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
      throw fail('INVALID_INPUT', 'expectedVersion 必须是非负整数')
    }
    if (value === undefined) {
      throw fail('INVALID_INPUT', '记录内容不能是 undefined')
    }

    const target = resolve(relative)
    await fs.mkdir(base, { recursive: true })

    const current = await read(relative)
    const currentVersion = current ? current.version : 0
    if (currentVersion !== expectedVersion) {
      throw fail(
        'CONFLICT',
        `记录已被其他写入修改（期望版本 ${expectedVersion}，实际 ${currentVersion}）`,
      )
    }

    const next = {
      version: currentVersion + 1,
      updatedAt: new Date().toISOString(),
      value,
    }
    await atomicWriteFile(target, `${JSON.stringify(next, null, 2)}\n`)
    return next
  }

  function remove(relative, removeOptions = {}) {
    const run = queue.then(() => removeNow(relative, removeOptions))
    queue = run.then(() => {}, () => {})
    return run
  }

  async function removeNow(relative, { expectedVersion } = {}) {
    if (!Number.isInteger(expectedVersion)) {
      throw fail('INVALID_INPUT', '删除记录必须提供 expectedVersion')
    }
    const target = resolve(relative)
    const current = await read(relative)
    if (!current) throw fail('NOT_FOUND', '记录不存在')
    if (current.version !== expectedVersion) {
      throw fail('CONFLICT', '记录版本不一致，未删除')
    }
    await fs.rm(target, { force: true })
  }

  return {
    dir: base,
    resolve,
    read,
    write,
    writeNow,
    remove,
    removeNow,
    exists: async (relative) => (await read(relative)) !== null,
  }
}

module.exports = {
  RecordError,
  isRecord,
  createRecordStore,
  atomicWriteFile,
  replaceFile,
}
