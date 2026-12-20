/* ============================================================
   遊戲室規則引擎（純邏輯，不碰 DOM／網路，可在 node 測試）
   - wall：圍牆地盤（7×7 牆壁圍棋 Ⅱ 規則）
   - gomoku：押注五子（15×15 暗標斜三五子棋）
   每個引擎：
     init(opts)                 → 初始 state
     apply(state, side, action, now) → 新 state（不合法時 throw Error）
     timeout(state, now)        → 時間到時的新 state
   side：0 = 房主、1 = 加入者；state 一律是可 JSON 序列化的純物件
   ============================================================ */
(function (root) {
'use strict';

const TURN_MS = 30000;
const clone = o => JSON.parse(JSON.stringify(o));
const rand = n => Math.floor(Math.random() * n);

/* ============================================================
   圍牆地盤
   棋盤 7×7；牆存成 key：
     'h{r}_{c}' = (r,c) 與 (r+1,c) 之間的橫牆（r 0..5）
     'v{r}_{c}' = (r,c) 與 (r,c+1) 之間的直牆（c 0..5）
   ============================================================ */
const Wall = (() => {
  const N = 7;
  const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const inB = (r, c) => r >= 0 && r < N && c >= 0 && c < N;

  // 相鄰兩格之間那道邊的 key（不相鄰回傳 null）
  function edgeKey(r1, c1, r2, c2) {
    if (r1 === r2 && Math.abs(c1 - c2) === 1) return `v${r1}_${Math.min(c1, c2)}`;
    if (c1 === c2 && Math.abs(r1 - r2) === 1) return `h${Math.min(r1, r2)}_${c1}`;
    return null;
  }
  // 某格某方向（上下左右）那道邊；外框回傳 null
  function sideKey(r, c, dir) {
    const [dr, dc] = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] }[dir];
    return inB(r + dr, c + dc) ? edgeKey(r, c, r + dr, c + dc) : null;
  }
  const SIDES = ['up', 'down', 'left', 'right'];

  function occupied(s, r, c) {
    return s.pieces.some(p => p && p.r === r && p.c === c);
  }

  // 斜走一步的兩條路線：先上下再左右、先左右再上下
  //   每條回傳 { mid: 經過的格子, walls: 路上的牆 }；經過的格子有棋子 → 這條路線不通
  function diagPaths(s, r, c, dr, dc) {
    return [[r + dr, c], [r, c + dc]].map(([mr, mc]) => ({
      mid: { r: mr, c: mc },
      blocked: occupied(s, mr, mc),
      walls: [edgeKey(r, c, mr, mc), edgeKey(mr, mc, r + dr, c + dc)].filter(k => s.walls[k])
    }));
  }

  // 某顆棋子的所有落點：
  //   方形：上下左右直線走 1 或 2 格
  //   圓形：上下左右走 1 格，或走 L 型 2 格（先上下再左右／先左右再上下，落在斜對角）
  //         L 型兩條路線任一條通就能走（經過的格子要空、路上沒牆）
  //   經過與落點的格子都要空；路上的牆擋住
  //   brk：路上剛好只有一道牆、且還有拆牆次數時，可以拆掉它穿過去（行動前拆）
  //        圓形兩條路線各剩一道牆時，會有兩個 brk 選項（同一落點，選要拆哪一道）
  function movesFor(s, idx, side) {
    const p = s.pieces[idx];
    if (!p) return [];
    const canBreak = (s.breaks || [0, 0])[side == null ? p.owner : side] > 0;
    const out = [];
    const push = (r, c, ws) => {
      if (ws.length === 0) out.push({ r, c, brk: null });
      else if (ws.length === 1 && canBreak) out.push({ r, c, brk: ws[0] });
    };
    if (p.kind === 'sq') {
      for (const [dr, dc] of ORTHO) {
        let r = p.r, c = p.c;
        const ws = [];
        for (let k = 0; k < 2; k++) {
          const nr = r + dr, nc = c + dc;
          if (!inB(nr, nc) || occupied(s, nr, nc)) break;
          const ek = edgeKey(r, c, nr, nc);
          if (s.walls[ek]) ws.push(ek);
          r = nr; c = nc;
          push(r, c, ws.slice());
        }
      }
    } else {
      for (const [dr, dc] of ORTHO) {
        const r = p.r + dr, c = p.c + dc;
        if (!inB(r, c) || occupied(s, r, c)) continue;
        const ek = edgeKey(p.r, p.c, r, c);
        push(r, c, s.walls[ek] ? [ek] : []);
      }
      for (const [dr, dc] of DIAG) {
        const r = p.r + dr, c = p.c + dc;
        if (!inB(r, c) || occupied(s, r, c)) continue;
        const paths = diagPaths(s, p.r, p.c, dr, dc).filter(x => !x.blocked);
        if (paths.some(x => x.walls.length === 0)) { push(r, c, []); continue; }
        paths.forEach(x => { if (x.walls.length === 1) push(r, c, x.walls); });
      }
    }
    return out;
  }

  // 這一方有沒有任何一步可走（含拆牆穿過）
  function anyMove(s, side) {
    return s.pieces.some((p, i) => p && p.owner === side && movesFor(s, i).length > 0);
  }

  // 連通區域：回傳 { id: 每格所屬區域編號, size: [...] }
  function regions(walls) {
    const id = new Array(N * N).fill(-1), size = [];
    for (let start = 0; start < N * N; start++) {
      if (id[start] !== -1) continue;
      const rid = size.length; let count = 0;
      const stack = [start]; id[start] = rid;
      while (stack.length) {
        const cur = stack.pop(); count++;
        const r = Math.floor(cur / N), c = cur % N;
        for (const [dr, dc] of ORTHO) {
          const nr = r + dr, nc = c + dc;
          if (!inB(nr, nc)) continue;
          const ni = nr * N + nc;
          if (id[ni] !== -1 || walls[edgeKey(r, c, nr, nc)]) continue;
          id[ni] = rid; stack.push(ni);
        }
      }
      size.push(count);
    }
    return { id, size };
  }

  // 計分：自己棋子所在區域格數加總（同區域只算一次）；separated = 沒有任何區域同時有雙方棋子
  function score(s) {
    const { id, size } = regions(s.walls);
    const owners = {};
    s.pieces.forEach(p => {
      if (!p) return;
      const rid = id[p.r * N + p.c];
      (owners[rid] = owners[rid] || new Set()).add(p.owner);
    });
    const pts = [0, 0];
    let separated = true;
    Object.entries(owners).forEach(([rid, set]) => {
      if (set.size > 1) separated = false;
      set.forEach(o => { pts[o] += size[rid]; });
    });
    return { pts, separated, regionId: id, regionSize: size };
  }

  // 開局擺放順序：先手方 → 後手方 → 先手圓 → 後手圓
  function placeSlot(s) {
    const order = [[s.first, 'sq'], [1 - s.first, 'sq'], [s.first, 'ci'], [1 - s.first, 'ci']];
    return order[s.placed] || null;
  }

  function init(opts = {}) {
    const first = opts.first === 1 ? 1 : 0;
    return {
      game: 'wall', size: N, phase: 'place', first, turn: first, placed: 0,
      pieces: [], walls: {}, breaks: [1, 1],
      step: null, moved: -1, snap: null, skips: [], stuckRun: 0,
      turnNo: 0, log: [], last: null, result: null,
      deadline: 0
    };
  }

  function gameOver(s, sc, extra) {
    s.phase = 'over'; s.step = null; s.deadline = 0;
    s.result = Object.assign({ pts: sc.pts, winner: sc.pts[0] === sc.pts[1] ? -1 : (sc.pts[0] > sc.pts[1] ? 0 : 1) }, extra || {});
  }

  // 輪到某方：兩顆都完全走不了（連拆牆都過不去）→ 整回合自動跳過；雙方連續都卡住 → 提前結束計分
  function startTurn(s, side, now) {
    s.turn = side;
    s.turnNo++;
    s.moved = -1;
    if (!anyMove(s, side)) {
      s.skips.push(side);
      s.log.push({ t: 'stuck', side });
      s.stuckRun = (s.stuckRun || 0) + 1;
      if (s.stuckRun >= 2) { gameOver(s, score(s), { stuck: true }); return; }
      startTurn(s, 1 - side, now);
      return;
    }
    s.stuckRun = 0;
    s.step = 'move';
    s.snap = { pieces: clone(s.pieces), walls: clone(s.walls), breaks: s.breaks.slice() };
    s.cur = { move: null, brk: null, wall: null };
    s.deadline = now + TURN_MS;
  }

  function endTurn(s, now, skipped) {
    s.last = Object.assign({ side: s.turn, skipped: !!skipped }, s.cur || {});
    const sc = score(s);
    s.score = sc.pts;
    s.skips = [];
    // 地盤分開、而且雙方都沒有拆牆次數了才結束（還有人能拆牆就繼續下）
    if (sc.separated && !s.breaks[0] && !s.breaks[1]) { gameOver(s, sc); return; }
    startTurn(s, 1 - s.turn, now);
  }

  // 剛移動的棋子，現在可以蓋牆的邊
  function buildable(s) {
    const p = s.pieces[s.moved];
    if (!p) return [];
    return SIDES.map(d => sideKey(p.r, p.c, d)).filter(k => k && !s.walls[k]);
  }

  // 進入蓋牆步驟；四邊都沒地方蓋就直接結束回合
  function toWallStep(s, now) {
    if (buildable(s).length === 0) { endTurn(s, now); return; }
    s.step = 'wall';
  }

  function apply(state, side, a, now = Date.now()) {
    const s = clone(state);
    if (s.phase === 'over') throw new Error('遊戲已結束');
    if (side !== (s.phase === 'place' ? placeSlot(s)[0] : s.turn)) throw new Error('還沒輪到你');

    if (s.phase === 'place') {
      if (a.t !== 'place') throw new Error('現在是擺放階段');
      if (!inB(a.r, a.c) || occupied(s, a.r, a.c)) throw new Error('這格不能放');
      const [owner, kind] = placeSlot(s);
      s.pieces.push({ owner, kind, r: a.r, c: a.c });
      s.placed++;
      s.last = { place: { r: a.r, c: a.c }, side };
      if (s.placed >= 4) { s.phase = 'move'; s.turnNo = 0; startTurn(s, s.first, now); }
      else { s.turn = placeSlot(s)[0]; s.deadline = now + TURN_MS; }
      return s;
    }

    if (a.t === 'move') {
      if (s.step !== 'move') throw new Error('這回合已經移動過了');
      const p = s.pieces[a.i];
      if (!p || p.owner !== side) throw new Error('不是你的棋子');
      const opts = movesFor(s, a.i).filter(m => m.r === a.r && m.c === a.c);
      if (!opts.length) throw new Error('不能走到那裡');
      const opt = opts.find(m => !m.brk) || opts.find(m => m.brk === a.brk);
      if (!opt) throw new Error('這一步要先拆牆才能過去');
      if (opt.brk) {
        delete s.walls[opt.brk];
        s.breaks[side]--;
        s.cur.brk = opt.brk;
        s.log.push({ t: 'break', side, k: opt.brk });
      }
      s.cur.move = { i: a.i, from: { r: p.r, c: p.c }, to: { r: a.r, c: a.c } };
      p.r = a.r; p.c = a.c;
      s.moved = a.i;
      toWallStep(s, now);
      return s;
    }
    if (a.t === 'undo') {
      // 蓋牆前反悔：棋子、拆掉的牆、拆牆次數都還原，回到選棋子；計時照走
      if (s.step !== 'wall' || !s.snap) throw new Error('現在不能撤銷');
      s.pieces = clone(s.snap.pieces); s.walls = clone(s.snap.walls); s.breaks = s.snap.breaks.slice();
      if (s.cur && s.cur.brk) s.log.push({ t: 'unbreak', side, k: s.cur.brk });
      s.cur = { move: null, brk: null, wall: null };
      s.moved = -1;
      s.step = 'move';
      return s;
    }
    if (a.t === 'wall') {
      if (s.step !== 'wall') throw new Error('現在不能蓋牆');
      if (!buildable(s).includes(a.k)) throw new Error('這裡不能蓋牆');
      s.walls[a.k] = side + 1;
      s.cur.wall = a.k;
      endTurn(s, now);
      return s;
    }
    throw new Error('未知動作');
  }

  // 時間到：擺放階段隨機放；移動階段整回合跳過（還原本回合已做的事）
  function timeout(state, now = Date.now()) {
    const s = clone(state);
    if (s.phase === 'over') return s;
    if (s.phase === 'place') {
      const empty = [];
      for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!occupied(s, r, c)) empty.push({ r, c });
      const cell = empty[rand(empty.length)];
      const next = apply(s, placeSlot(s)[0], { t: 'place', r: cell.r, c: cell.c }, now);
      next.log.push({ t: 'timeout', phase: 'place', side: placeSlot(s)[0] });
      return next;
    }
    if (s.snap) { s.pieces = s.snap.pieces; s.walls = s.snap.walls; s.breaks = s.snap.breaks; }
    s.skips = [];
    s.log.push({ t: 'timeout', phase: 'move', side: s.turn });
    s.cur = { move: null, brk: null, wall: null };
    endTurn(s, now, true);
    return s;
  }

  return { N, init, apply, timeout, movesFor, anyMove, buildable, score, placeSlot, sideKey, edgeKey, diagPaths, regions, SIDES };
})();

