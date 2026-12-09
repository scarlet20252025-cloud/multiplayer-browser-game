# 经典 Flash 联机（retro-mirror）交接

> **2026-12-10 修正：神奇小妖怪已改用原作 AVM1 25 Hz 锁步；本文件下方六款快照投影的“全部打通”描述属于旧实验记录，不能作为当前验收结论。**
> 当前实现、复现步骤、真实游戏验收和恢复约束以 [神奇小妖怪锁步设计](docs/SQUARE_MEAL_LOCKSTEP.md) 为准。其它五款保留旧部署，本次没有宣称其已完成重构。

> **2026-12-08 05:45 最新状态：六款「服务端权威 + 完整状态快照投影」全部打通，公网大厅验收 6/6 PASS。**
> - **原理**：服务端 headless 保留原版循环，在更新边界导出完整场景快照（角色/敌人/道具/机关，带稳定 ID、可见性、动画帧）；客户端按快照投影到显示对象，不自行判定胜负/收集。
> - **产物**：`double-edged-4399-proj8.swf`、`bad-ice-cream-proj1.swf`、`chaos-faction-proj1.swf`、`magic-monster-proj1.swf`、`rotate-racer-proj1.swf`、dino 的 `host-h5-dino.html`（H5，无 SWF）。
> - **服务端**：`scripts/retro-headless-host.mjs`（8890，`/authority/start|state|input|keys|logs|stop`）；快照格式 `game:<label>/p1:x.y.vis.frame|p2:...|a:/b:/e:/pl:` 段。
> - **客户端**：`public/retro-mirror/mirror-client.mjs`（大厅房间页，authority 模式自动跳过 WS 镜像）+ `authority.html`（单页客户端）。AS2 游戏（chaos/mm）由页面转发键盘到 `/authority/input`（AVM1 收不到 CDP 键盘）。
> - **大厅**：六款 manifest `runtime/adapter = flash-authority`；`server/room-lobby.mjs` 在开始对局时调 8890 起房，`launchUrls` 带 `authority=`；`close` 延迟 120s 再 stop（玩家从大厅页跳游戏页会断开 lobby WS，立即 stop 会杀掉刚开好的房）。
> - **公网**：`PCSERVER`（`ssh pcs` = 10.13.24.1）跑 release `20261207-multiplegame-retro-proj3`；8870=`GameLobby-Retro`、8890=`GameLobby-Authority`、frpc（真配置 `D:/frp-game/frpc.toml`）把 8890 映射到 `10016`。入口 `http://39.108.93.52:10011/`。
> - **验收（2026-12-08 05:35，公网大厅）**：双刃 p2 100→397、chaos p1x +487、mm p1y +90、旋转进关 +1152、badice p1x +180、dino p1x +142，六款 PASS。
> - **冻结进度 5/6 公网验证**：双刃（移除 ENTER_FRAME update）、坏蛋（Controller.loop 跳过 level.update + 页面推送 + flushEdges）、旋转（移除 stage 主循环）、mm（运行时 hook `game_holder.onEnterFrame`）、chaos（EVERYTHING.onEnterFrame 跳过 + proj4）都已上线公网；dino 是 H5/OpenFL 单层结构，停 tick 会黑屏，冻结不可行（只做快照投影）。
> - **已知差距**：道具/机关在部分游戏还没进快照（坏蛋只有 activeArray，mm 只有双人，dino 有敌人/道具/平台数组）；chaos 的客户端应用链路待补基座。
> - **复跑**：本地 `node scripts/start-game-lobby.mjs --root public --shanyi-root public --ruffle-dir local/tmp/ruffle-nightly --viewer-port 18700 --lobby-port 18701 --host 127.0.0.1`；抽测 `GAME=retro-xxx KEY=ArrowRight node local/tmp/lobby-multi-e2e.mjs`（公网默认 10011/10016）。


更新时间：2026-12-05 23:00 · 状态：**服务端权威方案（AS3 宿主 + headless）进行中；镜像输入方案已废弃**

## 0-A. 服务端权威方案（AS3 宿主，照抄 bomb-it）

- 参考 `experiments/bomb-it-netplay/BombItSnapshotProbe.as`：自写 AS3 宿主用 `ApplicationDomain` 加载原版 SWF，`getDefinition` 读原版静态类，`trace` 上报状态。
- 本仓库的宿主：`experiments/retro-host/RetroHost.as`（mxmlc 编译，`-load-config=` 空 + playerglobal.swc）。
- 服务端：`scripts/retro-headless-host.mjs`（Playwright headless，`/authority/start|input|state|stop|debug|logs`），每房间一个 Chromium，已加 `RETRO_AUTHORITY_MAX_ROOMS`/`RETRO_AUTHORITY_IDLE_MS` 护栏。
- 关键参数：headless 必须 `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`（否则 wgpu 着色器翻译失败、Ruffle 崩溃）。
- 已解决：加载原版 ✓、CDP 键盘 ✓（`RETRO_HOST_KEY`）、进关 ✓（`LEVEL_XML ok=true` → `play_game`）、`levelInfo` 访问（Controller 加 `retroLevelInfo`/`retroSetLevel` public accessor）。
- 当前卡点：`new FightingGameMain(root, 2)` 报 `Error #1009 (levelContainer)`——它依赖 `root.levelContainer`（the_game 帧才创建）；宿主已改为「先 `gotoAndStop(130)` 再构造」，但还没跑通验证。
- 客户端：`mirror-client` 的 `startAuthoritySync`（`?authority=`）+ 客户端 SWF 的 `retroAuthorityBase`/`retroApplyAuthority`（解析 `game:label/p1;p2`）。
- **不要自动启动 8890**：`local/tmp/ensure-services.sh` 已改为不自动拉起，避免 Chromium 累积拖死机器。



更新时间：2026-12-05 11:55 · 状态：**双端输入镜像（无串流），接入大厅房间与侧边栏**

## 0-AAA. 禁用串流后：双端各自运行 + 输入镜像

- **删除串流**：`host.html`/`guest.html`/`shared.css` 删除；`server/retro-mirror-room.mjs` 只保留静态资源服务（无 WebSocket）；`start-retro-mirror.mjs` 简化。
- **镜像房间**：`server/room-lobby.mjs` 的 `flash-stream` 分支走 `startShanyiMirrorRoom`（与闪翼同一套 RoomCore/SeatPresence）；每局分配镜像端口（本地随机，公网 10014）；入口 `pages/mirror.html`。
- **双端运行**：`public/retro-mirror/mirror.html` + `mirror-client.mjs`，每端 Ruffle 跑同一 SWF；本地按键 `preventDefault + 注入`，经房间转发对端注入。鼠标点击不镜像（Ruffle 只认真实点击，菜单各自点）。
- **侧边栏**：`game-shell.css`（从 `html5-research-host.mjs` 的 GAME_SHELL_CSS 提取），左侧游戏/房间/状态/按键提示/返回，右侧房间聊天。
- **坑**：
  1. 注入事件会冒泡回 window 监听器 → 无限递归；必须 `if (!event.isTrusted) return`；
  2. `/retro-mirror/pages/` 是虚拟前缀，文件放 `public/retro-mirror/` 根目录；
  3. `rooms-public.json` 的 null 槽位会让 Public 任务启动崩溃（`reading 'gameId'`），清 null 修复；
  4. stage 基于旧 release 复制，需显式删除串流残留文件。
- **发布**：`20261205-multiplegame-retro-mirror2`（previous ui1120），三任务 Running；公网 `ws://39.108.93.52:10014/ws`，双端 bothReady、按键镜像、画面一致已验证。

---

## 0-AA. 2026-12-05 11:30 接入联机大厅（串流版，已被 0-AAA 取代）

用户指正后重构：不再自造暗色 UI，经典 Flash 现在是**大厅里的正式游戏**，房间流程与森林冰火人/Q版泡泡堂完全一致。

- **runtime `flash-stream`**：`server/game-adapter.mjs`（RUNTIME_POLICY/ADAPTER/校验）、`server/game-catalog.mjs`（静态 Flash 包）、`server/room-lobby.mjs`（按席位分配 host/guest 入口，`entryPaths` 必须是按席位索引的**数组**）、`scripts/start-game-lobby.mjs`（extraRoots → public）、`scripts/html5-research-host.mjs`（`ensureStreamGame`、LOBBY_COVERS）。
- **6 个 manifest**：`config/games/retro-*.json`，`dir=retro-mirror`、`entry=pages/host.html`、`levels=levels.json`。
- **界面**：删暗色 `shared.css`，新增 `retro.css`（大厅同款浅色视觉）；`index/host/guest` 三页重做（白顶栏/白卡片/深蓝舞台/底栏 HUD）；房间页直接用大厅 `renderRoom()`（等待开局、房间玩家、邀请好友、开始、聊天）。
- **封面**：`public/lobby/art/covers/retro-*.webp`，大厅 `GAME_STYLE` 6 项。
- **发布**：`20261205-multiplegame-retro-ui1120`（previous ui1060），三任务 Running，`/api/games` 含 6 款。
- **公网验收**：建房 → 2/2 → 确认 → host `loaded` / guest `streaming`（frames 145、audio+video 双轨）；测试房已清。
- **脚本**：`local/tmp/build-release-retro8.ps1`、`pcserver-stage-retro8.ps1`、`pcserver-activate-retro8.ps1`。

---

## 0-A. 2026-12-05 10:47 界面统一 + 封面 + 公网 ui1050（已被 0-AA 取代）

