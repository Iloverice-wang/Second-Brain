import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'assets', 'app-icon.svg')
const iconset = join(root, 'assets', 'app-icon.iconset')
const output = join(root, 'assets', 'app-icon.icns')

if (!existsSync(source)) throw new Error(`Missing icon source: ${source}`)
rmSync(iconset, { recursive: true, force: true })
mkdirSync(iconset, { recursive: true })

const sizes = [16, 32, 128, 256, 512]
for (const size of sizes) {
  const targets = [
    { pixels: size, name: `icon_${size}x${size}.png` },
    { pixels: size * 2, name: `icon_${size}x${size}@2x.png` }
  ]
  for (const target of targets) {
    const result = spawnSync(
      'sips',
      ['-s', 'format', 'png', '-z', String(target.pixels), String(target.pixels), source, '--out', join(iconset, target.name)],
      { stdio: 'inherit' }
    )
    if (result.status !== 0) throw new Error(`Failed to render ${target.name}`)
  }
}

const iconutil = spawnSync('iconutil', ['-c', 'icns', iconset, '-o', output], { stdio: 'inherit' })
if (iconutil.status !== 0) throw new Error('Failed to build app-icon.icns')
rmSync(iconset, { recursive: true, force: true })
console.log(`Built ${output}`)
