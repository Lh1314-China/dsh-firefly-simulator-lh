/**
 * 崩铁流萤模拟器 · 记忆库（P4）
 *
 * 结构（都在 <DSH_HOME>/dsh-firefly-simulator/<profile>/ 之下）：
 *   worlds/<worldId>/memories/world.jsonl                  世界层主线经历
 *   worlds/<worldId>/memories/characters/<pid>/<sid>.jsonl 角色按「世界 × 副本」独立
 *   firefly/memory/archive/<worldId>/<sid>.jsonl           流萤底层全量（可全读）
 *   firefly/memory/index.jsonl                             流萤上层简化（跨世界检索）
 *
 * 规则：
 * - 非主角角色只记「自己开口」的副本；每个世界、每个副本各一份，不串味。
 * - 流萤底层全量（旁白 + 台词）可全读；上层索引只收「副本结算摘要」，供跨世界检索。
 * - 摘要现在用抽取式（不调模型），保证链路先通；接上模型后替换 summarizeBeats 即可。
 */
import { join, dirname } from 'node:path'
import { existsSync, mkdirSync, readFileSync, readdirSync, appendFileSync, writeFileSync, renameSync } from 'node:fs'
import { DIR, newId } from './store.js'

const ID_RE = /^[a-zA-Z0-9_-]{1,40}$/

function safe(id, label) {
  if (!ID_RE.test(String(id || ''))) throw new Error('非法' + label + ' id：' + id)
  return String(id)
}

function readJsonl(p, limit) {
  if (!existsSync(p)) return []
  const rows = []
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try { rows.push(JSON.parse(line)) } catch { /* 坏行跳过，不影响整段 */ }
  }
  return rows.slice(-limit)
}

function append(p, row) {
  mkdirSync(join(p, '..'), { recursive: true })
  appendFileSync(p, JSON.stringify(row) + '\n')
}

function base(worldId) {
  return join(DIR, 'worlds', safe(worldId, '世界'), 'memories')
}

function fireflyBase() {
  return join(DIR, 'firefly', 'memory')
}

function entry(kind, speaker, text, extra) {
  return {
    at: new Date().toISOString(),
    kind: kind === 'line' ? 'line' : 'narration',
    speaker: String(speaker || '').slice(0, 40),
    text: String(text || '').slice(0, 2000),
    ...(extra || {}),
  }
}

export function appendWorldMemory(worldId, subworldId, kind, speaker, text, turnId) {
  append(join(base(worldId), 'world.jsonl'), entry(kind, speaker, text, {
    subworldId: String(subworldId || ''),
    ...(turnId ? { turnId: String(turnId).slice(0, 40) } : {}),
  }))
}

export function appendCharacterMemory(worldId, personaId, subworldId, kind, speaker, text, turnId) {
  safe(personaId, '角色')
  append(join(base(worldId), 'characters', personaId, safe(subworldId || 'main', '副本') + '.jsonl'), entry(kind, speaker, text, turnId ? { turnId: String(turnId).slice(0, 40) } : undefined))
}

export function appendFireflyArchive(worldId, subworldId, kind, speaker, text, turnId) {
  append(join(fireflyBase(), 'archive', safe(worldId, '世界'), safe(subworldId || 'main', '副本') + '.jsonl'), entry(kind, speaker, text, turnId ? { turnId: String(turnId).slice(0, 40) } : undefined))
}

export function addFireflyIndex(item = {}) {
  const imp = Number(item.importance)
  const row = {
    id: typeof item.id === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(item.id) ? item.id : newId('ffi'),
    at: new Date().toISOString(),
    worldId: String(item.worldId || ''),
    subworldId: String(item.subworldId || ''),
    kind: String(item.kind || 'note').slice(0, 30),
    text: String(item.text || '').slice(0, 1200),
    tags: Array.isArray(item.tags) ? item.tags.slice(0, 8).map((t) => String(t).slice(0, 20)) : [],
    importance: Number.isFinite(imp) ? Math.max(0, Math.min(1, imp)) : 0.6,
    source: item.source || 'summary',
  }
  append(join(fireflyBase(), 'index.jsonl'), row)
  return row
}

/** 删除流萤上层索引里指定 id 的一条；找不到返回 false（路由据此报 404）。 */
export function deleteFireflyIndex(id) {
  const key = String(id || '').trim()
  if (!key) return false
  const p = join(fireflyBase(), 'index.jsonl')
  if (!existsSync(p)) return false
  const lines = readFileSync(p, 'utf8').split('\n').filter((line) => line.trim())
  const kept = []
  let removed = 0
  for (const line of lines) {
    let hit = false
    try {
      const row = JSON.parse(line)
      hit = !!(row && row.id === key)
    } catch { /* 坏行保留，不因删一条而误删别的 */ }
    if (hit) removed += 1
    else kept.push(line)
  }
  if (!removed) return false
  writeFileSync(p, kept.length ? kept.join('\n') + '\n' : '', 'utf8')
  return true
}

