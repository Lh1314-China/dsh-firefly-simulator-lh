/**
 * 世界模拟 · 一轮对话的提示词与解析
 *
 * 服务器只负责「生成」，节奏由客户端逐句放出（1–10 秒，玩家可调）。
 * 一轮输出：
 *   beats:   [{ kind:'narration'|'line', speaker?, text }]   旁白 / 角色台词
 *   options: [{ text }]                                    2–5 个，客户端永远会补一个「自定义」
 */
import { callChat } from './llm.js'
import { getSettings } from './combat.js'

const MAX_BEATS = 24

/** 世界或副本任一是「战斗」难度，才接受模型给的遭遇。 */
export function isBattleDifficulty(world, sub) {
  const wd = String((world && world.difficulty) || '')
  const sd = String((sub && sub.difficulty) || '')
  return wd === '战斗' || sd === '战斗'
}

/** 崩溃人设模板：取第一个 builtin；内容为空时给明确占位，不装作有人设。 */
function collapseTemplate() {
  try {
    const s = getSettings()
    const t = (s.templates || []).find((x) => x.builtin)
    if (!t) return '（模板未填写）'
    const text = [t.persona, t.language, t.actions]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join('\n')
    return text || '（模板未填写）'
  } catch {
    return '（模板未填写）'
  }
}

function formatBattleStats(stats, personas) {
  if (!stats) return ''
  const nameOf = (pid) => {
    const p = (personas || []).find((x) => x.id === pid)
    return p ? p.name : String(pid || '角色')
  }
  const player = stats.player || {}
  const lines = [`- 开拓者：HP ${Number(player.hp) || 0}/${Number(player.maxHp) || 100}${Number(player.hp) <= 0 ? '（已倒下）' : ''}`]
  for (const c of stats.chars || []) {
    const flags = []
    if (c.dead) flags.push('死亡')
    if (c.broken) flags.push('崩溃')
    if (c.trustBroken) flags.push('信任破裂')
    lines.push(`- ${nameOf(c.personaId)}：HP ${Number(c.hp) || 0}/${Number(c.maxHp) || 100}，SMA ${Number(c.sma) || 0}/${Number(c.maxSma) || 100}，信任 ${Number(c.trust) || 0}，阵营 ${Number(c.faction) || 0}${flags.length ? '（' + flags.join('、') + '）' : ''}`)
  }
  return '当前副本战斗数值（HP/SMA/信任/阵营，叙事必须与之一致）：\n' + lines.join('\n')
}

function cleanEncounter(raw) {
  if (!raw || typeof raw !== 'object') return null
  const enemies = (Array.isArray(raw.enemies) ? raw.enemies : []).slice(0, 12).map((e, i) => ({
    name: String((e && e.name) || '').trim().slice(0, 40) || ('敌人 ' + (i + 1)),
    hp: Math.max(1, Math.min(9999, Number(e && e.hp) || 40)),
    atk: Math.max(1, Math.min(999, Number(e && e.atk) || 12)),
    def: Math.max(0, Math.min(999, Number(e && e.def) || 4)),
  }))
  if (!enemies.length) return null
  return { enemies, reason: String(raw.reason || '').trim().slice(0, 120) }
}

