/**
 * SillyTavern 角色卡（V1/V2/V3）与流萤人设互转。
 *
 * 载体：
 *   - JSON 卡：根对象直接是卡数据（V2/V3 有 spec/spec_version/data 包装）
 *   - PNG 卡：tEXt chunk，keyword "chara"（V2）；V3 同时有 "ccv3"（优先）
 * 导出：把卡 JSON 写进 PNG 的 tEXt chunk（chara + ccv3），返回新的 PNG Buffer。
 *
 * 全部为纯函数，不依赖 DSH / 插件运行时；测试直接喂 Buffer。
 */
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'latin1')
  const body = Buffer.concat([typeBuf, data])
  const out = Buffer.alloc(8 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  typeBuf.copy(out, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}

function textChunk(keyword, text) {
  return chunk('tEXt', Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]))
}

/** 遍历 PNG chunk（校验 CRC、要求 IEND、限制 chunk 数；坏文件抛错）。 */
export function readPngChunks(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('不是 PNG 文件')
  }
  const out = []
  let off = 8
  let sawIend = false
  while (off + 12 <= buf.length) {
    if (out.length >= 10000) throw new Error('PNG chunk 数量异常（超过 10000）')
    const len = buf.readUInt32BE(off)
    if (off + 12 + len > buf.length) throw new Error('PNG chunk 长度非法')
    const type = buf.subarray(off + 4, off + 8).toString('latin1')
    const data = buf.subarray(off + 8, off + 8 + len)
    const stored = buf.readUInt32BE(off + 8 + len)
    const expect = crc32(Buffer.concat([Buffer.from(type, 'latin1'), data]))
    if (stored !== expect) throw new Error('PNG chunk CRC 校验失败（' + type + '）')
    out.push({ type, data })
    off += 12 + len
    if (type === 'IEND') { sawIend = true; break }
  }
  if (!sawIend) throw new Error('PNG 缺少 IEND')
  return out
}

function readTextChunks(buf) {
  const map = new Map()
  for (const c of readPngChunks(buf)) {
    if (c.type === 'tEXt') {
      const zero = c.data.indexOf(0)
      if (zero < 0) continue
      const key = c.data.subarray(0, zero).toString('latin1')
      const val = c.data.subarray(zero + 1).toString('latin1')
      if (!map.has(key)) map.set(key, val)
    } else if (c.type === 'iTXt') {
      // keyword\0 compressionFlag(1) compressionMethod(1) language\0 translatedKeyword\0 text
      const z1 = c.data.indexOf(0)
      if (z1 < 0 || c.data.length < z1 + 3) continue
      const key = c.data.subarray(0, z1).toString('latin1')
      const compFlag = c.data[z1 + 1]
      if (compFlag !== 0) continue // 压缩的 iTXt 暂不读
      let rest = c.data.subarray(z1 + 3)
      const z2 = rest.indexOf(0)
      if (z2 >= 0) rest = rest.subarray(z2 + 1)
      const z3 = rest.indexOf(0)
      if (z3 >= 0) rest = rest.subarray(z3 + 1)
      if (!map.has(key)) map.set(key, rest.toString('latin1'))
    }
  }
  return map
}

function decodeCardText(text) {
  const raw = Buffer.from(String(text || ''), 'base64').toString('utf8')
  return JSON.parse(raw)
}

/** 从 Buffer（JSON 或 PNG）读卡；返回 { card, source }。 */
export function readCard(buf) {
  if (!Buffer.isBuffer(buf)) throw new Error('读卡失败：不是 Buffer')
  if (buf.subarray(0, 8).equals(PNG_SIG)) {
    const texts = readTextChunks(buf)
    const v3 = texts.get('ccv3')
    const v2 = texts.get('chara')
    if (v3) return { card: normalizeCard(decodeCardText(v3)), source: 'png-v3' }
    if (v2) return { card: normalizeCard(decodeCardText(v2)), source: 'png-v2' }
    throw new Error('PNG 里没有角色卡（缺少 chara/ccv3 chunk）')
  }
  const text = buf.toString('utf8').trim().replace(/^\uFEFF/, '')
  if (!text.startsWith('{')) throw new Error('不是角色卡 JSON')
  return { card: normalizeCard(JSON.parse(text)), source: 'json' }
}

