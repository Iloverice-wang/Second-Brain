import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Brain, LogOut, UserRound, X } from 'lucide-react'
import type { ImportResult, ZhijiApi } from '../src/shared/types'
import 'katex/dist/katex.min.css'
import '../src/renderer/src/styles.css'
import './web.css'

type Session = {username:string}
const App = lazy(() => import('../src/renderer/src/App'))
async function request<T>(path:string, input?:unknown): Promise<T> {
  const res = await fetch('/api/'+path,input === undefined ? {cache:'no-store'} :
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})
  if (res.status===401 && path==='rpc') window.dispatchEvent(new Event('second-brain:expired'))
  const value = await res.json()
  if (!res.ok) throw new Error(value.error || '请求未完成。')
  return value
}
const rpc = <T,>(name:string, ...args:unknown[])=>request<T>('rpc',{name,args})
const message = (error:unknown)=>error instanceof Error ? error.message : '操作未完成，请重试。'
async function importFiles(): Promise<ImportResult[]> {
  const files = await new Promise<File[]>((resolve)=>{
    const input=document.createElement('input')
    input.type='file';input.accept='.txt,.md';input.multiple=true
    input.addEventListener('change',()=>resolve(Array.from(input.files || [])),{once:true})
    input.addEventListener('cancel',()=>resolve([]),{once:true})
    input.click()
  })
  const results=[]
  for(const file of files){
    if (!/\.(txt|md)$/i.test(file.name) || file.size>240000) throw Error('请选择不超过 240 KB 的 TXT 或 Markdown。')
    results.push(await rpc<ImportResult>('importText',file.name.replace(/\.(txt|md)$/i,''),await file.text()))
  }
  return results
}
const noop = ()=>()=>{}
const overrides = { platform:/Mac|iPhone|iPad/i.test(navigator.userAgent)?'darwin':'win32',
  onInboxChanged:noop,onUiScaleChanged:noop,onChatEvent:noop,importFiles,
  revealDataFolder:()=>Promise.resolve(),
  setUiScale:async (value:number)=>{const scale=await rpc<number>('setUiScale',value); document.documentElement.style.setProperty('zoom',String(scale));return scale}
}
window.zhiji = new Proxy(overrides,{
  get(target,key) {
    if (typeof key !== 'string') return undefined
    if (Object.hasOwn(target,key)) return target[key as keyof typeof target]
    return (...args:unknown[])=>rpc(key,...args)
  }
}) as unknown as ZhijiApi

function Login({onLogin, initialError}:{onLogin:(s:Session)=>void;initialError:string}) {
  const [register,setRegister]=useState(false),[error,setError]=useState(initialError),[busy,setBusy]=useState(false)
  const submit=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();setError('');setBusy(true)
    const form=new FormData(e.currentTarget)
    try {onLogin(await request<Session>(register?'register':'login',{username:form.get('username'),password:form.get('password')}))}
    catch(error){setError(message(error));setBusy(false)}
  }
  return <main className="sb-auth">
    <header><span className="brand-mark"><Brain size={23} strokeWidth={1.8}/></span><strong>Second Brain</strong></header>
    <section aria-labelledby="login-title">
      <h1 id="login-title">{register?'创建账户':'登录'}</h1>
      <p>{register?'新账户从空的知识库开始。':'登录后打开你的资料、知识卡和复习记录。'}</p>
      <form key={String(register)} onSubmit={submit}>
        <label>用户名<input name="username" autoComplete="username" required minLength={3} maxLength={40} /></label>
        <label>密码<input name="password" type="password" autoComplete={register?'new-password':'current-password'} required minLength={12} maxLength={128}/></label>
        {register && <small>用户名使用英文字母、数字或 ._-，密码至少 12 位。</small>}
        {error && <p role="alert">{error}</p>}
        <button className="button primary" disabled={busy} type="submit">{busy?'请稍候…':register?'创建账户':'登录'}</button>
      </form>
      <button className="text-button" disabled={busy} onClick={()=>{setRegister(!register);setError('')}}>{register?'已有账户？返回登录':'没有账户？创建账户'}</button>
    </section>
  </main>
}

