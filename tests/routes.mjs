/**
 * 路由冒烟：用假的 webServer 把 Host 半边拉起来，真调 handler。
 * 不启动 DSH、不联网、不碰真实数据目录。
 * 运行：node tests/routes.mjs
 */
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'firefly-routes-'));
process.env.DSH_FIREFLY_TEST = '1';
process.env.DSH_FIREFLY_DIR = join(root, 'data');
process.env.DSH_FIREFLY_CSRF = 'test-token';
const CSRF = 'test-token';

const handlers = new Map();
const fakeServer = {
  register({ path, handler }) {
    handlers.set(path, handler);
    return () => handlers.delete(path);
  },
};
const plugin = await import('../index.js');
const store = await import('../lib/store.js');
const speechMock = { enabled: false, text: '你好，流萤。' };
const speechSvc = {
  resolve() { return { providerId: 'mock' }; },
  async transcribe() { return speechMock.text; },
};
plugin.apply({
  effect(fn) { return fn(); },
  get(n) {
    if (n === 'speechToText') return speechMock.enabled ? speechSvc : undefined;
    if (n === 'webServer') return fakeServer;
    return undefined;
  },
  inject(_services, cb) {
    cb({
      get: (n) => {
        if (n === 'webServer') return fakeServer;
        if (n === 'speechToText') return speechMock.enabled ? speechSvc : undefined;
        return undefined;
      },
    });
  },
}, {});

function mkReq(method, url, body, extraHeaders) {
  const req = new PassThrough();
  req.method = method;
  req.url = url;
  req.headers = {
    host: '127.0.0.1:21254',
    'sec-fetch-site': method === 'GET' || method === 'HEAD' ? 'same-origin' : 'same-origin',
    ...(method === 'GET' || method === 'HEAD' ? {} : { 'x-firefly-csrf': CSRF }),
    ...(extraHeaders || {}),
  };
  if (body !== undefined) {
    req.headers['content-type'] = 'application/json';
    req.end(JSON.stringify(body));
  } else if (method !== 'GET' && method !== 'HEAD') {
    req.end();
  }
  return req;
}

function mkRes() {
  return {
    statusCode: 200,
    headers: {},
    chunks: [],
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    end(c) { if (c) this.chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); this.ended = true; },
    destroy() { this.destroyed = true; },
  };
}

async function call(method, url, body, headers) {
  const path = url.split('?')[0];
  const handler = handlers.get(path);
  if (!handler) throw new Error('没有这个路由：' + path);
  const req = mkReq(method, url, body, headers);
  const res = mkRes();
  const p = handler(req, res);
  if (method !== 'GET' && method !== 'HEAD' && body === undefined) req.end();
  await p;
  const raw = Buffer.concat(res.chunks).toString('utf8');
  let json = null;
  try { json = JSON.parse(raw); } catch { /* not json */ }
  return { status: res.statusCode, headers: res.headers, json, raw };
}

/** 原始字节上传：模拟 <input type=file> 直传（不是 JSON）。 */
async function callRaw(url, buf, headers) {
  const path = url.split('?')[0];
  const handler = handlers.get(path);
  if (!handler) throw new Error('没有这个路由：' + path);
  const req = new PassThrough();
  req.method = 'POST';
  req.url = url;
  req.headers = {
    host: '127.0.0.1:21254',
    'sec-fetch-site': 'same-origin',
    'x-firefly-csrf': CSRF,
    'content-length': String(buf.length),
    ...(headers || {}),
  };
  const res = mkRes();
  const p = handler(req, res);
  req.end(buf);
  await p;
  const raw = Buffer.concat(res.chunks).toString('utf8');
  let json = null;
  try { json = JSON.parse(raw); } catch { /* not json */ }
  return { status: res.statusCode, json, raw };
}

let passed = 0;
function ok(name, fn) { fn(); passed += 1; console.log('  ok  ' + name); }