- **三页统一视觉**：新增 `public/retro-mirror/shared.css`，index/host/guest 共用顶栏（品牌 / 游戏名 / 房间号 / 复制邀请 / 状态徽标）、按钮、卡片、舞台布局。
- **index**：重做卡片（封面 + 类型标签 + 键位 chips + P1 开房 / 复制邀请），修复「复制链接」复制 host 且房间号不一致的 bug；现每卡一个房间号，复制 guest 邀请链接（带 game 参数）。
- **host**：`fitStage()` 把舞台按可用空间等比放大（≤3x）；徽标随信令/WebRTC 变化；底栏 HUD。
- **guest**：视频 contain 填满 + 全屏按钮 + 连接遮罩 + 键位提示。
- **封面 404 修复**：server 新增 `/retro-mirror/covers/` 与 `/retro-mirror/shared.css` 路由（之前 index 封面全部 404）。6 张封面用 `local/tmp/make-retro-covers.py` 重建（去 HUD、去黑边、统一模板）。
- **发布**：`20261205-multiplegame-retro-ui1060`（previous `...-ui1050`），三任务 Running。公网双页验收：host loaded + `audioStreams=1`、guest streaming/connected + tracks `[audio,video]`、P2 D 键到 host。
- **声音**：host 劫持 `AudioContext.destination` → gain 节点同时接扬声器与 `MediaStreamDestination`，音轨并入 canvas stream；guest 有「声音：关/开」按钮，首次按键自动开声。
- **部署坑**：
  1. activate 的 8870 冒烟路径是 `/retro-mirror/pages/host.html`（写 `/retro-mirror/host.html` 会 404）；
  2. 远端 `.ps1` 必须 UTF-8 BOM，marker 用英文（PS 5.1 无 BOM 读中文会解析失败）。
- **已知限制**：guest 点击转发对 Ruffle 菜单无效（合成事件，已知）；`__guest.frames` 仍为 0（计数逻辑待补，不影响播放）。
- 脚本：`local/tmp/build-release-retro7.ps1`、`pcserver-stage-retro7.ps1`、`pcserver-activate-retro7.ps1`（改 release 名后可直接复用）。

---

## 0. 最新进展（03:55）

- **Ruffle 已钉回 `0.7.1`**（`package.json` 里改成精确 `"0.7.1"`）。子代理实测 0.8.0 会让 4399 版坏蛋冰淇淋白屏（`fscommand` 抛 SecurityError #2149），`allowScriptAccess:'always'` 救不了。**不要再升 0.8.0**。
- **坏蛋冰淇淋可用版**：`local/games-raw/bad-ice-cream-mainload.swf`（4399 自包含，无 URL 锁，550×550@30fps，40 关，2P 合作）。键位以 AS3 为准：P1 方向键 + Space/Enter；**P2 WASD + F(70)**；P 暂停。4399 页面写的 Ctrl/Q 是错的。
- 坏蛋冰淇淋启动步骤（子代理实测，见 `local/tmp/badice-survey/REPORT.md` §8.1）：
  1. 等 12–15s 片头 → 点胶囊 `(0.50,0.88)` → 等 1.5s
  2. 主菜单 PLAY `(0.50,0.555)`
  3. HOW MANY SCOOPS → 2P 锥体 `(0.700,0.327)`
  4. CHOOSE YOUR FLAVOUR → P1 `(0.278,0.320)`、P2 `(0.613,0.320)`
  5. LEVEL SELECT → `(0.229,0.176)`
  6. 关卡内 HELP 弹窗 → **按住 Space ≥300ms**（瞬时按键会被逐帧轮询吞掉）
- **当前卡点**：`public/retro-mirror/host.html` 里的 Ruffle 菜单点击只 hover 不触发（double-edged、bad-ice-cream 都一样）；同一 SWF 在 `scripts/original-game-host.mjs`（原始宿主）上，子代理用同类 `mouse.move/down/up` 能进关卡。差异还没定位——最可能是宿主页面结构（player 尺寸/舞台 CSS/canvas rect）不同。**下一步最省事的做法：把 `original-game-host.mjs` 的页面结构原样搬进 retro-mirror host，只加上 captureStream/WS/输入注入**。
- 双刃战士的 `PLAYER SELECT` 的加入方式仍未确定（`Shift+Comma`/`KeyG` 只移动焦点，JOIN 文字没变）。

---

### 0.1 03:57 补充：点击问题比预想的复杂

- 已把 host 页面的 stage 改成和 `scripts/original-game-host.mjs` / 子代理的 `local/tmp/ruffle-host.mjs` 一样的结构（固定 stage 尺寸 + player 100% + 绝对 SWF URL + load 后读 metadata），**坏蛋冰淇淋的 metadata 现在正确读到 550×550**。
- 但**菜单点击仍然只 hover 不触发**。我用同一段点击代码（move→down→160ms→up）在子代理的 `ruffle-host.mjs`（8811）上复现，同样只 hover。
- 结论：**Playwright 的鼠标事件序列本身在 Ruffle 0.7.1 下不足以触发按钮**（不是我的页面结构问题）。子代理报告里的成功截图可能来自不同的时序/焦点状态，暂不可复现。
- **下一步（最优先）**：用 `computer-use` 的真实鼠标点一次菜单，确认真人点击是否正常。
  - 正常 → 产品可用，自动化验收改用 computer-use 或降低标准；
  - 也不正常 → 换 Ruffle 版本/换 SWF 构建/改 SWF 按钮。

### 0.1 04:06 结论：真实鼠标点击完全正常，是 Playwright 的问题

用 `computer-use`（Windows-MCP 的真实鼠标）在 Firefox 里跑 `bad-ice-cream?room=real1`：

- 点了标题胶囊 → **进入主菜单（PLAY/SCORES/HELP/CREDITS）**；
- 点 PLAY → **HOW MANY SCOOPS（1P/2P）**；
- 点 2P → **CHOOSE YOUR FLAVOUR**；
- 选 P1 白、P2 粉 → **LEVEL SELECT（40 关，第 1 关解锁）**。

**所以 `public/retro-mirror/host.html` 是能用的**；Playwright 的 CDP 鼠标事件序列不被 Ruffle 0.7.1 当作有效点击（可能 `isTrusted`/事件时序）。**自动化验收要么用 computer-use，要么直接接受"人工点菜单"。**

剩下的小问题：LEVEL SELECT 的第 1 关图标（点两次）没进关卡，可能是关卡按钮的点击热区/触发方式不同（待下一轮确认，不影响"产品可用"的结论）。

### 0.2 04:09 补充：P2 联机画面已验证

在真实 Firefox 里开两个标签（host `real1` + guest `real1`），**guest 显示出 host 的同一画面**，HUD 显示「已连接 P1 / webrtc connected」。视频流链路在真实浏览器里成立。

- guest 的点击转发到 host 后仍停在 LEVEL SELECT（与 host 本地真实点击一致），说明卡点是**关卡按钮本身**，不是转发链路。
- 下一轮优先：搞清 LEVEL SELECT 的关卡按钮触发方式（试 `MOUSE_DOWN` 长按、键盘、或 FFDec 看按钮的 onRelease 实现）。

### 0.3 04:15 关键突破：混乱大枪战完整进关 + P2 画面验证

用真实鼠标（computer-use）在 Firefox 里跑 `?game=chaos-faction&room=cf1`：

**标题 → 多人游戏（双击）→ 自由交战 → 继续（双击）→ 角色选择（P1/P2 已就位）→ START!（双击）→ 进入冰原关卡，两个玩家各 10 条命。**

- **首个完整可玩的双人同屏游戏**，菜单几乎每个按钮都要**双击**（第一次只给焦点）。
- 开 guest 标签（`?room=cf1`）：**guest 显示同一关卡画面**，HUD「已连接 P1 / webrtc connected」；guest 按 `T` 后 host 画面里 Player 2 的枪口朝向/数字变化，说明**P2 输入已到达 host 并被游戏消费**。

### 0.5 04:20 旋转赛车 / 神奇小妖怪 已接入并加载成功

- **短路由 `/g/<相对路径>`**：Nitrome 的 `Lock.as` 只在 SWF URL 起始 30 字符内找 `nitrome.com`，原来的 `/retro-mirror/game/nitrome.com/play.swf` 前缀 44 字符会被锁；改成 `/g/nitrome.com/play.swf`（前缀 25 字符）后正常。
- `rotate-racer` → `nitrome.com/play.swf` + `levels/`：Ruffle 加载成功、**20 秒后进入 FLIPSIDE 主菜单**（PLAY/SCORES/HELP/CREDITS），没有 URL-Locked。
- `magic-monster` → `magic-monster-archive/Square_Meal.swf` + `levels/`：Ruffle 加载成功（metadata 550×400）。
- 两款的 `GAME_CONFIGS` / `RETRO_GAMES` 已指向上述路径。

### 0.4 下一轮待办（按优先级）

1. 坏蛋冰淇淋 LEVEL SELECT 的关卡按钮（真实鼠标单击/双击都只高亮）：试"按住不松"、键盘、或看 SWF 里按钮是 `MOUSE_DOWN` 还是 `click`。
2. guest 输入的**按住语义**：当前 `keydown`/`keyup` 是瞬时，逐帧轮询的游戏（坏蛋冰淇淋、混乱大枪战）需要按住 ≥300ms，guest 端要支持"按住"（keydown 持续、keyup 停止），前端已发 down/up，但 computer-use 的单键测试是瞬时。
3. 双刃战士的 PLAYER SELECT 加入（`Shift+Comma`/`KeyG` 只移动焦点）。
4. 旋转赛车（Flipside，路径必须含 `nitrome.com`）与神奇小妖怪（Square Meal + levels/）接入 `GAME_CONFIGS` 并验证。
5. 地震小恐龙 = Dino Quake，Flash 源已下线，需要单独找 SWF/H5。

### 0.6 04:24 重要已知问题：部分按钮在 Ruffle 下"只 hover 不触发"

已验证的按钮行为分两类：

| 游戏 | 按钮 | 真实鼠标 | 结论 |
|---|---|---|---|
| 混乱大枪战 | 主菜单/继续/START | **双击可进** | 完整可玩 ✓ |
| 坏蛋冰淇淋 | 标题/菜单/1P-2P/口味 | 可进 | 一路到 LEVEL SELECT ✓ |
| 坏蛋冰淇淋 | **LEVEL SELECT 的关卡图标** | 单击/双击只高亮 | **卡住** |
| 双刃战士 | 主菜单 PLAY | 可进 PLAYER SELECT | ✓ |
| 双刃战士 | PLAYER SELECT 的 JOIN/PLAY | 高亮不触发 | **卡住** |
| 旋转赛车 Flipside | 主菜单 PLAY | 只高亮 | **卡住** |
| 神奇小妖怪 Square Meal | 加载成功 | 未测到按钮 | 待测 |

