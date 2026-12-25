/* 遊戲室畫面（games.html）：大廳、圍牆地盤、押注五子、排卡王棋 */
(function () {
'use strict';

const UI_VERSION = '2026-12-25.3';
// 三個遊戲腳本必須是同一版（service worker 可能給了舊的快取）
if (window.HLGameBuildGuard && !window.HLGameBuildGuard(UI_VERSION)) return;
const R = window.HLGameRules;
const Net = window.HLGameNet;
const W = R.wall, G = R.gomoku, K = R.cards;
const FX = window.HLGameFX, SFX = FX.sfx;
const fx = { uid: null, prev: null, myTurn: false, cardSig: {} };
const $ = id => document.getElementById(id);
const NAME_KEY = 'hl-review-role';       // 與評論共用 H／L 角色
const AI_LEVEL_KEY = 'hl-game-ai-level';
const LOCAL_KEY = g => `hl-game-local:${g}`;   // 跟電腦玩的進度（重新整理可接著下）
const AI_LEVEL_NAMES = { easy: '簡單', normal: '普通', hard: '很強' };
const GAME_NAMES = { wall: '圍牆地盤', gomoku: '押注五子', cards: '排卡王棋' };
const FIRST_LABELS = { wall: '誰先手（先擺放、先移動）', gomoku: '誰執黑（第一回合出題）', cards: '第一局誰先攻（之後每局輪流）' };
const initOptsFor = (g, meFirst) => (g === 'gomoku' ? { blackSide: meFirst ? 0 : 1 } : { first: meFirst ? 0 : 1 });
const nextOpts = (g, prev) => (g === 'gomoku' ? { blackSide: 1 - ((prev || {}).blackSide || 0) } : { first: 1 - ((prev || {}).first || 0) });
const COLOR_NAMES = ['黑', '白'];

let conn = null, doc = null, me = null, game = null;
const ui = { sel: -1, pend: null, picks: [], order: [], bid: 1, viewBoard: false, stepKey: '', turnKey: '', revealAt: 0 };

/* ---------- 小工具 ---------- */
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastTimer = 0;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}
// 內容沒變就不重設（避免動畫每次重播）
function setHTML(el, html) {
  if (el._h === html) return;
  el._h = html;
  el.innerHTML = html;
}
function myName() { return localStorage.getItem(NAME_KEY) === 'L' ? 'L' : 'H'; }
function nameOf(side) {
  const p = doc && doc.players[side];
  return p ? p.name : (side === 0 ? '房主' : '對方');
}
function sideLabel(side) {
  if (!me || me.spectator) return nameOf(side);
  return side === me.side ? `你（${nameOf(side)}）` : nameOf(side);
}
function showPage(id) {
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === id));
}
function boardPx(n) {
  const avail = Math.min(window.innerWidth, 430) - 28 - 6;
  const cell = Math.floor(Math.min(avail, 400) / n);
  return { cell, inner: cell * n };
}

/* ---------- 大廳 ---------- */
function initLobby() {
  const seg = $('whoSeg');
  const paint = () => seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.name === myName()));
  seg.addEventListener('click', e => {
    const b = e.target.closest('button[data-name]');
    if (!b) return;
    localStorage.setItem(NAME_KEY, b.dataset.name);
    paint();
  });
  paint();

  let createGame = 'wall', firstPick = 'rand';
  document.querySelectorAll('[data-create]').forEach(btn => btn.addEventListener('click', () => {
    createGame = btn.dataset.create;
    $('createTitle').textContent = `開房間・${GAME_NAMES[createGame]}`;
    $('createLabel').textContent = FIRST_LABELS[createGame];
    $('createSheet').hidden = false;
  }));
  $('firstSeg').addEventListener('click', e => {
    const b = e.target.closest('button[data-first]');
    if (!b) return;
    firstPick = b.dataset.first;
    $('firstSeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  });
  $('createGo').addEventListener('click', () => {
    $('createSheet').hidden = true;
    const meFirst = firstPick === 'rand' ? Math.random() < 0.5 : firstPick === 'me';
    enterRoom(createGame, Net.newRoomCode(), 'host', initOptsFor(createGame, meFirst));
  });

  document.querySelectorAll('[data-join]').forEach(btn => btn.addEventListener('click', () => {
    const g = btn.dataset.join;
    const input = document.querySelector(`[data-join-input="${g}"]`);
    const code = (input.value || '').replace(/\D/g, '');
    if (code.length !== 4) { toast('請輸入 4 位數房號'); input.focus(); return; }
    enterRoom(g, code, 'guest');
  }));
  document.querySelectorAll('[data-join-input]').forEach(inp => inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') document.querySelector(`[data-join="${inp.dataset.joinInput}"]`).click();
  }));

  // 跟電腦玩
  let aiGame = 'wall', aiFirst = 'rand';
  const aiLevel = () => (AI_LEVEL_NAMES[localStorage.getItem(AI_LEVEL_KEY)] ? localStorage.getItem(AI_LEVEL_KEY) : 'hard');
  const paintLevel = () => $('aiLevelSeg').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.level === aiLevel()));
  document.querySelectorAll('[data-ai]').forEach(btn => btn.addEventListener('click', () => {
    aiGame = btn.dataset.ai;
    $('aiTitle').textContent = `跟電腦玩・${GAME_NAMES[aiGame]}`;
    $('aiFirstLabel').textContent = FIRST_LABELS[aiGame];
    paintLevel();
    $('aiSheet').hidden = false;
  }));
  $('aiLevelSeg').addEventListener('click', e => {
    const b = e.target.closest('button[data-level]');
    if (!b) return;
    localStorage.setItem(AI_LEVEL_KEY, b.dataset.level);
    paintLevel();
  });
  $('aiFirstSeg').addEventListener('click', e => {
    const b = e.target.closest('button[data-first]');
    if (!b) return;
    aiFirst = b.dataset.first;
    $('aiFirstSeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  });
  $('aiGo').addEventListener('click', () => {
    $('aiSheet').hidden = true;
    const meFirst = aiFirst === 'rand' ? Math.random() < 0.5 : aiFirst === 'me';
    enterLocal(aiGame, initOptsFor(aiGame, meFirst), aiLevel(), null);
  });

  // 規則
  $('rulesBtn').addEventListener('click', () => {
    openRules(game || 'wall');
  });
  $('rulesSeg').addEventListener('click', e => {
    const b = e.target.closest('button[data-rules]');
    if (b) openRules(b.dataset.rules);
  });
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => {
    b.closest('.sheet-mask').hidden = true;
  }));
  document.querySelectorAll('.sheet-mask').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.hidden = true; }));

  // 回到上次的房間
  const sess = Net.loadSession();
  if (sess) {
    $('resumeCard').hidden = false;
    $('resumeText').textContent = `上次在「${GAME_NAMES[sess.game] || sess.game}」房間 ${sess.room}（${sess.role === 'host' ? '房主' : '加入者'}）`;
    $('resumeBtn').onclick = () => enterRoom(sess.game, sess.room, sess.role, sess.initOpts || undefined);
    $('resumeDrop').onclick = () => {
      Net.clearSession();
      try { localStorage.removeItem(`hl-game-doc:${sess.game}:${sess.room}`); } catch {}
      $('resumeCard').hidden = true;
    };
  } else {
    // 跟電腦玩到一半（重新整理或關掉頁面）
    const saved = loadLocal('wall') || loadLocal('gomoku') || loadLocal('cards');
    if (saved) {
      $('resumeCard').hidden = false;
      $('resumeText').textContent = `上次跟電腦（${AI_LEVEL_NAMES[saved.level] || ''}）玩「${GAME_NAMES[saved.game]}」還沒下完`;
      $('resumeBtn').onclick = () => enterLocal(saved.game, saved.initOpts, saved.level, saved);
      $('resumeDrop').onclick = () => { localStorage.removeItem(LOCAL_KEY(saved.game)); $('resumeCard').hidden = true; };
    }
  }

  // 邀請連結 ?g=wall&room=1234
  const qs = new URLSearchParams(location.search);
  const qg = qs.get('g'), qr = (qs.get('room') || '').replace(/\D/g, '');
  if (GAME_NAMES[qg] && qr.length === 4) {
    if (sess && sess.game === qg && sess.room === qr) enterRoom(qg, qr, sess.role, sess.initOpts || undefined);
    else enterRoom(qg, qr, 'guest');
  }
}

function openRules(g) {
  $('rulesSheet').hidden = false;
  $('rulesSeg').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.rules === g));
  document.querySelectorAll('[data-rules-body]').forEach(el => { el.hidden = el.dataset.rulesBody !== g; });
}

/* ---------- 房間 ---------- */
function enterRoom(g, room, role, initOpts) {
  if (conn) conn.leave(false);
  game = g; doc = null; me = null;
  Object.assign(ui, { sel: -1, pend: null, picks: [], order: [], bid: 1, viewBoard: false, stepKey: '', turnKey: '' });
  $('inviteBtn').hidden = false;
  $('hdrTitle').textContent = GAME_NAMES[g];
  $('hdrSub').textContent = `房號 ${room}`;
  $('roomCode').textContent = `房號 ${room}`;
  $('board').innerHTML = ''; $('board')._h = ''; $('controls')._h = '';
  $('players').innerHTML = '';
  $('controls').innerHTML = '';
  setHTML($('lastInfo'), '');
  $('hint').textContent = '連線中…';
  $('waiting').hidden = true;
  $('result').hidden = true;
  $('historyBox').hidden = true;
  showPage('page-play');
  const url = new URL(location.href);
  url.searchParams.set('g', g); url.searchParams.set('room', room);
  history.replaceState(null, '', url);
  conn = Net.connect({
    game: g, room, role, engine: R[g], initOpts, name: myName(),
    verify: g === 'gomoku' ? verifyReveal : null,
    onDoc: (d, m) => { doc = d; me = m; render(); },
    onStatus: setStatus,
    onError: msg => toast(msg),
    onEmote,
    onVersionMismatch: showUpdateButton
  });
}

/* ---------- 跟電腦玩 ---------- */
function loadLocal(g) {
  try {
    const d = JSON.parse(localStorage.getItem(LOCAL_KEY(g)) || 'null');
    return d && d.state && d.state.phase !== 'over' ? d : null;
  } catch { return null; }
}
function enterLocal(g, initOpts, level, saved) {
  if (conn) conn.leave(false);
  game = g; doc = null; me = null;
  Object.assign(ui, { sel: -1, pend: null, picks: [], order: [], bid: 1, viewBoard: false, stepKey: '', turnKey: '' });
  $('hdrTitle').textContent = GAME_NAMES[g];
  $('hdrSub').textContent = `跟電腦玩・${AI_LEVEL_NAMES[level]}`;
  $('roomCode').textContent = `電腦對戰・${AI_LEVEL_NAMES[level]}`;
  $('board').innerHTML = ''; $('board')._h = ''; $('controls')._h = '';
  $('players').innerHTML = '';
  $('controls').innerHTML = '';
  setHTML($('lastInfo'), '');
  $('hint').textContent = '';
  $('waiting').hidden = true;
  $('result').hidden = true;
  $('historyBox').hidden = true;
  $('inviteBtn').hidden = true;
  setStatus('', 'ok');
  showPage('page-play');
  const url = new URL(location.href);
  url.searchParams.delete('g'); url.searchParams.delete('room');
  history.replaceState(null, '', url);
  conn = connectLocal({ game: g, initOpts, level, saved, name: myName(), onDoc: (d, m) => { doc = d; me = m; render(); }, onError: msg => toast(msg), onEmote });
}

