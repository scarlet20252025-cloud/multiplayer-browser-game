# PvZ2 Gardendless 接入肥鱼乐园大厅：系统设计报告

- 日期 2026-12-18；只读研究（业务代码未改）。工作目录 `E:\肥鱼不乐园\Codex111\Multiplegame`。
- 事实来源：`server/game-adapter.mjs`、`server/game-catalog.mjs`、`server/room-lobby.mjs`、`server/pvz-match.mjs`、`scripts/html5-research-host.mjs`、`scripts/start-game-lobby.mjs`、`public/lobby/lobby.mjs`、`adapters/pvz-coop/*`、`local/pvz-deploy/*.ps1`、`local/pvz2-gardendless/{recon,engine,logs}`。行号以当前 HEAD 为准。
- Gardendless 基线：version 0.16.31（`recon/index.html`）；Cocos Creator 3.8.4（`recon/settings.json`）；`importBase:import`/`nativeBase:native`；启动场景 `assets/scene/preSplashScene`；入口流程 `index.html → game-audio.js → resource-codec-avif-support.js → System.import('./index.js') → application.js(start)`。
- 联机现状：`engine/`、`recon/modules/` 未发现 WebSocket/socket.io/PeerJS/WebRTC 代码（`PvPScene.js` 仅 531B 占位）；当前是纯单机，双人合作需要新增页面适配层 + 同步层。
- 镜像现状：`recon/index.html` 来自 `play.pvzge.com`，含 `<base href="/releases/c7d373c6251e64283281b7f23548cedf3597badf/">`、Cloudflare 注入的 `type="<hash>-text/javascript"` 与 rocket-loader/challenge 脚本、按 `play.pvzge.com` 域名条件加载的 GA/AdSense；第三方请求多（recon-net.jsonl 只到 splash，尚未镜像完资源）。
- 同目录其它子代理正在做引擎/网络侦察（`local/pvz2-gardendless/{analysis,tools,logs}`）；本报告只覆盖平台接入。

## 0. 推荐方案（TL;DR）

1. **新增专用 runtime `pvz2-gardendless` + 同名 adapter**，不复用 `html5-external`（该路径要求外部 Colyseus 式服务：`/health`、`probeExternalRoom`、`roomCode`、`?tank=create&code=&ws=` 入口、4 项必填 capability；Gardendless 没有外部服务，且只需求双人合作）。
2. **中继**：复制 `server/pvz-match.mjs` 为 `server/pvz2-match.mjs`（两席 WS 中继；`peer-joined`/`peer-left`/`session-closed` 控制帧；心跳、限流、重连清旧帧）。在 `server/room-lobby.mjs` L369-418 的 pvz 分支加入 `pvz2` 选择。**完全复用** `matchTokens`/`matchSeats`/`tokenInFragment`/`upgradeMatch` 的票据与席位语义。
3. **页面**：私有包内加薄适配层 `pvz2-net.js`（+ 小 HUD）。读 `?room=&game=&level=&seat=&names=` 与 `#token=`，从 `location` 推导 `ws(s)://<host>/pvz2-gardendless?token=…`；不传画面，只传结构化事件/快照（host-authoritative，与 pvz-coop 同架构）。
4. **必须改的现有文件（6）**：`server/game-adapter.mjs`、`server/game-catalog.mjs`、`server/room-lobby.mjs`、`scripts/start-game-lobby.mjs`、`scripts/html5-research-host.mjs`、`public/lobby/lobby.mjs`。
5. **新增文件（10）**：`adapters/pvz2-gardendless/protocol.mjs`、`adapters/pvz2-gardendless/web/levels.json`、`adapters/pvz2-gardendless/web/pvz2-net.js`、`config/games/pvz2-gardendless.json`、`server/pvz2-match.mjs`、`scripts/provision-pvz2-gardendless.mjs`、`scripts/verify-pvz2-gardendless-room.mjs`、`tests/pvz2-match.test.mjs`、`public/lobby/art/covers/pvz2-gardendless.webp`（资源）、`local/pvz-deploy/{pvz2-candidate.ps1,register-pvz2-candidate.ps1,refresh-pvz2.ps1,switch-pvz2.ps1}`。

## 1. 最小接入路径与逐文件改动

### 1.1 为什么是专用 runtime

