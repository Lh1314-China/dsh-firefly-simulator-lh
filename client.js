/**
 * dsh-firefly-simulator · Client 半边
 *
 * 挂载：sidebar.panellist（左侧栏图标）+ main（主页面）
 * 约定：这个文件不是 ESM，走 window.__ModuleLoader__.load({ id, factory })
 */
window.__ModuleLoader__.load({
  id: 'dsh-firefly-simulator',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } = React;
    const useIsoLayoutEffect = useLayoutEffect || useEffect;

    const ID = 'firefly';
    const API = '/__firefly';
    let CSRF = '';

    // ── 基础 ────────────────────────────────────────────────────────
    const jget = async (url) => {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        const data = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }));
        if (!res.ok && !data.error) data.error = 'HTTP ' + res.status;
        return data;
      } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
    };

    // 录音转 WAV（16-bit PCM）与 base64：给 DSH 原生 speechToText 用，避免依赖浏览器识别。
    function encodeWav(samples, sampleRate) {
      const n = samples.length
      const buf = new ArrayBuffer(44 + n * 2)
      const v = new DataView(buf)
      const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)) }
      str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE')
      str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
      v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
      str(36, 'data'); v.setUint32(40, n * 2, true)
      for (let i = 0; i < n; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]))
        v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
      }
      return new Uint8Array(buf)
    }
    function bytesToBase64(bytes) {
      let out = ''
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
      }
      return btoa(out)
    }
    // DSH 的 SenseVoice 只吃 16kHz 单声道；设备采样率（44.1/48k）先重采样再封装。
    function resampleTo16k(samples, rate) {
      if (!samples || !samples.length || rate === 16000) return samples
      const ratio = rate / 16000
      const n = Math.max(1, Math.floor(samples.length / ratio))
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const pos = i * ratio
        const i0 = Math.floor(pos)
        const i1 = Math.min(samples.length - 1, i0 + 1)
        const t = pos - i0
        out[i] = samples[i0] * (1 - t) + samples[i1] * t
      }
      return out
    }

    const api = async (method, url, body) => {
      const full = API + url;
      try {
        const headers = {};
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (CSRF) headers['x-firefly-csrf'] = CSRF;
        const res = await fetch(full, {
          method, headers, cache: 'no-store',
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status + ' · ' + method + ' ' + full }));
        if (data && typeof data === 'object') data.status = res.status;
        if (!res.ok && !data.error) data.error = 'HTTP ' + res.status + ' · ' + method + ' ' + full;
        return data;
      } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) + ' · ' + method + ' ' + full }; }
    };

    const uploadImage = async (kind, file, pid, label) => {
      try {
        const headers = { 'x-firefly-csrf': CSRF, 'x-firefly-filename': encodeURIComponent(file.name) };
        if (label) headers['x-firefly-label'] = encodeURIComponent(label);
        const q = '/upload?p=' + kind + (pid ? '&pid=' + encodeURIComponent(pid) : '');
        const res = await fetch(API + q, { method: 'POST', headers, body: file });
        return await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }));
      } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
    };

    const assetUrl = (p, name, pid) => API + '/media?p=' + p + '&name=' + encodeURIComponent(name) + (pid ? '&pid=' + encodeURIComponent(pid) : '');

    // 全插件统一「夜色玻璃」调：星空底 + 半透明面板 + 浅色字。
    // 不再跟随宿主明暗主题，这样每个页签看起来都是同一间夜里的屋子。
    const T = {
      bg: '#0b1020',
      l1: 'rgba(13,18,32,0.58)',
      l2: 'rgba(255,255,255,0.07)',
      overlay: 'rgba(5,8,16,0.55)',
      b1: 'rgba(255,255,255,0.12)',
      b2: 'rgba(255,255,255,0.18)',
      text: '#eef2ff',
      muted: 'rgba(232,238,255,0.62)',
      brand: '#5b7cfa',
      danger: '#ff7b7b',
      idle: 'rgba(232,238,255,0.45)',
    };

    const input = {
      width: '100%', boxSizing: 'border-box', background: T.l2, color: T.text,
      border: '1px solid ' + T.b1, borderRadius: 8, padding: '8px 10px',
      fontSize: 13, outline: 'none', fontFamily: 'inherit', colorScheme: 'dark',
    };
    const btn = (primary) => ({
      border: '1px solid ' + (primary ? T.brand : T.b1),
      background: primary ? T.brand : 'rgba(255,255,255,0.08)',
      color: primary ? '#fff' : T.text,
      borderRadius: 8, padding: '7px 14px', fontSize: 13, cursor: 'pointer',
      fontFamily: 'inherit', whiteSpace: 'nowrap',
    });
    const card = {
      background: T.l1, border: '1px solid ' + T.b1, borderRadius: 12, padding: 14,
      color: T.text,
      backdropFilter: 'blur(9px) saturate(1.08)',
      WebkitBackdropFilter: 'blur(9px) saturate(1.08)',
      boxShadow: '0 16px 44px rgba(0,0,0,0.28), 0 0 0 1px rgba(255,255,255,0.03) inset',
    };
    const label = { fontSize: 12, color: T.muted, marginBottom: 4, display: 'block' };
    const row = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };

    const fmtTime = (t) => {
      if (!t) return '';
      const d = new Date(t);
      const now = new Date();
      const same = d.toDateString() === now.toDateString();
      return same
        ? d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    };
    const fmtBytes = (n) => {
      if (!n) return '';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
      return (n / 1024 / 1024).toFixed(1) + ' MB';
    };
    const byId = (list) => {
      const m = new Map();
      for (const x of list || []) m.set(x.id, x);
      return m;
    };

    function Icon() {
      return h('img', {
        src: API + '/icon.png', alt: '流萤', width: 22, height: 22,
        style: { width: 22, height: 22, borderRadius: 7, objectFit: 'cover', display: 'block' },
      });
    }

    function Btn({ children, onClick, primary, small, disabled, title, style }) {
      return h('button', {
        type: 'button', title, disabled, onClick,
        style: { ...btn(primary), ...(small ? { padding: '4px 10px', fontSize: 12 } : {}), ...(disabled ? { opacity: 0.5, cursor: 'default' } : {}), ...(style || {}) },
      }, children);
    }

    function Field({ label: lab, children, hint }) {
      return h('div', { style: { marginBottom: 10 } },
        h('div', { style: label }, lab),
        children,
        hint ? h('div', { style: { fontSize: 11, color: T.muted, marginTop: 4, lineHeight: 1.5 } }, hint) : null);
    }

    function Avatar({ persona, size }) {
      const s = size || 36;
      const src = persona && persona.avatar ? assetUrl('avatar', persona.avatar) : '';
      return h('div', {
        style: {
          width: s, height: s, borderRadius: '50%', overflow: 'hidden',
          background: T.l2, border: '1px solid ' + T.b1, flex: '0 0 auto',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontSize: Math.round(s * 0.4), color: T.muted, userSelect: 'none',
        },
      }, src
        ? h('img', { src, alt: '', style: { width: '100%', height: '100%', objectFit: 'cover' } })
        : (persona ? String(persona.name || '？').slice(0, 1) : '？'));
    }

    function Empty({ title, hint, action, light }) {
      const titleColor = light ? '#f1f4ff' : T.text;
      const hintColor = light ? 'rgba(232,238,255,0.62)' : T.muted;
      return h('div', { style: { padding: '40px 20px', textAlign: 'center', color: hintColor } },
        h('div', { style: { fontSize: 15, color: titleColor, marginBottom: 6, textShadow: '0 1px 10px rgba(0,0,0,0.55)' } }, title || '这里还是空的'),
        hint ? h('div', { style: { fontSize: 12, lineHeight: 1.7, marginBottom: 12, textShadow: '0 1px 8px rgba(0,0,0,0.5)' } }, hint) : null,
        action || null);
    }

    // 把 [[表情:标签]] 换成图；没有对应图就安静去掉标记。
    function renderRich(text, stickers, pid) {
      const src = String(text || '');
      const parts = src.split(/(\[\[表情:[^\]]{1,24}\]\])/g);
      return parts.map((p, i) => {
        const m = /^\[\[表情:(.+)\]\]$/.exec(p);
        if (!m) return p;
        const hit = (stickers || []).find((x) => x.label === m[1]);
        if (!hit) return '';
        return h('img', {
          key: 'st' + i, src: assetUrl('sticker', hit.file, pid), alt: m[1],
          style: { width: 108, maxWidth: '60%', borderRadius: 10, display: 'block', margin: '6px 0' },
        });
      });
    }

    // ── 背景 / 音乐 ────────────────────────────────────────────────
    function Wallpaper({ assets, name, full }) {
      const hit = (assets || []).find((a) => a.name === name);
      if (!hit) return null;
      const op = full ? 1 : 0.7;
      if (hit.kind === 'video') {
        return h('video', {
          key: hit.name,
          src: assetUrl('asset', hit.name), autoPlay: true, muted: true, loop: true, playsInline: true,
          style: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: op, pointerEvents: 'none' },
        });
      }
      // 用 <img> 而不是 CSS 背景：gif / 动态 webp 一样会动。
      return h('img', {
        key: hit.name,
        src: assetUrl('asset', hit.name), alt: '',
        style: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: op, pointerEvents: 'none' },
      });
    }

    function defaultWall(assets) {
      // 没选壁纸时给一张「星空/场景」的默认底：优先默认背景图，其次循环视频。
      const prefer = 'wallpaper.jpg';
      const hit = (assets || []).find((a) => a.name === prefer)
        || (assets || []).find((a) => a.name === 'loop-02.mp4')
        || (assets || []).find((a) => a.kind === 'image')
        || (assets || []).find((a) => a.kind === 'video');
      return hit ? hit.name : '';
    }

    function useBgm() {
      const audioRef = useRef(null);
      const [state, setState] = useState({ name: '', playing: false, volume: 0.5 });
      const ensure = () => {
        if (!audioRef.current) {
          let a = window.__FIREFLY_AUDIO__;
          if (!a) { a = new Audio(); a.loop = true; window.__FIREFLY_AUDIO__ = a; }
          audioRef.current = a;
        }
        return audioRef.current;
      };
      const play = useCallback((name) => {
        if (!name) return;
        const a = ensure();
        a.volume = state.volume;
        const src = assetUrl('asset', name);
        if (a.getAttribute('src') !== src) { try { a.pause(); a.src = src; a.load(); } catch { /* ignore */ } }
        const p = a.play();
        if (p && p.then) {
          p.then(() => setState((s) => ({ ...s, name, playing: true })))
            .catch(() => setState((s) => ({ ...s, name, playing: false })));
        } else setState((s) => ({ ...s, name, playing: true }));
      }, [state.volume]);
      const stop = useCallback(() => {
        try { ensure().pause(); } catch { /* ignore */ }
        setState((s) => ({ ...s, playing: false }));
      }, []);
      const setVolume = useCallback((v) => {
        const vol = Math.min(1, Math.max(0, Number(v) || 0));
        try { ensure().volume = vol; } catch { /* ignore */ }
        setState((s) => ({ ...s, volume: vol }));
      }, []);
      return { state, play, stop, setVolume };
    }

    // ── Shell ──────────────────────────────────────────────────────
    // 沉浸暗色：流萤面板可见期间覆盖 DSH 主题 token，切走/卸载立刻还原。
    // 不能只依赖 unmount：DSH 可能 keep-alive 隐藏面板，所以额外做可见性巡检，
    // 并用单例 style 避免双面板重复注入。
    const DARK_CSS = [
      'html,body{',
      'background:radial-gradient(ellipse 90% 70% at 28% 12%, #17223d 0%, #10182b 44%, #080b14 100%) !important;',
      'background-attachment:fixed !important;',
      'color-scheme:dark !important;}',
      // 不再猜 DSH 的嵌套层数：挂载时给 <html> 加类，只让 #root 透明
      'html.firefly-immersive #root{background-color:transparent !important;}',
      ':root,body{',
      '--dsw-alias-bg-base:#080b14 !important;',
      '--dsw-alias-bg-layer-1:rgba(15,22,40,0.74) !important;',
      '--dsw-alias-bg-layer-2:rgba(21,29,51,0.80) !important;',
      '--dsw-alias-bg-overlay:#151d33 !important;',
      '--dsw-alias-border-l1:rgba(150,180,255,0.14) !important;',
      '--dsw-alias-border-l2:rgba(150,180,255,0.22) !important;',
      '--dsw-alias-brand-primary:#6b9bff !important;',
      '--dsw-alias-label-primary:#e8ecf6 !important;',
      '--dsw-alias-label-secondary:rgba(232,236,246,0.72) !important;',
      '--dsw-alias-state-idle-primary:rgba(232,236,246,0.45) !important;',
      '--dsw-specific-sidebar-fill:rgba(12,18,34,0.66) !important;',
      '}',
      // DSH 的「新会话」按钮硬编码白底，不跟 token；只压这一个，不动流萤自己的按钮。
      // 中英文 aria-label 都兜一下，DSH 切语言时不至于漏。
      '#root button[aria-label="新建会话"], #root [role="button"][aria-label="新建会话"], #root button[aria-label="New chat"], #root [role="button"][aria-label="New chat"], #root button[aria-label="New session"], #root [role="button"][aria-label="New session"]{',
      'background-color:rgba(24,33,58,0.92) !important;',
      'color:#e8ecf6 !important;',
      'border-color:rgba(150,180,255,0.16) !important;',
      '}',
    ].join('');

    function applyFireflyDark() {
      try {
        document.documentElement.classList.add('firefly-immersive')
        let el = document.querySelector('style[data-firefly-immersive]');
        if (!el) {
          el = document.createElement('style');
          el.setAttribute('data-firefly-immersive', '');
          document.head.appendChild(el);
        }
        // 文本没变就别重写：给 <style> 赋同样内容也会触发一次 CSSOM 重解析
        if (el.textContent !== DARK_CSS) el.textContent = DARK_CSS;
      } catch { /* 注入失败不致命，页面照常可用 */ }
    }

    function removeFireflyDark() {
      try {
        document.documentElement.classList.remove('firefly-immersive');
        document.querySelectorAll('style[data-firefly-immersive]').forEach((el) => el.remove());
      } catch { /* ignore */ }
    }

    function visibleFireflyRoots() {
      try {
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        return [...document.querySelectorAll('#firefly-root')].filter((el) => {
          if (!el.isConnected) return false;
          // 优先用原生 checkVisibility：它会算祖先 overflow 裁剪、opacity、content-visibility，
          // 比 getComputedStyle + rect 的自拼判断准。老浏览器不支持时再退回下面那套。
          if (typeof el.checkVisibility === 'function') {
            try {
              if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
            } catch { /* 老浏览器不认参数，退回 rect */ }
          } else {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
          }
          const r = el.getBoundingClientRect();
          // 被挪到屏外、或尺寸被压成 0 的面板，getClientRects 仍可能非空；按视口交集再筛一次。
          return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
        });
      } catch { return []; }
    }

    // 暗色只跟「流萤 Shell 还挂着几个」走。
    // 上一版在 unmount 清理里补了一次 setTimeout 复查：React 还宿主退出帧时
    // #firefly-root 仍在文档里，那一拍又把 style 补了回去 → 整页永远停暗。
    let fireflyMounts = 0;
    let fireflyMountedAt = 0;
    let fireflyInvisibleTicks = 0;
    let fireflySeenRoot = false;
    let prewarmTimer = 0;

    // 点侧栏图标时先上色，别等面板 mount 后的第一帧；2 秒内没进流萤就自动撤回。
    function prewarmFireflyDark() {
      applyFireflyDark();
      clearTimeout(prewarmTimer);
      prewarmTimer = setTimeout(() => {
        if (fireflyMounts === 0) removeFireflyDark();
      }, 2000);
      if (typeof window !== 'undefined') window.__fireflyPrewarmTimer = prewarmTimer;
    }

    function useFireflyDark() {
      useIsoLayoutEffect(() => {
        fireflyMounts += 1;
        fireflyMountedAt = Date.now();
        fireflyInvisibleTicks = 0;
        clearTimeout(prewarmTimer);
        applyFireflyDark();
        return () => {
          fireflyMounts = Math.max(0, fireflyMounts - 1);
          // 归零就撤，绝不复查（复查会把样式补回来）；还有别的面板时它自己的 effect 再加。
          if (fireflyMounts === 0) {
            fireflySeenRoot = false;
            removeFireflyDark();
          }
        };
      }, []);
    }

    // 兜底双向对账（DSH 若把面板 keep-alive 藏起来、mounts 不归零）：
    // 可见 → 补色；连续 2 拍不可见 → 撤；还没见过 root 时最多等 8 秒
    //（bootstrap 慢的时候 root 还没渲染，不能按固定 1.5 秒就撤，否则会闪一下白）。
    // 定时器挂在 window 上：插件热重载时先把上一份清掉，不叠加。
    if (typeof window !== 'undefined') {
      if (window.__fireflyDarkTimer) {
        try { clearInterval(window.__fireflyDarkTimer); } catch { /* ignore */ }
      }
      const timer = setInterval(() => {
        try {
          if (fireflyMounts === 0) {
            fireflyInvisibleTicks = 0;
            fireflySeenRoot = false;
            return;
          }
          if (visibleFireflyRoots().length > 0) {
            fireflySeenRoot = true;
            fireflyInvisibleTicks = 0;
            applyFireflyDark();
            return;
          }
          if (!fireflySeenRoot && Date.now() - fireflyMountedAt < 8000) return;
          fireflyInvisibleTicks += 1;
          if (fireflyInvisibleTicks === 2) removeFireflyDark();
        } catch { /* ignore */ }
      }, 1000);
      window.__fireflyDarkTimer = timer;
    }

    const TABS = [
      ['rooms', '房间'], ['sessions', '会话'], ['worlds', '世界'], ['stage', '演绎'], ['combat', '战斗'], ['body', '流萤'], ['personas', '人设'], ['memory', '记忆'],
      ['stickers', '表情'], ['backgrounds', '背景'], ['music', '音乐'], ['templates', '模板'], ['api', '接入'], ['player', '我是谁'],
    ];

    // 世界面板：玻璃大屏 + 世界列表 / 世界详情（P1：世界/副本/角色/存档的 CRUD）
    // 演绎页：独立的「舞台」页面，和世界/副本设定页分开。
    // 大屏 + 背景 + 气泡叠在上面（参考身体插件的房间页），底下是调速与输入。
    function StagePage({ boot, show, target, onExit }) {
      const [w, setW] = useState(null)
      const [subPick, setSubPick] = useState((target && target.subworldId) || '')
      const [scene, setScene] = useState(null)
      const [err, setErr] = useState('')
      const [stageH, setStageH] = useState(0)
      const [wl, setWl] = useState({ show: false, dialog: false, req: '', busy: false })
      const [ff, setFf] = useState(null)
      const [directive, setDirective] = useState('')
      const wlTimer = useRef(0)
      const stageRef = useRef(null)
      const logRef = useRef(null)
      const sceneRef = useRef({ queue: [], speed: 3, mode: 'manual' })
      const timerRef = useRef(0)
      const inputRef = useRef(null)
      const recRef = useRef(null)
      const [recording, setRecording] = useState(false)
      const continuousRef = useRef(false)
      const autoNextRef = useRef(null)
      const [stats, setStats] = useState(null)
      const [statErr, setStatErr] = useState('')
      const [statBusy, setStatBusy] = useState(false)
      const [battleBusy, setBattleBusy] = useState(false)
      const [customAct, setCustomAct] = useState('')
      const [battleResult, setBattleResult] = useState('')
      const [floors, setFloors] = useState([])
      const [showFloors, setShowFloors] = useState(false)
      // 玩家锚点：世界单独绑定优先，其次全局「我是谁」。
      // 但同一个身份不能既在角色表里又是玩家，否则模型会把她当玩家、不给她台词。
      const worldPid = (w && w.world && w.world.playerPersonaId) || ''
      const globalPid = (boot.player && boot.player.personaId) || ''
      const castPids = new Set(((w && w.world && w.world.characters) || []).map((c) => String(c.personaId || '')))
      const playerPid = worldPid && !castPids.has(worldPid) ? worldPid
        : (globalPid && !castPids.has(globalPid) ? globalPid : '')
      const playerPersona = (boot.personas || []).find((p) => p.id === playerPid) || null
      const actionPid = playerPersona ? playerPid : ''

      useEffect(() => {
        let alive = true
        if (!target || !target.worldId) return () => { alive = false }
        ;(async () => {
          const r = await jget(API + '/world?id=' + encodeURIComponent(target.worldId))
          if (!alive) return
          if (!r.ok) { setErr(r.error || '读不到世界'); return }
          setW({ world: r.world, subworlds: r.subworlds || [] })
          jget(API + '/firefly').then((x) => { if (x && x.ok) setFf(x.state) }).catch(() => {})
          if (r.world && r.world.worldline && r.world.worldline.pending) {
            setWl({ show: false, dialog: true, req: '', busy: false })
          }
          setSubPick((p) => p || target.subworldId || ((r.subworlds || [])[0] || {}).id || '')
        })()
        return () => { alive = false }
      }, [target])

      const stop = useCallback(() => { clearTimeout(timerRef.current); timerRef.current = 0 }, [])
      useEffect(() => () => stop(), [stop])

      const loadFloors = useCallback(async () => {
        if (!target || !target.worldId || !subPick) return;
        const r = await jget(API + '/world/floors?worldId=' + encodeURIComponent(target.worldId) + '&subworldId=' + encodeURIComponent(subPick));
        if (r.ok) setFloors(r.floors || []);
        else show(r.error, 'error');
      }, [target, subPick, show]);

      const doRollback = useCallback(async (f) => {
        const idx = floors.indexOf(f)
        const later = idx >= 0 ? Math.max(0, floors.length - idx - 1) : 0;
        if (!window.confirm('回到第 ' + f.floor + ' 楼？\n\n会删掉它之后的 ' + later + ' 轮对话和对应的记忆。\n回滚前会自动存档，误点可以从存档读回来。')) return;
        const r = await api('POST', '/world/rollback', { worldId: target.worldId, subworldId: subPick, key: f.key });
        if (!r.ok) { show(r.error, 'error'); return; }
        show('已回到第 ' + r.keepFloor + ' 楼，清掉 ' + r.removed + ' 行');
        window.location.reload();
      }, [floors, target, subPick, show]);

      // 舞台要「填满一屏」：插件所在容器不一定给百分比高度，量一下自己的顶边到窗口底部。
      useLayoutEffect(() => {
        const calc = () => {
          const el = stageRef.current
          if (!el) return
          const top = el.getBoundingClientRect().top
          setStageH(Math.max(260, window.innerHeight - top - 12))
        }
        calc()
        window.addEventListener('resize', calc)
        return () => window.removeEventListener('resize', calc)
      }, [])

      const drain = useCallback(() => {
        const st = sceneRef.current
        if (!st.queue.length) {
          setScene((s) => (s ? { ...s, running: false } : s))
          if (continuousRef.current && autoNextRef.current) {
            timerRef.current = setTimeout(() => { if (continuousRef.current && autoNextRef.current) autoNextRef.current() }, 1200)
          }
          return
        }
        const beat = st.queue.shift()
        setScene((s) => (s ? { ...s, beats: [...s.beats, beat] } : s))
        timerRef.current = setTimeout(drain, Math.max(1, Math.min(10, st.speed)) * 1000)
      }, [])

      useEffect(() => {
        if (!w || !subPick) return
        const s = (w.subworlds || []).find((x) => x.id === subPick)
        if (!s) return
        let alive = true
        ;(async () => {
          stop()
          continuousRef.current = false
          sceneRef.current = { queue: [], speed: 3, mode: 'manual' }
          const r = await jget(API + '/world/turn?worldId=' + encodeURIComponent(target.worldId) + '&subworldId=' + encodeURIComponent(s.id))
          if (!alive) return
          setScene({
            subworldId: s.id, subName: s.name, goal: s.goal || '', history: r.ok ? (r.items || []) : [],
            beats: [], options: [], running: false, speed: 3, input: '', demo: false, mode: 'manual', continuous: false, event: '', encounter: null,
          })
          // 进副本直接落到上次的对话点（最底部），不要从头再看一遍。
          setTimeout(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight }, 40)
        })()
        return () => { alive = false }
      }, [w, subPick, target, stop])

      // 新内容来了：只有本来就贴着底部时才自动跟到底，不打扰往上翻的人。
      useEffect(() => {
        const el = logRef.current
        if (!el) return
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < 160
        if (near) el.scrollTop = el.scrollHeight
      }, [scene && scene.beats.length, scene && (scene.history || []).length])

      const sendTurn = async (playerText, modeOverride, directiveText) => {
        if (!scene || !target) return
        const mode = modeOverride || sceneRef.current.mode || 'manual'
        stop()
        setScene((s) => (s ? { ...s, running: true, options: [] } : s))
        const r = await api('POST', '/world/turn', { worldId: target.worldId, subworldId: scene.subworldId, playerPersonaId: actionPid, playerText: playerText || '', mode, directive: directiveText || '' })
        if (!r.ok) {
          show('这一轮没生成出来：' + r.error, 'error')
          continuousRef.current = false
          setScene((s) => (s ? { ...s, running: false, continuous: false } : s))
          return
        }
        const extra = (mode === 'manual' && playerText) ? [{ kind: 'line', speaker: '开拓者', text: playerText }] : []
        if (r.searchError) show('联网取材失败：' + r.searchError, 'error')
        sceneRef.current = { ...sceneRef.current, queue: (r.beats || []).slice(), speed: sceneRef.current.speed || 3 }
        setScene((s) => (s ? { ...s, beats: [...s.beats, ...extra], options: r.options || [], demo: !!r.demo, input: '', event: r.event || '', worldline: r.worldline || s.worldline, encounter: r.encounter !== undefined ? r.encounter : ((r.turn && r.turn.encounter) || s.encounter || null) } : s))
        if (r.worldlineTriggered) {
          setWl({ show: true, dialog: false, req: '', busy: false })
          clearTimeout(wlTimer.current)
          wlTimer.current = setTimeout(() => setWl((w) => ({ ...w, show: false, dialog: true })), 10000)
        }
        drain()
        const subNow = ((w && w.subworlds) || []).find((x) => x.id === scene.subworldId)
        if (subNow && subNow.difficulty === '战斗') loadStats()
      }

      // ── 战斗数值 / 战斗面板：只有副本难度是「战斗」时才启用 ──
      const loadStats = useCallback(async () => {
        if (!target || !target.worldId || !subPick) return
        setStatBusy(true)
        const r = await jget(API + '/combat/stats?worldId=' + encodeURIComponent(target.worldId) + '&subworldId=' + encodeURIComponent(subPick))
        setStatBusy(false)
        if (!r.ok) { setStatErr(r.error || '读不到战斗数值'); return }
        setStats(r.stats || null)
        setStatErr('')
      }, [target, subPick])

      const battleEndText = (b) => {
        if (!b) return '战斗结束。'
        if (b.fled) return '你们脱离了战斗。'
        if (b.result === 'victory') return '战斗胜利。'
        if (b.result === 'player-dead') return '开拓者倒下了，副本结束。'
        return '战斗结束。'
      }

      const battleStart = async (enemies) => {
        if (!target || !scene) return
        setBattleBusy(true)
        const r = await api('POST', '/combat/battle', {
          worldId: target.worldId, subworldId: scene.subworldId, op: 'start', playerPersonaId: actionPid,
          enemies: (enemies || []).map((e) => ({ name: e.name, hp: e.hp || e.maxHp, atk: e.atk, def: e.def })),
        })
        setBattleBusy(false)
        if (!r.ok) { show('开战失败：' + r.error, 'error'); return }
        setBattleResult('')
        await loadStats()
        show('战斗开始')
      }

      const battleAct = async (action, customText) => {
        if (!target || !scene || battleBusy) return
        setBattleBusy(true)
        const r = await api('POST', '/combat/battle', {
          worldId: target.worldId, subworldId: scene.subworldId,
          op: 'act', action, customText: customText || '', playerPersonaId: actionPid,
        })
        setBattleBusy(false)
        if (!r.ok) { show('出手失败：' + r.error, 'error'); return }
        const next = (r.stats && r.stats.battle) || r.battle || null
        const over = !!(next && next.over) || r.over === true
        await loadStats()
        if (over) {
          setBattleResult(battleEndText(next))
          show('战斗结束')
        } else if (r.message) show(String(r.message))
      }

      const battleFlee = async () => {
        if (!target || !scene || battleBusy) return
        setBattleBusy(true)
        const r = await api('POST', '/combat/battle', { worldId: target.worldId, subworldId: scene.subworldId, op: 'flee', playerPersonaId: actionPid })
        setBattleBusy(false)
        if (!r.ok) { show('逃跑失败：' + r.error, 'error'); return }
        await loadStats()
        setBattleResult('你们脱离了战斗，进入低士气期。')
        show('已脱离战斗')
      }

      const recoverChar = async (charId) => {
        if (!target || !scene || battleBusy) return
        setBattleBusy(true)
        const r = await api('POST', '/combat/recover', { worldId: target.worldId, subworldId: scene.subworldId, kind: 'soothe', charId, playerPersonaId: actionPid })
        setBattleBusy(false)
        if (!r.ok) { show('安抚失败：' + r.error, 'error'); return }
        await loadStats()
        show(r.message ? String(r.message) : '安抚过她了')
      }

      const curSub = w ? (w.subworlds || []).find((x) => x.id === subPick) : null
      const combatMode = !!(curSub && curSub.difficulty === '战斗')
      useEffect(() => {
        if (!combatMode) { setStats(null); setStatErr(''); setBattleResult(''); return }
        loadStats()
      }, [combatMode, subPick, loadStats])

      autoNextRef.current = () => sendTurn('', 'auto')
      const setMode = (m) => {
        sceneRef.current.mode = m
        if (m === 'manual') continuousRef.current = false
        setScene((s) => (s ? { ...s, mode: m, continuous: continuousRef.current } : s))
      }
      const toggleContinuous = () => {
        continuousRef.current = !continuousRef.current
        const on = continuousRef.current
        setScene((s) => (s ? { ...s, continuous: on } : s))
        if (on) sendTurn('', 'auto')
      }
      const resolveWorldline = async (action) => {        if (!scene || wl.busy) return
        setWl((w) => ({ ...w, busy: true }))
        const r = await api('POST', '/world/worldline', { worldId: target.worldId, subworldId: scene.subworldId, action, requirement: wl.req })
        if (!r.ok) {
          setWl((w) => ({ ...w, busy: false }))
          show('世界线没接上：' + r.error, 'error')
          return
        }
        setWl({ show: false, dialog: false, req: '', busy: false })
        setScene((s) => (s ? { ...s, worldline: r.worldline || s.worldline } : s))
        show(action === 'split' ? '新世界线已接上。' : '角色意愿继续编织。')
      }
      useEffect(() => () => {
        clearTimeout(wlTimer.current)
        if (recRef.current) { try { recRef.current.stop() } catch { /* ignore */ } }
      }, [])
      const appendInput = (t) => {
        const s0 = String(t || '').trim()
        if (!s0) return
        setScene((s) => (s ? { ...s, input: (s.input ? s.input + ' ' : '') + s0 } : s))
      }
      const fallbackSpeech = () => {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition
        if (!SR) { show('这个浏览器没有语音识别（需要 Chrome / Edge 且能联网）。', 'error'); return }
        try {
          const rec = new SR()
          rec.lang = 'zh-CN'
          rec.interimResults = false
          rec.maxAlternatives = 1
          rec.onresult = (ev) => { appendInput((ev.results && ev.results[0] && ev.results[0][0] && ev.results[0][0].transcript) || '') }
          rec.onerror = (ev) => show('语音识别失败：' + (ev.error || 'unknown'), 'error')
          rec.start()
        } catch (e) { show('语音识别起不来：' + e.message, 'error') }
      }
      const startVoice = async () => {
        if (recRef.current) { // 再点一次 = 停止并转写
          try { await recRef.current.stop() } catch (e) { show('转写出错：' + e.message, 'error') }
          return
        }
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
          const AC = window.AudioContext || window.webkitAudioContext
          const ac = new AC()
          const src = ac.createMediaStreamSource(stream)
          const proc = ac.createScriptProcessor(4096, 1, 1)
          const chunks = []
          proc.onaudioprocess = (e) => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))) }
          src.connect(proc)
          proc.connect(ac.destination)
          recRef.current = {
            stop: async () => {
              recRef.current = null
              setRecording(false)
              try { proc.disconnect(); src.disconnect(); stream.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
              const rate = ac.sampleRate
              try { await ac.close() } catch { /* ignore */ }
              const total = chunks.reduce((n, c) => n + c.length, 0)
              if (!total) { show('没录到声音', 'error'); return }
              const merged = new Float32Array(total)
              let off = 0
              for (const c of chunks) { merged.set(c, off); off += c.length }
              const bytes = encodeWav(resampleTo16k(merged, rate), 16000)
              const b64 = bytesToBase64(bytes)
              const r = await api('POST', '/asr', { audioBase64: b64, language: 'zh' })
              if (r.ok) { appendInput(r.text); show('转写完成') }
              else if (r.status === 501 || /语音转写服务/.test(String(r.error || ''))) fallbackSpeech()
              else show('转写失败：' + r.error, 'error')
            },
          }
          show('录音中…再点 🎤 结束并转写')
          setRecording(true)
        } catch (e) {
          show('录音起不来：' + e.message, 'error')
          fallbackSpeech()
        }
      }
      const setSpeed = (v) => {
        const n = Math.max(1, Math.min(10, Number(v) || 3))
        sceneRef.current.speed = n
        setScene((s) => (s ? { ...s, speed: n } : s))
      }
      const turnView = (t, key) => (t.kind === 'narration'
        ? h('div', { key, style: { fontSize: 13, opacity: 0.78, lineHeight: 1.85, fontStyle: 'italic', textShadow: '0 1px 8px rgba(0,0,0,0.6)' } }, t.text)
        : h('div', { key, style: { display: 'flex', gap: 8, alignItems: 'flex-start' } },
          (() => { const av = avatarOf(t.speaker); return av
            ? h('img', { src: av, style: { width: 30, height: 30, borderRadius: '50%', objectFit: 'cover', flexShrink: 0, border: '1px solid rgba(255,255,255,0.22)', marginTop: 4, boxShadow: '0 2px 8px rgba(0,0,0,0.35)' } })
            : null })(),
          h('span', { style: { fontSize: 11.5, opacity: 0.7, width: 52, flexShrink: 0, paddingTop: 6, textShadow: '0 1px 6px rgba(0,0,0,0.7)' } }, t.speaker || '旁白'),
          h('div', { style: { fontSize: 13, lineHeight: 1.8, background: 'rgba(12,16,28,0.72)', borderRadius: 12, padding: '7px 12px', maxWidth: '78%', border: '1px solid rgba(150,180,255,0.10)' } },
            t.text,
            t.speaker === '流萤' ? (() => {
              const names = ['s01.jpg', 's02.jpg', 's03.jpg']
              const pick = names[String(t.text || '').length % names.length]
              return h('img', { src: assetUrl('sticker', pick, 'per_firefly'), alt: '', onError: (e) => { e.target.style.display = 'none' }, style: { width: 150, maxWidth: '100%', display: 'block', marginTop: 8, borderRadius: 12, border: '1px solid rgba(255,255,255,0.16)' } })
            })() : null,
          ),
        ))

      const field = { padding: '8px 10px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(10,14,26,0.62)', color: 'inherit', fontSize: 13 }
      const btn = { padding: '7px 13px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(91,141,239,0.20)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' }
      const small = { ...btn, padding: '3px 8px', fontSize: 11.5, background: 'transparent' }

      if (!target || !target.worldId) {
        return h('div', { style: { padding: 40, color: '#e6eaf2', opacity: 0.7, fontSize: 13 } }, '还没有选世界。回「世界」页，选一个副本点「进入」。')
      }
      const bgUrl = (w && w.world.background) || ''
      const bgIsVideo = /\.(mp4|webm|mov)(\?|$)/i.test(bgUrl)
      const avatarOf = (name) => {
        const p = ((boot && boot.personas) || []).find((x) => x.name === name)
        return p && p.avatar ? assetUrl('avatar', p.avatar, p.id) : ''
      }
      const personaName = (pid) => {
        const p = ((boot && boot.personas) || []).find((x) => x.id === pid)
        return p ? p.name : pid
      }
      const meter = (val, max, color) => {
        const pct = Math.max(0, Math.min(100, (Number(val) || 0) / Math.max(1, Number(max) || 1) * 100))
        return h('div', { style: { height: 6, borderRadius: 6, overflow: 'hidden', background: 'rgba(255,255,255,0.10)', border: '1px solid rgba(255,255,255,0.08)' } },
          h('div', { style: { width: pct + '%', height: '100%', background: color, borderRadius: 6, transition: 'width 0.25s ease' } }))
      }
      const statLine = (lab, val, max, color, both) => h('div', { style: { display: 'flex', alignItems: 'center', gap: 5, marginTop: 3 } },
        h('span', { style: { fontSize: 9.5, opacity: 0.5, width: 26, flexShrink: 0 } }, lab),
        h('div', { style: { flex: 1, minWidth: 0 } }, meter(val, max, color)),
        h('span', { style: { fontSize: 9.5, opacity: 0.6, width: 44, textAlign: 'right', flexShrink: 0 } },
          both ? Math.round(Number(val) || 0) + '/' + Math.round(Number(max) || 0) : String(Math.round(Number(val) || 0))))
      const combatPanel = !combatMode ? null : (() => {
        const battle = stats && stats.battle
        const active = !!(battle && !battle.over)
        const enc = (scene && scene.encounter) || (battle && battle.encounter) || null
        const moraleOn = !!(stats && stats.morale && Number(stats.morale.until) > Date.now())
        const enemyList = battle && Array.isArray(battle.enemies) ? battle.enemies : []
        const encEnemies = enc ? (Array.isArray(enc.enemies) ? enc.enemies : [enc]) : []
        return h('div', { style: { position: 'absolute', right: 10, top: 52, width: 280, maxHeight: 'calc(100% - 66px)', overflowY: 'auto', zIndex: 6, background: 'rgba(8,12,22,0.84)', border: '1px solid rgba(150,180,255,0.22)', borderRadius: 14, padding: 10, boxShadow: '0 14px 44px rgba(0,0,0,0.5)', color: '#e6eaf2', fontSize: 12 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 } },
            h('span', { style: { fontWeight: 700, fontSize: 12.5 } }, '战斗数值'),
            curSub ? h('span', { style: { fontSize: 10, opacity: 0.55 } }, curSub.name) : null,
            h('div', { style: { flex: 1 } }),
            statBusy ? h('span', { style: { fontSize: 10, opacity: 0.55 } }, '刷新…') : h('button', { style: { ...small, padding: '1px 6px', fontSize: 10.5 }, onClick: loadStats }, '刷新')),
          statErr ? h('div', { style: { fontSize: 11, color: '#ff9a9a', lineHeight: 1.6, marginBottom: 6 } }, '数值读取失败：' + statErr) : null,
          !stats ? h('div', { style: { fontSize: 11.5, opacity: 0.6 } }, '正在读取战斗数值…') : h('div', null,
            h('div', { style: { marginBottom: 8 } },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.78, marginBottom: 3 } },
                h('span', null, (stats.player && stats.player.name) || '玩家'),
                h('span', null, ((stats.player && stats.player.hp) || 0) + ' / ' + ((stats.player && stats.player.maxHp) || 0))),
              meter(stats.player && stats.player.hp, stats.player && stats.player.maxHp, '#7ac7b0')),
            moraleOn ? h('div', { style: { fontSize: 10.5, color: '#ffbe78', background: 'rgba(255,190,120,0.12)', borderRadius: 7, padding: '4px 7px', marginBottom: 8, lineHeight: 1.5 } },
              '士气低落至 ' + new Date(Number(stats.morale.until)).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '（惩罚 ' + Math.round((Number(stats.morale.penalty) || 0) * 100) + '%）') : null,
            (stats.chars || []).map((c) => h('div', { key: c.personaId, style: { marginBottom: 9, opacity: c.dead ? 0.55 : 1 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, opacity: 0.8, marginBottom: 3 } },
                h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, personaName(c.personaId)),
                c.dead ? h('span', { style: { fontSize: 9.5, color: '#ff7b7b', border: '1px solid rgba(255,123,123,0.45)', borderRadius: 20, padding: '0 5px' } }, '阵亡') : null,
                c.broken ? h('span', { style: { fontSize: 9.5, color: '#ffbe78', border: '1px solid rgba(255,190,120,0.45)', borderRadius: 20, padding: '0 5px' } }, '崩溃') : null),
              statLine('HP', c.hp, c.maxHp, '#6b9bff', true),
              statLine('信任', c.trust, 100, '#7ac7b0'),
              statLine('阵营', c.faction, 100, '#c9a27a'),
              statLine('SMA', c.sma, c.maxSma, '#d98aa8', true),
              !active ? h('button', { style: { ...small, marginTop: 4, padding: '2px 8px', fontSize: 10.5 }, disabled: battleBusy, onClick: () => recoverChar(c.personaId) }, '安抚') : null)),
            active ? h('div', { style: { marginTop: 8, borderTop: '1px solid rgba(150,180,255,0.12)', paddingTop: 8 } },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', marginBottom: 6 } },
                h('span', { style: { fontWeight: 600 } }, '第 ' + battle.round + ' 回合'),
                h('span', { style: { fontSize: 10, opacity: 0.55 } }, '敌人 ' + enemyList.length)),
              enemyList.map((e) => h('div', { key: e.id, style: { marginBottom: 5 } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.8 } },
                  h('span', null, e.name),
                  h('span', null, Math.round(e.hp) + ' / ' + Math.round(e.maxHp))),
                meter(e.hp, e.maxHp, '#ff7b7b'))),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 } },
                [['attack', '攻击'], ['skill', '技能'], ['guard', '防御'], ['item', '道具']].map(([a, n]) => h('button', { key: a, style: small, disabled: battleBusy, onClick: () => battleAct(a) }, n)),
                h('button', { style: { ...small, background: 'rgba(255,90,90,0.18)' }, disabled: battleBusy, onClick: battleFlee }, '逃跑')),
              h('div', { style: { display: 'flex', gap: 4, marginTop: 6 } },
                h('input', {
                  value: customAct, placeholder: '自定义动作…',
                  onChange: (e) => setCustomAct(e.target.value),
                  onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); const t = customAct.trim(); if (t) { setCustomAct(''); battleAct('custom', t) } } },
                  style: { ...field, flex: 1, fontSize: 11.5, padding: '5px 8px' },
                }),
                h('button', { style: { ...small, padding: '4px 8px' }, disabled: battleBusy || !customAct.trim(), onClick: () => { const t = customAct.trim(); if (t) { setCustomAct(''); battleAct('custom', t) } } }, '出手')),
              battle.log && battle.log.length ? h('div', { style: { marginTop: 6, fontSize: 10.5, opacity: 0.6, lineHeight: 1.55 } },
                battle.log.slice(-3).map((x, i) => h('div', { key: i }, '· ' + (typeof x === 'string' ? x : String((x && (x.text || x.message)) || ''))))) : null
            ) : null,
            !active && !battle && encEnemies.length ? h('div', { style: { marginTop: 8, borderTop: '1px solid rgba(150,180,255,0.12)', paddingTop: 8 } },
              h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '遭遇'),
              enc && (enc.text || enc.reason || enc.name) ? h('div', { style: { fontSize: 11, opacity: 0.72, lineHeight: 1.6, marginBottom: 4 } }, enc.text || enc.reason || enc.name) : null,
              encEnemies.map((e, i) => h('div', { key: i, style: { fontSize: 10.5, opacity: 0.75, marginBottom: 2 } }, '· ' + (e.name || ('敌人 ' + (i + 1))) + (e.hp || e.maxHp ? '  HP ' + (e.hp || e.maxHp) : ''))),
              h('button', { style: { ...small, marginTop: 4, padding: '3px 9px' }, disabled: battleBusy, onClick: () => battleStart(encEnemies) }, '开战')) : null,
            !active && battle && battle.over ? h('div', { style: { marginTop: 8, padding: '7px 9px', borderRadius: 8, background: 'rgba(122,199,176,0.14)', border: '1px solid rgba(122,199,176,0.30)', fontSize: 11.5, lineHeight: 1.6 } },
              battleResult || battleEndText(battle)) : null
          )
        )
      })()

      return h('div', { ref: stageRef, style: { position: 'relative', height: stageH ? stageH + 'px' : '70vh', margin: 10, borderRadius: 20, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.08)', color: '#e6eaf2', background: 'rgba(8,10,18,0.10)', display: 'flex', flexDirection: 'column' } },
        bgUrl && bgIsVideo ? h('video', { src: bgUrl, autoPlay: true, loop: true, muted: true, playsInline: true, style: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.92 } }) : null,
        bgUrl && !bgIsVideo ? h('div', { style: { position: 'absolute', inset: 0, background: 'url("' + bgUrl + '") center/cover no-repeat', opacity: 0.92 } }) : null,
        h('div', { style: { position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(8,10,18,0) 0%, rgba(8,10,18,0.04) 52%, rgba(8,10,18,0.62) 100%)' } }),
        h('div', { style: { position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', background: 'linear-gradient(180deg, rgba(8,10,18,0.55), rgba(8,10,18,0))', flexShrink: 0 } },
            h('button', { style: small, onClick: onExit }, '← 世界'),
            h('div', { style: { fontSize: 14, fontWeight: 700, textShadow: '0 1px 8px rgba(0,0,0,0.7)' } }, w ? w.world.name : '…'),
            w && (w.subworlds || []).length ? h('select', {
              value: subPick, onChange: (e) => setSubPick(e.target.value),
              style: { ...field, padding: '4px 8px', fontSize: 12, background: 'rgba(10,14,26,0.55)' },
            }, (w.subworlds || []).map((s) => h('option', { key: s.id, value: s.id }, s.name))) : null,
            h('div', { style: { flex: 1 } }),
            scene ? h('div', { style: { display: 'flex', gap: 2, background: 'rgba(10,14,26,0.5)', borderRadius: 8, padding: 2 } },
              [['manual', '手动'], ['auto', '自动']].map(([m, label]) => h('button', {
                key: m, onClick: () => setMode(m),
                style: { border: 'none', cursor: 'pointer', fontSize: 11.5, padding: '3px 8px', borderRadius: 6, background: scene.mode === m ? 'rgba(91,141,239,0.30)' : 'transparent', color: 'inherit', opacity: scene.mode === m ? 1 : 0.6 },
              }, label)),
            ) : null,
            scene ? h('span', { style: { fontSize: 11, opacity: 0.65 } }, '节奏') : null,
            scene ? h('input', { type: 'range', min: 1, max: 10, step: 1, value: scene.speed, onChange: (e) => setSpeed(e.target.value), style: { width: 100 } }) : null,
            scene ? h('span', { style: { fontSize: 11, opacity: 0.8, width: 50 } }, scene.speed + ' 秒/句') : null,
            scene && scene.worldline ? h('span', { style: { fontSize: 11, color: scene.worldline.deviation >= 0.9 ? '#ff8a8a' : 'rgba(232,238,255,0.6)', marginLeft: 6 } }, '偏离 ' + Math.round((scene.worldline.deviation || 0) * 100) + '%') : null,
          ),
          h('div', { ref: logRef, style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '6px 18px 10px', display: 'flex', flexDirection: 'column', gap: 9 } },
            err ? h('div', { style: { fontSize: 12.5, color: '#ff9a9a' } }, err) : null,
            !w ? h('div', { style: { fontSize: 12.5, opacity: 0.6 } }, '正在载入世界…') : null,
            w && (w.subworlds || []).length === 0 ? h('div', { style: { fontSize: 12.5, opacity: 0.7 } }, '这个世界还没有副本。回「世界」页加一个副本，再进来。') : null,
            scene && (scene.history || []).length > 80 ? h('div', { style: { fontSize: 11, opacity: 0.5 } }, '更早的 ' + ((scene.history || []).length - 80) + ' 条已折叠（只渲染最近 80 条，减轻渲染压力）') : null,
            scene ? (scene.history || []).slice(-80).filter((t) => String((t && t.text) || '').trim()).map((t, i) => turnView(t, 'h' + i)) : null,
            scene ? scene.beats.filter((t) => String((t && t.text) || '').trim()).map((t, i) => turnView(t, 'b' + i)) : null,
            scene && scene.running ? h('div', { style: { fontSize: 11.5, opacity: 0.55 } }, '正在放出…') : null,
            scene && !scene.running && !scene.beats.length && !(scene.history || []).length ? h('div', { style: { fontSize: 12.5, opacity: 0.65, padding: 10 } }, '还没有开始。点「推进一步」让流萤先开口，或直接输入你的行动。') : null,
          ),
          scene ? h('div', { style: { flexShrink: 0, padding: '10px 14px 12px', background: 'linear-gradient(0deg, rgba(8,10,18,0.72), rgba(8,10,18,0))' } },
            scene.demo ? h('div', { style: { fontSize: 11, color: '#ffbe78', marginBottom: 5 } }, '演示模式：还没接 API，下面是固定台词，只用来调节奏。') : null,
            scene.event ? h('div', { style: { fontSize: 12, color: '#ffbe78', background: 'rgba(255,190,120,0.12)', borderLeft: '2px solid rgba(255,190,120,0.65)', padding: '5px 9px', borderRadius: 6, marginBottom: 6 } }, '世界事件：' + scene.event) : null,
            scene.mode === 'manual' ? h('div', null,
              scene.options.length && !scene.running ? h('div', { style: { marginBottom: 6 } },
                h('div', { style: { fontSize: 11, opacity: 0.55, marginBottom: 4 } }, '你要怎么做？'),
                scene.options.map((o, i) => h('button', {
                  key: 'o' + i, onClick: () => sendTurn(o.text),
                  style: { display: 'block', width: '100%', textAlign: 'left', marginBottom: 4, padding: '8px 11px', borderRadius: 10, border: '1px solid rgba(150,180,255,0.20)', background: 'rgba(12,16,28,0.55)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', color: 'inherit', cursor: 'pointer', fontSize: 12.5 },
                }, o.text)),
                h('button', {
                  key: 'custom', onClick: () => { if (inputRef.current) inputRef.current.focus() },
                  style: { display: 'block', width: '100%', textAlign: 'left', padding: '8px 11px', borderRadius: 10, border: '1px dashed rgba(150,180,255,0.30)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12.5, opacity: 0.85 },
                }, '✎ 自定义（自己写）'),
              ) : null,
              h('div', { style: { display: 'flex', gap: 6 } },
                h('input', {
                  ref: inputRef,
                  value: scene.input,
                  placeholder: playerPersona ? '以「' + playerPersona.name + '」的身份行动…（回车发送）' : '以开拓者的身份行动…（回车发送）',
                  onChange: (e) => setScene((s) => (s ? { ...s, input: e.target.value } : s)),
                  onKeyDown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendTurn(scene.input.trim()) } },
                  style: { ...field, flex: 1 },
                }),
                h('button', { style: btn, disabled: scene.running, onClick: () => sendTurn(scene.input.trim()) }, '发送'),
                h('button', { style: btn, title: '语音输入（优先 DSH 原生转写）', onClick: startVoice }, recording ? '⏹ 转写' : '🎤'),
                h('button', { style: btn, disabled: scene.running, onClick: () => sendTurn('') }, '推进一步'),
              ),
            ) : h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('input', {
                value: directive, placeholder: '插话 / 改方向（下一轮生效）',
                onChange: (e) => setDirective(e.target.value),
                onKeyDown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const d = directive.trim(); if (d) { setDirective(''); sendTurn('', 'auto', d) } } },
                style: { ...field, flex: 1, minWidth: 120 },
              }),
              h('button', { style: btn, disabled: scene.running || !directive.trim(), onClick: () => { const d = directive.trim(); if (d) { setDirective(''); sendTurn('', 'auto', d) } } }, '插话'),
              h('button', { style: btn, disabled: scene.running, onClick: () => sendTurn('', 'auto') }, '推进一轮'),
              h('button', { style: { ...btn, background: scene.continuous ? 'rgba(255,90,90,0.28)' : 'rgba(122,199,176,0.24)' }, onClick: toggleContinuous }, scene.continuous ? '停止连续演绎' : '连续演绎'),
              h('span', { style: { fontSize: 11, opacity: 0.55 } }, '自动档：模型代管开拓者；每轮一段剧情 + 一个事件'),
            ),
          ) : null,
        ),
        // 世界线偏离：红字 10 秒 → 暗色对话框（新世界线 / 按角色意愿延续）
        wl.show ? h('div', { style: { position: 'absolute', inset: 0, zIndex: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' } },
          h('div', { style: { textAlign: 'center', color: '#ff5a5a', textShadow: '0 0 28px rgba(255,0,0,0.65), 0 2px 10px rgba(0,0,0,0.8)' } },
            h('div', { style: { fontSize: 24, fontWeight: 800, letterSpacing: 3 } }, '世界线偏离'),
            h('div', { style: { fontSize: 15, fontWeight: 600, marginTop: 8, letterSpacing: 1 } }, '—— 你们创造了新的世界线'),
            h('div', { style: { fontSize: 34, marginTop: 12 } }, '💥'),
          ),
        ) : null,
        wl.dialog ? h('div', { style: { position: 'absolute', inset: 0, zIndex: 30, background: 'rgba(3,5,10,0.74)', display: 'flex', alignItems: 'center', justifyContent: 'center' } },
          h('div', { style: { width: 540, maxWidth: '90%', background: 'rgba(12,16,28,0.94)', border: '1px solid rgba(255,120,120,0.35)', borderRadius: 16, padding: 20, boxShadow: '0 30px 90px rgba(0,0,0,0.7)' } },
            h('div', { style: { fontSize: 15, fontWeight: 700, color: '#ff8a8a', letterSpacing: 1 } }, '世界线崩溃'),
            h('div', { style: { fontSize: 12.5, opacity: 0.78, marginTop: 8, lineHeight: 1.8 } },
              '原来那条线已经走不下去了。你可以写一条新世界线接上，也可以让角色顺着现在的情感和经历继续往下走。'),
            h('textarea', {
              value: wl.req, placeholder: '新世界线的需求（例如：让流萤在雪原上遇见另一个自己，但代价是忘记开拓者的名字）',
              onChange: (e) => setWl((w) => ({ ...w, req: e.target.value })),
              style: { width: '100%', boxSizing: 'border-box', minHeight: 74, marginTop: 10, padding: '8px 10px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(10,14,26,0.7)', color: 'inherit', fontSize: 12.5, lineHeight: 1.7, resize: 'vertical' },
            }),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 10, justifyContent: 'flex-end' } },
              h('button', {
                style: { padding: '7px 13px', borderRadius: 9, border: '1px solid rgba(255,120,120,0.45)', background: 'rgba(255,90,90,0.20)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' },
                disabled: wl.busy || !wl.req.trim(),
                onClick: () => resolveWorldline('split'),
              }, '新建世界线'),
              h('button', {
                style: { padding: '7px 13px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(91,141,239,0.18)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' },
                disabled: wl.busy,
                onClick: () => resolveWorldline('continue'),
              }, '按角色意愿延续'),
            ),
          ),
        ) : null,
        h('div', { style: { ...row, gap: 8, padding: '8px 14px', borderTop: '1px solid rgba(150,180,255,0.12)' } },
          h(Btn, { small: true, onClick: () => { setShowFloors((v) => !v); loadFloors(); } }, showFloors ? '收起楼层' : '楼层 / 回滚'),
          floors.length ? h('span', { style: { fontSize: 11, color: T.muted } }, '共 ' + floors.length + ' 楼') : null,
          h('div', { style: { flex: 1 } })),
        showFloors
          ? h('div', { style: { maxHeight: 260, overflow: 'auto', padding: '0 14px 8px' } },
            floors.length === 0
              ? h('div', { style: { fontSize: 11, color: T.muted, padding: '6px 0' } }, '这个副本还没有楼层。')
              : floors.slice().reverse().map((f) => h('div', { key: f.key, style: { ...row, gap: 8, padding: '5px 0', borderTop: '1px dashed rgba(150,180,255,0.10)' } },
                h('span', { style: { fontSize: 11, color: T.muted, minWidth: 46 } }, '第' + f.floor + '楼'),
                h('span', { style: { fontSize: 11, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.8 } }, f.preview || ''),
                h(Btn, { small: true, onClick: () => doRollback(f) }, '回到这里'))))
          : null,
        combatPanel,
      )
    }

    // 可收纳区块：点标题展开/收起，默认展开或收起由调用方决定（沉浸式界面用）
    function Section({ title, summary, defaultOpen, children }) {
      const [open, setOpen] = useState(!!defaultOpen)
      return h('div', { style: { borderTop: '1px solid rgba(150,180,255,0.10)' } },
        h('button', {
          type: 'button', onClick: () => setOpen((v) => !v),
          style: { width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '9px 14px', background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 12, textAlign: 'left' },
        },
          h('span', { style: { opacity: 0.8 } }, (open ? '▾ ' : '▸ ') + title),
          h('span', { style: { flex: 1 } }),
          summary ? h('span', { style: { fontSize: 11, opacity: 0.5 } }, summary) : null,
        ),
        open ? h('div', { style: { padding: '0 14px 12px' } }, children) : null,
      )
    }

    // 流萤自身：人设 / 驱动力 / 情绪 / 激素 / 梦境（P6，身体插件那种大屏）
    function BodyPage({ show, reload }) {
      const [st, setSt] = useState(null)
      const [draft, setDraft] = useState(null)
      const [dream, setDream] = useState('')
      const [attDraft, setAttDraft] = useState({ name: '', note: '' })
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [persona, setPersona] = useState(null)
      const [pBusy, setPBusy] = useState(false)
      const [pErr, setPErr] = useState('')
      const [mem, setMem] = useState({ index: [], archive: [] })
      const [memText, setMemText] = useState('')
      const [memKind, setMemKind] = useState('note')
      const [memBusy, setMemBusy] = useState(false)
      const [memErr, setMemErr] = useState('')

      useEffect(() => {
        let alive = true
        ;(async () => {
          const r = await jget(API + '/firefly')
          if (!alive) return
          if (!r.ok) { setErr(r.error || '读不到流萤状态'); return }
          setSt(r.state); setDraft(r.state)
        })()
        return () => { alive = false }
      }, [])

      // 内置流萤人设：先找 builtin 的 id，再读全文。人设页对它是只读的，改只在这里改。
      const loadPersona = useCallback(async () => {
        const r = await jget(API + '/personas')
        if (!r.ok) { setPErr(r.error || '读不到人设列表'); return }
        const list = r.items || []
        const hit = list.find((p) => p.id === 'per_firefly') || list.find((p) => p.builtin)
        if (!hit) { setPErr('没找到内置的流萤人设（builtin）。'); return }
        const d = await jget(API + '/persona?id=' + encodeURIComponent(hit.id))
        if (!d.ok) { setPErr(d.error || '读不到流萤人设'); return }
        setPersona(d.item)
        setPErr('')
      }, [])

      const loadMemory = useCallback(async () => {
        const r = await jget(API + '/firefly/memory')
        if (!r.ok) { setMemErr(r.error || '读不到流萤记忆'); return }
        const asList = (v) => {
          if (Array.isArray(v)) return v
          if (v && typeof v === 'object') {
            const out = []
            for (const k of Object.keys(v)) {
              if (!Array.isArray(v[k])) continue
              for (const it of v[k]) out.push({ worldId: k, ...(it || {}) })
            }
            return out
          }
          return []
        }
        setMem({ index: asList(r.index), archive: asList(r.archive) })
        setMemErr('')
      }, [])

      useEffect(() => { loadPersona(); loadMemory() }, [loadPersona, loadMemory])

      const savePersona = async () => {
        if (!persona) return
        setPBusy(true); setPErr('')
        const r = await api('POST', '/persona', persona)
        setPBusy(false)
        if (!r.ok) { setPErr(r.error || '保存失败'); return }
        setPersona({ ...r.item, builtin: r.item.builtin != null ? r.item.builtin : persona.builtin, pinned: r.item.pinned != null ? r.item.pinned : persona.pinned })
        show('流萤人设已保存')
        if (reload) reload()
      }

      const pickPersonaAvatar = async (e) => {
        const f = e.target.files && e.target.files[0]
        try { e.target.value = '' } catch { /* ignore */ }
        if (!f || !persona) return
        setPBusy(true); setPErr('')
        const up = await uploadImage('avatar', f, persona.id, '流萤头像')
        if (!up || !up.ok) { setPBusy(false); setPErr((up && up.error) || '头像上传失败'); return }
        const prev = persona
        const next = { ...persona, avatar: up.file.name }
        setPersona(next)
        const r = await api('POST', '/persona', next)
        setPBusy(false)
        if (!r.ok) { setPersona(prev); setPErr(r.error || '头像保存失败'); return }
        setPersona({ ...r.item, builtin: r.item.builtin != null ? r.item.builtin : next.builtin, pinned: r.item.pinned != null ? r.item.pinned : next.pinned })
        show('流萤头像已更新')
        if (reload) reload()
      }

      const addMemory = async () => {
        const t = memText.trim()
        if (!t) return
        setMemBusy(true); setMemErr('')
        const r = await api('POST', '/firefly/memory', { text: t, kind: memKind })
        setMemBusy(false)
        if (!r.ok) { setMemErr(r.error || '写入失败'); return }
        setMemText('')
        await loadMemory()
        show('记进流萤记忆了')
      }

      const delMemory = async (it) => {
        const id = it && (it.id || it.at)
        if (!id) return
        setMemErr('')
        const r = await api('DELETE', '/firefly/memory?id=' + encodeURIComponent(id))
        if (!r.ok) { setMemErr(r.error || '删除失败'); return }
        await loadMemory()
      }

      const save = async () => {
        if (!draft) return
        setBusy(true)
        const r = await api('POST', '/firefly', { patch: draft })
        setBusy(false)
        if (!r.ok) { show('保存失败：' + r.error, 'error'); return }
        setSt(r.state); setDraft(r.state)
        show('流萤的状态已保存')
      }
      const addDream = async () => {
        const t = dream.trim()
        if (!t) return
        const r = await api('POST', '/firefly/dream', { text: t })
        if (!r.ok) { show('记梦失败：' + r.error, 'error'); return }
        setDream(''); setSt(r.state); setDraft(r.state)
        show('梦记下了')
      }
      const addAttachment = () => {
        const name = attDraft.name.trim()
        if (!name) { show('先写角色名', 'error'); return }
        setDraft({ ...draft, attachment: [...(draft.attachment || []), { name, score: 50, note: attDraft.note.trim() }] })
        setAttDraft({ name: '', note: '' })
      }

      const field = { width: '100%', boxSizing: 'border-box', padding: '7px 9px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(10,14,26,0.55)', color: 'inherit', fontSize: 12.5 }
      const btn = { padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(91,141,239,0.18)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' }
      const bar = (label, val, color) => h('div', { style: { marginBottom: 9 } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11.5, opacity: 0.8, marginBottom: 3 } }, h('span', null, label), h('span', null, Math.round(val))),
        h('div', {
          style: {
            height: 9, borderRadius: 9, overflow: 'hidden',
            background: 'rgba(255,255,255,0.07)',
            border: '1px solid rgba(255,255,255,0.16)',
            boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.35)',
          },
        },
          h('div', {
            style: {
              width: Math.max(0, Math.min(100, val)) + '%', height: '100%', borderRadius: 9,
              background: 'linear-gradient(90deg, ' + color + 'd9 0%, ' + color + '55 100%)',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.55), 0 0 12px ' + color + '66',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              transition: 'width 0.3s ease',
            },
          }),
        ),
      )
      const COLLAPSED = ['激素（示意）', '梦境', '流萤记忆']
      const panel = (title, children) => h(Section, { title, defaultOpen: !COLLAPSED.includes(title) }, children)

      if (err) return h('div', { style: { padding: 30, color: '#ff9a9a', fontSize: 13 } }, err)
      if (!st || !draft) return h('div', { style: { padding: 30, opacity: 0.6, fontSize: 13 } }, '正在读取流萤…')

      return h('div', { style: { height: 'calc(100% - 20px)', margin: 10, borderRadius: 20, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(10,14,26,0.30)', color: '#e6eaf2', display: 'flex', flexDirection: 'column', minHeight: 0 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid rgba(150,180,255,0.10)' } },
          h('div', { style: { fontSize: 14, fontWeight: 700 } }, draft.name || '流萤'),
          h('div', { style: { fontSize: 11.5, opacity: 0.6 } }, '她知道自己在一个虚拟世界里，但这些经历对她来说是真的。'),
          h('div', { style: { flex: 1 } }),
          h('button', { style: btn, disabled: busy, onClick: save }, '保存'),
        ),
        h('div', { style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'auto' } },
          h('div', { style: { width: '50%', minWidth: 300, borderRight: '1px solid rgba(150,180,255,0.10)', overflow: 'auto' } },
            panel('人设', h('div', null,
              pErr ? h('div', { style: { color: '#ff9a9a', fontSize: 11.5, marginBottom: 8, lineHeight: 1.6 } }, pErr) : null,
              !persona
                ? h('div', { style: { fontSize: 11.5, opacity: 0.6 } }, '正在读取流萤人设…')
                : h('div', null,
                  h('div', { style: { display: 'flex', gap: 9, alignItems: 'center', marginBottom: 9 } },
                    h(Avatar, { persona, size: 46 }),
                    h('label', { style: { ...btn, display: 'inline-block', cursor: 'pointer', opacity: pBusy ? 0.5 : 1 } },
                      pBusy ? '处理中…' : '换头像',
                      h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: { display: 'none' }, onChange: pickPersonaAvatar })),
                    h('span', { style: { fontSize: 10.5, opacity: 0.55, lineHeight: 1.5 } }, '内置人设 · 这里改的就是「人设」页看到的那一份')),
                  [['性格', 'personality', 4], ['外形', 'appearance', 4], ['说话方式', 'speechStyle', 4], ['行为习惯', 'behavior', 4], ['经历', 'backstory', 5]].map(([lab, k, rows]) => h('div', { key: k, style: { marginBottom: 7 } },
                    h('div', { style: { fontSize: 11, opacity: 0.6, marginBottom: 3 } }, lab),
                    h('textarea', {
                      value: persona[k] || '', rows, onChange: (e) => setPersona({ ...persona, [k]: e.target.value }),
                      style: { ...field, minHeight: 50, resize: 'vertical', lineHeight: 1.6, fontSize: 12 },
                    }))),
                  h('div', { style: { ...row, marginTop: 2 } },
                    h('button', { style: btn, disabled: pBusy, onClick: savePersona }, pBusy ? '保存中…' : '保存人设'),
                    h('span', { style: { fontSize: 10.5, opacity: 0.5 } }, (persona.name || '') + ' · ' + (persona.age || '')))))),
            panel('驱动力', h('div', null,
              bar('幸福感', draft.drives.happiness, '#e0c05a'),
              bar('探索欲', draft.drives.exploration, '#7ac7b0'),
              bar('求知欲', draft.drives.curiosity, '#6b9bff'),
              bar('色情欲', draft.drives.erotic, '#d98aa8'),
              bar('战斗欲', draft.drives.combat, '#ff9a7a'),
            )),
            panel('情感 / 情绪', h('div', null,
              h('div', { style: { display: 'flex', gap: 6, marginBottom: 8 } },
                h('input', { type: 'range', min: -1, max: 1, step: 0.01, value: draft.emotions.valence, onChange: (e) => setDraft({ ...draft, emotions: { ...draft.emotions, valence: Number(e.target.value) } }), style: { flex: 1 } }),
                h('span', { style: { width: 70, fontSize: 11.5, opacity: 0.7 } }, '心情 ' + Number(draft.emotions.valence).toFixed(2)),
              ),
              h('div', { style: { display: 'flex', gap: 6, marginBottom: 8 } },
                h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: draft.emotions.arousal, onChange: (e) => setDraft({ ...draft, emotions: { ...draft.emotions, arousal: Number(e.target.value) } }), style: { flex: 1 } }),
                h('span', { style: { width: 70, fontSize: 11.5, opacity: 0.7 } }, '唤醒 ' + Number(draft.emotions.arousal).toFixed(2)),
              ),
              h('input', { value: draft.emotions.mood, placeholder: '当前情绪词（如：安静 / 不安 / 雀跃）', onChange: (e) => setDraft({ ...draft, emotions: { ...draft.emotions, mood: e.target.value } }), style: field }),
            )),
            panel('激素（示意）', h('div', null,
              ['dopamine', 'oxytocin', 'cortisol', 'adrenaline'].map((k) => h('div', { key: k, style: { marginBottom: 7 } },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11.5, opacity: 0.72, marginBottom: 2 } }, h('span', null, { dopamine: '多巴胺', oxytocin: '催产素', cortisol: '皮质醇', adrenaline: '肾上腺素' }[k]), h('span', null, Math.round(draft.hormones[k]))),
                h('input', { type: 'range', min: 0, max: 100, step: 1, value: draft.hormones[k], onChange: (e) => setDraft({ ...draft, hormones: { ...draft.hormones, [k]: Number(e.target.value) } }), style: { width: '100%' } }),
              )),
            )),
          ),
          h('div', { style: { flex: 1, minWidth: 300, overflow: 'auto' } },
            panel('核心', h('div', null,
              h('div', { style: { fontSize: 11.5, opacity: 0.6, marginBottom: 3 } }, '性格与判断依据'),
              h('textarea', { value: draft.personality || '', onChange: (e) => setDraft({ ...draft, personality: e.target.value }), style: { ...field, minHeight: 56, resize: 'vertical', lineHeight: 1.6 } }),
              h('div', { style: { fontSize: 11.5, opacity: 0.6, margin: '8px 0 3px' } }, '外貌认知'),
              h('textarea', { value: draft.appearance, onChange: (e) => setDraft({ ...draft, appearance: e.target.value }), style: { ...field, minHeight: 56, resize: 'vertical', lineHeight: 1.6 } }),
              h('div', { style: { fontSize: 11.5, opacity: 0.6, margin: '8px 0 3px' } }, '自我认知'),
              h('textarea', { value: draft.selfCognition, onChange: (e) => setDraft({ ...draft, selfCognition: e.target.value }), style: { ...field, minHeight: 70, resize: 'vertical', lineHeight: 1.7 } }),
              h('div', { style: { fontSize: 11.5, opacity: 0.6, margin: '8px 0 3px' } }, '大致经历'),
              h('textarea', { value: draft.experiences, onChange: (e) => setDraft({ ...draft, experiences: e.target.value }), style: { ...field, minHeight: 70, resize: 'vertical', lineHeight: 1.7 } }),
            )),
            panel('情感依赖', h('div', null,
              (draft.attachment || []).map((a, i) => h('div', { key: 'a' + i, style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 } },
                h('span', { style: { flex: 1, fontSize: 12 } }, a.name, h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 8 } }, (a.note || '').slice(0, 20))),
                h('input', { type: 'range', min: 0, max: 100, step: 1, value: a.score, onChange: (e) => setDraft({ ...draft, attachment: draft.attachment.map((x, j) => (j === i ? { ...x, score: Number(e.target.value) } : x)) }), style: { width: 90 } }),
                h('button', { style: { ...btn, padding: '2px 7px', fontSize: 11 }, onClick: () => setDraft({ ...draft, attachment: draft.attachment.filter((_, j) => j !== i) }) }, '删'),
              )),
              h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                h('input', { value: attDraft.name, placeholder: '对谁（角色名）', onChange: (e) => setAttDraft({ ...attDraft, name: e.target.value }), style: { ...field, flex: 1.2 } }),
                h('input', { value: attDraft.note, placeholder: '一句话倾向', onChange: (e) => setAttDraft({ ...attDraft, note: e.target.value }), style: { ...field, flex: 1.6 } }),
                h('button', { style: btn, onClick: addAttachment }, '＋ 记下'),
              ),
            )),
            panel('梦境', h('div', null,
              (draft.dreams || []).slice(-6).reverse().map((d, i) => h('div', { key: i, style: { fontSize: 11.5, opacity: 0.72, padding: '3px 0', lineHeight: 1.6 } }, '· ' + d.text)),
              h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
                h('input', { value: dream, placeholder: '记一个梦（不调模型）', onChange: (e) => setDream(e.target.value), style: { ...field, flex: 1 } }),
                h('button', { style: btn, onClick: addDream }, '记下'),
              ),
            )),
            panel('流萤记忆', h('div', null,
              memErr ? h('div', { style: { color: '#ff9a9a', fontSize: 11.5, marginBottom: 8, lineHeight: 1.6 } }, memErr) : null,
              h('div', { style: { display: 'flex', gap: 6, marginBottom: 8 } },
                h('input', { value: memText, placeholder: '写一条流萤自己记住的事…', onChange: (e) => setMemText(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter') addMemory() }, style: { ...field, flex: 1 } }),
                h('select', { value: memKind, onChange: (e) => setMemKind(e.target.value), style: { ...field, width: 92 } },
                  [['note', '手记'], ['observation', '观察'], ['promise', '承诺'], ['preference', '偏好']].map(([v, n]) => h('option', { key: v, value: v }, n))),
                h('button', { style: btn, disabled: memBusy || !memText.trim(), onClick: addMemory }, memBusy ? '写入中…' : '记住')),
              h('div', { style: { fontSize: 11, opacity: 0.55, margin: '2px 0 4px' } }, '上层索引（跨世界）'),
              mem.index.length === 0
                ? h('div', { style: { fontSize: 11.5, opacity: 0.55, padding: '4px 0 8px' } }, '还没有索引。')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 } },
                  mem.index.slice(-10).reverse().map((it, i) => h('div', { key: 'ix' + i, style: { display: 'flex', gap: 6, alignItems: 'flex-start', background: T.l2, borderRadius: 7, padding: '5px 8px' } },
                    h('div', { style: { flex: 1, fontSize: 11.5, lineHeight: 1.55, minWidth: 0 } },
                      h('div', { style: { opacity: 0.85 } }, String(it.text || '')),
                      h('div', { style: { fontSize: 10, opacity: 0.45, marginTop: 2 } }, [fmtTime(it.at), it.worldId].filter(Boolean).join(' · '))),
                    it.id ? h('button', { style: { ...btn, padding: '1px 6px', fontSize: 10.5 }, onClick: () => delMemory(it) }, '删') : h('span', { style: { fontSize: 9.5, color: T.muted, padding: '1px 4px' } }, '旧记录')))),
              h('div', { style: { fontSize: 11, opacity: 0.55, margin: '2px 0 4px' } }, '最近档案（底层全量）'),
              mem.archive.length === 0
                ? h('div', { style: { fontSize: 11.5, opacity: 0.55, padding: '4px 0' } }, '还没有档案。')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  mem.archive.slice(-8).reverse().map((it, i) => h('div', { key: 'ar' + i, style: { display: 'flex', gap: 6, alignItems: 'flex-start', background: T.l2, borderRadius: 7, padding: '5px 8px' } },
                    h('div', { style: { flex: 1, fontSize: 11.5, lineHeight: 1.55, minWidth: 0, opacity: 0.8 } },
                      h('div', null, (it.speaker ? it.speaker + '：' : '') + String(it.text || '')),
                      h('div', { style: { fontSize: 10, opacity: 0.45, marginTop: 2 } }, [fmtTime(it.at), it.kind].filter(Boolean).join(' · '))),
                    it.id ? h('button', { style: { ...btn, padding: '1px 6px', fontSize: 10.5 }, onClick: () => delMemory(it) }, '删') : h('span', { style: { fontSize: 9.5, color: T.muted, padding: '1px 4px' } }, '档案'))))
            )),
          ),
        ),
      )
    }

    // ── 战斗页 ─────────────────────────────────────────────────────
    function hydrateCombat(s) {
      const src = s || {};
      const profiles = Array.isArray(src.profiles) ? src.profiles.map((p) => ({ ...p })) : [];
      return {
        profiles,
        tendencies: Array.isArray(src.tendencies) ? src.tendencies.slice() : [],
        templates: Array.isArray(src.templates) ? src.templates.map((t) => ({ ...t })) : [],
        activeProfileId: src.activeProfileId || (profiles[0] && profiles[0].id) || '',
      };
    }

    function CombatPage({ show }) {
      const [draft, setDraft] = useState(null);
      const [tendText, setTendText] = useState('');
      const [busy, setBusy] = useState(false);
      const [err, setErr] = useState('');

      const apply = (s) => {
        const d = hydrateCombat(s);
        setDraft(d);
        setTendText(d.tendencies.join('，'));
        return d;
      };

      const load = useCallback(async () => {
        const r = await jget(API + '/combat');
        if (!r.ok) { setErr(r.error || '读不到战斗设定'); return; }
        apply(r.settings);
        setErr('');
      }, []);
      useEffect(() => { load(); }, [load]);

      const patchProfile = (i, k, v) => setDraft((d) => {
        if (!d) return d;
        return { ...d, profiles: d.profiles.map((p, j) => (j === i ? { ...p, [k]: v } : p)) };
      });
      const addProfile = () => {
        if (!draft) return;
        if (draft.profiles.length >= 3) { setErr('最多 3 套数值体系：要加新的，先删掉一套。'); return; }
        const n = draft.profiles.length + 1;
        const p = {
          id: 'sys_custom_' + Date.now().toString(36), name: '体系 ' + n, system: '自定义',
          atkScale: 1, defScale: 200, skillMult: 1.8, critMult: 1.5, moralePenalty: 0.1,
        };
        setDraft({ ...draft, profiles: [...draft.profiles, p], activeProfileId: draft.activeProfileId || p.id });
        setErr('');
      };
      const delProfile = (i) => {
        if (!draft) return;
        if (draft.profiles.length <= 1) { setErr('至少要留一套数值体系。'); return; }
        const profiles = draft.profiles.filter((_, j) => j !== i);
        setDraft({ ...draft, profiles, activeProfileId: profiles.some((p) => p.id === draft.activeProfileId) ? draft.activeProfileId : profiles[0].id });
        setErr('');
      };
      const patchTemplate = (i, k, v) => setDraft((d) => (d
        ? { ...d, templates: d.templates.map((t, j) => (j === i ? { ...t, [k]: v } : t)) }
        : d));
      const addTemplate = () => {
        if (!draft) return;
        const t = { id: 'tpl_custom_' + Date.now().toString(36), name: '崩溃人设 ' + (draft.templates.length + 1), builtin: false, persona: '', language: '', actions: '' };
        setDraft({ ...draft, templates: [...draft.templates, t] });
      };
      const delTemplate = (i) => setDraft((d) => {
        if (!d) return d;
        const t = d.templates[i];
        if (!t || t.builtin) return d;
        return { ...d, templates: d.templates.filter((_, j) => j !== i) };
      });

      const save = async () => {
        if (!draft) return;
        if (draft.profiles.length > 3) { setErr('最多 3 套数值体系。'); return; }
        const tendencies = tendText.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean).slice(0, 30);
        setBusy(true); setErr('');
        const r = await api('POST', '/combat', {
          profiles: draft.profiles.slice(0, 3),
          tendencies,
          templates: draft.templates,
          activeProfileId: draft.activeProfileId,
        });
        setBusy(false);
        if (!r.ok) { setErr(r.error || '保存失败'); return; }
        if (r.settings) apply(r.settings);
        else await load();
        show('战斗设定已保存');
      };

      if (!draft) {
        return h('div', null,
          err
            ? h('div', { style: { color: '#ff9a9a', fontSize: 13, marginBottom: 10, lineHeight: 1.7 } }, '读取战斗设定失败：' + err)
            : h('div', { style: { fontSize: 13, color: T.muted } }, '正在读取战斗设定…'),
          err ? h(Btn, { onClick: load }, '重试') : null);
      }

      return h('div', null,
        h('div', { style: { ...row, marginBottom: 12 } },
          h('div', { style: { fontSize: 14, fontWeight: 600 } }, '战斗模式'),
          h('div', { style: { fontSize: 11, color: T.muted } }, '数值体系最多 3 套；这里只改战斗设定，不动剧情。'),
          h('div', { style: { flex: 1 } }),
          h(Btn, { primary: true, disabled: busy, onClick: save }, busy ? '保存中…' : '保存战斗设定')),
        err ? h('div', { style: { ...card, borderColor: '#b4544f', color: '#ffb3b3', fontSize: 12, lineHeight: 1.7, marginBottom: 12, whiteSpace: 'pre-wrap' } }, err) : null,
        h('div', { style: { ...card, marginBottom: 12 } },
          h('div', { style: { ...row, marginBottom: 10 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, '数值体系'),
            h('div', { style: { fontSize: 11, color: T.muted } }, draft.profiles.length + ' / 3 套'),
            h('div', { style: { flex: 1 } }),
            h(Btn, { small: true, onClick: addProfile }, '＋ 加一套')),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 10 } },
            draft.profiles.map((p, i) => h('div', { key: p.id, style: { background: T.l2, border: '1px solid ' + T.b1, borderRadius: 10, padding: 10 } },
              h('div', { style: { ...row, marginBottom: 8 } },
                h('label', { style: { ...row, gap: 5, cursor: 'pointer', fontSize: 11.5 } },
                  h('input', { type: 'radio', name: 'firefly-active-profile', checked: draft.activeProfileId === p.id, onChange: () => setDraft({ ...draft, activeProfileId: p.id }) }),
                  '启用这套'),
                h('div', { style: { flex: 1 } }),
                h(Btn, { small: true, onClick: () => delProfile(i) }, '删')),
              h(Field, { label: '名称' }, h('input', { value: p.name || '', onChange: (e) => patchProfile(i, 'name', e.target.value), style: input })),
              h(Field, { label: '体系（崩铁 / 原神 / 自定义）' }, h('input', { value: p.system || '', onChange: (e) => patchProfile(i, 'system', e.target.value), style: input })),
              h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
                h(Field, { label: '攻击缩放' }, h('input', { type: 'number', step: 0.1, value: p.atkScale, onChange: (e) => patchProfile(i, 'atkScale', e.target.value), style: input })),
                h(Field, { label: '防御缩放' }, h('input', { type: 'number', step: 10, value: p.defScale, onChange: (e) => patchProfile(i, 'defScale', e.target.value), style: input })),
                h(Field, { label: '技能倍率' }, h('input', { type: 'number', step: 0.1, value: p.skillMult, onChange: (e) => patchProfile(i, 'skillMult', e.target.value), style: input })),
                h(Field, { label: '暴击倍率' }, h('input', { type: 'number', step: 0.1, value: p.critMult, onChange: (e) => patchProfile(i, 'critMult', e.target.value), style: input })),
                h(Field, { label: '士气惩罚（0–0.9）' }, h('input', { type: 'number', step: 0.05, min: 0, max: 0.9, value: p.moralePenalty, onChange: (e) => patchProfile(i, 'moralePenalty', e.target.value), style: input }))))))
        ),
        h('div', { style: { ...card, marginBottom: 12 } },
          h(Field, { label: '倾向列表（逗号分隔）' }, h('input', { value: tendText, onChange: (e) => setTendText(e.target.value), placeholder: '冷漠，热血，谨慎，疯癫，守序，自由', style: input })),
          h('div', { style: { fontSize: 11, color: T.muted, lineHeight: 1.7 } }, '这些词会喂给崩溃判定：同一角色在不同副本里可以偏向不同倾向。')),
        h('div', { style: { ...card } },
          h('div', { style: { ...row, marginBottom: 10 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, '崩溃人设模板'),
            h('div', { style: { fontSize: 11, color: T.muted } }, '内置模板不能删；可照着加一套再改。'),
            h('div', { style: { flex: 1 } }),
            h(Btn, { small: true, onClick: addTemplate }, '＋ 加一套')),
          draft.templates.map((t, i) => h('div', { key: t.id, style: { background: T.l2, border: '1px solid ' + T.b1, borderRadius: 10, padding: 10, marginBottom: 8 } },
            h('div', { style: { ...row, marginBottom: 8 } },
              h('input', { value: t.name || '', onChange: (e) => patchTemplate(i, 'name', e.target.value), style: { ...input, flex: 1 } }),
              h(Btn, { small: true, disabled: busy, onClick: save }, busy ? '保存中…' : '保存这套'),
              t.builtin
                ? h('span', { style: { fontSize: 10, padding: '1px 7px', borderRadius: 20, border: '1px solid ' + T.b1, color: T.muted } }, '内置')
                : h(Btn, { small: true, onClick: () => delTemplate(i) }, '删')),
            h(Field, { label: '人设（崩溃时她变成谁）' }, h('textarea', { value: t.persona || '', onChange: (e) => patchTemplate(i, 'persona', e.target.value), rows: 3, style: { ...input, resize: 'vertical', lineHeight: 1.6 } })),
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
              h(Field, { label: '语言风格' }, h('textarea', { value: t.language || '', onChange: (e) => patchTemplate(i, 'language', e.target.value), rows: 3, style: { ...input, resize: 'vertical', lineHeight: 1.6 } })),
              h(Field, { label: '行为' }, h('textarea', { value: t.actions || '', onChange: (e) => patchTemplate(i, 'actions', e.target.value), rows: 3, style: { ...input, resize: 'vertical', lineHeight: 1.6 } }))))))
      );
    }

    function WorldPage({ boot, show, onEnter }) {
      const [list, setList] = useState([])
      const [sel, setSel] = useState('')
      const [detail, setDetail] = useState(null)
      const [busy, setBusy] = useState(false)
      const [newName, setNewName] = useState('')
      const [draft, setDraft] = useState({ name: '', worldview: '', difficulty: '标准' })
      const [subDraft, setSubDraft] = useState({ name: '', goal: '', plot: '', difficulty: '标准' })
      const [saveName, setSaveName] = useState('')
      const [confirmWorld, setConfirmWorld] = useState(false)
      const [confirmSave, setConfirmSave] = useState('')
      const [charPick, setCharPick] = useState('')
      const [avatarBusy, setAvatarBusy] = useState(false)
      const [bgBusy, setBgBusy] = useState(false)
      const [mapOpen, setMapOpen] = useState('')
      const [mapDraft, setMapDraft] = useState({ name: '', note: '' })
      const [mem, setMem] = useState(null)
      const [memPid, setMemPid] = useState('')
      const [playerPid, setPlayerPid] = useState('')
      const [sconf, setSconf] = useState(null)

      const loadOne = useCallback(async (id) => {
        if (!id) { setDetail(null); setMem(null); return }
        const d = await jget(API + '/world?id=' + encodeURIComponent(id))
        if (!d.ok) { setDetail(null); show('读取世界失败：' + d.error, 'error'); return }
        setDetail(d)
        setPlayerPid(d.world.playerPersonaId || '')
        setDraft({ name: d.world.name || '', worldview: d.world.worldview || '', difficulty: d.world.difficulty || '标准' })
      }, [show])

      const loadMem = useCallback(async (id, pid) => {
        if (!id) { setMem(null); return }
        const q = '/world/memory?worldId=' + encodeURIComponent(id) + '&limit=50' + (pid ? '&personaId=' + encodeURIComponent(pid) : '')
        const r = await jget(API + q)
        if (r.ok) setMem(r)
      }, [])

      const refresh = useCallback(async (pick) => {
        const r = await jget(API + '/worlds')
        if (!r.ok) { show('读取世界失败：' + r.error, 'error'); return }
        const items = r.items || []
        setList(items)
        const id = pick !== undefined ? pick : (sel || (items[0] && items[0].id) || '')
        setSel(id)
        await loadOne(id)
      }, [sel, loadOne, show])

      useEffect(() => { refresh(undefined) /* eslint-disable-next-line */ }, [])
      useEffect(() => { if (sel) loadMem(sel, memPid) }, [sel, memPid, loadMem])
      useEffect(() => { jget(API + '/search').then((r) => { if (r.ok) setSconf(r.config) }) }, [])
      useEffect(() => { if (!confirmWorld) return undefined; const t = setTimeout(() => setConfirmWorld(false), 15000); return () => clearTimeout(t) }, [confirmWorld])
      useEffect(() => { if (!confirmSave) return undefined; const t = setTimeout(() => setConfirmSave(''), 15000); return () => clearTimeout(t) }, [confirmSave])

      const post = async (body) => {
        setBusy(true)
        const r = await api('POST', '/worlds', body)
        setBusy(false)
        if (!r.ok) { show(r.error || '操作失败', 'error'); return null }
        return r
      }

      const createWorld = async () => {
        const r = await post({ op: 'create', name: newName.trim() })
        if (r) { setNewName(''); await refresh(r.item.id); show('世界已创建：' + r.item.name) }
      }
      const saveWorld = async () => {
        const r = await post({ op: 'update', id: sel, patch: draft })
        if (r) { await refresh(sel); show('世界观已保存') }
      }
      const removeWorld = async () => {
        if (!confirmWorld) { setConfirmWorld(true); show('再点一次「确认删除世界」——会连同副本与存档一起删'); return }
        const r = await post({ op: 'delete', id: sel })
        setConfirmWorld(false)
        if (r) { await refresh(''); show('世界已删除') }
      }
      const addSub = async () => {
        const r = await post({ op: 'subworld_add', id: sel, item: subDraft })
        if (r) { setSubDraft({ name: '', goal: '', plot: '', difficulty: '标准' }); await refresh(sel); show('副本已添加') }
      }
      const toggleSub = async (s) => { const r = await post({ op: 'subworld_update', id: sel, sid: s.id, patch: { status: s.status === 'done' ? 'open' : 'done' } }); if (r) await refresh(sel) }
      const delSub = async (s) => { const r = await post({ op: 'subworld_delete', id: sel, sid: s.id }); if (r) { await refresh(sel); show('副本已删除') } }
      const addChar = async () => {
        if (!charPick) return show('先选一个人设', 'error')
        const r = await post({ op: 'character_add', id: sel, item: { personaId: charPick } })
        if (r) { setCharPick(''); await refresh(sel); show('已邀请进世界') }
      }
      const delChar = async (pid) => { const r = await post({ op: 'character_remove', id: sel, personaId: pid }); if (r) await refresh(sel) }
      const addSave = async () => {
        const r = await api('POST', '/worlds', { op: 'save_create', id: sel, name: saveName.trim(), note: '' })
        if (!r.ok) { show('存档失败：' + r.error, 'error'); return }
        setSaveName(''); await refresh(sel); show('已存档（含对话、记忆、世界线与流萤状态）')
      }
      const loadSave = async (sv) => {
        const fullSnap = !!(sv.hasTurnsSnap || (sv.state && (typeof sv.state.turnsText === 'string' || sv.state.memoryBySub || sv.state.memory)))
        if (!window.confirm(fullSnap
          ? '读档会把对话记录、记忆和世界线恢复到存档那一刻。继续？'
          : '读档只会恢复世界线、副本和流萤状态；这条旧存档没有对话快照，对话不会回滚。继续？')) return
        const r = fullSnap
          ? await api('POST', '/world/save/load', { worldId: sel, saveId: sv.id })
          : await api('POST', '/worlds', { op: 'save_load', id: sel, saveId: sv.id })
        if (!r.ok) { show('读档失败：' + r.error, 'error'); return }
        await refresh(sel)
        show('已回到存档「' + sv.name + '」')
      }
      const delSave = async (sv) => {
        if (confirmSave !== sv.id) { setConfirmSave(sv.id); show('再点一次存档上的「确认删除」'); return }
        const r = await post({ op: 'save_delete', id: sel, saveId: sv.id })
        setConfirmSave('')
        if (r) { await refresh(sel); show('存档已删除') }
      }
      const renameSave = async (sv) => {
        const v = window.prompt('改存档名', sv.name)
        if (v == null) return
        const r = await post({ op: 'save_update', id: sel, saveId: sv.id, patch: { name: v.trim() } })
        if (r) { await refresh(sel); show('存档改名了') }
      }
      const newGoal = async (s) => {
        const v = window.prompt('给这个副本设新目标', s.goal || '')
        if (v == null) return
        const r = await post({ op: 'subworld_update', id: sel, sid: s.id, patch: { goal: v.trim(), status: 'open' } })
        if (r) { await refresh(sel); show('新目标设好了') }
      }
      const renameSub = async (s) => {
        const v = window.prompt('副本改名', s.name)
        if (v == null) return
        const r = await post({ op: 'subworld_update', id: sel, sid: s.id, patch: { name: v.trim() } })
        if (r) { await refresh(sel); show('副本改名了') }
      }
      const aiScript = async (s) => {
        const req = window.prompt('想让剧本往哪走？（可空，模型会结合世界/副本写大纲）', '')
        if (req == null) return
        setBusy(true)
        const r = await api('POST', '/world/script', { worldId: sel, subworldId: s.id, requirement: req })
        setBusy(false)
        if (!r.ok) { show('写剧本失败：' + r.error, 'error'); return }
        await refresh(sel)
        show('剧本大纲已写进这个副本的「剧情要求」')
      }
      const pickAvatar = async (e) => {
        const f = e.target.files && e.target.files[0]
        try { e.target.value = '' } catch { /* ignore */ }
        if (!f || !sel) return
        setAvatarBusy(true)
        const up = await uploadImage('avatar', f, '', '世界头像')
        setAvatarBusy(false)
        if (!up.ok) { show('头像上传失败：' + up.error, 'error'); return }
        const url = API + '/media?p=avatar&name=' + encodeURIComponent(up.file.name)
        const r = await post({ op: 'update', id: sel, patch: { avatar: url } })
        if (r) { await refresh(sel); show('世界头像已更新') }
      }
      const pickBackground = async (e) => {
        const f = e.target.files && e.target.files[0]
        try { e.target.value = '' } catch { /* ignore */ }
        if (!f || !sel) return
        setBgBusy(true)
        const up = await uploadImage('asset', f, '', '世界背景')
        setBgBusy(false)
        if (!up.ok) { show('背景上传失败：' + up.error, 'error'); return }
        const url = API + '/media?p=asset&name=' + encodeURIComponent(up.file.name)
        const r = await post({ op: 'update', id: sel, patch: { background: url } })
        if (r) { await refresh(sel); show('世界背景已更新') }
      }
      const saveMap = async (s, nodes) => {
        const r = await post({ op: 'subworld_update', id: sel, sid: s.id, patch: { map: nodes } })
        if (r) await refresh(sel)
      }
      const addMapNode = async (s) => {
        const name = mapDraft.name.trim()
        if (!name) { show('先写节点名', 'error'); return }
        await saveMap(s, [...(s.map || []), { name, note: mapDraft.note.trim() }])
        setMapDraft({ name: '', note: '' })
      }
      const delMapNode = async (s, nodeId) => {
        await saveMap(s, (s.map || []).filter((n) => n.id !== nodeId))
      }
      const setCurrentNode = async (s, nodeId) => {
        await saveMap(s, (s.map || []).map((n) => ({ ...n, current: n.id === nodeId })))
        show('当前节点已更新')
      }
      const settleSub = async (s) => {
        setBusy(true)
        const r = await api('POST', '/world/settle', { worldId: sel, subworldId: s.id })
        setBusy(false)
        if (!r.ok) { show('结算失败：' + r.error, 'error'); return }
        show(r.item ? '已结算：' + String(r.item.text || '').slice(0, 36) + '…' : '这场没有可结算的内容')
        await loadMem(sel, memPid)
      }
      const saveSearch = async () => {
        if (!sconf) return
        const r = await api('POST', '/search', { patch: sconf })
        if (!r.ok) { show('保存失败：' + r.error, 'error'); return }
        setSconf(r.config)
        show(r.config.enabled ? '联网取材已开启（自动档每 ' + r.config.intervalMin + ' 分钟一次）' : '联网取材已关闭')
      }

      const personas = boot.personas || []
      const pmap = {}
      for (const p of personas) pmap[p.id] = p.name

      const field = { width: '100%', boxSizing: 'border-box', padding: '7px 9px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(10,14,26,0.55)', color: 'inherit', fontSize: 12.5 }
      const btn = { padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(91,141,239,0.18)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' }
      const small = { ...btn, padding: '3px 8px', fontSize: 11.5, background: 'transparent' }
      const glass = {
        position: 'relative', height: 'calc(100% - 20px)', margin: 10, borderRadius: 20, overflow: 'hidden',
        border: '1px solid rgba(255,255,255,0.08)',
        background: 'rgba(10,14,26,0.30)',
        boxShadow: '0 24px 70px rgba(0,0,0,0.42)', color: '#e6eaf2', display: 'flex', flexDirection: 'column',
      }
      const COLLAPSED = ['角色（邀请进世界）', '存档', '记忆（世界 / 角色 / 流萤上层）', '联网取材（全局，默认关）']
      const panel = (title, children) => h(Section, { title, defaultOpen: !COLLAPSED.includes(title) }, children)

      return h('div', { style: glass },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid rgba(150,180,255,0.10)', background: 'rgba(12,16,28,0.30)' } },
          h('span', { style: { fontWeight: 700, fontSize: 14 } }, '世界'),
          h('span', { style: { fontSize: 11.5, opacity: 0.6 } }, '流萤与开拓者的开拓征程'),
          h('div', { style: { flex: 1 } }),
          h('input', { value: newName, placeholder: '新世界名字（可空）', onChange: (e) => setNewName(e.target.value), style: { ...field, width: 180 } }),
          h('button', { style: btn, disabled: busy, onClick: createWorld }, '＋ 新建世界'),
        ),
        h('div', { style: { flex: 1, minHeight: 0, display: 'flex' } },
          h('div', { style: { width: 220, flexShrink: 0, borderRight: '1px solid rgba(255,255,255,0.07)', overflow: 'auto', padding: 8 } },
            list.length === 0 ? h('div', { style: { fontSize: 12, opacity: 0.6, padding: 10 } }, '还没有世界。建一个吧。') : null,
            list.map((w) => h('button', {
              key: w.id, onClick: () => { setSel(w.id); loadOne(w.id); setMapOpen('') },
              style: { display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', marginBottom: 4, borderRadius: 10, border: 'none', cursor: 'pointer', background: sel === w.id ? 'rgba(91,141,239,0.20)' : 'transparent', color: 'inherit' },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                w.avatar
                  ? h('img', { src: w.avatar, style: { width: 22, height: 22, borderRadius: 7, objectFit: 'cover', flexShrink: 0 } })
                  : h('span', { style: { fontSize: 14, opacity: 0.7 } }, '🪐'),
                h('div', { style: { minWidth: 0 } },
                  h('div', { style: { fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, w.name),
                  h('div', { style: { fontSize: 10.5, opacity: 0.55, marginTop: 2 } }, `副本 ${w.subworlds} · 角色 ${w.characters} · 存档 ${w.saves}`),
                ),
              ),
            )),
          ),
          h('div', { style: { flex: 1, minWidth: 0, overflow: 'auto', padding: '12px 16px' } },
            !detail ? h('div', { style: { fontSize: 12.5, opacity: 0.6, padding: 20 } }, list.length ? '选一个世界' : '左侧先建一个世界。')
              : h('div', null,
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 } },
                  h('label', { title: '换世界头像（星球图）', style: { width: 52, height: 52, borderRadius: 14, overflow: 'hidden', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(10,14,26,0.5)' } },
                    detail.world.avatar
                      ? h('img', { src: detail.world.avatar, style: { width: '100%', height: '100%', objectFit: 'cover' } })
                      : h('span', { style: { fontSize: 20, opacity: 0.7 } }, avatarBusy ? '…' : '🪐'),
                    h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onChange: pickAvatar }),
                  ),
                  h('input', { value: draft.name, onChange: (e) => setDraft({ ...draft, name: e.target.value }), style: { ...field, flex: 1, fontSize: 14, fontWeight: 600 } }),
                  h('label', { title: '换世界背景（图片或视频，进演绎时生效）', style: { ...small, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, padding: '7px 10px' } },
                    bgBusy ? '…' : (detail.world.background ? '背景 ✓' : '＋ 世界背景'),
                    h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm', style: { display: 'none' }, onChange: pickBackground })),
                  h('select', { value: draft.difficulty, onChange: (e) => setDraft({ ...draft, difficulty: e.target.value }), style: { ...field, width: 110 } },
                    ['轻松', '标准', '困难', '噩梦', '战斗'].map((d) => h('option', { key: d, value: d }, d))),
                  h('button', { style: btn, disabled: busy, onClick: saveWorld }, '保存'),
                  detail.subworlds && detail.subworlds.length ? h('button', { style: { ...btn, background: 'rgba(122,199,176,0.22)' }, onClick: () => onEnter(sel, ((detail.subworlds || []).find((s) => (s.map || []).some((n) => n.current)) || detail.subworlds[0]).id) }, '进入世界') : null,
                  h('button', { style: { ...btn, background: 'rgba(255,90,90,0.18)' }, onClick: removeWorld }, confirmWorld ? '确认删除世界' : '删除世界'),
                ),
                panel('世界观', h('textarea', { value: draft.worldview, onChange: (e) => setDraft({ ...draft, worldview: e.target.value }), placeholder: '写下这个世界的规则、地点、冲突与基调…', style: { ...field, minHeight: 90, resize: 'vertical', lineHeight: 1.7 } })),
                panel('副本（子会话）', h('div', null,
                  (detail.subworlds || []).map((s) => h('div', { key: s.id, style: { marginBottom: 6 } },
                    h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', borderRadius: 8, background: 'rgba(10,14,26,0.35)' } },
                      h('span', { style: { flex: 1, fontSize: 12.5 } }, s.name,
                        s.status === 'done' ? h('span', { style: { fontSize: 10.5, color: '#7ac7b0', marginLeft: 8 } }, '✓ 目的达成') : h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 8 } }, s.difficulty),
                        (() => { const cur = (s.map || []).find((n) => n.current); return cur ? h('span', { style: { fontSize: 10.5, color: '#9ec1ff', marginLeft: 8 } }, '当前：' + cur.name) : null })()),
                      s.status === 'done' ? h('button', { style: small, onClick: () => newGoal(s) }, '设新目标') : null,
                      h('button', { style: { ...small, background: 'rgba(122,199,176,0.22)' }, onClick: () => onEnter(sel, s.id) }, '进入'),
                      h('button', { style: small, onClick: () => settleSub(s) }, '结算'),
                      h('button', { style: small, onClick: () => aiScript(s) }, 'AI 写剧本'),
                      h('button', { style: small, onClick: () => setMapOpen(mapOpen === s.id ? '' : s.id) }, '地图 ' + (s.map || []).length),
                      h('button', { style: small, onClick: () => toggleSub(s) }, s.status === 'done' ? '重开' : '目的达成'),
                      h('button', { style: small, onClick: () => delSub(s) }, '删除'),
                    ),
                    mapOpen === s.id ? h('div', { style: { padding: '6px 8px', borderRadius: 8, background: 'rgba(10,14,26,0.30)', marginTop: 2 } },
                      (s.map || []).length === 0 ? h('div', { style: { fontSize: 11.5, opacity: 0.55, marginBottom: 4 } }, '还没有地图节点。') : null,
                      (s.map || []).map((n) => h('div', { key: n.id, style: { display: 'flex', gap: 6, alignItems: 'center', padding: '2px 0' } },
                        h('span', { style: { flex: 1, fontSize: 12, color: n.current ? '#9ec1ff' : undefined } }, (n.current ? '★ ' : '') + n.name, n.note ? h('span', { style: { opacity: 0.55, fontSize: 10.5, marginLeft: 6 } }, n.note) : null),
                        h('button', { style: small, onClick: () => setCurrentNode(s, n.id) }, n.current ? '当前' : '设为当前'),
                        h('button', { style: small, onClick: () => delMapNode(s, n.id) }, '删'),
                      )),
                      h('div', { style: { display: 'flex', gap: 6, marginTop: 4 } },
                        h('input', { placeholder: '节点名', value: mapDraft.name, onChange: (e) => setMapDraft({ ...mapDraft, name: e.target.value }), style: { ...field, flex: 1.2 } }),
                        h('input', { placeholder: '备注（可空）', value: mapDraft.note, onChange: (e) => setMapDraft({ ...mapDraft, note: e.target.value }), style: { ...field, flex: 1.6 } }),
                        h('button', { style: btn, onClick: () => addMapNode(s) }, '＋ 节点'),
                      ),
                      h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 } },
                        h('span', { style: { fontSize: 11, opacity: 0.6 } }, '难度'),
                        h('select', {
                          value: s.difficulty, onChange: async (e) => {
                            const r = await post({ op: 'subworld_update', id: sel, sid: s.id, patch: { difficulty: e.target.value } })
                            if (r) { await refresh(sel); show('难度已改') }
                          }, style: { ...field, width: 100 },
                        }, ['轻松', '标准', '困难', '噩梦', '战斗'].map((d) => h('option', { key: d, value: d }, d))),
                        h('button', { style: small, onClick: () => renameSub(s) }, '改名'),
                      ),
                    ) : null,
                  )),
                  h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 8 } },
                    h('input', { placeholder: '副本名', value: subDraft.name, onChange: (e) => setSubDraft({ ...subDraft, name: e.target.value }), style: field }),
                    h('input', { placeholder: '目的（达成什么）', value: subDraft.goal, onChange: (e) => setSubDraft({ ...subDraft, goal: e.target.value }), style: field }),
                    h('input', { placeholder: '剧情要求', value: subDraft.plot, onChange: (e) => setSubDraft({ ...subDraft, plot: e.target.value }), style: field }),
                    h('select', { value: subDraft.difficulty, onChange: (e) => setSubDraft({ ...subDraft, difficulty: e.target.value }), style: field },
                      ['轻松', '标准', '困难', '噩梦', '战斗'].map((d) => h('option', { key: d, value: d }, '难度：' + d))),
                    h('button', { style: btn, disabled: busy, onClick: addSub }, '＋ 添加副本'),
                  ),
                )),
                panel('角色（邀请进世界）', h('div', null,
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 } },
                    h('span', { style: { fontSize: 11.5, opacity: 0.65, flexShrink: 0 } }, '我是谁（开拓者）'),
                    h('select', {
                      value: playerPid,
                      onChange: async (e) => {
                        const v = e.target.value
                        setPlayerPid(v)
                        const r = await post({ op: 'update', id: sel, patch: { playerPersonaId: v } })
                        if (r) show(v ? '你的角色已绑定' : '已解绑玩家角色')
                      },
                      style: { ...field, flex: 1 },
                    },
                      h('option', { value: '' }, '未绑定（自动档只能自由发挥）'),
                      personas.map((p) => h('option', { key: p.id, value: p.id }, p.name))),
                  ),
                  (detail.world.characters || []).map((c) => h('div', { key: c.personaId, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', borderRadius: 8, background: 'rgba(10,14,26,0.35)', marginBottom: 4 } },
                    h('span', { style: { flex: 1, fontSize: 12.5 } }, pmap[c.personaId] || c.personaId),
                    h('button', { style: small, onClick: () => delChar(c.personaId) }, '移出'),
                  )),
                  h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
                    h('select', { value: charPick, onChange: (e) => setCharPick(e.target.value), style: { ...field, flex: 1 } },
                      h('option', { value: '' }, '选一个人设…'),
                      personas.map((p) => h('option', { key: p.id, value: p.id }, p.name))),
                    h('button', { style: btn, disabled: busy || !charPick, onClick: addChar }, '邀请'),
                  ),
                )),
                panel('存档', h('div', null,
                  (detail.saves || []).map((sv) => h('div', { key: sv.id, style: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', borderRadius: 8, background: 'rgba(10,14,26,0.35)', marginBottom: 4 } },
                    h('span', { style: { flex: 1, fontSize: 12.5 } }, sv.name, h('span', { style: { fontSize: 10.5, opacity: 0.5, marginLeft: 8 } }, (sv.state && (sv.state.turnsText || sv.state.memoryBySub) ? '含对话快照 · ' : sv.state ? '旧快照（不含对话）· ' : '旧存档 · ') + String(sv.createdAt || '').slice(0, 16).replace('T', ' '))),
                    h('button', { style: small, disabled: !(sv.hasTurnsSnap || sv.state), onClick: () => loadSave(sv) }, '读档'),
                    h('button', { style: small, onClick: () => renameSave(sv) }, '改名'),
                    h('button', { style: { ...small, background: confirmSave === sv.id ? 'rgba(255,90,90,0.35)' : 'transparent' }, onClick: () => delSave(sv) }, confirmSave === sv.id ? '确认删除' : '删除'),
                  )),
                  h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
                    h('input', { placeholder: '存档名（可空）', value: saveName, onChange: (e) => setSaveName(e.target.value), style: { ...field, flex: 1 } }),
                    h('button', { style: btn, disabled: busy, onClick: addSave }, '＋ 存档'),
                  ),
                )),
                panel('记忆（世界 / 角色 / 流萤上层）', h('div', null,
                  h('div', { style: { fontSize: 11.5, opacity: 0.65, marginBottom: 6 } },
                    mem ? `世界层 ${mem.world.length} 条 · 流萤上层 ${mem.fireflyIndex.length} 条${mem.character ? ` · 角色 ${mem.character.length} 条` : ''}` : '读取中…'),
                  h('div', { style: { display: 'flex', gap: 6, marginBottom: 6 } },
                    h('select', { value: memPid, onChange: (e) => setMemPid(e.target.value), style: { ...field, flex: 1 } },
                      h('option', { value: '' }, '看角色记忆…'),
                      personas.map((p) => h('option', { key: p.id, value: p.id }, p.name))),
                    h('button', { style: small, onClick: () => loadMem(sel, memPid) }, '刷新')),
                  (mem && mem.world ? mem.world.slice(-5) : []).map((m, i) => h('div', { key: 'w' + i, style: { fontSize: 11.5, opacity: 0.7, padding: '2px 0', lineHeight: 1.6 } },
                    m.kind === 'line' ? `${m.speaker || '角色'}：${m.text}` : m.text)),
                  (mem && mem.character ? mem.character.slice(-5) : []).map((m, i) => h('div', { key: 'c' + i, style: { fontSize: 11.5, opacity: 0.62, padding: '2px 0', lineHeight: 1.6 } },
                    `〔${m.speaker}〕${m.text}`)),
                  (mem && mem.fireflyIndex ? mem.fireflyIndex.slice(-3) : []).map((m, i) => h('div', { key: 'f' + i, style: { fontSize: 11.5, color: '#c9d6ff', padding: '2px 0', lineHeight: 1.6 } },
                    '· ' + String(m.text || '').slice(0, 80))),
                )),
                panel('联网取材（全局，默认关）', h('div', null,
                  sconf ? h('div', null,
                    h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, marginBottom: 6, opacity: 0.85 } },
                      h('input', { type: 'checkbox', checked: !!sconf.enabled, onChange: (e) => setSconf({ ...sconf, enabled: e.target.checked }) }),
                      '开启：自动档每 ' + (sconf.intervalMin || 3) + ' 分钟取一次素材'),
                    h('div', { style: { display: 'grid', gridTemplateColumns: '110px 1fr', gap: 6 } },
                      h('select', { value: sconf.provider, onChange: (e) => setSconf({ ...sconf, provider: e.target.value }), style: field },
                        h('option', { value: 'searxng' }, 'SearXNG'), h('option', { value: 'tavily' }, 'Tavily'), h('option', { value: 'bing' }, 'Bing（免 key，国内可直连）')),
                      h('input', { placeholder: sconf.provider === 'tavily' ? '（Tavily 用环境变量，不填地址）' : 'SearXNG 地址，如 https://searx.example.com', value: sconf.endpoint, disabled: sconf.provider === 'tavily', onChange: (e) => setSconf({ ...sconf, endpoint: e.target.value }), style: field }),
                      h('input', { placeholder: 'Tavily key 的环境变量名', value: sconf.apiKeyEnv, disabled: sconf.provider !== 'tavily', onChange: (e) => setSconf({ ...sconf, apiKeyEnv: e.target.value }), style: field }),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('input', { type: 'number', min: 1, max: 240, value: sconf.intervalMin, onChange: (e) => setSconf({ ...sconf, intervalMin: Number(e.target.value) }), style: { ...field, width: 70 } }),
                        h('input', { placeholder: '数据偏好（如：雪原 科幻 氛围）', value: sconf.prefs, onChange: (e) => setSconf({ ...sconf, prefs: e.target.value }), style: { ...field, flex: 1 } })),
                    ),
                    h('div', { style: { display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' } },
                      h('button', { style: btn, onClick: saveSearch }, '保存联网设置'),
                      h('span', { style: { fontSize: 11, opacity: 0.5 } }, '关着的时候完全不联网')),
                  ) : h('div', { style: { fontSize: 11.5, opacity: 0.55 } }, '读取中…'),
                )),
              ),
          ),
        ),
      )
    }

    function PlayerPage({ boot, reload, show }) {
      const personas = boot.personas || [];
      const [pid, setPid] = useState((boot.player && boot.player.personaId) || '');
      const [busy, setBusy] = useState(false);
      const pfield = { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(10,14,26,0.62)', color: 'inherit', fontSize: 13 };
      const pbtn = { padding: '7px 13px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(91,141,239,0.20)', color: 'inherit', fontSize: 12.5, cursor: 'pointer' };
      const save = async () => {
        setBusy(true);
        const r = await api('POST', '/config', { player: { personaId: pid } });
        setBusy(false);
        if (!r.ok) { show(r.error, 'error'); return; }
        const hit = personas.find((p) => p.id === pid);
        show('已绑定：' + (hit ? hit.name : '未绑定'));
        reload();
      };
      return h('div', { style: { maxWidth: 620 } },
        h('div', { style: { ...card, marginBottom: 12 } },
          h(Field, { label: '我是谁（全局玩家身份）', hint: '房间、演绎、战斗默认用这个身份；世界里的单独绑定会覆盖它。' },
            h('select', { value: pid, onChange: (e) => setPid(e.target.value), style: pfield },
              h('option', { value: '' }, '（未绑定，用世界里的默认）'),
              personas.map((p) => h('option', { key: p.id, value: p.id }, p.name + (p.builtin ? '（内置）' : ''))))),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 } },
            h('button', { style: pbtn, disabled: busy, onClick: save }, busy ? '保存中…' : '保存绑定'),
            h('span', { style: { fontSize: 11.5, opacity: 0.6 } }, '只影响「你以谁的身份行动」，不改变角色人设。'))),
        h('div', { style: { fontSize: 11.5, opacity: 0.62, lineHeight: 1.9 } },
          '· 绑定后，演绎输入框会以这个身份发言；战斗里也以这个身份入场（只有 HP）。',
          h('br'), '· 房间里发图会用你的表情图库；没绑定时才回退当前角色图库。',
          h('br'), '· 世界页里的「我是谁（开拓者）」是该世界的单独覆盖，优先生效。'));
    }

    function Shell() {
      const [tab, setTab] = useState('rooms');
      const [room, setRoom] = useState('room1');
      const [boot, setBoot] = useState(null);
      const [bootErr, setBootErr] = useState('');
      const [toast, setToast] = useState(null);
      const [memFocus, setMemFocus] = useState(null);
      const [stageTarget, setStageTarget] = useState(null);
      const [fs, setFs] = useState(true);
      const [showMeta, setShowMeta] = useState(false);
      const toastTimer = useRef(0);
      const bgm = useBgm();
      useFireflyDark();

      const show = useCallback((text, kind) => {
        setToast({ text, kind: kind || 'info' });
        clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), 4000);
      }, []);

      const reload = useCallback(async () => {
        const r = await jget(API + '/bootstrap');
        if (!r.ok) { setBootErr(r.error || '读不到插件数据'); return false; }
        CSRF = r.csrf || '';
        setBoot(r);
        setBootErr('');
        return true;
      }, []);

      useEffect(() => { reload(); }, [reload]);

      // 全屏接管：插件打开时盖住整页（含 DSH 侧栏），退出时还原滚动。
      useEffect(() => {
        if (!fs) return undefined;
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = prev; };
      }, [fs]);

      // 卸载/切走时收尾：停掉全局 BGM，清掉 toast 计时器。
      useEffect(() => () => {
        try { if (window.__FIREFLY_AUDIO__) window.__FIREFLY_AUDIO__.pause(); } catch { /* ignore */ }
        clearTimeout(toastTimer.current);
      }, []);

      const openSession = useCallback(async (s) => {
        if (!s) return;
        const patch = s.room === 'room2'
          ? { room2: { sessionId: s.id, cast: s.cast || [] } }
          : { room1: { sessionId: s.id, personaId: (s.cast || [])[0] || '' } };
        const r = await api('POST', '/config', { rooms: patch });
        if (!r.ok) { show(r.error, 'error'); return; }
        setRoom(s.room === 'room2' ? 'room2' : 'room1');
        setTab('rooms');
        await reload();
      }, [reload, show]);

      if (!boot) {
        return h('div', { style: { padding: 40, color: T.muted, fontSize: 13 } },
          bootErr
            ? h('div', null, '流萤没能启动：' + bootErr, h('div', { style: { marginTop: 10 } }, h(Btn, { onClick: reload }, '重试')))
            : '流萤正在打开…');
      }

      const personas = boot.personas || [];
      const sessions = boot.sessions || [];
      const assets = boot.assets || [];
      const pmap = byId(personas);

      const page = (() => {
        if (tab === 'worlds') return h(WorldPage, { boot, show, onEnter: (worldId, subworldId) => { setStageTarget({ worldId, subworldId }); setTab('stage') } })
        if (tab === 'stage') return h(StagePage, { boot, show, target: stageTarget, onExit: () => setTab('worlds') })
        if (tab === 'combat') return h(CombatPage, { show })
        if (tab === 'body') return h(BodyPage, { show, reload })
        if (tab === 'rooms') {
          return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
            h('div', { style: { ...row, marginBottom: 12, flex: '0 0 auto' } },
              h(Btn, { primary: room === 'room1', onClick: () => setRoom('room1') }, '房间一 · 对谈'),
              h(Btn, { primary: room === 'room2', onClick: () => setRoom('room2') }, '房间二 · 剧场'),
              h('div', { style: { flex: 1 } }),
              h('div', { style: { fontSize: 11, color: 'rgba(238,242,255,0.78)' } }, '只写虚构成年人 · 18+')),
            room === 'room1'
              ? h(Room1, { boot, personas, sessions, assets, pmap, reload, show, go: setTab, onMemory: (f) => { setMemFocus(f); setTab('memory'); }, bgm })
              : h(Room2, { boot, personas, sessions, assets, pmap, reload, show, bgm }),
          );
        }
        if (tab === 'sessions') return h(SessionsPage, { sessions, pmap, reload, show, openSession });
        if (tab === 'personas') return h(PersonasPage, { personas, reload, show });
        if (tab === 'memory') return h(MemoryPage, { sessions, personas, pmap, focus: memFocus, show, reload });
        if (tab === 'stickers') return h(StickersPage, { personas, show, reload });
        if (tab === 'backgrounds') return h(BackgroundsPage, { assets, boot, reload, show });
        if (tab === 'music') return h(MusicPage, { assets, boot, reload, show, bgm });
        if (tab === 'templates') return h(TemplatesPage, { boot, reload, show });
        if (tab === 'api') return h(ApiPage, { boot, reload, show });
        if (tab === 'player') return h(PlayerPage, { boot, reload, show });
        return null;
      })();

      // 所有页签统一：星空底不动，内容以玻璃面板浮在上面。
      const roomCfg = boot.rooms[room] || {};
      const wallName = String(roomCfg.wallpaper || '').replace(/^asset:/, '') || defaultWall(assets);
      const headColor = '#eef2ff';
      const headMuted = 'rgba(232,238,255,0.66)';
      const tabLine = 'rgba(255,255,255,0.12)';

      return h('div', {
        id: 'firefly-root',
        style: {
          ...(fs
            ? { position: 'fixed', inset: 0, zIndex: 1000, width: '100vw', height: '100vh' }
            : { position: 'relative', height: '100%' }),
          minHeight: 0,
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          background: '#0b1020',
          color: headColor, fontSize: 13,
        },
      },
        // 焦点可见：浅色玻璃底上不能只靠浏览器默认。
        h('style', null,
          '#firefly-root input:focus-visible, #firefly-root textarea:focus-visible, #firefly-root select:focus-visible {'
          + ' outline: 2px solid #7c96ff; outline-offset: 1px; }'),
        h(Wallpaper, { assets, name: wallName, full: true }),
        h('div', {
          style: {
            position: 'absolute', inset: 0, pointerEvents: 'none',
            background: 'linear-gradient(180deg, rgba(6,10,20,0.04) 0%, rgba(6,10,20,0.16) 100%)',
          },
        }),
        h('div', { style: { position: 'relative', zIndex: 2, padding: '10px 18px 0' } },
          h('div', { style: { width: '100%' } },
            h('div', { style: { ...row, marginBottom: 6 } },
              h('button', {
                type: 'button', title: fs ? '退出插件，回到 DSH 对话' : '全屏进入插件',
                onClick: () => setFs(!fs),
                style: { width: 30, height: 30, borderRadius: 8, border: '1px solid rgba(255,255,255,0.18)', background: 'rgba(10,14,26,0.5)', color: 'inherit', cursor: 'pointer', fontSize: 15, lineHeight: '26px', padding: 0, flexShrink: 0 },
              }, fs ? '←' : '⤢'),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } }, h(Icon), h('div', { style: { fontSize: 18, fontWeight: 600 } }, '流萤')),
              h('div', { style: { flex: 1 } }),
              h('button', {
                type: 'button', title: '插件信息（接入 / 数据目录）',
                onClick: () => setShowMeta(!showMeta),
                style: { width: 28, height: 28, borderRadius: 8, border: '1px solid rgba(255,255,255,0.14)', background: 'transparent', color: headMuted, cursor: 'pointer', fontSize: 13, padding: 0 },
              }, 'ⓘ'),
            ),
            showMeta ? h('div', { style: { fontSize: 11, color: headMuted, marginBottom: 12, display: 'flex', gap: 14, flexWrap: 'wrap' } },
              h('span', null, boot.llm && boot.llm.hasKey ? '接入：' + (boot.llm.model || '未命名模型') : '还没接 API'),
              h('span', null, '数据：' + (boot.dir || '')),
            ) : null,
            h('div', { style: { ...row, gap: 4, marginBottom: 4, borderBottom: '1px solid ' + tabLine, paddingBottom: 10 } },
              TABS.map(([id, name]) => h('button', {
                key: id, type: 'button', onClick: () => setTab(id),
                style: {
                  border: 'none', background: 'transparent', cursor: 'pointer',
                  color: tab === id ? headColor : headMuted,
                  borderBottom: '2px solid ' + (tab === id ? '#dfe6ff' : 'transparent'),
                  padding: '6px 12px', fontSize: 13, fontFamily: 'inherit',
                  fontWeight: tab === id ? 600 : 400,
                },
              }, name)),
            ),
          ),
        ),
        h('div', {
          style: {
            position: 'relative', zIndex: 2, flex: 1, minHeight: 0,
            overflowY: 'auto', overflowX: 'hidden',
            display: 'flex', flexDirection: 'column',
            padding: '10px 18px 12px',
          },
        },
          h('div', {
            style: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 },
          }, page)),
        toast ? h('div', {
          style: {
            position: 'fixed', left: '50%', bottom: 26, transform: 'translateX(-50%)',
            maxWidth: 560, background: T.l1, color: T.text,
            border: '1px solid ' + (toast.kind === 'error' ? '#b4544f' : T.b1),
            borderRadius: 10, padding: '10px 16px', fontSize: 12, lineHeight: 1.6,
            boxShadow: '0 6px 24px rgba(0,0,0,0.25)', zIndex: 60,
          },
        }, toast.text) : null,
      );
    }

    // ── 房间一 ─────────────────────────────────────────────────────
    function Room1({ boot, personas, sessions, assets, pmap, reload, show, onMemory, bgm }) {
      const roomCfg = boot.rooms.room1 || {};
      const [personaId, setPersonaId] = useState(roomCfg.personaId || '');
      const [sessionId, setSessionId] = useState(roomCfg.sessionId || '');
      const [events, setEvents] = useState([]);
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const [picker, setPicker] = useState(false);
      const [stickers, setStickers] = useState([]);
      const [roomStickers, setRoomStickers] = useState({ ready: false, error: '', personaId: '', player: null, fallback: false, items: [] });
      const scroller = useRef(null);
      const persona = pmap.get(personaId) || null;
      const list = sessions.filter((s) => s.room === 'room1');
      const soloPersonas = personas.filter((p) => p.scope !== 'cast');

      useEffect(() => {
        if (!sessionId) { setEvents([]); return undefined; }
        let alive = true;
        jget(API + '/session?id=' + encodeURIComponent(sessionId)).then((r) => {
          if (!alive) return;
          if (r.ok) setEvents(r.events || []);
          else show('读会话失败：' + r.error, 'error');
        });
        return () => { alive = false; };
      }, [sessionId, show]);

      useEffect(() => {
        let alive = true;
        if (!personaId) { setStickers([]); return undefined; }
        jget(API + '/stickers?persona=' + encodeURIComponent(personaId)).then((r) => {
          if (alive && r.ok) setStickers(r.items || []);
        });
        return () => { alive = false; };
      }, [personaId]);

      // 发图用玩家图库；未绑定玩家才回退当前角色图库（服务端统一判断，前端不自己猜）。
      useEffect(() => {
        let alive = true;
        if (!sessionId) {
          setRoomStickers({ ready: false, error: '', personaId: '', player: null, fallback: false, items: [] });
          return undefined;
        }
        jget(API + '/room/stickers?sessionId=' + encodeURIComponent(sessionId)).then((r) => {
          if (!alive) return;
          if (r.ok) {
            setRoomStickers({
              ready: true,
              error: '',
              personaId: r.personaId || '',
              player: r.player || null,
              fallback: !!r.fallback,
              items: r.items || [],
            });
          } else {
            setRoomStickers({ ready: true, error: String(r.error || '读不到'), personaId: '', player: null, fallback: false, items: [] });
            show('读表情图库失败：' + r.error, 'error');
          }
        });
        return () => { alive = false; };
      }, [sessionId, personaId, show]);

      useEffect(() => {
        if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
      }, [events.length, busy]);

      const saveRoom = async (patch) => {
        const r = await api('POST', '/config', { rooms: { room1: patch } });
        if (!r.ok) show(r.error, 'error');
        return r.ok;
      };

      const pickPersona = async (id) => {
        setPersonaId(id);
        if (sessionId) {
          const r = await api('PUT', '/session', { id: sessionId, cast: [id] });
          if (!r.ok) show(r.error, 'error');
        }
        await saveRoom({ personaId: id });
        await reload();
      };

      const newSession = async () => {
        if (!persona) { show('先挑一个人设。', 'error'); return; }
        const r = await api('POST', '/session', { room: 'room1', cast: [persona.id], title: '和' + persona.name + '的对话' });
        if (!r.ok) { show(r.error, 'error'); return; }
        setSessionId(r.item.id);
        setEvents([]);
        await saveRoom({ personaId: persona.id, sessionId: r.item.id });
        await reload();
      };

      const openSess = async (id) => {
        setSessionId(id);
        const s = list.find((x) => x.id === id);
        if (s && s.cast && s.cast[0]) setPersonaId(s.cast[0]);
        await saveRoom({ sessionId: id, personaId: s && s.cast ? s.cast[0] : personaId });
        await reload();
      };

      const send = async () => {
        const text = draft.trim();
        if (!text || busy) return;
        if (!persona) { show('先挑一个人设。', 'error'); return; }
        if (!sessionId) { show('先开一段新对话。', 'error'); return; }
        setBusy(true);
        setDraft('');
        const r = await api('POST', '/chat', { sessionId, personaId: persona.id, text });
        setBusy(false);
        if (!r.ok) { setDraft(text); show(r.error, 'error'); return; }
        setEvents((prev) => [...prev, ...(r.events || [])]);
        reload();
      };

      const sendSticker = async (st) => {
        const galleryPid = roomStickers.personaId;
        if (!sessionId || !galleryPid) { show('先开一段对话。', 'error'); return; }
        setPicker(false);
        const r = await api('POST', '/event', {
          sessionId,
          event: { kind: 'sticker', role: 'user', sticker: st.file, personaId: galleryPid },
        });
        if (!r.ok) { show(r.error, 'error'); return; }
        setEvents((prev) => [...prev, ...(r.events || [])]);
      };

      const bgmName = String(roomCfg.bgm || '');

      return h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } },
        h('div', {
          style: {
            position: 'relative', borderRadius: 16, overflow: 'hidden',
            border: 'none',
            background: 'transparent',
            boxShadow: 'none',
            flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
          },
        },
          h('div', { style: { position: 'relative', zIndex: 1, padding: '14px 16px', ...row, borderBottom: '1px solid rgba(255,255,255,0.12)' } },
            h(Avatar, { persona, size: 34 }),
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontWeight: 600, fontSize: 14 } }, persona ? persona.name : '还没选人设'),
              h('div', { style: { fontSize: 11, color: 'rgba(255,255,255,0.72)' } },
                persona ? (persona.age + ' 岁' + (persona.tagline ? ' · ' + persona.tagline : '')) : '去「人设」页建一个，或从下面挑'),
            ),
            h('div', { style: { flex: 1 } }),
            h('select', {
              value: personaId, onChange: (e) => pickPersona(e.target.value),
              style: { ...input, width: 150, background: 'rgba(0,0,0,0.35)', color: '#eef2ff' },
            }, h('option', { value: '' }, '选人设…'), soloPersonas.map((p) => h('option', { key: p.id, value: p.id }, p.name))),
            h('select', {
              value: sessionId, onChange: (e) => (e.target.value ? openSess(e.target.value) : setSessionId('')),
              style: { ...input, width: 170, background: 'rgba(0,0,0,0.35)', color: '#eef2ff' },
            }, h('option', { value: '' }, '新对话…'), list.map((s) => h('option', { key: s.id, value: s.id }, s.title))),
            h(Btn, { small: true, onClick: newSession }, '＋ 新对话'),
            bgmName ? h(Btn, {
              small: true,
              onClick: () => (bgm.state.playing && bgm.state.name === bgmName ? bgm.stop() : bgm.play(bgmName)),
            }, (bgm.state.playing && bgm.state.name === bgmName) ? '♪ 停' : '♪ 播') : null,
            h(Btn, {
              small: true,
              onClick: () => onMemory({ sessionId, personaId }),
              disabled: !sessionId,
            }, '记忆'),
          ),
          h('div', {
            ref: scroller,
            style: { position: 'relative', zIndex: 1, flex: 1, minHeight: 0, overflowY: 'auto', padding: '18px 18px 6px' },
          },
            events.length === 0
              ? h(Empty, {
                light: true,
                title: persona ? ('和' + persona.name + '说第一句话') : '还没有开始',
                hint: sessionId ? '在下面输入就行。她说的话会出现在左边。' : (persona ? '点右上角「＋ 新对话」开始。' : '先选一个人设，再开新对话。'),
              })
              : events.map((e) => h(Bubble, { key: e.id, e, pmap, stickers })),
            busy ? h('div', { style: { fontSize: 12, color: 'rgba(232,238,255,0.62)', padding: '8px 2px' } }, '正在写…') : null,
          ),
          h('div', { style: { position: 'relative', zIndex: 1, padding: 12, borderTop: '1px solid rgba(255,255,255,0.12)', background: 'rgba(0,0,0,0.12)' } },
            sessionId && roomStickers.ready
              ? h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, fontSize: 11.5, color: 'rgba(232,238,255,0.72)' } },
                roomStickers.error
                  ? h('span', { style: { color: '#ff9a9a' } }, '表情图库读取失败：' + roomStickers.error)
                  : roomStickers.player
                    ? h('span', null, '以「' + roomStickers.player.name + '」的身份')
                    : h('span', { style: { color: '#ffbe78' } }, '未绑定玩家身份，暂用角色图库'))
              : null,
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-end' } },
              h('button', {
                type: 'button', title: '发表情', disabled: !sessionId,
                onClick: () => setPicker((v) => !v),
                style: { ...btn(false), padding: '8px 10px', background: 'rgba(0,0,0,0.32)', color: '#eef2ff' },
              }, '☺'),
              h('textarea', {
                value: draft, onChange: (e) => setDraft(e.target.value), rows: 1,
                placeholder: sessionId ? '说点什么…（Enter 发送，Shift+Enter 换行）' : '先开一段新对话',
                disabled: !sessionId || busy,
                onKeyDown: (e) => {
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
                },
                style: { ...input, resize: 'none', minHeight: 38, maxHeight: 120, background: 'rgba(0,0,0,0.32)', color: '#eef2ff' },
              }),
              h(Btn, { primary: true, onClick: send, disabled: !sessionId || busy || !draft.trim() }, busy ? '…' : '发送'),
            ),
            picker ? h('div', {
              style: { marginTop: 8, ...card, maxHeight: 180, overflowY: 'auto', background: T.l1 },
            },
              roomStickers.error
                ? h('div', { style: { fontSize: 12, color: '#ff9a9a', marginBottom: 6 } }, '表情图库读取失败：' + roomStickers.error)
                : roomStickers.player
                  ? h('div', { style: { fontSize: 11, color: 'rgba(232,238,255,0.62)', marginBottom: 6 } }, '以「' + roomStickers.player.name + '」的表情图库发送')
                  : h('div', { style: { fontSize: 11, color: '#ffbe78', marginBottom: 6 } }, '未绑定玩家身份，暂用角色图库'),
              roomStickers.error
                ? null
                : roomStickers.items.length === 0
                  ? h('div', { style: { fontSize: 12, color: T.muted } },
                    roomStickers.fallback
                      ? '这个角色还没有表情图。去「表情」页上传，标好标签后可以写 [[表情:标签]] 让她自己发。'
                      : '你还没有表情图。去「表情」页给自己的图库上传几张，房间发送时会用它们。')
                  : h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
                    roomStickers.items.map((st) => h('button', {
                      key: st.file, type: 'button', onClick: () => sendSticker(st),
                      style: { border: '1px solid ' + T.b1, borderRadius: 8, background: T.l2, padding: 4, cursor: 'pointer' },
                    }, h('img', { src: assetUrl('sticker', st.file, roomStickers.personaId), alt: st.label, style: { width: 64, height: 64, objectFit: 'cover', borderRadius: 6, display: 'block' } }))),
                  )) : null,
          ),
        ),
      );
    }

    function Bubble({ e, pmap, stickers }) {
      if (e.kind === 'note') {
        return h('div', { style: { textAlign: 'center', fontSize: 11, color: T.muted, margin: '8px 0' } }, e.text);
      }
      if (e.role === 'user') {
        if (e.kind === 'sticker') {
          return h('div', { style: { display: 'flex', justifyContent: 'flex-end', margin: '8px 0' } },
            h('img', { src: assetUrl('sticker', e.sticker, e.personaId), alt: '', style: { width: 96, borderRadius: 10 } }));
        }
        return h('div', { style: { display: 'flex', justifyContent: 'flex-end', margin: '8px 0' } },
          h('div', {
            style: {
              maxWidth: '76%', background: 'rgba(60, 92, 190, 0.55)', color: '#fff',
              borderRadius: '12px 12px 4px 12px', padding: '9px 12px', fontSize: 13, lineHeight: 1.75,
              whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            },
          }, e.text));
      }
      const p = pmap.get(e.personaId);
      const body = e.kind === 'sticker'
        ? h('img', { src: assetUrl('sticker', e.sticker, e.personaId), alt: '', style: { width: 108, borderRadius: 10 } })
        : h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, renderRich(e.text, stickers, e.personaId));
      return h('div', { style: { display: 'flex', gap: 8, margin: '10px 0', alignItems: 'flex-start' } },
        h(Avatar, { persona: p, size: 30 }),
        h('div', { style: { maxWidth: '76%' } },
          h('div', { style: { fontSize: 11, color: 'rgba(255,255,255,0.7)', marginBottom: 3 } }, p ? p.name : '她'),
          h('div', {
            style: {
              background: 'rgba(24, 28, 40, 0.72)', color: '#f2f4ff',
              borderRadius: '4px 12px 12px 12px', padding: '9px 12px',
              fontSize: 13, lineHeight: 1.8,
            },
          }, body)));
    }

    // ── 房间二 ─────────────────────────────────────────────────────
    function Room2({ boot, personas, sessions, assets, pmap, reload, show, bgm }) {
      const roomCfg = boot.rooms.room2 || {};
      const [cast, setCast] = useState(Array.isArray(roomCfg.cast) ? roomCfg.cast : []);
      const [scene, setScene] = useState(roomCfg.scene || '');
      const [sessionId, setSessionId] = useState(roomCfg.sessionId || '');
      const [events, setEvents] = useState([]);
      const [busy, setBusy] = useState(false);
      const [auto, setAuto] = useState(!!roomCfg.auto);
      const [instruction, setInstruction] = useState('');
      const [err, setErr] = useState('');
      const scroller = useRef(null);
      const busyRef = useRef(false);
      const sidRef = useRef('');
      busyRef.current = busy;
      sidRef.current = sessionId;
      const castPersonas = cast.map((id) => pmap.get(id)).filter(Boolean);
      const roomSessions = sessions.filter((s) => s.room === 'room2');
      const castPool = personas.filter((p) => p.scope !== 'solo');

      useEffect(() => {
        if (!sessionId) { setEvents([]); return undefined; }
        let alive = true;
        jget(API + '/session?id=' + encodeURIComponent(sessionId)).then((r) => {
          if (!alive) return;
          if (r.ok) {
            setEvents(r.events || []);
            setCast(r.meta.cast || []);
            setScene(r.meta.scene || '');
          } else show('读会话失败：' + r.error, 'error');
        });
        return () => { alive = false; };
      }, [sessionId, show]);

      useEffect(() => {
        if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
      }, [events.length, busy]);

      const saveRoom = async (patch) => {
        const r = await api('POST', '/config', { rooms: { room2: patch } });
        if (!r.ok) show(r.error, 'error');
        return r.ok;
      };

      const toggleCast = (id) => {
        setCast((prev) => {
          if (prev.includes(id)) return prev.filter((x) => x !== id);
          return [...prev, id];
        });
      };

      const start = async () => {
        if (cast.length < 2) { show('剧场至少要 2 个角色。', 'error'); return; }
        const r = await api('POST', '/session', { room: 'room2', cast, scene, title: castPersonas.map((p) => p.name).join(' × ') });
        if (!r.ok) { show(r.error, 'error'); return; }
        setSessionId(r.item.id);
        setEvents([]);
        setErr('');
        await saveRoom({ sessionId: r.item.id, cast, scene });
        await reload();
      };

      const next = useCallback(async (extra) => {
        if (!sidRef.current || busyRef.current) return;
        setBusy(true);
        setErr('');
        const r = await api('POST', '/scene', {
          sessionId: sidRef.current,
          instruction: extra == null ? '' : extra,
        });
        setBusy(false);
        if (!r.ok) { setErr(r.error); setAuto(false); return; }
        if (r.warning) { setErr(r.warning); show(r.warning, 'error'); }
        setEvents((prev) => [...prev, ...(r.events || [])]);
        reload();
      }, [reload, show]);

      useEffect(() => {
        if (!auto || !sessionId) return undefined;
        const iv = Math.max(4, Number(boot.rooms.room2.intervalSec) || 12) * 1000;
        const t = setInterval(() => { next(); }, iv);
        return () => clearInterval(t);
      }, [auto, sessionId, boot.rooms.room2.intervalSec, next]);

      const setAutoSafe = (v) => {
        setAuto(v);
        saveRoom({ auto: v });
      };

      const newScene = async () => {
        setSessionId('');
        setEvents([]);
        setErr('');
        await saveRoom({ sessionId: '', cast, scene });
      };

      const bgmName = String(roomCfg.bgm || '');

      if (!sessionId) {
        return h('div', { style: { ...card, color: T.text, overflowY: 'auto' } },
          h('div', { style: { fontSize: 14, fontWeight: 600, marginBottom: 4 } }, '开一场戏'),
          h('div', { style: { fontSize: 12, color: T.muted, marginBottom: 14, lineHeight: 1.7 } },
            '挑 2 个以上角色（不设上限），写一句场景，然后让她们自己演。旁白会把镜头接起来。'),
          h(Field, { label: '角色（已选 ' + cast.length + '，至少 2 个，不设上限）' },
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 } },
              castPool.map((p) => {
                const on = cast.includes(p.id);
                return h('button', {
                  key: p.id, type: 'button', onClick: () => toggleCast(p.id),
                  style: {
                    display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
                    border: '1px solid ' + (on ? T.brand : T.b1),
                    background: on ? 'rgba(90,120,220,0.14)' : T.l2,
                    borderRadius: 10, padding: 8, cursor: 'pointer', color: T.text, fontFamily: 'inherit',
                  },
                }, h(Avatar, { persona: p, size: 30 }),
                  h('div', { style: { minWidth: 0 } },
                    h('div', { style: { fontSize: 12, fontWeight: 600 } }, p.name + (on ? ' ✓' : '')),
                    h('div', { style: { fontSize: 10, color: T.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.tagline || (p.age + ' 岁'))));
              })),
            castPool.length === 0 ? h('div', { style: { fontSize: 12, color: T.muted } }, '还没有人设。去「人设」页先建两个。') : null),
          h(Field, { label: '场景（地点 / 时间 / 正在发生什么）' },
            h('textarea', {
              value: scene, onChange: (e) => setScene(e.target.value), rows: 4,
              placeholder: '例如：深夜的便利店，雨刚停，货架间的灯管在响。她们已经三年没见了。',
              style: { ...input, resize: 'vertical' },
            })),
          h('div', { style: row },
            h(Btn, {
              primary: true,
              onClick: start,
              disabled: cast.length < 2,
            }, cast.length < 2 ? (cast.length === 0 ? '先选 2 个角色' : '再选 1 个角色') : '开始'),
            err ? h('div', { style: { color: '#d08a85', fontSize: 12 } }, err) : null),
          cast.length < 2
            ? h('div', { style: { fontSize: 11, color: T.muted, marginTop: 8, lineHeight: 1.6 } },
              cast.length === 0 ? '剧场要两个人才能演：点上面的角色卡选中，选多少个都行。' : '还差 1 个角色：再点一张卡，按钮就会亮。')
            : null,
        );
      }

      return h('div', {
        style: {
          position: 'relative', borderRadius: 16, overflow: 'hidden',
          border: 'none',
          background: 'transparent',
          boxShadow: 'none',
          flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
        },
      },
        h('div', { style: { position: 'relative', zIndex: 1, padding: '12px 16px', ...row, flexWrap: 'wrap', rowGap: 6, borderBottom: '1px solid rgba(255,255,255,0.12)' } },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 96, overflowY: 'auto', minWidth: 0 } },
            castPersonas.map((p) => h('div', { key: p.id, style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h(Avatar, { persona: p, size: 28 }), h('span', { style: { fontSize: 12 } }, p.name)))),
          h('div', { style: { flex: 1 } }),
          h('select', {
            value: sessionId, onChange: async (e) => {
              const v = e.target.value;
              if (!v) { newScene(); return; }
              setSessionId(v);
              await saveRoom({ sessionId: v });
            },
            style: { ...input, width: 180, background: 'rgba(0,0,0,0.35)', color: '#eef2ff' },
          }, h('option', { value: '' }, '新开一场…'), roomSessions.map((s) => h('option', { key: s.id, value: s.id }, s.title))),
          bgmName ? h(Btn, {
            small: true,
            onClick: () => (bgm.state.playing && bgm.state.name === bgmName ? bgm.stop() : bgm.play(bgmName)),
          }, (bgm.state.playing && bgm.state.name === bgmName) ? '♪ 停' : '♪ 播') : null,
          h(Btn, { small: true, primary: auto, onClick: () => setAutoSafe(!auto) }, auto ? '自动连播：开' : '自动连播：关'),
          h(Btn, { small: true, primary: true, onClick: () => next(), disabled: busy }, busy ? '演着…' : '继续'),
        ),
        h('div', { ref: scroller, style: { position: 'relative', zIndex: 1, flex: 1, minHeight: 0, overflowY: 'auto', padding: '18px 20px 8px' } },
          events.length === 0
            ? h(Empty, { light: true, title: '这一幕还没开始', hint: '点「继续」或打开自动连播，让她们自己动起来。' })
            : events.map((e) => h(Beat, { key: e.id, e, pmap })),
          busy ? h('div', { style: { fontSize: 12, color: 'rgba(232,238,255,0.62)', padding: '10px 2px' } }, '镜头在走…') : null,
        ),
        err ? h('div', { style: { position: 'relative', zIndex: 1, padding: '0 16px 6px', color: '#d08a85', fontSize: 12, lineHeight: 1.6 } }, err) : null,
        h('div', { style: { position: 'relative', zIndex: 1, padding: 12, borderTop: '1px solid rgba(255,255,255,0.12)', background: 'rgba(0,0,0,0.18)' } },
          h('div', { style: { display: 'flex', gap: 8 } },
            h('input', {
              value: instruction, onChange: (e) => setInstruction(e.target.value),
              placeholder: '给这一段的提示（可空）：让气氛更近一点 / 有人敲门 / 把话挑明…',
              onKeyDown: (e) => {
                if (e.key === 'Enter') { e.preventDefault(); const v = instruction.trim(); setInstruction(''); next(v); }
              },
              style: { ...input, background: 'rgba(0,0,0,0.32)', color: '#eef2ff' },
            }),
            h(Btn, { onClick: () => { const v = instruction.trim(); setInstruction(''); next(v); }, disabled: busy }, '带提示继续'),
            h(Btn, { onClick: newScene }, '收场'),
          )),
      );
    }

    function Beat({ e, pmap }) {
      if (e.kind === 'narration') {
        return h('div', { style: { textAlign: 'center', color: 'rgba(255,255,255,0.78)', fontSize: 12.5, lineHeight: 1.9, margin: '12px 8px', fontStyle: 'italic' } }, e.text);
      }
      if (e.kind === 'note') {
        return h('div', { style: { textAlign: 'center', color: T.muted, fontSize: 11, margin: '8px 0' } }, e.text);
      }
      const p = pmap.get(e.personaId);
      return h('div', { style: { display: 'flex', gap: 8, margin: '10px 0', alignItems: 'flex-start' } },
        h(Avatar, { persona: p, size: 30 }),
        h('div', { style: { maxWidth: '78%' } },
          h('div', { style: { fontSize: 11, color: 'rgba(255,255,255,0.7)', marginBottom: 3 } }, p ? p.name : '某人'),
          h('div', {
            style: {
              background: 'rgba(24,28,40,0.72)', color: '#f2f4ff',
              borderRadius: '4px 12px 12px 12px', padding: '9px 12px',
              fontSize: 13, lineHeight: 1.8, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            },
          }, e.text)));
    }

    // ── 会话页 ─────────────────────────────────────────────────────
    function SessionsPage({ sessions, pmap, reload, show, openSession }) {
      const [filter, setFilter] = useState('all');
      const list = sessions.filter((s) => filter === 'all' || s.room === filter);
      const rename = async (s) => {
        const title = window.prompt('改个名字', s.title);
        if (!title || title === s.title) return;
        const r = await api('PUT', '/session', { id: s.id, title });
        if (!r.ok) { show(r.error, 'error'); return; }
        reload();
      };
      const del = async (s) => {
        if (!window.confirm('删掉「' + s.title + '」？它和它的记忆会一起消失，不能撤销。')) return;
        const r = await api('DELETE', '/session?id=' + encodeURIComponent(s.id));
        if (!r.ok) { show(r.error, 'error'); return; }
        reload();
      };
      const exportMd = (s) => {
        const a = document.createElement('a');
        a.href = API + '/session/export?id=' + encodeURIComponent(s.id);
        a.download = (s.title || 'firefly') + '.md';
        document.body.appendChild(a);
        a.click();
        a.remove();
      };
      return h('div', null,
        h('div', { style: { ...row, marginBottom: 12 } },
          h(Btn, { primary: filter === 'all', onClick: () => setFilter('all') }, '全部'),
          h(Btn, { primary: filter === 'room1', onClick: () => setFilter('room1') }, '对谈'),
          h(Btn, { primary: filter === 'room2', onClick: () => setFilter('room2') }, '剧场'),
          h('div', { style: { flex: 1 } }),
          h('div', { style: { fontSize: 11, color: T.muted } }, list.length + ' 段')),
        list.length === 0
          ? h(Empty, { title: '没有会话', hint: '去「房间」里开一段。' })
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            list.map((s) => {
              const names = (s.cast || []).map((id) => (pmap.get(id) || {}).name).filter(Boolean).join(' × ');
              return h('div', { key: s.id, style: { ...card, padding: 12, display: 'flex', alignItems: 'center', gap: 10 } },
                h('div', { style: { fontSize: 10, padding: '2px 7px', borderRadius: 20, border: '1px solid ' + T.b1, color: T.muted } }, s.room === 'room2' ? '剧场' : '对谈'),
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { style: { fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.title),
                  h('div', { style: { fontSize: 11, color: T.muted, marginTop: 2 } },
                    [names, (s.messageCount || 0) + ' 条', fmtTime(s.updatedAt)].filter(Boolean).join(' · '))),
                h(Btn, { small: true, primary: true, onClick: () => openSession(s) }, '打开'),
                h(Btn, { small: true, onClick: () => rename(s) }, '改名'),
                h(Btn, { small: true, onClick: () => exportMd(s) }, '导出'),
                h(Btn, { small: true, onClick: () => del(s) }, '删除'));
            })));
    }

    // ── 人设页 ─────────────────────────────────────────────────────
    const EMPTY_PERSONA = {
      id: '', name: '', age: '', gender: '', pronouns: '', tagline: '',
      personality: '', appearance: '', speechStyle: '', behavior: '', backstory: '', relationship: '',
      scope: 'both', avatar: '', notes: '', adult: false,
    };

    function PersonasPage({ personas, reload, show }) {
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState(false);
      const [err, setErr] = useState('');

      const startNew = () => { setDraft({ ...EMPTY_PERSONA }); setErr(''); };
      const startEdit = (p) => { setDraft({ ...p }); setErr(''); };
      const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }));

      const save = async () => {
        setErr('');
        if (!draft.name.trim()) { setErr('名字不能为空。'); return; }
        const age = Number(draft.age);
        if (!Number.isFinite(age) || age < 18) { setErr('年龄必须填 18 或以上：这个插件只写虚构成年人。'); return; }
        setBusy(true);
        const r = await api('POST', '/persona', draft);
        setBusy(false);
        if (!r.ok) { setErr(r.error); return; }
        setDraft(null);
        show('已保存：' + r.item.name);
        reload();
      };

      const del = async (p) => {
        if (!window.confirm('删掉「' + p.name + '」和她的表情图库？')) return;
        const r = await api('DELETE', '/persona?id=' + encodeURIComponent(p.id));
        if (!r.ok) { show(r.error, 'error'); return; }
        reload();
      };

      const uploadAvatar = async (file) => {
        const r = await uploadImage('avatar', file);
        if (!r.ok) { setErr(r.error); return; }
        setDraft((d) => ({ ...d, avatar: r.file.name }));
      };

      const importCard = async (file) => {
        setErr('');
        setBusy(true);
        try {
          const res = await fetch(API + '/cards/import', {
            method: 'POST',
            headers: { 'x-firefly-csrf': CSRF, 'x-firefly-filename': encodeURIComponent(file.name) },
            body: file,
          });
          const r = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }));
          if (!r.ok) { const msg = r.error || '导入失败'; setErr(msg); show('导入角色卡失败：' + msg, 'error'); return; }
          setDraft({ ...EMPTY_PERSONA, ...r.preview, scope: 'both' });
          show('读到角色卡：' + (r.card && r.card.name ? r.card.name : '未命名')
            + (r.card && r.card.is_adult ? '（成人向，保存后默认锁在成人模式里）' : ''));
        } finally { setBusy(false); }
      };

      const exportCard = async (p, fmt) => {        try {
          const res = await fetch(API + '/cards/export?id=' + encodeURIComponent(p.id) + '&format=' + fmt, { headers: { 'x-firefly-csrf': CSRF } });
          if (!res.ok) { show('导出失败：HTTP ' + res.status, 'error'); return; }
          const blob = await res.blob();
          const a = document.createElement('a');
          const url = URL.createObjectURL(blob);
          a.href = url;
          a.download = (p.name || 'card') + (fmt === 'json' ? '.json' : '.png');
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        } catch (e) { show('导出失败：' + (e && e.message ? e.message : e), 'error'); }
      };

      // 内置人设（流萤）头像可换：上传到数据目录，只改 avatar 字段，正文仍是只读
      const changeBuiltinAvatar = async (p, file) => {
        const up = await uploadImage('avatar', file);
        if (!up.ok) { setErr(up.error); return; }
        const r = await api('POST', '/persona', { ...p, avatar: up.file.name });
        if (!r.ok) { setErr(r.error); return; }
        show('「' + p.name + '」的头像已更换');
        reload();
      };

      return h('div', null,
        h('div', { style: { ...row, marginBottom: 12 } },
          h(Btn, { primary: true, onClick: startNew }, '＋ 新建人设'),
          h('label', { style: { ...btn(false), display: 'inline-block' } },
            '导入角色卡（png/json）',
            h('input', {
              type: 'file', accept: '.png,.json,image/png,application/json', style: { display: 'none' },
              onChange: (e) => { const f = e.target.files && e.target.files[0]; if (f) importCard(f); e.target.value = ''; },
            })),
          h('div', { style: { flex: 1 } }),
          h('div', { style: { fontSize: 11, color: T.muted } }, '年龄必填且 ≥18；每个角色的图库各存各的')),
        draft ? h('div', { style: { ...card, marginBottom: 14 } },
          h('div', { style: { fontSize: 14, fontWeight: 600, marginBottom: 12 } }, draft.id ? '编辑：' + draft.name : '新建角色'),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 } },
            h(Field, { label: '名字 *' }, h('input', { value: draft.name, onChange: set('name'), style: input })),
            h(Field, { label: '年龄 *（≥18）' }, h('input', { type: 'number', min: 18, max: 200, value: draft.age, onChange: set('age'), style: input })),
            h(Field, { label: '性别 / 称谓' }, h('input', { value: draft.gender, onChange: set('gender'), placeholder: '女 / 男 / 其他', style: input })),
            h(Field, { label: '可用房间' }, h('select', { value: draft.scope, onChange: set('scope'), style: input },
              h('option', { value: 'both' }, '两个房间都可以'),
              h('option', { value: 'solo' }, '只用于对谈'),
              h('option', { value: 'cast' }, '只用于剧场'))),
          ),
          h(Field, { label: '一句话' }, h('input', { value: draft.tagline, onChange: set('tagline'), placeholder: '她给人的第一印象', style: input })),
          h(Field, { label: '头像' },
            h('div', { style: { ...row } },
              h(Avatar, { persona: draft, size: 54 }),
              h('label', { style: { ...btn(false), display: 'inline-block' } },
                '选图片',
                h('input', {
                  type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: { display: 'none' },
                  onChange: (e) => { const f = e.target.files && e.target.files[0]; if (f) uploadAvatar(f); e.target.value = ''; },
                })))),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 } },
            h(Field, { label: '性格' }, h('textarea', { value: draft.personality, onChange: set('personality'), rows: 4, style: { ...input, resize: 'vertical' } })),
            h(Field, { label: '外形' }, h('textarea', { value: draft.appearance, onChange: set('appearance'), rows: 4, style: { ...input, resize: 'vertical' } })),
            h(Field, { label: '说话方式' }, h('textarea', { value: draft.speechStyle, onChange: set('speechStyle'), rows: 4, style: { ...input, resize: 'vertical' } })),
            h(Field, { label: '行为习惯 / 小动作' }, h('textarea', { value: draft.behavior, onChange: set('behavior'), rows: 4, style: { ...input, resize: 'vertical' } })),
          ),
          h(Field, { label: '经历' }, h('textarea', { value: draft.backstory, onChange: set('backstory'), rows: 4, style: { ...input, resize: 'vertical' } })),
          h(Field, { label: '她和你（或对方）的关系' }, h('textarea', { value: draft.relationship, onChange: set('relationship'), rows: 2, style: { ...input, resize: 'vertical' } })),
          err ? h('div', { style: { color: '#d08a85', fontSize: 12, marginBottom: 10 } }, err) : null,
          h('div', { style: row },
            h(Btn, { primary: true, onClick: save, disabled: busy }, busy ? '保存中…' : '保存'),
            h(Btn, { onClick: () => { setDraft(null); setErr(''); } }, '取消'))) : null,
        personas.length === 0
          ? h(Empty, { title: '还没有人设', hint: '建一个成年角色：名字、年龄、性格、说话方式。年龄低于 18 会拒绝保存。' })
          : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 } },
            [...personas]
              .sort((a, b) => (b.builtin ? 1 : 0) - (a.builtin ? 1 : 0) || (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0))
              .map((p) => (p.builtin
                ? h('div', { key: p.id, style: { ...card, display: 'flex', gap: 10, alignItems: 'flex-start' } },
                  h(Avatar, { persona: p, size: 46 }),
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { ...row, gap: 6 } },
                      h('span', { style: { fontSize: 13, fontWeight: 600 } }, p.name + ' · ' + p.age),
                      h('span', { style: { fontSize: 10, padding: '1px 7px', borderRadius: 20, border: '1px solid ' + T.b1, color: T.muted } }, '内置')),
                    h('div', { style: { fontSize: 11, color: T.muted, margin: '2px 0 8px', lineHeight: 1.6 } }, p.tagline || '（没写介绍）'),
                    h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, opacity: 0.86 } },
                      [['性格', p.personality], ['外形', p.appearance], ['说话方式', p.speechStyle], ['行为习惯', p.behavior], ['经历', p.backstory]].map(([k, v]) => h('div', {
                        key: k, style: { background: T.l2, border: '1px solid ' + T.b1, borderRadius: 8, padding: '5px 8px', gridColumn: k === '经历' ? '1 / -1' : undefined },
                      },
                        h('div', { style: { fontSize: 10, color: T.muted, marginBottom: 2 } }, k),
                        h('div', { style: { fontSize: 11, opacity: 0.66, lineHeight: 1.55, maxHeight: 46, overflow: 'hidden' } }, String(v || '—'))))),
                    h('div', { style: { ...row, gap: 6, marginTop: 8, flexWrap: 'wrap' } },
                      h('span', { style: { fontSize: 11, color: T.muted, flex: 1 } }, '内置人设只读：正文去『流萤』页编辑'),
                      h('label', { style: { padding: '3px 8px', fontSize: 11.5, borderRadius: 8, border: '1px solid ' + T.b1, background: 'transparent', color: 'inherit', cursor: 'pointer', display: 'inline-block' } },
                        '换头像',
                        h('input', {
                          type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: { display: 'none' },
                          onChange: (e) => { const f = e.target.files && e.target.files[0]; if (f) changeBuiltinAvatar(p, f); e.target.value = ''; },
                        })),
                      h(Btn, { small: true, onClick: () => exportCard(p, 'png') }, '导出卡 PNG'),
                      h(Btn, { small: true, onClick: () => exportCard(p, 'json') }, 'JSON'))))
                : h('div', { key: p.id, style: { ...card, display: 'flex', gap: 10, alignItems: 'flex-start' } },
                  h(Avatar, { persona: p, size: 46 }),
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { fontSize: 13, fontWeight: 600 } }, p.name + ' · ' + p.age),
                    h('div', { style: { fontSize: 11, color: T.muted, margin: '2px 0 8px', lineHeight: 1.6, maxHeight: 48, overflow: 'hidden' } }, p.tagline || p.personality || '（没写介绍）'),
                    h('div', { style: { ...row, gap: 6 } },
                      h(Btn, { small: true, onClick: () => startEdit(p) }, '编辑'),
                      h(Btn, { small: true, onClick: () => exportCard(p, 'png') }, '导出卡 PNG'),
                      h(Btn, { small: true, onClick: () => exportCard(p, 'json') }, 'JSON'),
                      h(Btn, { small: true, onClick: () => del(p) }, '删除'))))))));
    }

    // ── 记忆页 ─────────────────────────────────────────────────────
    function MemoryPage({ sessions, personas, pmap, focus, show }) {
      const [sid, setSid] = useState(focus && focus.sessionId ? focus.sessionId : (sessions[0] && sessions[0].id) || '');
      const [pid, setPid] = useState(focus && focus.personaId ? focus.personaId : '');
      const [items, setItems] = useState([]);
      const [text, setText] = useState('');
      const [busy, setBusy] = useState(false);
      const sess = sessions.find((s) => s.id === sid) || null;
      const cast = sess ? (sess.cast || []).map((id) => pmap.get(id)).filter(Boolean) : [];

      useEffect(() => {
        if (focus && focus.sessionId) setSid(focus.sessionId);
        if (focus && focus.personaId) setPid(focus.personaId);
      }, [focus]);

      useEffect(() => {
        if (!sess) { setItems([]); return; }
        if (!pid || !(sess.cast || []).includes(pid)) {
          setPid((sess.cast && sess.cast[0]) || '');
        }
      }, [sid, sess, pid]);

      const load = useCallback(async () => {
        if (!sid || !pid) { setItems([]); return; }
        const r = await jget(API + '/memory?session=' + encodeURIComponent(sid) + '&persona=' + encodeURIComponent(pid));
        if (r.ok) setItems(r.items || []);
        else show(r.error, 'error');
      }, [sid, pid, show]);

      useEffect(() => { load(); }, [load]);

      const add = async () => {
        if (!text.trim()) return;
        const r = await api('POST', '/memory?session=' + encodeURIComponent(sid) + '&persona=' + encodeURIComponent(pid), { text });
        if (!r.ok) { show(r.error, 'error'); return; }
        setText('');
        load();
      };
      const del = async (id) => {
        const r = await api('DELETE', '/memory?session=' + encodeURIComponent(sid) + '&persona=' + encodeURIComponent(pid) + '&id=' + encodeURIComponent(id));
        if (!r.ok) { show(r.error, 'error'); return; }
        load();
      };
      const edit = async (item) => {
        const v = window.prompt('改这条记忆', item.text);
        if (v == null || !v.trim()) return;
        const r = await api('PUT', '/memory?session=' + encodeURIComponent(sid) + '&persona=' + encodeURIComponent(pid), { id: item.id, text: v });
        if (!r.ok) { show(r.error, 'error'); return; }
        load();
      };
      const extract = async () => {
        if (!sid || !pid) return;
        setBusy(true);
        const r = await api('POST', '/memory/extract', { sessionId: sid, personaId: pid });
        setBusy(false);
        if (!r.ok) { show(r.error, 'error'); return; }
        if (r.warning) show(r.warning, 'error');
        else show('提炼了 ' + (r.items || []).length + ' 条。');
        load();
      };

      return h('div', null,
        h('div', { style: { fontSize: 12, color: T.muted, marginBottom: 12, lineHeight: 1.7 } },
          '记忆按「会话 × 角色」分文件存：同一个角色在不同会话里各记各的，不会串味。这里写进去的，会进她下一次的提示词。'),
        h('div', { style: { ...row, marginBottom: 12 } },
          h('div', { style: { width: 280 } }, h('select', {
            value: sid, onChange: (e) => setSid(e.target.value), style: input,
          }, h('option', { value: '' }, '选一个会话…'), sessions.map((s) => h('option', { key: s.id, value: s.id }, (s.room === 'room2' ? '[剧场] ' : '[对谈] ') + s.title)))),
          h('div', { style: { width: 200 } }, h('select', {
            value: pid, onChange: (e) => setPid(e.target.value), style: input, disabled: !cast.length,
          }, cast.length === 0 ? h('option', { value: '' }, '先选会话') : cast.map((p) => h('option', { key: p.id, value: p.id }, p.name)))),
          h(Btn, { onClick: extract, disabled: !sid || !pid || busy }, busy ? '提炼中…' : '从本会话提炼')),
        sid && pid ? h('div', { style: { ...card } },
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 10 } },
            h('input', {
              value: text, onChange: (e) => setText(e.target.value), placeholder: '手动加一条：她答应过什么 / 她怕什么 / 你们之间的暗号…',
              onKeyDown: (e) => { if (e.key === 'Enter') add(); }, style: input,
            }),
            h(Btn, { primary: true, onClick: add, disabled: !text.trim() }, '记住')),
          items.length === 0
            ? h('div', { style: { fontSize: 12, color: T.muted, padding: '16px 0' } }, '这个角色在这段会话里还没有记忆。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              items.map((it) => h('div', { key: it.id, style: { display: 'flex', gap: 8, alignItems: 'center', background: T.l2, borderRadius: 8, padding: '7px 10px' } },
                h('div', { style: { flex: 1, fontSize: 12.5, lineHeight: 1.6, whiteSpace: 'pre-wrap' } }, it.text),
                h('span', { style: { fontSize: 10, color: T.muted } }, it.source === 'extract' ? '提炼' : '手记'),
                h(Btn, { small: true, onClick: () => edit(it) }, '改'),
                h(Btn, { small: true, onClick: () => del(it.id) }, '删')))))
          : h(Empty, { title: '先选会话和角色' }),
      );
    }

    // ── 表情页 ─────────────────────────────────────────────────────
    function StickersPage({ personas, show, reload }) {
      const [pid, setPid] = useState((personas[0] && personas[0].id) || '');
      const [items, setItems] = useState([]);
      const p = personas.find((x) => x.id === pid);
      const load = useCallback(async () => {
        if (!pid) { setItems([]); return; }
        const r = await jget(API + '/stickers?persona=' + encodeURIComponent(pid));
        if (r.ok) setItems(r.items || []);
      }, [pid]);
      useEffect(() => { load(); }, [load]);

      const onFiles = async (files) => {
        for (const f of files) {
          const r = await uploadImage('sticker', f, pid, f.name.replace(/\.[^.]+$/, ''));
          if (!r.ok) { show(r.error, 'error'); break; }
        }
        load();
      };
      const saveLabel = async (it, label) => {
        const r = await api('PUT', '/sticker', { persona: pid, file: it.file, label });
        if (!r.ok) { show(r.error, 'error'); return; }
        load();
      };
      const del = async (it) => {
        if (!window.confirm('删掉这张表情？')) return;
        const r = await api('DELETE', '/delete?p=sticker&pid=' + encodeURIComponent(pid) + '&name=' + encodeURIComponent(it.file));
        if (!r.ok) { show(r.error, 'error'); return; }
        load();
      };

      return h('div', null,
        h('div', { style: { ...row, marginBottom: 12 } },
          h('select', { value: pid, onChange: (e) => setPid(e.target.value), style: { ...input, width: 220 } },
            h('option', { value: '' }, '选角色…'), personas.map((x) => h('option', { key: x.id, value: x.id }, x.name))),
          pid ? h('label', { style: { ...btn(false), display: 'inline-block' } },
            '上传表情',
            h('input', {
              type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', multiple: true, style: { display: 'none' },
              onChange: (e) => { const fs = Array.from(e.target.files || []); if (fs.length) onFiles(fs); e.target.value = ''; },
            })) : null),
        p ? h('div', { style: { fontSize: 12, color: T.muted, marginBottom: 12, lineHeight: 1.7 } },
          '「标签」就是模型能点名的那张图：在对话里她写 [[表情:标签]]，这里就会显示对应的图。标签短一点（害羞 / 生气 / 凑近）。') : null,
        items.length === 0
          ? h(Empty, { title: p ? p.name + ' 还没有表情' : '先选一个角色', hint: p ? '上传几张图，标上情绪名。' : null })
          : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10 } },
            items.map((it) => h('div', { key: it.file, style: { ...card, padding: 10 } },
              h('img', { src: assetUrl('sticker', it.file, pid), alt: it.label, style: { width: '100%', height: 110, objectFit: 'cover', borderRadius: 8, display: 'block', marginBottom: 8 } }),
              h('input', {
                defaultValue: it.label, placeholder: '标签',
                onBlur: (e) => { const v = e.target.value.trim(); if (v && v !== it.label) saveLabel(it, v); },
                style: { ...input, padding: '5px 8px', fontSize: 12, marginBottom: 6 },
              }),
              h('div', { style: { ...row, gap: 4 } },
                h('span', { style: { fontSize: 10, color: T.muted, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, it.file),
                h(Btn, { small: true, onClick: () => del(it) }, '删'))))),
      );
    }

    // ── 背景页 ─────────────────────────────────────────────────────
    function BackgroundsPage({ assets, boot, reload, show }) {
      const items = assets.filter((a) => a.kind === 'image' || a.kind === 'video');
      const upload = async (files) => {
        for (const f of files) {
          const r = await uploadImage('asset', f);
          if (!r.ok) { show(r.error, 'error'); break; }
        }
        reload();
      };
      const setWallpaper = async (room, name) => {
        const r = await api('POST', '/config', { rooms: { [room]: { wallpaper: 'asset:' + name } } });
        if (!r.ok) { show(r.error, 'error'); return; }
        show('已设为' + (room === 'room1' ? '房间一' : '房间二') + '的背景。');
        reload();
      };
      const del = async (name) => {
        if (!window.confirm('删掉素材「' + name + '」？用到它的房间会变回纯色。')) return;
        const r = await api('DELETE', '/delete?p=asset&name=' + encodeURIComponent(name));
        if (!r.ok) { show(r.error, 'error'); return; }
        reload();
      };
      const cur1 = String((boot.rooms.room1 || {}).wallpaper || '').replace(/^asset:/, '');
      const cur2 = String((boot.rooms.room2 || {}).wallpaper || '').replace(/^asset:/, '');

      return h('div', null,
        h('div', {
          onDragOver: (e) => e.preventDefault(),
          onDrop: (e) => { e.preventDefault(); const fs = Array.from(e.dataTransfer.files || []); if (fs.length) upload(fs); },
          style: { ...card, textAlign: 'center', marginBottom: 14, borderStyle: 'dashed', padding: 22 },
        },
          h('div', { style: { fontSize: 13, marginBottom: 4 } }, '把图片或视频拖进来'),
          h('div', { style: { fontSize: 11, color: T.muted, marginBottom: 10 } }, 'png / jpg / gif / webp / mp4 / webm · 单个上限 64MB'),
          h('label', { style: { ...btn(true), display: 'inline-block' } },
            '选择文件',
            h('input', {
              type: 'file', accept: 'image/*,video/*', multiple: true, style: { display: 'none' },
              onChange: (e) => { const fs = Array.from(e.target.files || []); if (fs.length) upload(fs); e.target.value = ''; },
            }))),
        items.length === 0
          ? h(Empty, { title: '还没有背景素材', hint: '拖几张图或循环视频进来。' })
          : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 } },
            items.map((a) => h('div', { key: a.name, style: { ...card, padding: 8 } },
              a.kind === 'video'
                ? h('video', { src: assetUrl('asset', a.name), muted: true, loop: true, playsInline: true, autoPlay: true, style: { width: '100%', height: 120, objectFit: 'cover', borderRadius: 8, display: 'block', marginBottom: 8 } })
                : h('img', { src: assetUrl('asset', a.name), alt: '', style: { width: '100%', height: 120, objectFit: 'cover', borderRadius: 8, display: 'block', marginBottom: 8 } }),
              h('div', { style: { fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 6 } }, a.name),
              h('div', { style: { fontSize: 10, color: T.muted, marginBottom: 8 } }, a.kind + ' · ' + fmtBytes(a.bytes) + (cur1 === a.name ? ' · 房间一在用' : '') + (cur2 === a.name ? ' · 房间二在用' : '')),
              h('div', { style: { ...row, gap: 5 } },
                h(Btn, { small: true, primary: cur1 === a.name, onClick: () => setWallpaper('room1', a.name) }, '房间一'),
                h(Btn, { small: true, primary: cur2 === a.name, onClick: () => setWallpaper('room2', a.name) }, '房间二'),
                h(Btn, { small: true, onClick: () => del(a.name) }, '删'))))),
      );
    }

    // ── 音乐页 ─────────────────────────────────────────────────────
    function MusicPage({ assets, boot, reload, show, bgm }) {
      const items = assets.filter((a) => a.kind === 'audio');
      const upload = async (files) => {
        for (const f of files) {
          const r = await uploadImage('asset', f);
          if (!r.ok) { show(r.error, 'error'); break; }
        }
        reload();
      };
      const setBgm = async (room, name) => {
        const r = await api('POST', '/config', { rooms: { [room]: { bgm: name } } });
        if (!r.ok) { show(r.error, 'error'); return; }
        show('已设为' + (room === 'room1' ? '房间一' : '房间二') + '的背景音乐。');
        reload();
      };
      const del = async (name) => {
        if (!window.confirm('删掉「' + name + '」？')) return;
        const r = await api('DELETE', '/delete?p=asset&name=' + encodeURIComponent(name));
        if (!r.ok) { show(r.error, 'error'); return; }
        reload();
      };
      const cur1 = String((boot.rooms.room1 || {}).bgm || '');
      const cur2 = String((boot.rooms.room2 || {}).bgm || '');

      return h('div', null,
        h('div', { style: { ...card, ...row, marginBottom: 14 } },
          h('label', { style: { ...btn(true), display: 'inline-block' } },
            '上传音乐',
            h('input', {
              type: 'file', accept: 'audio/*', multiple: true, style: { display: 'none' },
              onChange: (e) => { const fs = Array.from(e.target.files || []); if (fs.length) upload(fs); e.target.value = ''; },
            })),
          h('div', { style: { flex: 1 } }),
          bgm.state.playing ? h(Btn, { small: true, onClick: bgm.stop }, '■ 停：' + bgm.state.name) : h('div', { style: { fontSize: 11, color: T.muted } }, '没在放'),
          h('input', {
            type: 'range', min: 0, max: 1, step: 0.05, value: bgm.state.volume,
            onChange: (e) => bgm.setVolume(e.target.value), style: { width: 120 },
          })),
        items.length === 0
          ? h(Empty, { title: '还没有音乐', hint: '上传几首，选给房间当背景音乐。' })
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            items.map((a) => h('div', { key: a.name, style: { ...card, padding: 10, ...row } },
              h(Btn, {
                small: true, primary: true,
                onClick: () => (bgm.state.playing && bgm.state.name === a.name ? bgm.stop() : bgm.play(a.name)),
              }, (bgm.state.playing && bgm.state.name === a.name) ? '■' : '▶'),
              h('div', { style: { flex: 1, minWidth: 0 } },
                h('div', { style: { fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, a.name),
                h('div', { style: { fontSize: 10, color: T.muted } }, fmtBytes(a.bytes) + (cur1 === a.name ? ' · 房间一' : '') + (cur2 === a.name ? ' · 房间二' : ''))),
              h(Btn, { small: true, primary: cur1 === a.name, onClick: () => setBgm('room1', a.name) }, '房间一'),
              h(Btn, { small: true, primary: cur2 === a.name, onClick: () => setBgm('room2', a.name) }, '房间二'),
              h(Btn, { small: true, onClick: () => del(a.name) }, '删')))),
      );
    }

    // ── 模板页 ─────────────────────────────────────────────────────
    function TemplatesPage({ boot, reload, show }) {
      const [draft, setDraft] = useState({
        system: (boot.templates || {}).system || '',
        scene: (boot.templates || {}).scene || '',
        extract: (boot.templates || {}).extract || '',
        style: (boot.templates || {}).style || '',
      });
      const [busy, setBusy] = useState(false);
      const save = async () => {
        setBusy(true);
        const r = await api('POST', '/config', { templates: draft });
        setBusy(false);
        if (!r.ok) { show(r.error, 'error'); return; }
        show('模板已保存，下一次生成就用新的。');
        reload();
      };
      const reset = (k) => setDraft((d) => ({ ...d, [k]: '' }));
      const area = (k, rows) => h('textarea', {
        value: draft[k], onChange: (e) => setDraft((d) => ({ ...d, [k]: e.target.value })),
        rows, style: { ...input, resize: 'vertical', fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12, lineHeight: 1.6 },
      });
      return h('div', null,
        h('div', { style: { fontSize: 12, color: T.muted, marginBottom: 12, lineHeight: 1.8 } },
          '留空 = 用内置默认。可用占位符：{name} {age} {gender} {personality} {appearance} {speechStyle} {behavior} {backstory} {relationship} {memories} {stickerLabels}；剧场模板用 {scene} {castBlock} {memoryBlock} {recent}；提炼模板用 {name} {transcript}。'),
        h(Field, { label: '对谈 · 系统提示词' }, area('system', 10)),
        h('div', { style: { ...row, marginBottom: 12 } }, h(Btn, { small: true, onClick: () => reset('system') }, '恢复默认')),
        h(Field, { label: '剧场 · 导演提示词' }, area('scene', 12)),
        h('div', { style: { ...row, marginBottom: 12 } }, h(Btn, { small: true, onClick: () => reset('scene') }, '恢复默认')),
        h(Field, { label: '记忆提炼 · 提示词' }, area('extract', 6)),
        h('div', { style: { ...row, marginBottom: 12 } }, h(Btn, { small: true, onClick: () => reset('extract') }, '恢复默认')),
        h(Field, { label: '文风（追加在两个模式的末尾）' }, area('style', 4)),
        h('div', { style: row, marginTop: 8 }, h(Btn, { primary: true, onClick: save, disabled: busy }, busy ? '保存中…' : '保存模板')));
    }

    // ── 接入页 ─────────────────────────────────────────────────────
    function ApiPage({ boot, reload, show }) {
      const llm = boot.llm || {};
      const [adult, setAdult] = useState(!!(boot.config && boot.config.adultUnlock));
      const [form, setForm] = useState({
        baseURL: llm.baseURL || 'https://api.deepseek.com/v1',
        model: llm.model || 'deepseek-chat',
        apiKey: '',
        apiKeyEnv: llm.apiKeyEnv || '',
        temperature: llm.temperature == null ? 0.9 : llm.temperature,
        maxTokens: llm.maxTokens || 900,
        timeoutMs: llm.timeoutMs || 120000,
        contextMessages: llm.contextMessages || 20,
      });
      const [busy, setBusy] = useState(false);
      const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

      const save = async () => {
        setBusy(true);
        const r = await api('POST', '/config', { llm: form });
        setBusy(false);
        if (!r.ok) { show(r.error, 'error'); return; }
        show('已保存。');
        reload();
      };
      const test = async () => {
        setBusy(true);
        const s = await api('POST', '/config', { llm: form });
        if (!s.ok) { setBusy(false); show(s.error, 'error'); return; }
        const r = await api('POST', '/llm/test', {});
        setBusy(false);
        if (!r.ok) { show(r.error, 'error'); return; }
        show('接通了：' + r.reply);
        reload();
      };
      const toggleAdult = async () => {
        const r = await api('POST', '/config', { adultUnlock: !adult });
        if (!r.ok) { show(r.error, 'error'); return; }
        setAdult(!adult);
        show(!adult ? '已开启成人向模式（18+）：落月的完整设定现在会注入提示词。' : '已关闭成人向模式：落月的露骨设定不再注入提示词。');
      };

      return h('div', { style: { maxWidth: 640 } },
        h('div', { style: { ...card, marginBottom: 12 } },
          h(Field, { label: '接口地址（OpenAI 兼容）' }, h('input', { value: form.baseURL, onChange: set('baseURL'), style: input, placeholder: 'https://api.deepseek.com/v1' })),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 } },
            h(Field, { label: '模型名' }, h('input', { value: form.model, onChange: set('model'), style: input, placeholder: 'deepseek-chat' })),
            h(Field, { label: '超时（毫秒）' }, h('input', { type: 'number', value: form.timeoutMs, onChange: set('timeoutMs'), style: input })),
          ),
          h(Field, {
            label: 'API Key' + (llm.hasKey ? '（已保存，留空 = 不改）' : ''),
            hint: '明文存在本实例的 config.json 里（不加密），不回传页面；也可以只填下面的环境变量名。',
          }, h('input', { type: 'password', value: form.apiKey, onChange: set('apiKey'), style: input, placeholder: llm.hasKey ? '已保存（留空不改）' : 'sk-…' })),
          h(Field, {
            label: '或者：读环境变量名',
            hint: '直接填了 key 就用上面的；没填 key 时从这里取（例如 DEEPSEEK_API_KEY）。',
          }, h('input', { value: form.apiKeyEnv, onChange: set('apiKeyEnv'), style: input, placeholder: 'DEEPSEEK_API_KEY' })),
          h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 } },
            h(Field, { label: '温度' }, h('input', { type: 'number', step: 0.05, min: 0, max: 2, value: form.temperature, onChange: set('temperature'), style: input })),
            h(Field, { label: '单次上限 tokens' }, h('input', { type: 'number', value: form.maxTokens, onChange: set('maxTokens'), style: input })),
            h(Field, { label: '带多少条历史' }, h('input', { type: 'number', value: form.contextMessages, onChange: set('contextMessages'), style: input })),
          ),
          h('div', { style: row },
            h(Btn, { primary: true, onClick: save, disabled: busy }, '保存'),
            h(Btn, { onClick: test, disabled: busy }, busy ? '测试中…' : '保存并测试')),
          h('div', { style: { ...row, marginTop: 10, paddingTop: 10, borderTop: '1px solid ' + T.b1 } },
            h(Btn, { onClick: toggleAdult }, adult ? '关闭成人向模式（18+）' : '开启成人向模式（18+）'),
            h('span', { style: { fontSize: 11, color: T.muted } },
              adult
                ? '已开启：落月等人设的露骨设定会进入提示词。'
                : '默认关闭：被标记为成人向的人设只注入安全占位，不注入露骨设定。'))),
        h('div', { style: { fontSize: 11, color: T.muted, lineHeight: 1.9 } },
          '· 这里只调用你填的地址；插件不经过 DSH 的模型通道，也不读 DSH 的凭据。',
          h('br'), '· 换模型/换服务商只改这一页，不用重装。',
          h('br'), '· 所有请求由本机直接发出，接口方能看到你发出的剧情文本和提示词。'),
      );
    }

    // ── 挂载 ───────────────────────────────────────────────────────
    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots;
        if (!slots) return;
        slots.inject('sidebar.panellist', () => slots.register(
          { name: 'sidebar.panellist', id: ID, order: 64, label: '流萤' },
          () => h('span', {
            style: { display: 'contents' },
            onMouseDown: prewarmFireflyDark,
            onClick: prewarmFireflyDark,
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') prewarmFireflyDark(); },
          }, h(Icon)),
        ));
        slots.inject('main', () => slots.register(
          { name: 'main', key: ID },
          () => h(Shell),
        ));
      },
    };
  },
});