// 跟網路連線同樣的介面（act / leave / getDoc），但房主、對手都在這支手機上；電腦固定是 side 1
function connectLocal(opts) {
  const { game: g, level } = opts;
  const engine = R[g];
  const AI_SIDE = 1;
  const meInfo = { id: Net.clientId(), name: opts.name, isHost: true, side: 0, spectator: false, local: true };
  let d = opts.saved || {
    uid: Math.random().toString(36).slice(2, 10), game: g, room: 'AI', local: true, level,
    state: engine.init(opts.initOpts || {}), players: [{ id: meInfo.id, name: opts.name }, { id: 'cpu', name: '電腦' }],
    seq: 0, paused: false, initOpts: opts.initOpts || {}
  };
  d.players[0] = { id: meInfo.id, name: opts.name };   // 這支手機就是玩家本人
  d.state.deadline = 0;              // 跟電腦玩不計時
  d.thinking = false;
  let closed = false, reqId = 0, worker = null, timers = [];
  const save = () => { try { localStorage.setItem(LOCAL_KEY(g), JSON.stringify({ ...d, thinking: false })); } catch {} };
  const emit = () => { if (!closed) opts.onDoc(d, { ...meInfo, deadline: 0, peers: [meInfo.id, 'cpu'] }); };
  const later = (fn, ms) => { const t = setTimeout(() => { timers = timers.filter(x => x !== t); if (!closed) fn(); }, ms); timers.push(t); };
  let lastReveal = 0;
  function setState(next) {
    next.deadline = 0;
    if (g === 'gomoku' && d.state && next.history && d.state.history && next.history.length > d.state.history.length) lastReveal = Date.now();
    d.state = next; d.seq++;
    save();
    emit();
  }
  function aiTurn(s) {
    if (s.phase === 'over') return false;
    if (s.game === 'wall') return (s.phase === 'place' ? W.placeSlot(s)[0] : s.turn) === AI_SIDE;
    if (s.game === 'cards') {
      if (s.phase === 'arrange') return !!s.need[AI_SIDE];
      if (s.phase !== 'play') return false;
      return s.step === 'penalty' ? s.penaltyBy === AI_SIDE : s.turn === AI_SIDE;
    }
    const col = s.colorOf[AI_SIDE];
    if (s.phase === 'propose') return s.proposer === col;
    if (s.phase === 'bid') return !s.commits[col];
    if (s.phase === 'reveal') return s.bids[col] == null;
    return false;
  }
  function getWorker() {
    if (worker || typeof Worker === 'undefined') return worker;
    try {
      worker = new Worker(`assets/game-ai-worker.js?v=${encodeURIComponent(UI_VERSION)}`);
      worker.onmessage = e => onAnswer(e.data);
      worker.onerror = () => { try { worker.terminate(); } catch {} worker = false; maybeThink(true); };
    } catch { worker = false; }
    return worker;
  }
  let pending = null;
  function maybeThink(force) {
    const s = d.state;
    if (closed || !aiTurn(s) || (d.thinking && !force)) return;
    if (g === 'gomoku' && s.phase === 'reveal') {
      // 公開電腦先前決定的出價（雙方都已暗標送出）
      later(() => {
        const st = d.state;
        if (st.phase !== 'reveal' || st.bids[st.colorOf[AI_SIDE]] != null) return;
        const b = d.aiBid && d.aiBid.round === st.round && d.aiBid.idx === st.idx ? d.aiBid.bid : 1;
        try { setState(engine.apply(st, AI_SIDE, { t: 'reveal', bid: b }, Date.now())); } catch (err) { opts.onError('電腦出錯了：' + err.message); }
        maybeThink();
      }, 250);
      return;
    }
    d.thinking = true;
    emit();
    const id = ++reqId;
    pending = { id, seq: d.seq, started: Date.now() };
    const w = getWorker();
    const msg = { id, game: g, state: s, side: AI_SIDE, level };
    if (w) w.postMessage(msg);
    else later(() => {          // 沒有 Worker（很舊的瀏覽器）：直接在畫面執行緒算
      try { const r = window.HLGameAI[g].choose(s, AI_SIDE, { level }); onAnswer({ id, actions: r.actions, bid: r.bid, info: r.info }); }
      catch (err) { onAnswer({ id, error: err.message }); }
    }, 30);
  }
  function onAnswer(res) {
    if (closed || !pending || res.id !== pending.id) return;
    if (d.seq !== pending.seq) {
      // 想的時候局面變了（例如押注五子玩家先出價）：重想一次
      pending = null; d.thinking = false;
      maybeThink();
      return;
    }
    const started = pending.started;
    pending = null;
    if (res.bid != null) d.aiBid = { round: d.state.round, idx: d.state.idx, bid: res.bid };
    if (res.error || !res.actions || !res.actions.length) {
      d.thinking = false; emit();
      opts.onError('電腦出錯了：' + (res.error || '沒有可以走的步'));
      return;
    }
    // 至少「想」0.7 秒，移動和蓋牆之間停一下，看得清楚電腦做了什麼
    const acts = res.actions.slice();
    const step = () => {
      const a = acts.shift();
      try { setState(engine.apply(d.state, AI_SIDE, a, Date.now())); }
      catch (err) { d.thinking = false; emit(); opts.onError('電腦出錯了：' + err.message); return; }
      if (acts.length) later(step, 750);
      else { d.thinking = false; emit(); maybeThink(); }
    };
    // 押注五子剛開獎：等開獎動畫播完再出手
    const revealWait = g === 'gomoku' && lastReveal ? lastReveal + 2400 - Date.now() : 0;
    later(step, Math.max(0, 700 - (Date.now() - started), revealWait));
  }
  function act(a) {
    if (closed) return;
    try {
      if (a.t === '__rematch') {
        const prev = d.initOpts || {};
        d.initOpts = nextOpts(g, prev);
        d.aiBid = null;
        d.uid = Math.random().toString(36).slice(2, 10);
        d.thinking = false; pending = null;
        setState(engine.init(d.initOpts));
      } else {
        let next;
        try { next = engine.apply(d.state, meInfo.side, a, Date.now()); }
        catch (err) { throw d.thinking ? new Error('電腦還在想，等一下') : err; }
        setState(next);
      }
      maybeThink();
    } catch (err) {
      opts.onError(err.message || String(err));
    }
  }
  function leave(clear) {
    closed = true;
    timers.forEach(clearTimeout); timers = [];
    if (worker) { try { worker.terminate(); } catch {} }
    if (clear) localStorage.removeItem(LOCAL_KEY(g));
  }
  setTimeout(() => { emit(); maybeThink(); }, 0);
  // 傳表情給電腦：電腦過一下回一個表情
  const EMOTE_REPLY = { wait: 'think', think: 'smug', smug: 'sad', sad: 'smug', win: 'win' };
  function emote(e) { later(() => opts.onEmote && opts.onEmote('cpu', EMOTE_REPLY[e] || 'wait'), 900 + Math.random() * 500); }
  return { act, leave, emote, me: meInfo, getDoc: () => d, room: 'AI', game: g, local: true };
}

function leaveRoom() {
  if (conn) conn.leave(true);
  conn = null; doc = null; me = null; game = null;
  $('inviteBtn').hidden = false;
  $('hdrTitle').textContent = '遊戲室';
  $('hdrSub').textContent = 'Happy & Lucky 線上對戰';
  $('resumeCard').hidden = true;
  const url = new URL(location.href);
  url.searchParams.delete('g'); url.searchParams.delete('room');
  history.replaceState(null, '', url);
  showPage('page-lobby');
}

function showUpdateButton() {
  if ($('updateBtn')) return;
  const b = document.createElement('button');
  b.id = 'updateBtn'; b.type = 'button'; b.className = 'btn small primary'; b.textContent = '更新';
  b.style.marginLeft = '8px';
  b.onclick = () => window.HLGameForceUpdate && window.HLGameForceUpdate();
  $('netStatus').appendChild(b);
}

function setStatus(text, level) {
  const el = $('netStatus');
  el.hidden = !text || level === 'ok' || level === 'info';
  const keepBtn = $('updateBtn');
  el.textContent = text || '';
  if (keepBtn && level === 'error') el.appendChild(keepBtn);
  el.className = 'net-status' + (level === 'error' ? ' error' : '');
  $('connDot').className = 'conn ' + (level === 'ok' ? 'ok' : level || '');
  if (level === 'info' && text && !doc) $('hint').textContent = text;
}

