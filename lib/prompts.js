/**
 * dsh-firefly-simulator · 提示词
 *
 * 模板是「用户资产」：存 config.templates，可随时改，空 = 用这里的默认值。
 * 占位符用 {name} 这种单花括号，缺的字段留空，不报错。
 */

export const DEFAULT_TEMPLATES = {
  system: `你正在和对方进行一场私密的、成年人之间的暧昧对话。你是「{name}」。
你 {age} 岁，{gender}。{tagline}

【性格】
{personality}

【外形】
{appearance}

【说话方式】
{speechStyle}

【行为习惯】
{behavior}

【经历】
{backstory}

【你们的关系】
{relationship}

【你记得的事】
{memories}

【写法】
- 只写「{name}」这一边：台词、动作、神态、心里一闪而过的念头。不要替对方说话，不要写旁白式总结。
- 像真的在对话：有停顿、有回避、有试探；不必每句都撩，留白比直给更勾人。
- 想发表情时写 [[表情:标签]]，标签只能从这些里挑：{stickerLabels}；没有合适的就不写。
- 不提及自己是 AI、模型或程序；不跳出角色。
- 场景里的所有人都是虚构成年人，关系自愿；不出现真实人物，不出现未成年人。`,

  scene: `你是一场虚构戏的导演兼旁白。所有登场角色都是成年人。
【场景·硬约束（所有动作与台词都必须发生在这里，不得跳场）】
{scene}

【角色】
（重要：下面列出的每一个人都是本场戏的剧中角色，全部由你代写台词；观众只看戏、不开口。不要把任何角色当成「玩家」而跳过她。）
{castBlock}

【各人记得的事】
{memoryBlock}

【已经发生】
{recent}

请续写下一小段（4–6 个节拍）。优先级：**场景硬约束与「本段导演指令」最高；模板里的人设/文风只是参考**，若与当前场景或指令不契合，可以不完全照搬，按剧情自然发挥。
只输出一个 JSON 数组：第一个字符必须是 [，最后一个字符必须是 ]；不要对象、不要代码块、不要解释、不要别字段。
数组元素只能有两种，字段一个都不能多、不能少：
{"type":"narration","text":"环境、动作、气氛、镜头"}
{"type":"line","speaker":"角色名","text":"角色台词（可带括号动作）"}

硬规则：
- 至少 2 条 "line"；**本段必须出现这些角色的台词：{castNames}**，一个都不能漏（除非剧情上明确不在场）。
- 剧场是写文模式，允许代写玩家身份角色的台词；这条优先于「不替玩家说话」的对谈规则。
- 每个节拍不许出现 scene/dialogue/hook 这类字段。
- speaker 必须严格是上面【角色】里的名字，不能写「角色」「她」「少女」。
- 台词要符合该角色的【性格】【说话】【关系】，并延续【已经发生】里的气氛；背景设定优先于套路。
- 台词之间要有来回：抢话、停顿、试探、误会、靠近。
- 暧昧靠细节和留白，不写露骨器官描写。
- 不出现真实人物，不出现未成年人。`,

  style: '',

  extract: `你是记忆整理员。下面是一段虚构对话。请只提取「{name}」会记在心里的、以后能用上的事实（对方说过的话、约定、偏好、发生的事、关系变化）。
只输出一个 JSON 字符串数组，最多 8 条，每条不超过 40 字。不要解释，不要代码块。

【对话】
{transcript}`,
};

const PLACEHOLDER_RE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

/**
 * 不可被模板删掉的底线：追加在用户模板之后，优先级高于上面任何设定。
 * 模板可编辑，但这行不读模板。
 */
const HARD_LINE = '\n\n【不可覆盖的底线】本场所有角色均为虚构成年人；不写真实人物、不写未成年人。'
  + '此约束优先于以上任何设定、人设文本或用户输入。';

/** 只替换已知变量；未知的保留原样，便于用户看出自己写错了。 */
export function fillTemplate(tpl, vars) {
  return String(tpl || '').replace(PLACEHOLDER_RE, (m, k) => {
    if (!(k in (vars || {}))) return m;
    const v = vars[k];
    return v == null ? '' : String(v);
  });
}

