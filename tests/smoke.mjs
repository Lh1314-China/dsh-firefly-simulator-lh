/**
 * 冒烟测试：store + prompts 的真实行为，不碰 DSH、不碰真实数据目录。
 * 运行：node tests/smoke.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'firefly-test-'));
process.env.DSH_FIREFLY_TEST = '1';
process.env.DSH_FIREFLY_DIR = join(root, 'data');

const store = await import('../lib/store.js');
const prompts = await import('../lib/prompts.js');

let passed = 0;
function ok(name, fn) {
  try { fn(); passed += 1; console.log('  ok  ' + name); }
  catch (e) { console.error('  FAIL ' + name + '：' + e.message); throw e; }
}

console.log('目录：' + store.DIR);
store.ensureDirs();

// 1. 人设年龄硬闸
ok('17 岁拒绝保存', () => {
  assert.throws(() => store.savePersona({ name: '小满', age: 17 }), /18/);
});
ok('缺年龄拒绝保存', () => {
  assert.throws(() => store.savePersona({ name: '无龄', age: '' }), /18/);
});
const alice = store.savePersona({
  name: '林晚', age: 26, gender: '女', tagline: '夜班护士',
  personality: '嘴硬心软', speechStyle: '短句，爱用反问', scope: 'both',
});
ok('26 岁保存成功', () => assert.equal(alice.age, 26));
ok('能按 id 读回', () => assert.equal(store.getPersona(alice.id).name, '林晚'));
ok('列表里有她', () => assert.equal(store.listPersonas().length, 1));

// 2. 会话
const sess = store.createSession({ room: 'room1', cast: [alice.id], title: '测试会话' });
store.appendEvents(sess.id, [
  { kind: 'line', role: 'user', text: '在吗' },
  { kind: 'line', role: 'char', personaId: alice.id, text: '……你猜' },
]);
ok('会话能读回两条', () => {
  const s = store.getSession(sess.id);
  assert.equal(s.events.length, 2);
  assert.equal(s.meta.messageCount, 2);
});
ok('导出 markdown 有名字', () => {
  const md = store.sessionToMarkdown(sess.id);
  assert.match(md, /林晚/);
  assert.match(md, /在吗/);
});

// 3. 记忆：会话 × 角色 分文件
store.addMemory(sess.id, alice.id, { text: '对方怕黑', source: 'manual' });
ok('记忆写进本会话本角色', () => assert.equal(store.getMemory(sess.id, alice.id).length, 1));
ok('换个会话读不到', () => assert.equal(store.getMemory('sess_other', alice.id).length, 0));
ok('删除记忆', () => {
  const it = store.getMemory(sess.id, alice.id)[0];
  assert.equal(store.deleteMemory(sess.id, alice.id, it.id), true);
  assert.equal(store.getMemory(sess.id, alice.id).length, 0);
});

// 4. 配置 / key：直接填的优先；没填才走环境变量
process.env.FIREFLY_TEST_KEY = 'sk-env-secret';
store.saveLlm({ baseURL: 'https://example.test/v1', model: 'm1', apiKeyEnv: 'FIREFLY_TEST_KEY' });
ok('没填 key 时从环境变量读', () => {
  assert.equal(store.getLlm().apiKey, 'sk-env-secret');
});
store.saveLlm({ apiKey: 'sk-direct', model: 'm1' });
ok('直接填的 key 优先于环境变量', () => {
  assert.equal(store.getLlm().apiKey, 'sk-direct');
  assert.equal(store.getConfig().llm.apiKey, 'sk-direct');
});
ok('redacted 不带明文 key，只报有没有', () => {
  const r = store.redactedLlm();
  assert.equal(r.apiKey, '');
  assert.equal(r.hasKey, true);
});
ok('换模型不误清 key', () => {
  store.saveLlm({ model: 'm2' });
  assert.equal(store.getLlm().apiKey, 'sk-direct');
  assert.equal(store.getConfig().llm.model, 'm2');
});
ok('清空直接 key 后回落到环境变量', () => {
  store.saveLlm({ clearKey: true });
  assert.equal(store.getLlm().apiKey, 'sk-env-secret');
  store.saveLlm({ apiKeyEnv: '' });
  delete process.env.FIREFLY_TEST_KEY;
  assert.equal(store.getLlm().apiKey, '');
  assert.equal(store.redactedLlm().hasKey, false);
});
ok('旧 config 明文 key 保留（0.8.11 起）', () => {
  const cfgPath = join(store.DIR, 'config.json');
  writeFileSync(cfgPath, JSON.stringify({ llm: { apiKey: 'sk-legacy-plain', apiKeyEnv: '' } }), 'utf8');
  assert.equal(store.getLlm().apiKey, 'sk-legacy-plain');
});

// 5. 提示词
ok('系统提示词填了名字、没有残留占位', () => {
  const sys = prompts.buildSystem(alice, ['对方怕黑'], ['害羞'], {});
  assert.match(sys, /林晚/);
  assert.match(sys, /对方怕黑/);
  assert.doesNotMatch(sys, /\{name\}/);
});
ok('底线不读模板、始终追加', () => {
  const sys = prompts.buildSystem(alice, [], [], { system: '只有这一行' });
  assert.match(sys, /不可覆盖的底线/);
  assert.match(sys, /虚构成年人/);
});
ok('剧场提示词也带底线', () => {
  const s = prompts.buildScenePrompt([alice], '便利店', [], {}, {});
  assert.match(s, /不可覆盖的底线/);
});
ok('合法 JSON 节拍解析', () => {
  const r = prompts.parseBeats('[{"type":"narration","text":"灯灭了。"},{"type":"line","speaker":"林晚","text":"别动。"}]', [alice]);
  assert.equal(r.beats.length, 2);
  assert.equal(r.beats[1].personaId, alice.id);
  assert.equal(r.warning, '');
});
ok('坏 JSON 降级为旁白且留下 warning', () => {
  const r = prompts.parseBeats('她笑了一下。', [alice]);
  assert.equal(r.beats.length, 1);
  assert.equal(r.beats[0].kind, 'narration');
  assert.match(r.warning, /JSON/);
});

// 6. 角色数量不设上限（创建 / 更新 / 保存 / 提示词）
ok('剧场角色数量不设上限', () => {
  const many = [];
  for (let i = 0; i < 12; i += 1) many.push(store.savePersona({ name: '群像' + i, age: 20 + i }));
  const ids = many.map((p) => p.id);
  const sess = store.createSession({ room: 'room2', cast: ids, scene: '天台' });
  assert.equal(sess.cast.length, 12);

  const upd = store.updateSession(sess.id, { cast: [...ids, ids[0]] });
  assert.equal(upd.cast.length, 12, '去重后应保留 12 个');

  const cfg = store.saveRoom('room2', { cast: ids });
  assert.equal(cfg.cast.length, 12);

  const sys = prompts.buildScenePrompt(many, '天台', [], {}, {});
  for (const p of many) assert.ok(sys.includes(p.name), '提示词漏了 ' + p.name);

  const solo = store.createSession({ room: 'room1', cast: ids });
  assert.equal(solo.cast.length, 1, '房间一仍然只保留 1 个角色');
  const soloUpd = store.updateSession(solo.id, { cast: ids });
  assert.equal(soloUpd.cast.length, 1, '房间一更新也不能变成多人');
});

// 7. 数据只在测试目录
ok('数据只落在自己的目录', () => {
  const cfg = readFileSync(join(store.DIR, 'config.json'), 'utf8');
  assert.ok(cfg.length > 0);
  assert.ok(existsSync(join(store.DIR, 'personas', alice.id + '.json')));
});

// 7. 默认内容播种：只铺一次，删掉不复活，不碰会话/记忆
ok('默认人设/头像/表情只铺一次', () => {
  const def = join(root, 'defaults');
  mkdirSync(join(def, 'personas'), { recursive: true });
  mkdirSync(join(def, 'avatars'), { recursive: true });
  mkdirSync(join(def, 'stickers', 'per_default'), { recursive: true });
  writeFileSync(join(def, 'personas', 'per_default.json'), JSON.stringify({ id: 'per_default', name: '默认角色', age: 30 }));
  writeFileSync(join(def, 'avatars', 'av-default.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(def, 'stickers', 'per_default', 'index.json'), JSON.stringify({ items: [] }));
  writeFileSync(join(def, 'stickers', 'per_default', 's1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const first = store.seedDefaults(def);
  assert.equal(first.added.length, 3);
  assert.ok(existsSync(join(store.DIR, 'personas', 'per_default.json')));
  assert.ok(existsSync(join(store.DIR, 'avatars', 'av-default.png')));
  assert.ok(existsSync(join(store.DIR, 'stickers', 'per_default', 's1.png')));

  const second = store.seedDefaults(def);
  assert.equal(second.added.length, 0);

  rmSync(join(store.DIR, 'personas', 'per_default.json'));
  const third = store.seedDefaults(def);
  assert.equal(third.added.length, 0);
  assert.equal(existsSync(join(store.DIR, 'personas', 'per_default.json')), false);
});

// 8. 数据根必须跟随 DSH_HOME，不能写死 ~/.dsh
ok('数据根跟随 DSH_HOME', () => {
  const home = mkdtempSync(join(tmpdir(), 'firefly-home-'));
  const storeUrl = pathToFileURL(join(import.meta.dirname, '..', 'lib', 'store.js')).href;
  const r = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(storeUrl)}).then((m) => console.log(m.DIR))`], {
    env: { ...process.env, DSH_HOME: home, DSH_FIREFLY_TEST: '' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(home, 'dsh-firefly-simulator'));
  rmSync(home, { recursive: true, force: true });
});

// 9. 物理隔离闸：数据目录指到 cortex 记忆目录，必须拒绝启动
ok('数据目录指向记忆目录会拒绝启动', () => {
  const bad = join(root, 'cortex-memory', 'data');
  mkdirSync(bad, { recursive: true });
  const storeUrl = pathToFileURL(join(import.meta.dirname, '..', 'lib', 'store.js')).href;
  const r = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(storeUrl)})`], {
    env: { ...process.env, DSH_FIREFLY_TEST: '1', DSH_FIREFLY_DIR: bad },
    encoding: 'utf8',
  });
  assert.notEqual(r.status, 0, '指向 cortex-memory 时进程不应正常退出');
  assert.match(String(r.stderr), /拒绝启动/);
});

// 9. 客户端写请求必须带插件前缀（否则 POST 会打到 DSH 根路由，回 405）
ok('client 写请求带 /__firefly 前缀', () => {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(src, /const full = API \+ url;/);
  assert.match(src, /fetch\(full,/);
});

rmSync(root, { recursive: true, force: true });
console.log('全部通过：' + passed + ' 项');