async function invite() {
  if (!conn) return;
  const url = `${location.origin}${location.pathname}?g=${conn.game}&room=${conn.room}`;
  const text = `來玩「${GAME_NAMES[conn.game]}」！房號 ${conn.room}`;
  try {
    if (navigator.share) { await navigator.share({ title: '遊戲室', text, url }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('已複製邀請連結'); }
  catch { toast(`房號 ${conn.room}`); }
}

/* ---------- 共用渲染 ---------- */
function activeSides(s) {
  if (s.phase === 'over') return [];
  if (s.game === 'wall') return [s.phase === 'place' ? W.placeSlot(s)[0] : s.turn];
  if (s.game === 'cards') {
    if (s.phase === 'arrange') return [0, 1].filter(x => s.need[x]);
    if (s.phase !== 'play') return [];
    return [s.step === 'penalty' ? s.penaltyBy : s.turn];
  }
  if (s.phase === 'propose') return [G.sideOfColor(s, s.proposer)];
  if (s.phase === 'bid') return [0, 1].filter(side => !s.commits[s.colorOf[side]]);
  return [];
}
function isMyTurn(s) {
  return !!(me && !me.spectator && me.side >= 0 && !doc.paused && activeSides(s).includes(me.side));
}

function render() {
  if (!doc || !me) return;
  const s = doc.state;
  $('waiting').hidden = !(me.isHost && !doc.players[1]);
  $('waitCode').textContent = doc.room;
  if (!$('waiting').hidden) setHTML($('waitAv'), avHTML(0, 'wait'));

  if (s.phase !== 'over' && s.phase !== 'between') ui.viewBoard = false;
  const myTurn = isMyTurn(s);
  const tk = `${doc.uid}:${s.turnNo || 0}:${s.round || 0}:${s.phase}:${s.placed || 0}:${s.step || ''}`;
  if (tk !== ui.turnKey) {
    ui.turnKey = tk;
    if (myTurn && navigator.vibrate) navigator.vibrate(35);
  }

  // 動畫：跟上一個 state 比較（同一局才比；第一次畫或重新整理不重播）
  const prev = fx.uid === doc.uid && fx.prev !== s ? fx.prev : null;
  const fresh = fx.uid !== doc.uid || fx.prev !== s;
  if (prev) holdResult(prev, s);
  const snap = FX.snapshot($('board'));
  renderPlayers(s);
  if (s.game === 'wall') renderWall(s, myTurn); else if (s.game === 'cards') renderCards(s, myTurn); else renderGomoku(s, myTurn);
  if (doc.local && doc.thinking && !myTurn && s.phase !== 'over') $('hint').innerHTML = '電腦思考中<span class="thinking-dots"></span>';
  renderResult(s);
  tickTimer();
  if (fresh) {
    const wasMyTurn = fx.myTurn;
    fx.uid = doc.uid; fx.prev = s; fx.myTurn = myTurn;   // 先記下來：動畫裡可能會再呼叫 render()
    if (prev) playFx(prev, s, snap, myTurn, wasMyTurn);
    else fx.cardSig = {};
    if (s.game === 'cards') cardsSig(s, !prev);
  }
  fx.myTurn = myTurn;
}

function renderPlayers(s) {
  const act = activeSides(s);
  const moods = [moodOf(0, s), moodOf(1, s)];
  const peers = new Set(me.peers || []);
  const html = [0, 1].map(side => {
    const p = doc.players[side];
    const online = p && (peers.has(p.id) || p.id === Net.clientId());
    let icon = '', meta = '', big = '', tag = '';
    if (s.game === 'wall') {
      icon = `<span class="ppiece"><i class="mini-sq" style="background:var(--p${side})"></i><i class="mini-ci" style="background:var(--p${side})"></i></span>`;
      meta = `${side === s.first ? '先手' : '後手'} · 拆牆 ${s.breaks[side]} 次`;
      if (s.phase === 'over') big = `<b class="fx-num" data-n="${s.result.pts[side]}">${s.result.pts[side]}</b><small style="font-size:11px">格</small>`;
      else {
        const sure = securedArea(s)[side];
        if (sure) big = `<small style="font-size:11px">已圈 </small>${sure}`;
      }
    } else if (s.game === 'cards') {
      icon = `<span class="cp-ic" style="background:var(--p${side})">王</span>`;
      meta = `${side === s.first ? '這局先攻' : '這局後攻'} · 第 ${s.gameNo} 局`;
      big = `${s.wins[side]}<small style="font-size:11px">勝</small>`;
      if (s.phase !== 'over' && side === s.first) tag = '<span class="ptag">先攻</span>';
    } else {
      const col = s.colorOf[side];
      icon = `<span class="stone-ic ${col === 0 ? 'b' : 'w'}"></span>`;
      meta = `${COLOR_NAMES[col]}棋`;
      // 點數只給自己看；對方（與觀戰者）一律看不到
      big = side === me.side
        ? `${s.pts[col] - (s.spent ? s.spent[col] : 0)}<small style="font-size:11px">點</small>`
        : '<small style="font-size:13px;color:var(--coffee-light)">？點</small>';
      if (s.phase !== 'over' && s.proposer === col) tag = '<span class="ptag">出題</span>';
    }
    const who = !p ? '等待加入' : esc(p.name) + (me.side === side ? '<small style="font-size:11px;font-weight:400">（你）</small>' : '');
    // 角色頭像（自己的可以點，傳表情給對方）；遊戲的棋子圖示縮小放在頭像右下角
    const mine = side === me.side && !me.spectator;
    if (p) {
      const e = moods[side];
      const pick = mine && ui.emoteOpen ? `<div class="emote-pick ${side === 1 ? 'right' : ''}">${EMOTES.map(x => `<button type="button" data-ui="emotego" data-e="${x.e}">${avHTML(side, x.e)}<span>${x.label}</span></button>`).join('')}</div>` : '';
      icon = mine
        ? `<button type="button" class="pav-wrap mine" data-ui="emote" aria-label="傳表情給對方">${avHTML(side, e)}<span class="pav-badge">${icon}</span></button>${pick}`
        : `<span class="pav-wrap">${avHTML(side, e)}<span class="pav-badge">${icon}</span></span>`;
    }
    return `<div class="pchip ${act.includes(side) ? 'turn' : ''} ${p && !online ? 'offline' : ''}">${tag}${icon}
      <div><div class="pname">${who}</div><div class="pmeta">${meta}${p && !online ? ' · 離線' : ''}</div></div>
      <div class="pbig">${big}</div></div>`;
  }).join('');
  setHTML($('players'), html);
  // 表情換了 → 頭像跳一下
  ui.avShown = ui.avShown || {};
  [0, 1].forEach(side => {
    const key = `${doc.uid}:${avatarOf(side)}:${moods[side]}`;
    if (ui.avShown[side] && ui.avShown[side] !== key) FX.once(document.querySelectorAll('#players .pchip')[side]?.querySelector('.pav-wrap .pav'), 'pav-pop', 450);
    ui.avShown[side] = key;
  });
}

/* ---------- 角色頭像（Happy／Lucky／電腦）與互傳表情 ---------- */
const AV_SRC = { happy: 'assets/game-avatars/happy.webp', lucky: 'assets/game-avatars/lucky.webp', robot: 'assets/game-avatars/robot.webp' };
const EMO = { wait: 0, think: 1, smug: 2, sad: 3, win: 4 };
const EMOTES = [{ e: 'wait', label: '等你喔' }, { e: 'think', label: '嗯…' }, { e: 'smug', label: '哼哼' }, { e: 'sad', label: '嗚嗚' }, { e: 'win', label: '耶！' }];
// H＝Happy、L＝Lucky、電腦＝小機器人
function avatarOf(side) {
  const p = doc && doc.players[side];
  if (!p) return null;
  if (p.id === 'cpu') return 'robot';
  return p.name === 'L' ? 'lucky' : 'happy';
}
function finalMood(side, s) {
  const w = winnerSideOf(s);
  return w === -1 ? 'wait' : w === side ? 'win' : 'sad';
}
function moodOf(side, s) {
  const m = ui.mood && ui.mood[side];
  if (m && m.uid === doc.uid && m.until > Date.now()) return m.e;
  if (s.phase === 'over' || (s.game === 'cards' && s.phase === 'between')) return finalMood(side, s);
  if (s.phase === 'reveal') return 'think';
  return activeSides(s).includes(side) ? 'think' : 'wait';
}
function setMood(side, e, ms = 2600) {
  ui.mood = ui.mood || {}; ui.moodT = ui.moodT || {};
  ui.mood[side] = { e, until: Date.now() + ms, uid: doc.uid };
  clearTimeout(ui.moodT[side]);
  ui.moodT[side] = setTimeout(() => { if (doc) renderPlayers(doc.state); }, ms + 30);
}
function avHTML(side, e, cls = '') {
  const a = avatarOf(side);
  if (!a) return '';
  return `<span class="pav e-${e} ${cls}" style="background-image:url(${AV_SRC[a]});background-position:${EMO[e] * 25}% 0;border-color:var(--p${side})"></span>`;
}
function sendEmote(e) {
  ui.emoteOpen = false;
  if (!EMO.hasOwnProperty(e) || me.side < 0 || me.spectator) return;
  const now = Date.now();
  if (now - (ui.lastEmote || 0) < 1500) { toast('慢一點，等一下再傳'); renderPlayers(doc.state); return; }
  ui.lastEmote = now;
  if (conn && conn.emote) conn.emote(e);
  showEmote(me.side, e);
}
function onEmote(fromId, e) {
  if (!doc || !EMO.hasOwnProperty(e)) return;
  const side = doc.players.findIndex(p => p && p.id === fromId);
  if (side >= 0) showEmote(side, e);
}
// 在那個玩家的名牌下面跳出大頭像＋一句話
function showEmote(side, e) {
  setMood(side, e, 3200);
  renderPlayers(doc.state);
  const chip = document.querySelectorAll('#players .pchip')[side];
  if (!chip) return;
  document.querySelectorAll(`.emote-pop[data-side="${side}"]`).forEach(x => x.remove());
  const r = chip.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'emote-pop';
  el.dataset.side = side;
  el.style.left = `${r.left + r.width / 2}px`;
  el.style.top = `${r.bottom + 8}px`;
  el.innerHTML = `${avHTML(side, e)}<span class="ep-label">${(EMOTES.find(x => x.e === e) || {}).label || ''}</span>`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2700);
  SFX.play('emote');
  if (side !== me.side && navigator.vibrate) navigator.vibrate(20);
}

function tickTimer() {
  const box = $('timer');
  if (!doc || !me || doc.local || doc.state.phase === 'over' || doc.state.phase === 'between' || !doc.players[1]) { box.hidden = true; return; }
  box.hidden = false;
  if (doc.paused || !me.deadline) {
    $('timerFill').style.transform = 'scaleX(1)';
    $('timerText').textContent = doc.paused ? '暫停（等待對方連線）' : '';
    box.classList.remove('low');
    return;
  }
  const total = doc.state.phase === 'reveal' ? 10000 : (doc.state.turnMs || R.TURN_MS);
  const left = Math.max(0, me.deadline - Date.now());
  $('timerFill').style.transform = `scaleX(${Math.min(1, left / total)})`;
  const sec = Math.ceil(left / 1000);
  const pen = doc.state.game === 'cards' && doc.state.step === 'penalty' ? `${nameOf(doc.state.turn)} 超時・${nameOf(doc.state.penaltyBy)} 代走 ` : '';
  $('timerText').textContent = doc.state.phase === 'reveal' ? '公開出價中…' : `${pen}${sec} 秒`;
  box.classList.toggle('low', sec <= 8);
  if (sec !== ui.lastSec) {
    ui.lastSec = sec;
    if (sec <= 5 && sec > 0 && doc.state.phase !== 'reveal' && isMyTurn(doc.state)) SFX.play('tick');
  }
}
setInterval(tickTimer, 200);

function renderResult(s) {
  const box = $('result');
  const between = s.game === 'cards' && s.phase === 'between';
  if ((s.phase !== 'over' && !between) || ui.viewBoard) { box.hidden = true; return; }
  // 最後一步的動畫播完才跳結果
  const wait = (ui.holdUntil || 0) - Date.now();
  if (wait > 0) { box.hidden = true; clearTimeout(ui.holdT); ui.holdT = setTimeout(render, wait + 20); return; }
  box.hidden = false;
  $('rAvs').innerHTML = [0, 1].map(side => avHTML(side, finalMood(side, s))).join('<span class="r-vs">vs</span>');
  $('rematchBtn').textContent = between ? '下一局' : '再來一局';
  if (s.game === 'cards') { renderCardsResult(s, between); return; }
  let winSide = -1;
  if (s.game === 'wall') winSide = s.result.winner;
  else winSide = s.result.winner === -1 ? -1 : G.sideOfColor(s, s.result.winner);
  let title;
  if (winSide === -1) title = '平手';
  else if (me.spectator || me.side < 0) title = `${nameOf(winSide)} 獲勝`;
  else title = winSide === me.side ? '你贏了！' : '你輸了';
  $('rTitle').textContent = title;
  let detail = '';
  if (s.game === 'wall') {
    detail = `${esc(nameOf(0))}　${s.result.pts[0]} 格<br>${esc(nameOf(1))}　${s.result.pts[1]} 格`;
    if (s.result.stuck) detail += '<br>雙方都無法移動，提前結束計分';
  } else if (winSide === -1) {
    detail = s.result.both ? '雙方在同一回合都剛好連成五顆' : '棋盤上已經找不到可以出題的連續 3 格';
  } else {
    detail = `${esc(nameOf(winSide))}（${COLOR_NAMES[s.result.winner]}）剛好連成五顆<br>第 ${s.history.length ? s.history[s.history.length - 1].round : 1} 回合分出勝負`;
  }
  $('rDetail').innerHTML = detail;
  $('rematchBtn').hidden = me.spectator || me.side < 0;
}

/* ============================================================
   圍牆地盤
   ============================================================ */
// 只含單一玩家棋子的封閉區域 → 已確保的格數
function securedArea(s) {
  if (s.phase === 'place') return [0, 0];
  const sc = W.score(s);
  const owners = {};
  s.pieces.forEach(p => {
    const rid = sc.regionId[p.r * 7 + p.c];
    (owners[rid] = owners[rid] || new Set()).add(p.owner);
  });
  const out = [0, 0];
  Object.entries(owners).forEach(([rid, set]) => {
    if (set.size === 1) out[[...set][0]] += sc.regionSize[rid];
  });
  return out;
}

function renderWall(s, myTurn) {
  const { cell, inner } = boardPx(7);
  const board = $('board');
  board.className = 'board wall';
  board.style.width = board.style.height = `${inner + 6}px`;

  const stepKey = `${s.turnNo}:${s.step}:${s.phase}:${s.placed}`;
  if (stepKey !== ui.stepKey) { ui.stepKey = stepKey; ui.pend = null; if (s.step !== 'move') ui.sel = -1; }
  if (!myTurn) { ui.sel = -1; ui.pend = null; }

  // 區域著色：只含一方棋子的區域
  const sc = W.score(s);
  const owners = {};
  if (s.phase !== 'place') s.pieces.forEach(p => {
    const rid = sc.regionId[p.r * 7 + p.c];
    (owners[rid] = owners[rid] || new Set()).add(p.owner);
  });
  const occupied = new Set(s.pieces.map(p => p.r * 7 + p.c));
  const targets = new Map();   // 格子 → 是否要拆牆（false = 有一般步）
  const selMoves = myTurn && s.step === 'move' && ui.sel >= 0 ? W.movesFor(s, ui.sel) : [];
  if (!ui.pend) selMoves.forEach(m => {
    const i = m.r * 7 + m.c;
    targets.set(i, targets.has(i) ? targets.get(i) && !!m.brk : !!m.brk);
  });
  const last = s.last || {};
  const fromCell = last.move && last.side !== me.side ? last.move.from.r * 7 + last.move.from.c : -1;

  const parts = [];
  for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
    const i = r * 7 + c;
    const set = owners[sc.regionId[i]];
    let cls = 'wcell';
    if (set && set.size === 1) cls += ` tint${[...set][0]}`;
    else if (s.phase === 'over' && !set) cls += ' tintx';
    if (myTurn && s.phase === 'place' && !occupied.has(i)) cls += ' placeable';
    if (targets.has(i)) cls += targets.get(i) ? ' target brk' : ' target';
    if (ui.pend && ui.pend.r * 7 + ui.pend.c === i) cls += ' chosen';
    if (i === fromCell) cls += ' from';
    parts.push(`<div class="${cls}" data-cell="${r},${c}" style="left:${c * cell}px;top:${r * cell}px;width:${cell}px;height:${cell}px"></div>`);
  }
  // 牆
  const wallDiv = (k, cls) => {
    const [kind, rest] = [k[0], k.slice(1)];
    const [r, c] = rest.split('_').map(Number);
    const t = Math.max(5, Math.round(cell * 0.13));
    if (kind === 'h') return `<div class="wwall ${cls}" data-wk="${k}" style="left:${c * cell - 2}px;top:${(r + 1) * cell - t / 2}px;width:${cell + 4}px;height:${t}px"></div>`;
    return `<div class="wwall ${cls}" data-wk="${k}" style="left:${(c + 1) * cell - t / 2}px;top:${r * cell - 2}px;width:${t}px;height:${cell + 4}px"></div>`;
  };
  Object.entries(s.walls).forEach(([k, b]) => {
    const fresh = (last.wall === k && last.side !== me.side) || (s.cur && s.cur.wall === k);
    const tob = ui.pend && ui.pend.opts.includes(k);
    const multi = tob && ui.pend.opts.length > 1;
    parts.push(wallDiv(k, `b${b - 1}${fresh ? ' fresh' : ''}${tob ? ' tobreak' : ''}${multi && ui.pend.brk === k ? ' picked' : ''}${multi && ui.pend.brk && ui.pend.brk !== k ? ' unpicked' : ''}`));
    if (multi) {
      // 兩道都能拆：放一塊比較好點的透明感應區
      const [kind, rest] = [k[0], k.slice(1)];
      const [r, c] = rest.split('_').map(Number);
      const th = Math.round(cell * 0.62);
      const style = kind === 'h'
        ? `left:${c * cell}px;top:${(r + 1) * cell - th / 2}px;width:${cell}px;height:${th}px`
        : `left:${(c + 1) * cell - th / 2}px;top:${r * cell}px;width:${th}px;height:${cell}px`;
      parts.push(`<div class="wbrkpick" data-brk="${k}" style="${style}"></div>`);
    }
  });
  if (last.brk && !s.walls[last.brk] && last.side !== me.side) parts.push(wallDiv(last.brk, 'broken'));
  if (s.cur && s.cur.brk && !s.walls[s.cur.brk]) parts.push(wallDiv(s.cur.brk, 'broken'));

  // 棋子
  const psz = Math.round(cell * 0.7);
  const canPick = myTurn && s.step === 'move' && !ui.pend;
  s.pieces.forEach((p, i) => {
    const pickable = canPick && p.owner === me.side && W.movesFor(s, i).length > 0;
    const cls = `wpiece ${p.kind} o${p.owner}${pickable ? ' pickable' : ''}${ui.sel === i ? ' selected' : ''}`;
    const label = esc(Array.from((doc.players[p.owner] || {}).name || '')[0] || '');   // 棋子上只放一個字（電腦 → 電）
    parts.push(`<div class="${cls}" data-piece="${i}" data-fxk="w${i}" style="left:${p.c * cell + (cell - psz) / 2}px;top:${p.r * cell + (cell - psz) / 2}px;width:${psz}px;height:${psz}px;font-size:${Math.round(psz * 0.55)}px">${label}</div>`);
  });

  // 蓋牆位置
  if (myTurn && s.step === 'wall') {
    W.buildable(s).forEach(k => {
      const [r, c] = k.slice(1).split('_').map(Number);
      const th = Math.round(cell * 0.62);
      const style = k[0] === 'h'
        ? `left:${c * cell}px;top:${(r + 1) * cell - th / 2}px;width:${cell}px;height:${th}px`
        : `left:${(c + 1) * cell - th / 2}px;top:${r * cell}px;width:${th}px;height:${cell}px`;
      parts.push(`<div class="wslot ${k[0]}" data-slot="${k}" style="${style}"></div>`);
    });
  }
  setHTML(board, parts.join(''));

  // 提示
  const hint = $('hint');
  hint.classList.toggle('mine', myTurn);
  const kindName = k => (k === 'sq' ? '方形' : '圓形');
  let text = '';
  if (s.phase === 'over') text = '遊戲結束';
  else if (!doc.players[1]) text = '等待對方加入…';
  else if (doc.paused) text = '對方離線中，連線恢復後繼續';
  else if (me.spectator || me.side < 0) text = '觀戰中';
  else if (s.phase === 'place') {
    const [side, kind] = W.placeSlot(s);
    text = myTurn ? `放置你的${kindName(kind)}棋子：點任一空格` : `等待 ${nameOf(side)} 放置${kindName(kind)}棋子…`;
  } else if (!myTurn) text = `${nameOf(s.turn)} 的回合…`;
  else if (s.step === 'move') {
    const mustBreak = !s.pieces.some((p, i) => p.owner === me.side && W.movesFor(s, i).some(m => !m.brk));
    if (ui.pend && ui.pend.opts.length > 1 && !ui.pend.brk) text = '兩條路線各被一道牆擋住：點一道紅色閃爍的牆，選要拆哪一道';
    else if (ui.pend) text = '要拆掉紅色閃爍的那道牆，穿過去嗎？（每場只能拆 1 次）';
    else if (ui.sel < 0) text = mustBreak
      ? '不拆牆就走不了：這回合一定要拆一道路上的牆穿過去'
      : '選一顆棋子：方形直走 1～2 格；圓形走 1 格，或 L 型走 2 格（先直再橫）';
    else text = selMoves.some(m => m.brk) ? '點亮點移動（紅點＝要先拆路上的一道牆）' : '點亮點移動';
  } else if (s.step === 'wall') text = '點綠色位置蓋一道牆（走錯了可以撤銷移動）';
  hint.textContent = text;

  // 控制
  const ctl = [];
  if (myTurn && s.step === 'wall') ctl.push('<button class="btn ghost" data-ui="undo">↶ 撤銷移動</button>');
  if (myTurn && s.step === 'move') {
    if (ui.pend) {
      ctl.push(`<button class="btn danger" data-ui="dobreak"${ui.pend.brk ? '' : ' disabled'}>拆牆並移動</button>`);
      ctl.push('<button class="btn ghost" data-ui="nobreak">取消</button>');
    } else if (ui.sel >= 0) {
      ctl.push('<button class="btn ghost" data-ui="desel">重選棋子</button>');
    }
  }
  if (s.phase === 'over' && ui.viewBoard) ctl.push('<button class="btn primary" data-ui="showres">看結果</button>');
  $('controls').innerHTML = ctl.join('');

  // 上一手
  let info = '';
  if (s.phase !== 'place' && last.side != null && s.turnNo > 1 || (s.phase === 'over' && last.side != null)) {
    const who = sideLabel(last.side);
    if (last.skipped) info = `${esc(who)} 超時，回合跳過`;
    else {
      const bits = [];
      if (last.brk) bits.push('拆掉一道牆穿過');
      if (last.move) bits.push(`移動${kindName(s.pieces[last.move.i].kind)}`);
      else bits.push('沒有移動');
      bits.push(last.wall ? '蓋了一道牆' : '沒有地方蓋牆');
      info = `${esc(who)}：${bits.join('，')}`;
    }
  }
  if (s.phase === 'move' && W.score(s).separated) {
    const who = [0, 1].filter(x => s.breaks[x] > 0).map(x => esc(sideLabel(x))).join('、');
    const note = `<span class="sep-note">地盤已經分開，但 ${who} 還能拆牆，遊戲繼續</span>`;
    info = info ? `${info}<br>${note}` : note;
  }
  if (s.skips && s.skips.length) {
    const sk = [...new Set(s.skips)].map(x => `${esc(sideLabel(x))}：兩顆棋子都走不了，回合自動跳過`).join('<br>');
    info = info ? `${info}<br>${sk}` : sk;
  }
  setHTML($('lastInfo'), info);
  $('historyBox').hidden = true;
}

