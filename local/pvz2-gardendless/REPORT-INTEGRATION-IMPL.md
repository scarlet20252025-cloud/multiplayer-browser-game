# PvZ2 Gardendless 接入肥鱼乐园：实施报告

- 日期：2026-12-18；工作目录 `E:\肥鱼不乐园\Codex111\Multiplegame`。
- 范围：平台接入（runtime/adapter、大厅、两席中继、静态托管、私有包组装、完整联机验收、部署脚本准备）。`coop.js` 的联机同步实现由 `coop-core` 负责（协议/缺口见 `REPORT-COOP.md`），本报告记录平台侧改动与双方联调结果。
- 结论：**平台接入完成并通过本地完整联机验收**。
  - 完整验收（`node scripts/verify-pvz2-gardendless-room.mjs --port 19653`，2026-12-18 **11:20**，coop.js 第四轮 **183,853 B / sha256 `89c52ecd…`**；coop-core 第四轮最终版（`verify-round4` 36/36 PASS），本条 11:20 的 verify PASS 即为最终版结果，`dev/verify-full.log`、`dev/pvz2-verify-result.json`，`ok:true`）：**PASS**。覆盖：封面/建房/加入/15 张中文关卡卡/URL 与 `#token`/同源 WS 配对与 `peer-joined`/`window.__coop.ready`（`mainScene`、`phase='menu'`）；**8b catalog 13/499**；**8c room-save**（`rooms.json blobs[roomKey]['pvz2-gardendless']` rev 1、`data` 23,040 B：`v:1/game/free/hostName/pp/room`；host+guest 均收到 `room-save`）；**8d0 主菜单同步**：**guest 真实点击 Play 被转发为 click intent、host 合成点击 → 两端进 `worldMapScene`**（`guestClickForwarded:true`）；**8d 原生进关**：host 点 Egypt1 节点 → 原生选卡 `[sunflower, peashooter, wallnut, potatomine, cabbagepult, bloomerang]`（guest 镜像同卡组）→ Let's Rock → 双端 `gameStarted`、guest `frozen=true`；**8e 存档递增**：rev 1→16、guest `appliedRev=16`；**9a** HUD 状态行 `联机正常 · 队友:豌豆射手 · 28ms` + 昵称行；**9a3** `conn.status='ok'`、rttMs 28/23、`#coop-status` 含「联机正常」；**9a2** round-4 探测（`#coop-status`、离线覆盖层按需创建、`state().conn/save/sceneSync/resync/chooser`、level panel 499 按钮）；9b 向日葵 id 6（sun 525/525）→ guest 镜像；9c guest `select`+`cell` 意图 → host 豌豆 id 7（sun 425/425）→ guest 镜像；9d basic 僵尸 id 8 → guest 镜像；**9d2 双向光标**：host 光标 → guest `remoteCursor(vis,name=向日葵队长,seat=0)`，guest 光标 → host `remoteCursor(vis,name=豌豆射手,seat=1)`；**9e 掉线检测**：CDP offline → host `paired=false/hostPaused=true/connStatus='waiting'`、`#coop-offline-overlay` 标题「队友已掉线，已暂停等待重连」、`gamedTime` 12.09→12.09 冻结；恢复后 host 解除暂停、conn ok、resync 计数增至 4/4、guest 快照恢复、镜像收敛 [6,7]；**9e2 看门狗**：销毁 guest 镜像植物节点 → 发 integrity intent → resync 4→5、toast「同步已修正 (#5)」、plants 恢复 [6,7]；**9f** 结算呈现（ended=win/胜利/overlay/返回按钮）；**9g host 页面刷新**：同 token 重连、读回 room-save（rev 20→reloaded 22/22）、coin 20000 保持、guest 跟随回 `mainScene`（`paired=true`、`ended=null`）；**10** 返回房间 `/?room=QA-pvz2-…`；最终 `errors=[]`、`consoleErrors=[]`、`badResponses=[]`（断线窗口 2 条音频网络错误归 `checks.reconnect.offlineConsoleErrors`）；assets host 538 / guest 538。另：独立 dev 检查 `local/pvz2-gardendless/dev/room-save-isolation.mjs` **PASS**（Room A rev 2 带 marker；新 Room B rev 1、`data.room=B`、无 A marker；`/api/rooms` 不含 blob）。
  - 平台 smoke（stub `coop.js`，不依赖 coop-core）：**PASS**，大厅→游戏页→WS 配对→Cocos `mainScene`→返回房间。
  - 静态托管契约检查（`local/pvz2-gardendless/dev/static-check.mjs`）：**PASS**（MIME/缓存/ETag 304/gzip/Range/HEAD/路径安全；第三轮新增 `levels-catalog.json` 13 世界/499 天 + `levels.json` 15 条的 200/no-cache/JSON 断言）。
  - 单测：`pvz2-match`（9）+ `pvz2-platform`（5）+ `game-adapter`（8）+ `game-catalog-manifests`（3）= **36 pass / 0 fail**；`python scripts/check_utf8.py` = **702 text files passed**。
  - 部署准备（仅本地文件，未执行）：`local/pvz-deploy/{pvz2-candidate,register-pvz2-candidate,stop-pvz2-candidate,stage-pvz2,refresh-pvz2,switch-pvz2,rollback-pvz2}.ps1`（UTF-8 BOM，PowerShell 语法解析通过；**候选/切换 release 名已更新为 `20261218-pvz2-e`**）；`local/pvz-deploy/build-overlay-pvz2.mjs` → `overlay5/`（**39 个文件，711,684 B**，含全部 21 个 `config/games/*.json`、room-lobby maxPayload 修复、room-registry、verify 第四轮适配、coop.js 183,853 B）+ `pvz2-overlay.zip`（**262,334 B，39 条目**）；`local/pvz2-gardendless/dev/build-package-zip.mjs --check-only` 通过（fileCount **8341** / bytes **520,677,826** / coop sha `89c52ecd…`；**私有包 zip 未打**）。
- `coop.js` 第四轮**最终版**（2026-12-18 11:17）：**183,853 B**，sha256 `89c52ecd9656b890e55d251666cc56a940bb94d394f6ca9d5ac59c8f8259442e`（`adapters/pvz2-gardendless/web/coop.js`、私有包、`overlay5/` 三处一致；coop-core 确认之后不再改）。coop-core 自测：`dev/verify-round4.mjs` **PASS 36/36（149.6s）**，全程 pageErrs=[]、真实 console error 0（仅离线窗口 6 条音频/网络错误归 noiseConsole）；相对 10:59 版（179,265 B）仅加引擎异步 teardown 守卫、`refreshSaveUi` 只写有效节点、guest `mainMenuReady`/离开 inGame 会话清理；协议/DOM/接口不变。旧 round1–3 契约脚本已归档到 `dev/legacy/`（原路径为转跑 round4 的包装器）。第三轮自测：coop-verify 62/62、verify-round3 19/19、verify-reconnect 13/13、verify-levels egypt2 14/14 + egypt3 14/14。
- **第三轮（大厅排序 / 15 关卡入口 / levels-catalog / coop 第三轮）**：21 个 `config/games/*.json` 的 `order` 重排为 1-4 神庙 / 5-6 闪翼 / 10-11 两个 PvZ 相邻（pvz-coop 10、pvz2-gardendless 11）/ 20-25 经典 Flash 连续 / 26 great-race 单独 / 27-28 bomb-it-7、bleach-vs-naruto（补 order）/ 31-32 羽毛球、僵尸危机 / 40 迷宫坦克 / 41 云台乱斗；hidden（shanyi-native 6、retro-dino-run 25、platform-brawl 41）保持 `listed:false`。`levels.json` 扩为 15 条；`server/game-catalog.mjs` 的 `flashLevels` 透传可选 `title`/`name`，`public/lobby/lobby.mjs` 优先 `game.levels[].title`；provision 生成 `levels-catalog.json`（13 世界/499 天）。coop-core 第三轮最终 `coop.js`（102,591 B / `2b66d151…`）已联调：平台 verify 新增 9a2 非阻塞探测（`lang=1`、`#coop-restart-btn`/`#coop-level-btn`、`#coop-level-panel` 499 按钮含 egypt1/pirate1/lostcity5、`#coop-cursor-layer`/remote cursor、`remoteCursor/switchLevel/restartLevel`）通过；coop-core 自测 62/62、19/19、13/13、14/14+14/14。实测 `loadGameManifests` 顺序、本地 `/api/games` 顺序（仅已装私包）、verify PASS、36 单测、UTF-8 702 文件、overlay 39 文件（zip 262,334 B）。详见 §8。
- **第四轮（房间存档服务端通道，host 权威）**：`server/pvz2-match.mjs` 新增 host `{t:'save', data, rev}` → 校验（仅 host、JSON 对象/字符串 ≤200KB、不转发原帧）→ `onSave(data)` 持久化 → 两席广播 `{type:'room-save', data, rev}`（host 确认 + guest 应用）；任何席位 attach/重连在 `peer-joined` 后立即补发当前 `room-save`（`loadSave()`）；错误回 `{type:'save-error', error}`（`host-only`/`save-invalid`/`save-too-large`/`persist-failed`）。`server/room-registry.mjs` 新增顶层 `blobs[roomKey][gameId] = {data, rev, updatedAt}` 与 `setRoomBlob/getRoomBlob/deleteRoomBlobs`（200KB 校验、rev +1、queue/rename 原子写、过期房间删除时清 blobs）；`saves()`/`publicRoom()`/`list()`/`/api/rooms`/`/api/games` 不含 blob。`server/room-lobby.mjs` 的 pvz2 分支传 `loadSave`/`onSave` 回调。测试 36 pass / 0 fail（新增 `pvz2-match` save 6 条 + `tests/pvz2-room-save.test.mjs` 5 条，含 lobby 会话端到端与公开接口不泄露）；UTF-8 702 文件；平台 verify 09:52 PASS（coop.js 未变）；overlay 39 文件 / 711,684 B（zip 262,334 B）。详见 §9。
- **第五轮（coop 第四轮联调：主菜单/世界地图/原生选卡/房间存档/掉线检测）**：平台修复 `server/room-lobby.mjs` 的 **`maxPayload` 8KB→512KB**（共享 `WebSocketServer` 同时承载 match；第四轮 save 帧 17–24KB 会被 ws 库 `close(1009)`，导致 host 反复重连、room-save 不落盘；lobby 控制帧仍在 handler 按 8KB 限制；match 帧由 `pvz2-match` 限制 256KB）；`scripts/verify-pvz2-gardendless-room.mjs` 适配并扩展：8d0 **guest 点击转发**（guest 真实点 Play → host 合成点击 → 两端 worldMap）、8d 原生进关（Play→世界地图→Egypt1 节点→原生选卡→Let's Rock）、8e 存档递增、9a3 conn/HUD 状态、9d2 双向光标、9e hostPaused/gamedTime 冻结/overlay/resync、9e2 镜像篡改看门狗 resync、9g host 刷新读回存档+coin 保持+guest 跟随；新增 `local/pvz2-gardendless/dev/room-save-isolation.mjs`（新房间存档独立，PASS）。coop.js 183,853 B（`89c52ecd…`）下本地 verify **PASS**（11:20）。详见 §10。

> 说明：`local/private-games/` 与 `local/pvz2-gardendless/` 不进 git；下面列出的「新增」文件里，`local/...` 下的内容只留在本机私有目录。

## 1. 实际改动清单

### 1.1 现有文件改动（6 个）