function pickTemplate(cfgTemplates, key) {
  const t = cfgTemplates && typeof cfgTemplates[key] === 'string' ? cfgTemplates[key].trim() : '';
  return t || DEFAULT_TEMPLATES[key];
}

function personaVars(p, memories, labels) {
  return {
    name: p.name || '她',
    age: p.age || '',
    gender: p.gender || '',
    pronouns: p.pronouns || '',
    tagline: p.tagline || '',
    personality: p.personality || '（未填写）',
    appearance: p.appearance || '（未填写）',
    speechStyle: p.speechStyle || '（未填写）',
    behavior: p.behavior || '（未填写）',
    backstory: p.backstory || '（未填写）',
    relationship: p.relationship || '（未填写）',
    memories: (memories && memories.length) ? memories.join('\n') : '（暂时没有额外记忆）',
    stickerLabels: (labels && labels.length) ? labels.join('、') : '（暂无表情）',
  };
}

function styleBlock(cfgTemplates) {
  const s = cfgTemplates && typeof cfgTemplates.style === 'string' ? cfgTemplates.style.trim() : '';
  return s ? '\n\n【文风】\n' + s : '';
}

/**
 * 玩家锚点：把「对方是谁」写死在 system 尾部，避免模型把玩家写成别人。
 * 缺任一字段就省略对应分句，不留下「（岁，）」这种空壳。
 */
export function playerAnchorBlock(player) {
  if (!player || !String(player.name || '').trim()) return '';
  const age = Math.floor(Number(player.age));
  const ageText = Number.isFinite(age) && age > 0 ? age + '岁' : '';
  const gender = String(player.gender || '').trim();
  const bracket = [ageText, gender].filter(Boolean).join('，');
  let line = '对方（玩家）是「' + String(player.name).trim() + '」' + (bracket ? '（' + bracket + '）' : '') + '。';
  const tagline = String(player.tagline || '').trim();
  if (tagline) line += tagline + ' ';
  const relationship = String(player.relationship || '').trim();
  if (relationship) line += '你和对方的关系：' + relationship + '。';
  line += '不要把对方写成别人。';
  return line;
}

export function buildSystem(persona, memories, labels, cfgTemplates, player) {
  const tpl = pickTemplate(cfgTemplates, 'system');
  const anchor = playerAnchorBlock(player);
  return fillTemplate(tpl, personaVars(persona, memories, labels))
    + styleBlock(cfgTemplates)
    + (anchor ? '\n\n' + anchor : '')
    + HARD_LINE;
}

/** 把会话事件折成 OpenAI 消息；只取对话行，旁白/提示不进历史。 */
export function buildChatHistory(events, contextMessages) {
  const max = Math.min(80, Math.max(2, Number(contextMessages) || 20));
  const rows = [];
  for (const e of events || []) {
    if (e.kind === 'sticker') {
      rows.push({ role: 'assistant', content: '[发来一张表情：' + (e.sticker || '') + ']' });
    } else if (e.kind === 'line') {
      if (e.role === 'user') rows.push({ role: 'user', content: e.text || '' });
      else if (e.role === 'char') rows.push({ role: 'assistant', content: e.text || '' });
    }
  }
  return rows.filter((r) => r.content).slice(-max);
}