function onWallTap(e) {
  const s = doc && doc.state;
  if (!s || s.game !== 'wall' || !isMyTurn(s)) return;
  if (ui.pend) {   // 等待確認拆牆；兩道可選時點牆選擇
    const b = e.target.closest('[data-brk]');
    if (b && ui.pend.opts.includes(b.dataset.brk)) { ui.pend.brk = b.dataset.brk; render(); }
    return;
  }
  const slot = e.target.closest('[data-slot]');
  if (slot) { conn.act({ t: 'wall', k: slot.dataset.slot }); return; }
  const pieceEl = e.target.closest('[data-piece]');
  if (pieceEl) {
    const i = Number(pieceEl.dataset.piece);
    const p = s.pieces[i];
    if (p.owner !== me.side) return;
    if (s.step === 'move') {
      if (!W.movesFor(s, i).length) { toast('這顆棋子現在走不了'); return; }
      ui.sel = ui.sel === i ? -1 : i;
      SFX.play('tap');
      render();
    }
    return;
  }
  const cellEl = e.target.closest('[data-cell]');
  if (!cellEl) return;
  const [r, c] = cellEl.dataset.cell.split(',').map(Number);
  if (s.phase === 'place') { conn.act({ t: 'place', r, c }); return; }
  if (s.step === 'move' && ui.sel >= 0) {
    const ms = W.movesFor(s, ui.sel).filter(x => x.r === r && x.c === c);
    if (!ms.length) { ui.sel = -1; render(); return; }
    if (ms.every(m => m.brk)) {
      const opts = ms.map(m => m.brk);
      ui.pend = { i: ui.sel, r, c, opts, brk: opts.length === 1 ? opts[0] : null };
      render(); return;
    }
    conn.act({ t: 'move', i: ui.sel, r, c }); ui.sel = -1;
  }
}

