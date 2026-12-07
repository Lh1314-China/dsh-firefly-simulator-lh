/** 楼层回滚测试：turns / 三处记忆 / 世界线 三处一致。 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ff-rb-'))
process.env.DSH_FIREFLY_TEST = '1'
process.env.DSH_FIREFLY_DIR = root

const W = await import('../lib/worlds.js')
const M = await import('../lib/memory.js')

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

const world = W.createWorld({ name: '回滚测试世界' })
const wid = world.id
const sub = W.addSubworld(wid, { name: '副本甲' })
const sid = sub.id
const sub2 = W.addSubworld(wid, { name: '副本乙' })
const sid2 = sub2.id

const T = ['t_a1', 't_a2', 't_a3']
for (let i = 0; i < T.length; i++) {
  const tid = T[i]
  const text = '第' + (i + 1) + '楼'
  W.appendTurn(wid, { subworldId: sid, turnId: tid, role: 'npc', kind: 'line', speaker: '流萤', text })
  W.appendTurn(wid, { subworldId: sid, turnId: tid, role: 'npc', kind: 'narration', text: text + '旁白' })
  M.appendWorldMemory(wid, sid, 'line', '流萤', text, tid)
  M.appendFireflyArchive(wid, sid, 'line', '流萤', text, tid)
  M.appendCharacterMemory(wid, 'p_test', sid, 'line', '流萤', text, tid)
  W.appendWorldlineHistory(wid, { turnId: tid, subworldId: sid, deviation: 0.1 * (i + 1), pending: false, lastEvent: '事件' + (i + 1) })
}
// 另一个副本不受影响
W.appendTurn(wid, { subworldId: sid2, turnId: 't_b1', role: 'npc', kind: 'line', speaker: '流萤', text: '别的副本' })

ok('三轮回合放进 3 个楼层', () => {
  const floors = W.listFloors(wid, sid)
  assert.equal(floors.length, 3)
  assert.equal(floors[0].turnId, 't_a1')
  assert.equal(floors[2].turnId, 't_a3')
})

ok('楼层内两行同 turnId 共用 floor', () => {
  const rows = W.listTurns(wid, sid, 100)
  assert.equal(rows[0].floor, rows[1].floor)
  assert.notEqual(rows[1].floor, rows[2].floor)
})

ok('回滚 turns 到第 2 楼：第 3 楼删除', () => {
  const r = W.rollbackTurns(wid, sid, 't_a2')
  assert.equal(r.removed, 2)
  const rows = W.listTurns(wid, sid, 100)
  assert.equal(rows.length, 4)
  assert.equal(rows[rows.length - 1].turnId, 't_a2')
})

ok('回滚记忆到第 2 楼：三处都只剩 2 条', () => {
  const stats = M.rollbackMemory(wid, sid, ['t_a1', 't_a2'], '')
  assert.equal(stats.worldRemoved, 1)
  assert.equal(stats.charRemoved, 1)
  assert.equal(stats.archiveRemoved, 1)
  assert.equal(M.listWorldMemory(wid, sid, 100).length, 2)
  assert.equal(M.listCharacterMemory(wid, 'p_test', sid, 100).length, 2)
})

ok('回滚世界线到第 2 楼：deviation 恢复 0.2', () => {
  W.rollbackWorldline(wid, sid, 't_a2')
  const wl = W.getWorldline(wid)
  assert.equal(wl.deviation, 0.2)
})

ok('其他副本的回合不受影响', () => {
  const rows = W.listTurns(wid, sid2, 100)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].text, '别的副本')
})

ok('回滚到不存在的楼层报错', () => {
  assert.throws(() => W.rollbackTurns(wid, sid, 't_nope'))
})

ok('旧数据（无 turnId）按 at 键也能回滚', () => {
  const w2 = W.createWorld({ name: '旧世界' })
  const s2 = W.addSubworld(w2.id, { name: '旧副本' })
  for (let i = 0; i < 3; i++) W.appendTurn(w2.id, { subworldId: s2.id, role: 'npc', kind: 'line', speaker: '流萤', text: '旧' + i })
  const floors = W.listFloors(w2.id, s2.id)
  assert.equal(floors.length, 3)
  const r = W.rollbackTurns(w2.id, s2.id, floors[1].key)
  assert.equal(r.removed, 1)
  assert.equal(W.listTurns(w2.id, s2.id, 100).length, 2)
})

ok('旧数据之后的新回合楼层接着排，不重号（砚审 P1-1）', () => {
  const w3 = W.createWorld({ name: '混排世界' })
  const s3 = W.addSubworld(w3.id, { name: '混排副本' })
  for (let i = 0; i < 3; i++) W.appendTurn(w3.id, { subworldId: s3.id, role: 'npc', kind: 'line', speaker: '流萤', text: '旧' + i })
  const before = W.listFloors(w3.id, s3.id)
  assert.equal(before.length, 3)
  W.appendTurn(w3.id, { subworldId: s3.id, turnId: 't_new1', role: 'npc', kind: 'line', speaker: '流萤', text: '新' })
  const after = W.listFloors(w3.id, s3.id)
  assert.equal(after.length, 4)
  assert.ok(after[3].floor > after[2].floor, '新楼 floor 必须大于旧楼')
  assert.equal(after[3].turnId, 't_new1')
})

ok('快照 → 回滚删除 → 恢复快照（读档基础）', () => {
  const w4 = W.createWorld({ name: '快照世界' })
  const s4 = W.addSubworld(w4.id, { name: '快照副本' })
  W.appendTurn(w4.id, { subworldId: s4.id, turnId: 't_k1', role: 'npc', kind: 'line', speaker: '流萤', text: '一' })
  W.appendTurn(w4.id, { subworldId: s4.id, turnId: 't_k2', role: 'npc', kind: 'line', speaker: '流萤', text: '二' })
  M.appendWorldMemory(w4.id, s4.id, 'line', '流萤', '一', 't_k1')
  M.appendWorldMemory(w4.id, s4.id, 'line', '流萤', '二', 't_k2')
  const snap = {
    turns: W.snapshotTurns(w4.id),
    memory: M.snapshotMemory(w4.id, s4.id),
    worldlineHist: W.snapshotWorldlineHistory(w4.id),
    worldline: W.getWorldline(w4.id),
  }
  W.rollbackTurns(w4.id, s4.id, 't_k1')
  M.rollbackMemory(w4.id, s4.id, ['t_k1'], '')
  assert.equal(W.listTurns(w4.id, s4.id, 100).length, 1)
  assert.equal(M.listWorldMemory(w4.id, s4.id, 100).length, 1)
  W.restoreTurns(w4.id, snap.turns)
  M.restoreMemory(w4.id, s4.id, snap.memory)
  W.restoreWorldlineHistory(w4.id, snap.worldlineHist)
  assert.equal(W.listTurns(w4.id, s4.id, 100).length, 2)
  assert.equal(M.listWorldMemory(w4.id, s4.id, 100).length, 2)
})

ok('世界线回滚恢复 requirements（砚审 P1-2）', () => {
  const w5 = W.createWorld({ name: '要求世界' })
  const s5 = W.addSubworld(w5.id, { name: '要求副本' })
  W.appendTurn(w5.id, { subworldId: s5.id, turnId: 't_r1', role: 'npc', kind: 'line', speaker: '流萤', text: '一' })
  W.appendWorldlineHistory(w5.id, { turnId: 't_r1', subworldId: s5.id, deviation: 0.1, requirements: ['旧要求'] })
  W.setWorldline(w5.id, { deviation: 0.9, requirements: ['新要求'] })
  W.rollbackWorldline(w5.id, s5.id, 't_r1')
  const wl = W.getWorldline(w5.id)
  assert.deepEqual(wl.requirements, ['旧要求'])
})

rmSync(root, { recursive: true, force: true })
console.log('\n全部通过：' + passed + ' 项')
