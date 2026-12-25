/* ============================================================
   遊戲室連線層（Supabase Realtime Broadcast + Presence，不寫資料庫）
   - 房主（host）持有權威 state、負責驗證動作與計時，每次變動廣播 'sync'
   - 加入者（guest）只送 'act'，畫面一律以房主廣播的 state 為準
   - 第三支裝置加入 → 觀戰（唯讀）
   - 房主 state 存 localStorage，重新整理後可回到同一房間繼續
   - 對手離線時暫停計時，回來後繼續
   頻道：hlgame:{game}:{room}
   ============================================================ */
(function () {
'use strict';

const SB_URL = 'https://cmwtceczabbszhdgvwcj.supabase.co';
const SB_KEY = 'sb_publishable_hDrADaLoZfAGDJH1i_JeHw_OSv_oqAu';
const VERSION = '2026-12-25.3';
const RULES_VERSION = () => (window.HLGameRules && window.HLGameRules.VERSION) || '?';
const SESSION_KEY = 'hl-game-session';
const CLIENT_KEY = 'hl-game-client';
const DOC_KEY = (g, r) => `hl-game-doc:${g}:${r}`;
const SESSION_TTL = 12 * 3600 * 1000;

function clientId() {
  let id = localStorage.getItem(CLIENT_KEY);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
    localStorage.setItem(CLIENT_KEY, id);
  }
  return id;
}

function newRoomCode() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return String(1000 + (a[0] % 9000));
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function randomSalt() {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

function saveSession(s) { localStorage.setItem(SESSION_KEY, JSON.stringify({ ...s, at: Date.now() })); }
function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!s || Date.now() - s.at > SESSION_TTL) return null;
    return s;
  } catch { return null; }
}
function clearSession() { localStorage.removeItem(SESSION_KEY); }

let sbClient = null;
function sb() {
  if (!sbClient) {
    if (!window.supabase || !window.supabase.createClient) throw new Error('連線元件載入失敗，請確認網路後重新整理');
    sbClient = window.supabase.createClient(SB_URL, SB_KEY, { realtime: { params: { eventsPerSecond: 30 } } });
  }
  return sbClient;
}

/**
 * connect({ game, room, role, engine, initOpts, name, verify, onDoc, onStatus, onError })
 *   engine：HLGameRules.wall / .gomoku
 *   verify(state, side, action) → Promise<action>：房主套用前的非同步檢查（暗標雜湊）
 *   onDoc(doc, me)：doc = { state, players, seq, paused }；me = { side, isHost, spectator, deadline }
 */
