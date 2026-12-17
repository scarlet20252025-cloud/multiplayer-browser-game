# pvz-coop：植物大战僵尸（原版 GOTY 网页联机）

本适配器把**原版植物大战僵尸 GOTY（PopCap 1.2.0.1073 数据）**以 WebAssembly 方式搬进浏览器，并按
`LangQi99/pvz95-coop` 的**房主权威双端完整客户端**架构实现双人合作。它与旧版（江南 pvzjs 改版 + 客端只渲染快照）
完全无关——旧版已废弃下线。

## 架构

- **两端都运行完整游戏**：`PvZ-Portable`（C++20，LGPL-3.0-or-later，原版 GOTY 社区重实现）编译为 WASM；每个玩家浏览器里
  都是同一套完整客户端（渲染、输入、模拟、音频）。
- **房主权威**：0 号席（Host）运行 `HostSession`，校验并排序语义化操作（种植、收阳光/金币、铲除、玉米加农炮、
  种子选择、Dave 对话等），把接受的操作分配房主时钟；1 号席（Guest）运行 `ClientSession`，只提交意图，不发送原始点击。
- **同步**：会话开始（sessionId/seed/游戏模式/玩家档案）、关卡与随机状态、确定性时钟、周期棋盘哈希查分叉；每个玩家
  有独立的选卡/拿取状态和放置预览、彩色远端光标——对应融合版联机 mod 的合作语义。
  房主每个 tick 广播一次 `TickSync`（原来每 5 tick 一次），客机按已知目标 tick 连续推进，不再"卡住一帧→跳 5 帧"。
- **规则**：默认 `original`（原版数值）；`Ruleset.cpp` 中 `gActiveRuleset` 已从 `PVZ95` 改为 `ORIGINAL`。
- **标准页面**：`wasm/shell.html` 按仓库统一的游戏页结构重做——顶部 header（标题/副标题/房间名 + 复制邀请 + 返回房间）、
  左侧「房间玩家」面板（两名玩家在线状态、房间号、连接状态、本局状态）、中间 4:3 舞台（加载卡片/封面/进度条 + 画布）、
  右侧「玩法/操作」说明、底部状态行。原上传 UI 只在 `?assets=upload` 调试时出现；生产入口直接显示带封面的加载卡片，
  不会闪现 PvZ Portable 上传页。
- **快速首次加载**：`main.pak` 在私有包里拆成 4 个分片（`assets/main.pak.part0..3`，清单带 `parts`/`sizes`），
  shell 并行下载 4 个分片后再拼接写回 MEMFS `/main.pak`，单个分片失败自动重试（最多 3 次），不再因为断线整包重下；
  同一批并行下载 properties 与中文字体。站点静态服务对 PvZ 资产做 **gzip**（main.pak 分片 45.45→33.47 MB、wasm 8.07→2.53 MB、
  字体 2.10→1.17 MB、js 0.22→0.05 MB，合计首次传输约 37 MB，比原来的 ~54 MB 少约 1/3），并返回 `x-uncompressed-length`
  供进度条按解压后大小显示；进度文案带当前 MB/s。压缩缓冲按文件缓存在进程内，二次请求不再压缩；分片/字体/属性带 7 天缓存。
  实测（2026-12-17，本机 → 公网，退出码 0 的验收环境）：改前两个新页面并发首次加载 13.1 s；改后同条件 9.6 s
  （进度条实测 19.3 MB/s）。
- **自动加入 / 移除 LAN 菜单**：WASM 构建（`__EMSCRIPTEN__`）下不再创建 `Host LAN` / `Join Room` / `Auto Search` /
  `Ruleset` 按钮，也不绘制 LAN 状态文字；页面用 `-lan-host` / `-lan-join` 自动进入房主/客机角色，连接状态改由页面面板显示。
- **网站游客名**：shell 从大厅 URL 的 `names=A|B` 中按 `seat` 取本席位昵称，经 `pvzNetConfigure(url, role, name, nonce)`
  传入游戏；`LawnApp::Init()` 在加载存档后把它设为当前 `PlayerInfo`（已有同名档案则复用、旧名不同则改名、没有档案则自动创建，
  最多 12 个字符），因此不再弹 NEW USER 输入框，LAN 内的玩家名/光标标签与大厅游客名一致。
- **中文昵称**：WASM 构建启用 FreeType（`-sUSE_FREETYPE=1`），`TrueTypeFontFallback` 读取 `/fonts/fzse_gbk.ttf`。
  私有包附带 2.1 MB GB2312 子集字体（`assets/fonts/fzse_gbk.ttf`，shell 按 manifest 写入 MEMFS `/fonts/`），
  主菜单 "WELCOME BACK, 昵称!"、LAN 玩家名与光标标签都能显示中文昵称。
- **音频**：WASM 构建链接了 libopenmpt 静态库（Emscripten），背景音乐 `sounds/mainmusic.mo3` 可正常播放；音效由 SDL-Mixer-X 提供。
- **光标**：远端光标使用 15×22 的标准鼠标指针轮廓（暗色描边 + 彩色填充 + 淡阴影），名字标签在指针右侧（靠近边缘时自动翻到左侧、
  底边时上移）。旧版那个歪斜的自定义多边形已删除。菜单/选卡界面同样发送并绘制共享光标（不再只在草坪 Board 上显示）；
  页面状态条不再拦截画布点击（`pointer-events:none`）。
