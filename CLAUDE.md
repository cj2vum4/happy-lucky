# happy-lucky 專案慣例

## 行程頁架構（所有出遊一律使用此格式）
所有旅程 HTML 頁面一律使用 **mobile app-shell 風格**（同 `20260522_24/260522南投.html`）：

### 必備結構
- `.app`：max-width 430px，flex column，height 100%，`overflow: hidden`
- `app-header`：固定頂部（60px），含 `‹` 返回首頁連結 + 標題 + 日期
- `.pages`：flex:1，`overflow: hidden`，內含多個 `.page`（絕對定位，切換顯示）
- `.tab-bar`：固定底部（72px），5 個 tab：總覽 / 交通 / 行程 / 景點 / 照片
- `#photoOverlay` + `#photoRefreshBtn`：放在 `.app` **外部**

### 5個頁面
| 頁面 | id | 內容 |
|------|----|------|
| 總覽 | `page-home` | cover-card、warn-card（注意事項）、budget 預算 |
| 交通 | `page-traffic` | transport-card 交通方式 |
| 行程 | `page-itinerary` | day-tab-btn + day-panel + itinerary-list |
| 景點 | `page-spots` | 旅途開支評分（記帳連動）＋ spot-card 景點介紹 |
| 照片 | `page-photos` | polaroid 軟木板（無照片時顯示「照片規劃中」提示） |

### 行程項目類型 badge
- `itype-食`（餐廳/美食）、`itype-動`（活動/景點/交通）、`itype-宿`（住宿）

### 主題色系規範
每個旅程有獨立主題色，核心變數為 `--pea` / `--pea-dark` / `--pea-light` / `--pea-bg`：
- 範例：南投(綠)、紐西蘭(藍)、台南(琥珀金)、台中(森林綠)、漢來(暖金)

### 共用模組（assets/，六個旅程頁都吃這一份）
旅程頁的「景點卡片、評分系統、polaroid 照片牆、lightbox」全部由共用模組提供，**不要在各頁複製這些程式碼**：
- `assets/trip-page.css`：景點卡片/評分按鈕/評分彈窗/照片牆樣式（用 CSS 變數，自動套各頁主題色）
- `assets/trip-page.js`：讀 `trips.json` → 渲染 `#spotList` 景點卡片（不可評分）、旅途開支評分清單與底部彈窗、產生照片牆
- 頁面只需要：head 放 `<link rel="stylesheet" href="../assets/trip-page.css">`；`#page-spots` 內放標題＋`<div id="spotList"></div>`；`#page-photos` 內放 `<div class="photo-wall" id="photoWall"></div>`；`</body>` 前放 `<script>window.TRIP_ID = '{trips.json 的 id}';</script>` ＋ `<script src="../assets/trip-page.js" defer></script>`
- 行程（itinerary）時間軸是每頁獨有內容，仍寫在各頁 HTML（不可評分）
- 總覽頁若放 `<div id="ledgerBudget"></div>`，共用 JS 會用旅行日期內的記帳自動算「實際花費」（總額＋依分類列出，只讀不改記帳）；已結束的旅程建議用這個取代手寫預算

