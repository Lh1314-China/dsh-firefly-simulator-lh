/** 角色卡转换测试：PNG tEXt 往返、JSON 读、V1/V2/V3 归一化、字段映射。 */
import assert from 'node:assert/strict'
import { readCard, writeCardToPng, normalizeCard, cardToPersona, personaToCard, readPngChunks } from '../lib/cards.js'

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

// 1x1 透明 PNG
const BASE64_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const png = () => Buffer.from(BASE64_1X1, 'base64')

const baseCard = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: '流萤',
    description: '银白色长发，青绿色眼睛。',
    personality: '安静、克制。',
    scenario: '在梦境里看烟花。',
    first_mes: '……好漂亮。',
    mes_example: '<START>\n{{char}}: 嗯。',
    creator_notes: '测试备注',
    tags: ['星穹铁道'],
    extensions: { age: 18, gender: '女' },
  },
}

ok('PNG 写入 → 读回（V2 字段一致）', () => {
  const out = writeCardToPng(png(), baseCard)
  const { card, source } = readCard(out)
  assert.equal(source, 'png-v3')
  assert.equal(card.name, '流萤')
  assert.equal(card.personality, '安静、克制。')
  assert.deepEqual(card.tags, ['星穹铁道'])
})

ok('readPngChunks 能识别 IHDR/IDAT/IEND 与 tEXt', () => {
  const chunks = readPngChunks(writeCardToPng(png(), baseCard))
  const types = chunks.map((c) => c.type)
  assert.ok(types.includes('IHDR'))
  assert.ok(types.includes('tEXt'))
  assert.ok(types.includes('IEND'))
})

ok('重复写卡不会堆叠 chara chunk', () => {
  const once = writeCardToPng(png(), baseCard)
  const twice = writeCardToPng(once, baseCard)
  const texts = readPngChunks(twice).filter((c) => c.type === 'tEXt')
  assert.equal(texts.length, 2) // chara + ccv3
})

ok('JSON 卡直接读', () => {
  const { card, source } = readCard(Buffer.from(JSON.stringify(baseCard), 'utf8'))
  assert.equal(source, 'json')
  assert.equal(card.name, '流萤')
})

ok('V1 卡（无 data 包装）也能归一化', () => {
  const card = normalizeCard({ name: '旧卡', description: '描述', personality: '性格' })
  assert.equal(card.name, '旧卡')
  assert.equal(card.description, '描述')
})

ok('成人标记从 tags 推断', () => {
  const card = normalizeCard({ ...baseCard, data: { ...baseCard.data, tags: ['NSFW'] } })
  assert.equal(card.is_adult, true)
})

ok('extensions.is_adult 生效', () => {
  const card = normalizeCard({ ...baseCard, data: { ...baseCard.data, extensions: { is_adult: true } } })
  assert.equal(card.is_adult, true)
})

ok('卡 → 人设草稿映射', () => {
  const { card } = readCard(Buffer.from(JSON.stringify(baseCard), 'utf8'))
  const p = cardToPersona(card)
  assert.equal(p.name, '流萤')
  assert.equal(p.appearance, '银白色长发，青绿色眼睛。')
  assert.equal(p.personality, '安静、克制。')
  assert.equal(p.tagline, '在梦境里看烟花。')
  assert.equal(p.behavior, '<START>\n{{char}}: 嗯。')
  assert.equal(p.age, 18)
  assert.ok(p.notes.includes('测试备注'))
})

ok('人设 → 卡 → 人设 往返', () => {
  const persona = { name: '星儿', age: 19, gender: '女', tagline: '柔', personality: '稳', appearance: '白裙', backstory: '旧事', behavior: '笑', adult: false }
  const card = personaToCard(persona)
  const { card: norm } = readCard(Buffer.from(JSON.stringify(card), 'utf8'))
  assert.equal(norm.name, '星儿')
  assert.ok(norm.description.includes('白裙'))
  assert.equal(norm.extensions.age, 19)
})

ok('坏文件报错而不是崩溃', () => {
  assert.throws(() => readCard(Buffer.from([1, 2, 3])))
  assert.throws(() => readCard(Buffer.from('not a card', 'utf8')))
  assert.throws(() => readPngChunks(Buffer.from('xxxx')))
})

ok('CRC 坏了要报错（砚审 P2-1）', () => {
  const out = writeCardToPng(png(), baseCard)
  const idx = out.indexOf('tEXt')
  assert.ok(idx > 0)
  const len = out.readUInt32BE(idx - 4)
  const crcPos = idx + 4 + len
  out[crcPos] ^= 0xff
  assert.throws(() => readCard(out))
})

ok('缺 IEND 要报错（砚审 P2-1）', () => {
  const out = writeCardToPng(png(), baseCard)
  const iend = out.indexOf('IEND')
  assert.ok(iend > 0)
  assert.throws(() => readCard(out.subarray(0, iend)))
})

console.log('\n全部通过：' + passed + ' 项')
