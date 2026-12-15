'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const {
  createRecordStore,
  atomicWriteFile,
  replaceFile,
} = require('./record-store.cjs')

const DATA_DIR = path.join('.ainote', 'data')
const LOCK_NAME = '.writer.lock'

class StorageError extends Error {
  constructor(reason, message) {
    super(message || reason)
    this.name = 'StorageError'
    this.reason = reason
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

/**
 * 工作区内部记录（D4）的最小存储层。
 *
 * 记录本身（原子写、版本比较、损坏备份）由 `record-store.cjs` 提供，这里
 * 只负责三件事：把根目录定位到 `<工作区>/.ainote/data/`、单写者锁
 * `.writer.lock`（按 PID 判断是否崩溃残留）、以及沿用 `StorageError` 类型。
 *
 * 这不是跨机器锁，也不保护工作区外的文件。
 */
class Storage {
  constructor(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) {
      throw new StorageError('INVALID_INPUT', '工作区必须是绝对路径')
    }
    this.root = path.resolve(root)
    this.dataDir = path.join(this.root, DATA_DIR)
    this.lockPath = path.join(this.dataDir, LOCK_NAME)
    this.locked = false
    this.owner = null
    this.records = createRecordStore(this.dataDir, {
      label: '工作区记录',
      errorClass: StorageError,
    })
  }

  resolve(relative) {
    return this.records.resolve(relative)
  }

  async ensureDataDir() {
    await fs.mkdir(this.dataDir, { recursive: true })
    return this.dataDir
  }

  read(relative) {
    return this.records.read(relative)
  }

  write(relative, value, options = {}) {
    return this.records.write(relative, value, options)
  }

  writeNow(relative, value, options = {}) {
    return this.records.writeNow(relative, value, options)
  }

  remove(relative, options = {}) {
    return this.records.remove(relative, options)
  }

  removeNow(relative, options = {}) {
    return this.records.removeNow(relative, options)
  }

  atomicWrite(target, text) {
    return atomicWriteFile(target, text)
  }

  replace(temp, target) {
    return replaceFile(temp, target)
  }

  async acquireWriter(owner = 'app') {
    if (this.locked) return this
    await this.ensureDataDir()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const payload = JSON.stringify({
        pid: process.pid,
        owner,
        startedAt: new Date().toISOString(),
      })
      try {
        await fs.writeFile(this.lockPath, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
        this.locked = true
        this.owner = owner
        return this
      } catch (error) {
        if (error.code === 'EACCES' || error.code === 'EPERM') {
          throw new StorageError('NOT_WRITABLE', '工作区内部记录目录不可写')
        }
        if (error.code !== 'EEXIST') throw error

        let held = null
        try {
          held = JSON.parse(await fs.readFile(this.lockPath, 'utf8'))
        } catch {
          // 锁文件损坏时按上一次崩溃处理，删除后重试一次。
        }
        if (held && held.pid === process.pid) {
          throw new StorageError('BUSY', '当前进程已经持有该工作区的写入锁')
        }
        if (held && isProcessAlive(held.pid)) {
          throw new StorageError('BUSY', '另一个进程正在使用该工作区')
        }
        await fs.rm(this.lockPath, { force: true })
      }
    }
    throw new StorageError('BUSY', '无法取得工作区写入锁')
  }

  async releaseWriter() {
    if (!this.locked) return
    this.locked = false
    const owner = this.owner
    this.owner = null
    try {
      const held = JSON.parse(await fs.readFile(this.lockPath, 'utf8'))
      if (held.pid === process.pid && held.owner === owner) {
        await fs.rm(this.lockPath, { force: true })
      }
    } catch {
      // 锁已经被清理或损坏；释放操作保持幂等。
    }
  }
}

module.exports = {
  Storage,
  StorageError,
  DATA_DIR,
  LOCK_NAME,
}