### 評分系統（記帳支出連動）
- **可評分的是「旅行期間的記帳支出」，景點（spots）與行程時間軸都不能評分**（不要再替 `.itinerary-card` / `.spot-card` 加評分按鈕）
- 旅程頁「景點」分頁上方的「💸 旅途開支評分」由 `assets/trip-page.js` 讀 `ledger_entries`（日期落在 trip 的 startDate–endDate）產生
- 首頁「查詢」**只收記帳時主動勾「加入查詢評分」（note 以 `#spot` 結尾）的支出**，旅行期間的記帳不會自動加入
- `#spot` 記帳的地區存成 `店名|縣市 區#spot`（例：`西羅殿|台南市 北區#spot`）；舊資料只有區名時，查詢頁用「唯一縣市」或「記帳日期所在旅程」推斷縣市，推斷不出來只出現在「全部」
- 查詢彈窗：記帳日期落在某趟旅行內 → 同時有「行程頁」「記帳頁 ?date=」可選；否則只有記帳頁。評論存在 `trip_reviews`，**不會改動記帳資料**
- 評論 key：旅程頁的一般支出 `exp__{ledger id}`；勾選加入查詢的支出 `food__{name}`（同名合併）
- **行程的任何內容（景點、住宿、美食、trips.json spots）都不會出現在查詢頁**，舊的景點評分 `{itemPrefix}{spot name}` 也不再顯示
- 角色 H / L：存在 comment 開頭 `[H] ` / `[L] `，送出前必選（預設帶入該裝置上次選的角色）
- 長按評論刪除：先嘗試 DELETE，權限不足時寫入刪除標記 `comment = '#del:{被刪那筆 id}'`；讀取一律經 `HLReviews.fold()` 過濾
- 共用邏輯在 `assets/reviews.js`（`window.HLReviews`），index 與旅程頁都用它，不要各自重寫

### 首頁分頁
- 一般模式：首頁／行事曆／查詢／想去／風雲榜；首頁不再顯示回憶相簿
- 點「N 趟旅行」統計卡 → 切換成「返回／行程／相簿」：行程＝已去行程（status done）條列＋進入按鈕；相簿＝原回憶相簿

### PWA
- `manifest.json`＋`assets/icon-*.png`（情侶插畫）；index/account/各旅程頁 head 都掛了 manifest 與 theme-color
- `icon-512-maskable.png` 必須留安全邊距（內容縮到約 78%），否則 Android 圓形遮罩會裁掉頭髮/帽緣；不可直接複製 `icon-512.png`
- `sw.js`＋`offline.html`：有 service worker（離線可看＋新版本提示更新），改版時記得同步 sw.js 內的 cache 版本號

### 參考實作
`20260522_24/260522南投.html`（最完整範本，含 bgm 與 Google 地圖）

---

## 照片區樣式
所有照片展示頁一律使用 **polaroid 散落風格**（同 `20260520/260520天使仙境.html`）：
- 軟木板背景（`#c9a87c` + radial-gradient 紋理）
- 照片以 `.polaroid` 絕對定位，帶隨機旋轉與入場動畫
- 點擊照片 → 飛走消失（removePhoto animation）
- 長按照片 → lightbox 放大
- 右下角 ↺ 按鈕 → 重新散落
- 參考實作：`20260520/260520天使仙境.html`

## Git Push 流程
proxy 為 read-only，寫入需使用 PAT：
```bash
git remote set-url origin "https://cj2vum4:<PAT>@github.com/cj2vum4/happy-lucky.git"
git push origin main
git remote set-url origin "http://local_proxy@127.0.0.1:43657/git/cj2vum4/happy-lucky"
```
推完後必須還原 remote URL。

**每次變更 commit 後一律自動推到 `main`**（開發分支推完後直接 fast-forward `main` 並推上去，不需另外詢問）；GitHub Pages 部署偶爾會間歇性失敗（deploy 步驟回報 "Deployment failed, try again later."），失敗時推一個空白 commit 重試即可。

## 資料來源
- `trips.json`：**景點（spots）與照片（photos）的唯一資料來源**，旅程頁的景點卡片與照片牆都由它產生，不要再把景點寫死在 HTML 裡
- `itemPrefix` + spot name = 舊版景點評分 key（已停用，查詢頁不再顯示；資料仍留在 trip_reviews）
- 新增旅程：trips.json 加一筆（含 id/itemPrefix/spots/photos）＋建立行程頁 HTML（referencing 南投頁的結構），頁尾 `window.TRIP_ID` 填 trips.json 的 id
- 日期不連續的旅程（例：`fireworks-2026`）加 `dates: ["YYYY-MM-DD", …]`，startDate／endDate 填第一天與最後一天；行事曆、天數、記帳連動都只算 `dates` 列出的日期（index.html 的 `tripHasDate()`、`trip-page.js`）
- 例外：`20260520/260520天使仙境.html` 是舊格式紀念頁，不吃共用模組，維持原樣

