/**
 * dsh-firefly-simulator · LLM 适配层
 *
 * 只依赖 Node 内置 fetch（Node 22+），只讲 OpenAI 兼容协议。
 * 不记录、不回显 API Key；错误只带状态码和一小段响应正文。
 */

function joinUrl(base, path) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!b) throw new Error('接口地址为空。');
  return b + path;
}

function sanitize(s) {
  return String(s || '')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer ***')
    .replace(/\s+/g, ' ')
    .slice(0, 300);
}

function pickContent(msg) {
  if (!msg) return '';
  const c = msg.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map((p) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : ''))).join('');
  }
  return '';
}

/**
 * @param {Array<{role:string,content:string}>} messages
 * @param {object} cfg  {baseURL, apiKey, model, temperature, maxTokens, timeoutMs}
 * @param {object} [over] {temperature, maxTokens, systemSuffix}
 */
export async function callChat(messages, cfg, over) {
  const o = over || {};
  const key = String(cfg.apiKey || '');
  if (!key) throw new Error('还没有配置接入：去「接入」页填 API Key（或填环境变量名）。');
  const timeoutMs = Math.min(600000, Math.max(5000, Number(cfg.timeoutMs) || 120000));
  const url = joinUrl(cfg.baseURL, '/chat/completions');
  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch { /* ignore */ } }, timeoutMs);
  const body = {
    model: cfg.model,
    messages,
    temperature: Math.min(2, Math.max(0, Number(o.temperature ?? cfg.temperature) || 0.9)),
    max_tokens: Math.min(8000, Math.max(64, Number(o.maxTokens ?? cfg.maxTokens) || 900)),
    stream: false,
  };
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key,
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e && (e.name === 'AbortError' || /aborted/i.test(String(e.message || '')))) {
      throw new Error('请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）。可以调大超时或换更快的模型。');
    }
    throw new Error('连不上接口：' + sanitize(e && e.message ? e.message : e));
  }
  try {
    const text = await res.text();
    if (!res.ok) {
      throw new Error('接口返回 ' + res.status + '：' + sanitize(text));
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error('接口返回的不是 JSON：' + sanitize(text));
    }
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    const content = pickContent(msg).trim();
    if (!content) throw new Error('模型没有返回正文（choices 为空或 content 为空）。');
    return content;
  } finally {
    clearTimeout(timer);
  }
}

export async function testConnection(cfg) {
  const reply = await callChat(
    [{ role: 'user', content: '只回复两个字：在的。' }],
    cfg,
    { temperature: 0, maxTokens: 16 },
  );
  return reply.slice(0, 80);
}
