/**
 * 联网取材（P3.5，默认关）
 *
 * 配置存 <DSH_HOME>/dsh-firefly-simulator/<profile>/search.json：
 *   enabled     总开关（默认 false）
 *   provider    'searxng' | 'tavily' | 'bing'
 *   endpoint    SearXNG 实例地址（如 https://searx.example.com）
 *   apiKeyEnv   Tavily 的 key 只从环境变量读（不落盘）
 *   intervalMin 自动档取材间隔（默认 3 分钟）
 *   prefs       用户偏好（主题/关键词，拼进查询）
 *   lastRunAt   上次取材时间（毫秒）
 *
 * 只负责「取回素材」，不把原文写进记忆；由引擎当灵感注入提示词。
 */
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DIR } from './store.js'

const FILE = () => join(DIR, 'search.json')

const DEFAULT = {
  enabled: false,
  provider: 'searxng',
  endpoint: '',
  apiKeyEnv: '',
  intervalMin: 3,
  prefs: '',
  lastRunAt: 0,
}

export function getConfig() {
  try {
    if (!existsSync(FILE())) return { ...DEFAULT }
    const raw = JSON.parse(readFileSync(FILE(), 'utf8'))
    return { ...DEFAULT, ...raw, intervalMin: Math.max(1, Math.min(240, Number(raw.intervalMin) || 3)) }
  } catch {
    return { ...DEFAULT }
  }
}

export function saveConfig(patch = {}) {
  const cur = getConfig()
  const next = { ...cur }
  if (patch.enabled !== undefined) next.enabled = !!patch.enabled
  if (patch.provider !== undefined && ['searxng', 'tavily', 'bing'].includes(patch.provider)) next.provider = patch.provider
  if (patch.endpoint !== undefined) next.endpoint = String(patch.endpoint).slice(0, 300)
  if (patch.apiKeyEnv !== undefined) next.apiKeyEnv = String(patch.apiKeyEnv).replace(/[^A-Za-z0-9_]/g, '').slice(0, 80)
  if (patch.intervalMin !== undefined) next.intervalMin = Math.max(1, Math.min(240, Number(patch.intervalMin) || 3))
  if (patch.prefs !== undefined) next.prefs = String(patch.prefs).slice(0, 500)
  if (patch.lastRunAt !== undefined) next.lastRunAt = Number(patch.lastRunAt) || 0
  const dir = DIR
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(FILE(), JSON.stringify(next, null, 2))
  return next
}

/** 是否到了取材时间（默认关时永远 false）。 */
export function due(cfg, now = Date.now()) {
  if (!cfg || !cfg.enabled) return false
  const gap = Math.max(1, Number(cfg.intervalMin) || 3) * 60000
  return now - (Number(cfg.lastRunAt) || 0) >= gap
}

export function buildQuery(world, subworld, prefs) {
  const parts = [prefs || '', (world && world.name) || '', (subworld && subworld.name) || '']
    .map((s) => String(s || '').trim())
    .filter(Boolean)
  return (parts.join(' ') || '科幻 世界 剧情').slice(0, 120)
}

export function buildSearxUrl(cfg, query) {
  const base = String(cfg.endpoint || '').replace(/\/+$/, '')
  if (!base) throw new Error('还没有配 SearXNG 地址')
  return base + '/search?format=json&q=' + encodeURIComponent(query)
}

export function buildBingUrl(query, count) {
  return 'https://www.bing.com/search?format=rss&count=' + (count || 8) + '&q=' + encodeURIComponent(query)
}

export function buildTavilyBody(cfg, query) {
  return { query, max_results: 5, search_depth: 'basic', include_answer: false }
}

/** 真正取素材；失败抛错，由调用方决定降级（不静默）。 */
export async function search(query, cfg, opts = {}) {
  const timeoutMs = opts.timeoutMs || 12000
  // bing：免 key，走 RSS（国内可直连）
  if (cfg.provider === 'bing') {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch(buildBingUrl(query), { headers: { Accept: 'application/rss+xml, application/xml' }, signal: ac.signal })
      if (!res.ok) throw new Error('Bing HTTP ' + res.status)
      const xml = await res.text()
      const items = []
      const re = /<item>([\s\S]*?)<\/item>/g
      let m
      const pick = (block, tag) => {
        const mm = new RegExp('<' + tag + '>([\\s\\S]*?)<\\/' + tag + '>').exec(block)
        return mm ? mm[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim() : ''
      }
      while ((m = re.exec(xml)) && items.length < 5) {
        const title = pick(m[1], 'title')
        const link = pick(m[1], 'link')
        const desc = pick(m[1], 'description')
        if (title && link) items.push({ title: title.slice(0, 200), url: link, snippet: desc.slice(0, 400) })
      }
      return items
    } finally { clearTimeout(t) }
  }
  if (cfg.provider === 'tavily') {
    const key = process.env[cfg.apiKeyEnv || '']
    if (!key) throw new Error('Tavily 需要环境变量 ' + (cfg.apiKeyEnv || '（未填）'))
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify(buildTavilyBody(cfg, query)),
        signal: ac.signal,
      })
      if (!res.ok) throw new Error('Tavily HTTP ' + res.status)
      const data = await res.json()
      return (data.results || []).slice(0, 5).map((r) => ({ title: String(r.title || ''), url: String(r.url || ''), snippet: String(r.content || '').slice(0, 400) }))
    } finally { clearTimeout(t) }
  }
  // searxng
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(buildSearxUrl(cfg, query), { headers: { Accept: 'application/json' }, signal: ac.signal })
    if (!res.ok) throw new Error('SearXNG HTTP ' + res.status)
    const data = await res.json()
    return (data.results || []).slice(0, 5).map((r) => ({ title: String(r.title || ''), url: String(r.url || ''), snippet: String(r.content || '').slice(0, 400) }))
  } finally { clearTimeout(t) }
}
