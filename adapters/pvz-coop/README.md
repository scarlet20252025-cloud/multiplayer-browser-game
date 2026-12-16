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
- **规则**：默认 `original`（原版数值）；`Ruleset.cpp` 中 `gActiveRuleset` 已从 `PVZ95` 改为 `ORIGINAL`。
- **网站游客名**：shell 从大厅 URL 的 `names=A|B` 中按 `seat` 取本席位昵称，经 `pvzNetConfigure(url, role, name)` 传入游戏；
  `LawnApp::Init()` 在加载存档后把它设为当前 `PlayerInfo`（已有同名档案则复用、旧名不同则改名、没有档案则自动创建，
  最多 12 个字符），因此不再弹 NEW USER 输入框，LAN 内的玩家名/光标标签与大厅游客名一致。
- **音频**：WASM 构建链接了 libopenmpt 静态库（Emscripten），背景音乐 `sounds/mainmusic.mo3` 可正常播放；音效由 SDL-Mixer-X 提供。
- **光标**：远端光标使用 15×22 的标准鼠标指针轮廓（暗色描边 + 彩色填充 + 淡阴影），名字标签在指针右侧（靠近边缘时自动翻到左侧、底边时上移）。旧版那个歪斜的自定义多边形已删除。
- **启动重试**：WebSocket 在建立前失败/关闭时，客端每 1 秒、主端每 1.5 秒自动重试（最多 6/10 次），避免服务重启瞬间的握手失败把游戏卡死在“等待连接”。
- **浏览器传输**：`socket`/UDP 发现不可用。`src/Multiplayer/SocketEmscripten.cpp` 用一条 WebSocket 替代
  `TcpSocket/TcpListener`（`emscripten/websocket.h`）；`server/pvz-match.mjs` 是两席之间的二进制帧中继，并发送
  `peer-joined` / `peer-left` / `session-closed` 文本控制帧；`LanCoordinator` 在 `__EMSCRIPTEN__` 下跳过 UDP discovery，
  `StartJoining` 直接改走 WS（URL/token 由页面 `pvzNetConfigure()` 注入）。
- 页面通过 URL fragment 的 `token` 连接 `/pvz-coop?token=...`；来源与席位由大厅 `room-lobby.mjs` 的 match token 校验。

## 文件

| 路径 | 作用 |
| --- | --- |
| `protocol.mjs` | `PVZ_RUNTIME` / `PVZ_SOCKET` 等常量（`runtime: pvz-coop`） |
| `web/levels.json` | 大厅的关卡条目（单个「原版冒险」，具体关卡由房主在游戏内选择） |
| `wasm/pvz1-wasm.patch` | 相对上游 `LangQi99/pvz95-coop@a9c92b5` 的完整源码补丁（WASM 传输、原版规则默认、跳过浏览器崩溃的首次开场等） |
| `wasm/README.md` | 源码构建步骤（Emscripten 7.0.5）与已知缺项 |
| `../../scripts/provision-pvz-coop.mjs` | 组装私有包：WASM 输出 + GOTY `main.pak`/`properties/` + `levels.json` + manifest |
| `../../scripts/verify-pvz-coop-room.mjs` | 真实双浏览器 + 大厅验收（本机或 `--origin` 公网） |

私有包结构（`local/private-games/pvz-coop`）：

```text
index.html            ← 构建的 wasm shell（自动读取 assets/manifest.json、配置中继）
pvz95-coop.js / .wasm
assets/main.pak  assets/properties/{default.xml,Layout.xml,partner.xml,partner_logo.jpg}
assets/manifest.json  levels.json  build-manifest.json  LICENSE-NOTE.txt
```

`index.html` 的自动加载器在 `?assets=upload` 时退回原上传 UI（本地调试用）；生产 URL 不带该参数，资源从同源
`/pvz-coop/assets/` 拉取。游戏存档走浏览器 IndexedDB（shell 原有逻辑）。画面右上角保留「返回大厅」按钮：先同步存档再回到
`/?room=<房间名>`（大厅会按已保存的 token 重新进入房间）。

## 已验收（2026-12-17 本机）

`node scripts/verify-pvz-coop-room.mjs`：大厅建房 → 加入 → 选「原版冒险」→ 确认 → 两端加载 51 MB 私有包并握手
（host accepted player 1 / client connected player 1）→ **游戏内档案名自动等于大厅游客名（无 NEW USER 弹窗）** →
房主 START ADVENTURE → 广播 `SESSION_START`（mode 0，startId 相同）→ 客端应用同一会话 → 双方进入关卡 1-1 且 debug
状态一致（scene 3、mode 0、level 1、sun 150、waves 4、host LAN=HOSTING、guest LAN=CONNECTED、2 players）→
**房主点种子包并在草坪种下 Peashooter：两端 plants 1、sun 150→50 一致** → 房主点击自然掉落的阳光直到共享阳光 100 →
**队友点种子包并在另一格种下 Peashooter：两端 plants 2、sun 100→0 一致** → 背景音乐状态 `tune=1, disabled=0`（libopenmpt 已链接）→
移动双方鼠标后互相收到对方远端光标（`pvzDebugCursor`：visible=1）→ 点击「返回大厅」回到 `/?room=<房间名>`。
大厅首页还会校验 `植物大战僵尸(原版网页联机)` 的封面图 `/art/covers/pvz-coop.webp` 已加载。

## 已知缺项

- 除原版流程中游戏内菜单的“退出”外，返回大厅按钮当前只做最多 1.2 秒的存档同步等待；弱网下建议先手动等待同步再离开。
- 铲子：教学关 1-1 在验收阶段尚未解锁铲子（`mShowShovel=false`），自动验收未覆盖铲除操作；更高关卡/教学推进后的铲除需另行验证。
- 选卡阶段：当前仅验收了 1-1 的固定卡组（只有 Peashooter），多卡选卡/互斥与完整卡组同步未自动化。
- GOTY 素材（`main.pak` + `properties/`）有版权；用户已确认随站点私有包分发，不能进 Git 仓库。
- 游戏内档案名以大厅昵称自动生成（最多 12 字符）；大厅昵称超过 12 字符会截断显示。原版「重命名用户」功能仍在游戏内菜单里。
- 关卡由房主在游戏内菜单选择（大厅只提供一个入口）；尚未实现“下一关/重开/返回大厅”的游戏内投票 UI。
- 首局满帧率/弱网/断线重连/4 人尚未做压力验证；当前按 2 人席位配置。
- 浏览器没有系统光标变更（`SexyAppBase::EnforceCursor` 在 Emscripten 下直接返回，避开 SDL2 WASM 的
  `Emscripten_ShowCursor` 崩溃）；远端彩色光标由游戏自己的绘制完成。