function Workspace({user,logout}:{user:Session;logout:()=>Promise<void>}) {
  const [open,setOpen]=useState(false),[feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false),[revision,refresh]=useState(0)
  useEffect(()=>{void rpc<{uiScale:number}>('getSettings').then(({uiScale})=>document.documentElement.style.setProperty('zoom',String(uiScale))).catch(()=>{})},[])
  async function add(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();setBusy(true);setFeedback('')
    const element=e.currentTarget
    const f=new FormData(element)
    try {
      const {source}=await rpc<ImportResult>('importText',f.get('title'),f.get('content'))
      const concept=String(f.get('concept') || '').trim()
      if(concept) {
        try {await rpc('confirmCards',{sourceId:source.id,changes:[{decision:'create',draft:{
          title:concept,body:String(f.get('card') || '').trim(),aliases:[],relationTitles:[],sourceId:source.id,anchor:null,
          suggestedExistingCardId:null,suggestedExistingCardTitle:null,confidence:1
        }}],...(f.get('learned')?{completeWith:[]}:{})})}
        catch (error) {element.reset();refresh(x=>x+1);setFeedback('资料已存，知识卡未保存。'+message(error));return}
      }
      element.reset();refresh(x=>x+1);setFeedback(concept?'资料和知识卡已保存。':'资料已保存。')
    }catch(error){setFeedback(message(error))}
    finally{setBusy(false)}
  }
  return <>
    <Suspense fallback={<main className="sb-auth"><p role="status">正在打开工作台…</p></main>}><App key={revision}/></Suspense>
    <button type="button" className="sb-user button ghost" aria-label="我的账户" aria-expanded={open} onClick={()=>setOpen(!open)}><UserRound size={15}/></button>
    {open && <section className="sb-account" aria-label="我的账户">
      <div className="sb-account-head"><strong>{user.username}</strong><button type="button" className="icon-button" aria-label="关闭账户面板" onClick={()=>setOpen(false)}><X size={16}/></button></div>
      <form onSubmit={add}>
        <h2>添加文字资料</h2>
        <label>标题<input name="title" required maxLength={180}/></label>
        <label>正文<textarea name="content" rows={4} required maxLength={180000}/></label>
        <details><summary>同时写一张知识卡（可选）</summary><label>概念名称<input name="concept" maxLength={180}/></label><label>卡片正文<textarea name="card" rows={3} maxLength={12000}/></label><label className="sb-check"><input name="learned" type="checkbox"/> 将这张卡标为本次已学</label></details>
        <button className="button primary" disabled={busy} type="submit">保存到我的知识库</button>
      </form>
      <p role="status">{feedback}</p>
      <button className="button ghost" disabled={busy} onClick={async()=>{setBusy(true);try{await logout()}catch(error){setFeedback(message(error));setBusy(false)}}}><LogOut size={15}/>退出登录</button>
    </section>}
  </>
}

function Root(){
  const [user,setUser]=useState<Session|null|undefined>(undefined),[error,setError]=useState('')
  useEffect(()=>{
    let current=true
    const expired=()=>{document.documentElement.style.removeProperty('zoom');setError('登录已过期，请重新登录。');setUser(null)}
    window.addEventListener('second-brain:expired',expired)
    void request<Session|null>('session').then(s=>{if(current)setUser(s)}).catch(()=>{if(current){setError('无法连接账号服务，请确认服务已启动。');setUser(null)}})
    return ()=>{current=false;window.removeEventListener('second-brain:expired',expired)}
  },[])
  if(user===undefined)return <main className="sb-auth"><p role="status">正在检查登录状态…</p></main>
  if(!user)return <Login onLogin={setUser} initialError={error}/>
  return <Workspace key={user.username} user={user} logout={async()=>{
    await request('logout',{});document.documentElement.style.removeProperty('zoom');setError('');setUser(null)
  }}/>
}
document.documentElement.dataset.secondBrainWeb = 'true'
createRoot(document.getElementById('root')!).render(<Root/>)
