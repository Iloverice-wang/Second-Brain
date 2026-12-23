import { app } from 'electron'
import { ZipArchive } from 'archiver'
import extract from 'extract-zip'
import {
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { ZhijiDatabase } from './database'

const manifestSchema = z.object({
  format: z.literal('zhiji-backup'),
  version: z.literal(1),
  appVersion: z.string(),
  createdAt: z.string()
})

export interface StagedBackup {
  directory: string
  databasePath: string
  sourcesPath: string
}

export class BackupService {
  constructor(
    private database: ZhijiDatabase,
    private sourcesPath: string
  ) {}

  async exportTo(destination: string): Promise<void> {
    mkdirSync(dirname(destination), { recursive: true })
    const staging = mkdtempSync(join(tmpdir(), 'zhiji-export-'))
    try {
      const databasePath = join(staging, 'database.sqlite')
      this.database.vacuumInto(databasePath)
      writeFileSync(
        join(staging, 'manifest.json'),
        JSON.stringify(
          {
            format: 'zhiji-backup',
            version: 1,
            appVersion: app.getVersion(),
            createdAt: new Date().toISOString()
          },
          null,
          2
        ),
        'utf8'
      )
      if (existsSync(this.sourcesPath)) cpSync(this.sourcesPath, join(staging, 'sources'), { recursive: true })
      await this.zipDirectory(staging, destination)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  async stageImport(backupPath: string): Promise<StagedBackup> {
    const staging = mkdtempSync(join(tmpdir(), 'zhiji-import-'))
    try {
      await extract(backupPath, { dir: staging })
      const manifestPath = join(staging, 'manifest.json')
      const databasePath = join(staging, 'database.sqlite')
      const sourcesPath = join(staging, 'sources')
      if (!existsSync(manifestPath) || !existsSync(databasePath)) throw new Error('备份缺少必要文件')
      manifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')))
      const candidate = new ZhijiDatabase(databasePath)
      const valid = candidate.integrityCheck()
      candidate.close()
      if (!valid) throw new Error('备份数据库完整性校验失败')
      return { directory: staging, databasePath, sourcesPath }
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
  }

  static installStagedBackup(input: {
    staged: StagedBackup
    databasePath: string
    sourcesPath: string
  }): void {
    // Older backup databases contain absolute paths from the exporting computer.
    // Rebase archived files against the restored source tree before installing.
    const restored = new ZhijiDatabase(input.staged.databasePath)
    try {
      for (const source of restored.listSources(Number.MAX_SAFE_INTEGER)) {
        const rebase = (value: string | null): string | null => {
          if (!value) return value
          const parts = value.split(/[\\/]/)
          const index = parts.lastIndexOf(source.id)
          if (index < 0) return value
          const tail = parts.slice(index + 1)
          const root = resolve(input.staged.sourcesPath, source.id)
          const candidate = resolve(root, ...tail)
          if (!candidate.startsWith(root + sep) || !existsSync(candidate)) return value
          return join(input.sourcesPath, source.id, ...tail)
        }
        restored.updateSource(source.id, {
          originalPath: rebase(source.originalPath),
          archivedHtmlPath: rebase(source.archivedHtmlPath),
          textPath: rebase(source.textPath),
          screenshotPath: rebase(source.screenshotPath)
        })
      }
    } finally {
      restored.close()
    }
    // Prepare both replacements on the destination volume before touching the
    // live library. Keep the old pair until every rename has succeeded.
    const transaction = mkdtempSync(join(dirname(input.databasePath), 'zhiji-restore-'))
    const incomingDatabase = join(transaction, 'incoming.sqlite')
    const incomingSources = join(transaction, 'incoming-sources')
    const moves: Array<[string, string]> = []
    let preserveTransaction = false
    const move = (from: string, to: string): void => {
      renameSync(from, to)
      moves.push([from, to])
    }
    try {
      copyFileSync(input.staged.databasePath, incomingDatabase)
      if (existsSync(input.staged.sourcesPath)) cpSync(input.staged.sourcesPath, incomingSources, { recursive: true })
      else mkdirSync(incomingSources)

      for (const suffix of ['', '-wal', '-shm']) {
        const existing = `${input.databasePath}${suffix}`
        if (existsSync(existing)) move(existing, join(transaction, `previous.sqlite${suffix}`))
      }
      if (existsSync(input.sourcesPath)) move(input.sourcesPath, join(transaction, 'previous-sources'))
      move(incomingDatabase, input.databasePath)
      move(incomingSources, input.sourcesPath)
    } catch (error) {
      for (const [from, to] of moves.reverse()) {
        try {
          renameSync(to, from)
        } catch {
          preserveTransaction = true
        }
      }
      if (preserveTransaction) {
        throw new Error(`恢复未完成，原资料已保留在 ${transaction}。请从恢复前备份重新导入。`, { cause: error })
      }
      throw error
    } finally {
      if (!preserveTransaction) rmSync(transaction, { recursive: true, force: true })
    }
    rmSync(input.staged.directory, { recursive: true, force: true })
  }

  private async zipDirectory(source: string, destination: string): Promise<void> {
    const output = createWriteStream(destination)
    const archive = new ZipArchive({ zlib: { level: 9 } })
    const completed = pipeline(archive, output)
    archive.directory(source, false)
    await archive.finalize()
    await completed
  }
}
