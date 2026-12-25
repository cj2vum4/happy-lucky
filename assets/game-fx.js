/* ============================================================
   遊戲室動畫與音效（三個遊戲共用；手繪風）
   - snapshot/flip：重畫棋盤前記下棋子位置，重畫後從舊位置滑／跳到新位置（FLIP）
     元素用 data-fxk 當 key；不見了的棋子可以留下「殘影」飛走（被吃掉）
   - burst：木屑、碎磚、墨點等小粒子；confetti：紙片彩帶；inkLine：手繪墨線
   - sfx：Web Audio 即時合成的音效（不需要音檔），可以關掉（localStorage hl-game-sound）
   - 手機設定「減少動態效果」時只保留淡入與音效
   ============================================================ */
(function (root) {
'use strict';

const VERSION = '2026-12-25.3';
const reduced = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
const rnd = (a, b) => a + Math.random() * (b - a);
const PAPER = ['#E8879E', '#F5C2CE', '#3F84A6', '#BFDBEA', '#F2C14E', '#8DC08F', '#fff'];

/* ---------- FLIP ---------- */
function snapshot(container) {
  const map = new Map();
  if (!container) return { map, w: 0 };
  container.querySelectorAll('[data-fxk]').forEach(el => {
    map.set(el.dataset.fxk, {
      left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0,
      node: el.cloneNode(true), parentCls: el.parentElement && el.parentElement !== container ? el.parentElement.classList[0] : ''
    });
  });
  return { map, w: container.offsetWidth };
}

/**
 * flip(container, snap, opts)
 *   opts.path(key, from, to) → 'line' | 'arc' | 'L' | 'Lh'（先上下再左右 'L'、先左右再上下 'Lh'）
 *   opts.ghost(key, info) → true 表示不見的棋子要留殘影飛走
 *   opts.duration
 */
function flip(container, snap, opts = {}) {
  if (!container || !snap || !snap.map.size || container.offsetWidth !== snap.w) return [];
  const moved = [];
  const seen = new Set();
  container.querySelectorAll('[data-fxk]').forEach(el => {
    const k = el.dataset.fxk;
    seen.add(k);
    const old = snap.map.get(k);
    if (!old) return;
    const nl = parseFloat(el.style.left) || 0, nt = parseFloat(el.style.top) || 0;
    const dx = old.left - nl, dy = old.top - nt;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    moved.push(k);
    if (reduced() || !el.animate) return;
    const kind = opts.path ? opts.path(k, old, { left: nl, top: nt }) : 'line';
    const dur = opts.duration || (kind === 'arc' ? 480 : kind === 'line' ? 280 : 400);
    let frames;
    if (kind === 'arc') {
      const lift = Math.min(60, 18 + Math.hypot(dx, dy) * 0.35);
      frames = [
        { transform: `translate(${dx}px,${dy}px) scale(1)`, offset: 0 },
        { transform: `translate(${dx / 2}px,${dy / 2 - lift}px) scale(1.18)`, offset: 0.5 },
        { transform: 'translate(0,0) scale(1.06)', offset: 0.85 },
        { transform: 'translate(0,0) scale(1)', offset: 1 }
      ];
    } else if (kind === 'L' || kind === 'Lh') {
      const corner = kind === 'L' ? { x: dx, y: 0 } : { x: 0, y: dy };   // 相對於新位置的轉角
      frames = [
        { transform: `translate(${dx}px,${dy}px)` },
        { transform: `translate(${corner.x}px,${corner.y}px)` },
        { transform: 'translate(0,0)' }
      ];
    } else {
      frames = [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'translate(0,0)' }];
    }
    el.style.zIndex = 6;
    const a = el.animate(frames, { duration: dur, easing: kind === 'line' ? 'cubic-bezier(.3,.7,.3,1)' : 'cubic-bezier(.45,.05,.4,1)' });
    a.onfinish = () => { el.style.zIndex = ''; };
  });
  // 不見了的棋子（被吃掉）：留殘影，旋轉飛出去
  if (opts.ghost) snap.map.forEach((info, k) => {
    if (seen.has(k) || !opts.ghost(k, info)) return;
    const parent = info.parentCls ? container.querySelector('.' + info.parentCls) : container;
    if (!parent) return;
    const g = info.node;
    g.removeAttribute('data-fxk');
    g.classList.remove('pickable', 'selected');
    g.classList.add('fx-ghost');
    g.style.pointerEvents = 'none';
    parent.appendChild(g);
    if (reduced() || !g.animate) { setTimeout(() => g.remove(), 300); return; }
    const dir = Math.random() < 0.5 ? -1 : 1;
    const a = g.animate([
      { transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1 },
      { transform: `translate(${dir * 14}px,-26px) rotate(${dir * 120}deg) scale(1.1)`, opacity: 1, offset: 0.35 },
      { transform: `translate(${dir * 46}px,40px) rotate(${dir * 320}deg) scale(.5)`, opacity: 0 }
    ], { duration: 620, delay: opts.ghostDelay || 180, easing: 'cubic-bezier(.4,.1,.6,1)', fill: 'both' });
    a.onfinish = () => g.remove();
  });
  return moved;
}

/* ---------- 粒子 ---------- */
// burst(container, x, y, { n, colors, kind: 'chip'|'brick'|'ink'|'spark', spread })
function burst(container, x, y, o = {}) {
  if (!container || reduced()) return;
  const n = o.n || 8, colors = o.colors || ['#8a6a40', '#b48a55', '#d9b77d'];
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    p.className = `fx-p fx-${o.kind || 'chip'}`;
    const sz = o.size ? rnd(o.size * 0.6, o.size) : rnd(4, 8);
    p.style.cssText = `left:${x - sz / 2}px;top:${y - sz / 2}px;width:${sz}px;height:${o.kind === 'brick' ? sz * 0.6 : sz}px;background:${colors[i % colors.length]}`;
    container.appendChild(p);
    const ang = (o.angle != null ? o.angle : 0) + rnd(-Math.PI, Math.PI) * (o.cone || 1);
    const dist = rnd(0.5, 1) * (o.spread || 26);
    const tx = Math.cos(ang) * dist, ty = Math.sin(ang) * dist + (o.gravity == null ? 10 : o.gravity);
    const a = p.animate([
      { transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1 },
      { transform: `translate(${tx}px,${ty}px) rotate(${rnd(-260, 260)}deg) scale(${o.kind === 'spark' ? 0.2 : 0.7})`, opacity: 0 }
    ], { duration: rnd(420, 700), delay: o.delay || 0, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'both' });
    a.onfinish = () => p.remove();
  }
}

