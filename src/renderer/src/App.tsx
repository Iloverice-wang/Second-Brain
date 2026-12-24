import { useCallback, useEffect, useState } from 'react'
import {
  BookOpenText,
  Brain,
  Clock3,
  Inbox,
  Home,
  Library,
  Search,
  Settings,
  Sparkles
} from 'lucide-react'
import type { KnowledgeCard, Source } from '../../shared/types'
import { HomeView } from './views/HomeView'
import { LearningWorkspace } from './views/LearningWorkspace'
import { LibraryView } from './views/LibraryView'
import { ReviewView } from './views/ReviewView'
import { SettingsView } from './views/SettingsView'
import { InboxView } from './views/InboxView'

export type Route = 'home' | 'inbox' | 'learn' | 'library' | 'review' | 'settings'

interface Toast {
  id: number
  message: string
  tone: 'neutral' | 'success' | 'error'
}

const navItems: Array<{ route: Route; label: string; icon: typeof Home }> = [
  { route: 'home', label: '首页', icon: Home },
  { route: 'inbox', label: '待学习', icon: Inbox },
  { route: 'library', label: '知识库', icon: Library },
  { route: 'review', label: '复习', icon: Clock3 },
  { route: 'settings', label: '设置', icon: Settings }
]

export default function App() {
  const [route, setRoute] = useState<Route>('home')
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null)
  const [activeSourceQuote, setActiveSourceQuote] = useState<string | null>(null)
  const [activeCardId, setActiveCardId] = useState<string | null>(null)
  const [libraryMode, setLibraryMode] = useState<'sources' | 'cards'>('sources')
  const [toast, setToast] = useState<Toast | null>(null)
  const [inboxCount, setInboxCount] = useState(0)

  const goToSettings = useCallback(() => setRoute('settings'), [])

  const notify = useCallback((message: string, tone: Toast['tone'] = 'neutral') => {
    const next = { id: Date.now(), message, tone }
    setToast(next)
    window.setTimeout(() => setToast((current) => (current?.id === next.id ? null : current)), 3600)
  }, [])

  const openSource = useCallback((source: Source | string, quote: string | null = null) => {
    const id = typeof source === 'string' ? source : source.id
    setActiveSourceId(id)
    void window.zhiji.recordReading(id).catch(() => notify('本次阅读记录未保存', 'error'))
    setActiveSourceQuote(quote)
    setActiveCardId(null)
    setRoute('learn')
  }, [notify])

  const openCard = useCallback((card: KnowledgeCard | string) => {
    setActiveCardId(typeof card === 'string' ? card : card.id)
    setLibraryMode('cards')
    setRoute('library')
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((window.zhiji.platform === 'darwin' ? event.metaKey : event.ctrlKey) && event.key.toLocaleLowerCase() === 'k') {
        event.preventDefault()
        setRoute('home')
        window.setTimeout(() => document.querySelector<HTMLInputElement>('[data-global-search]')?.focus(), 0)
      }
      if ((window.zhiji.platform === 'darwin' ? event.metaKey : event.ctrlKey) && event.key.toLocaleLowerCase() === 'o') {
        event.preventDefault()
        void window.zhiji.importFiles().then((results) => {
          if (results[0]) openSource(results[0].source)
        }).catch(() => notify('未能导入所选文件', 'error'))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [notify, openSource])

  useEffect(() => {
    void window.zhiji.dashboard().then((data) => setInboxCount(data.inboxCount)).catch(() => {})
    return window.zhiji.onInboxChanged(setInboxCount)
  }, [])

  return (
    <div className="app-shell">
      <aside className="nav-rail" aria-label="主导航">
        <button className="brand-mark" onClick={() => setRoute('home')} aria-label="Second Brain首页">
          <Brain size={21} strokeWidth={1.8} />
        </button>
        <nav>
          {navItems.map((item) => {
            const Icon = item.icon
            return (
              <button
                key={item.route}
                className={route === item.route ? 'nav-item is-active' : 'nav-item'}
                onClick={() => setRoute(item.route)}
                aria-current={route === item.route ? 'page' : undefined}
                title={item.label}
              >
                <Icon size={19} strokeWidth={1.8} />
                <span>{item.label}</span>
                {item.route === 'inbox' && inboxCount > 0 ? (
                  <span className="nav-count" aria-label={`${inboxCount} 条待学习`}>{Math.min(inboxCount, 99)}</span>
                ) : null}
              </button>
            )
          })}
        </nav>
        <div className="nav-rail-spacer" />
        <div className="nav-hint" title={window.zhiji.platform === 'darwin' ? '全局搜索：⌘K' : '全局搜索：Ctrl+K'}>
          <Search size={16} />
          <span>{window.zhiji.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}</span>
        </div>
      </aside>

      <main className={route === 'learn' ? 'app-main learning-main' : 'app-main'}>
        {route === 'home' && (
          <HomeView
            onOpenSource={openSource}
            onOpenCard={openCard}
            onOpenLibrary={(mode) => {
              setLibraryMode(mode)
              setRoute('library')
            }}
            onReview={() => setRoute('review')}
            notify={notify}
          />
        )}
        {route === 'inbox' && (
          <InboxView onOpenSource={openSource} notify={notify} onCountChange={setInboxCount} />
        )}
        {route === 'learn' && activeSourceId && (
          <LearningWorkspace
            sourceId={activeSourceId}
            initialQuote={activeSourceQuote}
            onOpenSource={openSource}
            onOpenCard={openCard}
            onBack={() => setRoute('home')}
            onOpenSettings={goToSettings}
            notify={notify}
          />
        )}
        {route === 'learn' && !activeSourceId && (
          <div className="center-empty">
            <BookOpenText size={28} />
            <h1>还没有打开信息源</h1>
            <button className="button primary" onClick={() => setRoute('home')}>从首页导入</button>
          </div>
        )}
        {route === 'library' && (
          <LibraryView
            initialMode={libraryMode}
            activeCardId={activeCardId}
            onModeChange={setLibraryMode}
            onOpenSource={openSource}
            onOpenCard={setActiveCardId}
            notify={notify}
          />
        )}
        {route === 'review' && <ReviewView notify={notify} onOpenCard={openCard} />}
        {route === 'settings' && <SettingsView notify={notify} />}
      </main>

      {toast && (
        <div className={`toast ${toast.tone}`} role="status">
          {toast.tone === 'success' ? <Sparkles size={16} /> : null}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  )
}