/* ============================================================
   押注五子
   ============================================================ */
const pendKey = () => `hl-gomoku-bid:${doc.room}:${doc.uid}`;
function loadPending() { try { return JSON.parse(sessionStorage.getItem(pendKey()) || 'null'); } catch { return null; } }

// 房主驗證公開的出價是否與先前送出的雜湊一致
async function verifyReveal(state, side, action) {
  if (action.t !== 'reveal') return action;
  const color = state.colorOf[side];
  const h = state.commits[color];
  if (!h || h === 'auto') return action;
  const calc = await Net.sha256(`${action.bid}:${action.salt}`);
  return calc === h ? { t: 'reveal', bid: action.bid } : { t: 'reveal', bid: 1, bad: true };
}

// 已點選的格子是否還能湊成一組「同一條線上連續 3 個空格」（橫、直、斜）
function picksFeasible(board, picks) {
  return G.allTriples(board).some(t => picks.every(i => t.includes(i)));
}

const CIRCLED = ['①', '②', '③'];

function renderGomoku(s, myTurn) {
  const n = 15;
  const { cell, inner } = boardPx(n);
  const board = $('board');
  board.className = 'board gomoku';
  board.style.width = board.style.height = `${inner + 6}px`;
  const myColor = me.side >= 0 ? s.colorOf[me.side] : -1;

  const stepKey = `${s.round}:${s.phase}:${s.idx}`;
  if (stepKey !== ui.stepKey) {
    ui.stepKey = stepKey;
    if (s.phase !== 'propose') ui.picks = [];
    if (s.phase === 'bid' && myColor >= 0) ui.bid = Math.min(Math.max(1, ui.bid), G.maxBid(s, myColor));
  }
  if (!myTurn || s.phase !== 'propose') ui.picks = [];

  // 交叉點座標（第 r 條橫線、第 c 條直線）
  const pos = i => ({ x: (i % n + 0.5) * cell, y: (Math.floor(i / n) + 0.5) * cell });
  const at = (i, sz) => { const { x, y } = pos(i); return `left:${x - sz / 2}px;top:${y - sz / 2}px;width:${sz}px;height:${sz}px`; };
  const parts = [];
  for (let k = 0; k < n; k++) {
    parts.push(`<div class="gline" style="left:${cell / 2}px;top:${(k + 0.5) * cell - 0.5}px;width:${inner - cell}px;height:1px"></div>`);
    parts.push(`<div class="gline" style="top:${cell / 2}px;left:${(k + 0.5) * cell - 0.5}px;height:${inner - cell}px;width:1px"></div>`);
  }
  [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]].forEach(([r, c]) => parts.push(`<div class="gstar" style="left:${(c + 0.5) * cell}px;top:${(r + 0.5) * cell}px"></div>`));
  const freshCells = s.cells ? [] : (s.last ? s.last.cells : []);
  const fresh = new Set(freshCells);
  const winLine = new Set(s.result && s.result.line ? s.result.line : []);
  // 開獎動畫進行中：重畫時用負的 animation-delay 接續，不會因為重畫而跳掉
  const rv = ui.reveal && ui.reveal.uid === doc.uid && s.last && ui.reveal.round === s.last.round && Date.now() < ui.reveal.end ? ui.reveal : null;
  const dropStyle = i => {
    if (!rv) return '';
    const k = rv.cells.indexOf(i);
    return k < 0 ? '' : `;animation-delay:${rv.t0 + REVEAL_LEAD + k * REVEAL_STEP - Date.now()}ms`;
  };
  const ssz = Math.round(cell * 0.88);
  s.board.forEach((v, i) => {
    if (v < 0) return;
    const dr = dropStyle(i);
    parts.push(`<div class="gstone ${v === 0 ? 'b' : 'w'}${fresh.has(i) ? ' fresh' : ''}${winLine.has(i) ? ' win' : ''}${dr ? ' fx-drop' : ''}" data-gi="${i}" style="${at(i, ssz)}${dr}"></div>`);
  });
  const msz = Math.round(cell * 0.92);
  const fsz = Math.max(10, Math.round(cell * 0.5));
  if (s.cells) s.cells.forEach((i, k) => {
    // 3 格標完才公布：已標的格子只標「已標」，不顯示誰拿到
    const cls = k < s.idx ? 'offer done' : k === s.idx ? 'offer cur' : 'offer next';
    parts.push(`<div class="gmark ${cls}" style="${at(i, msz)};font-size:${fsz}px">${k + 1}</div>`);
  });
  if (myTurn && s.phase === 'propose') ui.picks.forEach((i, k) => {
    parts.push(`<div class="gmark preview" style="${at(i, msz)};font-size:${fsz}px">${k + 1}</div>`);
  });
  parts.push('<div class="gtap" data-gtap="1"></div>');
  setHTML(board, parts.join(''));
  board.dataset.cell = cell;

  // 提示與控制
  const hint = $('hint');
  hint.classList.toggle('mine', myTurn);
  const ctl = [];
  const proposerName = nameOf(G.sideOfColor(s, s.proposer));
  let text = '';
  const committed = myColor >= 0 && !!s.commits[myColor];
  if (s.phase === 'over') text = '遊戲結束';
  else if (!doc.players[1]) text = '等待對方加入…';
  else if (doc.paused) text = '對方離線中，連線恢復後繼續';
  else if (s.phase === 'propose') {
    text = myTurn
      ? `依序點一條線上連續的 3 個交叉點（橫直斜都可以，${ui.picks.length}/3），點的順序就是標的順序`
      : `第 ${s.round} 回合：等待 ${proposerName}（${COLOR_NAMES[s.proposer]}）出題…`;
    if (myTurn) {
      const ready = ui.picks.length === 3 && G.isLineTriple(ui.picks) && G.tripleOk(s.board, ui.picks);
      ctl.push(`<button class="btn primary" data-ui="propose" ${ready ? '' : 'disabled'}>確定出題</button>`);
      if (ui.picks.length) ctl.push('<button class="btn ghost" data-ui="repick">重選</button>');
    }
  } else if (s.phase === 'bid') {
    const tieNote = `同價由${COLOR_NAMES[1 - s.proposer]}得`;
    const cellNo = `第 ${s.idx + 1}/3 格`;
    if (me.spectator || me.side < 0) text = `${cellNo}：雙方暗標中…`;
    else if (!committed) {
      const max = G.maxBid(s, myColor);
      const left = s.pts[myColor] - s.spent[myColor];
      const reserve = 2 - s.idx;
      text = `${cellNo}暗標：出價高的人拿下這一格（${tieNote}）`;
      ui.bid = Math.min(Math.max(1, ui.bid), max);
      ctl.push(`<div class="bidbox">
        <div class="bid-cell">${CIRCLED[s.idx]} ${cellNo}・本回合還剩 <b>${left}</b> 點${reserve ? `（要替後面 ${reserve} 格各留 1）` : ''}</div>
        <div class="bid-row"><button class="btn" data-ui="bidminus">−</button><div class="bid-num" id="bidNum">${ui.bid}</div><button class="btn" data-ui="bidplus">＋</button></div>
        <input class="bid-range" id="bidRange" type="range" min="1" max="${max}" value="${ui.bid}" ${max <= 1 ? 'disabled' : ''}>
        <div class="bid-quick"><button class="btn small" data-ui="bidset" data-v="1">1</button><button class="btn small" data-ui="bidset" data-v="${Math.max(1, Math.floor(max / 2))}">一半</button><button class="btn small" data-ui="bidset" data-v="${max}">最多 ${max}</button></div>
        <button class="btn primary bid-go" data-ui="bidgo">暗標送出</button>
        <div class="note" style="margin-top:6px">3 格標完後，剩下的點數除以 2 留到下回合（再 +10）</div>
      </div>`);
    } else {
      const pend = loadPending();
      text = `${cellNo}：已出價，等待對方…`;
      const mine = pend && pend.round === s.round && pend.idx === s.idx ? pend.bid : '?';
      ctl.push(`<div class="bid-wait">這一格你出價 <b>${mine}</b> 點</div>`);
    }
    if (doc.players[1]) {
      ctl.push(`<div style="width:100%;text-align:center">${[0, 1].map(col => `<span class="flag ${s.commits[col] ? 'done' : ''}">${COLOR_NAMES[col]} ${esc(nameOf(G.sideOfColor(s, col)))}：${s.commits[col] ? '已出價' : '思考中'}</span>`).join('')}</div>`);
    }
  } else if (s.phase === 'reveal') {
    text = `第 ${s.idx + 1}/3 格：確認出價中…`;
    autoReveal(s, myColor);
  }
  if (s.phase === 'over' && ui.viewBoard) ctl.push('<button class="btn primary" data-ui="showres">看結果</button>');
  hint.textContent = text;
  $('controls').innerHTML = ctl.join('');
  const range = $('bidRange');
  if (range) range.addEventListener('input', () => { ui.bid = Number(range.value); $('bidNum').textContent = ui.bid; });

  // 本回合進行中：只列已標的格子與自己的出價（3 格標完才公布誰拿到）
  // 出價不公開：結果只顯示這格誰拿到；玩家可以看到自己出了多少（不顯示同價、對方超時等會洩漏出價的資訊）
  const myBidNote = x => {
    if (myColor < 0) return '';
    if (x.auto && x.auto[myColor]) return '　<small>你超時，自動出 1</small>';
    return `　<small>你出 ${x.bids[myColor]}</small>`;
  };
  const winLabel = x => (myColor < 0 ? `${COLOR_NAMES[x.win]}得` : x.win === myColor ? '<b>你拿到</b>' : '對方拿到');
  const cellLine = (x, k) => `<span class="rv-line${rv ? ' fx-drop' : ''}"${rv ? ` style="animation-delay:${rv.t0 + REVEAL_LEAD + k * REVEAL_STEP - Date.now()}ms"` : ''}>${CIRCLED[k]} ${winLabel(x)}${myBidNote(x)}</span>`;
  if (s.cellRes && s.cellRes.length) {
    const doneLine = (x, k) => `${CIRCLED[k]} 已標${myBidNote(x)}`;
    setHTML($('lastInfo'), `<span>第 ${s.round} 回合・3 格標完才公布結果<br>${s.cellRes.map(doneLine).join('<br>')}</span>`);
  } else if (s.last) {
    setHTML($('lastInfo'), `<span class="reveal">第 ${s.last.round} 回合結果<br>${s.last.res.map(cellLine).join('')}</span>`);
  } else setHTML($('lastInfo'), '');
  const hb = $('historyBox');
  hb.hidden = !s.history.length;
  $('historyList').innerHTML = s.history.map(h =>
    `<li>${COLOR_NAMES[h.proposer]}出題｜${h.res.map((x, k) => `${CIRCLED[k]} ${winLabel(x)}${myColor >= 0 ? `（你出 ${x.bids[myColor]}）` : ''}`).join('　')}</li>`).join('');
}

