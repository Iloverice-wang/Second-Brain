import type { ZhijiApi } from '../shared/types'

declare global {
  interface Window {
    zhiji: ZhijiApi
  }
}

export {}
