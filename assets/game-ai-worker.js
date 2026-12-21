/* 電腦對手的背景執行緒：在這裡思考，畫面才不會卡住
   網址帶 ?v=版本，載入同一版的規則引擎與 AI */
self.importScripts(`game-rules.js${self.location.search}`, `game-ai.js${self.location.search}`);
self.onmessage = e => {
  const { id, game, state, side, level } = e.data || {};
  try {
    const res = self.HLGameAI[game].choose(state, side, { level });
    self.postMessage({ id, actions: res.actions, bid: res.bid, info: res.info });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};