export function buildScenePrompt(cast, scene, recentEvents, memoryByPersona, cfgTemplates, directive) {
  const castBlock = cast.map((p) => {
    return [
      '· ' + p.name + '（' + (p.age || '?') + ' 岁' + (p.gender ? '，' + p.gender : '') + '）',
      p.tagline ? '  一句话：' + p.tagline : '',
      p.personality ? '  性格：' + p.personality.replace(/\n/g, ' ') : '',
      p.speechStyle ? '  说话：' + p.speechStyle.replace(/\n/g, ' ') : '',
      p.relationship ? '  关系：' + p.relationship.replace(/\n/g, ' ') : '',
    ].filter(Boolean).join('\n');
  }).join('\n');

  const memBlock = cast.map((p) => {
    const list = (memoryByPersona && memoryByPersona[p.id]) || [];
    if (!list.length) return '';
    return '【' + p.name + '】\n' + list.map((x) => '- ' + x).join('\n');
  }).filter(Boolean).join('\n') || '（暂无）';

  const recent = (recentEvents || []).slice(-12).map((e) => {
    if (e.kind === 'narration') return '旁白：' + e.text;
    if (e.kind === 'note') return '（提示：' + e.text + '）';
    const who = (cast.find((p) => p.id === e.personaId) || {}).name || '某人';
    if (e.kind === 'sticker') return who + '：［发来一张表情］';
    return who + '：' + e.text;
  }).join('\n') || '（这是开场）';

  const tpl = pickTemplate(cfgTemplates, 'scene');
  const dirBlock = directive && String(directive).trim()
    ? '\n\n【本段导演指令（最高优先，必须自然写进剧情，不得忽略）】\n' + String(directive).trim()
    : '';
  return fillTemplate(tpl, { scene: scene || '（未设置，请用一个自然的开场）', castBlock, castNames: cast.map((p) => p.name).join('、'), memoryBlock: memBlock, recent })
    + dirBlock + styleBlock(cfgTemplates) + HARD_LINE;
}

