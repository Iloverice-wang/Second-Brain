import { describe, expect, it } from 'vitest'
import { extractSharedUrls } from './weixin-service'

describe('WeiXinClawbot link extraction', () => {
  it('extracts share links and removes Chinese closing punctuation', () => {
    expect(
      extractSharedUrls(
        '我在小红书看到一篇内容 https://www.xiaohongshu.com/explore/abc123）\n复制后打开'
      )
    ).toEqual(['https://www.xiaohongshu.com/explore/abc123'])
  })

  it('deduplicates links within one message and drops URL fragments', () => {
    expect(
      extractSharedUrls(
        'https://mp.weixin.qq.com/s/example#read https://mp.weixin.qq.com/s/example#read'
      )
    ).toEqual(['https://mp.weixin.qq.com/s/example'])
  })

  it('ignores messages without an http link', () => {
    expect(extractSharedUrls('今天先不学习')).toEqual([])
  })
})
