/**
 * dsh-firefly-simulator · Host 半边
 *
 * 只做三件事：own 自己的数据、吐自己的素材、调用户配置的 OpenAI 兼容接口。
 * 不注册任何 agent 工具、不注入提示词、不读 DSH 会话或记忆。
 */
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, statSync, createReadStream, writeFileSync, mkdirSync, unlinkSync, readFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as store from './lib/store.js';
import * as worlds from './lib/worlds.js';
import * as combat from './lib/combat.js';
import * as memory from './lib/memory.js';
import * as firefly from './lib/firefly.js';
import * as search from './lib/search.js';
import * as cards from './lib/cards.js';
import * as adult from './lib/adult.js';
import { runTurn, demoTurn, summarizeMemory, runScript, isBattleDifficulty } from './lib/engine.js';
import { callChat, testConnection } from './lib/llm.js';
import {
  buildSystem, buildChatHistory, buildScenePrompt, buildExtractPrompt,
  parseBeats, parseList,
} from './lib/prompts.js';

export const name = 'dsh-firefly-simulator';

let Schema = null;
try {
  const mod = await import('@deepseek-ai/schemastery');
  Schema = mod.default ?? mod;
} catch {
  Schema = null;
}

/**
 * 行配置：用于 Config.listConfigs / 设置页投影。
 * 插件自己的 LLM/房间配置仍在数据目录的 config.json（不在这里）。
 */
export const Config = Schema ? Schema.object({
  enabled: Schema.boolean().default(true).description('总开关；关闭后不挂载 /__firefly 路由'),
}) : undefined;

const HERE = dirname(fileURLToPath(import.meta.url));
const CSRF_TOKEN = randomBytes(24).toString('hex');
const MAX_JSON = 2 * 1024 * 1024;
const MAX_UPLOAD = 64 * 1024 * 1024;

const MIME = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
};

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function send(res, obj, code) {
  res.statusCode = code || 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

function deny(res, msg, code) {
  send(res, { ok: false, error: String(msg || 'bad request') }, code || 400);
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a || ''));
  const B = Buffer.from(String(b || ''));
  return A.length === B.length && A.length > 0 && timingSafeEqual(A, B);
}

function localOrigin(v) {
  if (!v || v === 'null') return false;
  try {
    const u = new URL(v);
    return LOCAL_HOSTNAMES.has(u.hostname.toLowerCase());
  } catch { return false; }
}