/** V1/V2/V3 -> 统一形状。 */
export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('角色卡不是对象')
  const data = (raw.data && typeof raw.data === 'object') ? raw.data : raw
  const ext = (data.extensions && typeof data.extensions === 'object') ? data.extensions : {}
  const tags = Array.isArray(data.tags) ? data.tags.map(String).slice(0, 50) : []
  const isAdult = !!(ext.is_adult === true
    || tags.some((t) => /nsfw|r-?18|adult|成人/i.test(t)))
  return {
    spec: typeof raw.spec === 'string' ? raw.spec : 'chara_card_v2',
    spec_version: typeof raw.spec_version === 'string' ? raw.spec_version : '2.0',
    name: String(data.name || '').trim().slice(0, 120),
    description: String(data.description || '').slice(0, 8000),
    personality: String(data.personality || '').slice(0, 8000),
    scenario: String(data.scenario || '').slice(0, 4000),
    first_mes: String(data.first_mes || '').slice(0, 4000),
    mes_example: String(data.mes_example || '').slice(0, 8000),
    creator_notes: String(data.creator_notes || '').slice(0, 4000),
    system_prompt: String(data.system_prompt || '').slice(0, 4000),
    post_history_instructions: String(data.post_history_instructions || '').slice(0, 4000),
    tags,
    creator: String(data.creator || '').slice(0, 120),
    character_version: String(data.character_version || '').slice(0, 60),
    character_book: (data.character_book && typeof data.character_book === 'object') ? data.character_book : null,
    extensions: ext,
    is_adult: isAdult,
  }
}

/** 卡 -> 人设草稿（不落盘；age 默认 18 需用户确认）。 */
export function cardToPersona(card) {
  const notes = [card.creator_notes, card.system_prompt, card.post_history_instructions]
    .filter(Boolean).join('\n\n').slice(0, 8000)
  return {
    name: card.name || '未命名角色',
    age: Number(card.extensions && card.extensions.age) || 18,
    gender: String((card.extensions && card.extensions.gender) || ''),
    pronouns: '',
    tagline: card.scenario || card.first_mes.slice(0, 110),
    personality: card.personality,
    appearance: card.description,
    speechStyle: '',
    behavior: card.mes_example,
    backstory: '',
    relationship: '',
    notes,
    adult: card.is_adult,
  }
}

/** 人设 -> V2 卡数据（导出用）。 */
export function personaToCard(persona, extra = {}) {
  const p = persona || {}
  const description = [p.appearance, p.backstory].filter(Boolean).join('\n\n')
  const tags = []
  if (p.adult) tags.push('NSFW')
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: String(p.name || '').slice(0, 120),
      description: description.slice(0, 8000),
      personality: String(p.personality || '').slice(0, 8000),
      scenario: String(p.tagline || '').slice(0, 4000),
      first_mes: String(p.tagline || '').slice(0, 4000),
      mes_example: String(p.behavior || '').slice(0, 8000),
      creator_notes: String(p.notes || '').slice(0, 4000),
      system_prompt: '',
      post_history_instructions: '',
      tags,
      creator: 'firefly-simulator',
      character_version: String(extra.version || '0.10.0'),
      extensions: {
        ...(Number(p.age) >= 18 ? { age: Number(p.age) } : {}),
        ...(p.gender ? { gender: p.gender } : {}),
        ...(p.adult ? { is_adult: true } : {}),
        relationship: p.relationship || '',
        speechStyle: p.speechStyle || '',
        source: 'dsh-firefly-simulator',
      },
      character_book: extra.character_book || null,
    },
  }
}

function textKeyOf(c) {
  if (c.type !== 'tEXt' && c.type !== 'iTXt' && c.type !== 'zTXt') return ''
  const zero = c.data.indexOf(0)
  if (zero < 0) return ''
  return c.data.subarray(0, zero).toString('latin1')
}

/** 把卡写进 PNG（chara + ccv3），返回新 Buffer；原 chunk 保序，只替换这两个 tEXt/iTXt/zTXt。 */
export function writeCardToPng(pngBuf, card, options = {}) {
  const chunks = readPngChunks(pngBuf)
  const v2 = JSON.stringify(card)
  const v3 = JSON.stringify({
    ...card,
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: { ...(card.data || card) },
  })
  const keep = chunks.filter((c) => {
    const key = textKeyOf(c)
    return key !== 'chara' && key !== 'ccv3'
  })
  const out = [Buffer.from(PNG_SIG)]
  let inserted = false
  for (const c of keep) {
    out.push(rebuildChunk(c))
    if (!inserted && c.type === 'IHDR') {
      out.push(textChunk('chara', Buffer.from(v2, 'utf8').toString('base64')))
      if (options.v3 !== false) out.push(textChunk('ccv3', Buffer.from(v3, 'utf8').toString('base64')))
      inserted = true
    }
  }
  if (!inserted) throw new Error('PNG 缺少 IHDR')
  return Buffer.concat(out)
}

function rebuildChunk(c) { return chunk(c.type, c.data) }