- `RUNTIME_POLICY`（`server/game-adapter.mjs` L36-111）以 runtime 为唯一事实来源，校验 `online`、`capabilities`、adapter 配对、seats。`html5-external`（L48-53）要求 `authority/levelVote/restartVote/returnVote` 全为 true，且 `startExternalTicket`（`server/room-lobby.mjs` L312-351）必须 `externalGameServers[game.id]` 可达、可 `probeExternalRoom`，`externalEntryPaths`（L296-305）生成 `?tank=create&code=&ws=` 的两人不同入口；这些都不适用于纯静态 Gardendless。
- 参考 `pvz-coop` 的成熟形态：runtime 名称同时用作 adapter 名（`PVZ_RUNTIME='pvz-coop'`，`adapters/pvz-coop/protocol.mjs` L4-9）。Gardendless 新 runtime 同步定义 `PVZ2_RUNTIME='pvz2-gardendless'`、`PVZ2_SOCKET='/pvz2-gardendless'`、`PVZ2_PROTOCOL=1`、`PVZ2_SEATS=2`。
- 不选 `browser-lockstep` / `server/lockstep-match.mjs`：该 runtime 的 manifest 强制 `package.bridge`（本地 .mjs 桥接）与 `tickRate`，并要求可确定性的完整模拟/状态导出；Gardendless 没有桥接（Cocos 启动链），阶段 0 也未证明确定性，不能直接声明 lockstep。
- `RUNTIME_POLICY[PVZ2_RUNTIME]`：`{label:'植物大战僵尸2 Gardendless / 双人合作', online:true, requiredCapabilities:['authority','levelVote'], optionalCapabilities:['restartVote','returnVote']}`（与 pvz-coop L70-74 一致；capabilities 是声明，当前只声明 `authority`+`levelVote`，大厅选关/确认流程真实存在）。

### 1.2 改动表（当前行号）

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `adapters/pvz2-gardendless/protocol.mjs`（新） | — | 导出 `PVZ2_RUNTIME/PVZ2_SOCKET/PVZ2_PROTOCOL/PVZ2_SEATS` 等；与 pvz-coop 的 protocol.mjs 同形 |
| `server/game-adapter.mjs` | L15 import；L26-29 `SUPPORTED_ADAPTERS`；L36-111 `RUNTIME_POLICY`；L279-282 附近 | import `PVZ2_RUNTIME`；加入 `SUPPORTED_ADAPTERS`；新增 `[PVZ2_RUNTIME]` policy；新增配对校验：`(runtime===PVZ2_RUNTIME)!==(adapter===PVZ2_RUNTIME)` 报错、`runtime===PVZ2_RUNTIME` 时 `seats===2 && minSeats===2`（照抄 pvz-coop L279-282）。`packageOf`（L195-225）无需特殊分支，`levels` 必填、`manifestToCatalogDefinition`（L391-419）自动透传 runtime/adapter |
| `server/game-catalog.mjs` | L9 import；L79-85 `isStaticGame`；L86-88 `serveRoot`；L102-103 | import `PVZ2_RUNTIME`；`isStaticGame` 加 `isPvz2`；`serveRoot` 继续取 `extraRoots[id]`；`levels.json` 走 `flashLevels` 读入（需 ≥1 条）；`external` 字段仍只给 html5-external |
| `scripts/start-game-lobby.mjs` | L13 import；L61 `extraRoots` | import `PVZ2_RUNTIME`；把 `PVZ2_RUNTIME` 加入 `[LOCKSTEP_RUNTIME,TYPING_RUNTIME,PVZ_RUNTIME]` 这行，使 `extraRoots['pvz2-gardendless']=flashRoot`（`--shanyi-root`，部署值 `D:\GameLobby\assets\private-games`） |
| `server/room-lobby.mjs` | L29-30 import；L262；L369-418；L407；L892-899；L909；L940 | ① import `PVZ2_RUNTIME,PVZ2_SOCKET` 与 `createPvz2Match`；② `sessionPayload` L262 条件加入 `PVZ2_RUNTIME` 使 `tokenInFragment:true`（否则前端把 `ws=`/`token=` 放 query）；③ `startSession` L369 数组加 `PVZ2_RUNTIME`，L373 加 `pvz2` 标志；④ L379 `matchPath` 加 `pvz2?PVZ2_SOCKET:…`；⑤ L380 `createMatch` 加 `pvz2?createPvz2Match:…`；⑥ createMatch 参数（L385-405）传入 `levelId, playerCount, playerNames, onEnd`（与 pvz 相同）；⑦ L407 `wsUrl` 条件加 `pvz2`（走 `viewerSocketOrigin+ticket.matchPath`）；⑧ `upgradeMatch` L892-899 不改（按 `matchTokens.indexOf(token)` 找席位）；⑨ `handleArenaViewerUpgrade` L909 白名单、`server.on('upgrade')` L940 白名单加入 `PVZ2_SOCKET`；`startConfirmedSession`（L629-635）通用，不改 |
| `scripts/html5-research-host.mjs` | L17-21 import；L33-34 `LOBBY_COVERS`；L56-65 `TYPES`；L652 分派；L904-923 entry；L925-974 externalPrefixes；L1052 upgrade 白名单 | ① import `PVZ2_RUNTIME,PVZ2_SOCKET`；② `LOBBY_COVERS` 加 `'pvz2-gardendless'`；③ `TYPES` 扩充 MIME（见 §5.2）；④ multi 分派 L652 列表加入 `PVZ2_RUNTIME`（**否则走 `ensureGame`，启动抛 `HTML5_ENTRY_INVALID`**）；⑤ entry 分支加 `cache-control:no-cache`（可加 gzip，见 §5.3）；⑥ `externalPrefixes` 循环为 `PVZ2_RUNTIME` 加 MIME/缓存头/条件 gzip 特判（或单独 `servePvz2Static`，见 §5.4）；⑦ L1052 upgrade 白名单加入 `PVZ2_SOCKET` |
| `public/lobby/lobby.mjs` | L87-110 `GAME_STYLE`；L47-50；L1062-1063；L1371-1411 | ① `GAME_STYLE` 加 `'pvz2-gardendless':{emoji:'🧟',color:'#5a7d2a',cover:'pvz2-gardendless'}`；② `cooperativeLevelName`（L50）对 `pvz2-gardendless` 返回“原版冒险”（否则显示“第 0 关”）；③ L1062/L1063 的 `pvz-coop` 条件加 `pvz2-gardendless`（标签“原版冒险”/“双人合作”）；④ `navigateToGame` L1371-1411 **不改**，`tokenInFragment` 路径已支持；`matchEntries`（L60-65）不需要加 |
| `adapters/pvz2-gardendless/web/pvz2-net.js`（新） | — | 页面适配层：读 `?room=&game=&level=&seat=&names=` 和 `#token=`；连同源 `/pvz2-gardendless`；处理 `peer-joined/peer-left/session-closed`；主机权威同步（阶段 2）与小 HUD（房间名/昵称/连接状态/返回房间）；暴露 `window.__pvz2Debug` 供验收 |
| `public/lobby/lobby.css` | L331 `.card-art`、L468 `.room-banner-art` | 无需改：封面按 640×360（16:9）webp、`object-fit:cover` 裁切；卡片颜色由 `--game-color`（GAME_STYLE.color）驱动 |
| `config/games/pvz2-gardendless.json`（新） | — | 见 §4.1 |
| `public/lobby/art/covers/pvz2-gardendless.webp`（新） | — | 640×360 webp（与 `pvz-coop.webp` 相同规格）；`lobby.css` L331 `.card-art` 已 object-fit:cover |
| `server/pvz2-match.mjs`（新） | — | 见 §3 |
| `adapters/pvz2-gardendless/web/levels.json`（新） | — | `{"levels":[{"id":0,"title":"原版冒险","type":"coop"}]}`（同 `adapters/pvz-coop/web/levels.json`） |
| `scripts/provision-pvz2-gardendless.mjs`（新） | — | 见 §6.2 |

