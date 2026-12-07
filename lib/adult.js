/**
 * 成人向人设的统一出口过滤。
 *
 * 规则：标了 `adult: true` 的人设，只有在 config.adultUnlock === true 时才把
 * 完整文本交给提示词；否则把敏感字段换成安全占位，任何提示词入口（对谈/剧场/世界）
 * 都必须先过这一层，不能只在某一个入口判断。
 */
const LOCKED_TAGLINE = '（成人向人设：需在「接入」设置页开启 18+ 模式后才会注入完整设定）'

function isAdult(p) {
  return p.adult === true || p.adult === 'true' || p.adult === 1 || p.adult === '1'
}

export function sanitizePersonaForPrompt(p, adultUnlock) {
  if (!p || typeof p !== 'object') return p
  if (!isAdult(p) || adultUnlock === true) return p
  return {
    ...p,
    tagline: LOCKED_TAGLINE,
    personality: '',
    appearance: '',
    speechStyle: '',
    behavior: '',
    backstory: '',
    relationship: '',
    notes: '',
  }
}

export function sanitizePersonas(personas, adultUnlock) {
  return (personas || []).map((p) => sanitizePersonaForPrompt(p, adultUnlock))
}
