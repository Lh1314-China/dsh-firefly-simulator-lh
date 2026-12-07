/** 成人向人设的出口过滤：三个提示词入口都靠它，不能漏。 */
import assert from 'node:assert/strict'
import { sanitizePersonaForPrompt, sanitizePersonas } from '../lib/adult.js'

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

const adultP = {
  id: 'p_luoyue', name: '落月', age: 24, adult: true,
  personality: '露骨的性格文本', appearance: '露骨的外形文本', backstory: '露骨的经历',
  speechStyle: '露骨的说话方式', behavior: '露骨的行为', relationship: '露骨的关系', notes: '露骨备注',
  tagline: '露骨的一句话',
}
const normalP = { id: 'p_ff', name: '流萤', age: 18, personality: '安静' }

ok('普通角色原样返回', () => {
  assert.equal(sanitizePersonaForPrompt(normalP, false), normalP)
})

ok('成人角色 + 开关关闭：敏感字段清空、保留 id/名字', () => {
  const s = sanitizePersonaForPrompt(adultP, false)
  assert.equal(s.id, 'p_luoyue')
  assert.equal(s.name, '落月')
  assert.equal(s.personality, '')
  assert.equal(s.appearance, '')
  assert.equal(s.backstory, '')
  assert.equal(s.speechStyle, '')
  assert.equal(s.behavior, '')
  assert.equal(s.relationship, '')
  assert.equal(s.notes, '')
  assert.ok(s.tagline.includes('18+'))
})

ok('成人角色 + 开关打开：原样返回', () => {
  assert.equal(sanitizePersonaForPrompt(adultP, true), adultP)
})

ok('sanitizePersonas 处理数组，不改变原对象', () => {
  const out = sanitizePersonas([adultP, normalP], false)
  assert.equal(out.length, 2)
  assert.equal(out[0].personality, '')
  assert.equal(out[1].personality, '安静')
  assert.equal(adultP.personality, '露骨的性格文本', '原对象不能被改')
})

ok('null / undefined 不炸', () => {
  assert.equal(sanitizePersonaForPrompt(null, false), null)
  assert.deepEqual(sanitizePersonas(null, false), [])
})

console.log('\n全部通过：' + passed + ' 项')
