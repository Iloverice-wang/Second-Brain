// Local-only administrative helper. Never import this module from the HTTP server.
import { DatabaseSync, backup } from 'node:sqlite'
import { createServer } from 'vite'
import { randomBytes, scryptSync, randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const [mode,dataPath,desktopPath]=process.argv.slice(2)
if (!['owner','trial'].includes(mode) || !dataPath || (mode==='owner' && !desktopPath)) throw Error('Usage: local-library.ts owner WEB_DATA DESKTOP_DATA | trial WEB_DATA')
process.umask(0o077)
const root=resolve(dataPath)
const accounts=new DatabaseSync(join(root,'accounts.sqlite'))
if(mode==='owner'){
  const username='sb-owner'
  if(accounts.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw Error('Owner already exists. Existing account untouched.')
  const id=randomUUID()
  const users=join(root,'users')
  const destination=join(users,id)
  const stage=mkdtempSync(join(users,'.library-migration-'))
  const desktop=resolve(desktopPath)
  const input=new DatabaseSync(join(desktop,'zhiji.sqlite'),{readOnly:true})
  try{await backup(input,join(stage,'library.sqlite'))}finally{input.close()}
  const db=new DatabaseSync(join(stage,'library.sqlite'))
  const rows=db.prepare('SELECT id,text_path,archived_html_path,screenshot_path,original_path FROM sources').all()
  const sourceRoot=join(desktop,'sources')
  for(const row of rows){
    const sourceId=String(row.id)
    if(!/^[a-f0-9-]{36}$/.test(sourceId)) throw Error('Unexpected source ID.')
    const folder=join(sourceRoot,sourceId)
    const stageFolder=join(stage,'sources',sourceId)
    const targetFolder=join(destination,'sources',sourceId)
    if(existsSync(folder)) cpSync(folder,stageFolder,{recursive:true,filter:p=>!lstatSync(p).isSymbolicLink()})
    const rebase=(old:unknown)=>{
      if(typeof old!=='string'||!old) return null
      const rel=relative(folder,old)
      if(!rel||rel==='..'||rel.startsWith('..'+sep)||!existsSync(join(stageFolder,rel))) return null
      return join(targetFolder,rel)
    }
    db.prepare('UPDATE sources SET text_path=?,archived_html_path=?,screenshot_path=?,original_path=? WHERE id=?')
      .run(rebase(row.text_path),rebase(row.archived_html_path),rebase(row.screenshot_path),rebase(row.original_path),sourceId)
  }
  db.exec('DELETE FROM settings; DELETE FROM inbox_items;')
  const counts=db.prepare('SELECT (SELECT COUNT(*) FROM sources) AS sources,(SELECT COUNT(*) FROM paper_metadata) AS papers,(SELECT COUNT(*) FROM knowledge_cards) AS cards').get()
  if(db.prepare('PRAGMA quick_check').get()?.quick_check!=='ok') throw Error('Invalid snapshot')
  db.close()
  const credentials=join(dirname(root),'专属账号-仅本人.txt')
  if(existsSync(credentials)) throw Error('Private handoff already exists.')
  const password=randomBytes(18).toString('base64url')
  const salt=randomBytes(16).toString('hex')
  const verifier=scryptSync(password,salt,64,{N:131072,r:8,p:1,maxmem:160*1024*1024}).toString('hex')
  renameSync(stage,destination)
  accounts.prepare('INSERT INTO users VALUES (?,?,?,?)').run(id,username,salt,verifier)
  writeFileSync(credentials,'Second Brain 本机专属账号\n用户名：'+username+'\n密码：'+password+'\n请勿分享此文件。\n',{flag:'wx',mode:0o600})
  console.log('Owner snapshot:',counts)
} else {
  const user=accounts.prepare('SELECT id FROM users WHERE username=?').get('sb-trial')
  if(!user) throw Error('Trial account not found.')
  const dir=join(root,'users',String(user.id))
  const vite=await createServer({configFile:false,server:{middlewareMode:true,ws:false},appType:'custom'})
  const {ZhijiDatabase}=await vite.ssrLoadModule('/src/main/database.ts')
  const db=new ZhijiDatabase(join(dir,'library.sqlite'))
  try {
    const items=[
      {id:'2211.17192',title:'Fast Inference from Transformers via Speculative Decoding',text:'投机解码用较小的草稿模型提出候选，再由目标模型批量验证。省下的串行调用需要抵过起草和验证的成本。',cards:[['投机解码','Speculative Decoding','关键不是永远多猜，而是在候选足够容易被接受时，用一次批量验证推进多个位置。'],['草稿接受率','Draft acceptance rate','接受较少时，草稿和验证仍需花费时间，因此应同时看端到端耗时。']]},
      {id:'2010.11929',title:'An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale',text:'Vision Transformer 将图像拆成固定大小的块，把每个块映射为向量序列，再用 Transformer 进行视觉建模。',cards:[['视觉 Transformer','Vision Transformer','ViT 把二维图像整理成 token 序列，注意力可在不同图像块之间传递信息。'],['图像块嵌入','Patch embedding','把图像分成块后，将每个块映射到模型使用的特征维度。位置信息另外提供。']]},
      {id:'2305.18290',title:'Direct Preference Optimization: Your Language Model is Secretly a Reward Model',text:'直接偏好优化用成对偏好样本训练语言模型，不必显式训练单独的奖励模型，再进行在线强化学习。',cards:[['直接偏好优化','DPO','给定同一个提示下更受偏好的回答和另一份回答，训练策略相对参考模型提高对前者的偏好。'],['偏好对','Preference pair','同一个提示下两个回答的相对评价。它提供的是顺序信号，不等同于两份绝对分数。']]}
    ]
    for(const item of items){
      const title='示例论文笔记 · '+item.title
      const link='https://arxiv.org/abs/'+item.id
      const source=db.listSources().find((s:any)=>s.title===title)||db.createSource({kind:'text',platform:'local',title})
      const folder=join(dir,'sources',source.id)
      mkdirSync(folder,{recursive:true})
      const textPath=join(folder,'article.txt'),archivedHtmlPath=join(folder,'article.html')
      const content='公开论文阅读样本 · 整理笔记，非原文翻译\n\n'+item.text+'\n\n论文原页：'+link
      const html='<p>公开论文阅读样本 · 整理笔记，非原文翻译</p><p>'+item.text+'</p><p><a href="'+link+'">查看 arXiv 论文原页</a></p>'
      writeFileSync(textPath,content);writeFileSync(archivedHtmlPath,html)
      db.updateSource(source.id,{textPath,archivedHtmlPath,content,html,status:'ready',excerpt:item.text,wordCount:content.length})
      const cards=item.cards.map(([title,alias,body])=>db.suggestExistingCard(title,[])||db.saveCardDraft({decision:'create',draft:{title,aliases:[alias],body,sourceId:source.id,anchor:null,relationTitles:[],suggestedExistingCardId:null,suggestedExistingCardTitle:null,confidence:1}}))
      if(!db.getCard(cards[0].id)?.relations.some((x:any)=>x.cardId===cards[1].id)) db.editRelation({cardId:cards[0].id,otherId:cards[1].id,type:'related'})
    }
    const first=db.suggestExistingCard('投机解码',[])
    if(first && !first.learningCount){
      const source=db.listSources().find((s:any)=>s.title.startsWith('示例论文笔记 · Fast Inference'))
      const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1)
      db.completeLearning(source.id,[first.id],yesterday)
    }
    console.log('Trial:',db.listSources().length,'sources,',db.listCards().length,'cards')
  }finally{db.close();await vite.close()}
}
accounts.close()