const boot = await call('GET', '/__firefly/bootstrap');
ok('bootstrap 下发 csrf 与目录', () => {
  assert.equal(boot.status, 200);
  assert.ok(boot.json.ok);
  assert.equal(boot.json.csrf.length, 48);
  assert.match(boot.json.dir, /firefly-routes-/);
});

const badHost = await call('GET', '/__firefly/bootstrap', undefined, { host: 'evil.example' });
ok('非本机 Host 拒绝', () => assert.equal(badHost.status, 403));

const noHost = await call('GET', '/__firefly/bootstrap', undefined, { host: '' });
ok('缺 Host 也拒绝（HTTP/1.0 绕过）', () => assert.equal(noHost.status, 403));

const badCsrf = await call('POST', '/__firefly/persona', { name: 'x', age: 20 }, { 'x-firefly-csrf': 'wrong' });
ok('CSRF 不对拒绝', () => assert.equal(badCsrf.status, 403));

const p17 = await call('POST', '/__firefly/persona', { name: '小满', age: 17 });
ok('17 岁被服务端拒绝', () => {
  assert.equal(p17.status, 400);
  assert.match(p17.json.error, /18/);
});

const p = await call('POST', '/__firefly/persona', { name: '林晚', age: 26, tagline: '夜班护士' });
ok('成人人设保存', () => {
  assert.equal(p.status, 200);
  assert.equal(p.json.item.name, '林晚');
});
const pid = p.json.item.id;

const s = await call('POST', '/__firefly/session', { room: 'room1', cast: [pid], title: '测试' });
ok('建会话', () => {
  assert.equal(s.status, 200);
  assert.equal(s.json.item.room, 'room1');
});
const sid = s.json.item.id;

const sess = await call('GET', '/__firefly/session?id=' + sid);
ok('读会话', () => {
  assert.equal(sess.json.meta.id, sid);
  assert.equal(sess.json.meta.playerPersonaId, undefined, '没绑定全局身份时 session meta 不应凭空多出字段');
});

const roomFallback = await call('GET', '/__firefly/room/stickers?sessionId=' + sid);
ok('未绑定玩家时房间贴图回退角色图库', () => {
  assert.equal(roomFallback.status, 200);
  assert.equal(roomFallback.json.fallback, true);
  assert.equal(roomFallback.json.player, null);
  assert.equal(roomFallback.json.personaId, pid);
});

const ev = await call('POST', '/__firefly/event', { sessionId: sid, event: { kind: 'sticker', role: 'user', sticker: 'a.png', personaId: pid } });
ok('追加表情节拍', () => {
  assert.equal(ev.status, 200);
  assert.equal(ev.json.events[0].kind, 'sticker');
});

const badEv = await call('POST', '/__firefly/event', { sessionId: sid, event: { kind: 'whatever' } });
ok('乱来的节拍类型拒绝', () => assert.equal(badEv.status, 400));

const fakeChar = await call('POST', '/__firefly/event', { sessionId: sid, event: { kind: 'note', role: 'char', text: '伪造台词' } });
ok('不许用户伪造角色侧内容', () => assert.equal(fakeChar.status, 400));

const m = await call('POST', '/__firefly/memory?session=' + sid + '&persona=' + pid, { text: '对方怕黑' });
ok('写记忆', () => assert.equal(m.status, 200));

const idxUpload = await callRaw(
  '/__firefly/upload?p=sticker&pid=' + pid,
  Buffer.from('not-an-image'),
  { 'x-firefly-filename': 'index.json' },
);
ok('表情上传不能覆盖 index.json', () => {
  assert.equal(idxUpload.status, 400);
  assert.match(idxUpload.json.error, /图片|名字不能用/);
});

