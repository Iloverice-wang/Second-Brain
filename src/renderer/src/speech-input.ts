export const appendSpeechTranscript = (current: string, transcript: string): string => {
  const spoken = transcript.trim()
  if (!spoken) return current
  if (!current) return spoken
  const separator = /[\s\n]$/u.test(current) ? '' : ' '
  return `${current}${separator}${spoken}`
}

export const encodeMonoWav = (chunks: Float32Array[], sampleRate: number): ArrayBuffer => {
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0)
  const output = new ArrayBuffer(44 + sampleCount * 2)
  const view = new DataView(output)
  const writeAscii = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index))
    }
  }

  const safeSampleRate = Math.max(8_000, Math.round(sampleRate || 44_100))
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + sampleCount * 2, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, safeSampleRate, true)
  view.setUint32(28, safeSampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, sampleCount * 2, true)

  let offset = 44
  for (const chunk of chunks) {
    for (const value of chunk) {
      const sample = Math.max(-1, Math.min(1, value))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      offset += 2
    }
  }
  return output
}