## 2. 页面 URL、票据与 WS 地址

- 大厅进入：服务端 `sessionPayload`（`server/room-lobby.mjs` L241-266）对 pvz 类返回 `{wsUrl, token:matchTokens[matchSeat], gameId, levelId, entryPath, roomName, seat:matchSeat, tokenInFragment:true}`；`entryPath` 是 `game.entryPath`（`/pvz2-gardendless/index.html`），由 `game-catalog.mjs` L107 生成。
- 前端 `navigateToGame`（`public/lobby/lobby.mjs` L1389-1410）：`privateTicket = session.lockstep || session.tokenInFragment`；为真时 **不**把 `ws`/`token` 放 query，最终跳转：
  `/pvz2-gardendless/index.html?room=<房名>&game=pvz2-gardendless&level=0&seat=<0|1>&names=<A%7CB>#token=<48hex>`（`names` 来自 `seatEntries().map(name)`，`seat` 来自 `session.seat`）。`?` 后的 `entryPath` 自带 query 时用 `existing` 续接（L1392-1393）。
- 票据：`matchTokens` 在 `startSession` L377 生成（`randomBytes(24).toString('hex')`，每席位一枚），`matchSeats=participants.map(m=>m.seat)`；`upgradeMatch`（L892-899）用 `?token=` 在 `ticket.matchTokens` 里 `indexOf` 找席位，调 `ticket.match.canAttach(seat)` 后 `attach(ws,seat)`；token 不进 cookie/localStorage 由服务端管理，只放 fragment；不得把 token 发第三方或写入 `Referer`。
- **WS 地址**：页面从同源推导，`ws(s)://<location.host>/pvz2-gardendless?token=<fragment token>`（pvz-coop 已验证同一路径：`adapters/pvz-coop/README.md` L57、L84；`pvz2-net.js` 页面把 `#token` 读出后转成 query 给 WS）。`session.wsUrl` 仍由服务端提供（在 L407 条件中加入 `pvz2` → `viewerSocketOrigin + /pvz2-gardendless`），页面可不读；不要由页面写死 `ws=`；如未来要跨源，在页面读 `ws=` query 或服务端注入配置（需改 `navigateToGame` 的非 privateTicket 分支），当前推荐同源。
- 大厅页的 `__LOBBY_CONFIG__` 由 `html5-research-host.mjs` 的 `lobbyPage`（L333-352）与 `requestClientConfig`（L695-703）按请求 Host 注入（`wsUrl`/`viewerOrigin`/`availableCovers`/`primaryWsUrl`）；游戏页不经过这段注入，所以 `pvz2-net.js` 用同源 `location` 推导最稳，不要依赖大厅配置。
- 同源代理/公网：`viewerOrigin`（`start-game-lobby` 的 `--lan-viewer-origin`/`--wan-viewer-origin`/`--public-viewer-port`）决定 `wsUrl`；`html5-research-host` L1052 把 `PVZ2_SOCKET` 升级转给 `lobby.handleArenaViewerUpgrade`（`start-game-lobby` L108 传入）→ `upgradeMatch`。lobby 侧校验 `hostOkay`（Host=displayHost/127.0.0.1/localhost 且端口=displayPort，L928-930）与 `viewerOrigins.includes(origin)`（L941）——反代/FRP 必须保留 Host 与 Origin，不能改成回环；参考 pvz-coop 公网 `http://39.108.93.52:10011/` 同源方式。
- 会话生命周期：pvz2 ticket 与 pvz 一样只挂 `ticket.match`、**不设** `ticket.authority`，因此 `checkSession`（L563-606）因 `!authority` 直接返回，不会因大厅 WS 断开而 5/15 秒误杀；会话由中继的 `EMPTY_END_MS=60_000`（两席都无 WS 才 `end('PLAYERS_LEFT')`）和 `onEnd→endSession` 收尾。游戏页刷新用同一 `#token` 重连即可；大厅页刷新不会自动补发 `session-start`（`join-active` L1109-1118 只放行 bvn/brawl/arena，`attach` 的补发 L969-971 只针对 bomb-it）——沿用 pvz-coop 现状。

