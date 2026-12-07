/** 联网取材：配置 / 时机 / 查询串 / URL 构造（不真联网）。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ff-search-'))
process.env.DSH_FIREFLY_TEST = '1'
process.env.DSH_FIREFLY_DIR = root
const S = await import('../lib/search.js')

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

ok('默认关闭、3 分钟', () => {
  const c = S.getConfig()
  assert.equal(c.enabled, false)
  assert.equal(c.intervalMin, 3)
  assert.equal(c.provider, 'searxng')
})

ok('保存并夹紧间隔', () => {
  const c = S.saveConfig({ intervalMin: 999, provider: 'tavily', prefs: '星际 旅行', apiKeyEnv: 'TAVILY_KEY!' })
  assert.equal(c.intervalMin, 240)
  assert.equal(c.provider, 'tavily')
  assert.equal(c.prefs, '星际 旅行')
  assert.equal(c.apiKeyEnv, 'TAVILY_KEY')
})

ok('due：关闭时永不，开启时按间隔', () => {
  const now = 1000000
  assert.equal(S.due({ enabled: false, intervalMin: 3, lastRunAt: 0 }, now), false)
  assert.equal(S.due({ enabled: true, intervalMin: 3, lastRunAt: 0 }, now), true)
  assert.equal(S.due({ enabled: true, intervalMin: 3, lastRunAt: now - 60000 }, now), false)
  assert.equal(S.due({ enabled: true, intervalMin: 3, lastRunAt: now - 181000 }, now), true)
})

ok('buildQuery 组合世界/副本/偏好并截断', () => {
  const q = S.buildQuery({ name: '雅利洛-VI' }, { name: '炉心' }, '雪原 科幻')
  assert.match(q, /雪原 科幻/)
  assert.match(q, /雅利洛-VI/)
  assert.match(q, /炉心/)
  assert.ok(S.buildQuery({ name: 'x'.repeat(200) }, null, '').length <= 120)
})

ok('SearXNG URL / Tavily body', () => {
  assert.match(S.buildSearxUrl({ endpoint: 'https://searx.test/' }, '雪原'), /^https:\/\/searx\.test\/search\?format=json&q=/)
  assert.throws(() => S.buildSearxUrl({ endpoint: '' }, 'x'))
  const b = S.buildTavilyBody({}, '雪原')
  assert.equal(b.query, '雪原')
  assert.equal(b.max_results, 5)
})

try {
  await S.search('x', { provider: 'tavily', apiKeyEnv: 'NOT_SET_XYZ' })
  throw new Error('应该报错却没有')
} catch (e) {
  assert.match(String(e.message), /环境变量/)
  passed += 1
  console.log('  ok  Tavily 缺 key 明确报错')
}

rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${passed} 项`)