export function listWorldMemory(worldId, subworldId, limit = 100) {
  let rows = readJsonl(join(base(worldId), 'world.jsonl'), 5000)
  if (subworldId) rows = rows.filter((r) => r.subworldId === subworldId)
  return rows.slice(-limit)
}

export function listCharacterMemory(worldId, personaId, subworldId, limit = 200) {
  safe(personaId, '角色')
  if (subworldId) {
    return readJsonl(join(base(worldId), 'characters', personaId, safe(subworldId, '副本') + '.jsonl'), limit)
  }
  const dir = join(base(worldId), 'characters', personaId)
  if (!existsSync(dir)) return []
  let rows = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.jsonl')) continue
    rows = rows.concat(readJsonl(join(dir, f), 1000))
  }
  rows.sort((a, b) => String(a.at).localeCompare(String(b.at)))
  return rows.slice(-limit)
}

export function listFireflyArchive(worldId, subworldId, limit = 500) {
  const dir = join(fireflyBase(), 'archive', safe(worldId, '世界'))
  const p = subworldId ? join(dir, safe(subworldId, '副本') + '.jsonl') : join(dir, 'world.jsonl')
  return readJsonl(p, limit)
}

export function listFireflyIndex(limit = 50) {
  return readJsonl(join(fireflyBase(), 'index.jsonl'), limit)
}

/** 流萤底层全量：跨世界读 archive/ 下所有 .jsonl，按时间排好，最多 200 条。 */
export function listFireflyArchiveAll(limit = 200) {
  const base = join(fireflyBase(), 'archive')
  if (!existsSync(base)) return []
  let rows = []
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (d.isDirectory()) {
      const dir = join(base, d.name)
      for (const f of readdirSync(dir)) {
        if (f.endsWith('.jsonl')) rows = rows.concat(readJsonl(join(dir, f), 5000))
      }
    } else if (d.name.endsWith('.jsonl')) {
      rows = rows.concat(readJsonl(join(base, d.name), 5000))
    }
  }
  rows.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
  return rows.slice(-Math.max(1, Math.min(200, Number(limit) || 200)))
}

// ── 角色简化记忆（模型/抽取式摘要） ────────────────────────
export function appendCharacterSummary(worldId, personaId, subworldId, text) {
  safe(personaId, '角色')
  append(join(base(worldId), 'characters', personaId, 'summaries.jsonl'), {
    at: new Date().toISOString(),
    subworldId: String(subworldId || ''),
    text: String(text || '').slice(0, 1200),
  })
}

export function listCharacterSummaries(worldId, personaId, limit = 20) {
  safe(personaId, '角色')
  return readJsonl(join(base(worldId), 'characters', personaId, 'summaries.jsonl'), limit)
}

/** 一轮结束后写记忆：世界层 + 每个开口的受邀角色 + 流萤两层。turnId 用于回滚对齐。 */
export function recordTurn(world, subworldId, beats, personas, turnId) {
  const worldId = world.id
  const pidOf = (speaker) => {
    const p = (personas || []).find((x) => x.name === speaker)
    return p ? p.id : ''
  }
  const castIds = new Set((world.characters || []).map((c) => c.personaId))
  for (const b of beats || []) {
    if (!b || !b.text) continue
    appendWorldMemory(worldId, subworldId, b.kind, b.speaker, b.text, turnId)
    appendFireflyArchive(worldId, subworldId, b.kind, b.speaker, b.text, turnId)
    if (b.kind === 'line' && b.speaker && b.speaker !== '流萤' && b.speaker !== '开拓者') {
      const pid = pidOf(b.speaker)
      if (pid && castIds.has(pid)) appendCharacterMemory(worldId, pid, subworldId, b.kind, b.speaker, b.text, turnId)
    }
  }
}

function filterJsonl(file, keepFn, onRemoved) {
  if (!existsSync(file)) { if (onRemoved) onRemoved(0); return 0 }
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())
  const kept = []
  let removed = 0
  for (const line of lines) {
    let row
    try { row = JSON.parse(line) } catch { kept.push(line); continue }
    if (keepFn(row)) kept.push(line)
    else removed += 1
  }
  if (removed) {
    const tmp = file + '.rollback-' + Date.now() + '.tmp'
    writeFileSync(tmp, kept.length ? kept.join('\n') + '\n' : '', 'utf8')
    renameSync(tmp, file)
  }
  if (onRemoved) onRemoved(removed)
  return removed
}

/**
 * 回滚记忆到某楼层：保留 keepTurnIds 里的行；旧数据（无 turnId）按 at <= keepAt 保留。
 * 三处都截断：世界记忆 / 角色记忆（该副本）/ 流萤归档（该世界副本）。
 */