## 3. 对局中继 `server/pvz2-match.mjs`

- **直接复制 `server/pvz-match.mjs`**（209 行）并改名：`createPvz2Match({levelId, playerNames, onEnd})`，常量沿用 `MAX_MESSAGE_BYTES=256*1024`、`MAX_PENDING_BYTES=512*1024`、`RATE_MESSAGES=900/s`、`RATE_BYTES=6MB/s`、`EMPTY_END_MS=60_000`、`HEARTBEAT_MS=10_000`。接口保持 `{canAttach(seat), attach(ws,seat), close(), inspect()}`（room-lobby 与 `upgradeMatch` 依赖）。
- **必要差异**：原 `pvz-match` 的 `ws.on('message')` 中 `if(!isBinary)return;`（L164）会丢弃文本帧；Gardendless 适配层若用 JSON 文本帧（Cocos 侧最容易落地），必须改为文本/二进制都转发：文本帧做 `size<=MAX_MESSAGE_BYTES` 与可选 `JSON.parse` 合法性校验（失败 `ws.close(1008,…)`），二进制按原逻辑；若用二进制协议（推荐 ArrayBuffer/MessagePack），保持原文。Gardendless 的块级状态快照若 >256KB，调大上限并同步 `RATE_BYTES`（不要无限放大，按实测）。
- **复用语义**（`pvz-match.mjs`）：未配对时每个席位最多缓冲 `MAX_PENDING_BYTES`，两席都 OPEN 时先发 `peer-joined` 再 flush（L89-99）；同席位重连替换旧 socket、通知对面 `peer-left`、清空对面 pending，避免旧局 tick 重放（L127-157）；应用层心跳 ping/pong，10 秒无 pong `terminate`（L50-69）；`end(reason)` 广播 `session-closed` 后 close 并 `onEnd(reason)`（L112-126）。
- **token/席位语义**：不用改。`matchTokens` 的 24 字节 hex 由 lobby 管；`upgradeMatch` 用 `ticket.matchPath===PVZ2_SOCKET` + token 匹配；`attach(ws,seat)` 的 seat 由 token 推导，客户端不能自报席位。
- **同步逻辑归属**：不要在 Node 里再写一个解析 Cocos 状态的模块；同步层（主机权威的语义事件/周期快照、客机应用、意图校验）放页面 `pvz2-net.js`（主机浏览器已有完整游戏状态），`pvz2-match.mjs` 只做两席之间的结构化帧转发与连接管理；这样也避免 Node 需要加载 Cocos/私有资源。
- **服务器是否解析游戏消息**：不解析（同 pvz）。校验（序号、席位归属、状态合法）放主机浏览器（host-authoritative）；server 只做大小/速率/配对/心跳/背压。确需消息白名单时可选加 JSON 顶层 type 校验，不要把游戏规则放到 server。
- **同步层**（页面 `pvz2-net.js`，需引擎知识）：主机（seat 0）跑完整 Cocos 游戏并权威；客机（seat 1）发意图/收快照或事件。候选 hook：`lawn.js`（种植/铲除/收阳光）、`SeedChooser.js`/`Cards.js`/`CardDeck.js`（选卡与冷却）、`levelController.js`（231KB，关卡/波次/僵尸/结束）、`CharacterManager.js`/`PlayerProperties.js`（实体属性）。**具体可 hook 的符号需阶段 0/2 的引擎分析给出**；不要假设能直接拦截语义操作。不传画面/截图/视频。

## 4. 大厅卡片、manifest 与 levels

### 4.1 manifest（`config/games/pvz2-gardendless.json`）

