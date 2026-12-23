import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getVersion: () => '0.1.0-test' } }))

import { BackupService } from './backup-service'
import { ZhijiDatabase } from './database'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('BackupService', () => {
  it('exports, validates, and restores the database and source archive', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-backup-test-'))
    directories.push(root)
    const sources = join(root, 'sources')
    mkdirSync(sources, { recursive: true })
    const database = new ZhijiDatabase(join(root, 'live.sqlite'))
    const source = database.createSource({
      kind: 'text',
      platform: 'local',
      title: '可恢复的信息源'
    })
    const sourceDirectory = join(sources, source.id)
    mkdirSync(sourceDirectory, { recursive: true })
    writeFileSync(join(sourceDirectory, 'article.txt'), '这段文字必须跟随备份恢复。', 'utf8')
    database.updateSource(source.id, { textPath: `/Users/example/sources/${source.id}/article.txt` })

    const backup = new BackupService(database, sources)
    const archivePath = join(root, 'memory.zhiji-backup')
    await backup.exportTo(archivePath)
    expect(existsSync(archivePath)).toBe(true)

    const staged = await backup.stageImport(archivePath)
    const restoredDatabasePath = join(root, 'restored', 'zhiji.sqlite')
    const restoredSourcesPath = join(root, 'restored', 'sources')
    mkdirSync(join(root, 'restored'), { recursive: true })
    BackupService.installStagedBackup({
      staged,
      databasePath: restoredDatabasePath,
      sourcesPath: restoredSourcesPath
    })

    const restored = new ZhijiDatabase(restoredDatabasePath)
    expect(restored.getSource(source.id)?.title).toBe('可恢复的信息源')
    expect(restored.getSource(source.id)?.textPath).toBe(join(restoredSourcesPath, source.id, 'article.txt'))
    restored.close()
    expect(readFileSync(join(restoredSourcesPath, source.id, 'article.txt'), 'utf8')).toContain('跟随备份恢复')
    database.close()
  })

  it('rolls back the original database if the source directory cannot be installed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-backup-rollback-'))
    directories.push(root)
    const sourcePath = join(root, 'donor-sources')
    mkdirSync(sourcePath)
    const donor = new ZhijiDatabase(join(root, 'donor.sqlite'))
    donor.createSource({ kind: 'text', platform: 'local', title: '备份资料' })
    const service = new BackupService(donor, sourcePath)
    const archive = join(root, 'backup.zhiji-backup')
    await service.exportTo(archive)
    const staged = await service.stageImport(archive)
    directories.push(staged.directory)
    donor.close()

    const livePath = join(root, 'live.sqlite')
    const live = new ZhijiDatabase(livePath)
    const original = live.createSource({ kind: 'text', platform: 'local', title: '原资料必须保留' })
    live.close()
    expect(() => BackupService.installStagedBackup({
      staged, databasePath: livePath, sourcesPath: join(root, 'nonexistent-parent', 'sources')
    })).toThrow()

    const recovered = new ZhijiDatabase(livePath)
    try {
      expect(recovered.getSource(original.id)?.title).toBe('原资料必须保留')
      expect(recovered.listSources()).toHaveLength(1)
      expect(recovered.integrityCheck()).toBe(true)
    } finally {
      recovered.close()
    }
  })
})