const idxDelete = await call('DELETE', '/__firefly/delete?p=sticker&pid=' + pid + '&name=index.json');
ok('删除口也不能删 index.json', () => {
  assert.equal(idxDelete.status, 400);
  assert.match(idxDelete.json.error, /not found|名字不能用/);
});
const ml = await call('GET', '/__firefly/memory?session=' + sid + '&persona=' + pid);
ok('读记忆', () => {
  assert.equal(ml.json.items.length, 1);
  assert.equal(ml.json.items[0].text, '对方怕黑');
});

const chatNoKey = await call('POST', '/__firefly/chat', { sessionId: sid, text: '在吗' });
ok('没配 key 时明确报错（不是静默）', () => {
  assert.equal(chatNoKey.status, 400);
  assert.match(chatNoKey.json.error, /API Key/);
});

const sessions = await call('GET', '/__firefly/sessions');
ok('会话列表', () => assert.equal(sessions.json.items.length, 1));

const personas = await call('GET', '/__firefly/personas');
const health = await call('GET', '/__firefly/health');
ok('健康检查', () => {
  assert.equal(health.json.counts.personas, personas.json.items.length);
  assert.ok(health.json.counts.personas >= 1);
  assert.ok(Array.isArray(health.json.warnings));
});

// ── 世界 / 世界线 / 流萤 / 联网 / 演绎（演示模式） ──
const wcreate = await call('POST', '/__firefly/worlds', { op: 'create', name: '测试界', worldview: '雪' });
ok('创建世界', () => {
  assert.equal(wcreate.status, 200);
  assert.match(wcreate.json.item.id, /^w_/);
});
const wid = wcreate.json.item.id;
const wget = await call('GET', '/__firefly/world?id=' + wid);
ok('读世界', () => assert.equal(wget.json.world.name, '测试界'));

const wsub = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: wid, item: { name: '炉心', goal: '找到它' } });
ok('加副本', () => assert.equal(wsub.json.item.name, '炉心'));

const wl = await call('POST', '/__firefly/world/worldline', { worldId: wid, action: 'continue' });
ok('世界线按角色意愿延续', () => {
  assert.equal(wl.status, 200);
  assert.equal(wl.json.worldline.pending, false);
  assert.equal(wl.json.worldline.deviation, 0.55);
});

const wlBad = await call('POST', '/__firefly/world/worldline', { worldId: wid, action: 'split', requirement: '  ' });
ok('新建世界线必须写需求', () => assert.equal(wlBad.status, 400));

const ff = await call('GET', '/__firefly/firefly');
ok('读流萤状态', () => assert.equal(ff.json.state.name, '流萤'));
const ffSave = await call('POST', '/__firefly/firefly', { patch: { drives: { happiness: 88 } } });
ok('写流萤状态', () => assert.equal(ffSave.json.state.drives.happiness, 88));

const sc0 = await call('GET', '/__firefly/search');
ok('联网默认关', () => assert.equal(sc0.json.config.enabled, false));
const sc1 = await call('POST', '/__firefly/search', { patch: { enabled: true, intervalMin: 5 } });
ok('联网可配', () => {
  assert.equal(sc1.json.config.enabled, true);
  assert.equal(sc1.json.config.intervalMin, 5);
});
await call('POST', '/__firefly/search', { patch: { enabled: false } });

const turn = await call('POST', '/__firefly/world/turn', { worldId: wid, subworldId: wsub.json.item.id, mode: 'manual' });
ok('没接 API 时世界演绎降级为演示且不写库', () => {
  assert.equal(turn.status, 200);
  assert.equal(turn.json.demo, true);
  assert.ok(turn.json.beats.length >= 3);
  assert.ok(Array.isArray(turn.json.options));
});
const turnsAfter = await call('GET', '/__firefly/world/turn?worldId=' + wid + '&subworldId=' + wsub.json.item.id);
ok('演示轮不写进对话记录', () => assert.equal(turnsAfter.json.items.length, 0));

const scNoKey = await call('POST', '/__firefly/world/script', { worldId: wid, subworldId: wsub.json.item.id });
ok('没接 API 时写剧本明确报错', () => {
  assert.equal(scNoKey.status, 400);
  assert.match(scNoKey.json.error, /API/);
});