/* ============================================================
   押注五子
   - 15×15（下在線的交叉點），board[i] = -1 空 / 0 黑 / 1 白
   - colorOf[side]：side 執的顏色；黑先出題，之後每回合輪流
   - 出題：出題者依序點選一條線上連續的 3 個空交叉點（橫、直、斜都可以），點的順序 = 標的順序
   - 逐格暗標：一格一格標，雙方同時秘密出價，高者拿下該格；同價 → 非出題者（後手）得
   - 3 格都標完才一起公布結果、放上棋子（標的過程中不知道前面的格子誰拿到）
   - 點數：3 格共用本回合持有點數；每格至少 1，且要替後面還沒標的格子各留 1
           3 格標完後：雙方剩下的點數 floor(/2) 留下回合，下回合 +10；開局 10
   - 3 格都標完才判定：剛好 5 連獲勝（6 連以上不算）；雙方都剛好 5 連 → 平手
   - 找不到可出題的 3 格 → 平手
   - 暗標以 commit（sha256(bid:salt)）→ reveal 兩段進行，由網路層驗證雜湊
   ============================================================ */
const Gomoku = (() => {
  const N = 15;
  const START = 10, INCOME = 10, REVEAL_MS = 10000, CELLS = 3;
  const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
  const inB = (r, c) => r >= 0 && r < N && c >= 0 && c < N;

  // 一條線上連續 3 格：從 (r,c) 往 DIRS[d] 方向排 3 格（出界回傳 null）
  function line3(r, c, d) {
    const [dr, dc] = DIRS[d];
    const cells = [0, 1, 2].map(k => [r + dr * k, c + dc * k]);
    if (!cells.every(([a, b]) => inB(a, b))) return null;
    return cells.map(([a, b]) => a * N + b);
  }
  function tripleOk(board, cells) {
    return !!cells && cells.every(i => board[i] === -1);
  }
  // 所有可以出題的 3 格（3 格都空）
  function allTriples(board) {
    const out = [];
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      for (let d = 0; d < DIRS.length; d++) { const t = line3(r, c, d); if (tripleOk(board, t)) out.push(t); }
    }
    return out;
  }
  // 任意順序的 3 格是否為同一條線（橫、直、斜）上的連續 3 格
  function isLineTriple(cells) {
    if (!Array.isArray(cells) || cells.length !== 3 || new Set(cells).size !== 3) return false;
    if (!cells.every(i => Number.isInteger(i) && i >= 0 && i < N * N)) return false;
    const pts = cells.slice().sort((a, b) => a - b).map(i => [Math.floor(i / N), i % N]);
    const d1 = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]];
    const d2 = [pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]];
    return d1[0] === d2[0] && d1[1] === d2[1] && DIRS.some(([a, b]) => a === d1[0] && b === d1[1]);
  }
  function anyTriple(board) {
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      for (let d = 0; d < DIRS.length; d++) if (tripleOk(board, line3(r, c, d))) return true;
    }
    return false;
  }

  // 剛好 5 連：回傳連線格子，沒有回傳 null
  function exactFive(board, color, from) {
    for (const i of from) {
      if (board[i] !== color) continue;
      const r0 = Math.floor(i / N), c0 = i % N;
      for (const [dr, dc] of DIRS) {
        let r = r0, c = c0;
        while (inB(r - dr, c - dc) && board[(r - dr) * N + (c - dc)] === color) { r -= dr; c -= dc; }
        const line = [];
        while (inB(r, c) && board[r * N + c] === color) { line.push(r * N + c); r += dr; c += dc; }
        if (line.length === 5) return line;
      }
    }
    return null;
  }

  function init(opts = {}) {
    const blackSide = opts.blackSide === 1 ? 1 : 0;
    return {
      game: 'gomoku', size: N, phase: 'propose', round: 1,
      colorOf: blackSide === 0 ? [0, 1] : [1, 0],
      proposer: 0,             // 這回合出題的顏色（0 黑 / 1 白）
      board: new Array(N * N).fill(-1),
      pts: [START, START],     // 依顏色：本回合開始時持有的點數
      spent: [0, 0],           // 依顏色：本回合已經出掉的點數
      cells: null, idx: 0,     // 出題的 3 格（依標的順序）與目前標到第幾格
      cellRes: [],             // 本回合每格結果 { cell, bids, win, tie, auto }
      commits: [null, null], bids: [null, null], autoBid: null,
      last: null, history: [], result: null,
      deadline: 0
    };
  }

  const sideOfColor = (s, color) => (s.colorOf[0] === color ? 0 : 1);
  // 這一格最多可以出多少（要替後面的格子各留 1）
  function maxBid(s, color) {
    return s.pts[color] - s.spent[color] - (CELLS - 1 - s.idx);
  }

  function begin(s, now) { s.deadline = now + TURN_MS; }

  // 一格標完：先記下結果（還不放棋子）；3 格都標完才一起放棋子、結算點數與勝負
  function resolveCell(s, now) {
    const [b0, b1] = s.bids;
    const win = b0 > b1 ? 0 : b1 > b0 ? 1 : 1 - s.proposer;
    const cell = s.cells[s.idx];
    s.spent = [s.spent[0] + b0, s.spent[1] + b1];
    s.cellRes.push({ cell, bids: [b0, b1], win, tie: b0 === b1, auto: s.autoBid ? s.autoBid.slice() : [false, false] });
    s.commits = [null, null]; s.bids = [null, null]; s.autoBid = null;
    if (s.idx < CELLS - 1) {
      s.idx++;
      s.phase = 'bid';
      begin(s, now);
      return;
    }
    // 回合結束：一起放上 3 顆棋子
    s.cellRes.forEach(x => { s.board[x.cell] = x.win; });
    const hold = s.pts.slice();
    const rec = { round: s.round, proposer: s.proposer, cells: s.cells.slice(), hold, spent: s.spent.slice(), res: s.cellRes };
    s.history.push(rec);
    s.last = rec;
    s.pts = [0, 1].map(col => Math.floor((hold[col] - s.spent[col]) / 2) + INCOME);
    const fives = [0, 1].map(col => exactFive(s.board, col, s.cells));
    s.cells = null; s.idx = 0; s.spent = [0, 0]; s.cellRes = [];
    if (fives[0] || fives[1]) {
      s.phase = 'over'; s.deadline = 0;
      if (fives[0] && fives[1]) s.result = { winner: -1, line: fives[0].concat(fives[1]), both: true };
      else s.result = { winner: fives[0] ? 0 : 1, line: fives[0] || fives[1] };
      return;
    }
    s.round++;
    s.proposer = 1 - s.proposer;
    if (!anyTriple(s.board)) {
      s.phase = 'over'; s.deadline = 0;
      s.result = { winner: -1, line: null };
      return;
    }
    s.phase = 'propose';
    begin(s, now);
  }

  function apply(state, side, a, now = Date.now()) {
    const s = clone(state);
    if (s.phase === 'over') throw new Error('遊戲已結束');
    const color = s.colorOf[side];

    if (a.t === 'propose') {
      if (s.phase !== 'propose') throw new Error('現在不是出題時間');
      if (color !== s.proposer) throw new Error('這回合不是你出題');
      const cells = (a.cells || []).map(Number);
      if (!isLineTriple(cells) || !tripleOk(s.board, cells)) throw new Error('要選同一條線上連續的 3 個空格');
      s.cells = cells; s.idx = 0; s.spent = [0, 0]; s.cellRes = [];
      s.phase = 'bid';
      s.commits = [null, null]; s.bids = [null, null];
      begin(s, now);
      return s;
    }
    if (a.t === 'commit') {
      if (s.phase !== 'bid') throw new Error('現在不是出價時間');
      if (s.commits[color]) throw new Error('這一格已經出價了');
      if (typeof a.h !== 'string' || a.h.length < 16) throw new Error('出價資料不完整');
      s.commits[color] = a.h;
      if (s.commits[0] && s.commits[1]) { s.phase = 'reveal'; s.deadline = now + REVEAL_MS; }
      return s;
    }
    if (a.t === 'reveal') {
      // 網路層已驗證雜湊；驗證失敗會以 bid = 1 送進來（a.bad = true）
      if (s.phase !== 'reveal') throw new Error('現在不是公開時間');
      if (s.bids[color] != null) return s;
      let bid = Math.floor(Number(a.bid));
      if (!(bid >= 1 && bid <= maxBid(s, color)) || a.bad) bid = 1;
      s.bids[color] = bid;
      if (s.bids[0] != null && s.bids[1] != null) resolveCell(s, now);
      return s;
    }
    throw new Error('未知動作');
  }

  function randomTriple(board) {
    const opts = allTriples(board);
    if (!opts.length) return null;
    const t = opts[rand(opts.length)];
    return rand(2) ? t : t.slice().reverse();
  }

  // 時間到：出題 → 隨機出題；出價 → 沒出價的人自動出 1；公開 → 沒公開的當 1
  function timeout(state, now = Date.now()) {
    let s = clone(state);
    if (s.phase === 'propose') {
      const t = randomTriple(s.board);
      if (!t) { s.phase = 'over'; s.result = { winner: -1, line: null }; s.deadline = 0; return s; }
      s = apply(s, sideOfColor(s, s.proposer), { t: 'propose', cells: t }, now);
      s.autoPropose = true;
      return s;
    }
    if (s.phase === 'bid') {
      s.autoBid = [!s.commits[0], !s.commits[1]];
      [0, 1].forEach(col => { if (!s.commits[col]) { s.commits[col] = 'auto'; s.bids[col] = 1; } });
      s.phase = 'reveal'; s.deadline = now + REVEAL_MS;
      if (s.bids[0] != null && s.bids[1] != null) resolveCell(s, now);
      return s;
    }
    if (s.phase === 'reveal') {
      [0, 1].forEach(col => { if (s.bids[col] == null) s.bids[col] = 1; });
      resolveCell(s, now);
      return s;
    }
    return s;
  }

  return { N, START, INCOME, CELLS, init, apply, timeout, line3, tripleOk, allTriples, isLineTriple, anyTriple, exactFive, sideOfColor, maxBid, randomTriple };
})();

// 版本：改任何遊戲檔案時，這裡、game-net.js、games-ui.js、games.html 的 GAME_BUILD 要一起改
const VERSION = '2026-12-20.11';
const API = { VERSION, TURN_MS, wall: Wall, gomoku: Gomoku };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
else root.HLGameRules = API;
})(typeof window !== 'undefined' ? window : globalThis);