// 手繪墨圈（落子、攻進王座時的一圈墨水）
function ring(container, x, y, r, color, delay = 0) {
  if (!container || reduced()) return;
  const el = document.createElement('i');
  el.className = 'fx-ring';
  el.style.cssText = `left:${x - r}px;top:${y - r}px;width:${r * 2}px;height:${r * 2}px;border-color:${color || 'var(--pea-dark)'}`;
  container.appendChild(el);
  const a = el.animate([
    { transform: 'scale(.3) rotate(-20deg)', opacity: 0.9 },
    { transform: 'scale(1.25) rotate(10deg)', opacity: 0 }
  ], { duration: 650, delay, easing: 'ease-out', fill: 'both' });
  a.onfinish = () => el.remove();
}

// 紙片彩帶（整個畫面），手繪感：不規則多邊形、搖擺落下
function confetti(o = {}) {
  if (reduced()) return;
  const host = document.body;
  const n = o.n || 46;
  const w = root.innerWidth, h = root.innerHeight;
  const layer = document.createElement('div');
  layer.className = 'fx-confetti';
  host.appendChild(layer);
  const shapes = ['polygon(0 10%,100% 0,90% 100%,8% 88%)', 'polygon(10% 0,100% 20%,85% 100%,0 75%)', 'polygon(50% 0,100% 100%,0 90%)', 'ellipse(50% 40%)'];
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    const sz = rnd(7, 13);
    p.style.cssText = `left:${rnd(0, w)}px;top:${-20 - rnd(0, 60)}px;width:${sz}px;height:${sz * rnd(0.6, 1.3)}px;background:${(o.colors || PAPER)[i % (o.colors || PAPER).length]};clip-path:${shapes[i % shapes.length]}`;
    layer.appendChild(p);
    const sway = rnd(-80, 80);
    p.animate([
      { transform: 'translate(0,0) rotate(0)' },
      { transform: `translate(${sway * 0.6}px,${h * 0.45}px) rotate(${rnd(180, 400)}deg)`, offset: 0.5 },
      { transform: `translate(${sway}px,${h + 60}px) rotate(${rnd(400, 760)}deg)` }
    ], { duration: rnd(1800, 2900), delay: rnd(0, 500), easing: 'cubic-bezier(.3,.2,.6,1)', fill: 'both' });
  }
  setTimeout(() => layer.remove(), 3600);
}

