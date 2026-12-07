/**
 * 崩铁流萤模拟器 · 世界库
 *
 * 数据结构（全部在 <DSH_HOME>/dsh-firefly-simulator/<profile>/ 之下）：
 *   worlds/<worldId>/world.json       世界：名称/头像/世界观/难度/角色表
 *   worlds/<worldId>/subworlds.json   副本列表（子会话）
 *   worlds/<worldId>/saves.json       存档列表
 *   worlds/<worldId>/map.json         副本地图（P1 先留空）
 *
 * 只做文件读写，不碰网络、不碰其它插件目录。
 */
import { join } from 'node:path'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, renameSync } from 'node:fs'
import { DIR } from './store.js'

const ID_RE = /^[a-zA-Z0-9_-]{1,40}$/
const MAX_TEXT = 20000

function root() {
  return join(DIR, 'worlds')
}

function ensure() {
  const r = root()
  if (!existsSync(r)) mkdirSync(r, { recursive: true })
  return r
}

export function dirOf(id) {
  if (!ID_RE.test(String(id || ''))) throw new Error('非法世界 id：' + id)
  return join(root(), id)
}

function readJson(p, fallback) {
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(p, obj) {
  writeFileSync(p, JSON.stringify(obj, null, 2))
}

function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

function cleanText(v, max) {
  return String(v ?? '').slice(0, max || MAX_TEXT)
}

/** 副本地图节点：只收 {id,name,note}，上限 200 个。 */
function cleanMap(input) {
  if (!Array.isArray(input)) return []
  let seenCurrent = false
  return input.slice(0, 200).map((n, i) => {
    const cur = !!(n && n.current) && !seenCurrent
    if (cur) seenCurrent = true
    return {
      id: ID_RE.test(String(n && n.id || '')) ? String(n.id) : 'm_' + Date.now().toString(36) + '_' + i,
      name: cleanText(n && n.name, 60).trim() || ('节点 ' + (i + 1)),
      note: cleanText(n && n.note, 500),
      current: cur,
    }
  })
}

export function listWorlds() {
  ensure()
  const rows = []
  for (const d of readdirSync(root(), { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const w = readJson(join(root(), d.name, 'world.json'), null)
    if (!w) continue
    rows.push({
      id: w.id || d.name,
      name: w.name || '未命名世界',
      avatar: w.avatar || '',
      worldview: w.worldview || '',
      difficulty: w.difficulty || '标准',
      characters: (w.characters || []).length,
      subworlds: readJson(join(root(), d.name, 'subworlds.json'), []).length,
      saves: readJson(join(root(), d.name, 'saves.json'), []).length,
      updatedAt: w.updatedAt || w.createdAt || '',
    })
  }
  return rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export function createWorld(input = {}) {
  ensure()
  const id = newId('w')
  const dir = join(root(), id)
  mkdirSync(dir, { recursive: true })
  const now = new Date().toISOString()
  const world = {
    id,
    name: cleanText(input.name, 60).trim() || '未命名世界',
    avatar: cleanText(input.avatar, 500),
    background: cleanText(input.background, 500),
    worldview: cleanText(input.worldview),
    difficulty: cleanText(input.difficulty, 20) || '标准',
    characters: [],
    playerPersonaId: '',
    worldline: { deviation: 0, pending: false, splits: 0, lastEvent: '', requirements: [] },
    createdAt: now,
    updatedAt: now,
  }
  writeJson(join(dir, 'world.json'), world)
  writeJson(join(dir, 'subworlds.json'), [])
  writeJson(join(dir, 'saves.json'), [])
  writeJson(join(dir, 'map.json'), { nodes: [], note: '' })
  return world
}

export function getWorld(id) {
  const dir = dirOf(id)
  const world = readJson(join(dir, 'world.json'), null)
  if (!world) throw new Error('世界不存在：' + id)
  return {
    world,
    subworlds: readJson(join(dir, 'subworlds.json'), []),
    saves: readJson(join(dir, 'saves.json'), []),
    map: readJson(join(dir, 'map.json'), { nodes: [], note: '' }),
  }
}

export function updateWorld(id, patch = {}) {
  const dir = dirOf(id)
  const world = readJson(join(dir, 'world.json'), null)
  if (!world) throw new Error('世界不存在：' + id)
  if (patch.name !== undefined) world.name = cleanText(patch.name, 60).trim() || world.name
  if (patch.avatar !== undefined) world.avatar = cleanText(patch.avatar, 500)
  if (patch.background !== undefined) world.background = cleanText(patch.background, 500)
  if (patch.worldview !== undefined) world.worldview = cleanText(patch.worldview)
  if (patch.difficulty !== undefined) world.difficulty = cleanText(patch.difficulty, 20) || world.difficulty
  if (patch.playerPersonaId !== undefined) world.playerPersonaId = cleanText(patch.playerPersonaId, 60)
  if (patch.characters !== undefined && Array.isArray(patch.characters)) {
    world.characters = patch.characters.slice(0, 200).map((c) => ({
      personaId: cleanText(c && c.personaId, 60),
      role: cleanText(c && c.role, 40) || 'guest',
      addedAt: (c && c.addedAt) || new Date().toISOString(),
    })).filter((c) => c.personaId)
  }
  world.updatedAt = new Date().toISOString()
  writeJson(join(dir, 'world.json'), world)
  return world
}

export function deleteWorld(id) {
  const dir = dirOf(id)
  if (!existsSync(dir)) throw new Error('世界不存在：' + id)
  rmSync(dir, { recursive: true, force: true })
  return { ok: true }
}

// ── 世界线 ──────────────────────────────────────────────────
export function getWorldline(worldId) {
  const dir = dirOf(worldId)
  const world = readJson(join(dir, 'world.json'), null)
  if (!world) throw new Error('世界不存在：' + worldId)
  const wl = world.worldline || {}
  return {
    deviation: Number.isFinite(wl.deviation) ? Math.max(0, Math.min(1, wl.deviation)) : 0,
    pending: !!wl.pending,
    splits: Number(wl.splits) || 0,
    lastEvent: String(wl.lastEvent || ''),
    requirements: Array.isArray(wl.requirements) ? wl.requirements.slice(-20) : [],
  }
}

export function setWorldline(worldId, patch = {}) {
  const dir = dirOf(worldId)
  const world = readJson(join(dir, 'world.json'), null)
  if (!world) throw new Error('世界不存在：' + worldId)
  const cur = world.worldline || {}
  const next = {
    deviation: Number.isFinite(patch.deviation) ? Math.max(0, Math.min(1, patch.deviation)) : (Number(cur.deviation) || 0),
    pending: patch.pending !== undefined ? !!patch.pending : !!cur.pending,
    splits: patch.splits !== undefined ? (Number(patch.splits) || 0) : (Number(cur.splits) || 0),
    lastEvent: patch.lastEvent !== undefined ? cleanText(patch.lastEvent, 120) : String(cur.lastEvent || ''),
    requirements: Array.isArray(patch.requirements) ? patch.requirements.slice(-20) : (Array.isArray(cur.requirements) ? cur.requirements : []),
  }
  world.worldline = next
  world.updatedAt = new Date().toISOString()
  writeJson(join(dir, 'world.json'), world)
  return next
}

/** 每轮记一条世界线快照（回滚时恢复）。只保留最近 300 条。 */
export function appendWorldlineHistory(worldId, item = {}) {
  const dir = dirOf(worldId)
  const p = join(dir, 'worldline-history.jsonl')
  const row = {
    at: new Date().toISOString(),
    turnId: cleanText(item.turnId, 40),
    subworldId: cleanText(item.subworldId, 40),
    deviation: Number.isFinite(item.deviation) ? item.deviation : 0,
    pending: !!item.pending,
    splits: Number(item.splits) || 0,
    lastEvent: cleanText(item.lastEvent, 120),
    // 世界线要求也要随快照回滚，否则分线前的要求会留在提示词里
    requirements: Array.isArray(item.requirements) ? item.requirements.slice(-20).map((r) => cleanText(r, 300)) : [],
  }
  appendFileSync(p, JSON.stringify(row) + '\n')
  // 裁剪：每个副本保留最近 300 条（不挤掉其他副本的快照）
  try {
    const lines = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim())
    if (lines.length > 600) {
      const perSub = new Map()
      const kept = []
      for (let i = lines.length - 1; i >= 0; i--) {
        let r
        try { r = JSON.parse(lines[i]) } catch { kept.unshift(lines[i]); continue }
        const sid = String(r.subworldId || '')
        const n = perSub.get(sid) || 0
        if (n < 300) { kept.unshift(lines[i]); perSub.set(sid, n + 1) }
      }
      if (kept.length !== lines.length) atomicWrite(p, kept.join('\n') + '\n')
    }
  } catch { /* ignore */ }
  return row
}

/** 回滚世界线到某副本的某楼层（找不到快照时保持当前世界线不动）。 */
export function rollbackWorldline(worldId, subworldId, keepTurnId) {
  const dir = dirOf(worldId)
  const p = join(dir, 'worldline-history.jsonl')
  let rows = []
  try {
    rows = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  } catch { rows = [] }
  const target = String(keepTurnId || '')
  const sub = String(subworldId || '')
  // 旧历史行没有 subworldId：当前副本可以匹配它（当时世界线还是全局的）
  const hit = rows
    .filter((r) => String(r.turnId || '') === target && (String(r.subworldId || '') === sub || (sub && !r.subworldId)))
    .pop()
  if (hit) {
    setWorldline(worldId, hit)
    // 只删严格位于目标之后的同副本快照；目标行本身保留（否则二次回滚恢复不了世界线）
    const keep = []
    let seen = false
    for (const r of rows) {
      const sameSub = String(r.subworldId || '') === sub
      const isTarget = sameSub && String(r.turnId || '') === target
      if (isTarget) { keep.push(r); seen = true; continue }
      if (!(sameSub && seen)) keep.push(r)
    }
    try { atomicWrite(p, keep.length ? keep.map((r) => JSON.stringify(r)).join('\n') + '\n' : '') } catch { /* ignore */ }
    return { restored: true, deviation: hit.deviation }
  }
  // 找不到快照（旧 at: key / 历史被裁剪 / 坏行）时不要动当前世界线，避免清掉用户写的要求
  return { restored: false }
}

// ── 副本（子会话） ─────────────────────────────────────────────
export function addSubworld(worldId, input = {}) {
  const dir = dirOf(worldId)
  if (!existsSync(join(dir, 'world.json'))) throw new Error('世界不存在：' + worldId)
  const list = readJson(join(dir, 'subworlds.json'), [])
  const item = {
    id: newId('s'),
    name: cleanText(input.name, 60).trim() || '新副本',
    goal: cleanText(input.goal, 2000),
    plot: cleanText(input.plot),
    difficulty: cleanText(input.difficulty, 20) || '标准',
    map: cleanMap(input.map),
    status: 'open',
    createdAt: new Date().toISOString(),
  }
  list.push(item)
  writeJson(join(dir, 'subworlds.json'), list)
  return item
}

export function updateSubworld(worldId, sid, patch = {}) {
  const dir = dirOf(worldId)
  const list = readJson(join(dir, 'subworlds.json'), [])
  const item = list.find((x) => x.id === sid)
  if (!item) throw new Error('副本不存在：' + sid)
  if (patch.name !== undefined) item.name = cleanText(patch.name, 60).trim() || item.name
  if (patch.goal !== undefined) item.goal = cleanText(patch.goal, 2000)
  if (patch.plot !== undefined) item.plot = cleanText(patch.plot)
  if (patch.difficulty !== undefined) item.difficulty = cleanText(patch.difficulty, 20) || item.difficulty
  if (patch.map !== undefined) item.map = cleanMap(patch.map)
  if (patch.status !== undefined && ['open', 'done'].includes(patch.status)) item.status = patch.status
  writeJson(join(dir, 'subworlds.json'), list)
  return item
}

export function deleteSubworld(worldId, sid) {
  const dir = dirOf(worldId)
  const list = readJson(join(dir, 'subworlds.json'), [])
  const next = list.filter((x) => x.id !== sid)
  if (next.length === list.length) throw new Error('副本不存在：' + sid)
  writeJson(join(dir, 'subworlds.json'), next)
  return { ok: true }
}

// ── 世界角色表 ───────────────────────────────────────────────
export function addCharacter(worldId, input = {}) {
  const dir = dirOf(worldId)
  const world = readJson(join(dir, 'world.json'), null)
  if (!world) throw new Error('世界不存在：' + worldId)
  const personaId = cleanText(input.personaId, 60).trim()
  if (!personaId) throw new Error('缺 personaId')
  world.characters = world.characters || []
  if (!world.characters.some((c) => c.personaId === personaId)) {
    world.characters.push({ personaId, role: cleanText(input.role, 40) || 'guest', addedAt: new Date().toISOString() })
    world.updatedAt = new Date().toISOString()
    writeJson(join(dir, 'world.json'), world)
  }
  return world
}

export function removeCharacter(worldId, personaId) {
  const dir = dirOf(worldId)
  const world = readJson(join(dir, 'world.json'), null)
  if (!world) throw new Error('世界不存在：' + worldId)
  world.characters = (world.characters || []).filter((c) => c.personaId !== personaId)
  world.updatedAt = new Date().toISOString()
  writeJson(join(dir, 'world.json'), world)
  return world
}

// ── 存档 ─────────────────────────────────────────────────────
export function addSave(worldId, input = {}) {
  const dir = dirOf(worldId)
  let list = readJson(join(dir, 'saves.json'), [])
  if (!Array.isArray(list)) list = []
  const item = {
    id: newId('save'),
    name: cleanText(input.name, 60).trim() || '存档 ' + (list.length + 1),
    note: cleanText(input.note, 500),
    subworldId: cleanText(input.subworldId, 40),
    state: input.state ?? null,
    createdAt: new Date().toISOString(),
  }
  list.push(item)
  // 上限 20 条：超额时优先淘汰「回滚前自动存档」，手动存档尽量保留（绝不静默删手动档）
  if (list.length > 20) {
    list.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    while (list.length > 20) {
      const idx = list.findIndex((x) => /回滚前自动存档/.test(String(x.name || '')))
      if (idx >= 0) list.splice(idx, 1)
      else list.shift()
    }
  }
  // 原子写：写一半崩溃不会让 saves.json 变坏把所有存档一起带走
  atomicWrite(join(dir, 'saves.json'), JSON.stringify(list, null, 2))
  return item
}

export function updateSave(worldId, saveId, patch = {}) {
  const dir = dirOf(worldId)
  const list = readJson(join(dir, 'saves.json'), [])
  const item = list.find((x) => x.id === saveId)
  if (!item) throw new Error('存档不存在：' + saveId)
  if (patch.name !== undefined) item.name = cleanText(patch.name, 60).trim() || item.name
  if (patch.note !== undefined) item.note = cleanText(patch.note, 500)
  writeJson(join(dir, 'saves.json'), list)
  return item
}

export function listSaves(worldId) {
  const dir = dirOf(worldId)
  const list = readJson(join(dir, 'saves.json'), [])
  return Array.isArray(list) ? list : []
}

/** 回滚快照：turns 全文（原始字符串）。 */
export function snapshotTurns(worldId) {
  const p = join(dirOf(worldId), 'turns.jsonl')
  return existsSync(p) ? readFileSync(p, 'utf8') : ''
}
export function restoreTurns(worldId, text) {
  if (typeof text !== 'string') return false
  writeFileSync(join(dirOf(worldId), 'turns.jsonl'), text, 'utf8')
  return true
}

export function snapshotWorldlineHistory(worldId) {
  const p = join(dirOf(worldId), 'worldline-history.jsonl')
  return existsSync(p) ? readFileSync(p, 'utf8') : ''
}
export function restoreWorldlineHistory(worldId, text) {
  if (typeof text !== 'string') return false
  const p = join(dirOf(worldId), 'worldline-history.jsonl')
  if (text) writeFileSync(p, text, 'utf8')
  else { try { rmSync(p, { force: true }) } catch { /* ignore */ } }
  return true
}

export function deleteSave(worldId, saveId) {  const dir = dirOf(worldId)
  const list = readJson(join(dir, 'saves.json'), [])
  const next = list.filter((x) => x.id !== saveId)
  if (next.length === list.length) throw new Error('存档不存在：' + saveId)
  writeJson(join(dir, 'saves.json'), next)
  return { ok: true }
}

// ── 对话记录（turns.jsonl，按副本过滤） ─────────────────────
export function appendTurn(worldId, entry = {}) {
  const dir = dirOf(worldId)
  if (!existsSync(join(dir, 'world.json'))) throw new Error('世界不存在：' + worldId)
  const sub = cleanText(entry.subworldId, 40)
  const turnId = cleanText(entry.turnId, 40)
  // 楼层：调用方一轮内批量写时可直接传 floor（省掉每次全量读 turns）；
  // 不传时同一 turnId 的连续行共用一个楼层，换 turnId 才 +1；
  // 旧数据（无 floor/turnId）按 listFloors 的序号兜底，避免新回合从 1 重新开始
  let floor = 1
  if (Number.isFinite(Number(entry.floor)) && Number(entry.floor) >= 1) {
    floor = Number(entry.floor)
  } else {
    try {
      const floors = listFloors(worldId, sub)
      const lastF = floors[floors.length - 1]
      floor = lastF ? (Number(lastF.floor) || floors.length) : 0
      if (!turnId || !lastF || String(lastF.turnId || '') !== turnId) floor += 1
      if (floor < 1) floor = 1
    } catch { /* 首个楼层 */ }
  }
  const row = {
    at: new Date().toISOString(),
    turnId,
    floor,
    subworldId: sub,
    role: entry.role === 'player' ? 'player' : 'npc',
    kind: entry.kind === 'line' ? 'line' : 'narration',
    speaker: cleanText(entry.speaker, 40),
    text: cleanText(entry.text, 4000),
  }
  appendFileSync(join(dir, 'turns.jsonl'), JSON.stringify(row) + '\n')
  return row
}

export function listTurns(worldId, subworldId = '', limit = 100) {
  const dir = dirOf(worldId)
  const p = join(dir, 'turns.jsonl')
  if (!existsSync(p)) return []
  const rows = []
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (!subworldId || r.subworldId === subworldId) rows.push(r)
    } catch { /* 坏行跳过，不影响整段 */ }
  }
  return rows.slice(-Math.max(1, Math.min(50000, Number(limit) || 100)))
}

/** 按楼层聚合（turnId 或旧数据的 at 作为楼层键）。 */
export function listFloors(worldId, subworldId = '') {
  const rows = listTurns(worldId, subworldId, 50000)
  const floors = []
  let cur = null
  for (const r of rows) {
    const key = String(r.turnId || ('at:' + r.at))
    if (!cur || cur.key !== key) {
      cur = {
        key,
        turnId: String(r.turnId || ''),
        floor: Number(r.floor) || floors.length + 1,
        at: String(r.at || ''),
        lines: 0,
        preview: '',
      }
      floors.push(cur)
    }
    cur.lines += 1
    if (!cur.preview && r.text) cur.preview = String(r.text).slice(0, 80)
  }
  return floors
}

/** 回滚到某楼层（含）：删除该副本里目标楼层之后的所有 turns；其他副本不动。 */
export function rollbackTurns(worldId, subworldId, keepKey) {
  const dir = dirOf(worldId)
  const p = join(dir, 'turns.jsonl')
  if (!existsSync(p)) throw new Error('没有对话记录')
  if (!subworldId) throw new Error('回滚必须指定副本（subworldId）')
  const target = String(keepKey || '')
  if (!target) throw new Error('缺目标楼层')
  const lines = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim())
  // 先找出目标楼层在该副本里的最后一个行号与时间
  let keepIndex = -1
  let keepAt = ''
  let keepFloor = 0
  const rows = []
  for (const line of lines) {
    let r
    try { r = JSON.parse(line) } catch { rows.push(null); continue }
    rows.push(r)
    if (r.subworldId === subworldId) {
      const key = String(r.turnId || ('at:' + r.at))
      if (key === target) { keepIndex = rows.length - 1; keepAt = String(r.at || ''); keepFloor = Number(r.floor) || 0 }
    }
  }
  if (keepIndex < 0) throw new Error('找不到这个楼层：' + target)
  // 目标楼层的整组行（同 turnId 的连续行）都保留
  let lastKeep = keepIndex
  for (let i = keepIndex + 1; i < rows.length; i++) {
    const r = rows[i]
    if (!r) continue
    if (r.subworldId === subworldId) {
      const key = String(r.turnId || ('at:' + r.at))
      if (key === target) lastKeep = i
      else break
    }
  }
  const kept = []
  let removed = 0
  for (let i = 0; i < lines.length; i++) {
    const r = rows[i]
    const sameSub = r && r.subworldId === subworldId
    if (sameSub && i > lastKeep) { removed += 1; continue }
    kept.push(lines[i])
  }
  atomicWrite(p, kept.length ? kept.join('\n') + '\n' : '')
  return { removed, keepFloor, keepAt }
}

function atomicWrite(file, content) {
  const tmp = file + '.rollback-' + Date.now() + '.tmp'
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, file)
}
