/**
 * dsh-firefly-simulator · 数据层
 *
 * 一条硬规则：**这里只碰自己的目录**。
 * 不 import 任何 DSH 内部包，不读 ~/.dsh/sessions、不读 cortex。
 * 数据落在 ~/.dsh/dsh-firefly-simulator/<profile>/，按 profile 自动隔离。
 */
import { homedir } from 'node:os';
import { join, dirname, resolve, sep, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  mkdirSync, existsSync, readFileSync, writeFileSync, renameSync,
  readdirSync, statSync, unlinkSync, rmSync, appendFileSync, copyFileSync,
} from 'node:fs';

const PLUGIN_KEY = 'dsh-firefly-simulator';

/** 从本模块路径推 profile：~/.dsh/profiles/<name>/node_modules/dsh-firefly-simulator/... */
function detectProfile() {
  try {
    const m = String(import.meta.url).match(/[\\/]profiles[\\/]([^\\/]+)[\\/]/);
    return m ? decodeURIComponent(m[1]) : '';
  } catch { return ''; }
}

/** 当前 DSH 的家目录：优先 DSH_HOME，否则退回 ~/.dsh。 */
function dshHome() {
  const h = process.env.DSH_HOME;
  return h && String(h).trim() ? resolve(String(h).trim()) : join(homedir(), '.dsh');
}

export const BASE_DIR = join(dshHome(), PLUGIN_KEY);
const PROFILE = detectProfile();
const TEST_MODE = process.env.DSH_FIREFLY_TEST === '1';
export const DIR = (TEST_MODE && process.env.DSH_FIREFLY_DIR)
  ? resolve(process.env.DSH_FIREFLY_DIR)
  : (PROFILE ? join(BASE_DIR, PROFILE) : BASE_DIR);
if (!TEST_MODE && process.env.DSH_FIREFLY_DIR) {
  try { console.warn('[firefly] DSH_FIREFLY_DIR 只在 DSH_FIREFLY_TEST=1 时生效，已忽略。'); } catch { /* ignore */ }
}

/** 给界面看的路径：把家目录缩成 ~，别在截图里带出用户名。 */
export function displayDir() {
  const h = homedir();
  if (h && DIR.toLowerCase().startsWith(h.toLowerCase() + sep)) {
    return '~' + DIR.slice(h.length).replace(/\\/g, '/');
  }
  return DIR;
}

// 物理隔离闸：配置指到记忆/会话目录就拒绝启动，不给「逃逸口」。
(function assertIsolated() {
  const target = DIR.toLowerCase();
  const forbidden = ['cortex-memory', 'cortex.sqlite', 'affection-memory'];
  if (forbidden.some((f) => target.includes(f))) {
    throw new Error('[firefly] 拒绝启动：数据目录指向 DSH 记忆目录（' + DIR + '）。这个插件的数据必须独立。');
  }
  if (!TEST_MODE) {
    const base = BASE_DIR.toLowerCase();
    if (!(target === base || target.startsWith(base + sep))) {
      throw new Error('[firefly] 拒绝启动：数据目录不在 ' + BASE_DIR + ' 之下（' + DIR + '）。');
    }
  }
})();

export const ASSETS_DIR = join(DIR, 'assets');
export const AVATAR_DIR = join(DIR, 'avatars');
export const STICKER_DIR = join(DIR, 'stickers');
export const PERSONA_DIR = join(DIR, 'personas');
export const SESSION_DIR = join(DIR, 'sessions');
export const MEMORY_DIR = join(DIR, 'memory');
export const CONFIG_FILE = join(DIR, 'config.json');
export const SEED_MARK = join(DIR, '.seeded.json');

export function ensureDirs() {
  for (const d of [DIR, ASSETS_DIR, AVATAR_DIR, STICKER_DIR, PERSONA_DIR, SESSION_DIR, MEMORY_DIR]) {
    mkdirSync(d, { recursive: true });
  }
}

/** 记录一次非致命问题，供 /health 与日志查看，绝不静默。 */
export const warnings = [];
function warn(msg) {
  warnings.push({ at: Date.now(), msg: String(msg).slice(0, 400) });
  if (warnings.length > 200) warnings.splice(0, warnings.length - 200);
  try { console.warn('[firefly] ' + msg); } catch { /* ignore */ }
}