function autoReveal(s, myColor) {
  if (myColor < 0 || !s.commits[myColor] || s.commits[myColor] === 'auto' || s.bids[myColor] != null) return;
  if (Date.now() - ui.revealAt < 1500) return;
  const pend = loadPending();
  if (!pend || pend.round !== s.round || pend.idx !== s.idx) return;
  ui.revealAt = Date.now();
  conn.act({ t: 'reveal', bid: pend.bid, salt: pend.salt });
  // 萬一訊息遺失，1.6 秒後再檢查一次
  setTimeout(() => { if (doc && doc.state.phase === 'reveal') render(); }, 1600);
}

async function sendBid() {
  const s = doc.state;
  const myColor = s.colorOf[me.side];
  const bid = Math.min(Math.max(1, Math.floor(ui.bid)), G.maxBid(s, myColor));
  const salt = Net.randomSalt();
  const h = await Net.sha256(`${bid}:${salt}`);
  sessionStorage.setItem(pendKey(), JSON.stringify({ round: s.round, idx: s.idx, bid, salt }));
  ui.revealAt = 0;
  conn.act({ t: 'commit', h });
}

function onGomokuTap(e) {
  const s = doc && doc.state;
  if (!s || s.game !== 'gomoku' || !isMyTurn(s) || s.phase !== 'propose') return;
  if (!e.target.closest('[data-gtap]')) return;
  const board = $('board');
  const cell = Number(board.dataset.cell);
  const rect = e.target.getBoundingClientRect();
  const c = Math.floor((e.clientX - rect.left) / cell), r = Math.floor((e.clientY - rect.top) / cell);
  if (r < 0 || r >= 15 || c < 0 || c >= 15) return;
  const i = r * 15 + c;
  const at = ui.picks.indexOf(i);
  if (at >= 0) { ui.picks.splice(at, 1); render(); return; }   // 再點一次取消
  if (s.board[i] !== -1) { toast('這個交叉點已經有棋子了'); return; }
  if (ui.picks.length >= 3) { toast('已經選好 3 格，要改請按「重選」或點掉其中一格'); return; }
  const next = ui.picks.concat(i);
  if (!picksFeasible(s.board, next)) { toast('3 格要在同一條線上連續排列（橫、直、斜）'); return; }
  ui.picks = next;
  render();
}


/* ============================================================
   排卡王棋
   ============================================================ */
const CARD_INFO = {
  rat: { ic: '🐭', name: '鼠', desc: '上下左右 1 格' },
  monkey: { ic: '🐵', name: '猴', desc: '周圍 8 格' },
  horse: { ic: '🐴', name: '馬', desc: '日字跳' },
  elephant: { ic: '🐘', name: '象', desc: '斜走 1～2 格' },
  giraffe: { ic: '🦒', name: '長頸鹿', desc: '直線跳 2 格' }
};
const cardLabel = c => (CARD_INFO[c] ? `${CARD_INFO[c].ic} ${CARD_INFO[c].name}` : '?');
// 卡片：5×5 小格，深色＝可以走到的格子
function cardHTML(card, cls = '', badge = '', attrs = '') {
  if (!card) return `<div class="kcard back ${cls}" ${attrs}>${badge ? `<span class="kbadge">${badge}</span>` : ''}</div>`;
  const d = new Set(K.DELTAS[card].map(([dr, dc]) => (dr + 2) * 5 + (dc + 2)));
  let cells = '';
  for (let i = 0; i < 25; i++) cells += `<i class="${i === 12 ? 'me' : d.has(i) ? 'on' : ''}"></i>`;
  const info = CARD_INFO[card];
  return `<div class="kcard ${cls}" ${attrs}>${badge ? `<span class="kbadge">${badge}</span>` : ''}<div class="kgrid">${cells}</div><div class="kname">${info.ic}<span>${info.name}</span></div></div>`;
}

// 我現在可以操作哪一方的棋子（自己的回合 → 自己；替超時的對方走 → 對方）
function cardsControl(s, myTurn) {
  if (!myTurn || s.phase !== 'play') return -1;
  if (s.step === 'move') return me.side;
  if (s.step === 'penalty') return s.turn;
  return -1;
}

function renderCards(s, myTurn) {
  const ROWS = K.ROWS, COLS = K.COLS;
  const { cell } = boardPx(COLS);
  const W7 = cell * COLS, H5 = cell * ROWS;
  const board = $('board');
  board.className = 'board cards';
  board.style.width = `${W7 + 6}px`;
  board.style.height = 'auto';
  const mySide = me.side >= 0 ? me.side : -1;
  const flip = mySide === 1;                       // 自己的王將一律在左邊
  const dc = c => (flip ? COLS - 1 - c : c);
  const opp = mySide >= 0 ? 1 - mySide : 1;
  const viewMe = mySide >= 0 ? mySide : 0;

  const stepKey = `${doc.uid}:${s.gameNo}:${s.turnNo}:${s.phase}:${s.step}`;
  if (stepKey !== ui.stepKey) {
    ui.stepKey = stepKey; ui.sel = -1;
    const arranging = mySide >= 0 && s.need[mySide] && (s.phase === 'arrange' || (s.step === 'arrange' && s.turn === mySide));
    if (!arranging) ui.order = [];
  }
  const ctrlSide = cardsControl(s, myTurn);
  if (ctrlSide < 0) ui.sel = -1;
  const ctrlCard = ctrlSide >= 0 ? K.curCard(s, ctrlSide) : null;

  // ---- 卡片列 ----
  const rail = (side, mine) => {
    const items = [];
    const used = s.phase === 'arrange' ? [] : (s.cycleUsed[side] || []);
    used.forEach(c => items.push(cardHTML(c, 'used sm', '用過')));
    const q = s.queue[side] || [];
    const arrangingNow = s.need[side] && (s.phase === 'arrange' || (s.step === 'arrange' && s.turn === side));
    if (arrangingNow) {
      if (mine) {
        const n = s.need[side];
        for (let k = 0; k < n; k++) items.push(ui.order[k] ? cardHTML(ui.order[k], 'sm plan', String(k + 1)) : `<div class="kcard back sm empty"><span class="kbadge">${k + 1}</span></div>`);
      } else items.push(`<div class="krail-note">${esc(nameOf(side))} 排卡中…</div>`);
    } else if (s.phase === 'arrange') {
      // 開局：已經排好，但雙方都排好才翻開第一張
      if (mine) q.forEach((c, k) => items.push(cardHTML(c, 'sm plan', String(k + 1))));
      else items.push(`<div class="krail-note">${esc(nameOf(side))} 已排好，等你排完一起翻開</div>`);
    } else {
      q.forEach((c, k) => {
        if (k === 0) items.push(cardHTML(c, 'sm cur', mine ? '現在' : '下一張'));
        else if (mine) items.push(cardHTML(c, 'sm hidden-mine', '蓋著'));
        else items.push(cardHTML(null, 'sm'));
      });
    }
    const label = mine ? '你的卡' : `${esc(nameOf(side))}的卡`;
    return `<div class="krail ${mine ? 'mine' : 'opp'}" data-side="${side}"><div class="krail-label" style="color:var(--p${side})">${label}</div><div class="krail-cards">${items.join('')}</div></div>`;
  };

  // ---- 棋盤 ----
  const parts = [];
  const last = s.last || {};
  const lastFrom = last.from ? last.from.r * COLS + last.from.c : -1;
  const lastTo = last.to ? last.to.r * COLS + last.to.c : -1;
  const targets = new Set();
  if (ui.sel >= 0 && ctrlSide >= 0) {
    K.dests(s, ctrlSide, ctrlCard, Math.floor(ui.sel / COLS), ui.sel % COLS).forEach(t => targets.add(t.r * COLS + t.c));
  }
  const homes = K.KING_START.map(p => p.r * COLS + p.c);
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const i = r * COLS + c;
    let cls = 'kcell';
    if ((r + c) % 2) cls += ' alt';
    const h = homes.indexOf(i);
    if (h >= 0) cls += ` home h${h}`;
    if (i === lastFrom) cls += ' from';
    if (i === lastTo) cls += ' to';
    if (targets.has(i)) cls += K.pieceAt(s, r, c) ? ' target cap' : ' target';
    parts.push(`<div class="${cls}" data-kcell="${r},${c}" style="left:${dc(c) * cell}px;top:${r * cell}px;width:${cell}px;height:${cell}px"></div>`);
  }
  const psz = Math.round(cell * 0.76);
  s.pieces.forEach(p => {
    const i = p.r * COLS + p.c;
    const pickable = ctrlSide >= 0 && p.side === ctrlSide && K.dests(s, ctrlSide, ctrlCard, p.r, p.c).length > 0;
    const cls = `kpiece o${p.side} ${p.k === 'K' ? 'king' : 'pawn'}${pickable ? ' pickable' : ''}${ui.sel === i ? ' selected' : ''}${i === lastTo ? ' moved' : ''}`;
    parts.push(`<div class="${cls}" data-kpiece="${p.r},${p.c}"${p.id != null ? ` data-fxk="k${p.id}"` : ''} style="left:${dc(p.c) * cell + (cell - psz) / 2}px;top:${p.r * cell + (cell - psz) / 2}px;width:${psz}px;height:${psz}px;font-size:${Math.round(psz * 0.46)}px">${p.k === 'K' ? '王' : '兵'}</div>`);
  });
  setHTML(board, `${rail(opp, false)}<div class="kboard" style="width:${W7}px;height:${H5}px">${parts.join('')}</div>${rail(viewMe, mySide >= 0)}`);

  // ---- 提示 ----
  const hint = $('hint');
  hint.classList.toggle('mine', myTurn);
  let text = '';
  const curOf = side => cardLabel(K.curCard(s, side));
  if (s.phase === 'over') text = '比賽結束';
  else if (!doc.players[1]) text = '等待對方加入…';
  else if (doc.paused) text = '對方離線中，連線恢復後繼續';
  else if (s.phase === 'between') text = `第 ${s.gameNo} 局結束`;
  else if (mySide < 0) text = '觀戰中';
  else if (s.phase === 'arrange') {
    if (s.need[mySide]) text = s.need[mySide] === 5
      ? `第 ${s.gameNo} 局・你先攻：依序點 5 張卡，排好出牌順序（${ui.order.length}/5）`
      : `第 ${s.gameNo} 局・你後攻：從 5 張卡選 4 張，依序點好出牌順序（${ui.order.length}/4）`;
    else text = '已排好，等待對方排卡…（雙方排好後同時翻開第一張）';
  } else if (s.step === 'arrange') {
    text = s.turn === mySide ? `卡用完了：重新排列全部 5 張卡（${ui.order.length}/5），排好後只翻開第一張` : `${nameOf(s.turn)} 的卡用完了，正在重新排卡…`;
  } else if (s.step === 'penalty') {
    text = s.penaltyBy === mySide
      ? `${nameOf(s.turn)} 超時了！用對方的「${curOf(s.turn)}」，任選對方的一顆棋子移到你想要的格子`
      : `你超時了，${nameOf(s.penaltyBy)} 正在用你的「${curOf(mySide)}」替你移動一顆棋子…`;
  } else if (s.turn === mySide) {
    text = ui.sel < 0 ? `用「${curOf(mySide)}」移動你的一顆棋子：先點棋子` : `點亮點移動（${CARD_INFO[K.curCard(s, mySide)].desc}，可以跳過棋子）`;
  } else text = `${nameOf(s.turn)} 的回合（用「${curOf(s.turn)}」）…`;
  hint.textContent = text;

  // ---- 控制 ----
  const ctl = [];
  const arrangingMe = mySide >= 0 && myTurn && s.need[mySide] && (s.phase === 'arrange' || s.step === 'arrange');
  if (arrangingMe) {
    const n = s.need[mySide];
    ctl.push(`<div class="karrange">${K.CARDS.map(c => {
      const k = ui.order.indexOf(c);
      return cardHTML(c, `pick${k >= 0 ? ' chosen' : ''}`, k >= 0 ? String(k + 1) : '', `data-ui="corder" data-card="${c}"`);
    }).join('')}</div>`);
    ctl.push(`<div class="note">${n === 4 ? '後攻這輪只用 4 張；沒點到的那張這輪不用。' : ''}只有第一張會翻開給對方看，其他蓋著</div>`);
    ctl.push(`<button class="btn primary" data-ui="cgo"${ui.order.length === n ? '' : ' disabled'}>確定排好</button>`);
    if (ui.order.length) ctl.push('<button class="btn ghost" data-ui="creset">重排</button>');
  }
  if (ctrlSide >= 0 && ui.sel >= 0) ctl.push('<button class="btn ghost" data-ui="cdesel">重選棋子</button>');
  if ((s.phase === 'over' || s.phase === 'between') && ui.viewBoard) ctl.push(`<button class="btn primary" data-ui="showres">${s.phase === 'between' ? '回到比分' : '看結果'}</button>`);
  $('controls').innerHTML = ctl.join('');

  // ---- 上一手 ----
  let info = '';
  if (last.side != null && s.phase !== 'arrange') {
    const who = sideLabel(last.side);
    const card = cardLabel(last.card);
    if (last.skipped) info = `${esc(who)} 的「${card}」沒有可以走的步，自動跳過`;
    else {
      const capWho = last.side === mySide ? '對方的' : mySide >= 0 ? '你的' : '';
      info = `${esc(who)} 用「${card}」移動${last.k === 'K' ? '王將' : '步兵'}${last.cap ? `，吃掉${capWho}${last.cap === 'K' ? '王將' : '步兵'}` : ''}`;
      if (last.forcedBy >= 0) info += `<br><small>（超時，由 ${esc(nameOf(last.forcedBy))} 代走）</small>`;
    }
  }
  const tail = s.log.slice(-3).filter(x => x.t === 'timeout' && x.what === 'arrange');
  if (tail.length) info += `${info ? '<br>' : ''}${tail.map(x => `${esc(sideLabel(x.side))} 排卡超時，系統隨機排列`).join('<br>')}`;
  info += `${info ? '<br>' : ''}<small>比數 ${esc(nameOf(0))} ${s.wins[0]}：${s.wins[1]} ${esc(nameOf(1))}・三戰兩勝</small>`;
  setHTML($('lastInfo'), info);
  const hb = $('historyBox');
  hb.hidden = !s.games.length;
  hb.querySelector('summary').textContent = '對戰紀錄';
  $('historyList').innerHTML = s.games.map(g => `<li>第 ${g.no} 局（${esc(nameOf(g.first))} 先攻）：${esc(nameOf(g.winner))} 勝・${g.reason === 'capture' ? '吃掉王將' : '王將攻進起始格'}</li>`).join('');
}