| 文件 | 改动内容（当前行号） |
| --- | --- |
| `server/game-adapter.mjs` | L16 import `PVZ2_RUNTIME`；L29 `SUPPORTED_ADAPTERS` 加入 `PVZ2_RUNTIME`；L77-84 新增 `RUNTIME_POLICY[PVZ2_RUNTIME]`（label「植物大战僵尸2 Gardendless / 双人合作」、`online:true`、required `authority`+`levelVote`、optional `restartVote`+`returnVote`）；L291-294 新增配对校验：`runtime===PVZ2_RUNTIME` 与 `adapter===PVZ2_RUNTIME` 必须同时成立，且 `seats===2 && minSeats===2`。其余（`packageOf`、`manifestToCatalogDefinition`、`capabilitiesOf`）无需特判。 |
| `server/game-catalog.mjs` | L10 import `PVZ2_RUNTIME`；L85-87 增加 `isPvz2` 并计入 `isStaticGame`，因此 `serveRoot` 取 `extraRoots[definition.id]`，`levels.json` 走 `flashLevels`（至少 1 条），缺条目仍抛 `GAME_LEVELS_MISSING`。第三轮：`flashLevels` 透传可选的 `title`/`name`（仅当条目带这两个字段；旧格式仍输出 `{id,order,type,time}`），供大厅显示 PvZ2 中文关卡名。 |
| `scripts/start-game-lobby.mjs` | L14 import `PVZ2_RUNTIME`；L62 `extraRoots` 循环把 `PVZ2_RUNTIME` 加入 `[LOCKSTEP_RUNTIME,TYPING_RUNTIME,PVZ_RUNTIME,PVZ2_RUNTIME]`，即 `extraRoots['pvz2-gardendless'] = flashRoot`（`--shanyi-root` / 默认 `local/private-games`）。 |
| `server/room-lobby.mjs` | L31-32 import `PVZ2_RUNTIME,PVZ2_SOCKET` 与 `createPvz2Match`；L264 `sessionPayload` 对 pvz2 返回 `tokenInFragment:true`（token 只放 `#` 片段）；L371 `startSession` 分支集合加入 `PVZ2_RUNTIME`；L376 `const pvz2=...`；L382 `matchPath` → `PVZ2_SOCKET`；L383 `createMatch` → `createPvz2Match`；L407 `wsUrl` 条件加入 `pvz2`（`viewerSocketOrigin + matchPath`）；L912/L943 的 `/ws` 升级白名单与 `handleArenaViewerUpgrade` 白名单加入 `PVZ2_SOCKET`。`upgradeMatch` 本身未改：仍用 `ticket.matchTokens.indexOf(token)` 推导 seat。`ticket.authority` 不设置，`checkSession` 因 `!authority` 直接返回（不会因大厅 WS 断开误杀）。 |
| `scripts/html5-research-host.mjs` | L22 import `PVZ2_RUNTIME,PVZ2_SOCKET`；L35 `LOBBY_COVERS` 加入 `'pvz2-gardendless'`；L56-71 `TYPES` 扩充（`.mjs/.cjs/.map/.ccon/.cconb/.bin/.zip/.astc/.pkm/.pvr/.bmp/.avif/.ico/.opus/.flac/.mp4/.webm/.txt/.md/.webmanifest/.otf` 等）；L133-166 新增模块级 `openContainedFile()`（与 `readContainedFile` 相同的逐段 symlink/越界检查，返回 `FileHandle` 供流式/Range）；L790-944 新增 pvz2 静态托管（`pvz2CacheControl`/`gzipPvz2Asset`/`servePvz2Static`）；L697 multi 分派列表加入 `PVZ2_RUNTIME`（否则会落到 `ensureGame` 抛 `HTML5_ENTRY_INVALID`）；L1102-1111 entry 分支（`/pvz2-gardendless/` 与 `/pvz2-gardendless/index.html`）对 pvz2 设 `cache-control:no-cache` 并 gzip；L1118-1120 `externalPrefixes` 循环对 pvz2 调用 `servePvz2Static`；L1244 upgrade 白名单加入 `PVZ2_SOCKET`；L962-968 新增 `/favicon.ico` → **204**（大厅页原本每次加载都 404 并污染验收的 console error；对现有游戏无副作用）。 |
| `public/lobby/lobby.mjs` | L51-62 `pvz2LevelNames`（旧 3 条 fallback）与 `pvz2LevelLabel`；`cooperativeLevelName` 对 `runtime==='pvz2-gardendless'` 优先 `game.levels.find(id).title`，fallback `level.name` → 旧映射；L104 `GAME_STYLE` 加入 `'pvz2-gardendless':{emoji:'🧟',color:'#5a7d2a',cover:'pvz2-gardendless'}`；L1068/L1069 的 `pvz-coop` 条件加入 `pvz2-gardendless`（关卡名 + 「双人合作」标签）。`navigateToGame` 未改：`tokenInFragment` 已支持 `#token`。 |

### 1.2 新增文件

| 文件 | 说明 |
| --- | --- |
| `adapters/pvz2-gardendless/protocol.mjs` | 导出 `PVZ2_RUNTIME='pvz2-gardendless'`、`PVZ2_SOCKET='/pvz2-gardendless'`、`PVZ2_PROTOCOL=1`、`PVZ2_ENTRY_FILE`、`PVZ2_LEVELS_FILE`、`PVZ2_SEATS=2`（与 `pvz-coop/protocol.mjs` 同形）。 |
| `adapters/pvz2-gardendless/web/levels.json` | **15 条大厅入口**：`id` 0..14 为数值索引（lobby 传 `level=<id>`），`name` 为关卡 id（`egypt1,egypt2,egypt3,pirate1,cowboy1,kongfu1,future1,dark1,beach1,iceage1,lostcity1,sky1,dino1,modern1,eighties1`），`title` 中文名（神秘埃及 第 1/2/3 天、海盗港湾/狂野西部/功夫世界/未来世界/黑暗时代/巨浪沙滩/冰河世界/失落之城/天空之城/恐龙危机/摩登世界/摇滚年代 第 1 天），`type:"coop"`。 |
| `config/games/pvz2-gardendless.json` | manifest：`id/runtime/adapter = pvz2-gardendless`、`online:true`、`listed:true`、`order:11`、`seats/minSeats:2`、`capabilities {authority:true, levelVote:true}`、`package {dir:'pvz2-gardendless', entry:'index.html', levels:'levels.json', templeId/storagePrefix:'pvz2-gardendless'}`、中文 title/subtitle/notes。 |
| `server/pvz2-match.mjs` | 复制 `pvz-match` 的两席中继语义（`createPvz2Match`；两席配对、`peer-joined`/`peer-left`/`session-closed`、心跳 10s、限流 900 msg/s + 6MB/s、单帧 256KB、pending 512KB、背压关闭 1013、同席位重连替换旧 socket 并清对面 pending 不重放旧帧、空房 60s 后 `PLAYERS_LEFT`）。**差异**：文本帧也转发（不再 `if(!isBinary)return`），文本帧必须是合法 JSON 对象/数组（否则 `close(1008,'Invalid message')`），二进制帧原样转发。不解析游戏字段。 |
| `server/pvz2-match.mjs` 的测试 | `tests/pvz2-match.test.mjs`：9 条（配对 + JSON 文本转发、二进制转发、非法文本 1008、重连不重放、先到缓冲、替换旧 socket、peer-left/close、超限、心跳）。 |
| `tests/pvz2-platform.test.mjs` | 5 条：manifest 校验、runtime/adapter/seats 拒绝、`levels.json` 15 条索引/name/title、经 `extraRoots` 的 `loadGameCatalog` 暴露 15 关（含 title/name 透传）、`flashLevels` 可选字段（旧格式仍 `{id,order,type,time}`；`pvz-coop` 真实 title 透传）。 |
| `public/lobby/art/covers/pvz2-gardendless.webp` | 640×360 WebP（quality 86，59,564 B），由 `local/pvz2-gardendless/shots/02-main-menu.png`（1280×720）缩放生成。`LOBBY_COVERS` 已加入，`availableCovers` 会包含它。 |
| `scripts/provision-pvz2-gardendless.mjs` | 组装私有包（第三轮起还从 `assets/resources/config.json` 的 `paths` 扫描 `^levels/([a-z]+)(\d+)$` 生成 `levels-catalog.json`：13 世界 / 499 天，固定世界顺序 `egypt,pirate,cowboy,kongfu,future,dark,beach,iceage,lostcity,sky,dino,modern,eighties`，中文世界名；只收纯数字天数，忽略 `cowboy22_1`/`lod_*`/`_demo`/`dangerroom`；该文件加入 generated 与 manifest，不用于大厅）：`--site`（默认 `local/pvz2-gardendless/site`）、`--output`/`--out`（默认 `local/private-games/pvz2-gardendless`）、`--coop`（默认 `adapters/pvz2-gardendless/web/coop.js`）、`--levels`、`--cover`、`--keep-extra`、**`--sync`**（增量就地同步：删除不在期望集合的多余文件；仅复制 size 不同或内容不同的文件（size 相同但 mtime 不同先比字节）；生成物按字节比较后写；重建 `build-manifest.json`；`output` 不存在/不是真实目录时回退全量；`output` 若是 symlink/junction 则拒绝）。默认全量：`cp` 站点→tmp、覆盖生成物（`index.html` 注入、`offline-shim.js` 补丁、`coop.js`、`levels.json`、`cover.webp`、`LICENSE-NOTE.txt`）、生成 manifest、`rm + rename` 原子替换。排除镜像根目录 4 个冗余副本（`cc.js`、`engine.js`、`settings.json`、`system.bundle.js`，见 `REPORT-MIRROR.md` §7）；`index.html` 的 `</body>` 前注入 `<script type="module" src="./coop.js"></script>`，保持 `<base href="./">`（缺失时补），注入 `<link rel="icon" href="data:,">`；`offline-shim.js` 补 `window.WebSocket.CONNECTING/OPEN/CLOSING/CLOSED` 常量。`build-manifest.json` 字段：`schemaVersion/game/packageKind/version/cocosEngine/upstream{site,release,version,cocosEngine,mirror}/builtAt/entry/coopScript/coop{file,sha256,bytes,source,stub}/coopStub/levelsCatalog{file,worlds,levels,perWorld,sha256,bytes}/coopInjected/baseInjected/faviconInjected/offlineShimPatched/excluded/levels/fileCount/bytes/files{sha256,bytes}`。**缺失 coop.js 时清楚报错**（提示 `--coop local/pvz2-gardendless/dev/stub-coop.js`）。 |
| `scripts/verify-pvz2-gardendless-room.mjs` | **完整联机验收**（第二轮扩展）：大厅封面→建房→客机加入→15 关卡卡（埃及 1-3 天 + 其余 12 世界第 1 天；中文 title）→选「神秘埃及 第 1 天」→确认→两端跳转→URL/`#token`→页面 `WebSocket` 钩子断言同源 `/pvz2-gardendless?token=48hex` 打开且收到 `peer-joined`→`window.__coop.ready`→镜像资源（≥80 个文件）→**8b** `fetch('/pvz2-gardendless/levels-catalog.json')` = 13 世界/499 天→`gameStarted`→**9a** HUD 中文昵称（`#coop-hud` 含向日葵队长/豌豆射手；HUD `pointer-events:none`、`#coop-debug` 默认隐藏、`#pvz2-return-lobby` 可点）→**9b** host 种向日葵（`System.import` 调 `UIInGame.tryChangingIndex(0)`+`LnC.PlaceUIPlant()`）→guest `mirrorInfo()/mirrorEntities('plants')` 同 `__netId` 出现、阳光 `SunAdd(500)` 与扣 50 双端一致→**9c** guest `sendIntent('select',{index:1})`→host `ui.index=1`；guest `sendIntent('cell',{l:3,c:2})`→host `(3,2)` 豌豆、`host.intents` 有 `select/cell ok`、guest 镜像同 id、阳光扣 100 双端一致→**9d** host `SpawnZombieByZombieType('basic')`→guest 镜像僵尸同 id→**9e** 断线重连：CDP `Network.emulateNetworkConditions offline`（首选；35s 未断则回退 `guest.reload()`），断言 host `paired=false`→恢复后 host/guest `paired=true`、guest `wsState=open`、快照数增长、host `ready/gameStarted` 不变、植物数不减、guest 镜像植物 id 与 host 一致；断线窗口内的 `ERR_INTERNET_DISCONNECTED`/`[audio] load error` 记入 `checks.reconnect.offlineConsoleErrors` 并从 `consoleErrors` 移除→**9f** 结算呈现（host 经 `__coop.send({t:'ended',result:'win'})` → guest `ended='win'`、`#pvz2-ended-overlay` 可见、`#pvz2-ended-title` 文本、`#pvz2-return-lobby` 在 overlay 内且 `pointer-events:auto`；非阻塞，失败仅记录不 assert）→返回房间→无 pageerror/console error/4xx-5xx。支持 `--origin <url>`（公网模式无需自带 lobby；写 `dev/pvz2-origin-result.json`）、`--port 19643`、`--headed`、`--no-game`（9a-9f 全部跳过）。 |
| `adapters/pvz2-gardendless/README.md` | 适配器目录说明：协议常量、`levels.json` 的 `id`/`name` 映射、页面/WS 契约、私有包结构、本地检查命令、关联报告。 |
| `local/pvz2-gardendless/dev/stub-coop.js` | 临时 stub（不依赖 coop-core）：读 URL/`#token`，连 `/pvz2-gardendless?token=`，记录 `peer-joined`/`peer-left`/`session-closed`/`hello`，暴露 `window.__coop`（`ready:true`、`gameStarted` 由 `cc.director.getScene().name` 非 preSplash/splash 置真、`wsState`、`peerJoined` 等）与 `#pvz2-coop-hud` + `#pvz2-return-lobby` 按钮。**仅供 smoke；当前私有包已用真 coop.js 重新组装。** |
| `local/pvz2-gardendless/dev/platform-smoke.mjs` | 本地平台 smoke（见 §4.1）。 |
| `local/pvz2-gardendless/dev/static-check.mjs` | 静态托管契约检查（见 §2）；第三轮增加 `levels-catalog.json`（13 世界/499 天）与 `levels.json`（15 条）的 200/no-cache/JSON 断言。 |
| `local/pvz2-gardendless/dev/build-package-zip.mjs` | 私有包 zip 打包脚本（`--check-only` 只校验）。校验 `build-manifest.json` 的 `fileCount`/`bytes`、`coop.js` sha256、非 stub、`index.html` 含 `./coop.js`；通过 `tar.exe -a -cf` 生成根为 `pvz2-gardendless/` 的 zip 并核对条目数（= payload+manifest）。**本轮只跑了 `--check-only`，zip 未生成**。 |
| `local/pvz-deploy/build-overlay-pvz2.mjs` | 生成发布 overlay 的脚本：动态读取并复制 39 个文件到 `local/pvz-deploy/overlay5/`（含全部 21 个 `config/games/*.json`），写 `local/pvz-deploy/pvz2-overlay-files.json`（fileCount/totalBytes/逐文件 sha256），并用 `tar.exe -a -cf` 打 `local/pvz-deploy/pvz2-overlay.zip`（zip 根 = app 根，`./` 前缀）。清单见 §5。 |
| `local/pvz-deploy/pvz2-candidate.ps1` | 候选任务脚本：`releases\20261218-pvz2-e\app` 下启动 `scripts/start-game-lobby.mjs`，`--lan-viewer-origin/--wan-viewer-origin http://127.0.0.1:19787`、`--host 127.0.0.1`、`--viewer-port 19787`、`--lobby-port 19788`、`--public-host 127.0.0.1`、`--rooms-file …\data\rooms-pvz2-candidate.json`、`--shanyi-root …\assets\private-games` 等（与 `pvz1g-candidate.ps1` 参数对等），日志 `incoming\pvz2-candidate.log`。 |
| `local/pvz-deploy/register-pvz2-candidate.ps1` | 注册并启动计划任务 `GameLobby-Pvz2Candidate`（`SYSTEM`/`ServiceAccount`/`Highest`），Action 指向 `D:\GameLobby\incoming\pvz2-candidate.ps1`，输出 `PVZ2_CANDIDATE_STARTED`。 |
| `local/pvz-deploy/stop-pvz2-candidate.ps1` | 停止 `GameLobby-Pvz2Candidate`，输出任务状态并检查 19787/19788 是否仍被监听（列出 PID）。 |
| `local/pvz-deploy/stage-pvz2.ps1` | 从当前 `current-release.txt` 的 release `robocopy /E` 复制出 `releases\20261218-pvz2-e`（候选/切换的目标目录；已存在则报错）。 |
| `local/pvz-deploy/refresh-pvz2.ps1` | 更新 stagged release：`tar.exe -xf pvz2-overlay.zip` → `robocopy` 到 `releases\20261218-pvz2-e\app`；`tar.exe -xf pvz2-gardendless-package.zip` → 校验 `build-manifest` 的 `fileCount`/`bytes`、`coopStub=false`、`coop.js` sha256、解压目录不是 reparse point → 旧包改名为 `assets\private-games\pvz2-gardendless.before-<release>`（同名备份已存在时追加时间戳）→ `Move-Item` 新包到 `assets\private-games\pvz2-gardendless`（失败自动恢复备份）。用 `tar.exe` 而非 `Expand-Archive`（8341 文件/520.6MB）。 |
| `local/pvz-deploy/switch-pvz2.ps1` | 校验目标 release 含 `scripts/start-game-lobby.mjs`、`server/pvz2-match.mjs`、`config/games/pvz2-gardendless.json`、封面，且私有包已安装；备份 `current-release.txt` 到 `current-release.pre-pvz2-<stamp>.bak`；把旧值写 `previous-release.txt`；原子替换 `current-release.txt`；重启 `GameLobby-Lan`/`GameLobby-Public` 并输出任务状态与 worker 日志尾 2 行。 |
| `local/pvz-deploy/rollback-pvz2.ps1` | 安全回滚：目标默认取 `previous-release.txt`（或 `-Release`）；备份当前指针，交换指针后重启 `GameLobby-Lan`/`GameLobby-Public` 并输出状态/日志；若目标 release 不存在则拒绝。 |