```json
{
  "schemaVersion": 1,
  "id": "pvz2-gardendless",
  "title": "植物大战僵尸2 Gardendless",
  "subtitle": "原版素材·双人合作（房主权威中继）",
  "runtime": "pvz2-gardendless",
  "adapter": "pvz2-gardendless",
  "online": true,
  "listed": true,
  "order": 27,
  "seats": 2,
  "minSeats": 2,
  "capabilities": {"authority": true, "levelVote": true},
  "package": {
    "dir": "pvz2-gardendless",
    "entry": "index.html",
    "levels": "levels.json",
    "templeId": "pvz2-gardendless",
    "storagePrefix": "pvz2-gardendless"
  },
  "notes": "PvZ2 Gardendless 0.16.31 静态 Cocos 构建；双端完整游戏由页面适配层同步，中继只转发结构化帧；素材放私有包。"
}
```

- 校验：`online` 必须等于 runtime policy 的 online；`capabilities` 只能含 policy 允许项；`package.dir` 必须与 `assets/private-games/<dir>` 一致；`levels` 必填且 `levels.json` 至少 1 条（`game-catalog.mjs` L102-103，缺则 `GAME_LEVELS_MISSING`）。
- 卡片：`public/lobby/lobby.mjs` 的 `GAME_STYLE`（L87-110）按 id 给 emoji/color/cover；`coverImage`（L115-122）读 `/__lobby__/art/covers/<cover>.webp`，且 `availableCovers` 来自 `scripts/html5-research-host.mjs` L474-480（只对 `LOBBY_COVERS` 里的 id 逐个 `lstat`），`LOBBY_ART`（L35-44）自动包含 `art/covers/<id>.webp`——所以封面 id 必须同时加入 `LOBBY_COVERS`（L33-34）且文件存在，否则卡片无图。推荐 640×360 webp（与 `pvz-coop.webp` 同规格）；CSS 无按 id 的特判（`.card-art` L331、`.room-banner-art` L468 均为 cover 裁剪）。
- 卡片渲染在 `catalogHtml`（L358-370 附近，`listed!==false` 才出现）；`room-play` 用 `game.levels`（L1054-1064）、`cooperativeLevelName` 显示名。
- `levels.json`：Gardendless 的关卡/世界地图/存档由游戏内部管理，**大厅只需要一个「原版冒险」入口**（`id:0`，与 pvz-coop 相同）；不需要每个关卡一个条目。若以后要大厅直接进入特定模式，再扩展 `levels.json` 与页面 `?level=` 路由（不是本期范围）。

## 5. 静态托管