// 手繪墨線：pts = [{x,y},…]，畫在 container 裡（例如五連的那條線）
function inkLine(container, pts, o = {}) {
  if (!container || pts.length < 2) return;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'fx-inkline');
  svg.setAttribute('width', container.offsetWidth);
  svg.setAttribute('height', container.offsetHeight);
  const a = pts[0], b = pts[pts.length - 1];
  // 稍微彎一點、兩筆疊起來，看起來像手畫的
  const mk = (wob, wd, op) => {
    const mx = (a.x + b.x) / 2 + rnd(-wob, wob), my = (a.y + b.y) / 2 + rnd(-wob, wob);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', `M${a.x + rnd(-2, 2)},${a.y + rnd(-2, 2)} Q${mx},${my} ${b.x + rnd(-2, 2)},${b.y + rnd(-2, 2)}`);
    path.setAttribute('stroke', o.color || '#C4527A');
    path.setAttribute('stroke-width', wd);
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('fill', 'none');
    path.setAttribute('opacity', op);
    svg.appendChild(path);
    return path;
  };
  const paths = [mk(6, o.width || 7, 0.85), mk(9, (o.width || 7) * 0.45, 0.6)];
  container.appendChild(svg);
  if (reduced()) return svg;
  paths.forEach((p, i) => {
    const len = p.getTotalLength();
    p.style.strokeDasharray = len;
    p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 650, delay: (o.delay || 0) + i * 120, easing: 'ease-out', fill: 'both' });
  });
  return svg;
}