**未改**：`adapters/pvz2-gardendless/web/coop.js` 及其 dev 下 coop-core 的文件；`current-release.txt`；线上任何主机/任务；`local/pvz-deploy/*` 既有文件未改，只新增 pvz2 套件与 `overlay5/`、`pvz2-overlay.zip`、`pvz2-overlay-files.json`。

## 2. 静态托管实现与实测

`externalPrefixes` 循环对 `runtime === PVZ2_RUNTIME` 直接走 `servePvz2Static(req,res,reply,externalInfo,file)`（`html5-research-host.mjs` L837-940），不再经过 pvz/great-race 的原逻辑；entry（目录与 `index.html`）仍走 `externalEntries` 分支（L1102-1111）。

- **路径安全**：`relativePath()` 仍在进入分支前执行（拒绝 `%`、`:`、`?`、`#`、空段、`.` 开头段）；`openContainedFile()` 逐段 `lstat` 拒绝 symlink、`realpath` 校验包含关系、`open(O_NOFOLLOW)` 后 `fstat`，与 `readContainedFile` 同等级防护。私有包目录不能是 junction/symlink（`rootInfo.isSymbolicLink()` 直接 403）。
- **MIME**：补全 `.cconb/.ccon/.bin/.zip/.avif/.mp4/.webm/.ico/.webmanifest/.map/.bmp/.otf/.astc/.pkm/.pvr/.opus/.flac/.cjs/.txt/.md` 等；`.cconb/.ccon/.bin/.astc/.pkm/.pvr` → `application/octet-stream`，`.avif` → `image/avif`，`.ttf` → `font/ttf`。
- **缓存头**（`pvz2CacheControl`，L825-835）：
  - `assets/<internal|resources|main>/(import|native)/**` → `public, max-age=31536000, immutable`（Cocos uuid/pack 内容名）。
  - `audio/**`、`cocos-js/**`、`vendor/**`、`docs/**`、`src/chunks/**`、`src/effect.bin` → `public, max-age=31536000, immutable`。
  - `assets/game-*.png` → `public, max-age=604800`。
  - 其余（`index.html`、`levels.json`、`coop.js`、`offline-shim.js`、`tmpPatch.js`、`style.css`、`app-info.json`、`assets/*/config.json`、`assets/*/index.js`、`src/system.bundle.js`、`src/polyfills.bundle.js`、`src/settings.json`、`src/import-map.json`、未匹配文件）→ `no-cache`（可重新验证，不像旧默认 `no-store` 那样每次重下）。
- **ETag / 304**：`servePvz2Static` 对所有响应加弱 ETag `W/"<size-hex>-<mtime-hex>"`；非 Range 请求带匹配 `if-none-match`（或 `*`）直接 304（gzip/plain 共用同一 ETag）。entry 分支（`index.html`）走 `reply`，没有 ETag（文件很小，可后续补）。
- **Range / 流式**：非 gzip 请求通过 `FileHandle.createReadStream({start,end})` 流式发送；解析单段 `bytes=a-b` / `bytes=a-` / `bytes=-n`，返回 206 + `content-range`，越界/非法返回 416 + `content-range: bytes */size`；所有响应带 `accept-ranges: bytes`；`HEAD` 不发送 body。`<audio>` 的 206 Range 可用（`audio/` 下 1055 个 mp3）。
- **gzip**：仅文本类扩展（`.js/.mjs/.json/.ccon/.html/.css/.xml/.svg/.ttf/.txt/.md/.map`）、`1 KiB ≤ size ≤ 8 MiB`、非 Range、客户端接受 gzip 时启用；`gzipPvz2Asset` 是**按原始大小计 48 MiB 上限的 LRU**（并发同 key 复用 promise，失败自动移除条目）。大于 8 MiB 或已压缩格式（`.cconb/.bin/.png/.webp/.avif/.mp3/.m4a/.wasm` 等）不 gzip，直接流式。`vary: Accept-Encoding` 在可 gzip 的响应上设置。entry 的 gzip 走 pvz 原有的 `gzipPvzAsset`（16 条 Map）。
- **实测**（`node local/pvz2-gardendless/dev/static-check.mjs`，全部通过）：
  - `index.html`（带 `accept-encoding:gzip`）→ 200、`no-cache`、gzip、882 B（明文含 `./coop.js` 与 `<base href="./">`）；明文请求无 `content-encoding`。
  - `assets/main/index.js` → gzip 后 **892,396 B**（原始约 3.7 MB）、`no-cache`。
  - `assets/resources/config.json` → 200、`no-cache`、`application/json; charset=utf-8`、弱 ETag；带 `if-none-match` → **304** 空 body；gzip/plain ETag 一致。
  - `assets/resources/import/00/000b36cf…json` → 200、`immutable`、gzip、`vary: Accept-Encoding`。
  - `audio/00/00073c473233dade.mp3`：HEAD 200、`accept-ranges:bytes`、`content-length` 等于文件大小、`immutable`；`Range: bytes=0-1023` → **206**、`content-range: bytes 0-1023/<size>`、1024 B、`audio/mpeg`；`bytes=-128` → 206 128 B；`bytes=999999999999-` → **416**。
  - MIME 抽查：`.js` → `text/javascript; charset=utf-8`；`.wasm` → `application/wasm`；`.avif` → `image/avif`；`.webp` → `image/webp`；`.cconb` → `application/octet-stream`；`.json` → `application/json; charset=utf-8`。
  - `coop.js` → 200 `no-cache` + `text/javascript`；`src/chunks/bundle.js` → `immutable`；`src/settings.json` → `no-cache`。
  - 路径安全：`/pvz2-gardendless/%2e%2e/%2e%2e/server/room-lobby.mjs`、`/pvz2-gardendless/..%2f..%2fserver/room-lobby.mjs`、`/pvz2-gardendless/.secret` → **403**；缺失文件、未知扩展 → **404**。

