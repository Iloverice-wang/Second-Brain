import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

// Archive URLs store paths with forward slashes regardless of host OS.
export function resolveArchivedAsset(root: string, encodedPath: string): string | null {
  try {
    const segments = decodeURIComponent(encodedPath).split('/')
    // Reject Windows drive paths, alternate data streams, and backslash
    // traversal even when a backup is being read on macOS.
    if (segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\:\0]/.test(segment))) return null
    const archiveRoot = realpathSync(root)
    const file = realpathSync(resolve(archiveRoot, ...segments))
    const pathWithinRoot = relative(archiveRoot, file)
    if (!pathWithinRoot || isAbsolute(pathWithinRoot) || pathWithinRoot === '..' || pathWithinRoot.startsWith(`..${sep}`)) return null
    return statSync(file).isFile() ? file : null
  } catch {
    return null
  }
}