export function rollbackMemory(worldId, subworldId, keepTurnIds, keepAt) {
  if (!subworldId) throw new Error('回滚记忆必须指定副本（subworldId）')
  const keep = new Set((keepTurnIds || []).map(String))
  const atLimit = String(keepAt || '')
  const shouldKeep = (row) => {
    const tid = String(row.turnId || '')
    if (tid) return keep.has(tid)
    return String(row.at || '') <= atLimit
  }
  const stats = { worldRemoved: 0, charRemoved: 0, archiveRemoved: 0 }
  filterJsonl(join(base(worldId), 'world.jsonl'), (row) => {
    if (subworldId && String(row.subworldId || '') !== String(subworldId)) return true
    return shouldKeep(row)
  }, (n) => { stats.worldRemoved = n })
  const cdir = join(base(worldId), 'characters')
  if (existsSync(cdir)) {
    for (const pid of readdirSync(cdir)) {
      const f = join(cdir, pid, safe(subworldId || 'main', '副本') + '.jsonl')
      if (existsSync(f)) filterJsonl(f, shouldKeep, (n) => { stats.charRemoved += n })
    }
  }
  const ap = join(fireflyBase(), 'archive', safe(worldId, '世界'), safe(subworldId || 'main', '副本') + '.jsonl')
  if (existsSync(ap)) filterJsonl(ap, shouldKeep, (n) => { stats.archiveRemoved = n })
  return stats
}

function writeIf(file, text) {
  if (typeof text !== 'string') return false
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
  return true
}

/** 回滚快照：只取该副本的行（世界记忆按副本过滤，角色/归档按副本文件）。 */
export function snapshotMemory(worldId, subworldId) {
  const snap = { world: '', archive: '', characters: {} }
  const wp = join(base(worldId), 'world.jsonl')
  if (existsSync(wp)) {
    const lines = readFileSync(wp, 'utf8').split('\n').filter((l) => l.trim())
    const kept = []
    for (const line of lines) {
      try {
        const r = JSON.parse(line)
        if (String(r.subworldId || '') === String(subworldId || '')) kept.push(line)
      } catch { kept.push(line) }
    }
    snap.world = kept.length ? kept.join('\n') + '\n' : ''
  }
  const ap = join(fireflyBase(), 'archive', safe(worldId, '世界'), safe(subworldId || 'main', '副本') + '.jsonl')
  if (existsSync(ap)) snap.archive = readFileSync(ap, 'utf8')
  const cdir = join(base(worldId), 'characters')
  if (existsSync(cdir)) {
    for (const pid of readdirSync(cdir)) {
      const f = join(cdir, pid, safe(subworldId || 'main', '副本') + '.jsonl')
      if (existsSync(f)) snap.characters[pid] = readFileSync(f, 'utf8')
    }
  }
  return snap
}

/** 恢复快照：世界记忆保留其他副本的行，只替换该副本的行。 */
export function restoreMemory(worldId, subworldId, snap) {
  const s = snap || {}
  const wp = join(base(worldId), 'world.jsonl')
  if (typeof s.world === 'string') {
    const cur = existsSync(wp) ? readFileSync(wp, 'utf8').split('\n').filter((l) => l.trim()) : []
    const others = cur.filter((line) => {
      try {
        const r = JSON.parse(line)
        return String(r.subworldId || '') !== String(subworldId || '')
      } catch { return true }
    })
    const restored = s.world.split('\n').filter((l) => l.trim())
    writeIf(wp, [...others, ...restored].join('\n') + (others.length + restored.length ? '\n' : ''))
  }
  if (typeof s.archive === 'string') {
    writeIf(join(fireflyBase(), 'archive', safe(worldId, '世界'), safe(subworldId || 'main', '副本') + '.jsonl'), s.archive)
  }
  for (const pid of Object.keys(s.characters || {})) {
    safe(pid, '角色')
    writeIf(join(base(worldId), 'characters', pid, safe(subworldId || 'main', '副本') + '.jsonl'), s.characters[pid])
  }
  return true
}

/** 抽取式摘要：不调模型，先保证「副本结算 → 上层索引」链路通。 */
export function summarizeBeats(beats, maxChars = 400) {
  const parts = (beats || [])
    .filter((b) => b && b.text)
    .map((b) => (b.kind === 'line' ? `${b.speaker || '角色'}：${b.text}` : b.text))
  let out = parts.join(' ')
  if (out.length > maxChars) out = out.slice(0, maxChars - 1) + '…'
  return out
}

/** 副本结算：把这一段摘要写进流萤上层索引（跨世界可检索）。 */
export function settleSubworld(world, subworldId, beats) {
  const text = summarizeBeats(beats)
  if (!text) return null
  const subName = ((world.subworlds || []).find((s) => s.id === subworldId) || {}).name || ''
  return addFireflyIndex({
    worldId: world.id, subworldId,
    text: `【${world.name}${subName ? ' · ' + subName : ''}】${text}`,
    tags: [world.name, subName].filter(Boolean),
    source: 'subworld-settle',
  })
}
