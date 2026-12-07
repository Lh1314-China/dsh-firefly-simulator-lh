import { join, dirname } from 'node:path';
import { mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { DIR, readJson, writeJson, newId, getConfig, getPersona, validId } from './store.js';
import { dirOf, getWorld, addSave, updateSubworld } from './worlds.js';

// ── 战斗模式设定：数值体系（最多 3 套）、战斗倾向、崩溃人设模板 ──
export const COMBAT_FILE = join(DIR, 'combat.json');
export const MAX_PROFILES = 3;
export const TENDENCIES = ['冷漠', '热血', '谨慎', '疯癫', '守序', '自由'];

function defaultProfile(id, name, system, over) {
  return {
    id,
    name,
    system,
    atkScale: 1,
    defScale: 200,
    skillMult: 1.8,
    critMult: 1.5,
    moralePenalty: 0.1,
    ...over,
  };
}

export function defaultSettings() {
  return {
    version: 1,
    activeProfileId: 'sys_hengxing',
    tendencies: TENDENCIES.slice(),
    profiles: [
      defaultProfile('sys_hengxing', '崩铁体系', '崩铁', {}),
      defaultProfile('sys_yuanshen', '原神体系', '原神', { defScale: 240, skillMult: 1.6 }),
    ],
    // 崩溃人设模板：维护者自己写内容；builtin 不可删、可复制。
    templates: [
      { id: 'tpl_default', name: '默认崩溃人设', builtin: true, persona: '', language: '', actions: '' },
    ],
  };
}

const PROFILE_ID = /^[A-Za-z0-9_-]{2,40}$/;

function cleanStr(v, max) {
  return typeof v === 'string' ? v.slice(0, max || 4000) : '';
}

function cleanProfile(p, i) {
  const id = PROFILE_ID.test(String(p && p.id || '')) ? String(p.id) : 'sys_' + newId('p').slice(-8);
  const num = (v, lo, hi, dft) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dft;
  };
  return {
    id,
    name: cleanStr(p && p.name, 30).trim() || ('体系 ' + (i + 1)),
    system: cleanStr(p && p.system, 30).trim() || '自定义',
    atkScale: num(p && p.atkScale, 0.1, 10, 1),
    defScale: num(p && p.defScale, 10, 5000, 200),
    skillMult: num(p && p.skillMult, 1, 10, 1.8),
    critMult: num(p && p.critMult, 1, 10, 1.5),
    moralePenalty: num(p && p.moralePenalty, 0, 0.9, 0.1),
  };
}

function cleanTemplate(t, i) {
  const id = PROFILE_ID.test(String(t && t.id || '')) ? String(t.id) : ('tpl_' + newId('t').slice(-8));
  return {
    id,
    name: cleanStr(t && t.name, 40).trim() || ('崩溃人设 ' + (i + 1)),
    builtin: !!(t && t.builtin),
    persona: cleanStr(t && t.persona, 4000),
    language: cleanStr(t && t.language, 4000),
    actions: cleanStr(t && t.actions, 4000),
  };
}

export function getSettings() {
  // 首次使用：把插件内置的默认战斗设定（含维护者写好的崩溃模板）铺过来。
  if (!existsSync(COMBAT_FILE)) {
    try { mkdirSync(dirname(COMBAT_FILE), { recursive: true }); copyFileSync(new URL('../defaults/combat.json', import.meta.url), COMBAT_FILE); } catch { /* ignore */ }
  }
  const raw = readJson(COMBAT_FILE, null);
  const base = defaultSettings();
  if (!raw || typeof raw !== 'object') return base;
  const profiles = Array.isArray(raw.profiles) && raw.profiles.length
    ? raw.profiles.slice(0, MAX_PROFILES).map(cleanProfile)
    : base.profiles;
  const templates = Array.isArray(raw.templates) && raw.templates.length
    ? raw.templates.map(cleanTemplate)
    : base.templates;
  // builtin 模板必须在
  if (!templates.some((t) => t.builtin)) templates.unshift({ ...base.templates[0] });
  return {
    version: 1,
    activeProfileId: profiles.some((p) => p.id === raw.activeProfileId) ? raw.activeProfileId : profiles[0].id,
    tendencies: Array.isArray(raw.tendencies) && raw.tendencies.length
      ? raw.tendencies.slice(0, 30).map((x) => cleanStr(x, 20).trim()).filter(Boolean)
      : base.tendencies,
    profiles,
    templates,
  };
}