const warnedOnce = new Set();
/** 同一件事只报一次（坏会话每轮都读，不能把 warnings 刷满）。 */
function warnOnce(key, msg) {
  if (warnedOnce.has(key)) return;
  warnedOnce.add(key);
  warn(msg);
}

export function newId(prefix) {
  return prefix + '_' + randomBytes(5).toString('hex');
}

export function now() { return Date.now(); }

/** 原子写 JSON：先写 .tmp 再 rename，避免半截文件。并发写同一文件要用不同的 tmp 名。 */
export function writeJson(file, obj) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + randomBytes(4).toString('hex');
  writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  renameSync(tmp, file);
}

/** 读 JSON。坏文件不当作「空」：改名留证 + warn，再返回兜底值。 */
export function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    try {
      renameSync(file, file + '.broken-' + Date.now());
      warn('JSON 损坏，已改名留证：' + file + '（' + (e && e.message ? e.message : e) + '）');
    } catch { warn('JSON 损坏且无法改名：' + file); }
    return fallback;
  }
}

function clampText(v, max) {
  return String(v == null ? '' : v).slice(0, max);
}

// ── 配置 ─────────────────────────────────────────────────────────────

export function defaultConfig() {
  return {
    version: 1,
    player: { personaId: '' },
    llm: {
      baseURL: 'https://api.deepseek.com/v1',
      apiKeyEnv: '',
      apiKey: '',
      model: 'deepseek-chat',
      temperature: 0.9,
      maxTokens: 900,
      contextMessages: 20,
      timeoutMs: 120000,
    },
    templates: { system: '', style: '', scene: '', extract: '' },
    // 成人向人设（如落月）的完整设定默认锁定，由用户在设置页自己开启 18+ 模式
    adultUnlock: false,
    rooms: {
      room1: { personaId: '', sessionId: '', wallpaper: '', bgm: '' },
      room2: {
        cast: [], scene: '', sessionId: '', wallpaper: '', bgm: '',
        auto: false, intervalSec: 12,
      },
    },
  };
}

function mergeKnown(dst, src) {
  if (!src || typeof src !== 'object') return dst;
  for (const k of Object.keys(dst)) {
    const dv = dst[k];
    const sv = src[k];
    if (sv === undefined) continue;
    if (dv && typeof dv === 'object' && !Array.isArray(dv)) {
      if (sv && typeof sv === 'object' && !Array.isArray(sv)) mergeKnown(dv, sv);
    } else if (Array.isArray(dv)) {
      if (Array.isArray(sv)) dst[k] = sv.slice(0, 50);
    } else if (typeof sv === typeof dv || dv === null) {
      dst[k] = sv;
    }
  }
  return dst;
}

export function getConfig() {
  const raw = readJson(CONFIG_FILE, {});
  const cfg = mergeKnown(defaultConfig(), raw);
  // 数值兜底
  const l = cfg.llm;
  l.temperature = Math.min(2, Math.max(0, Number(l.temperature) || 0.9));
  l.maxTokens = Math.min(8000, Math.max(64, Number(l.maxTokens) || 900));
  l.contextMessages = Math.min(80, Math.max(2, Number(l.contextMessages) || 20));
  l.timeoutMs = Math.min(600000, Math.max(5000, Number(l.timeoutMs) || 120000));
  cfg.rooms.room2.intervalSec = Math.min(120, Math.max(3, Number(cfg.rooms.room2.intervalSec) || 12));
  return cfg;
}

export function saveConfig(patch) {
  const cur = getConfig();
  mergeKnown(cur, patch || {});
  // 只保留已知字段，防止把任意垃圾写进配置
  const clean = defaultConfig();
  mergeKnown(clean, cur);
  writeJson(CONFIG_FILE, clean);
  return getConfig();
}

/** 供调用方使用：只从环境变量取 key（绝不落盘、绝不回传前端）。 */
export function getLlm() {
  const cfg = getConfig().llm;
  // 直接填的 key 优先；没填才走环境变量名。
  const direct = typeof cfg.apiKey === 'string' ? cfg.apiKey : '';
  const key = direct || (cfg.apiKeyEnv ? String(process.env[cfg.apiKeyEnv] || '') : '');
  return { ...cfg, apiKey: key };
}