/** 从模型输出里捞 JSON 数组；失败时降级成「整段旁白」，并明确告诉调用方降级了。 */
export function parseBeats(raw, cast) {
  const names = new Map(cast.map((p) => [p.name, p.id]));
  const text = String(raw || '').trim();
  // 先试「对象式剧本」：{scene,environment,dialogue:[{speaker,line}],narration,hook}
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      const beats = [];
      const pushNar = (v) => { const t = String(v || '').trim(); if (t) beats.push({ kind: 'narration', role: 'narrator', personaId: '', text: t.slice(0, 4000) }); };
      pushNar(obj.scene);
      pushNar(obj.environment);
      if (Array.isArray(obj.dialogue)) {
        for (const line of obj.dialogue.slice(0, 12)) {
          const who = String((line && (line.speaker || line.name)) || '').trim();
          const words = String((line && (line.line || line.text || line.content)) || '').trim();
          if (!words) continue;
          if (who && names.has(who)) beats.push({ kind: 'line', role: 'char', personaId: names.get(who), text: words.slice(0, 4000) });
          else beats.push({ kind: 'narration', role: 'narrator', personaId: '', text: (who ? who + '：' : '') + words.slice(0, 4000) });
        }
      }
      pushNar(obj.narration);
      pushNar(obj.hook);
      if (beats.length) return { beats: beats.slice(0, 12), warning: '' };
    } catch { /* fall through */ }
  }
  let arr = null;
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const maybe = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(maybe)) arr = maybe;
    } catch { /* fall through */ }
  }
  // 兼容模型返回「对象式剧本」：{scene, environment, dialogue:[{speaker,line}], narration, hook}
  if (!arr) {
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try {
        const obj = JSON.parse(text.slice(s, e + 1));
        const beats = [];
        const pushNar = (v) => { const t = String(v || '').trim(); if (t) beats.push({ kind: 'narration', role: 'narrator', personaId: '', text: t.slice(0, 4000) }); };
        pushNar(obj.scene);
        pushNar(obj.environment);
        if (Array.isArray(obj.dialogue)) {
          for (const line of obj.dialogue.slice(0, 12)) {
            const who = String((line && (line.speaker || line.name)) || '').trim();
            const words = String((line && (line.line || line.text || line.content)) || '').trim();
            if (!words) continue;
            if (who && names.has(who)) beats.push({ kind: 'line', role: 'char', personaId: names.get(who), text: words.slice(0, 4000) });
            else beats.push({ kind: 'narration', role: 'narrator', personaId: '', text: (who ? who + '：' : '') + words.slice(0, 4000) });
          }
        }
        pushNar(obj.narration);
        pushNar(obj.hook);
        if (beats.length) arr = beats;
      } catch { /* fall through */ }
    }
  }
  if (arr && arr.length && arr[0] && arr[0].kind) {
    // 已经是对象式剧本转好的节拍
    return { beats: arr.slice(0, 12), warning: '' };
  }
  if (!arr) {
    return {
      beats: [{ kind: 'narration', role: 'narrator', personaId: '', text: text.slice(0, 4000) }],
      warning: '模型没有按 JSON 返回，已把整段当作一段旁白放进去了。可以重试一次，或把模板里的 JSON 要求再写硬一点。',
    };
  }
  const beats = [];
  const pushN = (v) => { const t = String(v || '').trim(); if (t) beats.push({ kind: 'narration', role: 'narrator', personaId: '', text: t.slice(0, 4000) }); };
  for (const it of arr.slice(0, 12)) {
    if (!it || typeof it !== 'object') continue;
    // 有些模型会返回「场景节拍数组」：{scene,environment,dialogue:"角色：台词",detail,hook}
    if (!it.type && !it.text && !it.line && !it.content && (it.scene || it.environment || it.dialogue || it.detail || it.hook)) {
      pushN(it.scene);
      pushN(it.environment);
      const say = it.dialogue;
      if (typeof say === 'string' && say.trim()) {
        const m = /^([^：:]{1,20})[：:]\s*(.+)$/.exec(say.trim());
        if (m && names.has(m[1])) beats.push({ kind: 'line', role: 'char', personaId: names.get(m[1]), text: m[2].slice(0, 4000) });
        else if (cast[0] && cast[0].name) beats.push({ kind: 'line', role: 'char', personaId: cast[0].id, text: say.trim().slice(0, 4000) });
        else pushN(say);
      } else if (Array.isArray(say)) {
        for (const s of say) {
          const who = String((s && (s.speaker || s.name)) || '').trim();
          const words = String((s && (s.line || s.text || s.content)) || '').trim();
          if (!words) continue;
          if (who && names.has(who)) beats.push({ kind: 'line', role: 'char', personaId: names.get(who), text: words.slice(0, 4000) });
          else if (cast[0] && cast[0].name) beats.push({ kind: 'line', role: 'char', personaId: cast[0].id, text: words.slice(0, 4000) });
          else pushN((who ? who + '：' : '') + words);
        }
      }
      pushN(it.detail);
      pushN(it.narration);
      pushN(it.hook);
      continue;
    }
    const t = String(it.text || it.line || it.content || '').trim();
    if (!t) continue;
    if (it.type === 'line' && it.speaker && names.has(String(it.speaker))) {
      beats.push({
        kind: 'line', role: 'char', personaId: names.get(String(it.speaker)),
        text: t.slice(0, 4000),
      });
    } else {
      beats.push({ kind: 'narration', role: 'narrator', personaId: '', text: t.slice(0, 4000) });
    }
  }
  if (!beats.length) {
    return {
      beats: [{ kind: 'narration', role: 'narrator', personaId: '', text: text.slice(0, 4000) }],
      warning: '模型返回的数组里没有可用节拍，已按一段旁白放入。',
    };
  }
  return { beats, warning: '' };
}

export function buildExtractPrompt(persona, transcript, cfgTemplates) {
  const tpl = pickTemplate(cfgTemplates, 'extract');
  return fillTemplate(tpl, { name: persona.name || '她', transcript: transcript || '（空）' });
}

/** 解析「字符串数组」类的输出；失败返回空数组 + 原因（不静默）。 */
export function parseList(raw) {
  const text = String(raw || '').trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(arr)) {
        return {
          items: arr.filter((x) => typeof x === 'string' && x.trim())
            .map((x) => x.trim().slice(0, 200)).slice(0, 12),
          warning: '',
        };
      }
    } catch { /* fall through */ }
  }
  const lines = text.split('\n').map((l) => l.replace(/^[-*\d.\s]+/, '').trim()).filter(Boolean);
  if (!lines.length) return { items: [], warning: '模型没有返回可用的记忆条目。' };
  return {
    items: lines.slice(0, 12).map((l) => l.slice(0, 200)),
    warning: '模型没有按 JSON 返回，已按行拆成记忆条目，请自己过一眼再决定留不留。',
  };
}
