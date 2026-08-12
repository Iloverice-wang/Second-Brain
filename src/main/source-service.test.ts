import { describe, expect, it } from 'vitest'
import { platformFromUrl } from './source-service'

describe('source platform detection', () => {
  it('recognizes the supported Chinese source platforms', () => {
    expect(platformFromUrl('https://mp.weixin.qq.com/s/example')).toBe('wechat')
    expect(platformFromUrl('https://www.xiaohongshu.com/explore/example')).toBe('xiaohongshu')
    expect(platformFromUrl('https://www.douyin.com/video/example')).toBe('douyin')
    expect(platformFromUrl('https://example.com/article')).toBe('web')
  })
})