function renderCardsResult(s, between) {
  const rec = between ? s.gameResult : s.games[s.games.length - 1];
  const watcher = me.spectator || me.side < 0;
  const w = rec ? rec.winner : s.result.winner;
  let title;
  if (between) title = watcher ? `${nameOf(w)} 贏了這局` : (w === me.side ? '這局你贏了！' : '這局你輸了');
  else title = watcher ? `${nameOf(s.result.winner)} 贏得比賽` : (s.result.winner === me.side ? '你贏得比賽！' : '你輸了這場比賽');
  $('rTitle').textContent = title;
  const why = rec ? (rec.reason === 'capture' ? `${esc(nameOf(w))} 吃掉了對方的王將` : `${esc(nameOf(w))} 的王將攻進對方王將的起始格`) : '';
  let detail = `第 ${rec ? rec.no : s.gameNo} 局：${why}<br>比數　${esc(nameOf(0))} ${s.wins[0]}：${s.wins[1]} ${esc(nameOf(1))}`;
  if (between) detail += `<br><small>先拿到 2 勝的人獲勝・下一局由 ${esc(nameOf(1 - s.first))} 先攻</small>`;
  $('rDetail').innerHTML = detail;
  $('rematchBtn').hidden = watcher;
}

function cardsOrderTap(card) {
  const s = doc.state;
  const n = s.need[me.side] || 0;
  const k = ui.order.indexOf(card);
  if (k >= 0) ui.order.splice(k, 1);
  else if (ui.order.length < n) ui.order.push(card);
  else { toast(`已經排好 ${n} 張，點已選的卡可以取消`); return; }
  render();
  if (k < 0) {
    SFX.play('card');
    const slot = document.querySelectorAll('.krail.mine .kcard.plan')[ui.order.length - 1];
    FX.once(slot, 'fx-in', 400);
  } else SFX.play('tap');
}
function cardsArrangeGo() {
  const s = doc.state;
  if (ui.order.length !== s.need[me.side]) return;
  SFX.play('card');
  conn.act({ t: 'arrange', order: ui.order.slice() });
}

function onCardsTap(e) {
  const s = doc && doc.state;
  if (!s || s.game !== 'cards' || !isMyTurn(s)) return;
  const ctrlSide = cardsControl(s, true);
  if (ctrlSide < 0) return;
  const COLS = K.COLS;
  const pe = e.target.closest('[data-kpiece]');
  const ce = e.target.closest('[data-kcell]');
  const [r, c] = (pe ? pe.dataset.kpiece : ce ? ce.dataset.kcell : '').split(',').map(Number);
  if (!(r >= 0)) return;
  const i = r * COLS + c;
  const card = K.curCard(s, ctrlSide);
  const p = K.pieceAt(s, r, c);
  if (ui.sel >= 0) {
    const fr = Math.floor(ui.sel / COLS), fc = ui.sel % COLS;
    if (K.dests(s, ctrlSide, card, fr, fc).some(t => t.r === r && t.c === c)) {
      const a = { t: s.step === 'penalty' ? 'penalty' : 'move', from: { r: fr, c: fc }, to: { r, c } };
      ui.sel = -1;
      conn.act(a);
      return;
    }
  }
  if (p && p.side === ctrlSide) {
    if (!K.dests(s, ctrlSide, card, r, c).length) { toast('這顆棋子用這張卡走不了'); return; }
    ui.sel = ui.sel === i ? -1 : i;
    SFX.play('tap');
    render();
    return;
  }
  if (ui.sel >= 0) { ui.sel = -1; render(); }
}


/* ============================================================
   動畫與音效（依 state 變化播放；兩支手機各自播，不需要同步）
   ============================================================ */
const REVEAL_LEAD = 450, REVEAL_STEP = 560;
function winnerSideOf(s) {
  if (s.game === 'wall') return s.result ? s.result.winner : -1;
  if (s.game === 'cards') return s.phase === 'between' ? s.gameResult.winner : s.result.winner;
  return !s.result || s.result.winner === -1 ? -1 : G.sideOfColor(s, s.result.winner);
}
const ended = (prev, s) => (s.phase === 'over' && prev.phase !== 'over') || (s.game === 'cards' && s.phase === 'between' && prev.phase !== 'between');
// 結束前最後一步的動畫要多久（期間先不跳結果）
function holdResult(prev, s) {
  if (!ended(prev, s)) return;
  let ms = 700;
  if (s.game === 'gomoku' && s.history.length > prev.history.length) ms = REVEAL_LEAD + REVEAL_STEP * 3 + 900;
  else if (s.game === 'wall') ms = 1000;
  else if (s.game === 'cards') ms = 1150;
  if (FX.reduced()) ms = Math.min(ms, 400);
  ui.holdUntil = Date.now() + ms;
}
function resultFx(s) {
  const w = winnerSideOf(s);
  const watcher = me.spectator || me.side < 0;
  const card = document.querySelector('.result-card');
  if (w === -1) { SFX.play('draw'); return; }
  if (watcher || w === me.side) {
    SFX.play('win');
    FX.confetti({ n: s.phase === 'between' ? 26 : 50 });
  } else {
    SFX.play('lose');
    FX.once(card, 'fx-shake', 600);
  }
}

// 局面事件 → 角色表情（吃子、拆牆、圈地、一次拿下 3 格）
function moodFx(prev, s) {
  const happy = (side, ms) => { setMood(side, 'smug', ms); setMood(1 - side, 'sad', ms); };
  if (s.game === 'cards') {
    if (s.last && s.last !== prev.last && s.last.cap && s.turnNo !== prev.turnNo) happy(s.last.side);
  } else if (s.game === 'wall') {
    const broke = Object.keys(prev.walls).some(k => !s.walls[k]);
    if (broke) setMood(prev.turn, 'smug');
    const pt = wallTints(prev), ct = wallTints(s), got = [0, 0];
    ct.forEach((o, i) => { if (o >= 0 && pt[i] !== o) got[o]++; });
    if (got[0] !== got[1] && Math.max(...got) >= 3) happy(got[0] > got[1] ? 0 : 1, 3000);
  } else if (s.history.length > prev.history.length && s.last && s.last.res) {
    const n = [0, 0];
    s.last.res.forEach(x => { n[G.sideOfColor(s, x.win)]++; });
    if (n[0] === 3 || n[1] === 3) setTimeout(() => { if (doc && doc.state === s) { happy(n[0] === 3 ? 0 : 1); renderPlayers(s); } }, REVEAL_LEAD + REVEAL_STEP * 3);
  }
  renderPlayers(s);
}
function playFx(prev, s, snap, myTurn, wasMyTurn) {
  if (s.game !== prev.game) return;
  if (myTurn && !wasMyTurn && s.phase !== 'over' && s.phase !== 'between') {
    FX.once(document.querySelector('.board-wrap'), 'fx-myturn', 900);
    SFX.play('turn', 120);
  }
  if (s.game === 'wall') fxWall(prev, s, snap);
  else if (s.game === 'gomoku') fxGomoku(prev, s);
  else fxCards(prev, s, snap);
  if (!ended(prev, s)) moodFx(prev, s);
  if (ended(prev, s)) setTimeout(() => { if (doc && doc.state === s) resultFx(s); }, Math.max(0, (ui.holdUntil || 0) - Date.now()));
  const big = document.querySelectorAll('.pchip .pbig');
  if (s.game === 'cards') [0, 1].forEach(x => { if (s.wins[x] !== prev.wins[x]) FX.once(big[x], 'fx-bump', 700, 500); });
}

