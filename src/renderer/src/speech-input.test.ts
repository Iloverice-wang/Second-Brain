import { describe, expect, it } from 'vitest'
import { appendSpeechTranscript, encodeMonoWav } from './speech-input'

describe('speech input', () => {
  it('encodes mono samples as a valid PCM WAV file', () => {
    const wav = encodeMonoWav([new Float32Array([0, 0.5, -0.5])], 16_000)
    const view = new DataView(wav)
    const ascii = (start: number, length: number): string =>
      String.fromCharCode(...new Uint8Array(wav, start, length))
    expect(ascii(0, 4)).toBe('RIFF')
    expect(ascii(8, 4)).toBe('WAVE')
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint32(40, true)).toBe(6)
  })

  it('appends consecutive dictation without replacing typed text', () => {
    expect(appendSpeechTranscript('请解释', '这个公式')).toBe('请解释 这个公式')
    expect(appendSpeechTranscript('已经有空格 ', '继续')).toBe('已经有空格 继续')
  })
})