const asrNoSvc = await call('POST', '/__firefly/asr', { audioBase64: Buffer.from('RIFF0000WAVE').toString('base64') });
ok('没有 speechToText 服务时 ASR 明确 501', () => {
  assert.equal(asrNoSvc.status, 501);
  assert.match(asrNoSvc.json.error, /语音转写服务/);
});

speechMock.enabled = true;
const asrOk = await call('POST', '/__firefly/asr', { audioBase64: Buffer.from('RIFF0000WAVEfmt ').toString('base64'), language: 'zh' });
ok('有 speechToText 服务时走原生转写', () => {
  assert.equal(asrOk.status, 200);
  assert.equal(asrOk.json.text, speechMock.text);
});
const asrEmpty = await call('POST', '/__firefly/asr', { audioBase64: '' });
ok('空音频明确 400', () => assert.equal(asrEmpty.status, 400));
speechMock.enabled = false;

const delWorld = await call('POST', '/__firefly/worlds', { op: 'delete', id: wid });
ok('删世界', () => assert.equal(delWorld.status, 200));

// ── 模拟模型：验证世界线触发 / 结算 / 分线（不联网） ──
const mw = await call('POST', '/__firefly/worlds', { op: 'create', name: '模拟界' });
const mwid = mw.json.item.id;
const msub = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: mwid, item: { name: '雪山', goal: '走出去' } });
const msid = msub.json.item.id;

process.env.FF_TEST_KEY = 'x';
store.saveLlm({ baseURL: 'https://example.test/v1', model: 'mock', apiKeyEnv: 'FF_TEST_KEY' });
const origFetch = globalThis.fetch;
const seenBodies = [];
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(String((opts && opts.body) || '{}'));
  seenBodies.push(body);
  const sys = String(((body.messages || [])[0] || {}).content || '');
  const content = /记忆压缩器/.test(sys)
    ? '我把雪停的那晚记下来了，流萤说走，我们跟着灯走了。'
    : /编剧/.test(sys)
      ? '第一幕：雪原相遇。第二幕：炉心冲突。第三幕：新的世界线。'
      : JSON.stringify({
      beats: [
        { kind: 'narration', text: '雪停了。' },
        { kind: 'line', speaker: '流萤', text: '走。' },
        { kind: 'line', speaker: mockName, text: '我也记得那盏灯。' },
      ],
      options: [{ text: '跟上' }],
      event: '远处亮起一盏灯',
      deviation: 0.95,
      encounter: { enemies: [{ name: '雪原兽', hp: 30, atk: 8, def: 2 }], reason: '雪里有什么在靠近' },
    });
  return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
};

// 默认人设里流萤排在最前；玩家用 mockPlayer，结算跳过流萤/开拓者，她仍能生成小传。
// 同一个身份不能既是在场角色又是玩家（index.js 让 cast 优先、玩家退回通用「开拓者」），
// 所以 cast 里只放流萤，玩家留在 cast 之外。
const mockPlayer = personas.json.items.find((x) => x.name !== '流萤' && x.name !== '开拓者') || personas.json.items[0];
const mockName = mockPlayer.name;
const castPersona = personas.json.items.find((x) => x.name === '流萤');
await call('POST', '/__firefly/worlds', { op: 'update', id: mwid, patch: { playerPersonaId: mockPlayer.id } });
await call('POST', '/__firefly/worlds', { op: 'character_add', id: mwid, item: { personaId: castPersona.id } });
const t1 = await call('POST', '/__firefly/world/turn', { worldId: mwid, subworldId: msid, mode: 'manual' });
ok('模拟模型：真链路跑通并触发世界线红字', () => {
  assert.equal(t1.status, 200);
  assert.equal(t1.json.demo, false);
  assert.equal(t1.json.worldlineTriggered, true);
  assert.equal(t1.json.worldline.deviation, 0.95);
});
ok('标准难度：模型给的 encounter 被丢弃', () => assert.equal(t1.json.encounter, null));
ok('玩家绑定的人设真的进了提示词', () => {
  const text = JSON.stringify(seenBodies);
  assert.match(text, /玩家（开拓者）人设/);
  assert.ok(text.includes(mockPlayer.name), '提示词里应出现绑定的玩家角色名');
});
const t2 = await call('POST', '/__firefly/world/turn', { worldId: mwid, subworldId: msid, mode: 'manual' });
ok('世界线只触发一次（未处理前不再响）', () => assert.equal(t2.json.worldlineTriggered, false));