export function saveSettings(patch) {
  const cur = getSettings();
  const p = patch || {};
  if (Array.isArray(p.profiles)) {
    if (p.profiles.length > MAX_PROFILES) throw new Error('最多只能有 ' + MAX_PROFILES + ' 套数值体系');
    cur.profiles = p.profiles.map(cleanProfile).slice(0, MAX_PROFILES);
    if (!cur.profiles.length) throw new Error('至少要留一套数值体系');
  }
  if (Array.isArray(p.tendencies)) {
    cur.tendencies = p.tendencies.slice(0, 30).map((x) => cleanStr(x, 20).trim()).filter(Boolean);
  }
  if (Array.isArray(p.templates)) {
    const next = p.templates.map(cleanTemplate);
    if (!next.some((t) => t.builtin)) throw new Error('默认崩溃人设模板不能删除');
    cur.templates = next;
  }
  if (typeof p.activeProfileId === 'string' && cur.profiles.some((x) => x.id === p.activeProfileId)) {
    cur.activeProfileId = p.activeProfileId;
  }
  if (!cur.profiles.some((x) => x.id === cur.activeProfileId)) cur.activeProfileId = cur.profiles[0].id;
  writeJson(COMBAT_FILE, cur);
  return cur;
}

export function getProfile(id) {
  const s = getSettings();
  return s.profiles.find((p) => p.id === (id || s.activeProfileId)) || s.profiles[0];
}

// ── 副本数值：每个副本独立；玩家只有 HP ──
const rand = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));

/**
 * 玩家锚点：调用方（世界页 / 路由）给的优先，没给就用全局 config.player.personaId。
 * 人设不存在时当作没绑定，别把 stats 指向一个删掉的人。
 */
function resolvePlayerPersonaId(explicit) {
  const own = String(explicit || '');
  if (validId(own) && getPersona(own)) return own;
  const cfg = getConfig().player || {};
  const pid = validId(cfg.personaId) ? String(cfg.personaId) : '';
  return pid && getPersona(pid) ? pid : '';
}

function withPlayerName(stats) {
  if (!stats || !stats.player) return stats;
  const pid = String(stats.player.personaId || '');
  const p = pid ? getPersona(pid) : null;
  stats.player.name = p ? p.name : '';
  return stats;
}

function statsPath(worldId, subworldId) {
  return join(dirOf(worldId), 'stats', String(subworldId) + '.json');
}

