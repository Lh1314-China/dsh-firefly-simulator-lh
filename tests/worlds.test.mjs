/** 世界库 CRUD 测试：不碰真实数据目录，全部在临时目录里跑。
 *  运行：node tests/worlds.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ff-worlds-'))
process.env.DSH_FIREFLY_TEST = '1'
process.env.DSH_FIREFLY_DIR = root

const W = await import('../lib/worlds.js')
let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

ok('初始为空', () => assert.equal(W.listWorlds().length, 0))
const w1 = W.createWorld({ name: '雅利洛-VI', worldview: '寒潮与炉心', difficulty: '困难' })
ok('创建世界', () => {
  assert.match(w1.id, /^w_/)
  assert.equal(w1.name, '雅利洛-VI')
  assert.equal(W.listWorlds().length, 1)
})
ok('读取世界含三个空集合', () => {
  const d = W.getWorld(w1.id)
  assert.equal(d.world.name, '雅利洛-VI')
  assert.deepEqual(d.subworlds, [])
  assert.deepEqual(d.saves, [])
  assert.deepEqual(d.map.nodes, [])
})
ok('更新世界观', () => {
  W.updateWorld(w1.id, { worldview: '新的世界观', difficulty: '噩梦' })
  const d = W.getWorld(w1.id)
  assert.equal(d.world.worldview, '新的世界观')
  assert.equal(d.world.difficulty, '噩梦')
})

const s1 = W.addSubworld(w1.id, { name: '炉心', goal: '找到炉心', plot: '低温推进', map: [{ name: '雪原', note: '起点' }, { name: '炉心' }] })
ok('添加副本（带地图）', () => {
  assert.equal(W.getWorld(w1.id).subworlds.length, 1)
  assert.equal(s1.status, 'open')
  assert.equal(s1.map.length, 2)
  assert.equal(s1.map[0].name, '雪原')
})
ok('更新副本地图', () => {
  W.updateSubworld(w1.id, s1.id, { map: [{ id: 'm_a', name: '新节点', note: 'x' }] })
  const m = W.getWorld(w1.id).subworlds[0].map
  assert.equal(m.length, 1)
  assert.equal(m[0].id, 'm_a')
  assert.equal(m[0].name, '新节点')
})
ok('地图上限 200 且脏数据被清洗', () => {
  const many = Array.from({ length: 230 }, (_, i) => ({ name: 'n' + i }))
  W.updateSubworld(w1.id, s1.id, { map: [...many, null, { name: 123 }] })
  const m = W.getWorld(w1.id).subworlds[0].map
  assert.equal(m.length, 200)
  assert.equal(m[0].name, 'n0')
})
ok('世界头像可写读', () => {
  W.updateWorld(w1.id, { avatar: '/__firefly/media?p=avatar&name=a.png' })
  assert.match(W.getWorld(w1.id).world.avatar, /a\.png/)
})
ok('副本标记达成', () => {
  W.updateSubworld(w1.id, s1.id, { status: 'done' })
  assert.equal(W.getWorld(w1.id).subworlds[0].status, 'done')
})
ok('删除副本', () => {
  W.deleteSubworld(w1.id, s1.id)
  assert.equal(W.getWorld(w1.id).subworlds.length, 0)
})

ok('邀请角色（去重）', () => {
  W.addCharacter(w1.id, { personaId: 'p1' })
  W.addCharacter(w1.id, { personaId: 'p1' })
  assert.equal(W.getWorld(w1.id).world.characters.length, 1)
})
ok('移出角色', () => {
  W.removeCharacter(w1.id, 'p1')
  assert.equal(W.getWorld(w1.id).world.characters.length, 0)
})

const sv = W.addSave(w1.id, { name: '第一次炉心' })
ok('添加存档', () => assert.equal(W.getWorld(w1.id).saves.length, 1))
ok('删除存档', () => {
  W.deleteSave(w1.id, sv.id)
  assert.equal(W.getWorld(w1.id).saves.length, 0)
})
ok('删除不存在的存档会报错', () => assert.throws(() => W.deleteSave(w1.id, 'nope')))

ok('非法 id 被拒', () => assert.throws(() => W.getWorld('../etc')))

ok('世界线默认值', () => {
  const wl = W.getWorldline(w1.id)
  assert.equal(wl.deviation, 0)
  assert.equal(wl.pending, false)
  assert.equal(wl.splits, 0)
})
ok('玩家角色绑定可写读', () => {
  assert.equal(W.getWorld(w1.id).world.playerPersonaId, '')
  W.updateWorld(w1.id, { playerPersonaId: 'p_player' })
  assert.equal(W.getWorld(w1.id).world.playerPersonaId, 'p_player')
})
ok('副本地图当前节点只留一个 + 难度可改', () => {
  const s2 = W.addSubworld(w1.id, { name: '雪山', difficulty: '困难', map: [{ name: 'A', current: true }, { name: 'B', current: true }] })
  const got = W.getWorld(w1.id).subworlds.find((x) => x.id === s2.id)
  assert.equal(got.difficulty, '困难')
  assert.equal(got.map.filter((n) => n.current).length, 1)
  assert.equal(got.map[0].current, true)
  W.updateSubworld(w1.id, s2.id, { difficulty: '噩梦', map: [{ name: 'B', current: true }] })
  const got2 = W.getWorld(w1.id).subworlds.find((x) => x.id === s2.id)
  assert.equal(got2.difficulty, '噩梦')
  assert.equal(got2.map[0].current, true)
})
ok('世界线可写读、deviation 夹紧、需求封顶', () => {
  const reqs = Array.from({ length: 25 }, (_, i) => 'requirement ' + i)
  const wl = W.setWorldline(w1.id, { deviation: 1.4, pending: true, splits: 2, lastEvent: '偏离', requirements: reqs })
  assert.equal(wl.deviation, 1)
  assert.equal(wl.pending, true)
  assert.equal(wl.splits, 2)
  assert.equal(wl.requirements.length, 20)
  assert.equal(W.getWorldline(w1.id).lastEvent, '偏离')
})

ok('删除世界', () => {
  W.deleteWorld(w1.id)
  assert.equal(W.listWorlds().length, 0)
  assert.throws(() => W.getWorld(w1.id))
})

rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${passed} 项`)
