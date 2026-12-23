import { mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const outputDirectory = resolve(root, 'native', 'bin')
const output = resolve(outputDirectory, 'zhiji-speech')
const source = resolve(root, 'native', 'SpeechMain.swift')
const infoPlist = resolve(root, 'native', 'SpeechInfo.plist')

await mkdir(outputDirectory, { recursive: true })

await new Promise((resolvePromise, reject) => {
  const child = spawn(
    'xcrun',
    [
      'swiftc', '-O', '-framework', 'Speech', source, '-o', output,
      '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', infoPlist
    ],
    { stdio: 'inherit' }
  )
  child.once('error', reject)
  child.once('exit', (code) => {
    if (code === 0) resolvePromise()
    else reject(new Error(`swiftc exited with ${code}`))
  })
})

console.log(`Built ${output}`)