## 想去清單（index.html「想去」分頁）
- 資料存在 Supabase `trip_reviews` 表：`trip_id = 'wish__{itemId}'`、`comment` = JSON 事件，**沒有另開資料表**
- insert-only 事件流：`{t:'add', name, city, cat, ig, note}` / `{t:'done', v:true|false}` / `{t:'del'}`，讀取時依 `created_at` 升冪折疊出最新狀態，不需要 UPDATE/DELETE 權限
- `wish__` 開頭的資料不會進任何評分統計（評分查詢都用明確前綴或精準名稱比對）
- `cat` 只有兩種：`食物`（預設）／`景點`；`city` 自由填寫，清單有 2 個以上城市時自動長出城市篩選 chips

## 風雲榜（index.html「風雲榜」分頁）
- 程式在 `assets/rank.js`、樣式在 `assets/rank.css`（class 一律 `rk-` 開頭），index.html 只放 `#page-ranking > #rkRoot` 與 tab 按鈕
- 資料存在 `trip_reviews`：`trip_id = 'rank__{itemId}'`、`comment` = JSON 事件，insert-only，依 `created_at` 升冪折疊（同想去清單，沒有另開資料表）
- 事件：`{t:'add', major, cat, name, city, dist, note, map, rank}` / `{t:'edit', ...同欄位}` / `{t:'rank', v:1|2|3}` / `{t:'hall'}` / `{t:'del'}`
- 每個品類（`major｜cat`）只有前三名：狀元／榜眼／探花；插入名次時以下順推，擠出第 3 名的自動進名人堂（記錄卸榜名次、日期、被誰擠下、最高名次）
- 種子資料寫在 `rank.js` 的 `SEEDS`（視為最早的事件，從不寫入資料庫），要改種子請改程式，不要去資料庫補
- `rank__` 開頭的資料不會進任何評分或查詢統計；新增任何 `trip_reviews` 查詢時，務必用明確前綴（`food__` 等）或精準 key，不要用會掃到 `rank__` / `wish__` 的條件
- 刻意不收：照片、價格、日期、H/L 欄位