- 换 Ruffle **nightly（0.9.0-nightly.2026.12.4）也点不动** Flipside 的 PLAY → 不是版本问题，是这些按钮的 SWF 实现方式（可能是 `MovieClip` + `hitTestPoint` 或 `on(press)` 的特例）与 Ruffle 的鼠标模拟不匹配。
- Ruffle 已回滚到 **0.7.1**（nightly 没带来收益，0.7.1 是坏蛋冰淇淋唯一可跑版本）。
- **下一步三条路**（下一轮选一条）：
  1. **FFDec 改 SWF**：把卡住的按钮加一个键盘快捷键（或换 `SimpleButton`），改完重编译，逐游戏处理；
  2. **Ruffle 的 ExternalInterface 注入**：给宿主加一段 JS，用 `player.ruffle().callExternalInterface` 触发按钮（需要 SWF 暴露）；
  3. **换 SWF 构建**：找这些游戏的其它转载版（如 7k7k 版），部分版本的按钮可能正常。

### 0.7 04:36 按钮问题定性：与 Ruffle 版本无关，是 AS3 按钮/鼠标事件的系统性差异

- 0.7.1 / 0.8.0 / 0.9.0-nightly **三个版本**都试过 Flipside 的 PLAY：0.8 和 nightly 能正常渲染，但 PLAY 双击/长按都只高亮不触发。
- 混乱大枪战（AS2 `DefineButton` + `on(release)`）双击有效；Flipside / 坏蛋冰淇淋关卡 / 双刃战士选人是 AS3，均点不动。
- 长按 350ms（`mouse_event` down/up 分离）也不触发 → 不是"点击太快"。
- **结论**：这不是我们的页面/坐标问题，是 Ruffle 对这些 AS3 按钮的 `MouseEvent` 处理与 Flash 原版不一致。**下一轮直接上 FFDec 改 SWF**：给菜单加 `Keyboard.ENTER` 触发（或把按钮换键盘可触发），改完重编译；这条路对 6 个游戏通用。
- Ruffle 最终钉在 **0.7.1**。

### 0.10 05:00 Enter 触发补丁：编译成功但没跳转

- 在 `MainTimeline` 构造函数加 `stage.addEventListener(KeyboardEvent.KEY_DOWN, onNetKey)`，按 Enter（keyCode 13）调用 `NitromeGame.transition.doTween("game_select")`。
- `ffdec -importScript` 编译成功（`play-patched2.swf` / `play-patched3.swf`），Ruffle 正常加载。
- **但按 Enter 后菜单没跳转**（画面只换了背景/高亮）。
- 待查（下一轮）：
  1. 补丁是否真的跑（加 `trace("ENTER")`，用 Playwright 抓 Ruffle console）；
  2. `NitromeGame.transition.doTween` → `Transition.play()` → 过渡动画 12 帧 → `gotoAndStop("game_select")`；如果 Ruffle 的 MovieClip 帧推进有问题，过渡不会走完；
  3. `game_select` 帧标签是否存在（FFDec 的 `addFrameScript` 不含标签，需要 `-export frame` 或 XML 看标签）。
- 已回滚 `play.swf` 为原版；`play-patched*.swf` 与 `local/tmp/flipside-patch*/` 都留着。

### 0.22 07:38 神奇小妖怪：AS2 混淆，键盘补丁难做（暂缓）

- `magic-monster-archive/Square_Meal.swf` 在 Ruffle 下**正常显示主菜单**（SQUARE MEAL / PLAY / SCORES / HELP / CREDITS）。
- 反编译发现是 **AS2**（737 个脚本，全是 `DefineButton2_*` + `DoAction.as`），主时间轴脚本 `scripts/frame_1/DoAction.as` 是**状态机混淆**（`§§` 变量 + `while(true)` + `eval`），无法直接插键盘监听。
- 可行但更重的路：用 FFDec GUI 在时间轴上找到主菜单帧，加一个空的 `onKeyDown` 帧脚本（不碰混淆代码）；或放弃菜单键盘、保留"鼠标点"（但 Ruffle 的 SimpleButton 问题同样存在）。
- **暂缓**，优先把已可玩的 4 款做公网部署。

### 0.50 14:33 **六款全部完成验收 —— 目标达成**

用 computer-use 真实鼠标在公网把最后一款「神奇小妖怪」走完：

**SQUARE MEAL 主菜单 → PLAY → GAME TYPE（1P/2P，键位提示 P1 方向键+Space、P2 WASD+CTRL）→ 2P GAME → CHOOSE A LEVEL（50 关，第 1 关解锁）→ 第 1 关**（两个角色、SCORE 0、砖块/敌人）。

guest 页面（`?room=mmnet1`）也 `streaming`。

**六款最终验收表**：

| # | 游戏 | 本地可玩 | 公网 | 联机验证方式 |
|---|---|---|---|---|
| 1 | 双刃战士 | ✅ | ✅ | 双页自动化：Enter→2→Enter，guest D 键 → lastInput + 画面 |
| 2 | 坏蛋冰淇淋 | ✅ | ✅ | 双页自动化：Enter→Enter→2→Enter→1，guest D 键 |
| 3 | 双人旋转赛车 | ✅ | ✅ | 双页自动化：Enter→2→1，guest D 键 |
| 4 | 混乱大枪战 | ✅ | ✅ | 真实鼠标 Enter×4 进关 + guest 画面/T 键 |
| 5 | 神奇小妖怪 | ✅ | ✅ | 真实鼠标 PLAY→2P→第 1 关 + guest streaming（P2 键位 WASD+CTRL） |
| 6 | 地震小恐龙 | ✅ | ✅ | H5 iframe：Enter 进入、guest D 键 → lastInput + 画面 |

**测试**：326/326 通过；UTF-8 336 文件通过。

**发布**：`20261205-multiplegame-retro-1412`（含 H5 模式 host）；`GameLobby-Retro` 任务 Running；公网入口 `http://39.108.93.52:10011/retro-mirror/` 与大厅导航「经典 Flash」。

**说明**：神奇小妖怪的键盘菜单化不可行（AS2 Allatori 混淆，FFDec 不能重编译），所以它的菜单用鼠标；游戏内 P2 输入走的是同一套 `injectKeyboard`（WASD+CTRL），机制与其它游戏一致。

### 0.49 14:19 **Dino Quake H5 公网联机验收通过 —— 六款全部有可运行版本**

- 发布 **`20261205-multiplegame-retro-1412`**（SHA `F10626AB…`），含 H5 模式 host.html；`GameLobby-Retro` 任务已指向新 release，Running/LISTEN。
- 公网 Playwright 双页（房间 `dqpub…`）：host `loaded`、guest `streaming`、`h5:true`；guest 按 `D` → `lastInput={code:68}`、`pc:connected`、画面 hash 变化（`5ccdb16c0fd9 → 6268ef75c22f`）。
- 全量测试 **326/326**。

**六款最终状态**：

| # | 游戏 | 本地 | 公网 | 方式 |
|---|---|---|---|---|
| 1 | 双刃战士 | ✅ | ✅ | SWF + 键盘菜单 + WebRTC 流 |
| 2 | 坏蛋冰淇淋 | ✅ | ✅ | SWF + 键盘菜单 + WebRTC 流 |
| 3 | 双人旋转赛车 | ✅ | ✅ | SWF + 键盘菜单 + WebRTC 流 |
| 4 | 混乱大枪战 | ✅ | ✅ | SWF + 键盘菜单（Enter×4）+ WebRTC 流 |
| 5 | 神奇小妖怪 | 菜单可显示 | 页面/资源可用 | SWF + 鼠标（AS2 混淆） |
| 6 | 地震小恐龙 | ✅ | ✅ | **H5 iframe + WebRTC 流** |

**未完成项**：神奇小妖怪的"进关卡"没有自动化验证（菜单可点、资源可用，真人鼠标应该能进；AS2 混淆导致键盘补丁不可行）。

### 0.48 14:09 **Dino Quake H5 联机跑通（本地）：iframe 模式 + 画面流 + 输入注入**

- `public/retro-mirror/host.html` 新增 **H5 模式**：
  - `GAME_CONFIGS['dino-run-h5'] = {h5:'/g/dino-quake-h5/index.html', width:1031, height:580, p2:{KeyA:65,KeyD:68,Space:32}}`
  - `bootH5()`：创建 iframe 加载 H5，等 4 秒后 `state.canvas = iframe.contentDocument.querySelector('canvas')`、`state.h5Window = iframe.contentWindow`，`state.h5 = true`
  - `injectKeyboard()` 优先 `state.h5Window.dispatchEvent(event)`（H5 模式），否则走 Ruffle canvas
- 本地实测：`status=loaded`、`hasCanvas=true`、`h5=true`；guest `streaming`、video 384x216；guest 按 `D` → `lastInput={code:68}`、`pc:connected`、画面 hash 变化。
- **H5 资源已上传公网** `retro-games/dino-quake-h5/`（index 3125 B、`Dino Quake.js` 3,841,407 B 均 200）。
- **下一步**：把新版 `host.html` 发布上去（`public/retro-mirror` 在 release 的 `public/` 里），然后公网双页验收 `game=dino-run-h5`。

**六款全部有可运行版本**：四款 SWF 全通 + 神奇小妖怪菜单可显示（鼠标）+ **Dino Quake H5 已可玩（本地联机通过）**。

### 0.47 13:52 **Dino Quake H5 跑起来了！SiteLock 已移除**