export function initStats(worldId, subworldId, playerPersonaId) {
  const data = getWorld(worldId);
  const world = data.world;
  const chars = (world.characters || []).map((c) => ({
    personaId: c.personaId,
    hp: 100,
    maxHp: 100,
    trust: rand(70, 95),
    faction: rand(70, 95),
    sma: 100,
    maxSma: 100,
    dead: false,
    broken: false,
  }));
  const playerPid = resolvePlayerPersonaId(playerPersonaId);
  const player = playerPid ? getPersona(playerPid) : null;
  const stats = {
    subworldId,
    player: { hp: 100, maxHp: 100, personaId: playerPid, name: player ? player.name : '' },
    chars,
    morale: { until: 0, penalty: 0 },
    battle: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  writeJson(statsPath(worldId, subworldId), stats);
  return stats;
}

export function getStats(worldId, subworldId, playerPersonaId) {
  const s = readJson(statsPath(worldId, subworldId), null);
  if (s && s.subworldId === subworldId) {
    if (!s.player || typeof s.player !== 'object') s.player = { hp: 100, maxHp: 100 };
    // 老存档没有 personaId：下次打开时按当前身份补上，不用等它重新初始化。
    const want = resolvePlayerPersonaId(playerPersonaId);
    if (want && s.player.personaId !== want) {
      s.player.personaId = want;
      saveStats(worldId, subworldId, s);
    }
    return withPlayerName(s);
  }
  return initStats(worldId, subworldId, playerPersonaId);
}

export function saveStats(worldId, subworldId, stats) {
  stats.updatedAt = new Date().toISOString();
  const file = statsPath(worldId, subworldId);
  try { mkdirSync(dirname(file), { recursive: true }); } catch { /* ignore */ }
  writeJson(file, stats);
  return stats;
}

// ── 确定性伤害：不含随机；暴击由调用方明确传入 ──
export function calcDamage({ atk, def, power, profile, moralePenalty, crit }) {
  const p = profile || getProfile();
  const a = Number(atk) || 0;
  const d = Math.max(0, Number(def) || 0);
  const pw = Number.isFinite(Number(power)) ? Math.max(0.1, Number(power)) : 1;
  const scale = Number(p.defScale) || 200;
  const reduction = Math.min(0.85, d / (d + scale));
  const morale = Math.max(0, Math.min(0.9, Number(moralePenalty) || 0));
  const critMult = crit ? (Number(p.critMult) || 1.5) : 1;
  const raw = a * pw * (1 - reduction) * (1 - morale) * critMult;
  return Math.max(1, Math.round(raw));
}

export function moralePenalty(stats, now) {
  const m = (stats && stats.morale) || {};
  const t = now || Date.now();
  if (!m.until || m.until <= t) return 0;
  return Math.min(0.9, Math.max(0, Number(m.penalty) || 0));
}

// ── 玩家出手数值：写死在这里，保证同样输入同结果（不随机） ──
export const PLAYER_ATK = 24;
export const PLAYER_DEF = 12;
export const CHAR_DEF = 8;
export const BETRAY_ATK = 18;
export const ITEM_HEAL = 25;

const clamp100 = (v) => Math.max(0, Math.min(100, Number(v) || 0));

function pushLog(battle, text) {
  if (!Array.isArray(battle.log)) battle.log = [];
  battle.log.push(String(text || '').slice(0, 200));
  if (battle.log.length > 80) battle.log.splice(0, battle.log.length - 80);
}

function lowestAliveChar(chars) {
  return (chars || [])
    .filter((c) => !c.dead && Number(c.hp) > 0)
    .sort((a, b) => (Number(a.hp) || 0) - (Number(b.hp) || 0))[0] || null;
}

function markStatus(stats) {
  for (const c of stats.chars || []) {
    if (Number(c.hp) <= 0) { c.hp = 0; c.dead = true; }
    if (Number(c.sma) <= 0) c.broken = true;
    if (Number(c.trust) <= 0) c.trustBroken = true;
  }
  if (Number(stats.player && stats.player.hp) <= 0) stats.player.hp = 0;
  if (stats.battle && Array.isArray(stats.battle.enemies)) {
    for (const e of stats.battle.enemies) {
      if (Number(e.hp) <= 0) { e.hp = 0; e.dead = true; }
    }
  }
}

/** 玩家倒下：副本置 done + 自动存档（存档走 worlds.addSave，name 固定「战败自动存档」）。 */
function saveDefeat(worldId, subworldId, stats) {
  const battle = stats.battle;
  battle.over = true;
  battle.result = 'player-dead';
  battle.round = (Number(battle.round) || 1) + 1;
  pushLog(battle, '开拓者倒下了，副本结束。');
  let subworldEnded = false;
  try {
    updateSubworld(worldId, subworldId, { status: 'done' });
    subworldEnded = true;
  } catch { /* 副本不存在也不吞掉战败结果：下面如实返回 subworldEnded=false */ }
  let saved = false;
  let save = null;
  try {
    save = addSave(worldId, {
      name: '战败自动存档',
      note: '战斗失败自动存档（第 ' + battle.round + ' 回合）',
      subworldId,
      state: {
        at: new Date().toISOString(),
        player: stats.player,
        chars: stats.chars,
        battle,
      },
    });
    saved = true;
  } catch { /* 存档失败不冒充成功：返回 saved=false */ }
  saveStats(worldId, subworldId, stats);
  return { battle, stats, over: true, reason: 'player-dead', saved, subworldEnded, save };
}

/** 一回合行动：玩家出手 → 阵营背刺 → 敌人 AI 回击。全部确定性，不含随机。 */
export function actBattle(worldId, subworldId, input = {}) {
  const stats = getStats(worldId, subworldId, input.playerPersonaId);
  const battle = stats.battle;
  if (!battle || battle.over) throw new Error('现在没有战斗');
  if (!Array.isArray(battle.enemies)) battle.enemies = [];
  if (!Array.isArray(battle.betrayed)) battle.betrayed = [];
  if (!Array.isArray(stats.chars)) stats.chars = [];
  const profile = getProfile(input.profileId);
  const action = ['attack', 'skill', 'guard', 'item', 'custom'].includes(input.action) ? input.action : 'attack';
  const morale = moralePenalty(stats);
  battle.guard = false;

  // 上一回合就已经倒下的玩家：这里立即收尾，不让战斗卡在 hp 0。
  if (Math.max(0, Number(stats.player && stats.player.hp) || 0) <= 0) {
    markStatus(stats);
    return saveDefeat(worldId, subworldId, stats);
  }

  const aliveEnemies = battle.enemies.filter((e) => !e.dead && Number(e.hp) > 0);
  if (!aliveEnemies.length) {
    battle.over = true;
    battle.result = 'victory';
    saveStats(worldId, subworldId, stats);
    return { battle, stats, over: true, reason: 'victory', saved: false };
  }

  // 玩家出手
  if (action === 'attack' || action === 'skill') {
    const target = aliveEnemies.find((e) => e.id && e.id === input.targetId) || aliveEnemies[0];
    const power = action === 'skill' ? profile.skillMult : 1;
    const dmg = calcDamage({ atk: PLAYER_ATK, def: target.def, power, profile, moralePenalty: morale });
    target.hp = Math.max(0, (Number(target.hp) || 0) - dmg);
    if (target.hp <= 0) target.dead = true;
    pushLog(battle, `第${battle.round}回合：你${action === 'skill' ? '施放技能' : '攻击'}「${target.name}」，造成 ${dmg} 点伤害。`);
  } else if (action === 'guard') {
    battle.guard = true;
    pushLog(battle, `第${battle.round}回合：你摆出防御姿态（本回合全队受到的伤害减半）。`);  } else if (action === 'item') {
    const maxHp = Math.max(1, Number(stats.player.maxHp) || 100);
    const before = Math.max(0, Math.min(maxHp, Number(stats.player.hp) || 0));
    stats.player.hp = Math.min(maxHp, before + ITEM_HEAL);
    pushLog(battle, `第${battle.round}回合：你使用物品，恢复 ${stats.player.hp - before} 点 HP。`);
  } else {
    const customText = cleanStr(input.customText, 80).trim();
    pushLog(battle, `第${battle.round}回合：你${customText ? '：' + customText : '按自己的方式行动'}。`);
  }

  // 全部敌人倒下 → 胜利，敌人不再回击
  if (battle.enemies.every((e) => e.dead || Number(e.hp) <= 0)) {
    battle.over = true;
    battle.result = 'victory';
    battle.round = (Number(battle.round) || 1) + 1;
    pushLog(battle, '战斗胜利。');
    markStatus(stats);
    saveStats(worldId, subworldId, stats);
    return { battle, stats, over: true, reason: 'victory', saved: false };
  }

  // 阵营 <=0 的角色背刺一次；信任 0 不背刺，只标 trustBroken
  for (const c of stats.chars) {
    if (c.dead) continue;
    if (Number(c.faction) <= 0 && Number(c.trust) > 0 && !battle.betrayed.includes(c.personaId)) {
      battle.betrayed.push(c.personaId);
      const raw = calcDamage({ atk: BETRAY_ATK, def: PLAYER_DEF, power: 1, profile, moralePenalty: morale });
      const dmg = battle.guard ? Math.max(1, Math.round(raw / 2)) : raw;
      stats.player.hp = Math.max(0, (Number(stats.player.hp) || 0) - dmg);
      pushLog(battle, `${c.personaId} 阵营崩塌，从背后刺了你一刀，造成 ${dmg} 点伤害。`);
      if (Math.max(0, Number(stats.player.hp) || 0) <= 0) {
        markStatus(stats);
        return saveDefeat(worldId, subworldId, stats);
      }
    }
  }

  // 敌人 AI：优先打血最少的存活角色；没有角色才打玩家
  for (const enemy of battle.enemies) {
    if (enemy.dead || Number(enemy.hp) <= 0) continue;
    const targetChar = lowestAliveChar(stats.chars);
    if (targetChar) {
      const raw = calcDamage({ atk: enemy.atk, def: CHAR_DEF, power: 1, profile, moralePenalty: morale });
      const dmg = battle.guard ? Math.max(1, Math.round(raw / 2)) : raw;
      targetChar.hp = Math.max(0, (Number(targetChar.hp) || 0) - dmg);
      if (targetChar.hp <= 0) targetChar.dead = true;
      pushLog(battle, `「${enemy.name}」回击 ${targetChar.personaId}，造成 ${dmg} 点伤害。`);
    } else {
      const raw = calcDamage({ atk: enemy.atk, def: PLAYER_DEF, power: 1, profile, moralePenalty: morale });
      const dmg = battle.guard ? Math.max(1, Math.round(raw / 2)) : raw;
      stats.player.hp = Math.max(0, (Number(stats.player.hp) || 0) - dmg);
      pushLog(battle, `「${enemy.name}」回击你，造成 ${dmg} 点伤害。`);
      if (Math.max(0, Number(stats.player.hp) || 0) <= 0) {
        markStatus(stats);
        return saveDefeat(worldId, subworldId, stats);
      }
    }
  }

  battle.guard = false;
  battle.round = (Number(battle.round) || 1) + 1;
  markStatus(stats);
  saveStats(worldId, subworldId, stats);
  return { battle, stats, over: false, reason: '', saved: false };
}

/** 和平恢复：soothe 单向安抚一人（SMA+10/信任+3），choice 全场（信任+2/阵营+2），都夹在 0..100。 */
export function recoverStats(worldId, subworldId, input = {}) {
  const stats = getStats(worldId, subworldId, input.playerPersonaId);
  const kind = input.kind === 'choice' ? 'choice' : (input.kind === 'soothe' ? 'soothe' : '');
  if (!kind) throw new Error('恢复方式只能是 soothe 或 choice');
  const chars = Array.isArray(stats.chars) ? stats.chars : [];
  if (kind === 'soothe') {
    const charId = String(input.charId || '');
    const target = chars.find((c) => c.personaId === charId);
    if (!target) throw new Error('没有这个角色：' + charId);
    target.sma = clamp100((Number(target.sma) || 0) + 10);
    target.trust = clamp100((Number(target.trust) || 0) + 3);
    target.trustBroken = false;
  } else {
    for (const c of chars) {
      c.trust = clamp100((Number(c.trust) || 0) + 2);
      c.faction = clamp100((Number(c.faction) || 0) + 2);
      c.trustBroken = false;
    }
  }
  saveStats(worldId, subworldId, stats);
  return stats;
}

// ── 战斗状态机（供路由调用；规则保持确定性） ──
export function startBattle(worldId, subworldId, enemies, playerPersonaId) {
  const stats = getStats(worldId, subworldId, playerPersonaId);
  if (stats.battle && !stats.battle.over) throw new Error('已经在一场战斗里');
  const list = (Array.isArray(enemies) ? enemies : []).slice(0, 12).map((e, i) => ({
    id: 'e' + (i + 1),
    name: cleanStr(e && e.name, 40).trim() || ('敌人 ' + (i + 1)),
    hp: Math.max(1, Math.min(9999, Number(e && e.hp) || 40)),
    maxHp: Math.max(1, Math.min(9999, Number(e && e.hp) || 40)),
    atk: Math.max(1, Math.min(999, Number(e && e.atk) || 12)),
    def: Math.max(0, Math.min(999, Number(e && e.def) || 4)),
    tendency: cleanStr(e && e.tendency, 20) || '敌对',
  }));
  if (!list.length) throw new Error('没有敌人');
  stats.battle = {
    enemies: list,
    round: 1,
    over: false,
    log: [],
    betrayed: [],
    guard: false,
    startedAt: new Date().toISOString(),
  };
  saveStats(worldId, subworldId, stats);
  return stats.battle;
}

export function fleeBattle(worldId, subworldId, minutes, playerPersonaId) {
  const stats = getStats(worldId, subworldId, playerPersonaId);
  if (!stats.battle) throw new Error('现在没有战斗');
  const mins = Math.max(1, Math.min(60, Number(minutes) || 5));
  stats.morale = { until: Date.now() + mins * 60000, penalty: 0.1 };
  stats.battle.over = true;
  stats.battle.fled = true;
  stats.battle.nextEncounterAt = stats.morale.until;
  const battle = stats.battle;
  saveStats(worldId, subworldId, stats);
  return { battle, morale: stats.morale };
}
