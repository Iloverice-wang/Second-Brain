import { dirname } from 'node:path'
import { extractPaperLayout } from '../src/main/paper-layout'
import { ZhijiDatabase } from '../src/main/database'

const [databasePath, sourceId] = process.argv.slice(2)
if (!databasePath || !sourceId) {
  throw new Error('Usage: rebuild-paper-layout <database-path> <source-id>')
}

const database = new ZhijiDatabase(databasePath)
try {
  const source = database.getSource(sourceId)
  if (!source?.originalPath) throw new Error(`Paper source ${sourceId} has no original PDF`)
  const layout = await extractPaperLayout(source.originalPath, dirname(source.originalPath))
  database.replacePaperLayout({ sourceId, pages: layout.pages, blocks: layout.blocks })
  const reading = database.getPaperReading(sourceId)
  console.log(JSON.stringify({
    sourceId,
    layoutVersion: reading?.layoutVersion,
    pageCount: layout.pages.length,
    blockCount: layout.blocks.length,
    visuals: layout.pages.flatMap((page) =>
      (page.visuals ?? []).map((visual) => ({ page: page.pageNumber, ...visual }))
    )
  }, null, 2))
} finally {
  database.close()
}
