// Only provider-wide failures should pause an entire paper. Bad output is local to a block.
export const isTranslationProviderUnavailable = (error: unknown): boolean => {
  if (error && typeof error === 'object' && 'status' in error &&
    [401, 402, 403, 429].includes(Number(error.status))) return true
  const message = error instanceof Error ? error.message : String(error)
  return /没有找到本机 Codex|尚未登录|not logged in|login required|authentication failed|invalid api key|API Key 无效|账户余额不足|请求过于频繁|当前账号无法使用所选|rate limit|ECONNREFUSED|connection error|(?:^|HTTP |状态码[:： ]*)(401|402|403|429)\b/i.test(message)
}

const damagedLatexControlPattern = /[\u0000-\u0009\u000b-\u001f\u007f]/u

export const repairLatexControlCharacters = (value: string): string => value
  .replace(/\u0009(?=(?:ag|au|ext|heta|imes|op)\b)/gu, '\\t')
  .replace(/\u0008(?=(?:eta|egin)\b)/gu, '\\b')
  .replace(/\u000c(?=rac\b)/gu, '\\f')
  .replace(/\u000d(?=(?:ho|ight)\b)/gu, '\\r')
  .replace(/\n(?=abla\b)/gu, '\\n')

export const paperTranslationHasControlDamage = (value: string): boolean =>
  damagedLatexControlPattern.test(repairLatexControlCharacters(value))
