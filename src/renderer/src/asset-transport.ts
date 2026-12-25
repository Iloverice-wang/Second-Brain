export function isWebWorkspace(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.secondBrainWeb === 'true'
}

export function sourceAssetTransport(url: string): string {
  if (!isWebWorkspace()) return url
  return url.replace(/^zhiji-asset:\/\/source\//, '/api/assets/')
}