## 3. 与 `REPORT-INTEGRATION.md` 的差异 / 踩到的坑

1. **页面适配层文件名**：设计报告写的是 `pvz2-net.js`，实际按任务约定交付为 `adapters/pvz2-gardendless/web/coop.js`（由 `coop-core` 实现），provision 默认从该路径复制并注入 `./coop.js`。
2. **关卡入口数量与名称**：设计报告建议只有 1 个「原版冒险」入口；第二轮改为 3 个埃及入口，**第三轮扩为 15 条多世界入口**（`levels.json` 的 `id` 为 0..14 数值索引：埃及 1-3 天 + 其余 12 世界第 1 天；`name` 为关卡 id、`title` 为中文名）。`server/game-catalog.mjs` 的 `flashLevels` 以前只保留 `id/order/type/time`，第三轮改为在条目带 `title`/`name` 时透传（否则维持旧形状）；大厅 `cooperativeLevelName` 优先 `game.levels.find(id).title`，fallback `level.name`，再 fallback 旧 `pvz2LevelNames`。`coop.js` 侧按数值索引或 `name` 映射（`LEVEL_MAP` 兼容 `egypt1/egypt2/egypt3`；第三轮改为运行时 `fetch('./levels.json')` 按索引取 `name`，并 `fetch('./levels-catalog.json')` 做页内自由选关）。
3. **`offline-shim.js` 的 WebSocket 静态常量**：镜像里的 shim 把 `window.WebSocket` 换成包装函数，但没有复制 `CONNECTING/OPEN/CLOSING/CLOSED`，`ws.readyState === WebSocket.OPEN` 会得到 `false`（与 `undefined` 比较）。`provision-pvz2-gardendless.mjs` 在包内 `offline-shim.js` 上幂等补了这 4 个常量（原 shim 的拦截逻辑不变；`manifest.offlineShimPatched === true`）。
4. **游戏内更新弹窗拦截点击**：`<dialog open class="game-dialog">`（About This Update）位于 top layer，会拦截 HUD/返回按钮的指针点击。`coop.js` 自己每 400ms 调 `electronAPI.closeUpdateWindow?.()` + 点 `dialog[open] .game-dialog-close`（并每 400ms `dismissDialogs()`）；`verify`/`smoke` 里对返回按钮仍用 `el.click()` 直接触发（不依赖指针事件）。coop-core 实测真实鼠标点击已通过。
5. **`/favicon.ico` 404（两边都踩过）**：大厅页没有 icon link，浏览器自动请求 `/favicon.ico` 返回 404 并产生 console error（与 pvz2 无关的既有行为）；游戏页的镜像也没有 icon。平台侧两处都处理了：host 对 `/favicon.ico` 返回 **204**（L962-968）；provision 在游戏 `index.html` 注入 `<link rel="icon" href="data:,">`。coop-core 的 dev 静态服务器（根路径就是游戏）也已对 `/favicon.ico` 返回 204；平台验收（verify/smoke）与 coop-core 的 `coop-verify.mjs` 均实测 consoleErrors/badResponses 为空。
6. **`html5-research-host.mjs` 原有测试预存在失败**：`tests/html5-host.test.mjs` 的 `denies traversal...` 期望 `/gameIndex.html` 为 404，但 HEAD 版本的 host 同样返回 200（已临时 `git checkout -- scripts/html5-research-host.mjs` 复现；测试文件本身未改）。这是本次改动之前就存在的失败，未修复（不在本任务范围，避免破坏该测试的原始意图）。除此之外 `tests/game-adapter.test.mjs`、`tests/game-catalog.test.mjs`、`tests/game-catalog-manifests.test.mjs`、`tests/game-probe.test.mjs`、`tests/html5-host.test.mjs`（其余 8 条）、`tests/room-lobby.test.mjs`、`tests/room-lobby-core.test.mjs`、`tests/external-game.test.mjs`、`tests/protocol.test.mjs` 全部通过。
7. **`window.__coop` 形状**（第三轮时形状，102,591 B；第四轮新增 `scene/scene-ack/resync/resync-req/ping/pong` 帧、`click`/`resync` intent、`#coop-status/#coop-offline-overlay/#coop-toast`、`state().conn/save/sceneSync/resync/chooser/choosing`、房间存档 `room-save/save-error` 等，详见 §10 与 `REPORT-COOP.md §11`）：顶层 `ready/frozen/role/seat/room/levelId/levelParam/names/name/snapshot/intents/ended`，`sendIntent(kind,payload)`（结算后仅放行 `restart`/`switchLevel`，`select` 等返回 0）、`send(obj)`、`returnToLobby()`、**`remoteCursor()`、`switchLevel(id)`、`restartLevel()`**，`state()` 含 `gameStarted/scene/phase/wsState/paired/error/warnings/sun/uiIndex/intentsApplied/mirror{plants,zombies,suns,projectiles}` 以及 `ended/hostEnded/introSkipped/resyncError/adoptedEpoch/startTs/hostName/peerLeftCount` 与 **`currentLevelId/awaitingNewLc/restartCount/switchCount/transitionError/lang/cursor`**；另有 `gameStarted`/`scene` getter；`mirrorInfo()` 含 `projectiles`、`mirrorEntities('projectiles')`。新帧：host→guest `{t:'ended'}` 与双向 `{t:'cursor',x,y,vis,name}`；guest→host `{kind:'restart'}`/`{kind:'switchLevel',levelId}`（与 `select/cell/collectSun/mower` 并列）；host→guest 仍是 `start`（新 `ts` + 可变的 `levelId`）与 `snapshot`。新 DOM：`#coop-restart-btn`、`#coop-level-btn`（右下 bottom 78/102px，pointer-events auto）、`#coop-level-panel`（打开 `display:flex`、pointer-events auto；含 `#coop-level-close` 与 499 个 `.coop-level-day[data-level]` 按钮，由 `fetch('./levels-catalog.json')` 驱动）、`#coop-cursor-layer`/`#coop-remote-cursor`/`#coop-remote-cursor-label`（pointer-events none）；`#pvz2-return-lobby`、`#coop-hud`（top:54px, pointer-events none）、`#coop-debug`（默认隐藏）、`#pvz2-ended-overlay`（guest 结算 `#pvz2-return-lobby` 移入其中）、`#pvz2-reenter` 全部保留。默认中文：启动 `MultiLanguage.currentLanguage=1` + `Setting.saveSettings()`（`state().lang=1`，watcher 250ms 兜底）。`levelId` 是关卡 id 字符串（`egypt1`），`levelParam` 保留 URL 数值（`0..14`）；`?level=<数值>` 运行时 `fetch('./levels.json')` 按 id 找 `name`，字符串直接当 levelId。WS：无 `coopws` 时连 `/pvz2-gardendless?token=<#token>&seat=0|1&room=<room>`；`peer-joined` 置 paired；host 已开局会重发 start(resync)+快照；`peer-left` 暂停快照；`session-closed` 后自动重连（800ms→4s）。stub 的 `#pvz2-coop-hud` 与真 `coop.js` 的 `#coop-hud` 是不同元素。verify 的 9a2 对上述新 DOM/字段只做非阻塞探测（记录在 `checks.round3`）。
8. **设计报告里的部署脚本**（`pvz2-candidate.ps1` 等）本轮未创建、未运行；见 §5。

## 4. 如何运行（本地）

前置：Node 24、Playwright + msedge、Python + Pillow（仅生成封面时需要，本次已生成）。私有包必须已 provision。

```bash
# 1) 组装私有包（默认全量原子替换：8341 文件 / 约 520.6 MB / 约 24s；含 levels-catalog.json）
node scripts/provision-pvz2-gardendless.mjs
# 增量同步（仅复制变化文件、删除多余文件、重建 manifest；实测 5.7s）
node scripts/provision-pvz2-gardendless.mjs --sync
# 没有 coop.js 时用 stub 做平台 smoke：
node scripts/provision-pvz2-gardendless.mjs --coop local/pvz2-gardendless/dev/stub-coop.js

# 2) 静态托管 HTTP 契约检查（MIME/缓存/ETag/gzip/Range/路径安全，约 5s）
node local/pvz2-gardendless/dev/static-check.mjs

# 3) 平台 smoke（stub 版设计；当前真 coop.js 下 smoke 的 peerHello 断言不适用，改用 verify）
node local/pvz2-gardendless/dev/platform-smoke.mjs --port 19633

# 4) 完整联机验收（真 coop.js；两浏览器；当前 PASS）
node scripts/verify-pvz2-gardendless-room.mjs --port 19643
#    公网验收（本次未执行）：node scripts/verify-pvz2-gardendless-room.mjs --origin http://<host>:<port>/
#    只验大厅/页面/WS，不等关卡/语义/重连：加 --no-game

# 5) 单测与 UTF-8
node --test tests/pvz2-match.test.mjs tests/pvz2-platform.test.mjs tests/game-adapter.test.mjs tests/game-catalog-manifests.test.mjs
python scripts/check_utf8.py

# 6) 发布物准备（本地，不执行部署）
node local/pvz-deploy/build-overlay-pvz2.mjs            # -> overlay5/ + pvz2-overlay.zip
node local/pvz2-gardendless/dev/build-package-zip.mjs --check-only   # 校验；去掉 --check-only 才生成 520MB zip
```

### 4.1 实测结果

