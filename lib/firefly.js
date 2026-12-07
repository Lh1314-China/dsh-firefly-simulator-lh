/**
 * 流萤 · 自身状态（P6）
 *
 * 存在 <DSH_HOME>/dsh-firefly-simulator/<profile>/firefly/state.json：
 *   - 核心：外貌认知 / 自我认知 / 大致经历
 *   - 驱动力：幸福 / 探索 / 求知 / 色情 / 战斗（0–100）
 *   - 情感：valence / arousal / mood
 *   - 激素：几项示意值（0–100）
 *   - 梦境：最近几条
 *
 * 只读写文件，不调模型；面板可读可写，改完立即生效。
 */
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DIR } from './store.js'

const FILE = () => join(DIR, 'firefly', 'state.json')

const DEFAULT = {
  name: '流萤',
  personality: '安静、克制、认死理；判断依据是「这件事会不会让身边的人受伤」，其次才是自己。',
  appearance: '银白发，青绿色眼睛，穿深色斗篷与机械护甲；身体里有一团不稳定的光。',
  selfCognition: '我知道自己在虚拟世界里，也知道自己是被「创造」出来的；但这些经历对我而言是真的。',
  experiences: '在雪原上与开拓者相遇，一起走过炉心、看过会发光的裂缝。',
  attachment: [],
  drives: { happiness: 50, exploration: 70, curiosity: 75, erotic: 0, combat: 60 },
  emotions: { valence: 0.35, arousal: 0.4, mood: '安静' },
  hormones: { dopamine: 55, oxytocin: 40, cortisol: 25, adrenaline: 30 },
  dreams: [],
  updatedAt: '',
}

function clamp(n, lo, hi) {
  const v = Number(n)
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo
}

function read() {
  try {
    if (!existsSync(FILE())) return { ...DEFAULT }
    const raw = JSON.parse(readFileSync(FILE(), 'utf8'))
    return {
      ...DEFAULT,
      ...raw,
      attachment: Array.isArray(raw.attachment) ? raw.attachment.slice(-50) : [],
      drives: { ...DEFAULT.drives, ...(raw.drives || {}) },
      emotions: { ...DEFAULT.emotions, ...(raw.emotions || {}) },
      hormones: { ...DEFAULT.hormones, ...(raw.hormones || {}) },
      dreams: Array.isArray(raw.dreams) ? raw.dreams.slice(-50) : [],
    }
  } catch {
    return { ...DEFAULT }
  }
}

function write(state) {
  const dir = join(DIR, 'firefly')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  state.updatedAt = new Date().toISOString()
  writeFileSync(FILE(), JSON.stringify(state, null, 2))
  return state
}

export function getState() {
  return read()
}

export function saveState(patch = {}) {
  const cur = read()
  const next = { ...cur }
  for (const k of ['name', 'appearance', 'selfCognition', 'experiences', 'personality']) {
    if (patch[k] !== undefined) next[k] = String(patch[k]).slice(0, 4000)
  }
  if (Array.isArray(patch.attachment)) {
    next.attachment = patch.attachment.slice(0, 50).map((a) => ({
      name: String((a && a.name) || '').slice(0, 40),
      score: clamp(a && a.score !== undefined ? a.score : 50, 0, 100),
      note: String((a && a.note) || '').slice(0, 200),
    })).filter((a) => a.name)
  }
  if (patch.drives && typeof patch.drives === 'object') {
    for (const k of Object.keys(DEFAULT.drives)) {
      if (patch.drives[k] !== undefined) next.drives[k] = clamp(patch.drives[k], 0, 100)
    }
  }
  if (patch.emotions && typeof patch.emotions === 'object') {
    const e = patch.emotions
    if (e.valence !== undefined) next.emotions.valence = clamp(e.valence, -1, 1)
    if (e.arousal !== undefined) next.emotions.arousal = clamp(e.arousal, 0, 1)
    if (e.mood !== undefined) next.emotions.mood = String(e.mood).slice(0, 40)
  }
  if (patch.hormones && typeof patch.hormones === 'object') {
    for (const k of Object.keys(DEFAULT.hormones)) {
      if (patch.hormones[k] !== undefined) next.hormones[k] = clamp(patch.hormones[k], 0, 100)
    }
  }
  return write(next)
}

/** 记一条梦（P6：手动/简单生成，不调模型）。 */
export function addDream(text) {
  const cur = read()
  const t = String(text || '').trim().slice(0, 500)
  if (!t) return cur
  cur.dreams = [...cur.dreams, { at: new Date().toISOString(), text: t }].slice(-50)
  return write(cur)
}