export function buildTurnPrompt(input) {
  const world = input.world || {}
  const sub = input.subworld || {}
  const personas = input.personas || []
  const player = (input.player && typeof input.player === 'object')
    ? input.player
    : (personas.find((p) => p.id === input.playerPersonaId) || null)
  const cast = (world.characters || [])
    .map((c) => personas.find((p) => p.id === c.personaId))
    .filter(Boolean)
  const auto = input.mode === 'auto'
  const battle = isBattleDifficulty(world, sub)
  const stats = battle ? (input.stats || null) : null
  const statsByPersona = new Map(((stats && stats.chars) || []).map((c) => [String(c.personaId), c]))
  const collapsedPersona = battle ? collapseTemplate() : ''

  const sys = [
    '你是一个中文互动小说引擎「流萤模拟器」的叙事者。',
    '你在一个虚构的科幻世界里，为「流萤」与「开拓者」（玩家）推进开拓征程。',
    '',
    '规则：',
    '1. 输出必须是一段严格 JSON，不要 Markdown 代码块，不要多余解释：',
    '   {"beats":[{"kind":"narration","text":"…"},{"kind":"line","speaker":"流萤","text":"…"}],"options":[{"text":"…"}],"event":"…"}',
    '2. beats 是这一轮发生的旁白与台词，按发生顺序排列，8–20 条；旁白克制、具体，台词符合人设。',
    '3. 有邀请角色在场时，让他们自然开口；不要所有角色每轮都说话。',
    '4. options 是 2–5 个「玩家此刻可以做的事」，每个 ≤ 30 字，必须有分歧；不要写「自定义」选项，客户端会自动补。',
    '5. 剧情要尊重世界的基调、副本目的与难度；玩家输入会改变剧情，不要强行拉回原剧本。',
    '6. 不写露骨性内容；角色均为虚构成年人。',
    '7. 另给一个 "deviation"：0–1 的小数，表示当前剧情相对原剧本的偏离程度（0=完全贴合，1=完全变成另一个故事）。',
    auto
      ? [
        '7. 【自动档】这一轮由你代管开拓者：开拓者会自己判断、说话、行动，你要按他的人设写他的台词与选择。',
        '8. 这一轮请覆盖约 2–3 个回合的剧情，结尾让世界抛出一个「事件」（突发变化/发现/冲突），写进 event 字段，一句话，≤ 60 字。',
        '9. 自动档的 options 可以为空数组。',
      ].join('\n')
      : '7. 手动档：只写旁白与在场角色的台词，不替开拓者做决定；开拓者的行动由玩家输入给出。',
    battle
      ? '【战斗难度】如果这一轮剧情该打起来了，在 JSON 里额外输出 "encounter":{"enemies":[{"name":"…","hp":40,"atk":12,"def":4}],"reason":"一句话"}；没有遭遇就不要输出 encounter 字段。敌人 1–6 个，数值按难度给，encounter 只是宣告开战，不替玩家掷骰。'
      : '',
  ].filter(Boolean).join('\n')

  const parts = [
    `世界：${world.name || '未命名世界'}（难度：${world.difficulty || '标准'}）`,
    world.worldview ? `世界观：\n${world.worldview}` : '',
    sub.name ? `当前副本：${sub.name}（${sub.difficulty || '标准'}）` : '',
    sub.goal ? `副本目的：${sub.goal}` : '',
    sub.plot ? `剧情要求：\n${sub.plot}` : '',
    (sub.map || []).length ? '副本地图节点：' + sub.map.map((n) => n.name + (n.note ? `（${n.note}）` : '')).join(' → ') : '',
    battle ? formatBattleStats(stats, personas) : '',
    cast.length
      ? '在场角色：\n' + cast.map((p) => {
        const st = statsByPersona.get(String(p.id))
        const collapsed = !!(st && (Number(st.sma) <= 0 || st.broken))
        const adultLocked = p.adult === true && input.adultUnlock !== true
        // 生产人设（store）用 personality/appearance/speechStyle/behavior；旧数据可能用 persona/desc/prompt
        const profile = [p.tagline, p.personality, p.appearance, p.speechStyle, p.behavior, p.backstory].filter(Boolean).join('；')
        const normal = adultLocked
          ? '（成人向人设：需在「设置」里开启 18+ 成人模式后才会注入完整设定）'
          : String(profile || p.persona || p.desc || p.prompt || '').slice(0, 300)
        return `- ${p.name}：${collapsed ? collapsedPersona : (normal || '（未填写性格）')}`
      }).join('\n')
      : '在场角色：只有流萤与开拓者。',
    player ? (() => {
      const adultLocked = player.adult === true && input.adultUnlock !== true
      return [
        `玩家（开拓者）人设：${player.name || '未命名'}`,
        adultLocked
          ? '（成人向人设：需在「设置」里开启 18+ 成人模式后才会注入完整设定）'
          : (player.relationship ? `与在场角色的关系：${String(player.relationship).slice(0, 300)}` : ''),
        adultLocked
          ? ''
          : ((player.personality || player.tagline || player.persona || player.desc || player.prompt)
            ? `一句话：${String(player.personality || player.tagline || player.persona || player.desc || player.prompt).slice(0, 300)}`
            : ''),
      ].filter(Boolean).join('\n')
    })() : '',
    Array.isArray(input.history) && input.history.length
      ? '最近发生（从旧到新）：\n' + input.history.slice(-12).map((h) => `${h.kind === 'line' ? (h.speaker || '角色') + '：' : '旁白：'}${String(h.text || '').slice(0, 200)}`).join('\n')
      : '',
    input.memory && Array.isArray(input.memory.fireflyIndex) && input.memory.fireflyIndex.length
      ? '流萤还记得（跨世界的上层记忆，可引用，不要生硬复述）：\n' + input.memory.fireflyIndex.slice(-6).map((m) => '· ' + String(m.text || '').slice(0, 300)).join('\n')
      : '',
    input.memory && Array.isArray(input.memory.worldRecent) && input.memory.worldRecent.length
      ? '这个世界最近的经历：\n' + input.memory.worldRecent.slice(-8).map((m) => (m.kind === 'line' ? (m.speaker || '角色') + '：' : '旁白：') + String(m.text || '').slice(0, 160)).join('\n')
      : '',
    input.memory && Array.isArray(input.memory.subRecent) && input.memory.subRecent.length
      ? '当前副本最近的经历：\n' + input.memory.subRecent.slice(-6).map((m) => (m.kind === 'line' ? (m.speaker || '角色') + '：' : '旁白：') + String(m.text || '').slice(0, 140)).join('\n')
      : '',
    input.memory && input.memory.firefly
      ? [
        '流萤现在的状态（要写得像同一个人）：',
        input.memory.firefly.personality ? `性格：${String(input.memory.firefly.personality).slice(0, 300)}` : '',
        input.memory.firefly.selfCognition ? `自我认知：${String(input.memory.firefly.selfCognition).slice(0, 300)}` : '',
        Array.isArray(input.memory.firefly.attachment) && input.memory.firefly.attachment.length
          ? '情感依赖：' + input.memory.firefly.attachment.slice(-6).map((a) => `${a.name}(${a.score}${a.note ? '，' + a.note : ''})`).join('；')
          : '',
        input.memory.firefly.drives
          ? `驱动力：幸福 ${input.memory.firefly.drives.happiness} / 探索 ${input.memory.firefly.drives.exploration} / 求知 ${input.memory.firefly.drives.curiosity} / 色情 ${input.memory.firefly.drives.erotic} / 战斗 ${input.memory.firefly.drives.combat}`
          : '',
        input.memory.firefly.emotions ? `情绪：${input.memory.firefly.emotions.mood || '安静'}（心情 ${input.memory.firefly.emotions.valence}，唤醒 ${input.memory.firefly.emotions.arousal}）` : '',
        input.memory.firefly.hormones ? `激素：多巴胺 ${input.memory.firefly.hormones.dopamine} / 催产素 ${input.memory.firefly.hormones.oxytocin} / 皮质醇 ${input.memory.firefly.hormones.cortisol} / 肾上腺素 ${input.memory.firefly.hormones.adrenaline}` : '',
      ].filter(Boolean).join('\n')
      : '',
    input.memory && Array.isArray(input.memory.characters) && input.memory.characters.length
      ? '在场角色各自记得的（每个角色只按自己的记忆说话，别混用）：\n' + input.memory.characters.map((c) => {
        const sums = (c.summaries || []).slice(-2).map((s) => String(s.text || '').slice(0, 200))
        const rows = (c.rows || []).slice(-3).map((r) => String(r.text || '').slice(0, 100))
        return `· ${c.name}：${sums.length ? '小传：' + sums.join(' / ') : ''}${rows.length ? (sums.length ? '；' : '') + '最近：' + rows.join(' / ') : ''}`
      }).join('\n')
      : '',
    input.memory && input.memory.worldline && Array.isArray(input.memory.worldline.requirements) && input.memory.worldline.requirements.length
      ? '世界线已经改过，当前必须遵守的新要求：\n' + input.memory.worldline.requirements.slice(-2).map((r) => '· ' + String(r).slice(0, 300)).join('\n')
      : '',
    Array.isArray(input.material) && input.material.length
      ? '联网素材（只当灵感，不要照抄，也不要提「搜索」这件事）：\n' + input.material.slice(0, 5).map((m, i) => `${i + 1}. ${String(m.title || '').slice(0, 80)}：${String(m.snippet || '').slice(0, 300)}`).join('\n')
      : '',
    input.playerText ? `玩家这一轮的行动/发言：${input.playerText}` : '玩家没有输入，请让剧情自然推进一小段，并给出可选项。',
    input.directive ? `玩家（导演）此刻插话/要求（必须在本轮自然体现，不要直接复述这句话）：${String(input.directive).slice(0, 500)}` : '',
    '请输出这一轮的 JSON：',
  ].filter(Boolean)
  return [
    { role: 'system', content: sys },
    { role: 'user', content: parts.join('\n\n') },
  ]
}

