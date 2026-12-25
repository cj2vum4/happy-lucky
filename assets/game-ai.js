/* ============================================================
   遊戲室電腦對手（純邏輯，不碰 DOM／網路；可在 node、Web Worker、頁面中執行）
   - wall：圍牆地盤、gomoku：押注五子、cards：排卡王棋（在檔案後半）
   - wall.choose(state, side, opts) → { actions: [...], info }
       actions 依序交給 HLGameRules.wall.apply（擺放：[place]；移動階段：[move, wall?]）
     內部用快速的陣列表示法搜尋；走法產生與規則引擎一致（測試會逐一比對 movesFor）
   ============================================================ */
(function (root) {
'use strict';

const VERSION = '2026-12-25.2';

const WallAI = (() => {
  const N = 7, CELLS = N * N;
  const H_EDGES = (N - 1) * N;          // h{r}_{c}：r 0..5、c 0..6
  const EDGES = H_EDGES + N * (N - 1);  // v{r}_{c}：r 0..6、c 0..5
  // 方向：0 上 1 下 2 左 3 右
  const DR = [-1, 1, 0, 0], DC = [0, 0, -1, 1];
  const NB = new Int16Array(CELLS * 4).fill(-1);   // 鄰格
  const ED = new Int16Array(CELLS * 4).fill(-1);   // 與鄰格之間的邊
  const hIdx = (r, c) => r * N + c;
  const vIdx = (r, c) => H_EDGES + r * (N - 1) + c;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const i = r * N + c;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
      NB[i * 4 + d] = nr * N + nc;
      ED[i * 4 + d] = d === 0 ? hIdx(r - 1, c) : d === 1 ? hIdx(r, c) : d === 2 ? vIdx(r, c - 1) : vIdx(r, c);
    }
  }
  const edgeName = e => (e < H_EDGES ? `h${Math.floor(e / N)}_${e % N}` : `v${Math.floor((e - H_EDGES) / (N - 1))}_${(e - H_EDGES) % (N - 1)}`);
  function edgeFromName(k) {
    const [r, c] = k.slice(1).split('_').map(Number);
    return k[0] === 'h' ? hIdx(r, c) : vIdx(r, c);
  }

  /* ---------- 內部狀態 ----------
     g = { pos: Int16Array(4) 每顆棋子的格子, kind: ['sq'|'ci'...], owner: [...],
           walls: Uint8Array(EDGES), breaks: [b0, b1] } */
  function fromState(s) {
    const pos = new Int16Array(s.pieces.length);
    s.pieces.forEach((p, i) => { pos[i] = p.r * N + p.c; });
    const walls = new Uint8Array(EDGES);
    Object.keys(s.walls || {}).forEach(k => { if (s.walls[k]) walls[edgeFromName(k)] = 1; });
    const occ = new Int8Array(CELLS).fill(-1);
    for (let i = 0; i < pos.length; i++) occ[pos[i]] = i;
    return {
      pos, walls, occ,
      kind: s.pieces.map(p => p.kind), owner: s.pieces.map(p => p.owner),
      breaks: (s.breaks || [1, 1]).slice()
    };
  }
  const occupiedBy = (g, cell) => g.occ[cell];

  // 某顆棋子的落點：[{ to, brk }]（brk = 邊編號或 -1）；規則與 HLGameRules.wall.movesFor 相同
  function pieceMoves(g, i, out) {
    const from = g.pos[i];
    const canBreak = g.breaks[g.owner[i]] > 0;
    const push = (to, wc, wk) => {
      if (wc === 0) out.push({ i, to, brk: -1 });
      else if (wc === 1 && canBreak) out.push({ i, to, brk: wk });
    };
    if (g.kind[i] === 'sq') {
      for (let d = 0; d < 4; d++) {
        let cur = from, wc = 0, wk = -1;
        for (let k = 0; k < 2; k++) {
          const nx = NB[cur * 4 + d];
          if (nx < 0 || occupiedBy(g, nx) >= 0) break;
          const e = ED[cur * 4 + d];
          if (g.walls[e]) { wc++; wk = e; }
          cur = nx;
          push(cur, wc, wk);
        }
      }
      return out;
    }
    // 圓形：上下左右 1 格
    for (let d = 0; d < 4; d++) {
      const nx = NB[from * 4 + d];
      if (nx < 0 || occupiedBy(g, nx) >= 0) continue;
      const e = ED[from * 4 + d];
      push(nx, g.walls[e] ? 1 : 0, e);
    }
    // 圓形：L 型 2 格（先上下再左右／先左右再上下）
    for (const dv of [0, 1]) for (const dh of [2, 3]) {
      const mA = NB[from * 4 + dv], mB = NB[from * 4 + dh];
      if (mA < 0 || mB < 0) continue;
      const to = NB[mA * 4 + dh];
      if (to < 0 || occupiedBy(g, to) >= 0) continue;
      const paths = [];
      if (occupiedBy(g, mA) < 0) {
        const e1 = ED[from * 4 + dv], e2 = ED[mA * 4 + dh];
        paths.push([e1, e2].filter(e => g.walls[e]));
      }
      if (occupiedBy(g, mB) < 0) {
        const e1 = ED[from * 4 + dh], e2 = ED[mB * 4 + dv];
        paths.push([e1, e2].filter(e => g.walls[e]));
      }
      if (paths.some(p => p.length === 0)) { out.push({ i, to, brk: -1 }); continue; }
      if (canBreak) paths.forEach(p => { if (p.length === 1) out.push({ i, to, brk: p[0] }); });
    }
    return out;
  }
  function sideMoves(g, side) {
    const out = [];
    for (let i = 0; i < g.pos.length; i++) if (g.owner[i] === side) pieceMoves(g, i, out);
    return out;
  }
  function freeSides(g, cell) {
    const out = [];
    for (let d = 0; d < 4; d++) {
      const e = ED[cell * 4 + d];
      if (e >= 0 && !g.walls[e]) out.push(e);
    }
    return out;
  }
  // 一整回合（移動＋蓋牆）的所有選擇
  function turns(g, side) {
    const res = [];
    const ms = sideMoves(g, side);
    for (const m of ms) {
      if (m.brk >= 0) g.walls[m.brk] = 0;
      const fs = freeSides(g, m.to);
      if (m.brk >= 0) g.walls[m.brk] = 1;
      if (!fs.length) res.push({ i: m.i, to: m.to, brk: m.brk, wall: -1 });
      else for (const w of fs) res.push({ i: m.i, to: m.to, brk: m.brk, wall: w });
    }
    return res;
  }
  function setPos(g, i, cell) {
    g.occ[g.pos[i]] = -1;
    g.pos[i] = cell;
    g.occ[cell] = i;
  }
  function doTurn(g, side, t) {
    const undo = { i: t.i, from: g.pos[t.i] };
    if (t.brk >= 0) { g.walls[t.brk] = 0; g.breaks[side]--; }
    setPos(g, t.i, t.to);
    if (t.wall >= 0) g.walls[t.wall] = 1;
    return undo;
  }
  function undoTurn(g, side, t, u) {
    if (t.wall >= 0) g.walls[t.wall] = 0;
    setPos(g, u.i, u.from);
    if (t.brk >= 0) { g.walls[t.brk] = 1; g.breaks[side]++; }
  }

  /* ---------- 區域與評估 ---------- */
  const regId = new Int16Array(CELLS);
  const stack = new Int16Array(CELLS);
  function regions(g) {
    regId.fill(-1);
    const size = [];
    for (let s = 0; s < CELLS; s++) {
      if (regId[s] >= 0) continue;
      const id = size.length;
      let sp = 0, n = 0;
      stack[sp++] = s; regId[s] = id;
      while (sp) {
        const cur = stack[--sp]; n++;
        for (let d = 0; d < 4; d++) {
          const nx = NB[cur * 4 + d];
          if (nx < 0 || regId[nx] >= 0 || g.walls[ED[cur * 4 + d]]) continue;
          regId[nx] = id; stack[sp++] = nx;
        }
      }
      size.push(n);
    }
    return size;
  }
  // 依區域判斷：回傳 { separated, over, pts:[p0,p1], mask: 每區域的擁有者 bitmask }
  //   over = 分開而且雙方都沒有拆牆次數（規則上的結束條件）
  function regionScore(g) {
    const size = regions(g);
    const mask = new Uint8Array(size.length);
    for (let i = 0; i < g.pos.length; i++) mask[regId[g.pos[i]]] |= 1 << g.owner[i];
    const pts = [0, 0];
    let separated = true;
    for (let r = 0; r < size.length; r++) {
      if (mask[r] === 3) separated = false;
      if (mask[r] & 1) pts[0] += size[r];
      if (mask[r] & 2) pts[1] += size[r];
    }
    return { separated, over: separated && !g.breaks[0] && !g.breaks[1], pts, mask, size };
  }

  // 某顆棋子走到每一格要幾回合（照它的走法、不拆牆、其他棋子當障礙）
  const distBuf = [new Uint8Array(CELLS), new Uint8Array(CELLS), new Uint8Array(CELLS), new Uint8Array(CELLS)];
  const queue = new Int16Array(CELLS);
  function pieceDist(g, i, dist) {
    dist.fill(255);
    const start = g.pos[i], occ = g.occ, walls = g.walls;
    occ[start] = -1;
    dist[start] = 0;
    let qh = 0, qt = 0;
    queue[qt++] = start;
    const sq = g.kind[i] === 'sq';
    while (qh < qt) {
      const cur = queue[qh++], nd = dist[cur] + 1, b = cur * 4;
      for (let d = 0; d < 4; d++) {
        const n1 = NB[b + d];
        if (n1 < 0 || occ[n1] >= 0 || walls[ED[b + d]]) continue;
        if (dist[n1] === 255) { dist[n1] = nd; queue[qt++] = n1; }
        if (sq) {
          const n2 = NB[n1 * 4 + d];
          if (n2 >= 0 && occ[n2] < 0 && !walls[ED[n1 * 4 + d]] && dist[n2] === 255) { dist[n2] = nd; queue[qt++] = n2; }
        }
      }
      if (!sq) {
        // L 型：上下(0,1) × 左右(2,3)，任一條路線通
        for (let dv = 0; dv < 2; dv++) {
          const mA = NB[b + dv];
          if (mA < 0) continue;
          for (let dh = 2; dh < 4; dh++) {
            const mB = NB[b + dh];
            if (mB < 0) continue;
            const to = NB[mA * 4 + dh];
            if (dist[to] !== 255 || occ[to] >= 0) continue;
            const okA = occ[mA] < 0 && !walls[ED[b + dv]] && !walls[ED[mA * 4 + dh]];
            const okB = !okA && occ[mB] < 0 && !walls[ED[b + dh]] && !walls[ED[mB * 4 + dv]];
            if (okA || okB) { dist[to] = nd; queue[qt++] = to; }
          }
        }
      }
    }
    occ[start] = i;
  }

  const BREAK_VALUE = 1.6;
  const WIN = 10000;
  // 靜態評估（以 side 的角度，正 = 對 side 有利）；toMove = 下一手輪到誰
  function evaluate(g, side, toMove) {
    const rs = regionScore(g);
    if (rs.over) return terminalValue(rs.pts, side);
    const opp = 1 - side;
    let mine = 0, theirs = 0;
    // 已封閉、只有單方棋子的區域：確定的分數
    let contested = false;
    for (let r = 0; r < rs.size.length; r++) {
      if (rs.mask[r] === 3) { contested = true; continue; }
      if (rs.mask[r] & (1 << side)) mine += rs.size[r];
      else if (rs.mask[r] & (1 << opp)) theirs += rs.size[r];
    }
    if (contested) {
      for (let i = 0; i < g.pos.length; i++) {
        if (rs.mask[regId[g.pos[i]]] === 3) pieceDist(g, i, distBuf[i]);
        else distBuf[i].fill(255);
      }
      for (let c = 0; c < CELLS; c++) {
        if (rs.mask[regId[c]] !== 3) continue;
        let dm = 255, dt = 255;
        for (let i = 0; i < g.pos.length; i++) {
          const d = distBuf[i][c];
          if (g.owner[i] === side) { if (d < dm) dm = d; } else if (d < dt) dt = d;
        }
        if (dm === 255 && dt === 255) { mine += 0.5; theirs += 0.5; continue; }
        if (dm < dt) mine += 1;
        else if (dt < dm) theirs += 1;
        else if (toMove === side) { mine += 0.75; theirs += 0.25; }   // 一樣快：先走的人佔優
        else { mine += 0.25; theirs += 0.75; }
      }
    }
    return mine - theirs + BREAK_VALUE * (g.breaks[side] - g.breaks[opp]);
  }
  function terminalValue(pts, side) {
    const diff = pts[side] - pts[1 - side];
    if (diff > 0) return WIN + diff;
    if (diff < 0) return -WIN + diff;
    return 0;
  }

  /* ---------- 搜尋（negamax + alpha-beta + 逐層加深） ---------- */
  class Timeout extends Error {}
  function search(g, rootSide, opts) {
    const deadline = opts.deadline;
    let nodes = 0;
    const check = () => { if ((++nodes & 255) === 0 && Date.now() > deadline) throw new Timeout(); };

    // passed：上一手是不是被跳過（雙方連續跳過 → 結束）
    function negamax(side, depth, alpha, beta, passed) {
      check();
      if (depth === 0) return evaluate(g, side, side);
      const ts = turns(g, side);
      if (!ts.length) {
        if (passed) return terminalValue(regionScore(g).pts, side);
        return -negamax(1 - side, depth - 1, -beta, -alpha, true);
      }
      // 剩 2 層以上才排序（用靜態評估），讓剪枝更有效
      if (depth >= 2) order(ts, side);
      let best = -Infinity;
      for (const t of ts) {
        const u = doTurn(g, side, t);
        let v;
        const rs = regionScore(g);
        if (rs.over) v = terminalValue(rs.pts, side);
        else v = -negamax(1 - side, depth - 1, -beta, -alpha, false);
        undoTurn(g, side, t, u);
        if (v > best) best = v;
        if (v > alpha) alpha = v;
        if (alpha >= beta) break;
      }
      return best;
    }
    function order(ts, side) {
      for (const t of ts) {
        const u = doTurn(g, side, t);
        t._o = evaluate(g, side, 1 - side);
        undoTurn(g, side, t, u);
      }
      ts.sort((a, b) => b._o - a._o);
    }

    const rootTurns = turns(g, rootSide);
    if (!rootTurns.length) return { best: null, depth: 0, scores: [] };
    order(rootTurns, rootSide);
    rootTurns.forEach(t => { t.score = t._o; });
    let completed = 0;
    let bestTurn = rootTurns[0];
    for (let depth = 1; depth <= opts.maxDepth; depth++) {
      try {
        let alpha = -Infinity;
        for (const t of rootTurns) {
          const u = doTurn(g, rootSide, t);
          const rs = regionScore(g);
          const v = rs.over ? terminalValue(rs.pts, rootSide) : -negamax(1 - rootSide, depth - 1, -Infinity, opts.exact ? Infinity : -alpha, false);
          undoTurn(g, rootSide, t, u);
          t.next = v;
          if (v > alpha) alpha = v;
        }
        rootTurns.forEach(t => { t.score = t.next; });
        rootTurns.sort((a, b) => b.score - a.score);
        bestTurn = rootTurns[0];
        completed = depth;
        if (Math.abs(bestTurn.score) >= WIN - 100) break;   // 已經算出輸贏
      } catch (e) {
        if (!(e instanceof Timeout)) throw e;
        // 這一層沒算完：未完成的分數不可靠，沿用上一層排序（已算完的根節點若更好就採用）
        break;
      }
    }
    return { best: bestTurn, depth: completed, scores: rootTurns, nodes };
  }

  /* ---------- 擺放階段 ---------- */
  function placeOrder(s) {
    return [[s.first, 'sq'], [1 - s.first, 'sq'], [s.first, 'ci'], [1 - s.first, 'ci']];
  }
  function choosePlacement(s, side, level, rnd) {
    const order = placeOrder(s);
    const empty = [];
    const occ = new Set(s.pieces.map(p => p.r * N + p.c));
    for (let c = 0; c < CELLS; c++) if (!occ.has(c)) empty.push(c);
    const base = s.pieces.map(p => ({ ...p }));
    const evalWith = pieces => {
      const g = fromState({ pieces: pieces, walls: s.walls, breaks: s.breaks });
      // 擺完後先手先走
      return evaluate(g, side, pieces.length >= 4 ? s.first : order[pieces.length][0]);
    };
    const kind = order[s.placed][1];
    const oppNext = s.placed + 1 < 4 && order[s.placed + 1][0] !== side ? order[s.placed + 1] : null;
    const scored = empty.map(c => {
      const pieces = base.concat([{ owner: side, kind, r: Math.floor(c / N), c: c % N }]);
      let v;
      if (oppNext && level !== 'easy') {
        // 假設對方接著擺在對我最不利的位置
        v = Infinity;
        for (const c2 of empty) {
          if (c2 === c) continue;
          const v2 = evalWith(pieces.concat([{ owner: oppNext[0], kind: oppNext[1], r: Math.floor(c2 / N), c: c2 % N }]));
          if (v2 < v) v = v2;
        }
      } else v = evalWith(pieces);
      return { c, v };
    });
    scored.sort((a, b) => b.v - a.v);
    const pick = pickByLevel(scored.map(x => ({ item: x, score: x.v })), level, rnd);
    return { actions: [{ t: 'place', r: Math.floor(pick.c / N), c: pick.c % N }], info: { score: pick.v } };
  }

  // 依難度選：很強 → 最佳；普通 → 前幾名裡偶爾挑次佳；簡單 → 前段班隨機
  function pickByLevel(list, level, rnd) {
    if (!list.length) return null;
    list.sort((a, b) => b.score - a.score);
    if (level === 'hard') {
      const top = list[0].score;
      const ties = list.filter(x => x.score >= top - 1e-6);
      return ties[Math.floor(rnd() * ties.length)].item;
    }
    const k = level === 'easy' ? Math.min(list.length, 6) : Math.min(list.length, 3);
    const top = list[0].score;
    // 會直接輸掉的選擇不要挑
    const pool = list.slice(0, k).filter(x => x.score > -WIN / 2 || x === list[0]);
    const weights = pool.map((x, j) => (level === 'easy' ? 1 : Math.exp(-(top - x.score) / 2) / (j + 1)));
    let r = rnd() * weights.reduce((a, b) => a + b, 0);
    for (let j = 0; j < pool.length; j++) { r -= weights[j]; if (r <= 0) return pool[j].item; }
    return pool[0].item;
  }

  const LEVELS = {
    easy: { maxDepth: 1, timeMs: 300 },
    normal: { maxDepth: 2, timeMs: 900 },
    hard: { maxDepth: 6, timeMs: 2600 }
  };

  /**
   * choose(state, side, { level: 'easy'|'normal'|'hard', timeMs, rnd })
   * 回傳 { actions, info }；不是 side 的回合或遊戲已結束時 actions 為空
   */
  function choose(s, side, opts = {}) {
    const level = LEVELS[opts.level] ? opts.level : 'hard';
    const cfg = LEVELS[level];
    const rnd = opts.rnd || Math.random;
    if (s.phase === 'over') return { actions: [], info: {} };
    if (s.phase === 'place') {
      if (placeOrder(s)[s.placed][0] !== side) return { actions: [], info: {} };
      return choosePlacement(s, side, level, rnd);
    }
    if (s.turn !== side || s.step !== 'move') return { actions: [], info: {} };
    const g = fromState(s);
    const t0 = Date.now();
    // 很強：只要找最佳那一手（根節點也剪枝）；其他難度要每一手的分數來挑
    const res = search(g, side, { maxDepth: opts.maxDepth || cfg.maxDepth, deadline: t0 + (opts.timeMs || cfg.timeMs), exact: level !== 'hard' });
    if (!res.best) return { actions: [], info: { stuck: true } };
    const t = level === 'hard' ? res.best : pickByLevel(res.scores.map(x => ({ item: x, score: x.score })), level, rnd);
    const p = s.pieces[t.i];
    const actions = [{ t: 'move', i: t.i, r: Math.floor(t.to / N), c: t.to % N, brk: t.brk >= 0 ? edgeName(t.brk) : null }];
    if (t.wall >= 0) actions.push({ t: 'wall', k: edgeName(t.wall) });
    return { actions, info: { depth: res.depth, score: t.score, nodes: res.nodes, ms: Date.now() - t0, kind: p.kind } };
  }

  return { choose, LEVELS, _internal: { fromState, sideMoves, turns, evaluate, regionScore, pieceDist, edgeName, edgeFromName, N } };
})();

