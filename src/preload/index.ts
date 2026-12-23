import { contextBridge, ipcRenderer } from 'electron'
import type { ChatEvent, ZhijiApi } from '../shared/types'

const api: ZhijiApi = {
  dashboard: () => ipcRenderer.invoke('dashboard:get'),
  listInbox: () => ipcRenderer.invoke('inbox:list'),
  startInboxItem: (id) => ipcRenderer.invoke('inbox:start', id),
  dismissInboxItem: (id) => ipcRenderer.invoke('inbox:dismiss', id),
  onInboxChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, count: number): void => callback(count)
    ipcRenderer.on('inbox:changed', listener)
    return () => ipcRenderer.removeListener('inbox:changed', listener)
  },
  listSources: () => ipcRenderer.invoke('sources:list'),
  getSource: (id) => ipcRenderer.invoke('sources:get', id),
  createWebSource: (url) => ipcRenderer.invoke('sources:create-web', url),
  importFiles: () => ipcRenderer.invoke('sources:import-files'),
  importLocalPaper: () => ipcRenderer.invoke('papers:local'),
  searchPapers: (query) => ipcRenderer.invoke('papers:search', query),
  importPaper: (paper) => ipcRenderer.invoke('papers:import', paper),
  getPaperReading: (sourceId) => ipcRenderer.invoke('papers:get-reading', sourceId),
  retryPaperTranslation: (sourceId) => ipcRenderer.invoke('papers:retry-translation', sourceId),
  archiveCurrentSource: (sourceId) => ipcRenderer.invoke('sources:archive-current', sourceId),
  removeSource: (id) => ipcRenderer.invoke('sources:remove', id),
  listCards: () => ipcRenderer.invoke('cards:list'),
  getCard: (id) => ipcRenderer.invoke('cards:get', id),
  cardResearch: (id) => ipcRenderer.invoke('cards:research', id),
  connectionPath: (from, to) => ipcRenderer.invoke('cards:path', from, to),
  recordReading: (id) => ipcRenderer.invoke('sources:reading', id),
  updateCardKnowledgePath: (input) => ipcRenderer.invoke('cards:update-knowledge-path', input),
  refineKnowledgeCard: (input) => ipcRenderer.invoke('cards:refine', input),
  applyKnowledgeCardRefinement: (input) => ipcRenderer.invoke('cards:apply-refinement', input),
  createCardDraft: (input) => ipcRenderer.invoke('cards:create-draft', input),
  createExplanationKnowledgeDrafts: (input) => ipcRenderer.invoke('cards:create-explanation-drafts', input),
  createSourceKnowledgeDrafts: (input) => ipcRenderer.invoke('cards:create-source-drafts', input),
  getSourceKnowledgeDrafts: (sourceId) => ipcRenderer.invoke('cards:get-source-drafts', sourceId),
  refreshSourceKnowledgeDrafts: (input) => ipcRenderer.invoke('cards:refresh-source-drafts', input),
  editRelation: (input) => ipcRenderer.invoke('cards:edit-relation', input),
  saveCardDraft: (input) => ipcRenderer.invoke('cards:save-draft', input),
  confirmCards: (input) => ipcRenderer.invoke('cards:confirm', input),
  completeLearning: (input) => ipcRenderer.invoke('learning:complete', input),
  search: (query) => ipcRenderer.invoke('search:run', query),
  getReviewQueue: (limit) => ipcRenderer.invoke('reviews:queue', limit),
  submitReview: (input) => ipcRenderer.invoke('reviews:submit', input),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  listCodexModels: () => ipcRenderer.invoke('settings:codex-models'),
  setUiScale: (scale) => ipcRenderer.invoke('ui:set-scale', scale),
  onUiScaleChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, scale: number): void => callback(scale)
    ipcRenderer.on('ui:scale-changed', listener)
    return () => ipcRenderer.removeListener('ui:scale-changed', listener)
  },
  saveSettings: (input) => ipcRenderer.invoke('settings:save', input),
  testAiConnection: () => ipcRenderer.invoke('settings:test-ai'),
  getWeixinStatus: () => ipcRenderer.invoke('weixin:status'),
  startWeixinPairing: () => ipcRenderer.invoke('weixin:start-pairing'),
  getWeixinPairing: () => ipcRenderer.invoke('weixin:pairing'),
  cancelWeixinPairing: () => ipcRenderer.invoke('weixin:cancel-pairing'),
  disconnectWeixin: () => ipcRenderer.invoke('weixin:disconnect'),
  sendChat: (input) => ipcRenderer.invoke('ai:chat', input),
  cancelChat: (conversationId) => ipcRenderer.invoke('ai:cancel', conversationId),
  transcribeSpeech: (audio) => ipcRenderer.invoke('speech:transcribe', audio),
  onChatEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: ChatEvent): void => callback(value)
    ipcRenderer.on('ai:chat-event', listener)
    return () => ipcRenderer.removeListener('ai:chat-event', listener)
  },
  showBrowser: (sourceId, paperLanguage) => ipcRenderer.invoke('browser:show', sourceId, paperLanguage),
  hideBrowser: () => ipcRenderer.invoke('browser:hide'),
  browserBack: () => ipcRenderer.invoke('browser:back'),
  browserForward: () => ipcRenderer.invoke('browser:forward'),
  browserReload: () => ipcRenderer.invoke('browser:reload'),
  browserState: () => ipcRenderer.invoke('browser:state'),
  browserSelection: () => ipcRenderer.invoke('browser:selection'),
  setBrowserBounds: (bounds) => ipcRenderer.invoke('browser:set-bounds', bounds),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  revealDataFolder: () => ipcRenderer.invoke('data:reveal'),
  platform: process.platform
}

contextBridge.exposeInMainWorld('zhiji', api)
