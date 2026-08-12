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
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
    for (const suffix of ['', '-wal', '-shm']) {
      const existing = `${input.databasePath}${suffix}`
      if (existsSync(existing)) rmSync(existing, { force: true })
    }
    copyFileSync(input.staged.databasePath, input.databasePath)
    if (existsSync(input.sourcesPath)) rmSync(input.sourcesPath, { recursive: true, force: true })
    if (existsSync(input.staged.sourcesPath)) {
      cpSync(input.staged.sourcesPath, input.sourcesPath, { recursive: true })
    } else {
      mkdirSync(input.sourcesPath, { recursive: true })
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