const ebw = await call('POST', '/__firefly/worlds', { op: 'create', item: { name: '遭遇界', difficulty: '战斗' } });
const ebsub = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: ebw.json.item.id, item: { name: '雪原', difficulty: '战斗' } });
const et = await call('POST', '/__firefly/world/turn', { worldId: ebw.json.item.id, subworldId: ebsub.json.item.id, mode: 'manual' });
ok('战斗难度：模型遭遇原样返回给前端', () => {
  assert.equal(et.status, 200);
  assert.ok(et.json.encounter, '战斗难度应接住 encounter');
  assert.equal(et.json.encounter.enemies[0].name, '雪原兽');
});

const st = await call('POST', '/__firefly/world/settle', { worldId: mwid, subworldId: msid });
ok('结算走模型摘要（source=llm-settle）', () => {
  assert.equal(st.json.summarized, true);
  assert.equal(st.json.item.source, 'llm-settle');
  assert.match(st.json.item.text, /雪停的那晚/);
  assert.ok(st.json.charSummaries >= 1, '有台词的角色应生成小传');
});
const cm = await call('GET', '/__firefly/world/memory?worldId=' + mwid + '&personaId=' + mockPlayer.id);
ok('角色小传可读回', () => {
  assert.ok(Array.isArray(cm.json.characterSummaries));
  assert.ok(cm.json.characterSummaries.length >= 1);
});

const sp = await call('POST', '/__firefly/world/worldline', { worldId: mwid, action: 'split', requirement: '换一条线' });
ok('新建世界线：splits+1、偏离重置 0.15', () => {
  assert.equal(sp.json.worldline.splits, 1);
  assert.equal(sp.json.worldline.deviation, 0.15);
  assert.equal(sp.json.worldline.pending, false);
});

const sv = await call('POST', '/__firefly/worlds', { op: 'save_create', id: mwid, name: '存档一', subworldId: msid });
ok('存档含快照（世界线/副本/流萤）', () => {
  assert.equal(sv.status, 200);
  assert.ok(sv.json.item.state);
  assert.ok(sv.json.item.state.worldline);
  assert.equal(sv.json.item.state.subworlds.length, 1);
  assert.ok(sv.json.item.state.firefly);
});
await call('POST', '/__firefly/world/worldline', { worldId: mwid, action: 'continue' });
const ld = await call('POST', '/__firefly/worlds', { op: 'save_load', id: mwid, saveId: sv.json.item.id });
const afterLoad = await call('GET', '/__firefly/world?id=' + mwid);
ok('读档把世界线恢复到存档点', () => {
  assert.equal(ld.status, 200);
  assert.equal(afterLoad.json.world.worldline.deviation, 0.15);
  assert.equal(afterLoad.json.world.worldline.splits, 1);
});

const sc = await call('POST', '/__firefly/world/script', { worldId: mwid, subworldId: msid, requirement: '让流萤受点伤' });
const w2 = await call('GET', '/__firefly/world?id=' + mwid);
ok('AI 写剧本写回副本的剧情要求', () => {
  assert.equal(sc.status, 200);
  assert.match(sc.json.script, /第一幕/);
  assert.match(w2.json.subworlds[0].plot, /第一幕/);
});