## 遊戲室（games.html）
- 首頁「每日記帳」卡片下方的「遊戲室」卡片進入；兩支手機線上對戰：圍牆地盤（7×7 牆壁圍棋 Ⅱ）、押注五子（15×15 暗標斜三五子棋）、排卡王棋（5×7 移動卡排序對戰，2026-12 依使用者提供的節目影片整理）
- 規則以使用者口述的節目規則為準，完整規格寫在 games.html 的規則彈窗；改規則時兩邊（引擎＋規則彈窗）要一起改
- 押注五子（2026-12 使用者更正）：棋子下在交叉點；出題者依序點一條線上連續 3 格（橫、直、斜皆可），**畫面不顯示對方的出價與剩餘點數**（只顯示每格誰拿到、自己的出價；也不顯示「同價」或對方超時）；**逐格**暗標（3 格共用點數、每格至少 1 且要替後面格子各留 1、同價後手得），**3 格都標完才一起公布誰拿到、放上棋子**（標的過程中前面格子只顯示「已標」），然後判定五連（雙方都五連 → 平手）
- 圍牆地盤走法（2026-12 使用者更正）：方形上下左右直線 1～2 格；圓形斜走 1 格（象棋的相、九宮格內）；拆牆在**移動前**、只能拆這次移動路上的一道牆，拆完穿過去照常蓋牆，每人每場 1 次
- 圍牆地盤（2026-12 第二次更正）：圓形斜走 = 「先上下再左右」或「先左右再上下」兩條路線，任一條通就能走（路上沒牆、中間那格沒棋子）；**第三次更正：圓形也可以只走 1 格（上下左右），或走 L 型 2 格（＝上述斜對角）**；兩條各剩一道牆時可選拆哪一道。不拆牆走不了但還有次數 → 一定要拆牆走；兩顆都完全走不了 → 整回合自動跳過（不蓋牆，`state.skips` 記錄）；雙方連續都卡住 → 提前結束照區域計分（`result.stuck`）；**結束條件（第四次更正）：地盤分開而且雙方拆牆次數都用完才結束**，分開但還有人能拆牆就繼續下（AI 的 `regionScore().over` 同步）；蓋牆前可 `{t:'undo'}` 撤銷移動（從 `snap` 還原棋子／牆／拆牆次數，計時照走）
- 排卡王棋（`game: 'cards'`）：5 列×7 行，side 0 在左（王將起始 (2,0)）、side 1 在右（(2,6)），各一王三兵；5 張卡＝鼠（上下左右 1）、猴（周圍 8）、馬（日字）、象（斜 1～2）、長頸鹿（直線剛好 2），**都是落點、可跳過棋子**；每局先攻排 5 張、後攻選 4 張排序（秘密），雙方的「下一張」永遠翻開；卡用完的人立刻重排 5 張（`step: 'arrange'`），之後換對方；**王將到對方王將起始格，或吃掉對方王將（兵、王吃都算，使用者確認）**這局就贏；三戰兩勝（`phase: 'between'` 等 `{t:'next'}`，每局先攻輪流）；每步 90 秒（`state.turnMs`），移動超時 → `step: 'penalty'` 由對手用你這張卡移動你的一顆棋子（`{t:'penalty'}`），排卡超時隨機排；翻開的卡完全沒步可走就自動跳過（補充設定）。畫面上自己的王將一律畫在左邊（side 1 左右翻轉）。卡片順序存在房主 state（跟其他遊戲一樣，devtools 看得到）
- 排卡王棋 AI：`viewFor()` 只留對方翻開的下一張與張數，搭配公開的 `cycleUsed` 推算剩下可能的卡；negamax 中對方沒翻開的卡＝剩下可能的卡任選（往壞處想）、自己用完之後＝5 張任選；排卡＝120 種排法淺層評估再對前幾名加深
- 檔案：`assets/game-rules.js`（純規則引擎，可在 node 測試，不碰 DOM／網路）、`assets/game-net.js`（連線）、`assets/games-ui.js`（畫面）、`assets/games.css`
- 跟電腦玩（兩個遊戲都有）：`assets/game-ai.js`（`window.HLGameAI`，純邏輯）。圍牆地盤：negamax＋alpha-beta＋逐層加深，評估＝已封閉區域＋爭奪區用各棋子走法距離分地盤＋拆牆次數、`assets/game-ai-worker.js`（Web Worker，`?v=版本` 載入同版規則與 AI）。AI 走法產生必須與 `game-rules.js` 的 `movesFor` 一致（改走法時兩邊一起改並重跑比對測試）
- 押注五子 AI：**一律先 `viewFor()` 拿掉對方出價／點數／本回合未公布結果**（不作弊，測試會比對改動隱藏資訊後決策不變）；用公開結果推算對方點數範圍 `oppRange()`；出題＝評估 3 格 8 種歸屬的期望值＋戰術（點數超過對方最多可能 → 必勝贏點、一組含 2 個贏點）；出價＝依 stake 分配＋關鍵格全力／保證拿下。電腦的暗標在本機 `connectLocal` 存 `doc.aiBid`，公開階段再送 reveal
- 電腦對戰在 `games-ui.js` 的 `connectLocal()`：介面同 `HLGameNet.connect`，電腦固定 side 1、不計時、不連網，進度存 `localStorage['hl-game-local:{game}']`（大廳可接著下）；難度 `hl-game-ai-level`：easy（1 層＋隨機）／normal（2 層、偶爾次佳）／hard（逐層加深約 2.6 秒）
- 連線走 Supabase Realtime **Broadcast + Presence**（頻道 `hlgame:{game}:{房號}`），**不寫任何資料表**；房主那支手機持有權威 state、驗證動作與計時，加入者只送動作；第三支裝置是觀戰
- 房主 state 存 localStorage（`hl-game-doc:{game}:{房號}`），重新整理可回房間；對手離線時計時暫停
- 押注五子的暗標是 commit-reveal：先送 `sha256(出價:salt)`，雙方都送出後才公開，由房主驗證雜湊
- 名稱、畫面皆為自製，不使用節目名稱／logo／美術
- **版本號必須同步**：改任何遊戲檔案時，`game-rules.js` 的 `VERSION`、`game-net.js` 的 `VERSION`、`game-ai.js` 的 `VERSION`、`game-fx.js` 的 `VERSION`、`games-ui.js` 的 `UI_VERSION`、`games.html` 的 `window.GAME_BUILD` 六個要改成同一個新值（再加 sw.js 版本號）。頁面發現腳本版本不一致會自動清快取重載；連線時雙方版本不同會顯示「更新」按鈕
- 動畫與音效（2026-12，第一層：純程式、手繪風、不用 Higgsfield 素材）：`assets/game-fx.js`（`window.HLGameFX`：FLIP 移動、粒子、墨圈、手繪墨線、紙片彩帶、數字跳動；`sfx` 用 Web Audio 即時合成，不需要音檔，開關存 `localStorage['hl-game-sound']`，房間列有 🔊 按鈕）。`games-ui.js` 的 `render()` 重畫前 `FX.snapshot()`、重畫後跟上一個 state 比較 `playFx(prev, s)`：兩支手機各自播，**不改連線格式**；第一次畫或重新整理不重播。棋子要能滑動就要有穩定的 `data-fxk`（圍牆地盤用棋子索引、排卡王棋用 `pieces[].id`，`Cards.startPieces` 有給 id）；棋盤一律用 `setHTML`（內容沒變就不重畫，才不會打斷動畫）。押注五子開獎一格一格落下（`REVEAL_LEAD`／`REVEAL_STEP`，重畫時用負的 animation-delay 接續），電腦等開獎動畫播完才出手；最後一步的動畫播完才跳結果（`ui.holdUntil`）。`prefers-reduced-motion` 時只淡入
- 角色頭像與互傳表情（2026-12，第二層）：`assets/game-avatars/{happy,lucky,robot}.webp`，每張 5 格橫排 sprite（192px，依序 wait／think／smug／sad／win，`background-size: 500%`、`background-position: i*25%`）。**H＝Happy（女生：黑長直髮齊瀏海、黑帽米白帽簷、黑墨鏡、米白外套）、L＝Lucky（男生：深棕亂髮、金框粉色鏡片眼鏡、藍 T 印小狗）**，電腦＝米白小機器人；圖由 Higgsfield 依 app 圖示的「文字描述」生成（**沒有上傳圖示**，使用者要求），帽子不放品牌字。`avatarOf(side)` 依玩家名稱 H/L、`id === 'cpu'` 決定角色；`moodOf()`：暫時表情（`ui.mood`，事件或互傳）＞結束時勝者 win／敗者 sad＞輪到誰誰 think＞其他 wait；`moodFx()` 在吃子、拆牆、圈地 3 格以上、一回合拿下 3 格時換 smug／sad。名牌頭像、結果卡（`#rAvs`）、等待畫面（`#waitAv`）都有。互傳表情：點自己的頭像（有 💬）選 5 種之一，`conn.emote(e)` 走同一個 broadcast 頻道（`kind: 'emote'`，**不進 state、不寫資料表**），對方收到 `onEmote` 在名牌下跳大頭像＋一句話（等你喔／嗯…／哼哼／嗚嗚／耶！），1.5 秒限一次；跟電腦玩時電腦會回一個表情（`EMOTE_REPLY`）
- sw.js 對 script／style 用網路優先（2026-12 起），避免兩支手機跑不同版本的程式

## Service worker 注意
- `sw.js` 只在 HTML 沒有 `<script ... mobile-enhancements.js>` 標籤時才注入底部 tab／更新提示；註解裡提到檔名不影響（2026-11 修正前，index.html 的一段註解會讓注入被跳過）