function connect(opts) {
  const { game, room, engine } = opts;
  const me = { id: clientId(), name: opts.name || '?', isHost: opts.role === 'host', side: -1, spectator: false };
  const recentActs = new Set();
  let doc = null;
  let channel = null;
  let timer = 0, helloTimer = 0, heartbeat = 0;
  let localDeadline = 0;
  let peers = {};
  let closed = false;
  let processing = Promise.resolve();

  const status = (text, level = 'info') => opts.onStatus && opts.onStatus(text, level);
  const emit = () => {
    if (!doc) return;
    opts.onDoc && opts.onDoc(doc, { ...me, deadline: localDeadline, peers: Object.keys(peers) });
  };
  const send = (kind, payload) => {
    if (!channel) return;
    channel.send({ type: 'broadcast', event: 'm', payload: { kind, from: me.id, ...payload } });
  };

  /* ---------- 房主 ---------- */
  function hostPersist() {
    if (!doc) return;
    const copy = { ...doc, remain: doc.state.deadline ? Math.max(0, doc.state.deadline - Date.now()) : (doc.remain || 0) };
    localStorage.setItem(DOC_KEY(game, room), JSON.stringify(copy));
  }
  function hostBroadcast() {
    doc.seq++;
    doc.v = RULES_VERSION();
    hostPersist();
    localDeadline = doc.state.deadline || 0;
    send('sync', { doc, remain: doc.state.deadline ? doc.state.deadline - Date.now() : 0 });
    scheduleTimer();
    emit();
  }
  function opponentOnline() {
    const g = doc && doc.players[1];
    return !!(g && peers[g.id]);
  }
  // 雙方都在才計時；對手離線就把剩餘時間存起來暫停
  function syncPause() {
    if (!doc || doc.state.phase === 'over') return false;
    const shouldPause = !opponentOnline();
    if (shouldPause && !doc.paused) {
      doc.paused = true;
      doc.remain = doc.state.deadline ? Math.max(1000, doc.state.deadline - Date.now()) : (doc.remain || 0);
      doc.state.deadline = 0;
      return true;
    }
    if (!shouldPause && doc.paused) {
      doc.paused = false;
      // 局與局之間（排卡王棋）不計時
      doc.state.deadline = doc.state.phase === 'between' ? 0 : Date.now() + (doc.remain || doc.state.turnMs || 30000);
      return true;
    }
    return false;
  }
  function scheduleTimer() {
    clearTimeout(timer);
    if (!me.isHost || !doc || !doc.state.deadline || doc.paused) return;
    const wait = Math.max(0, doc.state.deadline - Date.now());
    timer = setTimeout(() => {
      processing = processing.then(() => {
        if (!doc.state.deadline || doc.paused || Date.now() < doc.state.deadline - 50) return;
        doc.state = engine.timeout(doc.state, Date.now());
        hostBroadcast();
      });
    }, wait + 30);
  }
  function hostInit() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(DOC_KEY(game, room)) || 'null'); } catch {}
    if (saved && saved.state && saved.players && saved.players[0] && saved.players[0].id === me.id) {
      doc = saved;
      doc.paused = true;                 // 等對手回來再繼續
      doc.state.deadline = 0;
    } else {
      const state = engine.init(opts.initOpts || {});
      state.deadline = 0;
      doc = { uid: Math.random().toString(36).slice(2, 10), game, room, state, players: [{ id: me.id, name: me.name }, null], seq: 0, paused: true, remain: state.turnMs || 30000, initOpts: opts.initOpts || {} };
    }
    doc.players[0].name = me.name;
    me.side = 0;
  }
  async function hostHandleAct(from, action, actId) {
    if (actId) {
      if (recentActs.has(actId)) return;
      recentActs.add(actId);
      if (recentActs.size > 200) recentActs.delete(recentActs.values().next().value);
    }
    const side = doc.players.findIndex(p => p && p.id === from);
    if (side < 0) { sendErr(from, '你是觀戰者，不能操作'); return; }
    try {
      if (action.t === '__rematch') {
        // 再來一局：先後手（或黑白）交換
        const prev = doc.initOpts || {};
        const next = game === 'gomoku' ? { blackSide: 1 - (prev.blackSide || 0) } : { first: 1 - (prev.first || 0) };
        doc.initOpts = next;
        doc.state = engine.init(next);
        doc.state.deadline = 0;
        doc.paused = true; doc.remain = doc.state.turnMs || 30000;
        syncPause();
        hostBroadcast();
        return;
      }
      if (doc.paused) throw new Error('對方離線中，等對方回來再繼續');
      const checked = opts.verify ? await opts.verify(doc.state, side, action) : action;
      doc.state = engine.apply(doc.state, side, checked, Date.now());
      hostBroadcast();
    } catch (e) {
      sendErr(from, e.message || String(e));
    }
  }
  function sendErr(to, msg) {
    if (to === me.id) { opts.onError && opts.onError(msg); return; }
    send('err', { to, msg });
  }
  function hostOnHello(from, name, v) {
    if (from === me.id) return;
    if (v !== RULES_VERSION()) {
      status('對方手機的遊戲版本和你不同，請兩邊都按「更新」重新載入', 'error');
      versionBad = true;
      opts.onVersionMismatch && opts.onVersionMismatch();
    }
    const g = doc.players[1];
    if (!g) {
      doc.players[1] = { id: from, name };
    } else if (g.id === from) {
      g.name = name;
    }
    // 觀戰者也會收到 sync
    syncPause();
    hostBroadcast();
    refreshStatus();
  }

  /* ---------- 加入者 ---------- */
  function guestOnSync(d, remain) {
    if (d.v && d.v !== RULES_VERSION()) {
      status('房主手機的遊戲版本和你不同，請兩邊都按「更新」重新載入', 'error');
      versionBad = true;
      opts.onVersionMismatch && opts.onVersionMismatch();
    }
    if (doc && d.uid === doc.uid && d.seq < doc.seq) return;   // 舊訊息
    doc = d;
    localDeadline = d.state.deadline ? Date.now() + remain - 150 : 0;
    me.side = d.players.findIndex(p => p && p.id === me.id);
    me.spectator = me.side < 0 && !!d.players[1];
    if (me.side >= 0 || me.spectator) clearInterval(helloTimer);
    emit();
    refreshStatus();
  }

  /* ---------- 頻道 ---------- */
  let versionBad = false;
  function refreshStatus() {
    if (!doc || versionBad) return;
    const hostId = doc.players[0] && doc.players[0].id;
    const guest = doc.players[1];
    if (!me.isHost && hostId && !peers[hostId]) status('房主離線中，等待重新連線…', 'warn');
    else if (me.isHost && guest && !peers[guest.id]) status('對方離線中，計時暫停', 'warn');
    else if (me.isHost && !guest) status(`等待對方加入房間 ${room}`, 'info');
    else status('', 'ok');
  }

  function onPresence() {
    const st = channel.presenceState();
    peers = {};
    Object.keys(st).forEach(k => { peers[k] = (st[k][0] || {}); });
    if (me.isHost && doc) {
      if (syncPause()) hostBroadcast(); else emit();
    } else emit();
    refreshStatus();
  }

  function start() {
    if (me.isHost) hostInit();
    saveSession({ game, room, role: me.isHost ? 'host' : 'guest', initOpts: opts.initOpts || null });
    status('連線中…');
    let client;
    try { client = sb(); } catch (e) { status(e.message, 'error'); return; }
    channel = client.channel(`hlgame:${game}:${room}`, {
      config: { broadcast: { self: false, ack: false }, presence: { key: me.id } }
    });
    channel.on('broadcast', { event: 'm' }, ({ payload: m }) => {
      if (!m || m.from === me.id || closed) return;
      if (m.kind === 'emote') { opts.onEmote && opts.onEmote(m.from, m.e); return; }   // 互傳表情：不進 state
      if (me.isHost) {
        if (m.kind === 'hello') hostOnHello(m.from, m.name, m.v);
        else if (m.kind === 'act') processing = processing.then(() => hostHandleAct(m.from, m.action, m.actId));
        else if (m.kind === 'sync' && m.doc && m.doc.players[0] && m.doc.players[0].id !== me.id) {
          status(`房號 ${room} 已經有別人開了，請回大廳重開`, 'error');
        }
      } else {
        if (m.kind === 'sync' && m.doc) guestOnSync(m.doc, m.remain || 0);
        else if (m.kind === 'err' && m.to === me.id) opts.onError && opts.onError(m.msg);
      }
    });
    channel.on('presence', { event: 'sync' }, onPresence);
    channel.subscribe(async st => {
      if (closed) return;
      if (st === 'SUBSCRIBED') {
        await channel.track({ name: me.name, role: me.isHost ? 'host' : 'guest', at: Date.now() });
        if (me.isHost) {
          status(`等待對方加入房間 ${room}`);
          hostBroadcast();
          clearInterval(heartbeat);
          heartbeat = setInterval(() => { if (doc) send('sync', { doc, remain: doc.state.deadline ? doc.state.deadline - Date.now() : 0 }); }, 4000);
        } else {
          status('尋找房間中…');
          const hello = () => send('hello', { name: me.name, v: RULES_VERSION() });
          hello();
          clearInterval(helloTimer);
          helloTimer = setInterval(() => {
            hello();
            if (!doc) status(`找不到房間 ${room}，確認房號或請房主打開頁面`, 'warn');
          }, 2500);
        }
      } else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') {
        status('連線中斷，重新連線中…', 'error');
      } else if (st === 'CLOSED' && !closed) {
        status('連線已關閉', 'error');
      }
    });
    if (me.isHost) emit();
  }

  function act(action) {
    if (!doc) return;
    const actId = `${me.id.slice(0, 8)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (me.isHost) processing = processing.then(() => hostHandleAct(me.id, action, actId));
    else send('act', { action, actId });
  }

  function emote(e) { send('emote', { e }); }

  function leave(forget = true) {
    closed = true;
    clearTimeout(timer); clearInterval(helloTimer); clearInterval(heartbeat);
    if (channel) { channel.untrack().catch(() => {}); sb().removeChannel(channel); }
    if (forget) {
      clearSession();
      if (me.isHost) localStorage.removeItem(DOC_KEY(game, room));
    }
  }

  // 回到前景時補一次同步（手機切 app 後 websocket 可能斷過）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || closed || !channel) return;
    if (me.isHost && doc) hostBroadcast();
    else send('hello', { name: me.name, v: RULES_VERSION() });
  });

  start();
  return { act, leave, emote, me, getDoc: () => doc, room, game };
}

window.HLGameNet = { VERSION, connect, newRoomCode, sha256, randomSalt, loadSession, clearSession, clientId };
})();