- **掉线检测 / 等待 / 可恢复**：
  - 中继 `server/pvz-match.mjs` 每 10 秒对两席 WebSocket 做 ping/pong；一个周期没有 pong 就断开并给另一方发 `peer-left`。
  - 客机 C++ 侧 `ClientSession` 断开（WebSocket close / `peer-left` / 握手失败）后不结束对局：`LanCoordinator` 保留同一
    `clientNonce`，每秒重试重连（`mMode` 保持 CONNECTED，棋盘冻结在掉线 tick）。
  - 主机 `HostSession` 断开 peer 时**保留 Lobby 席位**（同 `Hello` nonce 重连会回到原 playerId），`LawnApp` 进入
    `mLanWaitingForPeer`：暂停整局模拟并显示"队友掉线，等待重连"；重连成功后恢复。
  - 客机**刷新页面**会复用 `sessionStorage` 里按 `(room, seat)` 保存的同一 nonce（capability bit 0=0 表示本地无局内状态），
    主机识别后调用 `BeginLanGame` 确定性重开当前关卡，避免"客机回到菜单但主机还在旧局"。
  - 页面的 `#conn-banner`（不拦截点击）显示"队友掉线…等待重连" / "与主机连接中断，正在自动重连…"；刷新重连时主机日志为
    `peer reconnected id=1 caps=0`，页内自动重连为 `caps=1`。
- **后台标签降频提示**：`document.visibilitychange` 时在舞台上沿显示提示条（"页面在后台标签页时浏览器会暂停或降低游戏帧率，
  请切回本页继续游戏"），切回前台后底部提示离开时长与正在追赶同步；页面标题在后台显示 `⏸ 后台运行中`。
- **启动重试**：WebSocket 在建立前失败/关闭时，客端每 1 秒、主端每 1.5 秒自动重试；主端重试不再有 10 次上限。
- **浏览器传输**：`socket`/UDP 发现不可用。`src/Multiplayer/SocketEmscripten.cpp` 用一条 WebSocket 替代
  `TcpSocket/TcpListener`（`emscripten/websocket.h`）；`server/pvz-match.mjs` 是两席之间的二进制帧中继，并发送
  `peer-joined` / `peer-left` / `session-closed` 文本控制帧；`LanCoordinator` 在 `__EMSCRIPTEN__` 下跳过 UDP discovery，
  `StartJoining` 直接改走 WS（URL/token 由页面 `pvzNetConfigure()` 注入）。
- 页面通过 URL fragment 的 `token` 连接 `/pvz-coop?token=...`；来源与席位由大厅 `room-lobby.mjs` 的 match token 校验。
- 页面状态由 `pvzNetUiState()`（mode/reconnecting/hostWaiting/bridge/会话状态位）与 `pvzNetStatusText()` 暴露给左侧面板；
  每 500 ms 刷新一次。验收辅助导出：`pvzDebugLanMenuVisible()`（网页端必须为 0）、`pvzDebugTextWidth(text)`（校验中文回退字体）。

## 文件

| 路径 | 作用 |
| --- | --- |
| `protocol.mjs` | `PVZ_RUNTIME` / `PVZ_SOCKET` 等常量（`runtime: pvz-coop`） |
| `web/levels.json` | 大厅的关卡条目（单个「原版冒险」，具体关卡由房主在游戏内选择） |
| `wasm/pvz1-wasm.patch` | 相对上游 `LangQi99/pvz95-coop@a9c92b5` 的完整源码补丁（WASM 传输、原版规则默认、FreeType 中文字体、重连/等待、隐藏 LAN 菜单、逐 tick 同步、标准 shell 等） |
| `wasm/README.md` | 源码构建步骤（Emscripten 7.0.5 + FreeType port）与已知缺项 |
| `../../scripts/provision-pvz-coop.mjs` | 组装私有包：WASM 输出 + GOTY `main.pak`/`properties/` + 中文字体 + `levels.json` + manifest |
| `../../scripts/verify-pvz-coop-room.mjs` | 真实双浏览器 + 大厅验收（本机或 `--origin` 公网；含标准页面/中文名/断线等待重连检查） |

私有包结构（`local/private-games/pvz-coop`）：

```text
index.html            ← 构建的 wasm shell（标准游戏页 + 加载卡片 + 状态面板）
pvz95-coop.js / .wasm
assets/main.pak.part0..3  ← main.pak 的 4 个分片（并行下载后拼成 MEMFS /main.pak）
assets/properties/{default.xml,Layout.xml,partner.xml,partner_logo.jpg}
assets/fonts/fzse_gbk.ttf  ← GB2312 子集中文字体（启动时写入 MEMFS /fonts/fzse_gbk.ttf）
assets/manifest.json  cover.webp  levels.json  build-manifest.json  LICENSE-NOTE.txt
```