/** 解析模型输出；失败时抛出可读错误，不静默返回空。遭遇只在战斗难度下接受。 */
export function parseTurn(raw, world, sub) {
  let text = String(raw || '').trim()
  if (!text) throw new Error('模型没有返回内容')
  // 容忍 ```json 包裹
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) text = fence[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON')
  let data
  try { data = JSON.parse(text.slice(start, end + 1)) } catch (e) { throw new Error('模型返回的 JSON 解析失败：' + e.message) }

  const beats = []
  for (const b of Array.isArray(data.beats) ? data.beats : []) {
    const t = String((b && b.text) || '').trim()
    if (!t) continue
    const kind = b.kind === 'line' ? 'line' : 'narration'
    const speaker = kind === 'line' ? String(b.speaker || '').trim().slice(0, 40) : ''
    beats.push({ kind, speaker, text: t.slice(0, 2000) })
    if (beats.length >= MAX_BEATS) break
  }
  const options = []
  for (const o of Array.isArray(data.options) ? data.options : []) {
    const t = (typeof o === 'string' ? o : o && o.text) ? String(o.text ?? o).trim() : ''
    if (!t || t === '自定义') continue
    options.push({ text: t.slice(0, 80) })
    if (options.length >= 5) break
  }
  if (beats.length === 0) throw new Error('模型这一轮没有给出旁白或台词')
  const event = String(data.event || '').trim().slice(0, 120)
  const dv = Number(data.deviation)
  const deviation = Number.isFinite(dv) ? Math.max(0, Math.min(1, dv)) : null
  const encounter = isBattleDifficulty(world, sub) ? cleanEncounter(data.encounter) : null
  return { beats, options, event, deviation, encounter }
}