/* ============================================================
   押注五子
   choose(state, side, opts) → { actions, bid?, info }
     出題：[{ t:'propose', cells }]
     出價：[{ t:'commit', h }]，bid = 要公開的出價（呼叫端在公開階段送 { t:'reveal', bid }）
   公平：一律先用 viewFor() 拿掉對方的出價、點數與本回合還沒公布的結果，電腦只看得到人類看得到的資訊
   ============================================================ */
const GomokuAI = (() => {
  const Rules = () => (typeof module !== 'undefined' && module.exports ? require('./game-rules.js') : root.HLGameRules).gomoku;
  const N = 15, CELLS = 3, START = 10, INCOME = 10;
  const WIN = 100000;
  // 連線分數：一個 5 格窗裡只有自己的子（沒有對方的子）時，依子數給分
  const T = [0, 1, 6, 32, 180];

  // 所有 5 格窗（橫、直、兩斜）與每格屬於哪些窗
  const WINDOWS = [];
  const CELL_WIN = Array.from({ length: N * N }, () => []);
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const er = r + dr * 4, ec = c + dc * 4;
      if (er < 0 || er >= N || ec < 0 || ec >= N) continue;
      const w = [0, 1, 2, 3, 4].map(k => (r + dr * k) * N + (c + dc * k));
      const id = WINDOWS.length;
      WINDOWS.push(w);
      w.forEach(i => CELL_WIN[i].push(id));
    }
  }
  function winScore(board, w, me) {
    let m = 0, o = 0;
    for (let k = 0; k < 5; k++) { const v = board[w[k]]; if (v === me) m++; else if (v >= 0) o++; }
    if (m && !o) return T[Math.min(m, 4)];
    if (o && !m) return -T[Math.min(o, 4)];
    return 0;
  }

  /* ---------- 電腦看得到的資訊 ---------- */
  function viewFor(s, color) {
    const opp = 1 - color;
    const hide = res => res.map(x => ({ cell: x.cell, win: x.win, myBid: x.bids[color] }));
    return {
      board: s.board.slice(), round: s.round, proposer: s.proposer, phase: s.phase,
      cells: s.cells ? s.cells.slice() : null, idx: s.idx,
      myPts: s.pts[color], mySpent: s.spent ? s.spent[color] : 0,
      // 本回合已標的格子：只知道自己出多少，不知道誰拿到
      myBidsThisRound: (s.cellRes || []).map(x => x.bids[color]),
      history: (s.history || []).map(h => ({ proposer: h.proposer, cells: h.cells.slice(), res: hide(h.res) })),
      color, opp
    };
  }

  // 由公開結果推算對方點數的範圍（每回合：誰拿到哪格＋自己出多少 → 對方至少／至多出多少）
  function oppRange(v) {
    let lo = START, hi = START;
    for (const h of v.history) {
      let minSpent = 0, maxSpent = 0;
      const oppProposer = h.proposer === v.opp;
      h.res.forEach((x, k) => {
        const later = CELLS - 1 - k;
        if (x.win === v.opp) {
          minSpent += oppProposer ? x.myBid + 1 : x.myBid;
          maxSpent += Math.max(x.myBid, hi - later);
        } else {
          minSpent += 1;
          maxSpent += Math.max(1, oppProposer ? x.myBid : x.myBid - 1);
        }
      });
      maxSpent = Math.min(maxSpent, hi);
      const nlo = Math.floor(Math.max(0, lo - maxSpent) / 2) + INCOME;
      const nhi = Math.floor(Math.max(0, hi - Math.min(minSpent, hi)) / 2) + INCOME;
      lo = Math.min(nlo, nhi); hi = Math.max(nlo, nhi);
    }
    return { lo, hi };
  }

  /* ---------- 盤面評估 ---------- */
  function evalBoard(board, me) {
    let sc = 0;
    for (let i = 0; i < WINDOWS.length; i++) sc += winScore(board, WINDOWS[i], me);
    return sc;
  }
  // 拿到就剛好五連的空格（「贏點」）
  function winCells(board, color) {
    const G = Rules();
    const out = [];
    const seen = new Set();
    for (const w of WINDOWS) {
      let m = 0, e = -1, other = false;
      for (let k = 0; k < 5; k++) { const v = board[w[k]]; if (v === color) m++; else if (v < 0) e = w[k]; else other = true; }
      if (other || m !== 4 || e < 0 || seen.has(e)) continue;
      seen.add(e);
      board[e] = color;
      if (G.exactFive(board, color, [e])) out.push(e);
      board[e] = -1;
    }
    return out;
  }
  // 3 格各由誰拿到（outcome 第 k 位 = 1 表示我拿到）→ 對我的價值
  function outcomeValues(board, cells, me, base) {
    const G = Rules();
    const opp = 1 - me;
    const touched = new Set();
    cells.forEach(c => CELL_WIN[c].forEach(id => touched.add(id)));
    const ids = [...touched];
    let before = 0;
    for (const id of ids) before += winScore(board, WINDOWS[id], me);
    const vals = new Array(8);
    for (let o = 0; o < 8; o++) {
      cells.forEach((c, k) => { board[c] = (o >> k) & 1 ? me : opp; });
      const f1 = G.exactFive(board, me, cells), f2 = G.exactFive(board, opp, cells);
      if (f1 && f2) vals[o] = 0;
      else if (f1) vals[o] = WIN;
      else if (f2) vals[o] = -WIN;
      else {
        let after = 0;
        for (const id of ids) after += winScore(board, WINDOWS[id], me);
        vals[o] = base + after - before;
      }
    }
    cells.forEach(c => { board[c] = -1; });
    return vals;
  }
  // 每格的勝率 p[k] → 期望值，與「這格我拿 vs 對方拿」的差（stake）
  function expected(vals, p) {
    let ev = 0;
    const stake = [0, 0, 0];
    for (let o = 0; o < 8; o++) {
      let pr = 1;
      for (let k = 0; k < 3; k++) pr *= (o >> k) & 1 ? p[k] : 1 - p[k];
      ev += pr * vals[o];
    }
    for (let k = 0; k < 3; k++) {
      let st = 0;
      for (let o = 0; o < 8; o++) {
        if (!((o >> k) & 1)) continue;
        let pr = 1;
        for (let j = 0; j < 3; j++) if (j !== k) pr *= (o >> j) & 1 ? p[j] : 1 - p[j];
        st += pr * (vals[o] - vals[o & ~(1 << k)]);
      }
      stake[k] = Math.max(0, st);
    }
    return { ev, stake };
  }

  // 依 stake 分配這回合的點數（保留 SAVE 的權重給「留到下回合」）
  const SAVE = 40;   // 預設（也用來模擬對方）
  function plan(stake, budget, fromIdx, save = SAVE) {
    const rest = stake.slice(fromIdx);
    const tot = rest.reduce((a, b) => a + b, 0) + save;
    const cells = CELLS - fromIdx;
    const spendable = Math.max(cells, budget);
    return stake.map((st, k) => (k < fromIdx ? 0 : Math.max(1, (spendable - cells) * st / tot + 1)));
  }
  const winProb = (mine, theirs, iWinTies) => 1 / (1 + Math.exp(-((mine - theirs) + (iWinTies ? 0.5 : -0.5)) / 1.6));

  // 一組 3 格（與目前的資訊）→ 我的 stake、勝率估計、期望值
  function analyse(v, cells, opts) {
    const board = v.board;
    const me = v.color;
    const base = opts.base;
    const vals = outcomeValues(board, cells, me, base);
    const iWinTies = v.proposer !== me;          // 同價由非出題者得
    const myBudget = opts.myBudget, oppBudget = opts.oppBudget, save = opts.save;
    const fromIdx = opts.fromIdx || 0;
    let p = opts.p0 ? opts.p0.slice() : [0.5, 0.5, 0.5];
    let res = expected(vals, p);
    for (let it = 0; it < 3; it++) {
      const mine = plan(res.stake, myBudget, fromIdx, save);
      // 對方：同樣的 stake（零和）、用估計的點數分配
      const theirs = plan(res.stake, oppBudget, fromIdx);
      for (let k = fromIdx; k < 3; k++) p[k] = winProb(mine[k], theirs[k], iWinTies);
      res = expected(vals, p);
    }
    return { vals, p, ev: res.ev, stake: res.stake };
  }

  function nearStones(board) {
    const near = new Uint8Array(N * N);
    let any = false;
    for (let i = 0; i < N * N; i++) {
      if (board[i] < 0) continue;
      any = true;
      const r = Math.floor(i / N), c = i % N;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        const rr = r + dr, cc = c + dc;
        if (rr >= 0 && rr < N && cc >= 0 && cc < N) near[rr * N + cc] = 1;
      }
    }
    if (!any) for (let r = 5; r <= 9; r++) for (let c = 5; c <= 9; c++) near[r * N + c] = 1;
    return near;
  }

  const LEVELS = {
    easy: { level: 'easy', topK: 10, noise: 0.6, temp: 6, tactics: false, save: 40 },
    normal: { level: 'normal', topK: 3, noise: 0.3, temp: 1.5, tactics: true, frugal: 1, save: 40 },
    hard: { level: 'hard', topK: 1, noise: 0.15, temp: 0, tactics: true, frugal: 1, save: 150 }
  };
  function gauss(rnd) { return Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd()); }

  function budgets(v) {
    const range = oppRange(v);
    const myBudget = v.myPts - v.mySpent;
    const oppHold = (range.lo + range.hi) / 2;
    // 對方在第 k 格最多能出多少（本回合前面每格至少花了 1、後面每格要留 1）
    const oppMaxAt = k => range.hi - k - (CELLS - 1 - k);
    return { myBudget, oppBudget: oppHold, range, oppMaxAt };
  }
  // 我在第 k 格最多能出多少（假設前面的格子照 spentBefore 花掉）
  const myMaxAt = (v, k, spentBefore) => v.myPts - spentBefore - (CELLS - 1 - k);

  // 戰術出題（很強／普通）：
  //   1) 有贏點、而且我在那格出得比對方「最多可能的點數」還多 → 必勝
  //   2) 同一組 3 格裡有 2 個以上贏點 → 對方得兩格都擋
  //   出題的組合不碰對方的贏點（同價由對方得）
  function tacticalPropose(v, cfg, rnd) {
    const G = Rules();
    const mine = new Set(winCells(v.board, v.color));
    if (!mine.size) return null;
    const theirs = new Set(winCells(v.board, v.opp));
    const { oppMaxAt } = budgets(v);
    let best = null;
    for (const t of G.allTriples(v.board)) {
      const wins = t.filter(i => mine.has(i));
      if (!wins.length || t.some(i => theirs.has(i))) continue;
      // 贏點排第一格：我最多 pts-2，對方最多 hi-2
      const others = t.filter(i => !mine.has(i));
      const order = wins.concat(others);
      const sure = myMaxAt(v, 0, 0) > oppMaxAt(0);
      const score = (sure ? 100 : 0) + wins.length * 10 + rnd();
      if (!best || score > best.score) best = { order, score, sure, wins: wins.length };
    }
    if (!best) return null;
    if (!best.sure && best.wins < 2 && cfg.level !== 'hard') return null;
    if (!best.sure && best.wins < 2) {
      // 只有一個贏點、又不保證：點數夠多（≥ 對方最多 −1）才硬上，不然先存點數
      if (myMaxAt(v, 0, 0) < oppMaxAt(0) - 1) return null;
    }
    return { actions: [{ t: 'propose', cells: best.order }], info: { tactic: best.sure ? 'sure-win' : best.wins >= 2 ? 'double' : 'push' } };
  }

  function choosePropose(v, cfg, rnd) {
    const G = Rules();
    if (cfg.tactics) { const tp = tacticalPropose(v, cfg, rnd); if (tp) return tp; }
    const near = nearStones(v.board);
    const base = evalBoard(v.board, v.color);
    const { myBudget, oppBudget } = budgets(v);
    const cand = [];
    for (const t of G.allTriples(v.board)) {
      if (!t.some(i => near[i])) continue;
      const a = analyse(v, t, { base, myBudget, oppBudget, save: cfg.save });
      cand.push({ t, ev: a.ev, stake: a.stake });
    }
    if (!cand.length) {
      const t = G.randomTriple(v.board);
      return t ? { actions: [{ t: 'propose', cells: t }], info: {} } : { actions: [], info: {} };
    }
    cand.sort((a, b) => b.ev - a.ev);
    let pick = cand[0];
    if (cfg.topK > 1) {
      const pool = cand.slice(0, cfg.topK).filter(x => x.ev > -WIN / 2 || x === cand[0]);
      const top = pool[0].ev;
      const w = pool.map(x => Math.exp(-(top - x.ev) / (cfg.temp * 20)));
      let r = rnd() * w.reduce((a, b) => a + b, 0);
      for (let j = 0; j < pool.length; j++) { r -= w[j]; if (r <= 0) { pick = pool[j]; break; } }
    } else {
      const ties = cand.filter(x => x.ev >= cand[0].ev - 1e-6);
      pick = ties[Math.floor(rnd() * ties.length)];
    }
    // 標的順序：我最想要的格子先標
    const order = [0, 1, 2].sort((a, b) => pick.stake[b] - pick.stake[a] || rnd() - 0.5);
    return { actions: [{ t: 'propose', cells: order.map(k => pick.t[k]) }], info: { ev: Math.round(pick.ev) } };
  }

  function chooseBid(v, cfg, rnd) {
    const G = Rules();
    const idx = v.idx;
    const base = evalBoard(v.board, v.color);
    const { myBudget, oppBudget } = budgets(v);
    const myHold = v.myPts;
    const max = myHold - v.mySpent - (CELLS - 1 - idx);
    // 已標的格子：用「我出多少 vs 對方大概出多少」估計我拿到的機率
    const p0 = [0.5, 0.5, 0.5];
    const a0 = analyse(v, v.cells, { base, myBudget: myHold, oppBudget, fromIdx: 0 });
    const theirPlan = plan(a0.stake, oppBudget, 0);
    for (let k = 0; k < idx; k++) p0[k] = winProb(v.myBidsThisRound[k], theirPlan[k], v.proposer !== v.color);
    const a = analyse(v, v.cells, { base, myBudget, oppBudget: Math.max(CELLS - idx, oppBudget - theirPlan.slice(0, idx).reduce((x, y) => x + y, 0)), fromIdx: idx, p0, save: cfg.save });
    const want = plan(a.stake, myBudget, idx, cfg.save)[idx];
    let bid = want * Math.exp(gauss(rnd) * cfg.noise);
    // 關鍵格（拿到就贏／不拿就輸）：全力
    if (a.stake[idx] >= WIN / 3) bid = max;
    let tactic = '';
    if (cfg.tactics) {
      const cell = v.cells[idx];
      const iAmProposer = v.proposer === v.color;
      const oppMax = budgets(v).oppMaxAt(idx);
      const myWin = winCells(v.board, v.color).includes(cell);
      const oppWin = winCells(v.board, v.opp).includes(cell);
      const winsLeft = v.cells.slice(idx).filter(c => winCells(v.board, v.color).includes(c)).length;
      if (oppWin) { bid = max; tactic = 'block'; }
      else if (myWin) {
        // 保證拿下：出到「對方最多可能出的」再多一點（非出題者同價就贏）
        const need = iAmProposer ? oppMax + 1 : oppMax;
        if (max >= need) { bid = Math.max(1, need); tactic = 'sure'; }
        else if (winsLeft >= 2) {
          // 兩個贏點：隨機分配，讓對方猜不到要擋哪一格
          const share = 0.35 + rnd() * 0.3;
          bid = idx === v.cells.findIndex(c => winCells(v.board, v.color).includes(c)) ? Math.round(max * share) : max;
          tactic = 'split';
        } else { bid = max; tactic = 'push'; }
      } else if (a.stake[idx] < WIN / 3) {
        // 普通格子：省著用，把點數留給關鍵時刻（存到比對方多就能保證拿下贏點）
        const frugal = cfg.frugal;
        bid = Math.min(bid, Math.max(1, want * frugal * Math.exp(gauss(rnd) * cfg.noise)));
      }
    }
    bid = Math.max(1, Math.min(max, Math.round(bid)));
    return { bid, info: { stake: Math.round(a.stake[idx]), want: Math.round(want * 10) / 10, tactic } };
  }

  function choose(s, side, opts = {}) {
    const level = LEVELS[opts.level] ? opts.level : 'hard';
    const cfg = LEVELS[level];
    const rnd = opts.rnd || Math.random;
    if (s.phase === 'over') return { actions: [], info: {} };
    const color = s.colorOf[side];
    const v = viewFor(s, color);
    if (s.phase === 'propose') {
      if (s.proposer !== color) return { actions: [], info: {} };
      return choosePropose(v, cfg, rnd);
    }
    if (s.phase === 'bid') {
      if (s.commits[color]) return { actions: [], info: {} };
      const r = chooseBid(v, cfg, rnd);
      const h = 'cpu' + Math.floor(rnd() * 1e16).toString(36).padStart(14, '0');
      return { actions: [{ t: 'commit', h }], bid: r.bid, info: r.info };
    }
    return { actions: [], info: {} };
  }

  function tune(o) { if (o.T) o.T.forEach((x, k) => { T[k] = x; }); Object.assign(LEVELS.hard, o.hard || {}); }
  return { choose, LEVELS, tune, _internal: { viewFor, oppRange, evalBoard, winCells, outcomeValues, analyse, plan } };
})();