/** Host + 同源 + CSRF 三道闸；GET 只做前两道。返回 false 表示已经回过响应。 */
function guard(req, res) {
  const hostRaw = String(req.headers.host || '');
  // 没有 Host 的 HTTP/1.0 请求直接拒：Host 是防 DNS rebinding 的第一道。
  if (!hostRaw) { deny(res, 'no host', 403); return false; }
  const hostname = hostRaw.replace(/:\d+$/, '').toLowerCase();
  if (!LOCAL_HOSTNAMES.has(hostname)) {
    deny(res, 'bad host', 403);
    return false;
  }
  const sfs = String(req.headers['sec-fetch-site'] || '');
  const origin = req.headers.origin || req.headers.referer || '';
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (sfs && sfs !== 'same-origin' && sfs !== 'none') { deny(res, 'cross-site read refused', 403); return false; }
    if (!sfs && origin && !localOrigin(origin)) { deny(res, 'cross-origin read refused', 403); return false; }
    return true;
  }
  if (sfs) {
    if (sfs !== 'same-origin') { deny(res, 'cross-site write refused', 403); return false; }
  } else if (origin && !localOrigin(origin)) {
    deny(res, 'cross-origin write refused', 403);
    return false;
  }
  const token = String(req.headers['x-firefly-csrf'] || '');
  // 只有测试模式才允许 CSRF 旁路；发布版必须真 token。
  const bypass = process.env.DSH_FIREFLY_TEST === '1' ? String(process.env.DSH_FIREFLY_CSRF || '') : '';
  if (!safeEqual(token, CSRF_TOKEN) && !(bypass && safeEqual(token, bypass))) {
    deny(res, 'bad csrf token', 403);
    return false;
  }
  return true;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > (limit || MAX_JSON)) {
      const err = new Error('请求体太大');
      err.status = 413;
      reject(err);
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || MAX_JSON)) {
        req.removeAllListeners('data');
        const err = new Error('请求体太大');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readBinary(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > (limit || MAX_UPLOAD)) {
      const err = new Error('文件太大（上限 ' + Math.round((limit || MAX_UPLOAD) / 1024 / 1024) + 'MB）');
      err.status = 413;
      reject(err);
      return;
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || MAX_UPLOAD)) {
        req.removeAllListeners('data');
        const err = new Error('文件太大（上限 ' + Math.round((limit || MAX_UPLOAD) / 1024 / 1024) + 'MB）');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function safeMsg(e) {
  const m = String(e && e.message !== undefined ? e.message : e);
  return m
    .replace(/[A-Za-z]:\\[^'"\n\r\u4e00-\u9fa5]*/g, '<path>')
    .replace(/\/(?:home|Users|var|tmp)\/[^\s'"\n\r]*/g, '<path>')
    .slice(0, 240);
}

function contentType(full) {
  return MIME[extname(full).toLowerCase()] || '';
}

/** 支持 Range 的只读文件出口（<video> 要靠它拖进度）。 */
function serveFile(req, res, full) {
  let st;
  try { st = statSync(full); } catch { return deny(res, 'not found', 404); }
  if (!st.isFile()) return deny(res, 'not a file', 404);
  const mime = contentType(full);
  if (!mime) return deny(res, 'unsupported type', 415);
  res.setHeader('Content-Type', mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (mime === 'image/svg+xml') res.setHeader('Content-Disposition', 'attachment');

  const range = String(req.headers.range || '');
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m) {
    let start = m[1] ? Number(m[1]) : 0;
    let end = m[2] ? Number(m[2]) : st.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) { deny(res, 'bad range', 416); return; }
    if (start < 0) start = 0;
    if (end >= st.size) end = st.size - 1;
    if (start > end) {
      res.statusCode = 416;
      res.setHeader('Content-Range', 'bytes */' + st.size);
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + st.size);
    res.setHeader('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(full, { start, end }).on('error', () => { try { res.destroy(); } catch { /* ignore */ } }).pipe(res);
    return;
  }
  res.statusCode = 200;
  res.setHeader('Content-Length', String(st.size));
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(full).on('error', () => { try { res.destroy(); } catch { /* ignore */ } }).pipe(res);
}

function extOf(name) {
  return (String(name || '').match(/\.[A-Za-z0-9]+$/) || [''])[0].toLowerCase();
}

function uniqueName(dir, base) {
  if (!existsSync(join(dir, base))) return base;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const tail = dot > 0 ? base.slice(dot) : '';
  for (let i = 1; i < 1000; i++) {
    const cand = stem + '-' + i + tail;
    if (!existsSync(join(dir, cand))) return cand;
  }
  return stem + '-' + Date.now() + tail;
}

/** 落盘新文件：wx 原子创建；并发撞名（EEXIST）就换个名字重试，不覆盖。 */
function writeNewFile(dir, base, buf) {
  let name = uniqueName(dir, base);
  for (let i = 0; i < 6; i++) {
    try {
      writeFileSync(join(dir, name), buf, { flag: 'wx' });
      return name;
    } catch (e) {
      if (e && e.code === 'EEXIST') { name = uniqueName(dir, base); continue; }
      throw e;
    }
  }
  throw new Error('同名文件太多，重试后仍然冲突。');
}

function decodeHeader(v) {
  try { return decodeURIComponent(String(v || '')); } catch { return ''; }
}

export function apply(ctx, config) {
  const cfg = config || {};
  if (cfg.enabled === false) {
    try { console.log('[firefly] 行配置 enabled=false，本次不挂载'); } catch { /* ignore */ }
    return;
  }
  store.ensureDirs();
  const seeded = store.seedAssets(join(HERE, 'assets'));
  if (seeded && seeded.added && seeded.added.length) {
    try { console.log('[firefly] 已铺示例素材 ' + seeded.added.length + ' 件'); } catch { /* ignore */ }
  }
  // 默认人设 / 头像 / 表情：只在首次启动铺，删掉不会复活。
  const seededDefaults = store.seedDefaults(join(HERE, 'defaults'));
  if (seededDefaults && seededDefaults.added && seededDefaults.added.length) {
    try { console.log('[firefly] 已铺默认内容 ' + seededDefaults.added.length + ' 项'); } catch { /* ignore */ }
  }

  const busy = new Set();
  // 世界级互斥：世界回合生成中，回滚必须等它说完（砚审 P1-4）
  const worldBusy = new Set();

  const mountRoutes = (server) => {
    const routes = [];
    const reg = (path, handler) => routes.push(server.register({ kind: 'exact', path, handler }));

    // ── 插件图标（侧栏/页头用同一张） ──
    reg('/__firefly/icon.png', async (req, res) => {
      if (!guard(req, res)) return undefined;
      try {
        const buf = readFileSync(join(HERE, 'icon.png'));
        res.statusCode = 200;
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-store');
        res.end(buf);
      } catch { return deny(res, 'no icon', 404); }
    });

    // ── 启动数据 ──
    reg('/__firefly/bootstrap', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      const cfg = store.getConfig();
      return send(res, {
        ok: true,
        csrf: CSRF_TOKEN,
        llm: store.redactedLlm(),
        templates: cfg.templates,
        rooms: cfg.rooms,
        player: cfg.player || { personaId: '' },
        personas: store.listPersonas(),
        sessions: store.listSessions(),
        assets: store.listAssets(),
        avatars: store.listAvatars(),
        dir: store.displayDir(),
        config: { adultUnlock: cfg.adultUnlock === true },
        warnings: store.warnings.slice(-20),
      });
    });

    reg('/__firefly/health', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      return send(res, {
        ok: true,
        dir: store.displayDir(),
        warnings: store.warnings.slice(-50),
        counts: {
          personas: store.listPersonas().length,
          sessions: store.listSessions().length,
          assets: store.listAssets().length,
        },
      });
    });

    // ── 配置 ──
    reg('/__firefly/config', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (body.llm) store.saveLlm(body.llm);
        if (body.templates) store.saveTemplates(body.templates);
        if (body.player) {
          const pid = String(body.player.personaId || '');
          store.saveConfig({ player: { personaId: store.validId(pid) ? pid : '' } });
        }
        if (body.rooms) {
          if (body.rooms.room1) store.saveRoom('room1', body.rooms.room1);
          if (body.rooms.room2) store.saveRoom('room2', body.rooms.room2);
        }
        if (typeof body.adultUnlock === 'boolean') store.saveConfig({ adultUnlock: body.adultUnlock });
        const cfg = store.getConfig();
        return send(res, { ok: true, llm: store.redactedLlm(), templates: cfg.templates, rooms: cfg.rooms });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    reg('/__firefly/llm/test', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const cfg = store.getLlm();
        if (!cfg.apiKey) return deny(res, '还没有配置 API Key。', 400);
        const reply = await testConnection(cfg);
        return send(res, { ok: true, reply });
      } catch (e) { return deny(res, safeMsg(e), 502); }
    });

    // ── 人设 ──
    reg('/__firefly/personas', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      return send(res, { ok: true, items: store.listPersonas() });
    });

    reg('/__firefly/persona', async (req, res) => {
      if (!guard(req, res)) return undefined;
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' || req.method === 'HEAD') {
        const id = url.searchParams.get('id');
        if (id) {
          const p = store.getPersona(id);
          return p ? send(res, { ok: true, item: p }) : deny(res, 'not found', 404);
        }
        return send(res, { ok: true, items: store.listPersonas() });
      }
      if (req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!store.deletePersona(id)) return deny(res, 'not found', 404);
        return send(res, { ok: true });
      }
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        return send(res, { ok: true, item: store.savePersona(body) });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 世界 ──
    reg('/__firefly/worlds', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method === 'GET' || req.method === 'HEAD') {
        try { return send(res, { ok: true, items: worlds.listWorlds() }); }
        catch (e) { return deny(res, safeMsg(e), 500); }
      }
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const op = String(body.op || '');
        switch (op) {
          case 'create': return send(res, { ok: true, item: worlds.createWorld(body) });
          case 'update': return send(res, { ok: true, item: worlds.updateWorld(body.id, body.patch || body) });
          case 'delete': return send(res, { ok: true, ...worlds.deleteWorld(body.id) });
          case 'subworld_add': return send(res, { ok: true, item: worlds.addSubworld(body.id, body.item || body) });
          case 'subworld_update': return send(res, { ok: true, item: worlds.updateSubworld(body.id, body.sid, body.patch || {}) });
          case 'subworld_delete': return send(res, { ok: true, ...worlds.deleteSubworld(body.id, body.sid) });
          case 'character_add': return send(res, { ok: true, item: worlds.addCharacter(body.id, body.item || body) });
          case 'character_remove': return send(res, { ok: true, item: worlds.removeCharacter(body.id, body.personaId) });
          case 'save_add': return send(res, { ok: true, item: worlds.addSave(body.id, body.item || body) });
          case 'save_update': return send(res, { ok: true, item: worlds.updateSave(body.id, body.saveId, body.patch || {}) });
          case 'save_create': {
            const d = worlds.getWorld(body.id);
            const subIds = (d.subworlds || []).map((s) => s.id);
            const memoryBySub = {};
            for (const sid of subIds) {
              try { memoryBySub[sid] = memory.snapshotMemory(body.id, sid); } catch { /* 单个副本快照失败不阻塞 */ }
            }
            const snap = {
              at: new Date().toISOString(),
              playerPersonaId: d.world.playerPersonaId || '',
              worldline: worlds.getWorldline(body.id),
              subworlds: (d.subworlds || []).map((s) => ({ id: s.id, status: s.status, goal: s.goal })),
              firefly: firefly.getState(),
              turnsText: worlds.snapshotTurns(body.id),
              worldlineHist: worlds.snapshotWorldlineHistory(body.id),
              memoryBySub,
            };
            const item = worlds.addSave(body.id, {
              name: body.name, note: body.note, subworldId: '', state: snap,
            });
            return send(res, { ok: true, item });
          }
          case 'save_load': {
            const d = worlds.getWorld(body.id);
            const sv = (d.saves || []).find((s) => s.id === body.saveId);
            if (!sv) return deny(res, '存档不存在', 404);
            if (!sv.state) return deny(res, '这个存档没有快照（老版本存的，只存了名字）', 400);
            const st = sv.state;
            if (st.worldline) worlds.setWorldline(body.id, st.worldline);
            if (st.playerPersonaId !== undefined) worlds.updateWorld(body.id, { playerPersonaId: st.playerPersonaId });
            for (const s of st.subworlds || []) {
              try { worlds.updateSubworld(body.id, s.id, { status: s.status }); } catch { /* 副本可能已删 */ }
            }
            if (st.firefly) firefly.saveState(st.firefly);
            memory.addFireflyIndex({
              worldId: body.id, subworldId: String(sv.subworldId || ''),
              text: `【${d.world.name}】读取存档「${sv.name}」：回到那一刻。`,
              tags: ['save'], source: 'save-load',
            });
            return send(res, { ok: true, item: sv });
          }
          case 'save_delete': return send(res, { ok: true, ...worlds.deleteSave(body.id, body.saveId) });
          default: return deny(res, '未知操作：' + op, 400);
        }
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    reg('/__firefly/world', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const id = String(url.searchParams.get('id') || '');
        const d = worlds.getWorld(id);
        // 详情页不随 /world 下发完整快照（大）；只给「是否含对话快照」标记，读档时服务端再取
        const savesView = (d.saves || []).map((s) => {
          const st = s.state || {};
          // 只认「对话快照」；memory 对象不能当作可读档对话的标志
          const hasTurnsSnap = !!(typeof st.turnsText === 'string' || typeof st.turns === 'string' || st.memoryBySub);
          const view = { ...s, hasTurnsSnap };
          delete view.state;
          return view;
        });
        return send(res, { ok: true, ...d, saves: savesView });
      } catch (e) { return deny(res, safeMsg(e), 404); }
    });

    // ── 世界演绎：一轮生成（客户端按 1–10 秒逐句放出） ──
    reg('/__firefly/world/turn', async (req, res) => {
      if (!guard(req, res)) return undefined;
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' || req.method === 'HEAD') {
        try {
          const worldId = String(url.searchParams.get('worldId') || '');
          const subworldId = String(url.searchParams.get('subworldId') || '');
          return send(res, { ok: true, items: worlds.listTurns(worldId, subworldId, 300) });
        } catch (e) { return deny(res, safeMsg(e), 400); }
      }
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        const subworldId = String(body.subworldId || '');
        const d = worlds.getWorld(worldId);
        const sub = (d.subworlds || []).find((s) => s.id === subworldId) || null;
        // 玩家锚点解析顺序：调用方传的 > 世界单独绑定 > 全局身份。
        const playerPersonaIdRaw = String(
          body.playerPersonaId
          || d.world.playerPersonaId
          || (store.getConfig().player && store.getConfig().player.personaId)
          || '',
        );
        // 同一个身份不能既是「在场角色」又是「玩家」：否则模型会把她当玩家、不给台词。
        // 角色表优先；玩家退回全局身份，没有就用通用「开拓者」。
        const castIds = new Set((d.world.characters || []).map((c) => String(c.personaId || '')));
        let playerPersonaId = playerPersonaIdRaw;
        if (playerPersonaId && castIds.has(playerPersonaId)) {
          const g = String((store.getConfig().player && store.getConfig().player.personaId) || '');
          playerPersonaId = g && !castIds.has(g) ? g : '';
        }
        // 战斗难度才碰副本数值文件；普通世界不为了一句提示词凭空建 stats。
        const battleDiff = isBattleDifficulty(d.world, sub);
        const combatStats = battleDiff ? combat.getStats(worldId, subworldId, playerPersonaId) : null;
        const playerText = String(body.playerText || '').slice(0, 2000);
        const mode = body.mode === 'auto' ? 'auto' : 'manual';
        const history = worlds.listTurns(worldId, subworldId, 20);
        const personas = store.listPersonas();
        const castMems = [];
        for (const c of d.world.characters || []) {
          const p = personas.find((x) => x.id === c.personaId);
          if (!p) continue;
          const rows = memory.listCharacterMemory(worldId, c.personaId, subworldId, 6);
          const sums = memory.listCharacterSummaries(worldId, c.personaId, 5);
          if (rows.length || sums.length) castMems.push({ name: p.name, rows, summaries: sums });
        }
        const mem = {
          fireflyIndex: memory.listFireflyIndex(12),
          worldRecent: memory.listWorldMemory(worldId, '', 12),
          subRecent: memory.listWorldMemory(worldId, subworldId, 8),
          characters: castMems,
          firefly: firefly.getState(),
          worldline: worlds.getWorldline(worldId),
        };
        let material = null;
        let searchError = '';
        const cfg = store.getLlm();
        if (mode === 'auto' && cfg.apiKey) {
          const sconf = search.getConfig();
          if (search.due(sconf)) {
            try {
              material = await search.search(search.buildQuery(d.world, sub, sconf.prefs), sconf);
              search.saveConfig({ lastRunAt: Date.now() });
            } catch (e) { searchError = safeMsg(e); }
          }
        }
        let out;
        let demo = false;
        if (worldBusy.has(worldId)) return deny(res, '这个世界还有一轮在生成，等它说完。', 409);
        worldBusy.add(worldId);
        try {
          if (!cfg.apiKey) throw Object.assign(new Error('还没有接入 API'), { noKey: true });
          out = await runTurn({
            world: d.world, subworld: sub, personas,
            playerPersonaId, playerText, history, mode, memory: mem, material,
            directive: String(body.directive || '').slice(0, 500),
            stats: combatStats,
            adultUnlock: store.getConfig().adultUnlock === true,
          }, cfg);
        } catch (e) {
          if (e && e.noKey) { out = demoTurn(d.world, sub); demo = true; }
          else throw e;
        }
        // 演示轮不落库：固定台词不能污染真实的世界记录。
        let turnId = '';
        if (!demo) {
          turnId = 't_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
          // 一轮只算一次楼层，所有 append 复用（避免每行全量读 turns 的 O(n²) I/O）
          const lastFloors = worlds.listFloors(worldId, subworldId);
          const nextFloor = lastFloors.length
            ? (Number(lastFloors[lastFloors.length - 1].floor) || lastFloors.length) + 1
            : 1;
          if (playerText) {
            worlds.appendTurn(worldId, { subworldId, turnId, floor: nextFloor, role: 'player', speaker: '开拓者', kind: 'line', text: playerText });
          }
          for (const b of out.beats) {
            worlds.appendTurn(worldId, { subworldId, turnId, floor: nextFloor, role: 'npc', kind: b.kind, speaker: b.speaker, text: b.text });
          }
          memory.recordTurn(d.world, subworldId, out.beats, personas, turnId);
        }
        let worldline = null;
        let worldlineTriggered = false;
        if (!demo) {
          const prev = worlds.getWorldline(worldId);
          const dev = Number.isFinite(out.deviation) ? out.deviation : prev.deviation;
          worldline = worlds.setWorldline(worldId, { deviation: dev, pending: prev.pending || dev >= 0.9, lastEvent: out.event || prev.lastEvent });
          worlds.appendWorldlineHistory(worldId, { turnId, subworldId, deviation: dev, pending: worldline.pending, splits: worldline.splits, lastEvent: worldline.lastEvent, requirements: worldline.requirements });
          worldlineTriggered = !prev.pending && dev >= 0.9;
        }
        worldBusy.delete(worldId);
        return send(res, {
          ok: true, demo, turnId, beats: out.beats, options: out.options || [], event: out.event || '',
          encounter: out.encounter || null,
          worldline, worldlineTriggered, searchError, searched: !!material,
        });
      } catch (e) { worldBusy.delete(worldId); return deny(res, safeMsg(e), e.status || 502); }
    });

    // ── 楼层与回滚（floor 级）──
    reg('/__firefly/world/floors', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://localhost');
        const worldId = String(url.searchParams.get('worldId') || '');
        if (!worldId || !store.validId(worldId)) return deny(res, '缺 worldId', 400);
        const subworldId = String(url.searchParams.get('subworldId') || '');
        return send(res, { ok: true, floors: worlds.listFloors(worldId, subworldId) });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    reg('/__firefly/world/rollback', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        if (!worldId || !store.validId(worldId)) return deny(res, '缺 worldId', 400);
        const subworldId = String(body.subworldId || '');
        if (!subworldId || !store.validId(subworldId)) return deny(res, '回滚必须指定副本（subworldId）', 400);
        const key = String(body.key || '').slice(0, 80);
        if (!key) return deny(res, '缺目标楼层', 400);
        if (!worlds.getWorld(worldId)) return deny(res, '世界不存在', 404);
        if (worldBusy.has(worldId)) return deny(res, '这个世界还有一轮在生成，等它说完再回滚。', 409);
        worldBusy.add(worldId);
        try {
          // 先校验目标楼层存在，避免白存一份自动存档
          const preFloors = worlds.listFloors(worldId, subworldId);
          if (!preFloors.some((f) => f.key === key)) return deny(res, '找不到这个楼层：' + key, 400);
          // 回滚前存真实快照（turns + 三处记忆 + 世界线），存档可读档恢复
          const snap = {
            turns: worlds.snapshotTurns(worldId),
            memory: memory.snapshotMemory(worldId, subworldId),
            worldlineHist: worlds.snapshotWorldlineHistory(worldId),
            worldline: worlds.getWorldline(worldId),
          };
          try {
            worlds.addSave(worldId, {
              name: '回滚前自动存档 ' + new Date().toISOString().slice(0, 19).replace('T', ' '),
              note: '回滚前快照，可在「存档」里读回',
              subworldId,
              state: snap,
            });
          } catch (e) {
            // fail-closed：存档失败就不回滚，避免「不可恢复」的静默删除
            return deny(res, '回滚前存档失败（' + safeMsg(e) + '），已取消回滚，避免不可恢复。', 500);
          }
          // 事务：失败把已改的文件恢复回去，避免半截删除
          let turns, floors, keepTurnIds, mem, wl;
          try {
            turns = worlds.rollbackTurns(worldId, subworldId, key);
            floors = worlds.listFloors(worldId, subworldId);
            keepTurnIds = floors
              .filter((f) => Number(f.floor) <= Number(turns.keepFloor))
              .map((f) => f.turnId)
              .filter(Boolean);
            mem = memory.rollbackMemory(worldId, subworldId, keepTurnIds, turns.keepAt);
            wl = worlds.rollbackWorldline(worldId, subworldId, key);
          } catch (e) {
            // 恢复快照（best-effort），再报错
            try {
              worlds.restoreTurns(worldId, snap.turns);
              memory.restoreMemory(worldId, subworldId, snap.memory);
              worlds.restoreWorldlineHistory(worldId, snap.worldlineHist);
              if (snap.worldline) worlds.setWorldline(worldId, snap.worldline);
            } catch { /* 恢复失败交给用户从存档捞 */ }
            throw e;
          }
          return send(res, { ok: true, removed: turns.removed, keepFloor: turns.keepFloor || floors.length, memory: mem, worldline: wl, floors });
        } finally {
          worldBusy.delete(worldId);
        }
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // 读档：把存档快照恢复到 turns / 记忆（按副本）/ 世界线
    reg('/__firefly/world/save/load', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        if (!worldId || !store.validId(worldId)) return deny(res, '缺 worldId', 400);
        const saveId = String(body.saveId || '');
        const save = worlds.listSaves(worldId).find((x) => x && x.id === saveId);
        if (!save) return deny(res, '存档不存在', 404);
        const st = save.state;
        if (!st || typeof st !== 'object') return deny(res, '这条存档没有快照（旧存档），无法读档恢复', 400);
        const turnsText = typeof st.turnsText === 'string' ? st.turnsText : (typeof st.turns === 'string' ? st.turns : '');
        const hasNewSnap = !!turnsText || (st.memoryBySub && typeof st.memoryBySub === 'object') || (st.memory && typeof st.memory === 'object');
        if (!hasNewSnap) return deny(res, '这条是旧快照（不含对话），请用旧的读档方式', 400);
        if (worldBusy.has(worldId)) return deny(res, '这个世界还有一轮在生成，等它说完再读档。', 409);
        worldBusy.add(worldId);
        // 读档事务：失败把读档前的内容恢复回去
        const backup = {
          turns: worlds.snapshotTurns(worldId),
          worldlineHist: worlds.snapshotWorldlineHistory(worldId),
          worldline: worlds.getWorldline(worldId),
          memoryBySub: {},
        };
        try {
          if (turnsText && !worlds.restoreTurns(worldId, turnsText)) {
            throw new Error('恢复对话记录失败');
          }
          if (st.memoryBySub && typeof st.memoryBySub === 'object') {
            for (const sid of Object.keys(st.memoryBySub)) {
              if (!store.validId(sid)) continue;
              backup.memoryBySub[sid] = memory.snapshotMemory(worldId, sid);
              memory.restoreMemory(worldId, sid, st.memoryBySub[sid]);
            }
          } else if (save.subworldId && st.memory) {
            backup.memoryBySub[save.subworldId] = memory.snapshotMemory(worldId, save.subworldId);
            memory.restoreMemory(worldId, save.subworldId, st.memory);
          }
          if (typeof st.worldlineHist === 'string') worlds.restoreWorldlineHistory(worldId, st.worldlineHist);
          if (st.worldline) worlds.setWorldline(worldId, st.worldline);
          // 完整存档还要恢复：玩家身份、副本状态、流萤自身状态（0.9.0 就有的能力）
          if (st.playerPersonaId !== undefined) worlds.updateWorld(worldId, { playerPersonaId: st.playerPersonaId });
          for (const s of st.subworlds || []) {
            try { worlds.updateSubworld(worldId, s.id, { status: s.status }); } catch { /* 副本可能已删 */ }
          }
          if (st.firefly) firefly.saveState(st.firefly);
          return send(res, { ok: true, floors: worlds.listFloors(worldId, '') });
        } catch (e) {
          try {
            worlds.restoreTurns(worldId, backup.turns);
            for (const sid of Object.keys(backup.memoryBySub)) memory.restoreMemory(worldId, sid, backup.memoryBySub[sid]);
            worlds.restoreWorldlineHistory(worldId, backup.worldlineHist);
            if (backup.worldline) worlds.setWorldline(worldId, backup.worldline);
          } catch { /* 恢复失败交给用户从存档重试 */ }
          throw e;
        } finally {
          worldBusy.delete(worldId);
        }
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 角色卡导入 / 导出（SillyTavern V1/V2/V3）──
    reg('/__firefly/cards/import', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const buf = await readBinary(req, 16 * 1024 * 1024);
        const { card, source } = cards.readCard(buf);
        return send(res, {
          ok: true,
          source,
          preview: cards.cardToPersona(card),
          card: {
            name: card.name,
            tags: card.tags,
            creator: card.creator,
            is_adult: card.is_adult,
            has_book: !!card.character_book,
            spec: card.spec + '@' + card.spec_version,
          },
        });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    reg('/__firefly/cards/export', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://localhost');
        const id = String(url.searchParams.get('id') || '');
        if (!id || !store.validId(id)) return deny(res, '缺人设 id', 400);
        const p = store.getPersona(id);
        if (!p) return deny(res, '人设不存在', 404);
        const card = cards.personaToCard(p);
        if (url.searchParams.get('format') === 'json') {
          const text = JSON.stringify(card, null, 2);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="' + encodeURIComponent(p.name || id) + '.json"');
          return res.end(text);
        }
        // PNG：优先用人设头像做底图；只有真 PNG 才能当底图（SillyTavern 卡必须是 PNG），jpg 等回退内置图
        let png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
        try {
          const av = String(p.avatar || '');
          // 读取时复验白名单，防止旧数据/手改文件做路径穿越
          if (/^[A-Za-z0-9._-]{1,160}$/.test(av) && !av.includes('..')) {
            const ap = join(store.AVATAR_DIR, av);
            if (existsSync(ap)) {
              const raw = readFileSync(ap);
              if (raw.length > 8 && raw.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) png = raw;
            }
          }
        } catch { /* 用内置 */ }
        const out = cards.writeCardToPng(png, card);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Content-Disposition', 'attachment; filename="' + encodeURIComponent(p.name || id) + '.png"');
        return res.end(out);
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 世界线：偏离 90% 后的两条路（新世界线 / 按角色意愿延续） ──
    reg('/__firefly/world/worldline', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        const subworldId = String(body.subworldId || '');
        const action = String(body.action || '');
        const d = worlds.getWorld(worldId);
        const cur = worlds.getWorldline(worldId);
        if (action === 'split') {
          const requirement = String(body.requirement || '').slice(0, 2000).trim();
          if (!requirement) return deny(res, '新建世界线要写一句需求。', 400);
          const wl = worlds.setWorldline(worldId, {
            deviation: 0.15, pending: false, splits: cur.splits + 1,
            lastEvent: '新世界线：' + requirement.slice(0, 40),
            requirements: [...cur.requirements, requirement],
          });
          memory.addFireflyIndex({
            worldId, subworldId,
            text: `【${d.world.name}】世界线偏离 90%，开辟新世界线：${requirement}`,
            tags: ['worldline'], source: 'worldline-split',
          });
          return send(res, { ok: true, worldline: wl });
        }
        if (action === 'continue') {
          const wl = worlds.setWorldline(worldId, { deviation: 0.55, pending: false, lastEvent: '按角色意愿延续' });
          memory.addFireflyIndex({
            worldId, subworldId,
            text: `【${d.world.name}】世界线偏离 90%，按角色的意愿继续编织新的剧情。`,
            tags: ['worldline'], source: 'worldline-continue',
          });
          return send(res, { ok: true, worldline: wl });
        }
        return deny(res, '未知操作：' + action, 400);
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 模型写剧本：玩家填需求，模型写分幕大纲，写回副本的「剧情要求」 ──
    reg('/__firefly/world/script', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        const subworldId = String(body.subworldId || '');
        const d = worlds.getWorld(worldId);
        const sub = (d.subworlds || []).find((s) => s.id === subworldId);
        if (!sub) return deny(res, '副本不存在', 404);
        const cfg = store.getLlm();
        if (!cfg.apiKey) return deny(res, '还没有接入 API，写不了剧本。去「接入」页配置后再试。', 400);
        const script = await runScript({ world: d.world, subworld: sub, requirement: String(body.requirement || '').slice(0, 800) }, cfg);
        if (!script) return deny(res, '模型没有返回剧本正文', 502);
        worlds.updateSubworld(worldId, subworldId, { plot: script });
        return send(res, { ok: true, script });
      } catch (e) { return deny(res, safeMsg(e), 502); }
    });

    // ── 记忆：世界层 / 角色层 / 流萤上层 ──
    reg('/__firefly/world/memory', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const worldId = String(url.searchParams.get('worldId') || '');
        const subworldId = String(url.searchParams.get('subworldId') || '');
        const personaId = String(url.searchParams.get('personaId') || '');
        const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || 100));
        const out = {
          world: memory.listWorldMemory(worldId, subworldId, limit),
          fireflyIndex: memory.listFireflyIndex(50),
        };
        if (personaId) {
          out.character = memory.listCharacterMemory(worldId, personaId, subworldId, limit);
          out.characterSummaries = memory.listCharacterSummaries(worldId, personaId, 50);
        }
        return send(res, { ok: true, ...out });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 副本结算：写一条流萤上层简化记忆 ──
    reg('/__firefly/world/settle', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        const subworldId = String(body.subworldId || '');
        const d = worlds.getWorld(worldId);
        const turns = worlds.listTurns(worldId, subworldId, 400);
        let text = memory.summarizeBeats(turns);
        let source = 'subworld-settle';
        let summarized = false;
        let note = '';
        if (text) {
          try {
            const cfg = store.getLlm();
            if (cfg.apiKey) {
              const s = await summarizeMemory(text, cfg);
              if (s) { text = s; source = 'llm-settle'; summarized = true; }
            }
          } catch (e) { note = '摘要降级为抽取式：' + safeMsg(e); }
        }
        const subName = ((d.subworlds || []).find((x) => x.id === subworldId) || {}).name || '';
        const item = text
          ? memory.addFireflyIndex({
            worldId, subworldId,
            text: `【${d.world.name}${subName ? ' · ' + subName : ''}】${text}`,
            tags: [d.world.name, subName].filter(Boolean),
            source,
          })
          : null;
        let charSummaries = 0;
        if (text) {
          const personas = store.listPersonas();
          const bySpeaker = new Map();
          for (const t of turns) {
            if (t.kind !== 'line' || !t.speaker) continue;
            if (t.speaker === '流萤' || t.speaker === '开拓者') continue;
            const p = personas.find((x) => x.name === t.speaker);
            if (!p) continue;
            const arr = bySpeaker.get(p.id) || [];
            arr.push(t.text);
            bySpeaker.set(p.id, arr);
          }
          for (const [pid, lines] of bySpeaker) {
            let sum = lines.join(' ').slice(0, 300);
            try {
              const cfg = store.getLlm();
              if (cfg.apiKey) sum = (await summarizeMemory(lines.join(' ').slice(0, 3000), cfg)) || sum;
            } catch { /* 降级为抽取式，不静默失败：charSummaries 仍记 */ }
            memory.appendCharacterSummary(worldId, pid, subworldId, sum);
            charSummaries += 1;
          }
        }
        return send(res, { ok: true, item, summarized, note, charSummaries });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 联网取材（默认关；自动档每 N 分钟一次） ──
    reg('/__firefly/search', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method === 'GET' || req.method === 'HEAD') {
        return send(res, { ok: true, config: search.getConfig() });
      }
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        return send(res, { ok: true, config: search.saveConfig(body.patch || body) });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 流萤自身：人设 / 驱动力 / 情绪 / 激素 / 梦境 ──
    reg('/__firefly/firefly', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method === 'GET' || req.method === 'HEAD') {
        try { return send(res, { ok: true, state: firefly.getState() }); }
        catch (e) { return deny(res, safeMsg(e), 500); }
      }
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const state = firefly.saveState(body.patch || body);
        return send(res, { ok: true, state });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    reg('/__firefly/firefly/dream', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const state = firefly.addDream(body.text);
        return send(res, { ok: true, state });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 流萤单独记忆页：底层全量档案 + 上层索引（增 / 删 / 读） ──
    reg('/__firefly/firefly/memory', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method === 'GET' || req.method === 'HEAD') {
        try {
          return send(res, {
            ok: true,
            archive: memory.listFireflyArchiveAll(200),
            index: memory.listFireflyIndex(200),
          });
        } catch (e) { return deny(res, safeMsg(e), 400); }
      }
      if (req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          const text = String(body.text || '').trim();
          if (!text) return deny(res, '记一条空记忆没有意义，写句话。', 400);
          const item = memory.addFireflyIndex({
            text: text.slice(0, 1200),
            kind: String(body.kind || 'note').slice(0, 30),
            importance: body.importance,
            source: 'firefly-page',
          });
          return send(res, { ok: true, item });
        } catch (e) { return deny(res, safeMsg(e), 400); }
      }
      if (req.method === 'DELETE') {
        try {
          const url = new URL(req.url, 'http://127.0.0.1');
          const id = String(url.searchParams.get('id') || '').trim();
          if (!id) return deny(res, '缺 id', 400);
          if (!memory.deleteFireflyIndex(id)) return deny(res, '这条记忆不存在', 404);
          return send(res, { ok: true, deleted: true, id });
        } catch (e) { return deny(res, safeMsg(e), 400); }
      }
      return deny(res, 'method not allowed', 405);
    });

    // ── 语音转文字：优先用 DSH 自己的 speechToText 服务；没装就 501，让前端退回浏览器识别 ──
    reg('/__firefly/asr', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const audio = Buffer.from(String(body.audioBase64 || ''), 'base64');
        if (!audio.length) return deny(res, '空音频', 400);
        let svc = null;
        try { svc = ctx.get ? ctx.get('speechToText') : null; } catch { svc = null; }
        if (!svc || typeof svc.transcribe !== 'function') {
          return deny(res, 'DSH 没有提供语音转写服务（profile 里没装 speech-to-text）', 501);
        }
        const spec = svc.resolve({ audio, ...(body.language ? { language: String(body.language) } : {}) });
        const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function')
          ? AbortSignal.timeout(120000)
          : new AbortController().signal;
        const result = await svc.transcribe(spec, signal);
        const text = typeof result === 'string'
          ? result
          : (result && typeof result.text === 'string' ? result.text : '');
        if (!text.trim()) return send(res, { ok: true, text: '', empty: true });
        return send(res, { ok: true, text: text.trim() });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 战斗模式设定：数值体系（最多 3 套）/ 倾向 / 崩溃人设模板 ──
    reg('/__firefly/combat', async (req, res) => {
      if (!guard(req, res)) return undefined;
      try {
        if (req.method === 'GET' || req.method === 'HEAD') return send(res, { ok: true, settings: combat.getSettings() });
        if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
        const body = JSON.parse((await readBody(req)) || '{}');
        const settings = combat.saveSettings(body);
        return send(res, { ok: true, settings });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 副本数值：HP / 信任 / 阵营 / SMA（玩家只有 HP） ──
    reg('/__firefly/combat/stats', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const worldId = String(url.searchParams.get('worldId') || '');
        const subworldId = String(url.searchParams.get('subworldId') || '');
        if (!worldId || !subworldId) return deny(res, '缺少世界或副本', 400);
        const d = worlds.getWorld(worldId);
        const playerPersonaId = String(url.searchParams.get('playerPersonaId') || d.world.playerPersonaId || '');
        return send(res, { ok: true, stats: combat.getStats(worldId, subworldId, playerPersonaId) });
      } catch (e) { return deny(res, safeMsg(e), 404); }
    });

    // ── 战斗状态：开始 / 逃跑 / 一回合行动 ──
    reg('/__firefly/combat/battle', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        const subworldId = String(body.subworldId || '');
        if (!worldId || !subworldId) return deny(res, '缺少世界或副本', 400);
        const d = worlds.getWorld(worldId);
        const playerPersonaId = String(body.playerPersonaId || d.world.playerPersonaId || '');
        if (body.op === 'start') {
          const battle = combat.startBattle(worldId, subworldId, body.enemies, playerPersonaId);
          return send(res, { ok: true, battle });
        }
        if (body.op === 'flee') {
          const r = combat.fleeBattle(worldId, subworldId, body.minutes, playerPersonaId);
          return send(res, { ok: true, battle: r.battle, morale: r.morale });
        }
        if (body.op === 'act') {
          const r = combat.actBattle(worldId, subworldId, { ...body, playerPersonaId });
          return send(res, { ok: true, ...r });
        }
        return deny(res, '未知操作', 400);
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 和平恢复：安抚一人 / 全员表态 ──
    reg('/__firefly/combat/recover', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const worldId = String(body.worldId || '');
        const subworldId = String(body.subworldId || '');
        if (!worldId || !subworldId) return deny(res, '缺少世界或副本', 400);
        const d = worlds.getWorld(worldId);
        const playerPersonaId = String(body.playerPersonaId || d.world.playerPersonaId || '');
        const stats = combat.recoverStats(worldId, subworldId, { ...body, playerPersonaId });
        return send(res, { ok: true, stats });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 上传：头像 / 素材 / 表情 ──
    reg('/__firefly/upload', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const p = String(url.searchParams.get('p') || 'asset');
        const raw = decodeHeader(req.headers['x-firefly-filename']);
        if (!raw) return deny(res, '缺少文件名', 400);
        const base = store.safeName(String(raw).split(/[\\/]/).pop());
        if (!base) return deny(res, '文件名不合规', 400);
        const ext = extOf(base);
        const imgOnly = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
        const all = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.webm', '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac'];
        const limit = p === 'asset' ? MAX_UPLOAD : 20 * 1024 * 1024;
        if (p === 'avatar' || p === 'sticker') {
          if (!imgOnly.includes(ext)) return deny(res, '这个位置只收图片（png/jpg/gif/webp）', 400);
        } else if (p === 'asset') {
          if (!all.includes(ext)) return deny(res, '不支持的素材类型', 400);
        } else {
          return deny(res, 'bad upload kind', 400);
        }
        const declared = Number(req.headers['content-length'] || 0);
        if (Number.isFinite(declared) && declared > limit) {
          return deny(res, '文件太大（上限 ' + Math.round(limit / 1024 / 1024) + 'MB）', 413);
        }
        const buf = await readBinary(req, limit);
        if (!buf.length) return deny(res, '空文件', 400);

        if (p === 'avatar') {
          mkdirSync(store.AVATAR_DIR, { recursive: true });
          const finalName = 'av-' + Date.now().toString(36) + '-' + randomBytes(3).toString('hex') + ext;
          writeFileSync(join(store.AVATAR_DIR, finalName), buf, { flag: 'wx' });
          return send(res, { ok: true, file: { name: finalName, kind: 'avatar' } });
        }

        if (p === 'sticker') {
          const pid = String(url.searchParams.get('pid') || '');
          if (!store.validId(pid) || !store.getPersona(pid)) return deny(res, '先选一个有效的人设', 400);
          // index.json 是插件自己的图库索引，不能被上传文件覆盖。
          if (base.toLowerCase() === 'index.json') return deny(res, '这个名字不能用，换一个文件名。', 400);
          const dir = join(store.STICKER_DIR, pid);
          mkdirSync(dir, { recursive: true });
          const finalName = writeNewFile(dir, base, buf);
          const label = decodeHeader(req.headers['x-firefly-label']) || finalName.replace(/\.[^.]+$/, '');
          store.addSticker(pid, { file: finalName, label, trigger: '' });
          return send(res, { ok: true, file: { name: finalName, kind: 'sticker', label } });
        }

        mkdirSync(store.ASSETS_DIR, { recursive: true });
        const finalName = writeNewFile(store.ASSETS_DIR, base, buf);
        return send(res, { ok: true, file: { name: finalName, kind: store.mediaKind(finalName) } });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 媒体出口 ──
    reg('/__firefly/media', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = String(url.searchParams.get('p') || 'asset');
      const rawName = url.searchParams.get('name');
      const name = store.safeName(rawName);
      if (!name) return deny(res, 'bad name', 400);
      let full;
      if (p === 'asset') full = join(store.ASSETS_DIR, name);
      else if (p === 'avatar') full = join(store.AVATAR_DIR, name);
      else if (p === 'sticker') {
        const pid = String(url.searchParams.get('pid') || '');
        if (!store.validId(pid)) return deny(res, 'bad persona', 400);
        full = join(store.STICKER_DIR, pid, name);
      } else return deny(res, 'bad kind', 400);
      return serveFile(req, res, full);
    });

    reg('/__firefly/delete', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'DELETE' && req.method !== 'POST') return deny(res, 'method not allowed', 405);
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = String(url.searchParams.get('p') || '');
      const name = store.safeName(url.searchParams.get('name'));
      const pid = String(url.searchParams.get('pid') || '');
      if (p === 'asset') {
        if (!store.deleteAsset(name)) return deny(res, 'not found', 404);
        return send(res, { ok: true });
      }
      if (p === 'avatar') {
        if (!name) return deny(res, 'bad name', 400);
        const f = join(store.AVATAR_DIR, name);
        if (!existsSync(f) || !statSync(f).isFile()) return deny(res, 'not found', 404);
        try { unlinkSync(f); } catch (e) { return deny(res, safeMsg(e), 400); }
        return send(res, { ok: true });
      }
      if (p === 'sticker') {
        if (!store.validId(pid)) return deny(res, 'bad persona', 400);
        if (String(name || '').toLowerCase() === 'index.json') return deny(res, '这个名字不能用。', 400);
        if (!store.deleteSticker(pid, name)) return deny(res, 'not found', 404);
        return send(res, { ok: true });
      }
      return deny(res, 'bad kind', 400);
    });

    // ── 追加一条用户端的节拍（发表情 / 写提示）──
    reg('/__firefly/event', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const sid = String(body.sessionId || '');
        if (!store.getSessionMeta(sid)) return deny(res, '会话不存在', 404);
        const e = body.event || {};
        const kind = e.kind === 'sticker' ? 'sticker' : (e.kind === 'note' ? 'note' : '');
        if (!kind) return deny(res, '只接受 sticker / note', 400);
        const sticker = kind === 'sticker' ? store.safeName(e.sticker) : '';
        if (kind === 'sticker' && !sticker) return deny(res, '表情文件名不合规', 400);
        const pid = String(e.personaId || '');
        if (kind === 'sticker' && pid && !store.validId(pid)) return deny(res, 'bad persona', 400);
        // 这个出口只给用户侧：不让「用户伪造角色台词」混进记录。
        if (e.role && e.role !== 'user') return deny(res, '事件路由只接受用户侧内容', 400);
        const added = store.appendEvents(sid, [{
          kind,
          role: 'user',
          personaId: pid || '',
          sticker: sticker || '',
          text: kind === 'note' ? String(e.text || '').slice(0, 2000) : '',
        }]);
        return send(res, { ok: true, events: added });
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    // ── 会话 ──
    reg('/__firefly/sessions', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      return send(res, { ok: true, items: store.listSessions() });
    });

    reg('/__firefly/session', async (req, res) => {
      if (!guard(req, res)) return undefined;
      const url = new URL(req.url, 'http://127.0.0.1');
      const id = url.searchParams.get('id');
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!id) return deny(res, 'id required', 400);
        const s = store.getSession(id);
        if (!s) return deny(res, 'not found', 404);
        // 打开旧的对谈会话时，把当时没钉上的玩家身份补进 meta。
        if (s.meta.room === 'room1' && !s.meta.playerPersonaId) {
          const playerPid = store.resolvePlayerPersonaId(s.meta);
          if (playerPid) {
            const next = store.updateSession(id, { playerPersonaId: playerPid });
            if (next) s.meta = next;
          }
        }
        return send(res, { ok: true, ...s });
      }
      if (req.method === 'DELETE') {
        if (!store.deleteSession(id)) return deny(res, 'not found', 404);
        return send(res, { ok: true });
      }
      if (req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          return send(res, { ok: true, item: store.createSession(body) });
        } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
      }
      if (req.method === 'PUT') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          const item = store.updateSession(id || body.id, body);
          return item ? send(res, { ok: true, item }) : deny(res, 'not found', 404);
        } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
      }
      return deny(res, 'method not allowed', 405);
    });

    reg('/__firefly/session/export', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      const url = new URL(req.url, 'http://127.0.0.1');
      const md = store.sessionToMarkdown(url.searchParams.get('id'));
      if (md == null) return deny(res, 'not found', 404);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="firefly.md"');
      res.setHeader('Cache-Control', 'no-store');
      res.end(md);
      return undefined;
    });

    // ── 对谈房间的表情图库：玩家已绑定就用玩家图库，未绑定才回退角色图库 ──
    reg('/__firefly/room/stickers', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        const sid = String(url.searchParams.get('sessionId') || '');
        const sess = store.getSessionMeta(sid);
        if (!sess) return deny(res, '会话不存在', 404);
        if (sess.room !== 'room1') return deny(res, '这不是对谈房间的会话', 400);
        const playerPid = store.resolvePlayerPersonaId(sess);
        const player = playerPid ? store.getPersona(playerPid) : null;
        const charPid = String((sess.cast && sess.cast[0]) || '');
        const personaId = playerPid || (store.validId(charPid) ? charPid : '');
        return send(res, {
          ok: true,
          player: player ? { id: player.id, name: player.name } : null,
          personaId,
          fallback: !playerPid,
          items: personaId ? store.listStickers(personaId) : [],
        });
      } catch (e) { return deny(res, safeMsg(e), 400); }
    });

    // ── 模式一：一对一对话 ──
    reg('/__firefly/chat', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      let sid = '';
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        sid = String(body.sessionId || '');
        const text = String(body.text || '').trim().slice(0, 4000);
        if (!store.validId(sid)) return deny(res, 'bad session', 400);
        if (!text) return deny(res, '写点什么再发吧。', 400);
        const sess = store.getSession(sid);
        if (!sess) return deny(res, '会话不存在', 404);
        if (sess.meta.room !== 'room1') return deny(res, '这不是对谈房间的会话', 400);
        const cfg = store.getLlm();
        if (!cfg.apiKey) return deny(res, '还没配置接入：去「接入」页填 API Key。', 400);
        const pid = String(body.personaId || sess.meta.cast[0] || '');
        const persona = store.getPersona(pid);
        if (!persona) return deny(res, '这个会话还没有选定人设。', 400);
        if (busy.has(sid)) return deny(res, '上一句还在生成，等它说完。', 409);

        // 玩家锚点：会话里钉住的优先，没钉住才用全局身份；人设被删就当没绑定。
        const playerPid = store.resolvePlayerPersonaId(sess.meta);
        const player = playerPid ? store.getPersona(playerPid) : null;

        busy.add(sid);
        const chatUnlocked = store.getConfig().adultUnlock === true;
        const history = buildChatHistory(store.readEvents(sid), cfg.contextMessages);
        history.push({ role: 'user', content: text });
        const sys = buildSystem(
          adult.sanitizePersonaForPrompt(persona, chatUnlocked),
          store.memoryForPrompt(sid, pid, 40),
          store.stickerLabels(pid),
          store.getConfig().templates,
          adult.sanitizePersonaForPrompt(player, chatUnlocked),
        );
        const reply = await callChat([{ role: 'system', content: sys }, ...history], cfg);
        const added = store.appendEvents(sid, [
          { kind: 'line', role: 'user', text },
          { kind: 'line', role: 'char', personaId: pid, text: reply },
        ]);
        return send(res, { ok: true, events: added, reply });
      } catch (e) {
        return deny(res, safeMsg(e), e.status || 502);
      } finally {
        if (sid) busy.delete(sid);
      }
    });

    // ── 模式二：剧场（一次生成 4–6 个节拍）──
    reg('/__firefly/scene', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      let sid = '';
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        sid = String(body.sessionId || '');
        if (!store.validId(sid)) return deny(res, 'bad session', 400);
        const sess = store.getSession(sid);
        if (!sess) return deny(res, '会话不存在', 404);
        if (sess.meta.room !== 'room2') return deny(res, '这不是剧场房间的会话', 400);
        const cfg = store.getLlm();
        if (!cfg.apiKey) return deny(res, '还没配置接入：去「接入」页填 API Key。', 400);
        const castIds = [];
        for (const id of (sess.meta.cast || [])) {
          if (typeof id === 'string' && !castIds.includes(id)) castIds.push(id);
        }
        const cast = castIds.map((id) => store.getPersona(id)).filter(Boolean);
        if (!cast.length) return deny(res, '先给这场戏选至少一个角色。', 400);
        if (busy.has(sid)) return deny(res, '这一段还在生成，等它演完。', 409);

        const instruction = String(body.instruction || '').trim().slice(0, 400);

        busy.add(sid);
        const events = store.readEvents(sid);
        // 提示只在这轮生成里参与，生成成功后才落盘；失败不留下半截指令。
        const promptEvents = instruction
          ? [...events, { kind: 'note', role: 'narrator', text: '（提示：' + instruction + '）' }]
          : events;
        const memByPersona = {};
        const sceneUnlocked = store.getConfig().adultUnlock === true;
        for (const p of cast) memByPersona[p.id] = store.memoryForPrompt(sid, p.id, 20);
        const sys = buildScenePrompt(
          adult.sanitizePersonas(cast, sceneUnlocked),
          sess.meta.scene,
          promptEvents,
          memByPersona,
          store.getConfig().templates,
          instruction,
        );
        const raw = await callChat(
          [{ role: 'system', content: sys }, { role: 'user', content: '继续。只输出 JSON 数组。' }],
          cfg,
          { maxTokens: Math.max(1200, Number(cfg.maxTokens) || 900) },
        );
        let { beats, warning } = parseBeats(raw, cast);
        // 硬校验：有角色整段没开口，就补写一次（只补缺的人，不重写全段）。
        const missing = cast.filter((p) => !beats.some((b) => b.kind === 'line' && b.personaId === p.id));
        if (missing.length) {
          try {
            const retryRaw = await callChat([
              { role: 'system', content: sys + '\n\n【补写要求】上一段漏了这些角色的台词：' + missing.map((p) => p.name).join('、') + '。请只输出 JSON 数组，必须包含' + missing.map((p) => '「' + p.name + '」').join('、') + '的 line。' },
              { role: 'user', content: '补写。只输出 JSON 数组。' },
            ], cfg, { maxTokens: Math.max(600, Number(cfg.maxTokens) || 900) });
            const r2 = parseBeats(retryRaw, cast);
            if (r2.beats.some((b) => b.kind === 'line' && missing.some((p) => p.id === b.personaId))) {
              beats = beats.concat(r2.beats);
              warning = '补写了缺失角色：' + missing.map((p) => p.name).join('、');
            }
          } catch { /* ignore */ }
        }
        const added = store.appendEvents(sid, [
          ...(instruction ? [{ kind: 'note', role: 'narrator', text: '（提示：' + instruction + '）' }] : []),
          ...beats,
        ]);
        return send(res, { ok: true, events: added, warning });
      } catch (e) {
        return deny(res, safeMsg(e), e.status || 502);
      } finally {
        if (sid) busy.delete(sid);
      }
    });

    // ── 记忆 ──
    reg('/__firefly/memory', async (req, res) => {
      if (!guard(req, res)) return undefined;
      const url = new URL(req.url, 'http://127.0.0.1');
      const sid = String(url.searchParams.get('session') || '');
      const pid = String(url.searchParams.get('persona') || '');
      if (!store.validId(sid) || !store.validId(pid)) return deny(res, 'bad ids', 400);
      if (req.method === 'GET' || req.method === 'HEAD') {
        return send(res, { ok: true, items: store.getMemory(sid, pid) });
      }
      if (req.method === 'DELETE') {
        const ok = store.deleteMemory(sid, pid, String(url.searchParams.get('id') || ''));
        return ok ? send(res, { ok: true }) : deny(res, 'not found', 404);
      }
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (req.method === 'POST') {
          return send(res, { ok: true, item: store.addMemory(sid, pid, { text: body.text, source: body.source }) });
        }
        if (req.method === 'PUT') {
          const hit = store.updateMemory(sid, pid, String(body.id || ''), body.text);
          return hit ? send(res, { ok: true, item: hit }) : deny(res, 'not found', 404);
        }
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
      return deny(res, 'method not allowed', 405);
    });

    reg('/__firefly/memory/extract', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const sid = String(body.sessionId || '');
        const pid = String(body.personaId || '');
        const persona = store.getPersona(pid);
        if (!persona) return deny(res, 'bad persona', 400);
        const sess = store.getSession(sid);
        if (!sess) return deny(res, '会话不存在', 404);
        const cfg = store.getLlm();
        if (!cfg.apiKey) return deny(res, '还没配置接入。', 400);
        const names = new Map(store.listPersonas().map((p) => [p.id, p.name]));
        const transcript = sess.events
          .filter((e) => e.kind === 'line' || e.kind === 'narration')
          .map((e) => {
            if (e.kind === 'narration') return '旁白：' + e.text;
            return (e.role === 'user' ? '对方' : (names.get(e.personaId) || '她')) + '：' + e.text;
          })
          .join('\n')
          .slice(-8000);
        if (!transcript) return deny(res, '这个会话还没有对话。', 400);
        const prompt = buildExtractPrompt(persona, transcript, store.getConfig().templates);
        const raw = await callChat([{ role: 'user', content: prompt }], cfg, { temperature: 0.2, maxTokens: 600 });
        const { items, warning } = parseList(raw);
        const saved = items.map((t) => store.addMemory(sid, pid, { text: t, source: 'extract' }));
        return send(res, { ok: true, items: saved, warning });
      } catch (e) { return deny(res, safeMsg(e), e.status || 502); }
    });

    // ── 表情 ──
    reg('/__firefly/stickers', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') return deny(res, 'method not allowed', 405);
      const url = new URL(req.url, 'http://127.0.0.1');
      const pid = String(url.searchParams.get('persona') || '');
      if (!store.validId(pid)) return deny(res, 'bad persona', 400);
      return send(res, { ok: true, items: store.listStickers(pid) });
    });

    reg('/__firefly/sticker', async (req, res) => {
      if (!guard(req, res)) return undefined;
      if (req.method !== 'PUT' && req.method !== 'POST') return deny(res, 'method not allowed', 405);
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const pid = String(body.persona || '');
        const file = store.safeName(body.file);
        if (!store.validId(pid) || !file) return deny(res, 'bad ids', 400);
        const hit = store.updateSticker(pid, file, body);
        return hit ? send(res, { ok: true, item: hit }) : deny(res, 'not found', 404);
      } catch (e) { return deny(res, safeMsg(e), e.status || 400); }
    });

    return routes;
  };

  const mountAt = (webCtx, server) => {
    const effect = typeof webCtx?.effect === 'function' ? webCtx.effect : ctx.effect;
    try {
      return effect(() => {
        const ds = mountRoutes(server);
        return () => {
          for (const d of ds) {
            try { if (typeof d === 'function') d(); } catch { /* ignore */ }
          }
        };
      }, 'firefly: 侧栏路由');
    } catch (e) {
      try { console.error('[firefly] 路由挂载失败：' + (e && e.message ? e.message : e)); } catch { /* ignore */ }
      throw e;
    }
  };

  const early = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
  if (early && typeof early.register === 'function') {
    mountAt(ctx, early);
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      const late = webCtx.get('webServer');
      if (!late || typeof late.register !== 'function') {
        try { console.warn('[firefly] 当前 DSH 没有可用的 webServer，侧栏页面无法加载。'); } catch { /* ignore */ }
        return undefined;
      }
      return mountAt(webCtx, late);
    });
  } else {
    try { console.warn('[firefly] 当前 DSH 版本缺少 webServer 注入能力。'); } catch { /* ignore */ }
  }
}

export { HERE };