- 入口链路：`ensureExternalGame`（`scripts/html5-research-host.mjs` L572-601）用 `game.serveRoot` + `game.dir` 组装：只读一次 `entry`（`/pvz2-gardendless/index.html`）验证存在，然后 `externalGames/externalEntries/externalPrefixes.set('/pvz2-gardendless/', info)`；`game.serveRoot` 来自 `game-catalog.mjs` L86-88 的 `extraRoots[id]`。**不会递归扫描目录**，千级资产不拖慢启动；`externalPrefixes` 的静态循环（L925-974）逐请求 `readContainedFile`（L89-115：逐段 `lstat` + `realpath` + 整文件 `readFile`）。目录名 `pvz2-gardendless` 同时是 URL 前缀。
- 存放路径：`assets/private-games/pvz2-gardendless/`（仓库内 `local/private-games/pvz2-gardendless`；部署 `D:\GameLobby\assets\private-games\pvz2-gardendless`），`--shanyi-root` 指向 `...\assets\private-games`。注意 `readContainedFile` 拒绝任何符号链接（含 root）——部署目录必须是真实目录，不能是 junction/symlink。
- MIME：`TYPES`（L56-65）已有 `.html/.js/.json/.css/.wasm/.png/.jpg/.webp/.svg/.mp3/.ogg/.wav/.m4a/.aac/.ttf/.woff/.woff2/.xml` 等，但 **缺** `.ccon`、`.cconb`、`.bin`、`.zip`（`.cconb.zip` 的 `path.extname` 是 `.zip`）、`.avif`、`.mp4`、`.webm`、`.ico`、`.webmanifest` 等；缺则 L935 `if(!type) 404`。建议加：`'.ccon':'application/octet-stream'`、`'.cconb':'application/octet-stream'`、`'.bin':'application/octet-stream'`、`'.zip':'application/zip'`、`'.avif':'image/avif'`、`'.mp4':'video/mp4'`、`'.webm':'video/webm'`。以阶段 0 抓包清单的扩展名为准。
- 缓存：`reply`（L744-747）默认 `cache-control:no-store`，externalPrefixes 循环默认**不加**缓存头，只有 pvz 有特判（L943-944）→ Gardendless 千级资源会每次重下。必须为 PVZ2 覆盖：带内容 hash 的 Cocos 资源（`assets/<bundle>/import/…`、`native/…`、`src/chunks/bundle.js` 等）用 `public, max-age=31536000, immutable`；入口 `index.html`、`settings.json`、`config.json`、`application.js`、`src/system.bundle.js`、`src/polyfills.bundle.js` 等用 `no-cache`；不要用 `no-store`。
- gzip：参考 pvz 的 `gzipPvzAsset`（L729-742，`compressedPvzAssets` Map 缓存，pvz 规则 L945-957）只对文本/大资源启用（`.js/.json/.ccon/.html/.css/.xml/.wasm`），已压缩的 `.cconb/.bin/.png/.webp/.mp3/.m4a` 不 gzip；不要无上限缓存千级压缩副本（会常驻几十~几百 MB），用 LRU（pvz 的 `compressedPvzAssets` 上限 16 个文件 L735，`compressedRuntimes` 上限 8 L965；千级文件要按总字节设上限）或构建时预生成 `.gz` 随包发布。`x-uncompressed-length` 只有 pvz shell 用，Gardendless 不需要。
- 大文件/流式：`readContainedFile` 每次整文件进内存，并发大资源（几十 MB 的 `.cconb`/`.pak`/音频）会放大 RSS 与延迟；建议为 PVZ2 单独写静态分支（`servePvz2Static`，仍走 `readContainedFile` 的路径安全逻辑但用 `createReadStream` + `Content-Length`，保留 symlink 防护），或在 `externalPrefixes` 循环里对 PVZ2 加 `fs.createReadStream` 分支。首期可先小文件整读 + 仅大文件流式。
- `relativePath`（L71-78）拒绝 `%`、`:`、`?`、`#`、空段、以 `.` 开头段；`server` 的请求路径还会先 `decodeURIComponent` 再交给它（L762-766）。Cocos 3.8 的压缩 uuid 若含 `+`/`/` 以及 URL 编码字符，需阶段 0 用真实抓包清单 dry-run 一遍；被拒字符要在镜像打包时改名/改写或放宽路径白名单（不要直接关掉防护）。`externalPrefixes` 循环用 `rest`（去掉目录前缀）保证首段非空；但 `rest` 内若出现 `//`、`./` 段或 URL 编码后的 `%` 仍会被 `relativePath` 拒绝（L762-766 先 decodeURIComponent 再判断），镜像路径需实测。
- 是否单独路由：**不需要 `/__pvz2__/`**；封面继续走 `/__lobby__/art/covers/<id>.webp`（`LOBBY_ART` 白名单）；`pvz2-net.js` 放私有包内随包版本化（比 app 内 `/__pvz2__/` 少一个版本错配点）。若需跨包共享脚本或注入，可参考 `/__lockstep__/`、`/__ruffle__/` 的 `Set` 白名单写 special route（`html5-research-host` L861-880 的写法），但当前不是必需。
- 镜像清洗（阶段 0，必须）：把 `recon/index.html` 的 `<base href="/releases/<hash>/">` 改为 `<base href="/pvz2-gardendless/">`（或删 base 并确认相对路径）；删除/替换 Cloudflare 注入（`type="<hash>-text/javascript"`→`text/javascript`、`/cdn-cgi/` rocket-loader/challenge 脚本、`speculation`）、GA/AdSense（虽然 `isGitHubPages` 只匹配 `play.pvzge.com`，自托管域名不会走，但应删除或置 false）；确认 `app-info.json` 存在（`game-platform.js` L59 用 `document.baseURI` fetch）；`game-github-window.js` 访问 `https://levels.pvzge.com/api/github-levels`、`game-platform.js` L106 访问 `https://pvzge.com/jsons/gameinfo.json`（仅检查更新）、`game-github-levels.js` 用 IndexedDB——离线环境需要屏蔽/超时/隐藏入口，否则用户点“检查更新/创意工坊关卡”会挂 6 秒或失败。

## 6. 验收与发布

### 6.1 `scripts/verify-pvz2-gardendless-room.mjs`（参考 `scripts/verify-pvz-coop-room.mjs`）