// 數字跳動（0 → n）
function countUp(el, to, ms = 700) {
  if (!el) return;
  if (reduced()) { el.textContent = to; return; }
  const t0 = performance.now();
  const step = t => {
    const k = Math.min(1, (t - t0) / ms);
    el.textContent = Math.round(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// 加一個只播一次的 class（動畫結束後拿掉，下次可以再播）
function once(el, cls, ms = 900, delay = 0) {
  if (!el) return;
  if (delay) { el.style.setProperty('--fx-delay', `${delay}ms`); }
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms + delay);
}

/* ---------- 音效（Web Audio 合成） ---------- */
const SFX = (() => {
  const KEY = 'hl-game-sound';
  let ctx = null, master = null, noiseBuf = null;
  let enabled = (() => { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } })();
  function ac() {
    if (!ctx) {
      const C = root.AudioContext || root.webkitAudioContext;
      if (!C) return null;
      ctx = new C();
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.6, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  // 手機瀏覽器要在使用者點擊後才能出聲
  const unlock = () => { if (enabled) ac(); };
  if (root.addEventListener) {
    root.addEventListener('pointerdown', unlock, { passive: true });
    root.addEventListener('keydown', unlock);
  }
  function tone(f, dur, o = {}) {
    const c = ctx, t = c.currentTime + (o.at || 0);
    const osc = c.createOscillator(), g = c.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(f, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    const v = o.gain == null ? 0.2 : o.gain;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + (o.attack || 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + dur + 0.02);
  }
  function noise(dur, o = {}) {
    const c = ctx, t = c.currentTime + (o.at || 0);
    const src = c.createBufferSource(); src.buffer = noiseBuf;
    const f = c.createBiquadFilter();
    f.type = o.filter || 'bandpass';
    f.frequency.setValueAtTime(o.freq || 1500, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    f.Q.value = o.q || 1.2;
    const g = c.createGain();
    const v = o.gain == null ? 0.25 : o.gain;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + (o.attack || 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t, Math.random() * 0.3); src.stop(t + dur + 0.02);
  }
  const notes = (fs, step, o) => fs.forEach((f, i) => tone(f, o.dur || 0.22, { ...o, at: (o.at || 0) + i * step }));
  const LIB = {
    tap: () => tone(700, 0.05, { type: 'triangle', gain: 0.06 }),
    // 木頭棋子放下：叩
    place: () => { noise(0.05, { freq: 1900, q: 3, gain: 0.35 }); tone(190, 0.09, { type: 'sine', gain: 0.22 }); },
    slide: () => noise(0.16, { freq: 700, to: 1400, q: 0.8, gain: 0.09, attack: 0.03 }),
    jump: () => { tone(320, 0.13, { type: 'sine', to: 640, gain: 0.12 }); noise(0.06, { freq: 2000, q: 2, gain: 0.12, at: 0.34 }); tone(170, 0.08, { gain: 0.16, at: 0.34 }); },
    // 蓋牆：咚＋木屑
    wall: () => { tone(120, 0.18, { type: 'triangle', to: 70, gain: 0.3 }); noise(0.09, { filter: 'lowpass', freq: 900, gain: 0.25 }); noise(0.05, { freq: 3200, q: 2, gain: 0.08, at: 0.05 }); },
    // 拆牆：喀啦喀啦
    break: () => { [0, 0.04, 0.09, 0.15, 0.22].forEach((at, i) => noise(0.05, { freq: 900 + i * 400, q: 2.5, gain: 0.3 - i * 0.04, at })); tone(85, 0.25, { type: 'triangle', gain: 0.22 }); },
    claim: () => notes([523, 659, 784, 1047], 0.07, { type: 'triangle', gain: 0.12, dur: 0.25 }),
    stone: () => { tone(1250, 0.035, { type: 'square', gain: 0.05 }); noise(0.04, { freq: 3500, q: 4, gain: 0.25 }); tone(320, 0.06, { gain: 0.08 }); },
    mark: () => tone(980, 0.06, { type: 'triangle', gain: 0.08 }),
    chip: () => { tone(1500, 0.09, { gain: 0.1 }); tone(2260, 0.07, { gain: 0.06, at: 0.025 }); noise(0.03, { freq: 5000, q: 3, gain: 0.1 }); },
    drum: () => { [0, 0.09, 0.18, 0.27].forEach(at => noise(0.06, { filter: 'lowpass', freq: 500, gain: 0.22, at })); },
    flip: () => noise(0.13, { freq: 900, to: 3600, q: 1.4, gain: 0.18, attack: 0.02 }),
    card: () => noise(0.08, { freq: 2600, q: 0.9, gain: 0.12, attack: 0.01 }),
    capture: () => { tone(560, 0.2, { type: 'square', to: 110, gain: 0.07 }); noise(0.12, { freq: 1200, q: 1, gain: 0.25 }); },
    throne: () => { notes([392, 523, 659, 784], 0.08, { type: 'triangle', gain: 0.14, dur: 0.3 }); noise(0.4, { freq: 6000, q: 0.7, gain: 0.05, at: 0.25 }); },
    turn: () => { tone(880, 0.18, { gain: 0.07 }); tone(1320, 0.26, { gain: 0.06, at: 0.09 }); },
    tick: () => tone(1050, 0.035, { type: 'square', gain: 0.035 }),
    win: () => { notes([523, 659, 784, 1047], 0.11, { type: 'triangle', gain: 0.16, dur: 0.32 }); notes([1568, 2093], 0.08, { gain: 0.05, at: 0.48, dur: 0.4 }); },
    lose: () => notes([523, 440, 370, 294], 0.16, { type: 'triangle', gain: 0.12, dur: 0.38 }),
    draw: () => notes([523, 523, 659], 0.14, { type: 'triangle', gain: 0.1, dur: 0.3 }),
    // 互傳表情：啵啵
    emote: () => { tone(620, 0.09, { type: 'sine', to: 900, gain: 0.14 }); tone(880, 0.12, { type: 'sine', to: 1250, gain: 0.12, at: 0.1 }); }
  };
  function play(name, delay = 0) {
    if (!enabled || !LIB[name]) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const go = () => { if (!ac()) return; try { LIB[name](); } catch (e) {} };
    if (delay) setTimeout(go, delay); else go();
  }
  function setEnabled(v) {
    enabled = !!v;
    try { localStorage.setItem(KEY, enabled ? 'on' : 'off'); } catch {}
    if (enabled) { ac(); play('tap'); }
  }
  return { play, setEnabled, get enabled() { return enabled; }, names: Object.keys(LIB) };
})();

root.HLGameFX = { VERSION, snapshot, flip, burst, ring, confetti, inkLine, countUp, once, reduced, sfx: SFX };
})(typeof window !== 'undefined' ? window : globalThis);