/* ============================================================
   排卡王棋電腦對手
   - 一律先 viewFor() 拿掉對方「還沒翻開」的卡（只留翻開的下一張、這輪用過哪些卡）
   - 搜尋：negamax＋alpha-beta＋逐層加深；對方沒翻開的卡＝「剩下可能的卡任選一張」（往壞處想），
     自己排完的卡用完之後＝「5 張任選」（之後重排時自己挑）
   - 排卡：120 種排法先淺層評估，再對前幾名加深
   ============================================================ */
const CardsAI = (() => {
  const ROWS = 5, COLS = 7, NC = ROWS * COLS;
  const CARD_NAMES = ['rat', 'monkey', 'horse', 'elephant', 'giraffe'];
  const CID = {}; CARD_NAMES.forEach((n, i) => { CID[n] = i; });
  const ALL = 31;
  const DELTAS = [
    [[-1, 0], [1, 0], [0, -1], [0, 1]],
    [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]],
    [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]],
    [[-1, -1], [-1, 1], [1, -1], [1, 1], [-2, -2], [-2, 2], [2, -2], [2, 2]],
    [[-2, 0], [2, 0], [0, -2], [0, 2]]
  ];
  // DEST[card][cell] = 落點清單
  const DEST = DELTAS.map(ds => {
    const out = [];
    for (let i = 0; i < NC; i++) {
      const r = Math.floor(i / COLS), c = i % COLS, l = [];
      ds.forEach(([dr, dc]) => { const nr = r + dr, nc = c + dc; if (nr >= 0 && nr < ROWS && nc >= 0 && nc < COLS) l.push(nr * COLS + nc); });
      out.push(l);
    }
    return out;
  });
  // 任何一張卡能從 a 走到 b 嗎（用來估計威脅）
  const ANY = new Uint8Array(NC * NC);
  DEST.forEach(byCell => byCell.forEach((l, a) => l.forEach(b => { ANY[a * NC + b] = 1; })));
  // 兩格之間「最少幾步」（5 張卡任選，用 BFS 預先算好）
  const DIST = new Uint8Array(NC * NC).fill(99);
  for (let a = 0; a < NC; a++) {
    DIST[a * NC + a] = 0;
    let fr = [a], d = 0;
    while (fr.length) {
      d++;
      const nx = [];
      fr.forEach(x => DEST.forEach(byCell => byCell[x].forEach(y => { if (DIST[a * NC + y] === 99) { DIST[a * NC + y] = d; nx.push(y); } })));
      fr = nx;
    }
  }
  const GOAL = [2 * COLS + 6, 2 * COLS + 0];      // side 0 的王要去 (2,6)；side 1 要去 (2,0)
  const WIN = 100000;
  // 格子值：0 空；side0：1 兵 2 王；side1：3 兵 4 王
  const sideOf = v => (v === 0 ? -1 : v <= 2 ? 0 : 1);
  const isKing = v => v === 2 || v === 4;

  function Rules() { return (typeof module !== 'undefined' && module.exports ? require('./game-rules.js') : root.HLGameRules).cards; }
  const clone = o => JSON.parse(JSON.stringify(o));

  // 拿掉 side 看不到的資訊
  function viewFor(state, side) {
    const v = clone(state);
    const opp = 1 - side;
    if (v.phase === 'arrange') v.queue[opp] = [];
    else {
      const q = state.queue[opp] || [];
      v.queue[opp] = q.length ? [q[0]].concat(new Array(q.length - 1).fill('?')) : [];
    }
    return v;
  }

  // 每一方的「出卡來源」：known（已知順序）→ restCount 張來自 restMask（順序不明）→ 之後 5 張任選
  function sources(v, side) {
    const opp = 1 - side;
    const src = [null, null];
    const mine = (v.queue[side] || []).map(x => CID[x]);
    src[side] = { known: mine, restCount: 0, restMask: 0 };
    const oq = v.queue[opp] || [];
    if (v.phase === 'arrange') {
      src[opp] = { known: [], restCount: opp === v.first ? 5 : 4, restMask: ALL };   // 開局：對方的卡全部不知道
    } else if (!oq.length) {
      src[opp] = { known: [], restCount: 0, restMask: 0 };     // 對方正在重排：之後 5 張任選
    } else {
      let mask = ALL;
      (v.cycleUsed[opp] || []).forEach(x => { mask &= ~(1 << CID[x]); });
      const q0 = CID[oq[0]];
      mask &= ~(1 << q0);
      src[opp] = { known: [q0], restCount: oq.length - 1, restMask: mask };
    }
    return src;
  }

  function boardOf(v) {
    const b = new Int8Array(NC);
    v.pieces.forEach(p => { b[p.r * COLS + p.c] = p.side === 0 ? (p.k === 'K' ? 2 : 1) : (p.k === 'K' ? 4 : 3); });
    return b;
  }

  function evaluate(b, side) {
    let sc = 0, k0 = -1, k1 = -1;
    for (let i = 0; i < NC; i++) {
      const v = b[i];
      if (!v) continue;
      if (v === 1) sc += 100; else if (v === 3) sc -= 100;
      else if (v === 2) k0 = i; else k1 = i;
    }
    if (k0 < 0) return side === 0 ? -WIN : WIN;
    if (k1 < 0) return side === 0 ? WIN : -WIN;
    // 王離目標越近越好；對方王離我家越遠越好
    const d0 = DIST[k0 * NC + GOAL[0]], d1 = DIST[k1 * NC + GOAL[1]];
    sc += (d1 - d0) * 28;
    // 王的安危：能一步碰到王的敵方棋子數；自己家（起始格）附近的敵我棋子
    let att0 = 0, att1 = 0, def0 = 0, def1 = 0;
    const home0 = GOAL[1], home1 = GOAL[0];
    for (let i = 0; i < NC; i++) {
      const v = b[i];
      if (!v) continue;
      if ((v === 3 || v === 4) && ANY[i * NC + k0]) att0++;
      if (v === 1 || v === 2) { if (ANY[i * NC + k1]) att1++; }
      if ((v === 1) && DIST[i * NC + home0] <= 1) def0++;
      if ((v === 3) && DIST[i * NC + home1] <= 1) def1++;
    }
    sc += (att1 - att0) * 18 + (def0 - def1) * 10;
    return side === 0 ? sc : -sc;
  }

  class Timeout extends Error {}

  function makeSearch(src, deadline) {
    let nodes = 0;
    const check = () => { if ((++nodes & 1023) === 0 && deadline && Date.now() > deadline) throw new Timeout(); };
    // 第 k 張（這一方在搜尋路徑上已用了 k 張）可能是哪些卡
    function cardsFor(side, k, used) {
      const s = src[side];
      if (k < s.known.length) return [s.known[k]];
      if (k < s.known.length + s.restCount) {
        const m = s.restMask & ~used;
        const out = [];
        for (let c = 0; c < 5; c++) if (m & (1 << c)) out.push(c);
        if (out.length) return out;
      }
      return [0, 1, 2, 3, 4];
    }
    function genMoves(b, side, card) {
      const out = [];
      const lo = side === 0 ? 1 : 3, hi = lo + 1;
      for (let i = 0; i < NC; i++) {
        const v = b[i];
        if (v !== lo && v !== hi) continue;
        const ds = DEST[card][i];
        for (let j = 0; j < ds.length; j++) {
          const t = ds[j], w = b[t];
          if (w && sideOf(w) === side) continue;
          // 排序分數：吃王 > 王到終點 > 吃兵 > 王前進
          let pr = 0;
          if (isKing(w)) pr = 1000;
          else if (v === hi && t === GOAL[side]) pr = 900;
          else if (w) pr = 100;
          if (v === hi) pr += (DIST[i * NC + GOAL[side]] - DIST[t * NC + GOAL[side]]) * 3;
          out.push(i, t, pr);
        }
      }
      return out;
    }
    function negamax(b, side, depth, alpha, beta, k0, k1, u0, u1, ply) {
      check();
      if (depth <= 0) return evaluate(b, side);
      const k = side === 0 ? k0 : k1, used = side === 0 ? u0 : u1;
      const cards = cardsFor(side, k, used);
      const lo = side === 0 ? 1 : 3, hi = lo + 1;
      // 收集所有 (卡, 步)
      const opts = [];
      for (const c of cards) {
        const ms = genMoves(b, side, c);
        if (!ms.length) opts.push([c, -1, -1, -50]);
        for (let x = 0; x < ms.length; x += 3) opts.push([c, ms[x], ms[x + 1], ms[x + 2]]);
      }
      opts.sort((a, z) => z[3] - a[3]);
      let best = -Infinity;
      for (const [c, f, t] of opts) {
        let val;
        const bit = 1 << c;
        const nk0 = side === 0 ? k0 + 1 : k0, nk1 = side === 1 ? k1 + 1 : k1;
        const nu0 = side === 0 ? u0 | bit : u0, nu1 = side === 1 ? u1 | bit : u1;
        if (f < 0) {
          val = -negamax(b, 1 - side, depth - 1, -beta, -alpha, nk0, nk1, nu0, nu1, ply + 1);
        } else {
          const w = b[t], v = b[f];
          if (isKing(w) || (v === hi && t === GOAL[side])) val = WIN - ply;
          else {
            b[t] = v; b[f] = 0;
            val = -negamax(b, 1 - side, depth - 1, -beta, -alpha, nk0, nk1, nu0, nu1, ply + 1);
            b[f] = v; b[t] = w;
          }
        }
        if (val > best) best = val;
        if (val > alpha) alpha = val;
        if (alpha >= beta) break;
      }
      return best;
    }
    return { negamax, genMoves, cardsFor, nodes: () => nodes };
  }

  const LEVELS = {
    easy: { moveDepth: 2, timeMs: 400, noise: 160, arrDepth: 1, arrTop: [], arrRandom: 0.5 },
    normal: { moveDepth: 3, timeMs: 1000, noise: 30, arrDepth: 2, arrTop: [12], arrRandom: 0 },
    hard: { moveDepth: 9, timeMs: 2200, noise: 4, arrDepth: 2, arrTop: [30, 8], arrRandom: 0 }
  };

  // 目前這一方用卡移動：回傳 [{from,to, val}]，val 從 judge 的角度
  function rootMoves(v, mover, judge, cfg, rnd, t0) {
    const src = sources(v, judge);
    const b = boardOf(v);
    const card = CID[v.queue[mover][0]];
    const deadline = t0 + cfg.timeMs;
    const S = makeSearch(src, null);
    const ms = S.genMoves(b, mover, card);
    if (!ms.length) return { list: [], depth: 0 };
    let list = [];
    for (let x = 0; x < ms.length; x += 3) list.push({ f: ms[x], t: ms[x + 1], pr: ms[x + 2], val: 0 });
    let depthDone = 0;
    const k0 = mover === 0 ? 1 : 0, k1 = mover === 1 ? 1 : 0;
    const u0 = mover === 0 ? 1 << card : 0, u1 = mover === 1 ? 1 << card : 0;
    const hi = mover === 0 ? 2 : 4;
    for (let depth = 1; depth <= cfg.moveDepth; depth++) {
      const Sd = makeSearch(src, depth > 1 ? deadline : null);
      try {
        const vals = [];
        for (const m of list) {
          const w = b[m.t], pv = b[m.f];
          let val;
          if (isKing(w) || (pv === hi && m.t === GOAL[mover])) val = WIN;
          else {
            b[m.t] = pv; b[m.f] = 0;
            try { val = -Sd.negamax(b, 1 - mover, depth - 1, -Infinity, Infinity, k0, k1, u0, u1, 1); }
            finally { b[m.f] = pv; b[m.t] = w; }
          }
          vals.push(mover === judge ? val : -val);
        }
        list.forEach((m, i) => { m.val = vals[i]; });
        depthDone = depth;
        list.sort((a, z) => z.val - a.val);
        if (Math.abs(list[0].val) > WIN / 2) break;
      } catch (e) { if (!(e instanceof Timeout)) throw e; break; }
    }
    return { list, depth: depthDone };
  }

  const toRC = i => ({ r: Math.floor(i / COLS), c: i % COLS });

  function pickWithNoise(list, noise, rnd, pickMax) {
    let best = null, bv = -Infinity;
    list.forEach(m => {
      const sc = (pickMax ? m.val : -m.val) + (Math.abs(m.val) > WIN / 2 ? 0 : (rnd() - 0.5) * 2 * noise);
      if (sc > bv) { bv = sc; best = m; }
    });
    return best;
  }

  function chooseMove(v, side, cfg, rnd) {
    const t0 = Date.now();
    const { list, depth } = rootMoves(v, side, side, cfg, rnd, t0);
    if (!list.length) return { actions: [], info: { none: true } };
    const m = pickWithNoise(list, cfg.noise, rnd, true);
    return { actions: [{ t: 'move', from: toRC(m.f), to: toRC(m.t) }], info: { depth, val: m.val, ms: Date.now() - t0 } };
  }
  // 對方超時：由我替對方挑一步（挑對我最有利的）
  function choosePenalty(v, side, cfg, rnd) {
    const t0 = Date.now();
    const opp = 1 - side;
    const { list, depth } = rootMoves(v, opp, side, cfg, rnd, t0);
    if (!list.length) return { actions: [], info: { none: true } };
    const m = pickWithNoise(list, cfg.noise, rnd, true);
    return { actions: [{ t: 'penalty', from: toRC(m.f), to: toRC(m.t) }], info: { depth, val: m.val } };
  }

  function perms(n) {
    const out = [];
    const rec = (cur, used) => {
      if (cur.length === n) { out.push(cur.slice()); return; }
      for (let c = 0; c < 5; c++) if (!(used & (1 << c))) { cur.push(c); rec(cur, used | (1 << c)); cur.pop(); }
    };
    rec([], 0);
    return out;
  }

  function chooseArrange(v, side, cfg, rnd) {
    const t0 = Date.now();
    const n = v.need[side];
    const all = perms(n);
    if (cfg.arrRandom && rnd() < cfg.arrRandom) {
      const o = all[Math.floor(rnd() * all.length)];
      return { actions: [{ t: 'arrange', order: o.map(c => CARD_NAMES[c]) }], info: { random: true } };
    }
    const b = boardOf(v);
    // 誰先動：開局排卡 → 先攻；中途重排 → 對方
    const firstMover = v.phase === 'arrange' ? v.first : 1 - side;
    const deadline = t0 + cfg.timeMs;
    const evalOrder = (order, depth, dl) => {
      const src = sources(v, side);
      src[side] = { known: order, restCount: 0, restMask: 0 };
      const S = makeSearch(src, dl);
      const val = S.negamax(b, firstMover, depth, -Infinity, Infinity, 0, 0, 0, 0, 0);
      return firstMover === side ? val : -val;
    };
    let cands = all.map(o => ({ o, val: 0 }));
    let depth = cfg.arrDepth;
    cands.forEach(cd => { cd.val = evalOrder(cd.o, depth, null) + (rnd() - 0.5) * 2 * cfg.noise; });
    cands.sort((a, z) => z.val - a.val);
    for (const top of cfg.arrTop) {
      depth += 2;
      const sub = cands.slice(0, top);
      try {
        const vals = sub.map(cd => evalOrder(cd.o, depth, deadline) + (rnd() - 0.5) * 2 * cfg.noise);
        sub.forEach((cd, i) => { cd.val = vals[i]; });
        cands = sub.sort((a, z) => z.val - a.val);
      } catch (e) { if (!(e instanceof Timeout)) throw e; break; }
    }
    const best = cands[0];
    return { actions: [{ t: 'arrange', order: best.o.map(c => CARD_NAMES[c]) }], info: { depth, val: best.val, ms: Date.now() - t0 } };
  }

  function choose(state, side, opts = {}) {
    const cfg = Object.assign({}, LEVELS[opts.level] || LEVELS.hard, opts.cfg || {});
    const rnd = opts.rnd || Math.random;
    const v = viewFor(state, side);
    if (v.phase === 'arrange') return v.need[side] ? chooseArrange(v, side, cfg, rnd) : { actions: [], info: {} };
    if (v.phase !== 'play') return { actions: [], info: {} };
    if (v.step === 'arrange' && v.turn === side) return chooseArrange(v, side, cfg, rnd);
    if (v.step === 'move' && v.turn === side) return chooseMove(v, side, cfg, rnd);
    if (v.step === 'penalty' && v.penaltyBy === side) return choosePenalty(v, side, cfg, rnd);
    return { actions: [], info: {} };
  }

  return { choose, LEVELS, _internal: { viewFor, sources, evaluate, boardOf, DIST, DEST, CID, perms } };
})();

const api = { VERSION, wall: WallAI, gomoku: GomokuAI, cards: CardsAI };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.HLGameAI = api;
})(typeof self !== 'undefined' ? self : this);
