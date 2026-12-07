/** 记忆库测试：世界层 / 角色层 / 流萤双层，全部在临时目录里跑。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ff-mem-'))
process.env.DSH_FIREFLY_TEST = '1'
process.env.DSH_FIREFLY_DIR = root

const M = await import('../lib/memory.js')
let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

const world = {
  id: 'w_test', name: '雅利洛-VI',
  characters: [{ personaId: 'p_firefly' }, { personaId: 'p_other' }],
  subworlds: [{ id: 's_1', name: '炉心' }, { id: 's_2', name: '雪原' }],
}
const personas = [
  { id: 'p_firefly', name: '流萤' },
  { id: 'p_other', name: '泯月' },
]

ok('世界层记忆按副本过滤', () => {
  M.appendWorldMemory('w_test', 's_1', 'narration', '', '雪停了')
  M.appendWorldMemory('w_test', 's_2', 'narration', '', '又下雪了')
  assert.equal(M.listWorldMemory('w_test', 's_1').length, 1)
  assert.equal(M.listWorldMemory('w_test', 's_2')[0].text, '又下雪了')
  assert.equal(M.listWorldMemory('w_test').length, 2)
})

ok('角色记忆按世界×副本独立', () => {
  M.appendCharacterMemory('w_test', 'p_other', 's_1', 'line', '泯月', '在炉心说过的话')
  M.appendCharacterMemory('w_test', 'p_other', 's_2', 'line', '泯月', '在雪原说过的话')
  const s1 = M.listCharacterMemory('w_test', 'p_other', 's_1')
  const s2 = M.listCharacterMemory('w_test', 'p_other', 's_2')
  assert.equal(s1.length, 1)
  assert.equal(s1[0].text, '在炉心说过的话')
  assert.equal(s2[0].text, '在雪原说过的话')
  assert.equal(M.listCharacterMemory('w_test', 'p_other').length, 2)
})

ok('流萤底层档案 + 上层索引', () => {
  M.appendFireflyArchive('w_test', 's_1', 'line', '流萤', '这里的重力不太对')
  assert.equal(M.listFireflyArchive('w_test', 's_1').length, 1)
  const row = M.addFireflyIndex({ worldId: 'w_test', subworldId: 's_1', text: '第一次到炉心', tags: ['炉心'] })
  assert.equal(row.text, '第一次到炉心')
  assert.equal(M.listFireflyIndex(10)[0].tags[0], '炉心')
})

ok('recordTurn：世界层 + 流萤全量 + 受邀角色独立', () => {
  M.recordTurn(world, 's_2', [
    { kind: 'narration', speaker: '', text: '风雪压低' },
    { kind: 'line', speaker: '流萤', text: '走。' },
    { kind: 'line', speaker: '泯月', text: '慢一点。' },
    { kind: 'line', speaker: '路人', text: '不该被记' },
  ], personas)
  assert.equal(M.listWorldMemory('w_test', 's_2').length, 1 + 4)
  assert.equal(M.listFireflyArchive('w_test', 's_2').length, 4)
  const other = M.listCharacterMemory('w_test', 'p_other', 's_2')
  assert.equal(other.length, 2) // 之前 1 条 + 本轮 1 条
  assert.ok(other.every((r) => r.speaker === '泯月'))
})

ok('summarizeBeats 截断', () => {
  const s = M.summarizeBeats([{ kind: 'narration', text: 'a'.repeat(500) }], 50)
  assert.ok(s.length <= 50)
  assert.ok(s.endsWith('…'))
})

ok('副本结算写上层索引', () => {
  const item = M.settleSubworld(world, 's_2', [{ kind: 'narration', text: '炉心任务完成' }])
  assert.match(item.text, /雅利洛-VI/)
  assert.match(item.text, /炉心任务完成/)
  const last = M.listFireflyIndex(1)[0]
  assert.equal(last.source, 'subworld-settle')
})

ok('非法 id 被拒', () => assert.throws(() => M.listCharacterMemory('w_test', '../x', 's_1')))

rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${passed} 项`)
