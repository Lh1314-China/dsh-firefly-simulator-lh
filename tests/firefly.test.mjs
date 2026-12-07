/** 流萤自身状态：默认值 / 夹紧 / 持久化 / 梦境。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ff-body-'))
process.env.DSH_FIREFLY_TEST = '1'
process.env.DSH_FIREFLY_DIR = root
const F = await import('../lib/firefly.js')

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

ok('默认状态完整', () => {
  const s = F.getState()
  assert.equal(s.name, '流萤')
  assert.deepEqual(Object.keys(s.drives).sort(), ['combat', 'curiosity', 'erotic', 'exploration', 'happiness'].sort())
  assert.equal(Object.keys(s.hormones).length, 4)
  assert.deepEqual(s.dreams, [])
})

ok('保存并夹紧', () => {
  const s = F.saveState({
    name: '流萤', appearance: '银发',
    drives: { happiness: 999, combat: -5 },
    hormones: { dopamine: 150, cortisol: -2 },
    emotions: { valence: 3, arousal: -1, mood: '安静' },
  })
  assert.equal(s.drives.happiness, 100)
  assert.equal(s.drives.combat, 0)
  assert.equal(s.hormones.dopamine, 100)
  assert.equal(s.hormones.cortisol, 0)
  assert.equal(s.emotions.valence, 1)
  assert.equal(s.emotions.arousal, 0)
  assert.equal(s.emotions.mood, '安静')
  assert.equal(F.getState().appearance, '银发')
})

ok('梦境：空的不记，最多 50 条', () => {
  assert.equal(F.addDream('   ').dreams.length, 0)
  for (let i = 0; i < 60; i++) F.addDream('梦 ' + i)
  const d = F.getState().dreams
  assert.equal(d.length, 50)
  assert.equal(d[d.length - 1].text, '梦 59')
})

rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${passed} 项`)