/** 前端可见的配置：key 只给「有没有」，不回传明文。 */
export function redactedLlm() {
  const cfg = getConfig().llm;
  const direct = typeof cfg.apiKey === 'string' && cfg.apiKey ? cfg.apiKey : '';
  const fromEnv = !!(cfg.apiKeyEnv && process.env[cfg.apiKeyEnv]);
  const hasKey = !!(direct || fromEnv);
  return {
    baseURL: cfg.baseURL,
    apiKey: '',
    apiKeyEnv: cfg.apiKeyEnv,
    hasKey,
    keySource: direct ? 'config' : (fromEnv ? 'env' : ''),
    model: cfg.model,
    temperature: cfg.temperature,
    maxTokens: cfg.maxTokens,
    contextMessages: cfg.contextMessages,
    timeoutMs: cfg.timeoutMs,
  };
}

export function saveLlm(patch) {
  const cur = getConfig();
  const p = patch || {};
  const next = { ...cur.llm };
  if (typeof p.baseURL === 'string') next.baseURL = clampText(p.baseURL.trim(), 300) || cur.llm.baseURL;
  if (typeof p.model === 'string') next.model = clampText(p.model.trim(), 120) || cur.llm.model;
  if (typeof p.apiKeyEnv === 'string') next.apiKeyEnv = p.apiKeyEnv.replace(/[^A-Za-z0-9_]/g, '').slice(0, 80);
  // 直接填的 key：明文存本机 config.json（设置页已写明），空串/'***' 视为不改。
  if (p.clearKey === true) delete next.apiKey;
  else if (typeof p.apiKey === 'string') {
    const cleaned = p.apiKey.replace(/[\u0000-\u0020\u007f]+/g, '').slice(0, 400);
    if (cleaned && cleaned !== '***') next.apiKey = cleaned;
  }
  if (p.temperature !== undefined) next.temperature = p.temperature;
  if (p.maxTokens !== undefined) next.maxTokens = p.maxTokens;
  if (p.contextMessages !== undefined) next.contextMessages = p.contextMessages;
  if (p.timeoutMs !== undefined) next.timeoutMs = p.timeoutMs;
  cur.llm = next;
  writeJson(CONFIG_FILE, cur);
  return redactedLlm();
}

export function saveTemplates(patch) {
  const cur = getConfig();
  if (patch && typeof patch.system === 'string') cur.templates.system = patch.system.slice(0, 20000);
  if (patch && typeof patch.style === 'string') cur.templates.style = patch.style.slice(0, 20000);
  if (patch && typeof patch.scene === 'string') cur.templates.scene = patch.scene.slice(0, 20000);
  if (patch && typeof patch.extract === 'string') cur.templates.extract = patch.extract.slice(0, 20000);
  writeJson(CONFIG_FILE, cur);
  return cur.templates;
}

/** 角色列表：只做去重与类型过滤，不设人数上限。 */
function castIds(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    if (typeof x !== 'string') continue;
    if (!out.includes(x)) out.push(x);
  }
  return out;
}

export function saveRoom(room, patch) {
  const cur = getConfig();
  if (room !== 'room1' && room !== 'room2') throw new Error('bad room');
  mergeKnown(cur.rooms[room], patch || {});
  if (room === 'room2') {
    cur.rooms.room2.cast = castIds(cur.rooms.room2.cast);
  }
  writeJson(CONFIG_FILE, cur);
  return cur.rooms[room];
}

/**
 * 解析玩家锚点：会话 meta 优先，其次全局 config.player.personaId。
 * 人设已被删掉时视为没绑定，免得把提示词指向一个不存在的人。
 */
export function resolvePlayerPersonaId(meta) {
  const fromSession = meta && validId(meta.playerPersonaId) ? String(meta.playerPersonaId) : '';
  if (fromSession && getPersona(fromSession)) return fromSession;
  const cfg = getConfig().player || {};
  const pid = validId(cfg.personaId) ? String(cfg.personaId) : '';
  return pid && getPersona(pid) ? pid : '';
}

