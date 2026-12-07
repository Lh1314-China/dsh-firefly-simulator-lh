/** 引擎：提示词与解析的单元测试（不调模型）。 */
import assert from 'node:assert/strict'
import { buildTurnPrompt, parseTurn, demoTurn, summarizeMemory, runScript } from '../lib/engine.js'

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

const world = { name: '雅利洛-VI', worldview: '寒潮与炉心', difficulty: '困难', characters: [{ personaId: 'p1' }] }
const sub = { name: '炉心', goal: '找到炉心', plot: '低温推进', difficulty: '困难', map: [{ name: '雪原' }, { name: '炉心' }] }
const personas = [
  { id: 'p1', name: '流萤', persona: '沉默寡言的少女' },
  { id: 'p2', name: '开拓者', persona: '玩家自己' },
]

ok('提示词包含世界/副本/目的/地图/角色', () => {
  const m = buildTurnPrompt({ world, subworld: sub, personas, playerPersonaId: 'p2', playerText: '往前走', history: [] })
  const text = m.map((x) => x.content).join('\n')
  assert.match(text, /雅利洛-VI/)
  assert.match(text, /找到炉心/)
  assert.match(text, /雪原/)
  assert.match(text, /流萤/)
  assert.match(text, /往前走/)
})

ok('生产形状人设（personality/appearance）也进提示词（砚审 P0）', () => {
  const storePersonas = [
    { id: 'p1', name: '流萤', personality: '沉默寡言的少女', appearance: '银白色长发', speechStyle: '说话很短', behavior: '低头看火', backstory: '来自格拉默' },
    { id: 'p2', name: '开拓者', personality: '冷静的列车组一员', tagline: '追着星轨走' },
  ]
  const m = buildTurnPrompt({ world, subworld: sub, personas: storePersonas, playerPersonaId: 'p2', playerText: '走', history: [] })
  const text = m.map((x) => x.content).join('\n')
  assert.match(text, /沉默寡言/)
  assert.match(text, /银白色长发/)
  assert.match(text, /冷静的列车组一员/)
  assert.doesNotMatch(text, /（未填写性格）/)
})

ok('提示词带最近历史', () => {
  const m = buildTurnPrompt({ world, subworld: sub, personas, history: [{ kind: 'line', speaker: '流萤', text: '雪停了' }] })
  assert.match(m.map((x) => x.content).join('\n'), /雪停了/)
})

ok('解析普通 JSON', () => {
  const r = parseTurn(JSON.stringify({ beats: [{ kind: 'narration', text: '风停了。' }, { kind: 'line', speaker: '流萤', text: '走。' }], options: [{ text: '跟上' }, { text: '留下' }] }))
  assert.equal(r.beats.length, 2)
  assert.equal(r.beats[1].speaker, '流萤')
  assert.equal(r.options.length, 2)
})

ok('解析 ```json 包裹', () => {
  const r = parseTurn('```json\n{"beats":[{"kind":"narration","text":"雪"}],"options":[]}\n```')
  assert.equal(r.beats[0].text, '雪')
})

ok('去掉「自定义」选项，最多 5 个', () => {
  const opts = Array.from({ length: 8 }, (_, i) => ({ text: 'o' + i })).concat([{ text: '自定义' }])
  const r = parseTurn(JSON.stringify({ beats: [{ kind: 'narration', text: 'x' }], options: opts }))
  assert.equal(r.options.length, 5)
  assert.ok(!r.options.some((o) => o.text === '自定义'))
})

ok('空输出/无 JSON/无 beats 都报错', () => {
  assert.throws(() => parseTurn(''))
  assert.throws(() => parseTurn('没有 JSON'))
  assert.throws(() => parseTurn('{"beats":[],"options":[]}'))
})

ok('演示轮有 beats 与 options', () => {
  const d = demoTurn(world, sub)
  assert.ok(d.demo === true)
  assert.ok(d.beats.length >= 5)
  assert.ok(d.options.length >= 2)
  assert.ok(d.event)
})

ok('自动档提示词含代管/事件规则', () => {
  const m = buildTurnPrompt({ world, subworld: sub, personas, mode: 'auto' })
  const text = m.map((x) => x.content).join('\n')
  assert.match(text, /自动档/)
  assert.match(text, /代管/)
  assert.match(text, /event/)
})

ok('解析 event 字段', () => {
  const r = parseTurn(JSON.stringify({ beats: [{ kind: 'narration', text: 'x' }], options: [], event: '灯亮了' }))
  assert.equal(r.event, '灯亮了')
})

ok('deviation 解析并夹在 0–1', () => {
  assert.equal(parseTurn(JSON.stringify({ beats: [{ text: 'x' }], deviation: 0.92 })).deviation, 0.92)
  assert.equal(parseTurn(JSON.stringify({ beats: [{ text: 'x' }], deviation: 1.7 })).deviation, 1)
  assert.equal(parseTurn(JSON.stringify({ beats: [{ text: 'x' }], deviation: -3 })).deviation, 0)
  assert.equal(parseTurn(JSON.stringify({ beats: [{ text: 'x' }] })).deviation, null)
})

ok('提示词要求模型给 deviation', () => {
  const m = buildTurnPrompt({ world, subworld: sub, personas })
  assert.match(m.map((x) => x.content).join('\n'), /deviation/)
})

ok('提示词读回：玩家绑定 / 流萤状态 / 角色记忆 / 世界线要求', () => {
  const m = buildTurnPrompt({
    world, subworld: sub, personas, playerPersonaId: 'p2',
    memory: {
      firefly: { personality: '安静克制', drives: { happiness: 60, exploration: 70, curiosity: 75, erotic: 20, combat: 50 }, emotions: { mood: '不安', valence: 0.2, arousal: 0.6 }, attachment: [{ name: '泯月', score: 30, note: '旧识' }] },
      characters: [{ name: '泯月', rows: [{ text: '她记得雪原上的灯' }], summaries: [{ text: '她和流萤在雪原失散过' }] }],
      worldline: { requirements: ['让流萤在雪原遇见另一个自己'] },
      worldRecent: [{ kind: 'narration', text: '雪停了' }],
      subRecent: [{ kind: 'line', speaker: '流萤', text: '走。' }],
    },
  })
  const text = m.map((x) => x.content).join('\n')
  assert.match(text, /玩家（开拓者）人设/)
  assert.match(text, /安静克制/)
  assert.match(text, /泯月/)
  assert.match(text, /雪原上的灯/)
  assert.match(text, /小传：/)
  assert.match(text, /另一个自己/)
})

ok('导演插话进提示词', () => {
  const m = buildTurnPrompt({ world, subworld: sub, personas, directive: '让流萤先开口问路' })
  assert.match(m.map((x) => x.content).join('\n'), /导演/)
})

try {
  await runScript({ world, subworld: sub }, {})
  throw new Error('没 key 也应该报错')
} catch (e) {
  assert.match(String(e.message), /配置|API Key/i)
  passed += 1
  console.log('  ok  写剧本没 key 时明确报错')
}

try {
  await summarizeMemory('一段经历', {})
  throw new Error('没 key 也应该报错')
} catch (e) {
  assert.match(String(e.message), /配置|API Key/i)
  passed += 1
  console.log('  ok  摘要没 key 时明确报错')
}
console.log(`\n全部通过：${passed} 项`)