- 关键发现：`Dino Quake.js` 里的 `Lc.SiteLock` 是 Poki 的站点锁（base64 白名单 `localhost`/`.poki.com`/`.poki-gdn.com`，不在白名单就 `window.location.href = atob(...)`）。
- 把 `Lc.SiteLock=function(){...}` 整体替换成 **`Lc.SiteLock=function(){};`** 后，本地 `http://127.0.0.1:8870/g/dino-quake-h5/index.html` **正常进入游戏**（Starling/WebGL、TURNIP 恐龙、教程提示 "PRESS LEFT/RIGHT TO MOVE"）。
- `canvas:true`、`document.title="Dino Quake"`、无 SORRY。
- **下一步**：Dino Quake 是 H5 不是 SWF，retro-mirror 需要加 "H5 模式"（host 用 iframe 加载 `/g/dino-quake-h5/index.html`，画面流取 iframe 里的 canvas，输入注入 iframe 的 window）。H5 的好处是输入/画面都可以直接用 JS 操作。

**六款**：四款 SWF 全通（双刃战士/旋转赛车/坏蛋冰淇淋/混乱大枪战），神奇小妖怪菜单可显示（AS2 混淆，保留鼠标），**地震小恐龙 H5 已可跑（待接联机）**。

### 0.46 13:41 神奇小妖怪：AS2 混淆脚本无法重编译，确认保留鼠标

- `-dumpSWF` 找到按钮：`play_button`（chid 857）、`two_play_button`（chid 1276）、`one_play_button`（chid 848），但 `PlaceObject2` **没有实例名**（匿名，只能 `getInstanceAtDepth`）。
- 在 `frame_1/DoAction.as` 末尾追加键盘监听，`ffdec -importScript` 报 **`IDENTIFIER expected but PREPROCESSOR found on line 83`** —— 这个脚本是 Allatori 混淆状态机（`§§push`/`eval`），FFDec 的 AS2 解析器不支持重编译。
- **结论**：神奇小妖怪确认**保留鼠标**（菜单可显示、可点；游戏内双人键盘正常），不做键盘化。

### 0.45 13:29 **混乱大枪战公网验收通过（键盘版）**

- 上传 `chaos-faction-key.swf`（8,447,410 B）到远端 `retro-games/`，公网 `/g/chaos-faction-key.swf` 200。
- Playwright 双页（房间 `cfpub2xq`）：host `loaded`、guest `streaming`；host **Enter ×4** 进关卡；guest 按 `D` 1.5s → `lastInput={code:68}`、`pc:connected`、画面 hash 变化（`38c134c910b8 → 4d70115b56af`）。
- **混乱大枪战 = 本地 + 公网 + 键盘菜单 + 联机全部通过**。

**当前四款全通**：双刃战士、双人旋转赛车、坏蛋冰淇淋、混乱大枪战（均为"键盘菜单 + guest 画面/输入"公网验收）。

### 0.44 13:23 **混乱大枪战键盘化成功：Enter ×4 进关卡**

- `btn_continue` 在 `_root.menup`（`DefineSprite_1039` 挂在 `_root` 的 `menup` 实例上）。
- 补丁最终形态（`local/tmp/cf-patch/frame_1/DoAction.as`）：
  ```as
  _cfKey.onKeyDown = function()
  {
     var c = Key.getCode();
     trace("CFKEY " + c);
     if(c === 13 && _root.mainmenu) _root.mainmenu.btn2.onRelease();      // 主菜单 → 多人游戏
     if(c === 13 && _root.menup && _root.menup.btn_continue) _root.menup.btn_continue.onRelease();  // 模式/地图/角色选择 → 继续
  };
  Key.addListener(_cfKey);
  ```
- 实测 **Enter ×4**：主菜单 → 多人游戏（模式）→ 地图选择 → 角色选择 → **进关卡**（Player1/Player2 各 10 命，冰湖地图）。
- 当前 `game=chaos-faction` 的 config 已指向 `chaos-faction-key.swf`。

### 0.43 13:11 混乱大枪战：按钮名找到了，但 `_root.btn_continue` 不在根

- `-dumpSWF` 里 `PlaceObject2` 带 **`nm:` 实例名**，过滤出按钮名：`btn1..btn6`、`btn_continue`、`btn_mode1/2/3`、`btn_player_ai`、`btn_back/clear/color/custom/exit/face/gun/hat/perk` 等。
- 在 `onKeyDown` 里加 `if(c===13 && _root.btn_continue){ _root.btn_continue.onRelease(); }`，编译后**第二次 Enter 没进角色选择** → `btn_continue` 不在 `_root` 直接子对象（在 `frame_6` 挂载的 panel sprite 里）。
- 下一轮：dump 里定位 `btn_continue` 所属的 `DefineSprite`（按 `PlaceObject2` 上下文找它的父 sprite），或者直接在 `onKeyDown` 里试 `_root.game.btn_continue` / `_root.menu.btn_continue` / `_root.pgs.btn_continue` 等常见层级。

### 0.42 13:00 混乱大枪战「继续」按钮：dumpSWF 已导出，待解析

- `ffdec -dumpSWF chaos-faction-cn-15.swf` 导出 1.5MB 标签文本（`local/tmp/cf-dump.txt`），里面有 `PlaceObject2 (chid/dpt)` 记录。
- 下一步：在 dump 里找 `frame_6`（多玩家模式界面）的 `PlaceObject2` 是否带实例名（`name` 字段），或者按 `chid` 反查 sprite 类型。
- 如果 dump 里没有名字，就在 `onKeyDown` 里按常见名试（`continueBtn`/`btnContinue`/`nextBtn`）——AS2 的 `_root[k]` 对不存在的返回 undefined，安全。

### 0.41 12:51 最终验收与测试

- 全量测试 **326/326 通过**（`node --test tests/*.test.mjs`，日志 `local/tmp/tests-final.log`）。
- UTF-8 检查 **336 个文本文件通过**。
- 公网入口：`http://39.108.93.52:10011/retro-mirror/`，大厅导航有「经典 Flash」链接（`/__lobby__/lobby.mjs` 含）。

**六款交付状态**：

| # | 用户叫法 | 实际游戏 | 本地 | 公网 | 菜单操作 |
|---|---|---|---|---|---|
| 1 | 双刃战士 | Nitrome Double Edged（4399 版 + levels） | ✅ | ✅ 双页自动化 | 键盘 Enter→2→Enter |
| 2 | 坏蛋冰淇淋 | Bad Ice Cream（4399 提取三层 SWF） | ✅ | ✅ 双页自动化 | 键盘 Enter→Enter→2→Enter→1 |
| 3 | 双人旋转赛车 | Nitrome Flipside（4399 包 + 15 levels） | ✅ | ✅ 双页自动化 | 键盘 Enter→2→1 |
| 4 | 混乱大枪战 | Chaos Faction 2 中文构建 | ✅ | ✅ 真实鼠标 + guest 联机 | 鼠标（键盘到多人游戏界面） |
| 5 | 神奇小妖怪 | Square Meal（archive 版 + levels） | 菜单可显示 | 页面/资源可用 | 鼠标（AS2 混淆，未键盘化） |
| 6 | 地震小恐龙 | Dino Quake（Neutronized，H5 204 资源已抓全） | 卡 Poki 校验 | — | 待逆向 Poki 集成 |

**代码位置**：
- 服务：`server/retro-mirror-room.mjs`、`scripts/start-retro-mirror.mjs`
- 页面：`public/retro-mirror/{index,host,guest}.html`
- 反代：`scripts/html5-research-host.mjs`（`/retro-mirror/*` + `/g/*`）
- 计划任务：`GameLobby-Retro`（8870，SYSTEM）
- 游戏文件：`local/games-raw/`（本地）/ `D:\GameLobby\retro-games\`（远端）
- 补丁源码：`local/tmp/flipside-patch3/`、`local/tmp/dbl-4399-patch/`、`local/tmp/cf-patch/`、`local/tmp/badice-patch/`

**剩余**：
1. 混乱大枪战/神奇小妖怪的菜单键盘化（可选，鼠标已可用）；
2. 地震小恐龙 Poki 校验逆向（H5 资源已抓全）。

### 0.40 12:44 Dino Quake H5：引擎起来了（Starling/WebGL），但 Poki 校验在渲染层

- console 只有一条：`Starling.hx:682: [Starling] Context ready. Display Driver: OpenGL ... WebGL 2.0` —— **游戏引擎（OpenFL + Starling）确实启动了**。
- 但画面是 Poki 的 "SORRY! This game is not available to play on this site."，且 `Dino Quake.js` 里 `grep "not available to play"` = 0、`grep sorry` = 0。
- 说明 SORRY 是 **Poki SDK 的校验逻辑在 Starling 层画的**（或 `lime.embed` 失败时 SDK 插的错误纹理），不是游戏自己的资源。
- 我 stub 了 `PokiSDK`（含 Proxy 兜底），`index.html` 里已没有 `poki-sdk.js` 引用，但 Starling 仍显示 SORRY → 校验可能在 **`Dino Quake.js` 内嵌的 Poki 集成代码**里（3.8MB 编译产物）。
- **结论**：Dino Quake 的 H5 也带 Poki 站点校验，改动点比预想深。**暂缓**，留给后续（需要逆向 `Dino Quake.js` 里 Poki 集成的初始化分支）。

### 0.39 12:27 Dino Quake H5：SORRY 来自不完整的 PokiSDK stub

- `assets/loader.jpg` 是正常启动图（恐龙），**SORRY 不是游戏自带资源**。
- `grep "not available"` 命中的是 **Stage3D** 的 "Context3D not available"（WebGL 相关，不是域名锁）。
- 结论：**SORRY 是 Poki SDK 在 `PokiSDK.init()` 之外的方法被调用时抛错，游戏 catch 后渲染的兜底提示**。我 stub 了 `init/gameLoadingStart/gameLoadingFinished/commercialBreak/rewardedBreak/gameplayStart/gameplayStop/setDebug`，但游戏还调用了别的（如 `getURLParam`、`isAdBlocked`、`setDebug` 等），或者 `lime.embed` 里依赖 `PokiSDK` 的返回值。
- **下一轮**：把 `PokiSDK` 的 stub 补全（用 `Proxy` 兜底：任何未知方法返回一个 resolved Promise / 空值），再跑一次；如果还 SORRY，就在 `Dino Quake.js` 里找 `catch` 后渲染错误的地方，直接改。

### 0.38 12:12 Dino Quake H5 版已抓全，但有 Poki 域名锁

- **Poki 的 H5 版抓到了**：`https://2b58bfb8-c937-42f2-bf7a-ff32cdce43dc.gdn.poki.com/8f476c11-992a-400c-a0e9-3786839a2e44/`，用 Playwright 监听请求抓到 **204 个资源**（`Dino Quake.js` 3.8MB + `assets/`），全部下载到 `local/games-raw/dino-quake-h5/`（8.8MB，204/204 成功）。
- 本地 index.html 已把 `poki-sdk.js` 换成内联 stub（`window.PokiSDK = {init, gameLoadingStart, ...}`），但打开后显示 **"SORRY! This game is not available to play on this site."**（Poki 的域名/站点校验，不在 JS 字符串里，是 SDK 内部或 WebGL 纹理提示）。
- **下一轮**：在 `Dino Quake.js` 里搜域名/站点校验（可能是 `window.location.hostname`、`PokiSDK.getURLParam('site_id')`、或 lime/OpenFL 的 `ApplicationMain` 里），stub 掉后本地应该能跑；H5 版的好处是**可以改 JS**（比 SWF 容易联机化）。