- **完整联机验收**（`dev/verify-full.log`、`dev/pvz2-verify-result.json`，`ok:true`，2026-12-18 **11:20**，`--port 19653`，coop.js 第四轮 183,853 B `89c52ecd…`）：
  - 封面 `640×360`；**15 关卡卡中文 title**（`data-level="0..14"`）；URL `…/pvz2-gardendless/index.html?room=QA-pvz2-…&game=pvz2-gardendless&level=0&seat=0|1&names=向日葵队长%7C豌豆射手#token=<48hex>`（query 无 token）。
  - WS 打开 `/pvz2-gardendless?token=<48hex>&seat=0|1&room=…` 并收到 `peer-joined`；`window.__coop.ready=true`：host `mainScene/phase=menu/paired=true/wsState=open`，guest 同；初始 `save` host `{rev:1,ackRev:1,pending:false,bytes:20154}`、guest `{appliedRev:1}`；resources host 538 / guest 538。
  - **8c room-save**：`rooms.json blobs[qa-pvz2-…]['pvz2-gardendless']` `rev:1`，`data` 23,040 B、`v:1`、`game:'pvz2-gardendless'`、`free:true`、`hostName:'向日葵队长'`、`pp` 字符串、`room`；host/guest 的 WS 均出现 `room-save`。
  - **8d0 主菜单同步**：guest 真实点击 Play（`(640,726)`）→ 转发 click intent → host 合成点击 → 两端 `worldMapScene`（`guestClickForwarded:true`）。
  - **8d 原生进关**：worldMap 41 节点 → host 点 Egypt1 节点 `(640,389)` → 两端 `inGameScene` → `phase:'choosing'`（`chooser.max=6`）→ host 选卡 `[sunflower, peashooter, wallnut, potatomine, cabbagepult, bloomerang]`（guest 同卡组）→ Let's Rock（`gameStartButton` 坐标 `(1172,13250)` 不可用 → fallback `LevelPlay.component.letsRock()`）→ 双端 `gameStarted`、guest `frozen=true`。
  - **8e 存档递增**：`save.rev` 1→16，guest `appliedRev=16`（`host.ackRev=16`）。
  - **9a** HUD：首行状态 `联机正常 · 队友:豌豆射手 · 28ms`（host）/`联机正常 · 队友:向日葵队长 · 19ms`（guest），后续行含 `COOP HOST · room … · 向日葵队长`；`#coop-hud` `pointer-events:none`（`top:54px`）、`#coop-debug` `display:none`、`#pvz2-return-lobby` `pointer-events:auto`；**9a3** `conn.status='ok'`、rttMs 28/23、`#coop-status` 含「联机正常」。
  - **9a2** round-4 探测：`#coop-status` 存在；`#coop-offline-overlay` 等离线覆盖层仅离线时创建（默认 null）；`state().conn/save/sceneSync/resync/chooser` 字段齐全；level panel 打开 `display:flex`、499 个 `.coop-level-day`（含 egypt1/pirate1/lostcity5）。
  - **9b** host 向日葵 `(2,2)` `{id:6,type:'sunflower',hp:300}` → guest mirror id 6；`SunAdd(500)` → 双端 550 → 种后 525（一致）。
  - **9c** guest `select`(seq=4) → host `UIInGame.index=1`；guest `cell(3,2)`(seq=5) → host 豌豆 `{id:7,type:'peashooter',hp:300,l:3,c:2}` → guest mirror id 7；host intents 含 select/cell ok；双端阳光 425。
  - **9d** host `SpawnZombieByZombieType('basic')` → host 僵尸 `{id:8,type:'basic',hp:190}` → guest mirror id 8。
  - **9d2 双向光标**：host 鼠标移动 → guest `remoteCursor()` `{vis:true,name:'向日葵队长',seat:0,x:0.4375,y:0.4125}`；guest 鼠标移动 → host `remoteCursor()` `{vis:true,name:'豌豆射手',seat:1,x:0.5,y:0.9075}`。
  - **9e 掉线检测/重连**：CDP offline → host `paired=false`、`hostPaused=true`、`connStatus='waiting'`、`#coop-offline-overlay` 显示且标题「队友已掉线，已暂停等待重连」、`gamedTime` 12.09→12.09（冻结）；恢复后 host `hostPaused=false`、conn ok、resync 计数 1→4（host 4/guest 4）、guest 快照恢复、镜像收敛 [6,7]；断线窗口 2 条音频网络错误记入 `offlineConsoleErrors`。
  - **9e2 看门狗**：销毁 guest 镜像向日葵节点 → integrity intent → resync 4→5（`reqCount=1`、`lastReason:'guest-intent:integrity:plants:dead-node#6'`）、`#coop-toast` 「同步已修正 (#5)」、plants 恢复 [6,7]。
  - **9f 结算呈现（非阻塞）**：host `send({t:'ended',result:'win'})` → guest `ended='win'`、`#pvz2-ended-overlay` 显示、标题「胜利」、`#pvz2-return-lobby` 移入 overlay（`backInOverlay:true`、`pointerEvents:auto`）。
  - **9g host 刷新读回存档**：reload 前 host `save.rev/ackRev=20`、blob rev=20、coin 20000；reload 后 host `menu/mainScene`、`rev:22,ackRev:22`、coin 仍 20000；guest 跟随 `mainScene`（`phase:'level'`、`paired:true`、`ended:null`）；两端 `paired=true`。
  - **10** `#pvz2-return-lobby`（host）→ `/?room=QA-pvz2-…&game=pvz2-gardendless`；最终 `errors=[]`、`consoleErrors=[]`、`badResponses=[]`。
- **新房间存档隔离 dev 检查**（`local/pvz2-gardendless/dev/room-save-isolation.mjs --port 19663`）：**PASS**（Room A rev 1→2 带 marker；Room B rev 1、`data.room=ISOB-…`、无 A marker；`/api/rooms` 不含 marker）。
- **stub smoke**（`platform-smoke.log`、`platform-smoke-result.json`，`ok:true`）：封面、3 关卡卡、URL/`#token`、WS `peer-joined` + 双向 `hello`、镜像资源 543/544、`scene: mainScene`、`gameStarted:true`、`#pvz2-return-lobby`；无错误。
- **静态检查**（`static-check.mjs`）：index gzip 882 B；`assets/main/index.js` gzip 892,396 B；`config.json` ETag 304；import JSON immutable+gzip；mp3 Range 206/416；MIME 抽查；路径安全 403/404。
- **provision**：全量 `23.7s`（旧 coop.js 46,392 B，fileCount 8340，bytes 520,532,180）；`--sync` 多轮：coop.js 70,026 B（written 1，bytes 520,555,814）/ 70,149 B（bytes 520,555,937）/ 第三轮 levels-catalog（bytes 520,564,122）/ 最终 coop.js 102,591 B（written 1，fileCount **8341**，bytes **520,596,564**，coopSha `2b66d151…`，levelsCatalog 13/499）；`build-package-zip.mjs --check-only` 通过（bytes 520,596,564 / coop sha `2b66d151…`）；第四轮 coop.js 183,853 B 版 `--sync`（written 1，fileCount 8341，bytes 520,677,826，coopSha `89c52ecd…`，levelsCatalog 13/499）；第四轮 183,853 B 版 `--sync`（written 1，fileCount 8341，bytes 520,677,826，coopSha `89c52ecd…`，levelsCatalog 13/499）。
- **单测**：`36 pass / 0 fail`；**UTF-8**：`702 text files`。

## 5. 部署 runbook（准备完成；本轮未执行，未触碰服务器/公网）

前置产物（本地）：
- `local/pvz-deploy/pvz2-overlay.zip`（**262,334 B，39 文件**；清单 `pvz2-overlay-files.json` / `overlay5/`）：`server/{game-adapter,game-catalog,room-lobby,room-registry,pvz2-match}.mjs`、`scripts/{html5-research-host,start-game-lobby,provision-pvz2-gardendless,verify-pvz2-gardendless-room}.mjs`、`adapters/pvz2-gardendless/{protocol.mjs,README.md,web/levels.json,web/coop.js}`、**全部 21 个 `config/games/*.json`**（排序改动）、`public/lobby/lobby.mjs`、`public/lobby/art/covers/pvz2-gardendless.webp`、`tests/{pvz2-match,pvz2-platform,pvz2-room-save}.test.mjs`（`public/lobby/lobby.css` 未改，不在清单）。
- 私有包 zip：由 lead 在最终 provision 后运行 `node local/pvz2-gardendless/dev/build-package-zip.mjs` 生成 `local/pvz-deploy/pvz2-gardendless-package.zip`（根 `pvz2-gardendless/...`；脚本会再校验 fileCount/bytes/coop sha/非 stub）。**本轮按约定未打**。
- 服务器脚本（上传到 `D:\GameLobby\incoming\`）：`pvz2-candidate.ps1`、`register-pvz2-candidate.ps1`、`stop-pvz2-candidate.ps1`、`stage-pvz2.ps1`、`refresh-pvz2.ps1`、`switch-pvz2.ps1`、`rollback-pvz2.ps1`（均 UTF-8 BOM，PowerShell 语法解析通过）。
- 上传 `pvz2-overlay.zip`、`pvz2-gardendless-package.zip` 到 `D:\GameLobby\incoming\`。

步骤（在服务器/运维通道执行；**本轮未做**）：
1. **stage**：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\GameLobby\incoming\stage-pvz2.ps1` → 从当前 `current-release.txt` 的 release `robocopy /E` 到 `D:\GameLobby\releases\20261218-pvz2-e`，输出 `STAGED new=20261218-pvz2-e from=<old>`。
2. **refresh**：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\GameLobby\incoming\refresh-pvz2.ps1` → overlay 解压并 robocopy 到 `releases\20261218-pvz2-e\app`；`pvz2-gardendless-package.zip` 用 `tar.exe -xf` 解到 stage，校验 `fileCount`/`bytes`/`coop.sha256`/`coopStub=false`/非 reparse point，旧包备份为 `assets\private-games\pvz2-gardendless.before-20261218-pvz2-e`，新包移入 `assets\private-games\pvz2-gardendless`，输出 `REFRESHED release=20261218-pvz2-e packageFiles=8341 packageBytes=520596564 coopSha=2b66d151…`。
3. **候选启动**：把 `pvz2-candidate.ps1` 放到 `D:\GameLobby\incoming\pvz2-candidate.ps1`；`register-pvz2-candidate.ps1` 注册并启动 `GameLobby-Pvz2Candidate`（监听 127.0.0.1:19787/19788，发布地址 `http://127.0.0.1:19787`，rooms `data\rooms-pvz2-candidate.json`，日志 `incoming\pvz2-candidate.log`）。
4. **候选验收**：在可访问 `127.0.0.1:19787` 的机器上 `node scripts/verify-pvz2-gardendless-room.mjs --origin http://127.0.0.1:19787/`（或经 FRP 用公网候选端口，保留 Host/Origin）；期望与 §4.1 相同（HUD 昵称/向日葵/意图豌豆/阳光/僵尸/断线重连/返回房间/无错误）；可再选「神秘埃及 第 2 天」手动抽查 `egypt2`。
5. **停止候选**：`stop-pvz2-candidate.ps1` → 输出任务状态与 19787/19788 是否释放。
6. **切换生产**：`switch-pvz2.ps1` → 校验 `20261218-pvz2-e\app` 含 `server\pvz2-match.mjs`、`config\games\pvz2-gardendless.json`、封面，且私有包 manifest 存在；备份 `current-release.txt` → 写 `previous-release.txt` → 原子替换指针 → 重启 `GameLobby-Lan`/`GameLobby-Public` → 输出任务状态与 `logs\Lan-worker.log`/`Public-worker.log` 尾 2 行。生产入口 `http://39.108.93.52:10011/` 需保留 Host/Origin。
7. **回滚**：`rollback-pvz2.ps1`（默认取 `previous-release.txt`，或 `-Release <old>`）→ 备份当前指针 → 写回旧指针 → 重启两任务 → 输出状态/日志。私有包 `pvz2-gardendless` 保留（旧 release 不引用）；`before-20261218-pvz2-e` 备份可用于人工比对。旧 release 目录不存在 pvz2 manifest/路由，回滚后大厅不会出现 pvz2 卡片。
8. **切换后复测**：公网 `verify-pvz2-gardendless-room.mjs --origin http://39.108.93.52:10011/`（脚本已支持，本地未对公网运行）；二次进入缓存命中（`import/native/audio` immutable，壳/入口 `no-cache`+ETag 304）；首页卡片与封面。
9. **风险/约束**：反代/FRP 保留 Host/Origin；私有包目录必须是真实目录（非 junction/symlink）；不要用 `Expand-Archive` 解 520MB 包；切指针前确认 `20261218-pvz2-e` 已 refresh 且候选验收通过；`current-release.pre-pvz2-*.bak` 与 `previous-release.txt` 留作回滚。

## 6. 遗留问题 / 联调 TODO

1. **结算**：coop.js 04:53+ 版已实现 `{t:'ended'}` 帧、`window.__coop.ended` 与 guest `#pvz2-ended-overlay`；平台 verify 9f 非阻塞验证了「host 发 ended(win) → guest ended=win/胜利/返回按钮在 overlay 内」。真实胜负流程（`LevelPlay.victory()` → `gameWon` → 重复 ended 帧 → 结算后停止镜像/意图）由 coop-core `coop-verify`（47 项）覆盖；平台 verify 未触发真实胜利。
2. **关卡入口 / 页内选关**：平台大厅现有 **15 条入口**（id 0..14，埃及 1-3 天 + 其余 12 世界第 1 天，中文 title 由 `server/game-catalog.mjs` 透传）；verify 仍只自动进 `level=0 → egypt1`（并断言 15 张卡与 `levels-catalog.json` 13 世界/499 天可取）。coop-core 第三轮正在把 coop.js 改为 `fetch('./levels.json')` + `fetch('./levels-catalog.json')` 的页内自由选关/重启（新帧 `restart`/`switchLevel`、`#coop-level-panel` 等）；平台私有包已提供这两个文件，等 coop-core 新 coop.js 到位后需再跑 provision/verify 并可按需补选关断言。
3. **更多植物/护甲僵尸/动画**：coop.js 04:53 版已镜像投射物（`mirrorInfo().projectiles`/`mirrorEntities('projectiles')`）；其余已知缺口见 REPORT-COOP §6，不属平台接入范围。
4. **公网验收与发布**：`--origin` 模式本地未对 39.108.93.52 运行；部署脚本未在服务器执行；`expected-hashes.json`、`docs/NETPLAY_DIRECTION.md`、`docs/GAME_ADAPTER_CONTRACT.md`、`README.md` 尚未更新。
5. **入口 `index.html` 无 ETag**：entry 分支走 `reply`（`no-cache` + gzip）没有 ETag；文件小（gzip 882 B），可接受。
6. **gzip 缓存**：进程内 48 MiB LRU（重启丢失，首次访问重新压缩）；如公网首屏 CPU 敏感可构建期预生成 `.gz`。
7. **`--sync` 非原子**：就地更新，发布/关键变更请用默认全量模式（`tmp+rename`）。
8. **`tests/html5-host.test.mjs` 既有失败**（见 §3.6）：非本次改动，`npm test` 仍会看到。
9. **coop.js 已定稿**：最终版 183,853 B / `89c52ecd…`（第四轮，2026-12-18 11:17；coop-core `verify-round4` 36/36 PASS，确认不再改）。平台 verify 11:20 PASS 即最终版结果；旧 round1–3 契约脚本归档 `dev/legacy/`。如未来再改 coop.js：重跑 `provision --sync` → `verify-pvz2-gardendless-room.mjs --port 19653` → `build-overlay-pvz2.mjs` → `build-package-zip --check-only`。

## 7. 证据文件

- `local/pvz2-gardendless/dev/verify-full.log`、`pvz2-verify-result.json`（完整验收 PASS，含 `checks.hud/sunflower/guestIntent/zombie/reconnect/settlement`）、`pvz2-lobby-cover.png`、`pvz2-game-host.png`、`pvz2-game-guest.png`
- `local/pvz2-gardendless/dev/platform-smoke.log`、`platform-smoke-result.json`、`smoke-01-lobby-cover.png`、`smoke-02-game-host.png`、`smoke-02-game-guest.png`（stub 平台 smoke）
- `local/pvz2-gardendless/dev/stub-coop.js`、`platform-smoke.mjs`、`static-check.mjs`、`build-package-zip.mjs`
- `local/pvz-deploy/overlay5/`、`pvz2-overlay-files.json`、`pvz2-overlay.zip`；ps1 套件 `pvz2-candidate.ps1`、`register-pvz2-candidate.ps1`、`stop-pvz2-candidate.ps1`、`stage-pvz2.ps1`、`refresh-pvz2.ps1`、`switch-pvz2.ps1`、`rollback-pvz2.ps1`
- `local/pvz2-gardendless/dev/verify-full.log`、`pvz2-verify-result.json`（第四轮 verify PASS，11:20，coop.js 183,853 B / `89c52ecd…`）
- `local/pvz2-gardendless/dev/room-save-isolation.mjs`、`room-save-isolation.log`、`room-save-isolation-result.json`（新房间存档独立，PASS）
- `local/pvz2-gardendless/dev/build-manifest.json`（当前真 `coop.js` 183,853 B；`fileCount 8341`、`bytes 520677826`、`coop.sha256 89c52ecd…`、`levelsCatalog 13 世界/499 天`、`coopStub:false`）（当前真 `coop.js` 102,591 B；`fileCount 8341`、`bytes 520596564`、`coop.sha256 2b66d151…`、`levelsCatalog 13 世界/499 天`、`coopStub:false`）


## 8. 第三轮：大厅排序 / 15 关卡入口 / levels-catalog

### 8.1 游戏排序（`config/games/*.json` 的 `order`）

`loadGameManifests` 按 `order` 升序、再按 id 排序；`/api/games` → `publicCatalog` 保持该顺序，lobby 的「推荐顺序」直接沿用（不重排）。最终表（`hidden` 表示 `listed:false`，未改）：

| order | id | 说明 |
| ---: | --- | --- |
| 1-4 | `forest`, `light`, `ice`, `crystal` | 神庙系列（lobby 折叠为「森林冰火人」一张系列卡，用 forest 位置） |
| 5-6 | `shanyi`, `shanyi-native`（hidden） | 闪翼双星 |
| 10 | `pvz-coop` | 植物大战僵尸（原版网页联机） |
| 11 | `pvz2-gardendless` | 植物大战僵尸2 Gardendless（与 pvz-coop 相邻，无其它游戏插在中间） |
| 20-25 | `retro-double-edged`, `retro-bad-ice-cream`, `retro-rotate-racer`, `retro-chaos-faction`, `retro-magic-monster`, `retro-dino-run`（hidden） | 经典 Flash 连续 |
| 26 | `great-race` | 生死时速，单独在其后（去掉与 retro-magic-monster 的 25 平局） |
| 27 | `bomb-it-7` | Q版泡泡堂7（原无 order，补 27） |
| 28 | `bleach-vs-naruto` | 死神 vs 火影（原无 order，补 28） |
| 31-32 | `badminton-two`, `boxhead-two` | 羽毛球 / 僵尸危机 |
| 40 | `tank-trouble` | 迷宫坦克 |
| 41 | `platform-brawl`（hidden） | 云台乱斗（保持 listed:false） |

验证（`local/pvz2-gardendless/dev/order-check.mjs`）：
- `loadGameManifests({dir:'config/games'})` 返回 21 条，顺序为 `forest, light, ice, crystal, shanyi, shanyi-native, pvz-coop, pvz2-gardendless, retro-double-edged, retro-bad-ice-cream, retro-rotate-racer, retro-chaos-faction, retro-magic-monster, retro-dino-run, great-race, bomb-it-7, bleach-vs-naruto, badminton-two, boxhead-two, tank-trouble, platform-brawl`。
- 本地 `startGameLobby` 的 `/api/games`（200）只列出本机 `local/private-games` 已安装的游戏，顺序 `shanyi, pvz-coop, pvz2-gardendless, retro-double-edged, retro-bad-ice-cream, retro-rotate-racer, retro-chaos-faction, retro-magic-monster, great-race, tank-trouble, gomoku, aeroplane, richman-party`（末尾三个是 library 的桌游 `tables`/`richman`，不在 config/games；缺少的 manifest 游戏因本机无私有包目录而被 catalog 跳过）。**完整 21 条顺序以 `loadGameManifests` 为准**；部署机上装齐私有包后 `/api/games` 即按上表返回。
- `tests/game-adapter.test.mjs` 的 `manifest order controls lobby ordering`、`tests/game-catalog-manifests.test.mjs` 等不受影响（使用临时 manifest）；`tests/pvz2-platform.test.mjs` 增加 15 条断言。

### 8.2 PvZ2 大厅关卡入口（`adapters/pvz2-gardendless/web/levels.json`，15 条）

| id | name | title |
| ---: | --- | --- |
| 0 | egypt1 | 神秘埃及 第 1 天 |
| 1 | egypt2 | 神秘埃及 第 2 天 |
| 2 | egypt3 | 神秘埃及 第 3 天 |
| 3 | pirate1 | 海盗港湾 第 1 天 |
| 4 | cowboy1 | 狂野西部 第 1 天 |
| 5 | kongfu1 | 功夫世界 第 1 天 |
| 6 | future1 | 未来世界 第 1 天 |
| 7 | dark1 | 黑暗时代 第 1 天 |
| 8 | beach1 | 巨浪沙滩 第 1 天 |
| 9 | iceage1 | 冰河世界 第 1 天 |
| 10 | lostcity1 | 失落之城 第 1 天 |
| 11 | sky1 | 天空之城 第 1 天 |
| 12 | dino1 | 恐龙危机 第 1 天 |
| 13 | modern1 | 摩登世界 第 1 天 |
| 14 | eighties1 | 摇滚年代 第 1 天 |

- `type` 均为 `coop`；lobby URL 的 `level` 传数值索引（0..14）；`coop.js` 运行时 `fetch('./levels.json')` 按索引取 `name`（兼容直接传 `egypt1` 等字符串；旧 3 关仍兼容）。
- `server/game-catalog.mjs` 的 `flashLevels` 现在仅在条目带 `title`/`name` 时透传这两个字段（否则维持 `{id,order,type,time}` 旧形状，`tests/game-catalog.test.mjs` 的 temple 断言不变）；`publicCatalog` 原样转发，大厅 `cooperativeLevelName` 优先 `game.levels.find(...).title`，fallback `level.name`，再退回旧 `pvz2LevelNames`。
- `adapters/pvz2-gardendless/README.md` 已更新 15 条映射与 `levels-catalog.json` 说明。

### 8.3 `levels-catalog.json`（provision 生成，页内自由选关用）

`scripts/provision-pvz2-gardendless.mjs` 从 `local/pvz2-gardendless/site/assets/resources/config.json` 的 `paths` 扫描 `^levels/([a-z]+)(\d+)$`（纯数字天数；`cowboy22_1`、`lod_*`、`_demo`、`dangerroom` 等被忽略），按固定世界顺序生成：

```json
{"worlds":[{"id":"egypt","name":"神秘埃及","days":[1,...]}, ...]}
```

实测（`local/private-games/pvz2-gardendless/levels-catalog.json`，13 世界 / **499** 天）：

| world | 名称 | 天数 | days |
| --- | --- | ---: | --- |
| egypt | 神秘埃及 | 35 | 1-35 |
| pirate | 海盗港湾 | 35 | 1-35 |
| cowboy | 狂野西部 | 35 | 1-35 |
| kongfu | 功夫世界 | 48 | 1-48 |
| future | 未来世界 | 35 | 1-35 |
| dark | 黑暗时代 | 30 | 1-30 |
| beach | 巨浪沙滩 | 42 | 1-42 |
| iceage | 冰河世界 | 40 | 1-40 |
| lostcity | 失落之城 | 42 | 1-42 |
| sky | 天空之城 | 32 | 1-32 |
| dino | 恐龙危机 | 42 | 1-42 |
| modern | 摩登世界 | 41 | 1-31, 35-44（原始数据缺 32-34） |
| eighties | 摇滚年代 | 42 | 1-42 |

- 该文件加入 `generated`（全量与 `--sync` 都写；`--sync` 删除多余文件时保留），自动进入 manifest 的 `fileCount/bytes/files` 与顶层 `levelsCatalog`；**不**并入大厅 `levels.json`，也不是 lobby 列表。
- provision 实测（第三轮最终版 `coop.js` 102,591 B 后 `--sync`）：written 1，fileCount **8341**，bytes **520,596,564**，coopSha `2b66d151…`，levelsCatalog `worlds 13 / levels 499`（此前 70,149 版为 bytes 520,564,122）。
- `static-check.mjs` 与 platform verify 8b 均确认 `/pvz2-gardendless/levels-catalog.json` 200、`application/json; charset=utf-8`、`no-cache`、13 世界/499 天；`/pvz2-gardendless/levels.json` 200、15 条。
- coop-core 第三轮契约（已完成并验证）：coop.js 运行时 `fetch('./levels-catalog.json')`（失败回退 egypt1-3）与 `fetch('./levels.json')` 按索引/id 取 `name`；新帧 `cursor`/`restart`/`switchLevel`；新 DOM `#coop-restart-btn`/`#coop-level-btn`/`#coop-level-panel`（`.coop-level-day[data-level]` 499 个按钮）/`#coop-level-close`/`#coop-cursor-layer`/`#coop-remote-cursor`/`#coop-remote-cursor-label`；`window.__coop.remoteCursor()/switchLevel()/restartLevel()`、`state().currentLevelId/awaitingNewLc/restartCount/switchCount/transitionError/lang/peerLeftCount/cursor`；默认中文（`lang=1`）；结算后 `sendIntent` 仅放行 `restart/switchLevel`。平台 verify 9a2 探测：`lang=1`、`currentLevelId=egypt1`、面板 499 按钮含 egypt1/pirate1/lostcity5、按钮 pointer-events auto、光标层 none。

### 8.4 第三轮验证与产物

- `node scripts/provision-pvz2-gardendless.mjs --sync`：fileCount 8341 / bytes 520,596,564 / coopSha `2b66d151…` / levelsCatalog 13 世界/499 天。
- `node local/pvz2-gardendless/dev/static-check.mjs`：**PASS**（含 levels-catalog 13/499、levels.json 15）。
- `node local/pvz2-gardendless/dev/order-check.mjs`：manifest 21 条顺序见 §8.1；本地 `/api/games` 顺序见 §8.1。
- `node scripts/verify-pvz2-gardendless-room.mjs --port 19653`：**PASS**（09:52，最终 coop.js；15 关卡卡中文 title、8b catalog 13/499、9a2 round-3 探测（lang=1、499 选关按钮含 egypt1/pirate1/lostcity5、restart/level 按钮、cursor 层）、9a-9f、consoleErrors 0、errors 0、badResponses 0；断线窗口 6 条音频错误归 `offlineConsoleErrors`；assets 732/720；snapshots 70→225）。
- `node --test tests/pvz2-match.test.mjs tests/pvz2-room-save.test.mjs tests/pvz2-platform.test.mjs tests/game-adapter.test.mjs tests/game-catalog-manifests.test.mjs`：**36 pass / 0 fail**；`python scripts/check_utf8.py`：**702 text files passed**。
- `local/pvz-deploy/pvz2-overlay.zip` 重建：**39 文件 / 711,684 B（zip 262,334 B）**，含全部 21 个 `config/games/*.json`、最新 `coop.js` 183,853 B 与 verify 9a2 脚本；`build-overlay-pvz2.mjs` 从 `config/games` 目录动态读取全部 manifest。
- `build-package-zip.mjs --check-only`：**通过**（fileCount 8341 / bytes 520,596,564 / coop sha `2b66d151…` / coopStub false）；私有包 zip 仍未打（按约定等 coop-core 最终版后由 lead 生成）。

## 9. 第四轮：房间存档（host 权威）服务端通道

### 9.1 协议帧（`server/pvz2-match.mjs`，socket `/pvz2-gardendless`）

| 方向 | 帧 | 行为 |
| --- | --- | --- |
| host(seat0) → relay | `{t:'save', data:<object|string>, rev:<number>}` | 仅 host 可发；不转发给 guest；`data` 必须是 JSON 可序列化对象（非数组/null）或字符串，序列化后 ≤ **200 KB**（`PVZ2_MAX_SAVE_BYTES = 200*1024`，整帧仍受 `MAX_MESSAGE_BYTES=256KB` 限制）。host 的 `rev` 仅参考；服务端/registry 权威自增（不会回退）。 |
| relay → host+guest | `{type:'room-save', data, rev}` | 保存成功后广播两席：host 作为保存确认（ack），guest 应用为存档。新席位 attach（紧接 `peer-joined` 后）或重连时，若有存档立即收到当前 `{type:'room-save', data, rev}`（`loadSave()` 首次读取，之后用内存最新值）。 |
| relay → 发送者 | `{type:'save-error', error}` | `host-only`（guest 发 save）、`save-invalid`（类型/序列化非法）、`save-too-large`（>200KB）、`persist-failed`（`onSave` 抛错）。仅发给发送者；不广播、不改变当前存档。 |
| guest(seat1) → relay | `{t:'save', ...}` | 拒绝（回 `save-error:'host-only'`），不持久化、不广播、不转发。 |
| 两席 ↔ relay | 其它文本 JSON / 二进制帧 | 原逻辑转发，不解析内容（`select`/`cell`/`cursor`/`restart`/`switchLevel`/`hello`/`snapshot`…）。 |

`createPvz2Match({levelId, playerNames, onEnd, loadSave, onSave})` 新回调：
- `loadSave: () => ({data, rev} | null)`（可同步/Promise；room-lobby 传 `() => registry.getRoomBlob(room.key, game.id)`）；首次 attach 时调用一次并缓存；保存后以内存最新为准。
- `onSave: async (data) => ({rev} | number | undefined)`；`data` 为规范化后的值（对象深拷贝或字符串）；返回 `{rev}` 时作为新版本号，否则中继自增（`当前 rev + 1`，起始 1）；若返回 rev 不大于当前（或 <1）则强制 `当前 rev + 1`。抛错 → host 收 `save-error:'persist-failed'`，不广播、当前存档不变。
- 保存串行化（promise 链），避免并发乱序；`inspect()` 新增 `saveRev`/`hasSave`。
- 未提供 `onSave` 时中继纯内存自增并广播（单测/开发用）。

### 9.2 持久化（`server/room-registry.mjs`）

- 存储位置：registry 文件（`rooms.json`）顶层 `blobs` 映射：`blobs[roomKey][gameId] = {data, rev, updatedAt}`；**不在** `room.saves` 里。旧 `rooms.json`（无 `blobs`）兼容加载；`blobs` 必须是对象。
- 新方法：
  - `setRoomBlob(key, gameId, data) -> {rev, updatedAt}`：校验房间存在（`ROOM_NOT_FOUND`）、gameId 格式（`GAME_ID_INVALID`）、类型/大小（`ROOM_BLOB_INVALID`/`ROOM_BLOB_TOO_LARGE`，200KB；对象走 JSON 规范化，字符串按 UTF-8 字节）；`rev = 旧 rev + 1`（从 1 开始）；`persist()` 沿用 queue + tmp + rename 原子写。
  - `getRoomBlob(key, gameId) -> {data, rev, updatedAt} | null`：返回克隆（对象用 `structuredClone`），房间不存在返回 null。
  - `deleteRoomBlobs(key) -> boolean`：删除该房间全部游戏 blob；`reconcileVacancies` 删除过期/回收房间时一并调用。
- 公开接口不泄露：`saves(key)` / `publicRoom(key)` / `list()` 不包含 `blobs`；`/api/rooms`（`registry.list()` 映射）与 `/api/games`（`registry.saves()`）实测不含 blob 内容；`lobby.publicState(..., {saves: registry.saves(key)})` 同理。现有 `saves[gameId]` 形状（`{levelId, round?, completed?, updatedAt}`）不变。
- 生命周期：pvz2 房间（`capabilities.save` 未声明、runtime 不在 `COMPETITIVE_RUNTIMES`）不会加入 `expiration` 的 `gameIds` 集合（不自动回收）；若房间因其它路径被 `reconcileVacancies` 回收，`deleteRoomBlobs` 同步清理。房间存档随 `rooms.json` 持久化，候选/生产切换与重启后保留。

### 9.3 lobby 接线（`server/room-lobby.mjs`）

pvz2 分支创建 match 时传入（`pvz2` 标志）：
```js
loadSave: () => registry.getRoomBlob(room.key, game.id),
onSave: async data => {
  const saved = await registry.setRoomBlob(room.key, game.id, data);
  return {rev: saved.rev};
},
```
其余 pvz2 流程（ticket 无 authority、tokenInFragment、`/pvz2-gardendless` 升级白名单）不变。

### 9.4 给 coop-core 的接入示例（下一轮页面侧）

```js
// coop.js：启动时监听中继的 room-save 控制帧并应用为房间存档
ws.addEventListener('message', event => {
  const m = JSON.parse(String(event.data)); // 文本帧
  if (m && m.type === 'room-save') {
    applyRoomSave(m.data, m.rev);          // 例：恢复花园/关卡/植物/阳光/商店/进度
    lastSaveRev = m.rev;
    return;
  }
  if (m && m.type === 'save-error') {
    console.warn('[coop] save rejected:', m.error); // host 可重试；guest 一般不会收到
    return;
  }
  // …原有 hello/start/snapshot/ended/cursor/peer-joined/peer-left/session-closed 处理
});
// host：房间存档变化时（进关/收阳光后/主菜单保存/商店购买/结算等）发送：
function saveRoomState(data) {
  if (role !== 'host') return;            // 只有 host 能发 save
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({t: 'save', data, rev: lastSaveRev || 0}));
}
// 新席位 attach：中继在 peer-joined 后自动补发当前 {type:'room-save', data, rev}，
// guest 也按上述 room-save 处理即可（页面无需主动请求 loadSave）。
```
注意：`data` 为任意 JSON 对象/字符串（≤200KB）；`room-save` 是控制帧（无 `t` 字段），不要按游戏数据帧过滤掉；`save` 原帧不会到 guest；`rev` 以 `room-save` 返回为准。房间存档按 `room.key + gameId` 隔离，同一房间不同游戏互不影响。

### 9.5 测试与实测

- `node --test tests/pvz2-match.test.mjs tests/pvz2-room-save.test.mjs tests/pvz2-platform.test.mjs tests/game-adapter.test.mjs tests/game-catalog-manifests.test.mjs` → **36 pass / 0 fail**（`pvz2-match` 9→15：host save 持久化+广播、新 attach 收到 room-save、guest save 拒绝、非法/超限拒绝、onSave 失败、无 onSave 自增/字符串 save；`pvz2-room-save` 5：registry 存取/rev/持久化/不泄露、类型大小校验、过期清理 blobs、`/api/rooms`+`/api/games` 不含 blob、lobby 会话端到端 save→room-save→registry→重连补发）。
- `python scripts/check_utf8.py` → **702 text files passed**。
- 本地平台 verify（`--port 19653`，`09:52`，coop.js 仍 102,591 B / `2b66d151…`，未改 coop.js）：**PASS**（15 关卡卡、8b catalog 13/499、9a2 探测、9a-9f；`errors=[]`、`consoleErrors=[]`、`badResponses=[]`；断线窗口 6 条音频网络错误归 `offlineConsoleErrors`；assets 732/720；快照 70→225）。本次 coop.js 尚未发 save 帧，页面侧存档联调待 coop-core 下一轮。
- overlay 重建：`overlay5/` **39 文件 / 711,684 B**（新增 `server/room-registry.mjs`、`tests/pvz2-room-save.test.mjs`）；`pvz2-overlay.zip` **262,334 B / 39 条目**。`build-package-zip.mjs --check-only` 通过（私有包未变：8341 / 520,596,564 / coop `2b66d151…`）。
- 部署提醒：房间存档随 `rooms.json` 持久化（`blobs` 顶层字段），候选/生产切换与重启后保留；不要把这文件及 blob 暴露给静态托管/公开接口；若回滚到不含第四轮代码的旧 release，旧代码加载时会忽略未知 `blobs` 字段（兼容），再次升级仍可读。

## 10. 第五轮：coop-core 第四轮（主菜单/世界地图/选卡/房间存档/掉线检测）平台联调

### 10.1 平台侧修复：match 套接字 8KB 上限 → 512KB

`server/room-lobby.mjs` 的共享 `WebSocketServer`（`wssLobby`，同时承载 `/lobby` 控制帧与各 match 套接字）原 `maxPayload: 8192`。第四轮 `{t:'save'}` 帧约 17–24KB（`pp` 玩家档）以及较大的 `scene`/`resync`/`snapshot` 帧会被 `ws` 库直接以 **1009（message too big）** 关闭 → host 反复重连、`room-save` 永远不落盘（适配后首次 verify 复现：host ws 循环 `open, close:1009`，`state().save.pending=true`、`connStatus=reconnecting`）。
- **修复**：`maxPayload: 512*1024`；lobby 的 `ws.on('message')` 中加 `if (buffer.length > 8192) { ws.close(1009,'Invalid message'); return; }` 保留控制帧 8KB 上限。match 侧仍由 `server/pvz2-match.mjs` 限制单帧 `MAX_MESSAGE_BYTES=256KB`（save data ≤200KB），超限帧由 relay `close(1008)` 处理。对 pvz-coop/great-race/lockstep 等所有经 `wssLobby` 的 match 只放宽上限，不改变其协议。

### 10.2 verify 适配（round-4 主流程，`scripts/verify-pvz2-gardendless-room.mjs`）

- 7 步 `window.__coop.ready` 现在发生在主菜单（`state().phase==='menu'`、`scene=mainScene`），记录 `bootSaveRev`。
- **8c room-save**：读临时 `rooms.json` 的 `blobs[roomName.toLowerCase()]['pvz2-gardendless']`，等 host/guest WS 消息日志均出现 `room-save`；断言 `rev>=1`、`v=1`、`game`、`free`、`pp` 字符串、`hostName`、`room`、大小 ≤200KB（`--origin` 模式只校验 `room-save` 出现）。
- **8d0 主菜单同步 / guest 点击转发**：guest 真实鼠标点自己的 Play（`cc.find('Canvas/PlayButton')` 坐标 `(640,726)`）→ guest 捕获并转发 click intent → host 合成点击 → 两端 `worldMapScene`；`guestClickForwarded:true`（失败时 fallback host 点击并记录）。
- **8d 原生进关**：host 真实点 Egypt1 世界地图节点 → 两端 `inGameScene` → 等 host `state().phase==='choosing' && chooser.max>0` → host 用 `Cards.addCardByPlantTypeFromSeedbank()` 按 `[sunflower, peashooter, ...其余 seedList]` 选满卡槽（保证 9b/9c 的 index 0/1 语义）→ 等 guest 镜像同卡组 → 真实点击 `gameStartButton`（坐标不可用时 fallback `LevelPlay.component.letsRock()`）→ 双端 `gameStarted`、guest `frozen=true`。`--no-game` 只做主菜单握手，跳过 8c/8d/9a–9g。
- **8e 存档递增**：进入关卡后等 `host.save.rev > bootSaveRev` 且 `guest.save.appliedRev >= host.save.rev`。
- **9a/9a3**：HUD 首行状态（含「联机正常」+ 本席/对端昵称）与昵称行；`state().conn.status==='ok'`、rttMs 合理（0..5000）、`#coop-status` 文本含「联机正常」。
- **9a2**：新 DOM（`#coop-status`、`#coop-toast`、离线覆盖层节点按需创建）与 `state().conn/save/sceneSync/resync/chooser/choosing` 非阻塞探测；level panel 499 按钮。
- **9d2 双向光标**：host 真实鼠标移动 → guest `remoteCursor().vis && name===HOST_NAME`；guest 移动 → host `remoteCursor().vis && name===GUEST_NAME`。
- **9e 掉线检测/重连**：CDP offline → 等 host `paired=false`、`hostPaused=true`、`conn.status!=='ok'`、`#coop-offline-overlay` 显示（标题「队友已掉线，已暂停等待重连」）、`gamedTime` 间隔 1.2s 不变（冻结）；恢复网络 → 等 host `hostPaused=false && conn.status==='ok'`、resync 计数增加、guest 快照恢复、镜像收敛。
- **9e2 镜像篡改看门狗**：guest 销毁一个镜像植物节点 → 等 resync 计数增加（`reqCount`/`guestCount`）且镜像植物 id 集合恢复为 host 集合，记录 `#coop-toast`。
- **9f 结算呈现**（非阻塞）：host 发 `{t:'ended',result:'win'}` → guest `ended='win'`、overlay/标题/返回按钮在 overlay 内。
- **9g host 刷新读回存档**：host `reload()` 同 URL/token → 等新 host `ready && phase==='menu' && scene==='mainScene'`、`max(save.rev, save.ackRev) >= blobRevBefore`（本地读 `rooms.json`）→ 断言 coin（`localStorage['PvZ2_PlayerProperties'][0].coin`）保持；guest 跟随回 `mainScene`（`paired=true`、`ended=null`）。
- 10 返回房间（host HUD `#pvz2-return-lobby`）；最终 `errors/consoleErrors/badResponses` 为空（断线窗口音频网络错误归 `offlineConsoleErrors`；LAN reachability 噪声已在 console 过滤）。
- `--origin` 公网模式：不做 `rooms.json` 读取；8c 以 wsLog 的 `room-save` 为准，9g 以 reload 前后 host `save.rev/ackRev` 与 coin 为准；其余流程相同。超时已按公网放宽（boot 180s、选卡 30s、镜像 10–35s、reload 150s、guest 跟随 45s）。

### 10.3 实测（2026-12-18 11:20，`--port 19653`，coop.js 183,853 B / `89c52ecd…`）

- 平台 verify **PASS**（`dev/verify-full.log`、`dev/pvz2-verify-result.json`，`ok:true`；`errors=[]`、`consoleErrors=[]`、`badResponses=[]`；assets 538/538；断线窗口 2 条音频错误归 `offlineConsoleErrors`）。
- 8c：rev 1，`data` 23,040 B（v1/game/free/hostName/pp/room）；8e：rev 1→16、guest appliedRev 16；8d0：`guestClickForwarded:true`；8d：选卡 6 张（sunflower/peashooter/wallnut/potatomine/cabbagepult/bloomerang），guest 同卡组，Let's Rock → gameStarted；9b 向日葵 id 6（525/525）；9c 豌豆 id 7（425/425）；9d 僵尸 id 8；9d2 双向光标（向日葵队长/豌豆射手）；9e hostPaused=true、overlay 标题「队友已掉线，已暂停等待重连」、gamedTime 12.09→12.09、恢复后 resync 1→4、镜像 [6,7]；9e2 篡改 → resync 4→5、toast「同步已修正 (#5)」、镜像 [6,7] 恢复；9f 结算呈现；9g host reload：rev 20→22、coin 20000 保持、guest mainScene/paired；10 返回房间。
- 独立 dev 检查 `room-save-isolation.mjs --port 19663`：**PASS**（Room A rev 1→2 带 marker；Room B rev 1、`data.room=ISOB-…`、无 A marker；`/api/rooms` 不含 marker）。
- 回归：`node --test ...` 36 pass / 0 fail；`check_utf8.py` 702 files。
- overlay 重建：`overlay5/` **39 文件 / 711,684 B**（含 room-lobby 修复、room-registry、verify 第四轮适配、room-save 测试、coop.js 183,853 B），`pvz2-overlay.zip` **262,334 B / 39 条目**；`build-package-zip.mjs --check-only` 通过（私有包 bytes 520,677,826 / coop `89c52ecd…`，zip 未打）。

### 10.4 发布 runbook（release `20261218-pvz2-e`）

1. 上传 `pvz2-overlay.zip`、`pvz2-gardendless-package.zip`（发布时由 `node local/pvz2-gardendless/dev/build-package-zip.mjs` 生成，当前未打）和 ps1 套件（已把默认 release 改为 `20261218-pvz2-e`：`pvz2-candidate.ps1`、`stage-pvz2.ps1`、`refresh-pvz2.ps1`、`switch-pvz2.ps1`；`register-pvz2-candidate.ps1`/`stop-pvz2-candidate.ps1`/`rollback-pvz2.ps1` 不变）到 `D:\GameLobby\incoming\`。
2. `stage-pvz2.ps1`（从当前 release 复制出 `releases\20261218-pvz2-e`）→ `refresh-pvz2.ps1`（overlay → `releases\20261218-pvz2-e\app`；私有包校验 + 备份 `pvz2-gardendless.before-20261218-pvz2-e` + 移入）→ `register-pvz2-candidate.ps1`（`GameLobby-Pvz2Candidate`，19787/19788）。
3. 候选验收：`node scripts/verify-pvz2-gardendless-room.mjs --origin http://127.0.0.1:19787/`（或公网候选入口；保留 Host/Origin）。
4. `stop-pvz2-candidate.ps1` → `switch-pvz2.ps1`（备份指针、写 previous、原子替换、重启 `GameLobby-Lan`/`GameLobby-Public`）→ 公网 `verify-pvz2-gardendless-room.mjs --origin http://39.108.93.52:10011/`；失败用 `rollback-pvz2.ps1`。
5. 房间存档随 `rooms.json` 顶层 `blobs` 持久化（候选/生产/重启保留）；不要静态托管该文件；`/api/rooms`、`/api/games` 不暴露 blob（已测）。

### 10.5 coop-core 最终版确认

- coop-core 第四轮已定稿：**`coop.js` 183,853 B，sha256 `89c52ecd9656b890e55d251666cc56a940bb94d394f6ca9d5ac59c8f8259442e`**；`dev/verify-round4.mjs` **PASS 36/36（149.6s）**（pageErrs=[]、真实 console error 0；离线窗口 6 条音频/网络错误归 noiseConsole）。最终版相对 10:59 版（179,265 B）只加引擎异步 teardown 守卫（`WorldMap/WorldMapScene/LevelPlay` 原型包装、仅吞 `Cannot read properties of null|undefined`/`is not a scene`/`addRef` 的迟到 rejection 并记入 `state().warnings`）、`refreshSaveUi` 只写 `isValid && activeInHierarchy` 节点、guest `mainMenuReady` 守卫与离开 inGame 会话清理；协议/DOM/接口不变。旧 round1–3 契约脚本归档在 `dev/legacy/`（原路径为包装器）。
- 平台在最终版上重跑并 **PASS**（11:20，`--port 19653`，见 §10.3）：9a–9f、8c、8d0/8d/8e、9a3、9d2、9e2、9g 全部通过，`errors=[]`、`consoleErrors=[]`、`badResponses=[]`、assets 538/538；overlay 重建为 **39 文件 / 711,684 B**（zip **262,334 B**，含最终 coop.js）；`build-package-zip --check-only` 通过（8341 / 520,677,826 / `89c52ecd…`）；私有包 zip 按约定未打。
- 公网 `--origin` 尚未实跑；egyp2/切世界、商店多页签、传送带卡池等页面细项由 coop-core `verify-round4` 36 项与 `REPORT-COOP.md §11` 记录；平台 verify 以 egypt1 世界地图真实点击为主路径。
