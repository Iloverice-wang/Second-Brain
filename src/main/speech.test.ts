import { describe, expect, it } from 'vitest'
import { speechErrorMessage } from './speech'

describe('speech errors', () => {
  it('turns macOS permission failures into an actionable message', () => {
    expect(speechErrorMessage({ ok: false, code: 'speech-denied' })).toContain('系统设置')
  })

  it('keeps a useful native fallback error', () => {
    expect(speechErrorMessage({ ok: false, error: '音频解码失败' })).toBe('音频解码失败')
  })
})