globalThis.fetch = origFetch;
delete process.env.FF_TEST_KEY;
const md = await call('POST', '/__firefly/worlds', { op: 'delete', id: mwid });
ok('删除模拟世界', () => assert.equal(md.status, 200));

// 直接填 key：保存后 hasKey=true，且不回传明文
const cfgDirect = await call('POST', '/__firefly/config', { llm: { apiKey: 'sk-test-direct', baseURL: 'https://example.test/v1', model: 'mock' } });
const bootKey = await call('GET', '/__firefly/bootstrap');
ok('直接填 key：保存后 hasKey=true、不回传明文', () => {
  assert.equal(cfgDirect.status, 200);
  assert.equal(bootKey.json.llm.hasKey, true);
  assert.equal(bootKey.json.llm.apiKey, '');
  assert.equal(bootKey.json.llm.keySource, 'config');
});
await call('POST', '/__firefly/config', { llm: { clearKey: true } });
const bootNoKey = await call('GET', '/__firefly/bootstrap');
ok('清空 key 后 hasKey=false', () => assert.equal(bootNoKey.json.llm.hasKey, false));

const comb = await call('GET', '/__firefly/combat');
ok('战斗设定默认：两套体系 + 内置崩溃模板', () => {
  assert.equal(comb.status, 200);
  assert.equal(comb.json.settings.profiles.length, 2);
  assert.equal(comb.json.settings.templates[0].builtin, true);
});
const comb4 = await call('POST', '/__firefly/combat', { profiles: [1, 2, 3, 4].map((i) => ({ id: 'sys_' + i, name: 'S' + i })) });
ok('超过 3 套数值体系被拒', () => {
  assert.equal(comb4.status, 400);
  assert.match(comb4.json.error, /最多/);
});
const cw = await call('POST', '/__firefly/worlds', { op: 'create', item: { name: '战斗世界', difficulty: '战斗' } });
const cs = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: cw.json.item.id, item: { name: '试炼', difficulty: '战斗' } });
const combStats = await call('GET', '/__firefly/combat/stats?worldId=' + cw.json.item.id + '&subworldId=' + cs.json.item.id);
ok('副本数值初始化 HP/SMA=100', () => {
  assert.equal(combStats.status, 200);
  assert.equal(combStats.json.stats.player.hp, 100);
});

const cbStart = await call('POST', '/__firefly/combat/battle', {
  worldId: cw.json.item.id, subworldId: cs.json.item.id, op: 'start',
  enemies: [{ name: '试炼兽', hp: 200, atk: 5, def: 2 }],
});
ok('战斗开打：敌人入编、回合从 1 起', () => {
  assert.equal(cbStart.status, 200);
  assert.equal(cbStart.json.battle.round, 1);
  assert.equal(cbStart.json.battle.enemies.length, 1);
});
const cbAct = await call('POST', '/__firefly/combat/battle', {
  worldId: cw.json.item.id, subworldId: cs.json.item.id, op: 'act', action: 'attack',
});
ok('战斗回合行动：回合 +1、掉血、有日志', () => {
  assert.equal(cbAct.status, 200);
  assert.equal(cbAct.json.over, false);
  assert.equal(cbAct.json.battle.round, 2);
  assert.ok(cbAct.json.battle.enemies[0].hp < 200);
  assert.ok(cbAct.json.battle.log.length >= 2);
});

const rw = await call('POST', '/__firefly/worlds', { op: 'create', item: { name: '恢复世界', difficulty: '战斗' } });
await call('POST', '/__firefly/worlds', { op: 'character_add', id: rw.json.item.id, item: { personaId: 'rec1' } });
const rsub = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: rw.json.item.id, item: { name: '疗愈', difficulty: '战斗' } });
const rec = await call('POST', '/__firefly/combat/recover', {
  worldId: rw.json.item.id, subworldId: rsub.json.item.id, kind: 'choice',
});
ok('和平恢复 choice：全场信任/阵营 +2 且不越界', () => {
  assert.equal(rec.status, 200);
  assert.equal(rec.json.stats.chars.length, 1);
  const c = rec.json.stats.chars[0];
  assert.ok(c.trust >= 72 && c.trust <= 100, 'trust=' + c.trust);
  assert.ok(c.faction >= 72 && c.faction <= 100, 'faction=' + c.faction);
});

