import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomBytes, randomUUID, scrypt, createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { resolve, join, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ZhijiDatabase } from '../src/main/database'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const derive = (password: string, salt: string) => new Promise<Buffer>((ok, fail) => {
  scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
    (error, key) => error ? fail(error) : ok(key))
})
class RequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}
const string = (x: unknown, max: number) => {
  if (typeof x !== 'string' || x.length > max) throw new RequestError('输入不符合要求。')
  return x
}
async function body(req: IncomingMessage) {
  if (req.headers['content-type'] !== 'application/json') throw new RequestError('请求格式不正确。', 415)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 1024 * 1024) throw new RequestError('请求太大。', 413)
    chunks.push(chunk)
  }
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new RequestError('无效请求。') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestError('无效请求。')
  return value
}
const mime: Record<string,string> = {html:'text/html; charset=utf-8', js:'text/javascript; charset=utf-8', css:'text/css; charset=utf-8', woff2:'font/woff2',woff:'font/woff',ttf:'font/ttf',svg:'image/svg+xml'}
const desktopOnly = '此功能依赖桌面环境，网页版暂未接入。'
const noBrowser = { visible: false, url: '', canGoBack: false, canGoForward: false, loading: false }

function rpc(db: ZhijiDatabase, dir: string, name: string, args: any[]) {
  switch (name) {
    case 'dashboard': return db.getDashboard()
    case 'listInbox': return db.listInbox()
    case 'dismissInboxItem': return db.dismissInboxItem(string(args[0],100))
    case 'listSources': return db.listSources()
    case 'getSource': return db.getSourceDetail(string(args[0],100))
    case 'removeSource': return db.removeSource(string(args[0],100))
    case 'recordReading': return db.recordReading(string(args[0],100))
    case 'listCards': return db.listCards()
    case 'getCard': return db.getCard(string(args[0],100))
    case 'cardResearch': return db.cardResearch(string(args[0],100))
    case 'connectionPath': return db.connectionPath(string(args[0],100),string(args[1],100))
    case 'confirmCards': return db.confirmCards(args[0])
    case 'updateCardKnowledgePath': return db.updateCardKnowledgePath(args[0])
    case 'editRelation': return db.editRelation(args[0])
    case 'completeLearning': return db.completeLearning(args[0].sourceId,args[0].cardIds)
    case 'search': return db.search(string(args[0],500))
    case 'getReviewQueue': return db.getReviewQueue(db.getSettings().reviewDailyTarget)
    case 'submitReview': return db.submitReview(args[0])
    case 'getSettings': return db.getSettings()
    case 'saveSettings': return db.saveSettings(args[0])
    case 'setUiScale': return db.saveUiScale(args[0])
    case 'listCodexModels': return []
    case 'getWeixinStatus': return { configured:false, state:'disconnected', accountHint:null, lastReceivedAt:null, lastError:null, launchAtLogin:false }
    case 'getSourceKnowledgeDrafts': return db.getSourceAnalysis(string(args[0],100))
    case 'browserState': case 'hideBrowser': case 'showBrowser': return noBrowser
    case 'browserSelection': return ''
    case 'setBrowserBounds': return null
    case 'importText': {
      const title = string(args[0],180).trim(), content = string(args[1],240000).trim()
      if (!title || !content) throw new RequestError('标题和正文不能为空。')
      const source = db.createSource({ kind:'text', platform:'local', title })
      const textPath = join(dir, source.id + '.txt')
      const archivedHtmlPath = join(dir, source.id + '.html')
      const html = content.split(/\n{2,}/).map((paragraph) => '<p>' + paragraph.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>') + '</p>').join('')
      writeFileSync(textPath,content,{mode:0o600,flag:'wx'})
      writeFileSync(archivedHtmlPath,html,{mode:0o600,flag:'wx'})
      db.updateSource(source.id,{ textPath,archivedHtmlPath,content,html,status:'ready',excerpt:content.slice(0,200),wordCount:content.length })
      return { source: db.getSource(source.id) }
    }
    case 'getPaperReading': return db.getPaperReading(string(args[0],100))
    default: throw new RequestError(desktopOnly, 501)
  }
}

export function createHandler(root:string, origin:URL, assets:string) {
  mkdirSync(root, {recursive:true,mode:0o700})
  const accounts = new DatabaseSync(join(root,'accounts.sqlite'))
  accounts.exec('PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);')
  type Account = {id:string;username:string;salt:string;verifier:string}
  const cookie = origin.protocol === 'https:' ? '__Host-second-brain' : 'second-brain-local'
  const flags = '; Path=/; HttpOnly; SameSite=Strict' + (origin.protocol === 'https:' ? '; Secure' : '')
  const duration = 7 * 24 * 60 * 60
  const attempts = new Map<string,{count:number;until:number}>()
  let hashing = 0
  const registrationAllowed = process.env.SECOND_BRAIN_REGISTRATION !== 'closed'
  return async (req:IncomingMessage,res:ServerResponse) => {
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    const json = (status:number,value:unknown) => {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
      res.end(JSON.stringify(value ?? null))
    }
    try {
      const path = new URL(req.url || '/', origin).pathname
      if (req.method === 'GET' && path === '/healthz') {
        accounts.prepare('SELECT 1').get()
        return json(200, {ok:true})
      }
      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET') throw new RequestError('不支持的方法。',405)
        const file = path === '/' || path === '/index.html' ? 'index.html' : path.slice(1)
        if (file !== 'index.html' && !/^assets\/[a-zA-Z0-9_.-]+$/.test(file)) throw new RequestError('页面不存在。',404)
        let data
        try { data = readFileSync(resolve(assets,file)) } catch { throw new RequestError('页面不存在。',404) }
        res.writeHead(200,{'Content-Type':mime[file.split('.').pop() || ''] || 'application/octet-stream'})
        return res.end(data)
      }
      if (req.method !== 'GET' && (req.method !== 'POST' || req.headers.origin !== origin.origin)) throw new RequestError('拒绝跨站请求。',403)
      const token = req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1) || ''
      const session = /^[a-f0-9]{64}$/.test(token) ? hash(token) : ''
      const user = session ? accounts.prepare('SELECT u.id,u.username FROM sessions s JOIN users u ON s.user_id=u.id WHERE token=? AND expires>?').get(session,Date.now()) as Pick<Account,'id'|'username'> | undefined : undefined
      if (req.method==='GET' && path==='/api/session') return json(200,user ? {username:user.username} : null)
      if (req.method==='GET' && path.startsWith('/api/assets/')) {
        if (!user) throw new RequestError('请先登录。',401)
        const parts=path.slice('/api/assets/'.length).split('/').map(decodeURIComponent)
        const [sourceId,...files]=parts
        if (!/^[a-f0-9-]{36}$/.test(sourceId) || !files.length || files.some(part=>!/^[-\w.]+$/.test(part)||part==='.'||part==='..')) throw new RequestError('找不到图片。',404)
        const type:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif'}
        const contentType=type[files.at(-1)!.split('.').at(-1)!.toLowerCase()]
        if (!contentType) throw new RequestError('找不到图片。',404)
        const owner=join(root,'users',user.id,'sources')
        let file:string,size:number
        try {
          const base=join(owner,sourceId)
          file=realpathSync(join(base,...files))
          if (!file.startsWith(base+sep)) throw Error('outside source')
          const stat=statSync(file)
          if (!stat.isFile()) throw Error('not a file')
          size=stat.size
        } catch { throw new RequestError('找不到图片。',404) }
        res.writeHead(200,{'Content-Type':contentType,'Content-Length':size,'Cache-Control':'private, no-store'})
        const stream=createReadStream(file)
        stream.on('error',()=>res.destroy())
        res.on('close',()=>stream.destroy())
        stream.pipe(res)
        return
      }
      if (req.method!=='POST') throw new RequestError('不支持的方法。',405)
      const input = await body(req)
      if (path==='/api/login' || path==='/api/register') {
        if (path==='/api/register' && !registrationAllowed) throw new RequestError('当前仅开放试用账号，注册暂未开放。',403)
        const username=string(input.username,40).trim().toLowerCase(), password=string(input.password,128)
        if (!/^[a-z0-9][a-z0-9_.-]{2,39}$/.test(username) || password.length<12) throw new RequestError('用户名使用 3–40 位英文字母、数字或 ._-；密码至少 12 位。')
        const now=Date.now()
        for(const [key,value] of attempts) if(value.until<=now) attempts.delete(key)
        const ip=req.socket.remoteAddress || 'unknown', key=ip+'|'+username
        const recent=attempts.get(key) || {count:0,until:now+60_000}
        const shared=attempts.get(ip) || {count:0,until:now+60_000}
        if(recent.count>=8 || shared.count>=25 || hashing>=2) throw new RequestError('请稍后再试。',429)
        recent.count++; shared.count++; attempts.set(key,recent); attempts.set(ip,shared)
        const previous=accounts.prepare('SELECT * FROM users WHERE username=?').get(username) as Account|undefined
        const salt=previous?.salt || randomBytes(16).toString('hex')
        let verifier:Buffer
        hashing++
        try { verifier=await derive(password,salt) } finally { hashing-- }
        let id=previous?.id
        if(path==='/api/register'){
          if(previous) throw new RequestError('该用户名已存在。',409)
          id=randomUUID()
          if(!accounts.prepare('INSERT OR IGNORE INTO users VALUES (?,?,?,?)').run(id,username,salt,verifier.toString('hex')).changes) throw new RequestError('该用户名已存在。',409)
        } else if(!previous || !timingSafeEqual(Buffer.from(previous.verifier,'hex'),verifier)) {
          throw new RequestError('用户名或密码不正确。',401)
        }
        const next=randomBytes(32).toString('hex')
        accounts.prepare('DELETE FROM sessions WHERE token=? OR expires<=?').run(session,Date.now())
        accounts.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash(next),id!,Date.now()+duration*1000)
        res.setHeader('Set-Cookie',cookie+'='+next+flags+'; Max-Age='+duration)
        return json(200,{username})
      }
      if(!user) throw new RequestError('请先登录。',401)
      if(path==='/api/logout'){
        accounts.prepare('DELETE FROM sessions WHERE token=?').run(session)
        res.setHeader('Set-Cookie',cookie+'='+flags+'; Max-Age=0')
        return json(200,null)
      }
      if(path!=='/api/rpc' || !Array.isArray(input.args)) throw new RequestError('未知请求。',404)
      const dir=join(root,'users',user.id)
      const db=new ZhijiDatabase(join(dir,'library.sqlite'))
      try { return json(200,rpc(db,dir,string(input.name,100),input.args)) } finally {db.close()}
    } catch(error) {
      if(error instanceof RequestError) return json(error.status,{error:error.message})
      if(!res.headersSent) return json(400,{error:'操作未完成，请核对输入或重试。'})
      res.end()
    }
  }
}