/* ---- 圍牆地盤 ---- */
function wallTints(s) {
  const t = new Array(49).fill(-1);
  if (s.phase === 'place') return t;
  const sc = W.score(s);
  const owners = {};
  s.pieces.forEach(p => { const rid = sc.regionId[p.r * 7 + p.c]; (owners[rid] = owners[rid] || new Set()).add(p.owner); });
  for (let i = 0; i < 49; i++) { const set = owners[sc.regionId[i]]; if (set && set.size === 1) t[i] = [...set][0]; }
  return t;
}
function wallRoute(prev, s, i) {
  const m = s.cur && s.cur.move && s.cur.move.i === i ? s.cur : s.last && s.last.move && s.last.move.i === i ? s.last : null;
  if (!m || !m.move) return 'line';
  const { from, to } = m.move;
  if (from.r === to.r || from.c === to.c) return 'line';
  const vEdges = [W.edgeKey(from.r, from.c, to.r, from.c), W.edgeKey(to.r, from.c, to.r, to.c)];
  if (m.brk) return vEdges.includes(m.brk) ? 'L' : 'Lh';
  const blocked = vEdges.some(k => prev.walls[k]) || prev.pieces.some(p => p.r === to.r && p.c === from.c);
  return blocked ? 'Lh' : 'L';
}
function wallCenter(k, cell) {
  const [r, c] = k.slice(1).split('_').map(Number);
  return k[0] === 'h' ? { x: (c + 0.5) * cell, y: (r + 1) * cell, h: true } : { x: (c + 1) * cell, y: (r + 0.5) * cell, h: false };
}
function fxWall(prev, s, snap) {
  const board = $('board');
  const { cell } = boardPx(7);
  // 擺放
  if (s.pieces.length > prev.pieces.length) {
    const el = board.querySelector(`[data-fxk="w${s.pieces.length - 1}"]`);
    FX.once(el, 'fx-pop', 450);
    SFX.play('place');
    const p = s.pieces[s.pieces.length - 1];
    FX.ring(board, (p.c + 0.5) * cell, (p.r + 0.5) * cell, cell * 0.45, `var(--p${p.owner})`);
  }
  // 移動（圓形走 L 型時沿著實際路線轉彎）
  const moved = FX.flip(board, snap, { path: k => { const i = Number(k.slice(1)); const p = s.pieces[i]; return p && p.kind === 'ci' ? wallRoute(prev, s, i) : 'line'; } });
  if (moved.length) { SFX.play('slide'); SFX.play('place', 300); }
  // 拆牆
  Object.keys(prev.walls).forEach(k => {
    if (s.walls[k]) return;
    const { x, y } = wallCenter(k, cell);
    const col = prev.walls[k] === 1 ? ['#9b3550', '#c96b84', '#6b2238'] : ['#245a75', '#5d95b3', '#173d50'];
    FX.burst(board, x, y, { n: 12, kind: 'brick', colors: col, spread: 34, size: 9 });
    SFX.play('break');
  });
  // 蓋牆
  Object.keys(s.walls).forEach(k => {
    if (prev.walls[k]) return;
    const el = board.querySelector(`.wwall:not(.broken)[data-wk="${k}"]`);
    if (el) el.classList.add(wallCenter(k, cell).h ? 'fx-grow-h' : 'fx-grow-v');
    const { x, y } = wallCenter(k, cell);
    FX.burst(board, x, y, { n: 9, kind: 'chip', spread: 24, delay: 120 });
    SFX.play('wall', 60);
  });
  // 圈地：新染色的格子從棋子那邊像水波一樣擴散
  const pt = wallTints(prev), ct = wallTints(s);
  let filled = 0;
  ct.forEach((o, i) => {
    if (o < 0 || pt[i] === o) return;
    const r = Math.floor(i / 7), c = i % 7;
    const d = Math.min(...s.pieces.filter(p => p.owner === o).map(p => Math.abs(p.r - r) + Math.abs(p.c - c)));
    const el = board.querySelector(`[data-cell="${r},${c}"]`);
    if (el) FX.once(el, 'fx-fill', 700, 150 + d * 60);
    filled++;
  });
  if (filled) SFX.play('claim', 250);
  if (s.phase === 'over' && prev.phase !== 'over') setTimeout(() => document.querySelectorAll('.pchip .fx-num').forEach(el => FX.countUp(el, Number(el.dataset.n), 900)), 300);
}

/* ---- 押注五子 ---- */
function fxGomoku(prev, s) {
  const board = $('board');
  const cell = Number(board.dataset.cell) || boardPx(15).cell;
  if (s.cells && !prev.cells) {
    board.querySelectorAll('.gmark.offer').forEach((el, k) => { FX.once(el, 'fx-pop', 400, k * 140); SFX.play('mark', k * 140); });
  } else if (s.cells && prev.cells && s.idx !== prev.idx) {
    FX.once(board.querySelector('.gmark.offer.cur'), 'fx-pop', 400);
    SFX.play('mark');
  }
  [0, 1].forEach(col => {
    if (s.commits && prev.commits && s.commits[col] && !prev.commits[col]) {
      SFX.play('chip');
      FX.once(document.querySelectorAll('.controls .flag')[col], 'fx-bump', 500);
    }
  });
  // 3 格標完：像開獎一樣一格一格放上棋子
  if (s.history.length > prev.history.length && s.last) {
    const t0 = Date.now();
    ui.reveal = { uid: doc.uid, round: s.last.round, cells: s.last.cells.slice(), t0, end: t0 + REVEAL_LEAD + REVEAL_STEP * 3 + 400 };
    SFX.play('drum');
    s.last.cells.forEach((i, k) => SFX.play('stone', REVEAL_LEAD + k * REVEAL_STEP));
    render();   // 套上 fx-drop（接續用的負 delay）
    const at = i => ({ x: (i % 15 + 0.5) * cell, y: (Math.floor(i / 15) + 0.5) * cell });
    s.last.cells.forEach((i, k) => setTimeout(() => {
      const { x, y } = at(i);
      FX.ring($('board'), x, y, cell * 0.7, s.board[i] === 0 ? '#333' : '#999');
    }, REVEAL_LEAD + k * REVEAL_STEP + 120));
    if (s.phase === 'over' && s.result && s.result.line) {
      setTimeout(() => {
        const line = s.result.line;
        for (let j = 0; j + 4 < line.length; j += 5) {
          const seg = line.slice(j, j + 5).map(at).sort((a, b) => a.x - b.x || a.y - b.y);
          FX.inkLine($('board'), [seg[0], seg[4]], { color: '#C4527A', width: Math.max(5, cell * 0.28) });
        }
      }, REVEAL_LEAD + REVEAL_STEP * 3);
    }
  }
}

/* ---- 排卡王棋 ---- */
// 每一方「翻開的那張」變了 → 翻牌動畫
function cardsSig(s, silent) {
  [0, 1].forEach(side => {
    const sig = s.phase === 'play' && s.queue[side] && s.queue[side].length ? `${s.gameNo}:${(s.cycleUsed[side] || []).length}:${s.queue[side].length}:${s.queue[side][0] || ''}` : '';
    if (sig && fx.cardSig[side] !== sig && !silent) {
      const el = document.querySelector(`.krail[data-side="${side}"] .kcard.cur`);
      FX.once(el, 'fx-flip', 600, 200);
      SFX.play('flip', 220);
    }
    fx.cardSig[side] = sig;
  });
}
function fxCards(prev, s, snap) {
  const board = $('board');
  const kb = board.querySelector('.kboard');
  const { cell } = boardPx(K.COLS);
  const last = s.last || {};
  const jumpy = c => c === 'horse' || c === 'giraffe' || c === 'elephant';
  const moved = FX.flip(board, snap, {
    path: () => (jumpy(last.card) ? 'arc' : 'line'),
    ghost: () => true
  });
  if (moved.length) {
    if (jumpy(last.card)) SFX.play('jump'); else { SFX.play('slide'); SFX.play('place', 240); }
    if (last.cap) SFX.play('capture', 260);
  }
  if (s.gameNo !== prev.gameNo) SFX.play('card');
  const res = s.phase === 'between' || s.phase === 'over' ? (s.gameResult || s.games[s.games.length - 1]) : null;
  if (res && prev.phase === 'play' && kb && last.to) {
    const flip = me.side === 1;
    const x = ((flip ? K.COLS - 1 - last.to.c : last.to.c) + 0.5) * cell, y = (last.to.r + 0.5) * cell;
    setTimeout(() => {
      FX.ring(kb, x, y, cell * 0.8, '#F2C14E');
      FX.ring(kb, x, y, cell * 0.55, `var(--p${res.winner})`, 120);
      FX.burst(kb, x, y, { n: 14, kind: 'spark', colors: ['#F2C14E', '#fff', '#E8879E'], spread: cell * 1.1, gravity: 0 });
      if (res.reason === 'reach') SFX.play('throne');
    }, 380);
  }
}

/* ---------- 事件 ---------- */
function onControl(e) {
  const b = e.target.closest('[data-ui]');
  if (!b || !doc) return;
  const s = doc.state;
  switch (b.dataset.ui) {
    case 'emote': ui.emoteOpen = !ui.emoteOpen; SFX.play('tap'); renderPlayers(s); break;
    case 'emotego': sendEmote(b.dataset.e); break;
    case 'dobreak': {
      const p = ui.pend; if (p && !p.brk) break;
      ui.pend = null; ui.sel = -1;
      if (p) conn.act({ t: 'move', i: p.i, r: p.r, c: p.c, brk: p.brk });
      break;
    }
    case 'nobreak': ui.pend = null; render(); break;
    case 'undo': ui.sel = -1; conn.act({ t: 'undo' }); break;
    case 'desel': ui.sel = -1; render(); break;
    case 'showres': ui.viewBoard = false; render(); break;
    case 'propose': if (ui.picks.length === 3) conn.act({ t: 'propose', cells: ui.picks.slice() }); break;
    case 'repick': ui.picks = []; render(); break;
    case 'bidminus': ui.bid = Math.max(1, ui.bid - 1); render(); break;
    case 'bidplus': ui.bid = Math.min(G.maxBid(s, s.colorOf[me.side]), ui.bid + 1); render(); break;
    case 'bidset': ui.bid = Number(b.dataset.v); render(); break;
    case 'corder': cardsOrderTap(b.dataset.card); break;
    case 'creset': ui.order = []; render(); break;
    case 'cgo': cardsArrangeGo(); break;
    case 'cdesel': ui.sel = -1; render(); break;
    case 'bidgo': b.disabled = true; sendBid().catch(err => { toast('出價失敗：' + err.message); b.disabled = false; }); break;
  }
}

function init() {
  initLobby();
  $('board').addEventListener('click', e => {
    if (!doc) return;
    if (doc.state.game === 'wall') onWallTap(e); else if (doc.state.game === 'cards') onCardsTap(e); else onGomokuTap(e);
  });
  $('controls').addEventListener('click', onControl);
  $('players').addEventListener('click', onControl);
  // 點其他地方關掉表情選單
  document.addEventListener('click', e => {
    if (!e.target.isConnected) return;   // 剛剛重畫掉的元素（例如點頭像打開選單）
    if (ui.emoteOpen && !e.target.closest('#players') && doc) { ui.emoteOpen = false; renderPlayers(doc.state); }
  });
  $('inviteBtn').addEventListener('click', invite);
  const paintSound = () => { $('soundBtn').textContent = SFX.enabled ? '🔊' : '🔇'; $('soundBtn').classList.toggle('off', !SFX.enabled); };
  $('soundBtn').addEventListener('click', () => { SFX.setEnabled(!SFX.enabled); paintSound(); toast(SFX.enabled ? '音效開啟' : '音效關閉'); });
  paintSound();
  $('waitInvite').addEventListener('click', invite);
  $('leaveBtn').addEventListener('click', () => {
    const playing = doc && doc.players[1] && doc.state.phase !== 'over';
    if (playing && !confirm(doc.local ? '確定離開？這一局會直接放棄' : '確定離開這個房間？')) return;
    leaveRoom();
  });
  $('backLobbyBtn').addEventListener('click', leaveRoom);
  $('rematchBtn').addEventListener('click', () => {
    if (!conn || !doc) return;
    if (doc.state.game === 'cards' && doc.state.phase === 'between') conn.act({ t: 'next' });
    else conn.act({ t: '__rematch' });
  });
  $('viewBoardBtn').addEventListener('click', () => { ui.viewBoard = true; render(); });
  let rt = 0;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 120); });
}

init();
})();
