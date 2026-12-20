/* ============================================================
   遊戲室電腦對手（純邏輯，不碰 DOM／網路；可在 node、Web Worker、頁面中執行）
   - wall：圍牆地盤
     choose(state, side, opts) → { actions: [...], info }
       actions 依序交給 HLGameRules.wall.apply（擺放：[place]；移動階段：[move, wall?]）
     內部用快速的陣列表示法搜尋；走法產生與規則引擎一致（測試會逐一比對 movesFor）
   ============================================================ */
(function (root) {
'use strict';

const VERSION = '2026-12-20.11';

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

const api = { VERSION, wall: WallAI };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.HLGameAI = api;
})(typeof self !== 'undefined' ? self : this);