const dw = await call('POST', '/__firefly/worlds', { op: 'create', item: { name: '战败世界', difficulty: '战斗' } });
const dsub = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: dw.json.item.id, item: { name: '绝境', difficulty: '战斗' } });
await call('POST', '/__firefly/combat/battle', {
  worldId: dw.json.item.id, subworldId: dsub.json.item.id, op: 'start',
  enemies: [{ name: '处刑者', hp: 500, atk: 999, def: 0 }],
});
const dact = await call('POST', '/__firefly/combat/battle', {
  worldId: dw.json.item.id, subworldId: dsub.json.item.id, op: 'act', action: 'attack',
});
ok('玩家 HP 0：返回 over/player-dead/saved', () => {
  assert.equal(dact.status, 200);
  assert.equal(dact.json.over, true);
  assert.equal(dact.json.reason, 'player-dead');
  assert.equal(dact.json.saved, true);
});
const dget = await call('GET', '/__firefly/world?id=' + dw.json.item.id);
ok('战败后副本置 done、自动存档落盘', () => {
  assert.equal(dget.json.subworlds.find((s) => s.id === dsub.json.item.id).status, 'done');
  assert.ok(dget.json.saves.some((s) => s.name === '战败自动存档'));
});

// ── 玩家锚点：房间 / 贴图图库 / 战斗 ──
const playerP = await call('POST', '/__firefly/persona', {
  name: '阿澈', age: 31, gender: '男', tagline: '旧船坞的机械师', relationship: '和林晚是旧识',
});
ok('玩家身份人设保存', () => {
  assert.equal(playerP.status, 200);
  assert.equal(playerP.json.item.name, '阿澈');
});
const playerPid = playerP.json.item.id;

const bindPlayer = await call('POST', '/__firefly/config', { player: { personaId: playerPid } });
const bootPlayer = await call('GET', '/__firefly/bootstrap');
ok('全局玩家身份写进 config 并随 bootstrap 下发', () => {
  assert.equal(bindPlayer.status, 200);
  assert.equal(bootPlayer.json.player.personaId, playerPid);
});

const oldSess = await call('GET', '/__firefly/session?id=' + sid);
ok('打开旧 room1 会话时补写 playerPersonaId', () => assert.equal(oldSess.json.meta.playerPersonaId, playerPid));

const ps = await call('POST', '/__firefly/session', { room: 'room1', cast: [pid], title: '玩家锚点' });
const psid = ps.json.item.id;
ok('创建 room1 会话时把玩家身份钉进 meta', () => {
  assert.equal(ps.status, 200);
  assert.equal(ps.json.item.playerPersonaId, playerPid);
});

const playerUpload = await callRaw(
  '/__firefly/upload?p=sticker&pid=' + playerPid,
  Buffer.from('player-sticker-bytes'),
  { 'x-firefly-filename': 'player-only.png' },
);
const roomStickers = await call('GET', '/__firefly/room/stickers?sessionId=' + psid);
const charStickers = await call('GET', '/__firefly/stickers?persona=' + pid);
ok('房间贴图用玩家图库，且与角色图库分开', () => {
  assert.equal(playerUpload.status, 200);
  assert.equal(roomStickers.status, 200);
  assert.equal(roomStickers.json.fallback, false);
  assert.equal(roomStickers.json.player.id, playerPid);
  assert.equal(roomStickers.json.player.name, '阿澈');
  assert.equal(roomStickers.json.personaId, playerPid);
  assert.ok(roomStickers.json.items.some((x) => x.file === 'player-only.png'));
  assert.ok(!charStickers.json.items.some((x) => x.file === 'player-only.png'), '角色图库里不应出现玩家图库的文件');
});