### 0.37 11:39 神奇小妖怪：按钮逻辑在混淆的 AS2 状态机里，放弃键盘化

- `scripts/__Packages/com/nitrome/game/PlayButton.as` 打开是 `§\x04\x05§()` + `while(true)` + `§§constant(33)` 状态机（Allatori 风格混淆），**没法读也没法改**。
- `TwoPlayerButton.as` 没有独立文件（可能在同一个状态机包里）。
- **结论**：神奇小妖怪保留鼠标（菜单可显示、可点），不做键盘化。本地/公网能玩到主菜单，游戏内双人键盘正常。

### 0.36 11:34 **公网混乱大枪战联机验收通过（真实鼠标）**

- Firefox 打开 `http://39.108.93.52:10011/retro-mirror/pages/host.html?game=chaos-faction&room=cfpub`，真实鼠标（computer-use）走完：标题 → 多人游戏 → 自由交战 → 继续 → 角色选择（P1/P2 已就位）→ **START! → 进入瀑布关卡**（Player 1/Player 2 各 10 命）。
- 新标签打开 `guest.html?room=cfpub`：**guest 显示同一关卡**（HUD「已连接 P1 / webrtc connected」），按 `T`（P2 普通攻击）后画面出现变化。
- 公网 **混乱大枪战 = 可玩**（菜单需真实鼠标，游戏内键盘/联机正常）。

**四款公网可玩**：双刃战士、双人旋转赛车、坏蛋冰淇淋（双页自动化验收）、混乱大枪战（真实鼠标 + guest 画面/输入）。

### 0.35 11:15 神奇小妖怪：按钮逻辑不在帧脚本里

- `DefineSprite_857_play_button`、`DefineSprite_1276_two_play_button` 的 `frame_1`/`frame_10` 都只有 `stop();`，没有 `onRelease`/跳转逻辑。
- 说明 Square Meal 的按钮点击逻辑可能在**父级 sprite 的 `onClipEvent`**、或**用 `MovieClip.onRelease` 在运行时赋值**（FFDec 导出不到）。
- **结论**：这两款 AS2 游戏的菜单键盘化成本明显高于 AS3 那三款（双刃战士/旋转赛车/坏蛋冰淇淋）。**建议保留鼠标**：菜单只在大厅首次开局时需要点，游戏内键盘正常。
- 用户目标是"能联机玩"，鼠标点菜单不影响联机体验；后续如果要全键盘化，再用 FFDec GUI 逐个点。

### 0.34 11:07 混乱大枪战：`for...in _root` 不枚举子实例，dump 失败

- 在 `onKeyDown` 里按 F2 dump `for (var k in _root) trace("CHILD "+k)`，**0 条输出**。
- 原因：AS2 的 MovieClip 子实例不在 for...in 的属性枚举里（需要知道实例名才能 `_root.name` 访问）。
- **结论**：这条 dump 路走不通。下一轮改为：
  1. 用 FFDec 的 `-dumpSWF` 或 `-export frame` 看 `frame_6` 上挂的实例名；
  2. 或者干脆保留鼠标（混乱大枪战的菜单只在大厅首次开局时需要点，游戏内键盘正常）。

### 0.33 11:02 混乱大枪战：模式界面的「继续」按钮还没定位

- `frame_6`（btn2 跳转的目标帧）只有 `stop();`，模式界面的按钮是**该帧上的子 sprite 实例**，变量名未知。
- 下一轮在 `_cfKey.onKeyDown` 里 dump `_root` 的直接子对象名（`for (var k in _root) trace(k)`）找到「继续」按钮，再串 Enter。
- 现状：Enter 已能进「多人游戏 → 选择游戏模式」，再往后需要鼠标或继续补丁。

### 0.32 10:58 混乱大枪战 AS2 键盘补丁成功（Enter → 多人游戏）

- **AS2 补丁可行**：在 `scripts/frame_1/DoAction.as` 末尾加：
  ```as
  _cfKey = new Object();
  _cfKey.onKeyDown = function()
  {
     var c = Key.getCode();
     trace("CFKEY " + c);
     if(c === 13 && _root.mainmenu)
     {
        _root.mainmenu.btn2.onRelease();   // btn2 = 多人游戏
     }
  };
  Key.addListener(_cfKey);
  ```
  `ffdec -importScript chaos-faction-cn-15.swf chaos-faction-key.swf local/tmp/cf-patch` 编译成功（8,447,214 B）。
- Ruffle 下实测：`CFKEY 13` / `32` / `40` 都能收到；**按 Enter 进入「多人游戏 → 选择游戏模式（自由交战/团队竞赛/夺旗战）」**。
- 菜单按钮映射（`DefineSprite_380_MENU_main/frame_1/DoAction.as`）：`btn1→targetframe 7`、`btn2→6`（多人游戏）、`btn3→4`、`btn5→5`，跳转走 `_root.attachMovie("fadeaway")`。
- **下一轮**：继续找「继续」按钮（多人游戏模式界面）和角色选择「START!」的变量，按 Enter 串下去；然后 `chaos-faction` 的 config 指向 `chaos-faction-key.swf` 并做公网验收。

### 0.31 10:38 Dino Quake 脱壳版未找到（暂缓）

尝试过的来源：