// ── 人设 ─────────────────────────────────────────────────────────────

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function validId(id) { return ID_RE.test(String(id || '')); }

function personaFile(id) { return join(PERSONA_DIR, id + '.json'); }

export function listPersonas() {
  ensureDirs();
  const items = [];
  for (const n of readdirSync(PERSONA_DIR)) {
    if (!n.endsWith('.json')) continue;
    const id = n.slice(0, -5);
    if (!validId(id)) continue;
    const p = readJson(join(PERSONA_DIR, n), null);
    if (p && p.id) items.push(p);
  }
  items.sort((a, b) => {
    const pa = (a.pinned || a.builtin) ? 0 : 1;
    const pb = (b.pinned || b.builtin) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
  return items;
}

export function getPersona(id) {
  if (!validId(id)) return null;
  return readJson(personaFile(id), null);
}

function requireAge(v) {
  const age = Number(v);
  if (!Number.isFinite(age) || age < 18 || age > 200) {
    throw new Error('年龄必须是 18–200 的整数：这个插件只写虚构成年人。');
  }
  return Math.floor(age);
}

export function savePersona(input) {
  ensureDirs();
  const body = input || {};
  const id = validId(body.id) ? body.id : newId('per');
  const prev = validId(body.id) ? getPersona(id) : null;
  const name = clampText(body.name, 40).trim();
  if (!name) throw new Error('名字不能为空。');
  const age = requireAge(body.age);
  const scope = ['solo', 'cast', 'both'].includes(body.scope) ? body.scope : 'both';
  const p = {
    id,
    name,
    age,
    gender: clampText(body.gender, 20),
    pronouns: clampText(body.pronouns, 20),
    tagline: clampText(body.tagline, 120),
    personality: clampText(body.personality, 8000),
    appearance: clampText(body.appearance, 8000),
    speechStyle: clampText(body.speechStyle, 8000),
    behavior: clampText(body.behavior, 8000),
    backstory: clampText(body.backstory, 8000),
    relationship: clampText(body.relationship, 2000),
    notes: body.notes === undefined ? (prev ? (prev.notes || '') : '') : clampText(body.notes, 8000),
    adult: body.adult === undefined ? (prev ? !!prev.adult : false) : !!body.adult,
    scope,
    builtin: prev ? !!prev.builtin : !!(body.builtin),
    pinned: prev ? !!prev.pinned : !!(body.pinned),
    avatar: typeof body.avatar === 'string' && !/[\\/]/.test(body.avatar) && !body.avatar.includes('..')
      ? body.avatar.slice(0, 160) : (prev ? prev.avatar : ''),
    createdAt: prev ? prev.createdAt : now(),
    updatedAt: now(),
  };
  writeJson(personaFile(id), p);
  return p;
}

export function deletePersona(id) {
  if (!validId(id)) return false;
  const f = personaFile(id);
  if (!existsSync(f)) return false;
  unlinkSync(f);
  // 图库跟着人设走：删人设就连它的表情一起删，避免留下「无主图库」
  try { rmSync(join(STICKER_DIR, id), { recursive: true, force: true }); } catch (e) { warn('删表情目录失败：' + e.message); }
  return true;
}

/** 人设图库里有标签，喂给模型让它能主动发表情。 */
export function stickerLabels(personaId) {
  const items = listStickers(personaId);
  return [...new Set(items.map((x) => x.label).filter(Boolean))];
}

// ── 会话 ─────────────────────────────────────────────────────────────

function metaFile(id) { return join(SESSION_DIR, id + '.meta.json'); }
function logFile(id) { return join(SESSION_DIR, id + '.jsonl'); }

export function listSessions() {
  ensureDirs();
  const items = [];
  for (const n of readdirSync(SESSION_DIR)) {
    if (!n.endsWith('.meta.json')) continue;
    const id = n.slice(0, -'.meta.json'.length);
    if (!validId(id)) continue;
    const m = readJson(join(SESSION_DIR, n), null);
    if (m && m.id) items.push(m);
  }
  items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return items;
}

export function createSession(input) {
  ensureDirs();
  const body = input || {};
  const room = body.room === 'room2' ? 'room2' : 'room1';
  const id = newId('sess');
  const title = clampText(body.title, 60).trim() || (room === 'room2' ? '未命名的戏' : '新的对话');
  const meta = {
    id,
    room,
    title,
    cast: room === 'room2' ? castIds(body.cast) : castIds(body.cast).slice(0, 1),
    scene: clampText(body.scene, 4000),
    createdAt: now(),
    updatedAt: now(),
    messageCount: 0,
  };
  // 对谈房间把玩家身份钉在会话上：之后全局身份再改，也不会把这段对话里的对方写成别人。
  if (room === 'room1') {
    const playerPid = resolvePlayerPersonaId(null);
    if (playerPid) meta.playerPersonaId = playerPid;
  }
  writeJson(metaFile(id), meta);
  writeFileSync(logFile(id), '', 'utf8');
  return meta;
}

export function getSessionMeta(id) {
  if (!validId(id)) return null;
  return readJson(metaFile(id), null);
}

export function updateSession(id, patch) {
  const meta = getSessionMeta(id);
  if (!meta) return null;
  if (patch && typeof patch.title === 'string' && patch.title.trim()) meta.title = clampText(patch.title.trim(), 60);
  if (patch && Array.isArray(patch.cast)) {
    const next = castIds(patch.cast);
    meta.cast = meta.room === 'room2' ? next : next.slice(0, 1);
  }
  if (patch && typeof patch.scene === 'string') meta.scene = clampText(patch.scene, 4000);
  if (patch && patch.playerPersonaId !== undefined) {
    const pid = String(patch.playerPersonaId || '');
    if (pid) {
      if (!validId(pid) || !getPersona(pid)) throw new Error('玩家人设不存在：' + pid);
      meta.playerPersonaId = pid;
    } else {
      delete meta.playerPersonaId;
    }
  }
  meta.updatedAt = now();
  writeJson(metaFile(id), meta);
  return meta;
}

export function readEvents(id) {
  if (!validId(id)) return [];
  const f = logFile(id);
  if (!existsSync(f)) return [];
  const out = [];
  let bad = 0;
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { bad += 1; }
  }
  if (bad) {
    let stamp = '';
    try { stamp = String(statSync(f).mtimeMs); } catch { /* ignore */ }
    warnOnce('badlines:' + id + ':' + stamp, '会话 ' + id + ' 有 ' + bad + ' 行日志读不动，已跳过（原始文件未改）');
  }
  return out;
}

export function appendEvents(id, events) {
  const meta = getSessionMeta(id);
  if (!meta) throw new Error('会话不存在');
  const list = (events || []).map((e) => ({
    id: validId(e.id) ? e.id : newId('ev'),
    at: Number(e.at) || now(),
    kind: ['line', 'narration', 'sticker', 'note'].includes(e.kind) ? e.kind : 'line',
    role: ['user', 'char', 'narrator'].includes(e.role) ? e.role : 'char',
    personaId: typeof e.personaId === 'string' && validId(e.personaId) ? e.personaId : '',
    text: clampText(e.text, 12000),
    sticker: typeof e.sticker === 'string' && !/[\\/]/.test(e.sticker) ? e.sticker.slice(0, 160) : '',
  }));
  if (list.length) appendFileSync(logFile(id), list.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  meta.messageCount = (meta.messageCount || 0) + list.length;
  meta.updatedAt = now();
  writeJson(metaFile(id), meta);
  return list;
}

export function getSession(id) {
  const meta = getSessionMeta(id);
  if (!meta) return null;
  return { meta, events: readEvents(id) };
}

export function deleteSession(id) {
  if (!validId(id)) return false;
  const m = metaFile(id);
  if (!existsSync(m)) return false;
  try { unlinkSync(m); } catch { /* keep going */ }
  try { unlinkSync(logFile(id)); } catch { /* keep going */ }
  try { rmSync(sessionMemoryDir(id), { recursive: true, force: true }); } catch (e) { warn('删会话记忆失败：' + e.message); }
  return true;
}

export function sessionToMarkdown(id) {
  const s = getSession(id);
  if (!s) return null;
  const { meta, events } = s;
  const names = new Map(listPersonas().map((p) => [p.id, p.name]));
  const lines = ['# ' + meta.title, '', '> 房间：' + (meta.room === 'room2' ? '剧场' : '对谈') + ' · 导出时间：' + new Date().toLocaleString(), ''];
  for (const e of events) {
    if (e.kind === 'narration') lines.push('*' + e.text + '*', '');
    else if (e.kind === 'note') lines.push('> ' + e.text, '');
    else if (e.kind === 'sticker') lines.push('[' + (names.get(e.personaId) || '某人') + ' 发来一张表情：' + e.sticker + ']', '');
    else if (e.role === 'user') lines.push('**你**：' + e.text, '');
    else lines.push('**' + (names.get(e.personaId) || '她') + '**：' + e.text, '');
  }
  return lines.join('\n');
}

// ── 记忆：按 会话 × 角色 分文件 ───────────────────────────────────────

function sessionMemoryDir(sessionId) { return join(MEMORY_DIR, sessionId); }
function memoryFile(sessionId, personaId) { return join(MEMORY_DIR, sessionId, personaId + '.json'); }

export function getMemory(sessionId, personaId) {
  if (!validId(sessionId) || !validId(personaId)) return [];
  return readJson(memoryFile(sessionId, personaId), []);
}

export function addMemory(sessionId, personaId, item) {
  if (!validId(sessionId) || !validId(personaId)) throw new Error('bad id');
  const text = clampText(item && item.text, 2000).trim();
  if (!text) throw new Error('记忆内容不能为空。');
  const list = getMemory(sessionId, personaId);
  const entry = {
    id: newId('mem'),
    text,
    at: now(),
    source: item && item.source === 'extract' ? 'extract' : 'manual',
  };
  list.push(entry);
  writeJson(memoryFile(sessionId, personaId), list);
  return entry;
}

export function updateMemory(sessionId, personaId, id, text) {
  const list = getMemory(sessionId, personaId);
  const hit = list.find((x) => x.id === id);
  if (!hit) return null;
  const t = clampText(text, 2000).trim();
  if (!t) throw new Error('记忆内容不能为空。');
  hit.text = t;
  hit.at = now();
  writeJson(memoryFile(sessionId, personaId), list);
  return hit;
}

export function deleteMemory(sessionId, personaId, id) {
  const list = getMemory(sessionId, personaId);
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  writeJson(memoryFile(sessionId, personaId), next);
  return true;
}

/** 给提示词用：只取该角色在该会话下的记忆。 */
export function memoryForPrompt(sessionId, personaId, limit) {
  return getMemory(sessionId, personaId)
    .slice(-(Number(limit) || 40))
    .map((x) => '- ' + x.text);
}

// ── 素材 ─────────────────────────────────────────────────────────────

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac']);
const MEDIA_EXT = new Set([...IMAGE_EXT, ...VIDEO_EXT, ...AUDIO_EXT]);

export function mediaKind(name) {
  const ext = extname(String(name || '')).toLowerCase();
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (IMAGE_EXT.has(ext)) return 'image';
  return '';
}

const RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/** 只收「单个文件名」：拒绝路径分隔、控制字符、保留设备名、尾点/空格。 */
export function safeName(raw) {
  const s = String(raw || '').trim().normalize('NFC');
  if (!s || s.length > 120) return null;
  if (s === '.' || s === '..' || s.includes('..')) return null;
  if (/[\x00-\x1f\x7f<>:"/\\|?*]/.test(s)) return null;
  if (/[. ]$/.test(s)) return null;
  if (RESERVED_NAME_RE.test(s)) return null;
  const stem = s.replace(/\.[^.]*$/, '').replace(/[. ]+$/, '');
  if (!stem || RESERVED_NAME_RE.test(stem)) return null;
  return s;
}

export function listAssets() {
  ensureDirs();
  if (!existsSync(ASSETS_DIR)) return [];
  const out = [];
  for (const n of readdirSync(ASSETS_DIR)) {
    const kind = mediaKind(n);
    if (!kind) continue;
    try {
      const st = statSync(join(ASSETS_DIR, n));
      if (!st.isFile()) continue;
      out.push({ name: n, kind, bytes: st.size, at: st.mtimeMs });
    } catch { /* ignore */ }
  }
  out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return out;
}

// 人设头像
export function listAvatars() {
  ensureDirs();
  if (!existsSync(AVATAR_DIR)) return [];
  return readdirSync(AVATAR_DIR).filter((n) => !n.includes('.tmp-') && mediaKind(n) === 'image');
}

// 表情图库（按角色分目录）
function stickerDir(personaId) { return join(STICKER_DIR, personaId); }
function stickerIndexFile(personaId) { return join(stickerDir(personaId), 'index.json'); }

export function listStickers(personaId) {
  if (!validId(personaId)) return [];
  const idx = readJson(stickerIndexFile(personaId), { items: [] });
  const items = Array.isArray(idx.items) ? idx.items : [];
  return items.filter((it) => {
    if (!it || !safeName(it.file)) return false;
    const k = mediaKind(it.file);
    return (k === 'image' || k === 'video') && existsSync(join(stickerDir(personaId), it.file));
  });
}

export function addSticker(personaId, entry) {
  if (!validId(personaId)) throw new Error('bad persona');
  const idx = readJson(stickerIndexFile(personaId), { items: [] });
  idx.items = Array.isArray(idx.items) ? idx.items : [];
  idx.items.push({
    file: entry.file,
    label: clampText(entry.label, 40),
    trigger: clampText(entry.trigger, 80),
    at: now(),
  });
  writeJson(stickerIndexFile(personaId), idx);
  return idx.items;
}

export function updateSticker(personaId, file, patch) {
  const idx = readJson(stickerIndexFile(personaId), { items: [] });
  const hit = (idx.items || []).find((x) => x.file === file);
  if (!hit) return null;
  if (patch && typeof patch.label === 'string') hit.label = clampText(patch.label, 40);
  if (patch && typeof patch.trigger === 'string') hit.trigger = clampText(patch.trigger, 80);
  writeJson(stickerIndexFile(personaId), idx);
  return hit;
}

export function deleteSticker(personaId, file) {
  if (!validId(personaId) || !safeName(file)) return false;
  // index.json 是图库索引本体，不能当表情删（上传口已挡，这里再挡一次）
  if (String(file).toLowerCase() === 'index.json') return false;
  const idx = readJson(stickerIndexFile(personaId), { items: [] });
  idx.items = (idx.items || []).filter((x) => x.file !== file);
  writeJson(stickerIndexFile(personaId), idx);
  const f = join(stickerDir(personaId), file);
  if (existsSync(f)) unlinkSync(f);
  return true;
}

// ── 示例素材播种（来自包内 assets/，发布包不带媒体则自动跳过）──────────

export function seedAssets(packageAssetsDir) {
  ensureDirs();
  try {
    if (!existsSync(packageAssetsDir)) return { added: [], skipped: 0 };
    const mark = readJson(SEED_MARK, null);
    const done = mark && Array.isArray(mark.files) ? mark.files : [];
    const added = [];
    for (const n of readdirSync(packageAssetsDir)) {
      if (!MEDIA_EXT.has(extname(n).toLowerCase())) continue;
      if (done.includes(n)) continue;
      const dst = join(ASSETS_DIR, n);
      if (existsSync(dst)) { done.push(n); continue; }
      try {
        copyFileSync(join(packageAssetsDir, n), dst);
        done.push(n);
        added.push(n);
      } catch (e) {
        warn('复制示例素材失败 ' + n + '：' + (e && e.message ? e.message : e));
      }
    }
    if (added.length) writeJson(SEED_MARK, { files: done, updatedAt: now() });
    return { added, skipped: done.length - added.length };
  } catch (e) {
    warn('示例素材播种失败：' + (e && e.message ? e.message : e));
    return { added: [], skipped: 0, error: String(e && e.message ? e.message : e) };
  }
}

// ── 默认内容播种（人设 / 头像 / 表情；不含会话、记忆、key）────────────

const DEFAULTS_MARK = join(DIR, '.defaults-seeded.json');

function copyDirRecursive(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, e.name);
    const d = join(dst, e.name);
    if (e.isDirectory()) copyDirRecursive(s, d);
    else copyFileSync(s, d);
  }
}

/**
 * 第一次启动把包内 defaults/ 铺进数据目录。
 * 只铺「清单里没有的」：用户删掉的默认人设/表情不会被复活。
 * 绝不碰 config.json、sessions/、memory/。
 */
export function seedDefaults(packageDefaultsDir) {
  ensureDirs();
  try {
    if (!existsSync(packageDefaultsDir)) return { added: [] };
    let done = [];
    if (existsSync(DEFAULTS_MARK)) {
      const parsed = readJson(DEFAULTS_MARK, null);
      if (!parsed || !Array.isArray(parsed.files)) {
        warn('默认内容清单读不动，本次跳过（不会复活已删的默认人设）');
        return { added: [] };
      }
      done = parsed.files;
    }
    const added = [];
    const add = (key) => { if (!done.includes(key)) { done.push(key); added.push(key); } };

    // 人设：按文件名的 id 判断，已存在的不覆盖
    const personaSrc = join(packageDefaultsDir, 'personas');
    if (existsSync(personaSrc)) {
      for (const n of readdirSync(personaSrc)) {
        if (!n.endsWith('.json') || !validId(n.slice(0, -5))) continue;
        const key = 'persona:' + n;
        if (done.includes(key)) continue;
        const dst = join(PERSONA_DIR, n);
        if (!existsSync(dst)) {
          try { copyFileSync(join(personaSrc, n), dst); } catch (e) { warn('铺默认人设失败 ' + n + '：' + (e && e.message)); continue; }
        }
        add(key);
      }
    }

    // 头像：缺哪个补哪个
    const avatarSrc = join(packageDefaultsDir, 'avatars');
    if (existsSync(avatarSrc)) {
      for (const n of readdirSync(avatarSrc)) {
        if (!safeName(n) || !mediaKind(n)) continue;
        const key = 'avatar:' + n;
        if (done.includes(key)) continue;
        const dst = join(AVATAR_DIR, n);
        if (!existsSync(dst)) {
          try { copyFileSync(join(avatarSrc, n), dst); } catch (e) { warn('铺默认头像失败 ' + n + '：' + (e && e.message)); continue; }
        }
        add(key);
      }
    }

    // 表情：按角色目录整体铺；目标目录已有就不动（避免和用户图库混）
    const stickerSrc = join(packageDefaultsDir, 'stickers');
    if (existsSync(stickerSrc)) {
      for (const pid of readdirSync(stickerSrc)) {
        if (!validId(pid)) continue;
        const key = 'stickers:' + pid;
        if (done.includes(key)) continue;
        const dst = join(STICKER_DIR, pid);
        if (!existsSync(dst)) {
          try { copyDirRecursive(join(stickerSrc, pid), dst); } catch (e) { warn('铺默认表情失败 ' + pid + '：' + (e && e.message)); continue; }
        }
        add(key);
      }
    }

    // 默认世界：按世界目录整体铺（可删改）；目标已存在就不动
    const worldSrc = join(packageDefaultsDir, 'worlds');
    if (existsSync(worldSrc)) {
      for (const wid of readdirSync(worldSrc)) {
        if (!validId(wid)) continue;
        const key = 'world:' + wid;
        if (done.includes(key)) continue;
        const dst = join(DIR, 'worlds', wid);
        if (!existsSync(dst)) {
          try { copyDirRecursive(join(worldSrc, wid), dst); } catch (e) { warn('铺默认世界失败 ' + wid + '：' + (e && e.message)); continue; }
        }
        add(key);
      }
    }

    writeJson(DEFAULTS_MARK, { files: done, updatedAt: now() });
    if (added.length) {
      try { console.log('[firefly] 已铺默认内容 ' + added.length + ' 项'); } catch { /* ignore */ }
    }
    return { added };
  } catch (e) {
    warn('默认内容播种失败：' + (e && e.message ? e.message : e));
    return { added: [], error: String(e && e.message ? e.message : e) };
  }
}

export function deleteAsset(name) {
  const safe = safeName(name);
  if (!safe) return false;
  const f = join(ASSETS_DIR, safe);
  if (!existsSync(f)) return false;
  const st = statSync(f);
  if (!st.isFile()) return false;
  unlinkSync(f);
  return true;
}

export { warn, sessionMemoryDir };