/** 没接 API 时的演示轮：只用于调 UI 节奏，不冒充模型输出。 */
export function demoTurn(world, sub) {
  const name = (world && world.name) || '这个世界'
  const goal = (sub && sub.goal) || '四处看看'
  return {
    demo: true,
    event: '风雪骤然压低，远处亮起一盏不该存在的灯。',
    beats: [
      { kind: 'narration', speaker: '', text: `（演示模式：还没有接入 API。下面这些是固定台词，用来调「每秒一句」的节奏。）` },
      { kind: 'narration', speaker: '', text: `${name}的风从远处压过来，像有人在很低的云层里翻书。` },
      { kind: 'line', speaker: '流萤', text: '这里的重力不太对……你脚下的雪，落下去会先停一停。' },
      { kind: 'line', speaker: '开拓者', text: '你怕吗？' },
      { kind: 'line', speaker: '流萤', text: '怕。但你在的话，我可以先不怕三秒。' },
      { kind: 'narration', speaker: '', text: `远处传来一声闷响。你们的副本目标还悬在头顶：${goal}。` },
      { kind: 'narration', speaker: '', text: '脚下的雪地裂开一道细缝，有蓝色的光从缝里透上来。' },
    ],
    options: [
      { text: '俯身查看那道蓝光' },
      { text: '先拉住流萤，退到坡后' },
      { text: '沿着裂缝继续走，看看它通向哪里' },
    ],
  }
}

/** 真正调用模型；没有 key 时抛错，由路由决定是否降级成演示。 */
export async function runTurn(input, cfg) {
  const messages = buildTurnPrompt(input)
  const raw = await callChat(messages, cfg, { temperature: 0.9 })
  return parseTurn(raw, input.world, input.subworld)
}

/** 副本结算摘要：有 key 时用模型压成 120 字，没 key 由调用方退回抽取式。 */
export async function summarizeMemory(text, cfg) {
  const messages = [
    {
      role: 'system',
      content: '你是一个记忆压缩器。把下面这段经历压成一条 120 字以内的第一人称记忆，保留关键人物、地点、后果；不写分析、不加标题。只输出记忆正文。',
    },
    { role: 'user', content: String(text || '').slice(0, 4000) },
  ]
  const raw = await callChat(messages, cfg, { temperature: 0.3 })
  return String(raw || '').trim().slice(0, 400)
}

/** 模型写剧本大纲：玩家填需求，模型结合世界/副本写分幕大纲。没 key 时抛错。 */
export async function runScript(input, cfg) {
  const world = input.world || {}
  const sub = input.subworld || {}
  const messages = [
    {
      role: 'system',
      content: '你是互动小说编剧。根据世界设定与副本要求，写一份 200–400 字的分幕剧本大纲：开场、2–3 个冲突节点、可能的结局方向；只输出大纲正文，不写露骨内容。',
    },
    {
      role: 'user',
      content: [
        `世界：${world.name || '未命名'}（难度 ${world.difficulty || '标准'}）`,
        world.worldview ? `世界观：${String(world.worldview).slice(0, 1500)}` : '',
        sub.name ? `副本：${sub.name}（${sub.difficulty || '标准'}）` : '',
        sub.goal ? `副本目的：${sub.goal}` : '',
        sub.map && sub.map.length ? '地图节点：' + sub.map.map((n) => n.name).join(' → ') : '',
        input.requirement ? `玩家的剧情需求：${String(input.requirement).slice(0, 800)}` : '',
        '请写剧本大纲：',
      ].filter(Boolean).join('\n\n'),
    },
  ]
  const raw = await callChat(messages, cfg, { temperature: 0.8 })
  return String(raw || '').trim().slice(0, 3000)
}