`index.html` 的自动加载器在 `?assets=upload` 时退回原上传 UI（本地调试用）；生产 URL 不带该参数，资源从同源
`/pvz-coop/assets/` 拉取（gzip；字体随 manifest 写入 `/fonts/fzse_gbk.ttf`）。游戏存档走浏览器 IndexedDB（shell 原有逻辑）。
右上角「返回房间」先同步存档（最多等待 1.2 秒）再回到 `/?room=<房间名>`（大厅会按已保存的 token 重新进入房间）。

## 已验收（2026-12-17 本机 / 公网 `20261217-pvz1-g`；前一版 `-f` 也通过同套验收）

`node scripts/verify-pvz-coop-room.mjs`（本机）与 `--origin http://39.108.93.52:10011/`（公网）覆盖：

- 大厅建房 → 加入 → 选「原版冒险」→ 确认 → 两端加载 56 MB 私有包（16 个文件；gzip 传输约 37 MB，4 分片并行下载；`game-mode`），加载遮罩隐藏；
- 标准页面断言：标题/房间名、两名玩家卡片（含中文昵称与「你」标记）、左右面板（房间玩家 / 玩法+操作）、舞台画布、
  「返回房间」按钮；`pvzDebugLanMenuVisible()==0`（网页端无 LAN 按钮）；`/fonts/fzse_gbk.ttf` 已写入 MEMFS（2,104,924 字节）
  且 `pvzDebugTextWidth('你好')>0`；后台标签提示条随 `visibilitychange` 切换；
- 自动加入：无需点击任何 LAN 菜单，标题画面点击后主端自动 Hosting、客端自动连接中继并握手
  （`host accepted player id=1` / `client connected player id=1`）；
- 游戏内档案名等于大厅中文昵称（`向日葵队长` / `豌豆射手`，无 NEW USER 弹窗）；
- 房主 START ADVENTURE → 广播 `SESSION_START`（mode 0）→ 客机应用同一会话 → 双方进入关卡 1-1 且状态一致；
  2 秒内主/客 `mBoardUpdateCounter` 增量比值 ≥ 0.8（客机帧推进跟得上房主）；
- 房主种下 Peashooter（plants 1、sun 150→50 两端一致）→ 点击自然阳光到共享阳光 100 → 客机种下第二株（plants 2、sun 0）；
- 背景音乐 `tune=1, disabled=0`；双向远端光标 `visible=1`；
- 断线等待/重连：对客机做 CDP offline → 主机 20 秒内出现"等待重连"横幅、`pvzNetUiState` hostWaiting 置位、棋盘更新计数
  在离线期间保持不变；恢复网络后客机自动重连（`client connected player id=1` 再次出现）、主机记录
  `peer reconnected id=1 caps=1`、等待状态清除、双方植物数与阳光一致；
- 点击「返回房间」回到 `/?room=<房间名>`。

## 已知缺项

- 除原版流程中游戏内菜单的“退出”外，返回房间按钮当前只做最多 1.2 秒的存档同步等待；弱网下建议先手动等待同步再离开。
- 铲子：教学关 1-1 在验收阶段尚未解锁铲子（`mShowShovel=false`），自动验收未覆盖铲除操作；更高关卡/教学推进后的铲除需另行验证。
- 选卡阶段：当前仅验收了 1-1 的固定卡组（只有 Peashooter），多卡选卡/互斥与完整卡组同步未自动化。
- GOTY 素材（`main.pak` + `properties/`）有版权；用户已确认随站点私有包分发，不能进 Git 仓库。中文字体为 SimHei 的 GB2312
  子集（非 ASCII 以外生僻字如 GBK 扩展区可能缺字形），同样只放进私有包。
- 游戏内档案名以大厅昵称自动生成（最多 12 字符）；大厅昵称超过 12 字符会截断显示。原版「重命名用户」功能仍在游戏内菜单里。
- 关卡由房主在游戏内菜单选择（大厅只提供一个入口）；尚未实现“下一关/重开/返回大厅”的游戏内投票 UI。
- 掉线超过 60 秒（两席都无 WS 连接时中继 `EMPTY_END_MS`）或返回大厅后房间关闭，需要重新建房，不能续局。
- 客机**刷新页面**后的恢复分支（`caps=0` → 主机 `BeginLanGame` 确定性重开本关）已实现并有主机日志，但未纳入自动验收；
  自动验收覆盖的是页内断网重连（`caps=1` 续局）。
- 客机 2 秒窗内 `mBoardUpdateCounter` 与主机基本一致（本机 201/201、公网 200/201），但长时间对局后该计数器与主机存在
  累计偏移（计数器不是唯一的 sim tick 指标）；同步正确性以双方操作结果、共享阳光与游戏的周期状态哈希为准。
- 首局满帧率/弱网压力/4 人尚未做压力验证；当前按 2 人席位配置。浏览器窗口最小化或被完全遮挡时的后台降频无法绕过，只能由页面提示。
- 浏览器没有系统光标变更（`SexyAppBase::EnforceCursor` 在 Emscripten 下直接返回，避开 SDL2 WASM 的
  `Emscripten_ShowCursor` 崩溃）；远端彩色光标由游戏自己的绘制完成。
