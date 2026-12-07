/** 战斗模式基础测试：设定上限、模板保护、副本数值、确定性伤害、逃跑士气。
 *  运行：node tests/combat.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'ff-combat-'))
process.env.DSH_FIREFLY_TEST = '1'
process.env.DSH_FIREFLY_DIR = root

const C = await import('../lib/combat.js')
const W = await import('../lib/worlds.js')
const S = await import('../lib/store.js')
const P = await import('../lib/prompts.js')

let passed = 0
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name) }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e }
}

ok('默认两套体系 + 一个内置崩溃模板', () => {
  const s = C.getSettings()
  assert.equal(s.profiles.length, 2)
  assert.equal(s.templates.length, 1)
  assert.equal(s.templates[0].builtin, true)
})

ok('体系上限 3 套，第 4 套被拒', () => {
  const mk = (i) => ({ id: 'sys_' + i, name: '体系' + i, system: '自定义' })
  C.saveSettings({ profiles: [mk(1), mk(2), mk(3)] })
  assert.equal(C.getSettings().profiles.length, 3)
  assert.throws(() => C.saveSettings({ profiles: [mk(1), mk(2), mk(3), mk(4)] }), /最多/)
})

ok('内置崩溃模板不能删', () => {
  assert.throws(() => C.saveSettings({ templates: [{ id: 'tpl_x', name: '自己的' }] }), /默认/)
  const s = C.saveSettings({ templates: [{ id: 'tpl_default', name: '默认崩溃人设', builtin: true, persona: '', language: '', actions: '' }] })
  assert.equal(s.templates[0].builtin, true)
})

const w = W.createWorld({ name: '战斗测试世界', difficulty: '战斗' })
W.updateWorld(w.id, { characters: [{ personaId: 'p1', role: 'guest' }, { personaId: 'p2', role: 'guest' }] })
const sub = W.addSubworld(w.id, { name: '试炼', difficulty: '战斗' })

ok('副本数值初始化：HP/SMA 100，信任/阵营 70–95', () => {
  const st = C.getStats(w.id, sub.id)
  assert.equal(st.player.hp, 100)
  assert.equal(st.chars.length, 2)
  for (const c of st.chars) {
    assert.equal(c.hp, 100)
    assert.equal(c.sma, 100)
    assert.ok(c.trust >= 70 && c.trust <= 95, 'trust=' + c.trust)
    assert.ok(c.faction >= 70 && c.faction <= 95, 'faction=' + c.faction)
    assert.equal(c.dead, false)
    assert.equal(c.broken, false)
  }
})

const playerP = S.savePersona({ name: '阿澈', age: 31, gender: '男', tagline: '旧船坞的机械师', relationship: '和林晚是旧识' })
S.saveConfig({ player: { personaId: playerP.id } })
const pw = W.createWorld({ name: '玩家数值世界', difficulty: '战斗' })
const psub = W.addSubworld(pw.id, { name: '入场', difficulty: '战斗' })

ok('战斗数值记录玩家 personaId 与名字', () => {
  const st = C.getStats(pw.id, psub.id)
  assert.equal(st.player.personaId, playerP.id)
  assert.equal(st.player.name, '阿澈')
})

ok('玩家锚点缺字段时省略对应分句，不吐空括号', () => {
  assert.equal(P.playerAnchorBlock({ name: '阿澈' }), '对方（玩家）是「阿澈」。不要把对方写成别人。')
  assert.equal(P.playerAnchorBlock({ name: '阿澈', gender: '男' }), '对方（玩家）是「阿澈」（男）。不要把对方写成别人。')
  assert.equal(P.playerAnchorBlock({ name: '阿澈', age: 31 }), '对方（玩家）是「阿澈」（31岁）。不要把对方写成别人。')
  assert.equal(P.playerAnchorBlock({}), '')
})

ok('伤害确定性：同样输入同结果，防御/士气/暴击方向正确', () => {
  const profile = C.getProfile()
  const base = { atk: 20, def: 10, power: 1, profile }
  const a = C.calcDamage(base)
  const b = C.calcDamage(base)
  assert.equal(a, b)
  assert.ok(C.calcDamage({ ...base, def: 100 }) < a)
  assert.ok(C.calcDamage({ ...base, moralePenalty: 0.1 }) < a)
  assert.ok(C.calcDamage({ ...base, crit: true }) > a)
  assert.ok(C.calcDamage({ ...base, atk: 0 }) >= 1)
})

ok('开始战斗：敌人入编、回合从 1 起', () => {
  const b = C.startBattle(w.id, sub.id, [{ name: '裂界兽', hp: 60, atk: 14, def: 6 }])
  assert.equal(b.enemies.length, 1)
  assert.equal(b.round, 1)
  assert.equal(b.over, false)
})

ok('逃跑：士气衰落 5 分钟、伤害 -10%', () => {
  const r = C.fleeBattle(w.id, sub.id)
  assert.ok(r.morale.until > Date.now())
  assert.equal(r.morale.penalty, 0.1)
  assert.equal(r.battle.fled, true)
  assert.ok(r.battle.nextEncounterAt >= r.morale.until)
})

ok('没有敌人时不开战', () => {
  assert.throws(() => C.startBattle(w.id, sub.id, []), /没有敌人/)
})

// ── 回合行动 / 背刺 / 死亡存档 / 恢复 / 遭遇 / 流萤记忆 ──
const E = await import('../lib/engine.js')
const M = await import('../lib/memory.js')

const bw = W.createWorld({ name: '回合测试世界', difficulty: '战斗' })
W.updateWorld(bw.id, { characters: [{ personaId: 'a1' }, { personaId: 'a2' }] })
const bsub = W.addSubworld(bw.id, { name: '演武场', difficulty: '战斗' })

ok('普攻伤害用 calcDamage，回合 +1，敌人回击存活角色', () => {
  C.startBattle(bw.id, bsub.id, [{ name: '木桩', hp: 200, atk: 14, def: 6 }])
  const expect = C.calcDamage({ atk: C.PLAYER_ATK, def: 6, power: 1, profile: C.getProfile() })
  const r = C.actBattle(bw.id, bsub.id, { action: 'attack' })
  assert.equal(r.over, false)
  assert.equal(r.battle.enemies[0].hp, 200 - expect)
  assert.equal(r.battle.round, 2)
  assert.ok(r.stats.chars.some((c) => c.hp < 100), '敌人应回击一名存活角色')
  assert.ok(r.battle.log.length >= 2)
})

ok('技能 power 用 profile.skillMult', () => {
  const before = C.getStats(bw.id, bsub.id).battle.enemies[0].hp
  const expect = C.calcDamage({ atk: C.PLAYER_ATK, def: 6, power: C.getProfile().skillMult, profile: C.getProfile() })
  const r = C.actBattle(bw.id, bsub.id, { action: 'skill' })
  assert.equal(r.battle.enemies[0].hp, before - expect)
})

ok('防御：本回合全队受到的伤害减半', () => {
  const gw = W.createWorld({ name: '防御测试世界', difficulty: '战斗' })
  W.updateWorld(gw.id, { characters: [{ personaId: 'g1' }] })
  const gsub = W.addSubworld(gw.id, { name: '守势', difficulty: '战斗' })
  C.startBattle(gw.id, gsub.id, [{ name: '木桩', hp: 500, atk: 14, def: 0 }])
  const raw = C.calcDamage({ atk: 14, def: C.CHAR_DEF, power: 1, profile: C.getProfile() })
  const half = Math.max(1, Math.round(raw / 2))
  const r1 = C.actBattle(gw.id, gsub.id, { action: 'guard' })
  assert.equal(r1.stats.chars[0].hp, 100 - half)
  const r2 = C.actBattle(gw.id, gsub.id, { action: 'attack' })
  assert.equal(r2.stats.chars[0].hp, 100 - half - raw)
})

const bw2 = W.createWorld({ name: '背刺测试世界', difficulty: '战斗' })
W.updateWorld(bw2.id, { characters: [{ personaId: 'b1' }, { personaId: 'b2' }] })
const bsub2 = W.addSubworld(bw2.id, { name: '裂隙', difficulty: '战斗' })
{
  const st = C.getStats(bw2.id, bsub2.id)
  st.chars[0].faction = 0
  st.chars[0].trust = 50
  st.chars[1].faction = 0
  st.chars[1].trust = 0
  C.saveStats(bw2.id, bsub2.id, st)
}

ok('阵营 0 背刺一次且防御减半；信任 0 不背刺、只标 trustBroken', () => {
  C.startBattle(bw2.id, bsub2.id, [{ name: '木桩', hp: 500, atk: 1, def: 0 }])
  const raw = C.calcDamage({ atk: C.BETRAY_ATK, def: C.PLAYER_DEF, power: 1, profile: C.getProfile() })
  const expect = Math.max(1, Math.round(raw / 2))
  const r = C.actBattle(bw2.id, bsub2.id, { action: 'guard' })
  assert.deepEqual(r.battle.betrayed, ['b1'])
  assert.equal(r.stats.player.hp, 100 - expect)
  assert.equal(r.stats.chars.find((c) => c.personaId === 'b2').trustBroken, true)
  const r2 = C.actBattle(bw2.id, bsub2.id, { action: 'guard' })
  assert.equal(r2.battle.betrayed.filter((x) => x === 'b1').length, 1, '同一个角色只背刺一次')
  assert.equal(r2.stats.player.hp, 100 - expect, '信任 0 的角色不应再补一刀')
})

ok('SMA 0 标记 broken', () => {
  const st = C.getStats(bw2.id, bsub2.id)
  st.chars[0].sma = 0
  C.saveStats(bw2.id, bsub2.id, st)
  const r = C.actBattle(bw2.id, bsub2.id, { action: 'attack' })
  assert.equal(r.stats.chars[0].broken, true)
})

const dw = W.createWorld({ name: '战败测试世界', difficulty: '战斗' })
const dsub = W.addSubworld(dw.id, { name: '绝境', difficulty: '战斗' })
{
  const st = C.getStats(dw.id, dsub.id)
  st.player.hp = 5
  C.saveStats(dw.id, dsub.id, st)
}

ok('玩家 hp 0：副本 done + 战败自动存档', () => {
  C.startBattle(dw.id, dsub.id, [{ name: '处刑者', hp: 500, atk: 999, def: 0 }])
  const r = C.actBattle(dw.id, dsub.id, { action: 'attack' })
  assert.equal(r.over, true)
  assert.equal(r.reason, 'player-dead')
  assert.equal(r.saved, true)
  const d = W.getWorld(dw.id)
  assert.equal(d.subworlds.find((s) => s.id === dsub.id).status, 'done')
  assert.ok(d.saves.some((s) => s.name === '战败自动存档'))
})

ok('全部敌人倒下：over + victory', () => {
  const vw = W.createWorld({ name: '胜利测试世界', difficulty: '战斗' })
  const vsub = W.addSubworld(vw.id, { name: '一触即溃', difficulty: '战斗' })
  C.startBattle(vw.id, vsub.id, [{ name: '碎屑', hp: 1, atk: 1, def: 0 }])
  const r = C.actBattle(vw.id, vsub.id, { action: 'attack' })
  assert.equal(r.over, true)
  assert.equal(r.reason, 'victory')
  assert.equal(r.battle.enemies[0].dead, true)
})

ok('恢复夹紧在 0..100：soothe +10/+3，choice 全场 +2/+2', () => {
  const st = C.getStats(bw.id, bsub.id)
  st.chars[0].sma = 95
  st.chars[0].trust = 99
  st.chars[1].trust = 99
  st.chars[1].faction = 99
  C.saveStats(bw.id, bsub.id, st)
  const s1 = C.recoverStats(bw.id, bsub.id, { kind: 'soothe', charId: 'a1' })
  assert.equal(s1.chars[0].sma, 100)
  assert.equal(s1.chars[0].trust, 100)
  const s2 = C.recoverStats(bw.id, bsub.id, { kind: 'choice' })
  assert.equal(s2.chars[0].trust, 100)
  assert.equal(s2.chars[1].trust, 100)
  assert.equal(s2.chars[1].faction, 100)
  assert.ok(s2.chars.every((c) => c.trust >= 0 && c.trust <= 100 && c.faction >= 0 && c.faction <= 100 && c.sma >= 0 && c.sma <= 100))
  assert.throws(() => C.recoverStats(bw.id, bsub.id, { kind: '乱来' }), /soothe/)
})

ok('遭遇只在世界或副本难度为「战斗」时接受', () => {
  const rawTurn = JSON.stringify({
    beats: [{ kind: 'narration', text: '雪里传来低吼。' }],
    options: [],
    encounter: { enemies: [{ name: '裂界兽', hp: 35, atk: 9, def: 3 }], reason: '有东西扑过来' },
  })
  const accepted = E.parseTurn(rawTurn, { difficulty: '战斗' }, { difficulty: '标准' })
  assert.equal(accepted.encounter.enemies[0].name, '裂界兽')
  const subAccepted = E.parseTurn(rawTurn, { difficulty: '标准' }, { difficulty: '战斗' })
  assert.equal(subAccepted.encounter.enemies.length, 1)
  const rejected = E.parseTurn(rawTurn, { difficulty: '标准' }, { difficulty: '标准' })
  assert.equal(rejected.encounter, null)
})

const promptInput = {
  world: { name: '雪原', difficulty: '战斗', characters: [{ personaId: 'px' }] },
  subworld: { name: '试炼', difficulty: '战斗' },
  personas: [{ id: 'px', name: '流萤', persona: '安静、克制。' }],
  stats: {
    player: { hp: 12, maxHp: 100 },
    chars: [{
      personaId: 'px', hp: 40, maxHp: 100, sma: 0, maxSma: 100,
      trust: 0, faction: 0, dead: false, broken: true, trustBroken: true,
    }],
  },
}

ok('SMA 0 时用崩溃模板替换正常性格，并注入副本数值', () => {
  C.saveSettings({ templates: [{ id: 'tpl_default', name: '默认崩溃人设', builtin: true, persona: '崩溃后的她只会重复一句话：「别丢下我。」', language: '', actions: '' }] })
  const prompt = E.buildTurnPrompt(promptInput)
  const text = prompt[1].content
  assert.match(text, /别丢下我/)
  assert.doesNotMatch(text, /安静、克制/)
  assert.match(text, /HP 12\/100/)
  assert.match(text, /崩溃/)
  assert.match(text, /信任破裂/)
  assert.match(prompt[0].content, /encounter/)
})

ok('崩溃模板为空时用「（模板未填写）」占位', () => {
  C.saveSettings({ templates: [{ id: 'tpl_default', name: '默认崩溃人设', builtin: true, persona: '', language: '', actions: '' }] })
  const text = E.buildTurnPrompt(promptInput)[1].content
  assert.match(text, /（模板未填写）/)
  assert.doesNotMatch(text, /安静、克制/)
})

ok('演绎提示词写清玩家名字/与在场角色的关系/一句话', () => {
  const text = E.buildTurnPrompt({
    world: { name: '雪原', difficulty: '标准', characters: [] },
    subworld: { name: '试炼', difficulty: '标准' },
    personas: [playerP],
    playerPersonaId: playerP.id,
  }).map((x) => x.content).join('\n')
  assert.match(text, /玩家（开拓者）人设：阿澈/)
  assert.match(text, /与在场角色的关系：和林晚是旧识/)
  assert.match(text, /一句话：旧船坞的机械师/)
})

ok('流萤记忆：追加带 id/importance，删除按 id 生效', () => {
  const row = M.addFireflyIndex({ text: '我记得雪停的那晚，你没有松手。', kind: 'reflection' })
  assert.ok(row.id)
  assert.equal(row.importance, 0.6)
  assert.equal(row.kind, 'reflection')
  assert.ok(M.listFireflyIndex(20).some((r) => r.id === row.id))
  assert.equal(M.deleteFireflyIndex(row.id), true)
  assert.ok(!M.listFireflyIndex(20).some((r) => r.id === row.id))
  assert.equal(M.deleteFireflyIndex(row.id), false)
  M.appendFireflyArchive(bw.id, bsub.id, 'narration', '', '雪停了。')
  assert.ok(M.listFireflyArchiveAll(50).some((r) => r.text === '雪停了。'))
})

rmSync(root, { recursive: true, force: true })
console.log('\n全部通过：' + passed + ' 项')