- 启动：无 `--origin` 时 `startGameLobby({root: privateRoot, shanyiRoot: privateRoot, manifestsDir: path.join(REPO,'config','games'), roomsFile: temp, viewerPort: port, lobbyPort: port+1})`（verify-pvz L140-147）；`--origin` 用现网 `targetUrl`（L144-146、L505-520 写证据）。两浏览器 `chromium.launch({channel:'msedge', headless:!headed, args:[…'--no-proxy-server','--disable-background-timer-throttling',…]})`（L151-158）。
- 应断言（对照 verify-pvz-coop 的层次）：① 大厅封面 `img.card-art[src*="pvz2-gardendless"]` 加载（L191）；② 建房→客机加房（L202-214）；③ 选关/确认（原版冒险）→ 两端跳转；④ 跳转后的 URL 含 `room/game/level=0/seat/names` 且 `#token` 非空、与 `session.token` 一致（可直接断言 `location.hash` 与 `location.search`；参考 pvz 的 `expectedGameName` L33-40 从 `names=` 取本席位名）；⑤ 两端 WS 已连 `/pvz2-gardendless`：服务端日志/页面导出（如 `window.__pvz2Net.state`）出现 `peer-joined`、握手成功；⑥ 加载完成：Cocos 场景从 preSplash 到主菜单/可玩画面（`window.cc?.director?.getScene()?.name` 或适配层 `window.__pvz2Debug.ready`；pvz 用 `pvzDebug*` 调试导出，L41-115）；⑦ 页面无 404/console error/pageerror；⑧ 中文昵称（`HOST_NAME/GUEST_NAME`，L31-32、L321-327）在页面/HUD 正确显示（`names[seat]` 截 12 字符前先取）；⑨ 双人语义：房主操作→客机可见、客机意图→主机应用（按阶段 2 定义的同步操作，参考 pvz 的种植/阳光断言 L391-450）；⑩ 断线/重连：对客机 CDP offline → 主机进入等待/冻结（pvz L471-492）；恢复后 `peer-joined` 重现、状态一致（pvz L495-512）；⑪ 返回房间按钮回 `/?room=<房名>`（pvz L516-525）；⑫ 结束时 `errors` 为空（pvz L530）。
- 关键差别：Gardendless 原站无平台注入的聊天/玩家面板/返回按钮（`ensureExternalGame` 只做静态托管，不注入侧栏，见 L567-568、L902-903），这些 UI 与调试钩子需要 `pvz2-net.js`/HUD 自己提供；验收脚本应断言它们存在，不能照搬 `#return-lobby-btn` 等 pvz-coop shell 选择器。

### 6.2 发布脚本复用（`local/pvz-deploy`）

- 复用模式：`pvz1g-candidate.ps1`（`D:\GameLobby\releases\<stamp>\app`，`scripts/start-game-lobby.mjs`，`--root …\assets\games --shanyi-root …\assets\private-games --ruffle-dir …\assets\ruffle-nightly --lan-viewer-origin/--wan-viewer-origin http://127.0.0.1:19787 --viewer-port 19787 --lobby-port 19788 --public-host 127.0.0.1 --rooms-file …\data\rooms-pvz2-candidate.json`）；`register-pvz1g.ps1`（`Register-ScheduledTask … -UserId SYSTEM -LogonType ServiceAccount -RunLevel Highest`，任务名 `GameLobby-Pvz2Candidate`）；`refresh-pvz1g.ps1`（overlay zip 解到 `releases\<stamp>\app`；`pvz2-gardendless-package.zip` 解到 `assets\private-games\pvz2-gardendless`；核对 `build-manifest.json.fileCount` = 实际文件数-1）；`rollback-pvz.ps1`（改 `current-release.txt`，重启 `GameLobby-Lan`/`GameLobby-Public`）；`Run-GameLobbyWorker.ps1` 读 `current-release.txt` 的 release 目录启动。
- 需要新脚本：`pvz2-candidate.ps1`、`register-pvz2-candidate.ps1`、`refresh-pvz2.ps1`（复制并替换 release 名/包名/rooms 文件名/任务名）；正向切换脚本（修改 `current-release.txt` 后重启两个任务，照 `rollback-pvz.ps1` 的写法）；`expected-hashes.json` 如需记录新文件。
- 新游戏包：`scripts/provision-pvz2-gardendless.mjs` 照 `scripts/provision-pvz-coop.mjs`（L30-37 校验输入、L43-49 入口/封面、L56-79 分片/manifest、L108-111 `build-manifest.json` 的 `fileCount/bytes/files`）但：输入是清洗后的镜像目录（`local/pvz2-gardendless/mirror/`）而非 WASM build；把 `index.html`（改写 base/清理后）、`src/`、`assets/`、`cocos-js/`、`levels.json`、`cover.webp`、`pvz2-net.js` 拷进 `local/private-games/pvz2-gardendless/`；`build-manifest.json` 记录逐文件 sha256/bytes（千级文件 SHA 较慢，可按需只对关键文件哈希，但 `fileCount`/总字节要真实且与实际一致）；输出不能与源重叠；`rm+rename` 原子替换。发布 zip 只在 `incoming/` 上传，不入 git；千级文件解压建议 `tar.exe`/robocopy 而非 PowerShell `Expand-Archive`（慢）。

## 7. 分阶段实施清单