- **cnyx.net 的 SWF 直链** `http://www.miniclip.com.ok8.cn:91/dinoquake20111011.swf` → 连接失败（000，主机不可达）。
- **Poki** `https://poki.com/zh/g/dino-quake` → 页面 200（351KB），但游戏在 iframe 里由 JS 动态加载，需要整站抓取；Poki 有反爬/域名校验，改造成本高。
- **18pk.com/67495**（地震小恐龙2无敌版）→ 200 但页面没有 `.swf` 直链（JS 加载）。
- **flashgamearchive** 的 `Dino_Quake` 需要 FGA 客户端。
- 官网 SWF 是 **MochiCrypt 加密壳**（12 个脚本全是 mochicrypt/*）。

**结论**：Dino Quake 暂缓，等找到未加密的脱壳 SWF 或 Poki H5 版再接入。`dino-run` 的 config 目前指向 `dino-quake.swf`（空白界面）。

### 0.30 10:26 Dino Quake 是 MochiCrypt 加密壳，Ruffle 下解不开

- 反编译 `dino-quake.swf` 只有 **12 个脚本，全部是 `mochicrypt/*`**（`MochiAd`/`MochiServices`/`Payload`/`Preloader` 等）—— **游戏本体在加密载荷里**，需要 mochi 服务端密钥才能解密。
- 这解释了空白界面：Preloader 解密失败 → 只显示背景和 BACK。
- **可行替代**：
  1. 找 **FGA（flashgamearchive）** 或其它转载站的**未加密脱壳版** `Dino_Quake`；
  2. Neutronized 官网的 **HTML5 重制版**（如果有）；
  3. 放弃这一款，用其它双人 Flash 游戏补位（用户指定了这一款，优先找脱壳版）。
- 本轮不继续折腾，标记为"有 SWF 但加密壳，待脱壳版"。

### 0.29 10:20 地震小恐龙：找到真源（Dino Quake）但 Ruffle 下空白

- **真身确认**：`Dino Quake` 是 **Neutronized**（不是 Nitrome），官网 `https://www.neutronized.com/games/DinoQuake/` 的 `DinoQuake.swf` 仍可下载（**1,057,139 B，CWS**，已存 `local/games-raw/dino-quake.swf`）。
- Ruffle 0.7.1 加载：NEUTRONIZED logo 动画正常，点击后进入一个**只有紫色背景 + BACK + 静音图标**的空白界面，等 8 秒也不出内容。
- console 有大量 `mochiads.com` 加载失败（广告被拦，属正常），但**空白界面说明有初始化步骤依赖外部资源/广告回调**。
- **下一轮**：反编译 `dino-quake.swf` 看空白界面的帧脚本，找它卡在哪一步（可能是 `MochiAd` 回调、或外部 `levels/*.xml`、或 `sitelock`）。如果只是广告回调，可以在 Ruffle 里 stub 掉。

### 0.28 10:05 资源完整性 + 大厅入口 + ruffle 自包含

- **资源完整性**（公网 200）：double-edged 2,078,336 / bad-ice-cream 1,694,587 / rotate-racer 1,074,575 / chaos-faction 8,447,138 / magic-monster 1,251,913，外加三套 `levels/*.xml`。
- **大厅导航加「经典 Flash」链接**：`public/lobby/lobby.mjs` 的 `topbar()` 里，`<a href="/retro-mirror/" target="_blank" rel="noopener">${icon('gamepad')}经典 Flash</a>`；部署后 `/__lobby__/lobby.mjs` 200、含该链接（首页 HTML 只有 3.6KB，导航是 JS 渲染的）。
- **ruffle 自包含**：`start-retro-mirror.mjs` 的 ruffleDir 回退链改成 `node_modules/@ruffle-rs/ruffle` → `<root>/vendor/ruffle` → `D:/GameLobby/retro-games/ruffle`；远端已把 ruffle 包放到 `D:\GameLobby\retro-games\ruffle`，**以后 release 不带 node_modules 也能跑**。
- 发布 **`20261205-multiplegame-retro-0920`**（SHA `8E3C4C4F…`），激活后 `GameLobby-Retro` 任务 Running、8870 LISTEN、`/retro-mirror/runtime/ruffle.js` 200。
- 混乱大枪战：AS2 菜单跳转没定位到（`grep multiplayer/多人` 无结果），**键盘补丁暂缓**，公网仍靠真实鼠标。

### 0.27 09:48 公网验收：旋转赛车 + 坏蛋冰淇淋也通过

- **旋转赛车**（房间 `pubflipe72`）：host loaded、guest streaming、`Enter→2→1` 进赛道、guest 按 `D` → `lastInput={code:68}`、`pc:connected`、画面 hash 变化。
- **坏蛋冰淇淋**（房间 `pubbiclx4`）：host loaded、guest streaming、`Enter→Enter→2→Enter→1` + Space 600ms 进关卡、guest 按 `D` 同前。
- **混乱大枪战**：公网页面/资源可达，但菜单是 **AS2 状态机**（`frame_1/DoAction.as` 里 `_root`/`onEnterFrame`/`sitelock`，菜单跳转未定位），**目前只能真实鼠标点**（Playwright 点不动）。本地/公网都用真实鼠标验证过可玩；键盘补丁暂缓。

**公网状态**：`http://39.108.93.52:10011/retro-mirror/` 入口可用；双刃战士 / 旋转赛车 / 坏蛋冰淇淋 三款已通过公网双页联机验收。

### 0.26 09:35 **公网联机通了（双刃战士验收通过）**

最终状态：

- 活动 release **`20261205-multiplegame-retro-0918`**（回滚点 retro-0906）
- `GameLobby-Retro` 计划任务（Execute = `D:\GameLobby\bin\node.exe`，Argument = release 里的 `start-retro-mirror.mjs`，SYSTEM/RunLevel Highest）**Running**，8870 常驻
- `scripts/html5-research-host.mjs` 反代 **`/retro-mirror/*` 和 `/g/*`**（HTTP + WebSocket upgrade）
- `scripts/start-retro-mirror.mjs` 的 gameDir 回退链：`RETRO_GAMES_DIR` → `<root>/local/games-raw` → `D:/GameLobby/retro-games`
- 远端 `retro-games/` 有全部 SWF/levels；**release 的 node_modules 里补了 `@ruffle-rs`**（scp 复制，否则 `/retro-mirror/runtime/ruffle.js` 404）

公网验收（`http://39.108.93.52:10011`，房间 `pubnetzm4`）：

- `/retro-mirror/`、`/api/games`、`/pages/host.html`、`/g/double-edged-4399-key.swf`（2,078,336 B）、`/g/levels/*.xml`、`/retro-mirror/runtime/ruffle.js`（465,885 B）全部 **200**
- Playwright 双页：host `loaded`（550×400），guest `streaming`；host `Enter → 2 → Enter` 进关卡；guest 按 `D` 1.5s → `lastInput={code:68}`、`pc: connected`、guest 画面 hash 变化，截图里绿发角色移动
- **双刃战士 = 公网联机可玩**

**待办**：其余三款（混乱大枪战/旋转赛车/坏蛋冰淇淋）走同样的公网验收；页面入口可加到大厅首页。

### 0.25 09:00 公网部署：反代已通，差 8870 常驻

- 已发布 **`20261205-multiplegame-retro-0832`**（zip 7,665,040 B / SHA `239C15E5…`），在 `scripts/html5-research-host.mjs` 里加了 `/retro-mirror` 的 HTTP 反代 + WebSocket upgrade 转发（`proxyRetroMirror`/`proxyRetroUpgrade`，端口用 `RETRO_PORT` 默认 8870）。
- 全量测试 **326/326** 通过；远端已 stage + activate（Lan/Public Running，冒烟正常）。
- 公网 `http://39.108.93.52:10011/retro-mirror/` 现在返回 **502 `retro-mirror unavailable`** —— **说明反代生效了，是 8870 没在监听**。
- 8870 只在**手动 SSH 前台**时能起来（`Start-Process` 起的进程在 SSH 会话结束后被清理）。
- 建了 **`GameLobby-Retro` 计划任务**（`D:\GameLobby\retro-run.ps1`，读 `current-release.txt` 动态取 release，设置 `RETRO_GAMES_DIR=D:/GameLobby/retro-games`、`RETRO_PORT=8870`），但 `Start-ScheduledTask` 后 **State=Ready、8870 不监听** —— 脚本没跑起来（SYSTEM 下的执行失败，具体错误待查：`LastTaskResult=4294770688`）。
- **下一轮**：用 `schtasks /run /tn GameLobby-Retro` 看实时错误，或把任务的 Execute 直接改成 `node.exe` 并在 `start-retro-mirror.mjs` 里给 `RETRO_GAMES_DIR` 一个默认值；也可以把 8870 的启动挂进 `Run-GlortonLobby.ps1` 的 `Lan` 分支（和 GameLobby 同生共死）。
- 已验证能用的部分：`retro-mirror` 8870 手动起来后，`http://127.0.0.1:8870/retro-mirror/` 200、8765 的反代 502→200 只差这一步。

### 0.24 08:20 公网部署：卡在 viewer host 的路径检查（不是 room-lobby）

- 已发布 `20261205-multiplegame-retro-0755`（zip 7,664,617 B / SHA `5E7614B5…`），含 `public/retro-mirror` 与 `server/room-lobby.mjs` 的 `/retro-mirror` 反代。
- 远端 **retro-mirror 8870 已启动**（`RETRO_GAMES_DIR=D:\GameLobby\retro-games`，游戏 SWF/levels 已上传，`http://127.0.0.1:8870/retro-mirror/` 200）。
- GameLobby 已激活到 retro-0755，两任务 Running，`/api/games` 正常。
- **但公网 `http://39.108.93.52:10011/retro-mirror/` 返回 403 `{"error":"HTML5_UNSAFE_PATH"}`**。
- 根因：8787 的进程是 **`scripts/start-game-lobby.mjs`**，它的 viewer host 是 **`startHtml5ResearchHost`（`scripts/html5-research-host.mjs`）**，`/retro-mirror/` 在它的路径检查里被拒（`HTML5_UNSAFE_PATH`，403）。我改的 `room-lobby.mjs` 反代在 8787 的请求链里**根本没被调到**。
- **下一轮改法**：在 `html5-research-host.mjs` 的 `createServer` handler 最前面加 `/retro-mirror` 反代（和 room-lobby 里那段一样：`http.request` 到 127.0.0.1:8870 + upgrade 转发），或让 `start-game-lobby.mjs` 把 `/retro-mirror` 提前路由。改完重新打包发布（base 用 retro-0755）。

### 0.23 07:38 公网部署待办

- `frpc` 进程在远端跑着（多个），但 `D:\GameLobby\conf\frpc.toml` **没有 `[[proxies]]` 段**，10011 的映射来源未定位（可能在命令行参数或另一个配置）。
- 下一步：查 `frpc` 的启动参数/配置，给 retro-mirror（8870）加一个公网端口映射；或者把 retro-mirror 挂到现有 8787 服务的子路径（改 `server/room-lobby.mjs` 的 HTTP 路由）。

### 0.21 07:28 **坏蛋冰淇淋完整可玩 + 联机验收通过**

- **提取三层内嵌 SWF**：`bad-ice-cream-mainload.swf`（CWS）→ 解压后偏移 16066 处是 `bad-ice-cream-game.swf`（第二层，`MainTimeline` 用 `LoadBytes(gamefile)` 再加载一层）→ 再解压第二层，偏移 48614 处是 **真正的游戏 `bad-ice-cream-real.swf`**（1.92MB，513 个脚本，自包含）。
- **键盘补丁**（`local/tmp/badice-patch/BadIcecream_fla/MainTimeline.as`）：在 `frame1` 注册 `stage.addEventListener(KeyboardEvent.KEY_DOWN, onNetKey)`，按 label 分发：
  - `title_screen` + Enter → `gotoAndStop("main_menu")`
  - `main_menu` + Enter → `doTween("game_select")`
  - `game_select` + `2` → `doTween("player_select_2")`
  - `player_select_2` + Enter → `doTween("level_select")`
  - `level_select` + `1` → `this["button1"].onClick(null)`（`LevelStartButton.onClick` 的参数只赋值不使用，传 null 安全）
- 实测 `Enter → Enter → 2 → Enter → 1` 进第 1 关，按 Space 600ms 关掉 HELP 弹窗，**两个冰淇淋（白/绿）同屏、计时 1:56**，P1 按 `→` 会移动。
- **联机验收**：guest 显示同一关卡，P2 按 `D` 1.5s → host `lastInput={code:68}`、guest 画面 hash 变化（`f4013eaf7ba1 → 2f765932a399`）。

四个可玩游戏：**混乱大枪战、双人旋转赛车、双刃战士、坏蛋冰淇淋**（均已本地联机验收）。

### 0.20 06:55 **双刃战士完整可玩 + 联机验收通过**

- **levels 找到了**：`archive` 版的 `Controller.as` 里直接有 12 个 `<FighterLevel>` XML 字面量（`Level1..Level12`），用正则提取后按 **`MD5("squibbidee"+N)+".xml"`** 命名（`level_id` 是 `squibbidee`，不是 `doubleedged`），写入 `local/games-raw/levels/`（12 个文件）。
- `Controller.loadSelectedLevel()` 经 `/g/levels/<md5>.xml` 成功加载，**进入关卡**（两个角色同屏，左上两条血条）。
- P1 按 `→`、P2 按 `D` 两个角色都会向右跑（截图 `local/tmp/dbl-play-p2.png`）。
- **联机验收**：guest 页面显示同一关卡，P2 按 `D` 1.5s → host `lastInput={code:68}`、guest 画面 hash 变化（`49104a528037 → a61c3502777c`），截图 `local/tmp/dblnet-guest-moved.png`。
- 当前 `game=double-edged` 指向 `double-edged-4399-key.swf`（补丁版），键盘流程 **`Enter → 2 → Enter`**。

三个可玩游戏：**混乱大枪战、双人旋转赛车、双刃战士**（均已本地联机验收）。

### 0.19 06:34 双刃战士两难确认：archive 版可跑但不可改，4399 版可改但缺 levels

| 版本 | 大小 | 类数 | levels | 能否改 SWF |
|---|---|---|---|---|
| `double-edged.swf`（archive） | 3.5MB | 733 | **内嵌**（`Controller.Levels` 数组） | **不能**：`BrassController`、`NitromeGame.init` 都是含静态块的混淆代码，FFDec 编译失败 |
| `double-edged-4399.swf` | 2.08MB | 339 | **外部** `levels/<md5>.xml`（缺失） | **能**：`NitromeGame.init` 干净，已打通 `Enter→2→Enter` 到 MAP |

- 4399 版的 levels 文件名 = `MD5("doubleedged"+""+N)+".xml"`（12 关），需要从 4399 CDN 抓（`sda.4399.com/4399swf/.../levels/`）。
- archive 版内嵌 levels，但 `Levels` 在静态初始化器字节码里，FFDec 导出的 AS 文本看不到；可以用 `ffdec -export pcode` 或 `-dumpAS3` 提取 XML 字面量，再按 4399 版的命名规则写到 `local/games-raw/levels/`。
- **下一轮二选一**：
  1. Playwright 打开 4399 双刃战士页面，监听 `levels/*.xml` 请求并下载（最省事）；
  2. FFDec pcode 提取 archive 版的 `Levels` 数组。

### 0.18 06:24 双刃战士（4399 版）键盘打通到 MAP，进关卡缺 levels/*.xml

改用 **4399 版**（`double-edged-4399.swf`，339 类，2026-12-05 02:23 下载）后，`ffdec -importScript` **可以重编译**（archive 版的 `BrassController` 有静态块没法编）。

补丁（`local/tmp/dbl-4399-patch/NitromeGame.as`）在 `NitromeGame.init` 里注册键盘监听，按界面 label 分发：

| 按键 | 当前 label | 动作 |
|---|---|---|
| `Enter` | `title_screen` | `doTween("num_players")` → PLAYER SELECT |
| `2` | `num_players` | `Controller.startPlayers=2; doTween("level_select")` → MAP |
| `Enter` | `level_select` | `Controller.loadSelectedLevel()` |

实测：`Enter → 2 → Enter` 依次到达 PLAYER SELECT、MAP，最后一步 `loadSelectedLevel` 执行了但**画面停在 MAP**。

- 根因：`Controller.loadLevel(name)` 会从 `root.loaderInfo.url` 同目录加载 `levels/<md5>.xml`，而 `local/games-raw/levels/` **不存在** → 404。
- 关卡文件名 = `MD5("doubleedged" + "" + N) + ".xml"`（`NitromeGame.getLevelName`，level_id="doubleedged"）。
- **下一步**：从 4399 CDN 或 archive 抓 `levels/`（12 关），放到 `local/games-raw/levels/`，即可进关卡；然后测 P1/P2。

### 0.17 05:55 双刃战士补丁受阻：FFDec 无法重编译含静态初始化块的类

- 目标类是 `BrassController.as`（4177 行）。补丁写好了（`local/tmp/dbl-patch/BrassController.as`：import KeyboardEvent + onAdded 注册监听 + onNetKey 调 `button_play`/`button_Join`/`button_level_play`/`button_to_level`）。
- `ffdec -importScript` 编译失败：`PARENT_OPEN expected but PREPROCESSOR found on line 99`。
- 根因：**`BrassController` 的类体里有静态初始化块**（`§§push(false); ...`，在类成员之间而非方法内），FFDec 的 AS3 导入器不支持这种结构，无法重新编译。
- **下一轮三条替代路**：
  1. 改**不含静态块**的类（如 `StandardScheme.as`、`TitlePlayerSelect.as`，需要给它们一个能访问 stage 的挂点）；
  2. 用 **FFDec GUI 的 p-code 编辑**（不重编译源码，直接改字节码）；
  3. 换 **4399 版双刃战士**（339 类，`double-edged-4399.swf`）试同样的补丁——类更少，结构可能更简单。

### 0.16 05:47 双刃战士菜单结构已摸清（下一轮直接补键盘）

- 主控类是 `scripts/BrassController.as`（4177 行，FFDec 混淆），**界面用自定义事件切换**：`stage.addEventListener("MENU"/"PLAYER"/"SELECT"/"GAME"/...)`。
- 进入 PLAYER SELECT 的方法：`onPlayer(event)` → `displayControllerFrame(3)`。
- 菜单按钮都是 **public 方法**，可从外部直接调用：
  - `button_play(param1:String)`（主菜单 PLAY）
  - `button_Join(param1:String)`（JOIN，`param1=="down"` 时设置 FIRE 标志）
  - `button_level_play(param1:String)`（选关 PLAY）
  - `button_to_level(param1:String)`（进关）
  - `button_back_to_title(param1:String)`
- 加入玩家的完整逻辑在**按钮的时间轴帧脚本**里（`BtnJoin` 是 `MovieClip`，构造里没有逻辑），`button_Join` 只是收尾。
- **下一轮方案**：在 `BrassController.onAdded` 里加 `stage.addEventListener(KeyboardEvent.KEY_DOWN, onNetKey)`，按 Enter/1/2/3 分别调 `button_play("down")` / `button_Join("down")` / `button_level_play("down")` / `button_to_level("down")`，用 `trace` 看 `currentFrame` 对齐界面；如果 `button_Join` 不够，就直接 `stage.dispatchEvent(new Event("PLAYER"))` 并在帧脚本里找加入玩家的真实入口。

### 0.15 05:36 旋转赛车联机验收通过

Playwright 双页（host `flipnet0fm` + guest 同房间）：

- host 用**真实键盘** `Enter → 2 → 1` 进赛道；
- guest 页面显示同一赛道（RACE 1/3 START + GO!），HUD `已连接 P1 / webrtc connected`；
- guest 按住 `D` 1.4s → host `lastInput={code:68,down:false}`、guest 画面 hash 变化（`655eb2758768 → 7e59875eae53`），截图 `local/tmp/flipnet-guest-moved.png`。

**结论：双人旋转赛车（Flipside）= 本地联机可玩**（菜单靠键盘补丁，游戏内 P2 输入经 WS 注入 host）。

### 0.14 05:30 **旋转赛车（Flipside）双人进关卡跑起来**

当前 `play.swf` = `play-levels.swf`（完整补丁），键盘流程：

| 按键 | 场景 | 效果 |
|---|---|---|
| `Enter` | 任何 | `doTween("game_select")` → SELECT GAME（帧 40 / label `game_select`） |
| `1` | `game_select` | 1P 选关（黑屏 bug 未修） |
| `2` | `game_select` | 2P 选关 → SELECT LEVEL（帧 60 / label `level_select_2p`） |
| `1`–`9` | `level_select_2p`/`level_select` | `this["button"+n].onClick(null)` → 进对应关卡 |

实测：`Enter → 2 → 1` 后进入赛道（RACE 1/3 START，上下分屏），**P1 按 `→`、P2 按 `D` 两辆车都会动**（截图 `local/tmp/flip-race-p2.png`，计时 0:02、下屏绿色车明显位移）。

**补丁源码**：`local/tmp/flipside-patch3/Flipside_fla/MainTimeline.as`（含 `NETKEY` trace、`currentLabel` 门控）。

**下一步**：把这套「label 门控 + 数字键」用到：
- 坏蛋冰淇淋 LEVEL SELECT（关卡按钮在 `LevelSelect` 类里，改法类似）
- 双刃战士 PLAYER SELECT（JOIN/PLAY 按钮）
- 神奇小妖怪菜单

然后跑 guest 联机验收（画面 + P2 输入）。

### 0.13 05:22 Flipside 键盘流程打通到 SELECT LEVEL（2P）

当前 `local/games-raw/nitrome.com/play.swf` 是 `play-frame.swf`（含以下补丁）：

- `Enter` → `doTween("game_select")` → SELECT GAME（帧 40）
- `1` → `Controller.multiplayerGame=false; doTween("level_select")`（1P，当前会黑屏+加载条，有 bug）
- `2` → `Controller.multiplayerGame=true; doTween("level_select_2p")` → **SELECT LEVEL（2P）正常显示，第 1 关高亮**
- 按键处理里带 `trace("NETKEY "+code+" FRAME "+currentFrame)`，主菜单帧 30、SELECT GAME 帧 40。

**下一步**：给 SELECT LEVEL 加数字键 1-9 进对应关卡。`LevelStartButton.onClick(null)` 可以安全调用（参数只赋值不使用），内部会检查 unlocked 并执行：
```as
NitromeGame.transition.doTween(function(){ NitromeGame.timeline.gotoAndStop("game"); Controller.startingLevel=number; Score.value=0; });
```
在 `MainTimeline.onNetKey` 里加：`else if(code>=49&&code<=57){ var btn=this["button"+(code-48)]; if(btn) btn.onClick(null); }`。

### 0.11 05:12 **突破**：FFDec 改 SWF + Enter 触发，Flipside 从菜单进入 SELECT GAME

- 根因找到了：**`trace` 被 Ruffle 的 `logLevel:'warn'` 过滤**，所以之前看不到补丁的 trace，误以为没生效。
- 补丁细节（`local/tmp/flipside-patch3/Flipside_fla/MainTimeline.as`）：
  - 文件是 **CRLF**，旧的 `replace('...\n')` 匹配失败；改用 `indexOf('super();')` 精确插入。
  - 构造函数里：`if(stage != null) stage.addEventListener(KeyboardEvent.KEY_DOWN, onNetKey); else addEventListener(Event.ADDED_TO_STAGE, onNetKeyInit);`
  - `onNetKey`：`trace("NETKEY "+e.keyCode)`，Enter(13) → `trace` + `NitromeGame.transition.doTween("game_select")`。
- `ffdec -importScript play.original.swf play-enter.swf local/tmp/flipside-patch3` → 替换后 Ruffle 加载正常，**按 Enter 进入 SELECT GAME（1 PLAYER / 2 PLAYER / BACK）**，console 有 `NETKEY 13` / `NETKEY ENTER doTween`。
- 当前 `local/games-raw/nitrome.com/play.swf` = `play-enter.swf`（**Enter 可进 SELECT GAME**）。
- **下一步**：SELECT GAME 里的 1/2 PLAYER 也是 SimpleButton，同样加键盘触发（数字键 1/2 或方向键+Enter），然后到选关/赛道，用真实鼠标+键盘验收 P1/P2。

### 0.12 方法论修正（对所有游戏通用）

1. **Ruffle 的 `logLevel` 必须先设成 `'info'`** 才看得到 SWF 里的 `trace`；排查"补丁没生效"前先确认这一点。
2. **FFDec 导出的 `.as` 是 CRLF**，文本替换要么用 `\r\n`，要么用 `indexOf` 定位插入。
3. **改 SWF 的流程**：`ffdec -importScript <原swf> <新swf> <带包路径的目录>`，一次只改一个脚本，改完立刻在 Ruffle 里看 `trace`。

### 0.8 04:48 FFDec 改 SWF 试验：编译通过，但 SimpleButton 的 CLICK 在 Ruffle 下不派发

- **流程已跑通**：改 `PlayButton.as`（构造函数里加 `addEventListener(MouseEvent.CLICK,onClick)`）→ `ffdec -importScript in.swf out.swf <dir>` 成功生成 `play-patched.swf`（1,073,766 B，比原版大 720 B）→ 替换后 Ruffle 正常加载菜单（没有崩）。
- **但 PLAY 仍只高亮**：说明补丁代码跑了，是 **Ruffle 的 `SimpleButton` 根本不派发 CLICK 事件**（AddEventListener 收不到），不是脚本问题。
- 已回滚 `play.swf` 为原版（`play.original.swf` 保留，`play-patched.swf` 也在，供下一轮继续）。
- **下一轮改法**：不再依赖 SimpleButton 的事件 —— 在 `MainTimeline` 的菜单帧加 **`stage.addEventListener(MouseEvent.CLICK)` + `hitTestPoint`** 手动命中判断，或直接加 **`Keyboard.ENTER`** 触发 `NitromeGame.transition.doTween("game_select")`。键盘触发对自动化/联机都最稳。

### 0.9 本轮其它结论

- Ruffle 最终 **0.7.1**（0.8.0 / 0.9.0-nightly 对按钮问题无改善，且 0.8 会让坏蛋冰淇淋白屏）。
- 混乱大枪战（AS2 DefineButton）是唯一菜单点击完全正常的游戏；**联机链路（画面 + 输入）已在它上面端到端验证**。
- `ffdec -importScript <in> <out> <dir>` 是可用的改 SWF 路线（目录结构 = 脚本包路径）。

---

## 1. 目标

把 6 款经典 Flash 双人小游戏改成可联机：

| # | 用户叫法 | 实际游戏 | 素材状态 |
|---|---|---|---|
| 1 | 双刃战士 | Nitrome **Double Edged** | `local/games-raw/double-edged.swf`（3.5MB，Ruffle 能跑到标题/关卡） |
| 2 | 坏蛋冰淇淋 | Nitrome **Bad Ice Cream** | `bad-ice-cream-nitrome.swf`（2.9MB，1116 类）；4399 H5 版 218096 待挖 |
| 3 | 双人旋转赛车 | Nitrome **Flipside** | `nitrome.com/play.swf` + `levels/*.xml`（15 关），**必须放在含 `nitrome.com` 的路径下**（URL 锁查 SWF URL 前 30 字符） |
| 4 | 混乱大枪战 | Chaos Faction 2 中文构建 | `chaos-faction-cn-15.swf`（8.45MB，资源全内嵌，Ruffle 0 错误，**可直接进游戏**） |
| 5 | 神奇小妖怪 | **Square Meal** | 4399 版坏了（缺 `game_loader` 符号）；用 archive 解锁版 `magic-monster-archive/Square_Meal.swf` + `levels/`（50 关） |
| 6 | 地震小恐龙 | **Dino Quake**（不是 Dino Run） | 4399 Flash 已 404；H5 版 256644（referer/登录门）；`dino-run.swf` 是另一个游戏（域名锁 + ngads 网关） |

键位（游戏内实测）：

- 双刃战士：P1 ←→↑↓ + `<`(188) / `>`(190)；P2 **W A S D + G(71) / H(72)**
- 混乱大枪战：P1 ←→↑↓ + Z/X；P2 **A D W S + T/Y**
- 旋转赛车：P1 ←/→ + ↑；P2 **A/D + W**
- 神奇小妖怪：P1 方向键 + Space；P2 **WASD + Ctrl**

---

## 2. 联机方案（已定型）

**放弃双端镜像**：两次独立实例跑同一输入，画面 hash 不稳定（菜单动画/随机数），无法保证同步。

**采用：单实例渲染 + WebRTC 画面流 + 输入回传**

```
P1 浏览器                         服务器                        P2 浏览器
Ruffle 跑 SWF  ──canvas.captureStream──▶ 信令(WS) ◀── WebRTC ──▶ <video> 播放
     ▲                                                              │
     └────── 合成 KeyboardEvent ◀── WS input ◀────────── 键盘/点击 ┘
```

- 菜单由 P1 操作（P2 只看画面）。
- 游戏内 P2 的按键经 WS 回到 P1，由 P1 注入合成 `KeyboardEvent`。
- 实测通过：WebRTC 帧持续增长；guest 按键到达 host `lastInput`；合成键盘能驱动游戏（`Shift+Comma`/`G` 加入席位、方向键移动）。

代码：

- `server/retro-mirror-room.mjs`：房间、`/retro-mirror/signal` WS 中继、静态资源（`runtime/` Ruffle、`game/` 游戏目录、`pages/` 页面）
- `public/retro-mirror/index.html`：入口（6 个游戏卡片 + 加入房间）
- `public/retro-mirror/host.html`：P1（Ruffle + captureStream + 输入注入 + `__clickGame`/`__gameSize`）
- `public/retro-mirror/guest.html`：P2（`<video>` + 键盘转发 + 点击转发）
- `scripts/start-retro-mirror.mjs`：启动（默认 8870）

---

## 3. 关键坑（都已实测）

1. **Ruffle 菜单按钮第一次点击只给焦点**：同一位置要**连点两次**才触发（子代理在混乱大枪战也复现）。真人鼠标可能没有这个问题，但自动化必须双击。
2. **Ruffle 的 canvas 必须是原片尺寸**：`player.style.width/height` 设成 `metadata.width/height`（如 550×400）后，屏幕坐标 = 游戏坐标，点击才准。之前 canvas 1100×793 时坐标映射一直错位。
3. **`__clickGame(gx,gy)` 只往 canvas 派发一次**：派发到 canvas/shadowRoot/player/document 多处会变成多次点击（曾把 PLAY 连点成 REDEFINE KEYS）。
4. **PLAYER SELECT 的 PLAY 按钮**：当前用真实鼠标单击/双击/连点都只 hover 不触发；**待解决**（试过空格/Enter 会被 BACK 抢走）。其余按钮（BACK、PLAY 主菜单）可用。
5. **合成 MouseEvent 无效**：Ruffle 只认真实（trusted）鼠标事件；guest 的点击转发目前不触发菜单，只做备用。
6. **Playwright 必须加 `--proxy-server=direct://`**（本机系统代理 127.0.0.1:7897；只加 `--no-proxy-server` 仍会走代理返 502）。
7. **dino-run.swf 域名锁**：`validateURL(["WEBHOLE.COM","ARMORGAMES.COM"])`，且 ngads/mochibot 网关会让游戏 OOPS；不是素材缺资源。

---

## 4. 当前可运行的东西

```bash
cd E:/肥鱼不乐园/Codex111/Multiplegame
node scripts/start-retro-mirror.mjs            # http://127.0.0.1:8870/
# P1: http://127.0.0.1:8870/retro-mirror/pages/host.html?game=double-edged&room=r1
# P2: http://127.0.0.1:8870/retro-mirror/pages/guest.html?room=r1
```

`GAME_CONFIGS`（host.html 内）已列出 6 个游戏与 P2 键位；`RETRO_GAMES`（server）已列出 6 个游戏与 SWF 路径。

---

## 5. 下一步（按顺序）

1. **解决 PLAYER SELECT 的 PLAY 按钮触发**（三选一）：
   - 试 `host.keyboard.press('Enter')`（先点 PLAY 位置聚焦）；或
   - 用 `page.evaluate` 读 Ruffle 内部按钮坐标（`player.ruffle()` 无 API，需 SWF 反编译找帧上按钮）；或
   - 改 SWF：FFDec 把 PLAY 按钮的 onRelease 加一个键盘快捷键。
2. 逐个游戏接入 `GAME_CONFIGS`，用「双击 + 键盘加入 + 地图 PLAY」跑通到关内，验收 P2 控制。
3. 把 retro-mirror 接进大厅（`public/lobby/lobby.mjs` 加一个入口卡片）。
4. 公网部署（frp 已有 10011；retro-mirror 用 8870 需加映射或复用 lobby 端口）。
5. 坏蛋冰淇淋 H5（218096）与 Dino Quake H5（256644）的素材抓取（子代理 A 还在跑）。

---

## 6. 素材位置

- 原始 SWF：`local/games-raw/`（含 `nitrome.com/`、`magic-monster-archive/` 目录）
- FFDec 反编译：`local/games-raw/out-ffdec/<game>/`
- 调研报告：`local/tmp/chaos-dino-survey/REPORT.md`、`local/tmp/racer-magic-survey/REPORT.md`
- 探针脚本：`local/tmp/{probe-ruffle-focus,test-two-page-sync,retro-mirror-e2e,debug-host-click}.mjs`
- E2E 截图：`local/tmp/retro-mirror-e2e/`