process.env.FF_PLAYER_KEY = 'x';
store.saveLlm({ baseURL: 'https://example.test/v1', model: 'mock', apiKeyEnv: 'FF_PLAYER_KEY' });
let chatSystem = '';
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(String((opts && opts.body) || '{}'));
  chatSystem = String(((body.messages || [])[0] || {}).content || '');
  return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '我在。' } }] }) };
};
const anchorChat = await call('POST', '/__firefly/chat', { sessionId: psid, personaId: pid, text: '在吗' });
globalThis.fetch = origFetch;
delete process.env.FF_PLAYER_KEY;
ok('/room/chat 的 system 尾部含玩家姓名/年龄/关系', () => {
  assert.equal(anchorChat.status, 200);
  assert.equal(anchorChat.json.reply, '我在。');
  assert.match(chatSystem, /对方（玩家）是「阿澈」（31岁，男）。旧船坞的机械师 你和对方的关系：和林晚是旧识。不要把对方写成别人。/);
  assert.ok(chatSystem.indexOf('对方（玩家）是') > chatSystem.indexOf('【写法】'), '玩家锚点应追加在人设模板之后');
});

const pw = await call('POST', '/__firefly/worlds', { op: 'create', item: { name: '玩家战斗世界', difficulty: '战斗' } });
const psub = await call('POST', '/__firefly/worlds', { op: 'subworld_add', id: pw.json.item.id, item: { name: '入场', difficulty: '战斗' } });
const pstats = await call('GET', '/__firefly/combat/stats?worldId=' + pw.json.item.id + '&subworldId=' + psub.json.item.id);
ok('战斗数值带玩家 personaId 与名字', () => {
  assert.equal(pstats.status, 200);
  assert.equal(pstats.json.stats.player.personaId, playerPid);
  assert.equal(pstats.json.stats.player.name, '阿澈');
});

const oldStats = await call('GET', '/__firefly/combat/stats?worldId=' + cw.json.item.id + '&subworldId=' + cs.json.item.id);
ok('旧战斗数值打开时补上玩家锚点', () => assert.equal(oldStats.json.stats.player.personaId, playerPid));

const ffm0 = await call('GET', '/__firefly/firefly/memory');
ok('流萤记忆页：archive/index 都是数组', () => {
  assert.equal(ffm0.status, 200);
  assert.ok(Array.isArray(ffm0.json.archive));
  assert.ok(Array.isArray(ffm0.json.index));
});
const ffAdd = await call('POST', '/__firefly/firefly/memory', { text: '我记得雪停的那晚，你没有松手。', kind: 'reflection' });
ok('流萤记忆：追加索引（importance 默认 0.6）', () => {
  assert.equal(ffAdd.status, 200);
  assert.ok(ffAdd.json.item.id);
  assert.equal(ffAdd.json.item.importance, 0.6);
});
const ffId = ffAdd.json.item.id;
const ffm1 = await call('GET', '/__firefly/firefly/memory');
ok('流萤记忆：能读回刚追加的那条', () => {
  assert.ok(ffm1.json.index.some((x) => x.id === ffId && x.text === '我记得雪停的那晚，你没有松手。'));
});
const ffDel = await call('DELETE', '/__firefly/firefly/memory?id=' + ffId);
ok('流萤记忆：按 id 删除', () => assert.equal(ffDel.status, 200));
const ffDel2 = await call('DELETE', '/__firefly/firefly/memory?id=' + ffId);
ok('流萤记忆：删第二次明确 404', () => assert.equal(ffDel2.status, 404));

const del = await call('DELETE', '/__firefly/session?id=' + sid);
ok('删会话连记忆一起删', () => {
  assert.equal(del.status, 200);
});

rmSync(root, { recursive: true, force: true });
console.log('全部通过：' + passed + ' 项');