| 阶段 | 工作 | 改动文件 | 验收标准 |
| --- | --- | --- | --- |
| 0 研究/镜像 | 抓完整 Gardendless 0.16.31 资源（浏览器实际进到关卡；recon-net 目前只到 splash）；清洗 `index.html`；生成镜像清单；确认 `.cconb/.bin/.zip/.avif` 等实际扩展名与 URL 字符集；引擎分析确定同步 hook（与 `local/pvz2-gardendless/analysis/` 对齐） | 仅 `local/pvz2-gardendless/mirror/`、`mirror-manifest.json`、文档（不改业务代码） | 镜像无外网请求（全部同源 `/pvz2-gardendless/`，`requestfailed` 为空）；首屏→菜单→1-1 可玩、无 pageerror；文件数/字节数/最大文件有记录；所有 URL 通过 `relativePath()` dry-run（或列出需改名单） |
| 1 单机接入大厅 | 新 runtime/adapter/protocol/manifest/levels/封面；`game-adapter`、`game-catalog`、`start-game-lobby`、`html5-research-host` 分派+静态托管+MIME+缓存；`lobby.mjs` 样式/关卡名；`provision-pvz2-gardendless.mjs`；阶段 1 就加 `pvz2-match.mjs` 空壳中继与 `room-lobby` 分支（否则大厅 `startSession` 无处创建 match，`authorityFactory` 会失败），页面 `pvz2-net.js` 先只连 WS/握手/显示状态 | 6 个现有文件 + 新 protocol/levels/manifest/封面/match/provision/页面适配层 | `loadGameRegistry` 与 `node --test tests/game-adapter.test.mjs tests/game-probe.test.mjs tests/game-catalog-manifests.test.mjs` 通过；`/api/games` 出现；卡片与封面显示；大厅建房→加入→选“原版冒险”→确认→两端跳到 `/pvz2-gardendless/index.html?...&names=...#token=...`；Cocos 加载完成、无 404/异常；页面能连 `/pvz2-gardendless?token=` 并收到 `peer-joined`；单机可玩与存档（IndexedDB）可用 |
| 2 联机 | 实现 `pvz2-net.js` 同步层（host-authoritative 事件/快照、意图校验、重连/刷新恢复、失焦清理、后台降频提示）；host/guest 语义、开始/结算/回房；中继文本/二进制帧与限额；`verify-pvz2-gardendless-room.mjs` 与 `tests/pvz2-match.test.mjs` | `server/pvz2-match.mjs`（若阶段 1 未完成）、`adapters/pvz2-gardendless/web/pvz2-net.js`、`scripts/verify-pvz2-gardendless-room.mjs`、`tests/pvz2-match.test.mjs`、必要时引擎补丁/build（若 hook 不可行） | 中继单测：配对/文本+二进制转发/重连不重放/先到缓冲/心跳断开/限流关闭；双浏览器真实一局：握手、房主操作→客机可见、客机操作→主机生效、状态哈希/数量一致、断线等待+重连恢复、返回房间、`errors` 为空；不出现画面传输 |
| 3 公网验收/发布 | 公网跑 `verify-pvz2-gardendless-room.mjs --origin http://39.108.93.52:10011/`；缓存复测（二次进入不重下大资源）；发布 release overlay + 私有包 zip + 候选 19787；注册 `GameLobby-Pvz2Candidate`；切换 `current-release.txt` 并重启 `GameLobby-Lan`/`GameLobby-Public`；更新文档 | `local/pvz-deploy/{pvz2-candidate,register-pvz2-candidate,refresh-pvz2,switch-pvz2}.ps1`（新）；`docs/NETPLAY_DIRECTION.md`、`docs/GAME_ADAPTER_CONTRACT.md`、`README.md`、`expected-hashes.json`；`config/games/pvz2-gardendless.json` 进 overlay | 公网双浏览器完整一局 + 一次刷新 + 一次断线 + 再开；二次进入缓存命中；候选端口与生产切换均通过；回滚验证；`npm test` 全绿；镜像/包不入 git |

## 8. 风险与未决

- **最大未知**：Gardendless 无联网代码，`pvz2-net.js` 必须挂钩 Cocos 游戏内部（`levelController.js` 231KB、`lawn.js`、`SeedChooser.js` 等）。阶段 0 的引擎分析若不能给出稳定的语义操作/状态钩子，则“双人合作”只能退化为低粒度同步（或需要 fork 引擎重新构建），不能在未验证时声称已支持；这是阶段 2 的 gating。
- 镜像含版权素材（PvZ2 内容）与上游站点合规问题：仅放 `local/private-games` / `D:\GameLobby\assets\private-games`，不入 git；同 pvz-coop 的 LICENSE-NOTE 处理；发布包不要进公开仓库。
- 平台注入：Gardendless 走 `ensureExternalGame`，**没有** pvz-coop wasm shell 的“标准页面/玩家面板/聊天/返回房间”；若需要这些（验收与体验都要求），由 `pvz2-net.js`/HUD 或清洗后的 index.html 自己提供，不要指望 `authoredPage`。
- 目录/路径：私有包目录名、`package.dir`、URL 前缀必须同为 `pvz2-gardendless`；`readContainedFile` 拒绝符号链接与含 `%`/空段/点段的路径；Cocos 资源 URL 需实测。
- 浏览器缓存与压缩：不覆盖 `reply` 的 `no-store` 会导致每次重下千级资源；gzip 缓存无上限会撑爆 RSS。
- 端口/Host：公网 FRP/反代保留 Host 与 Origin，否则 lobby 的 `hostOkay`/`viewerOrigins` 403；候选 19787/19788 与生产 `10011/10012` 的 `--public-*` 参数不能混。
- 版本漂移：Gardendless 上游更新会改 `releases/<hash>/` 与资源配置；镜像固定 0.16.31 + `mirror-manifest.json`，`expected-hashes.json` 记录发布包。
