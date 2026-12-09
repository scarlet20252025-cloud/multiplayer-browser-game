# HANDOVER — Multiplegame / Forest 联机修复（2026-12-04）

面向下一个会话。只写已经在本机实测过的事实；未验证的会标注“未验证”。

## 1. 当前线上状态

- 部署机：SSH 别名 `pcs`（hostname PCserver，10.13.24.1）。**不要用 `XT-20250409GXPM` 当别名**，那是另一台机器，正确别名是 `xt`。
- 活动 release：`20261204-multiplegame-device-fix8-1030`（ZIP 7,653,714B / SHA-256 `5B932DA1…B3C8C5E2`）
- 回滚点：`20261204-multiplegame-device-projection-0215`
- 房间存档：`D:\GameLobby\data\rooms-public.json` 已清到 2 间（`2333` forest、`23333` shanyi）；备份 `rooms-public.backup-20261204-0256.json`。**写回该文件必须用无 BOM UTF-8**（`[IO.File]::WriteAllText(..., New-Object System.Text.UTF8Encoding($false))`），PS 5.1 的 `Set-Content -Encoding UTF8` 会带 BOM，Node 读取报 `GAME_LOBBY_FAILED: 房间存档不是有效 JSON`，Public 任务会起不来。
- 任务：`GameLobby-Lan`、`GameLobby-Public` 均 Running；任务 Actions 指向 `D:\GameLobby\releases\<release>\Run-GlortonLobby.ps1 -Role Lan|Public`
- 公网入口：`http://39.108.93.52:10011/`（HTTP、无 TLS、无鉴权，可信测试环境）
- 公网端口映射（frpc）：10011→22333 网站、10012→22334 大厅、10013→22335 权威、10014→22336 镜像、10015→18745 BVN33。
  **22335/22336 在没有活动对局时不监听是正常的**——权威服务按房间懒分配（`room-lobby.mjs` 的 `allocatePorts`），不要因此判断服务坏了。

## 2. 本次真正解决的问题

### 2.1 Forest 连续死亡重开两次后黑屏 / 卡加载

根因不是画布上下文丢失，而是两处：

1. **权威端输入桥不消费输入**：重开时 `level.togglePause()` 只解除了 `game.paused`，`game.physics.box2d.paused` 仍为 `true`；`authority-input.mjs` 的 `wrappedUpdate` 在物理暂停时整段跳过，输入全部排队（`queued=1 / ack=-1 / gameplayUpdates` 停滞）。
   修法：`server/html5-research-room.mjs` 的 `enginePause(value)` 在切换 level 暂停后显式同步 `__game.physics.box2d.paused = value`。
2. **观战端为了让画面恢复而整页 reload**，reload 又与房间断线语义冲突：旧 socket 刚断、服务端宽限内不释放座位，新连接 resume 被拒，最终掉回大厅。
   修法：不再 reload。改为 `spectator-projection.mjs` 的 **`rebind(snapshot)`**——同关重开保留冻结场景与 WebGL 绘制目标，只按 `sourcePaths` 重新映射实体；`spectator-client.mjs` 在 `action==='restart'` 时优先 rebind，失败才回退旧路径。

配套修复：

- `state` 广播携带实时 `room`，客户端同步镜像；否则 `round-reset` 里的 room 是 ready 之前的快照，客户端 `bothReady=false` 会永久停发输入。
- 权威桥在 `accept/resetSlot` 抛 stale 时惰性重装 `installHtml5AuthorityInput(window.__game)` 并重试一次。
- `state-snapshot.mjs` / `spectator-projection.mjs` 支持 `hanging/pulley/roman` 机关，位置取 `platform.body`/`pos`，sprite 取 `platform`（否则第 2 关 `playableCore=false`，整关开不了局）。
- 投影 rotation 平滑改最短路径（`atan2(sinΔ,cosΔ)`），消除“跳跃后空翻”（原版皮肤状态机会给 `bodyParts.head.rotation` 约 5.3rad 的未归一化角）。

### 2.2 公网验收结果（fix6）

- 第 2 关开局 2/2：`session-start` 5905/5841ms，`playableCore=true`，`mechanisms=8`。
- 两独立房间 × 两次重开 **4/4 轮通过**：无 reload、无新文档、无导航；URL 始终在游戏页；第 2/3 轮 + `suspended=null`；canvas 纯黑 7.34–7.46%（正常基线 7.44–7.54%）；重开后 KeyD 0.4s 位移 76.63/82.34/85.82/82.02px。
- 吊杆投影通过（`unsupported` 仅 `sourceGameSha256`）；**真实站立未达成**：P2 键盘仅走约 83px 即被底部熔岩杀死，属关卡陷阱/路线阻塞，不是投影或物理缺陷。
- 跳跃头 rotation 最大 0，无整圈翻转。
- 报告：`local/tmp/forest-fix6-acceptance.md`；证据 `local/tmp/forest-fix6-a.json`、`forest-fix6-b.json`、截图 `forest-fix6-{a,b}-r1/r2.png`。

## 3. 闸门与发布流程（必须遵守）

**本地闸门（不过不发版）**：

```powershell
D:\nodejs\node.exe scripts\verify-html5-round-restart.mjs `
  --root "E:\肥鱼不乐园\flash-archive\02-fireboy-watergirl\html5-online\games" `
  --script "1-forest-temple/js/game.js" --require-script "lib/require.js" `
  --entry-path "/1-forest-temple/index.html" `
  --expected-sha256 "98666cf499473dfadb9b708af10ef2e5e13b50300881a32b7c8d65d7756a5700" `
  --out "local/tmp/forest-round-restart-<tag>"
```

要求 `status=passed`、10 项检查全过、`errors=[]`，且**连着跑两次都过**。本轮第二次失败过一次（`physics.paused` 未修时），所以不要只跑一次。

**全量门禁**：

```powershell
D:\nodejs\node.exe --test tests/*.test.mjs        # 当前 317/317
python scripts\check_utf8.py                       # 当前 329 个文本文件
```

**发布**（脚本模板在 `local/tmp/`，每次改 release 名/哈希）：

1. `build-release-*.ps1` 打包（含 `adapters/config/experiments/public/scripts/server/tests` + package 文件，排除 `local/private-games/node_modules`）；
2. `rsh.ps1 -HostAlias pcs -Put <zip> -Destination D:/GameLobby/incoming/<zip>`；
3. 远端 stage：以当前活动 release 为基线复制，再用 zip 覆盖 `app/`，校验哈希/关键文件/`node --check`；
4. 远端 activate：写 `previous-release.txt` → 原子切 `current-release.txt` → 改两个任务 Arguments → 停止/启动（失败 catch 回滚指针）；
5. 冒烟：loopback `/`、`/api/games`、`/1-forest-temple/index.html` + 公网单次；**失败就回滚，不要反复重试**。

**回滚**：把 `current-release.txt` 指回上一版 + 两个任务 Arguments 里的 release 名替换回上一版 + 重启任务。

> 2026-12-04 实测可用的三件套（release 名/哈希写死在脚本里，复制改名即可）：
> `local/tmp/build-release-device-projection.ps1`（打包）、`local/tmp/pcserver-stage-device-projection.ps1`（远端 stage，含 markers/syntax 校验）、`local/tmp/pcserver-activate-device-projection.ps1`（激活 + 冒烟 + 失败回滚）。
> 执行方式：`scp` 上传 zip 与两个 ps1 到 `D:/GameLobby/incoming/`，再 `ssh pcs "powershell -NoProfile -EncodedCommand <base64>"` 调 `-ExecutionPolicy Bypass -File`。
> 激活脚本支持 `-SkipActiveRooms`（清理房间/已知残留时可跳过“有活动房间就拒绝”的保护）。

## 4. 用户提出的四条问题（2026-12-04 处理状态）

### 4.1 死亡后自动重开等待太长 —— 已修复并发布（3s）

- 自动重开 `5000ms → 3000ms`（`HTML5_AUTO_RESTART_MS` 可覆盖 500–30000）；双票仍立即重开。
- `scripts/verify-auto-restart-stress.mjs` 6/6 轮通过（`ok:true`，每轮 `playableCore=true`、scene=level、input 不 stale）。
- 低于 2s 不建议：观战端来不及看到死亡与投票提示。

### 4.2 水、火、毒页面没有动画 —— 已修复并发布

- 根因：Liquid 表面是 `liquidGraphics` 组里的 30fps 循环帧序列（`WaterBoxLeft0000`…），不是单 sprite 动画；观战端 `game.paused=true` 冻结动画时钟，且投影从未采集这组对象。
- 修复：快照新增 `liquids[]`（type/frozen/position/visible/iceVisible + 每格 `frameName/frame/x/y`，最多 32 组×64 格）；投影端按 liquids 层构造顺序匹配并逐格写显示帧，不启动本地动画时钟。
- 验收：light_18 实测 5 组液体，8 次采样出现 7 种帧组合（`local/tmp/liquid-animation/liquid-animation-level-18.json` + 截图）。
- 原版本来就动（`animations.play('loop')` 30fps），不是素材静态。

### 4.3 光明神殿激光静止不更新 —— 已修投影，开关联动待实测

- 根因：`SUPPORTED_MECHANISMS` 未含 `beamer`，激光设备被 `mechanism-type-not-projected` 丢弃；且光束画在 `game.layers.lights` 的 Graphics 上，任何 sprite 快照都覆盖不到。
- 修复：白名单加 `beamer`；快照导出 `beam`（Box2D 米制折线 `{type,x,y}`）+ `graphicsColor`；观战端 `repaintBeam()` 按原版三遍线宽（30/10/2，alpha 0.05/0.3/1）重画，仅在折线/颜色变化时重画。
- 验收：light_11 两条、light_12 一条光束重画成功（`local/tmp/viewer-projection/viewer-projection-level-11.json`、`-12.json`）。
- 未验证：拨动 lever/lightpusher 后光路是否实时变化。需要真实操作后对比两次快照的 `beam` 是否不同。

### 4.4 镜子方块无法交互、直接被穿过 —— 已修投影，交互待实测

- 根因（显示侧）：`rotmirror/infinitemirror/boxmirror` 不在白名单，观战端镜子停在初始位置/角度，而权威端已转动或推动 → 看起来角色穿过。
- 修复：三类加入白名单；通用解析取 `body`（位置/旋转）与 `body.sprite`（显示），观战端同步。
- 待实测：权威端物理本身是否挡住角色（BoxMirror 含 BoxPrototype 实体 fixture，理论上会挡）。若权威端也穿过，才需要查关卡数据/交互键位。
- 交互机制已读源码：RotMirror 由 **revolute joint + motor** 驱动，`state` 决定转动方向（组联动），不是玩家按键直接旋转；`infinitemirror` 是静态、`boxmirror` 可推。不要把“不能按键转镜子”当成 bug。

### 4.5 类型统计修正（推翻 §8.2 旧结论）

旧扫描把 Chars 层的 gid（角色出生点/钻石）误判成机关。按每关 `tilesets[].firstgid` 重新解析后（正确口径）：

| 包 | 实际机关类型 |
|---|---|
| 1-forest | pusher 73, lever 74, box 42, platform 223, hanging 20, boxheavy 17, wind 33, ball 20, pulley 11, roman 6, window 2（**无 beamer/镜子/slider**） |
| 2-light | beamer 21, rotmirror 17, boxmirror 21, infinitemirror 12, slider 12, lightpusher 35, lever 44, pusher 46, box 11, ball 13, wind 10, boxheavy 3 |
| 3-ice | beamer 41, slider 11, infinitemirror 13, timedpusher 25, ball 30, rotmirror 15, boxmirror 9, boxheavy 14 |
| 4-crystal | portal 184, beamer 8, rotmirror 6, lightpusher 12, timedpusher 16, box 10, boxheavy 4 |
| 5-elements / 6-fairy-tales | portal/beamer/lightpusher/boxmirror/window/cover/decal 等 |

结论：机关类型修复必须在共用 adapter 层做（已做）；forest 没有激光/镜子，别在 forest 上复现光明神殿的问题。

### 4.6 fix8 复测补充（2026-12-04）

用户复测又报三件事，均已在 `20261204-multiplegame-device-fix8-1030` 修复：

1. **红色滑块（Slider）不动**：Slider 的圆点是构造里的局部变量 `g`（加进 `overChars`），设备上没有 `sprite` 引用。快照/投影都用 prismatic joint 的 `GetBodyA()` 原生 body 反查 `overChars.children` 里 `body.data` 相同的精灵（`sliderSpriteOf`）。
2. **风没有动画**：Wind 的阵风在 `windEffect`（`wind_effect0000..0030`，30fps）。快照导出 `entity.windEffect` 的 display，投影端同步；base 的 `wind_base` 动画走通用 sprite 投影。
3. **传送门光晕**：补充 `Portal.glowLeft/glowRight` 的 display 投影。

稳定性：

- **Unmapped 降级**：`mapScene` 遇到权威端有、本地没有的 mechanism 时记入 `unmapped[]` 并跳过，不再抛错冻结观战（`inspect().unmappedCount` 可查）。角色/钻石/门仍失败关闭。
- **启动概率失败**：menu 超时 60s→120s、后两步 90s；失败给“重试载入”按钮；代理/网络类错误提示直连 `39.108.93.52`。`sw.js` 共享资源 fetch 加 fallback。
- 实测：**本机 Playwright 走系统代理时 `net::ERR_PROXY_CONNECTION_FAILED` 约 25% 失败；直连 6/6 成功、均值 1.7s**。用户侧“概率失败”先怀疑代理/加速器，而不是服务端慢。

## 5. 关键代码位置

| 文件 | 作用 |
|---|---|
| `server/html5-research-room.mjs` | 权威房间：tick、输入桥安装、`enginePause`、`restartNativeRound`、`evaluateBoundary`、`scheduleAutoRestart` |
| `server/html5-room-core.mjs` | 房间状态机：`suspend`/`voteRestart`/`prepareAutoRestart`/`beginNewRound`/`detach`（含 `restartLocked`） |
| `adapters/fireboy-html5/authority-input.mjs` | 权威端输入桥（`wrappedUpdate` 在 `game.paused` 或 `physics.box2d.paused` 时跳过消费） |
| `adapters/fireboy-html5/spectator-client.mjs` | 观战客户端：WS、ready、`applyRoundReset`（rebind 优先）、输入发送、诊断字段 `heldKeys/inputSeq/lastSent/acceptsInput/serverTick` |
| `adapters/fireboy-html5/spectator-projection.mjs` | 冻结渲染与投影：`mapScene`/`initialize`/`rebind`、`spriteOf`、`valueAtPath`、`applySprite` |
| `adapters/fireboy-html5/state-snapshot.mjs` | 权威快照：`SUPPORTED_MECHANISMS`、位置/显示提取、`coverage.playableCore` |
| `scripts/verify-html5-round-restart.mjs` | 本地两轮重开闸门（真实双 Chromium） |
| `scripts/verify-html5-mechanisms.mjs` | 运行时机关类型全集探针 |

## 6. 教训（避免回滚）

1. **reload 不是恢复手段**：它与房间断线/座位保留语义冲突，会把“黑屏”变成“掉大厅”。本次 fix4/fix5 就是这样失败的，已回滚。
2. **`physics.box2d.paused` 必须与 `game.paused` 同步**，否则“画面在动、输入不生效”会非常难查。
3. **房间 ready 之前下发的 room 快照不能当成当前状态**；客户端必须在 `state` 里拿实时 `room`。
4. **每关都有不同的机关数据形状**（顶层 `body/sprite` vs `platform/pos`）；加白名单前先看真实对象结构，否则会把整关弄成 `playableCore=false`。
5. **上线前必须过本地闸门并且连跑两次**；公网验收必须看 URL/`__game`/轮次/canvas 像素，不能用“加载页截图”当成功。
6. **`rooms-public.json` 必须无 BOM**：PS 5.1 `Set-Content -Encoding UTF8` 会写 BOM，Node `JSON.parse` 直接失败（`GAME_LOBBY_FAILED: 房间存档不是有效 JSON`），Public 任务退出、22333 不监听。用 .NET `UTF8Encoding($false)` 写回，写完检查前 3 字节是 `123,13,10`（`{\r\n`）。
7. **`New-ScheduledTaskAction` 的 `-WorkingDirectory` 不能传空**：现有两个任务的动作没有 WorkingDirectory，激活脚本必须用 splatting 按需带该参数，否则报 `ParameterBindingValidationException`，并在 catch 里回滚（本次已踩，指针恢复成功、Public 停在 Ready）。
8. **PS 脚本在本机受 ExecutionPolicy 限制**：用 `powershell -NoProfile -ExecutionPolicy Bypass -File <script>` 执行；远端同样。`rsh.ps1` 本身也会被签名策略拦，直接用 ssh + `-EncodedCommand` 更稳。

## 7. 遗留风险（非本次范围）

- 联机链路 3 条中危：在线 >6h token 过期但席位仍占用、E2E 默认端口 8797/8798 与并行任务冲突且无占用检测、结算/会话仅在进程内 Map（lobby 重启会丢进行中会话）。
- 公网无 TLS/鉴权，属可信测试环境。
- WorkBuddy 分享页正文此前不可得；本次通过 `import_chat` 导入了本机 WorkBuddy 会话，可查阅 `docs/SHANYI_NATIVE_REA.md` 相关记录。

## 8. 系列级通用修复（正确答案在这里，别按单款神庙修）

### 8.1 为什么是通用的

四款神庙是同一套 Fireboy & Watergirl HTML5 引擎的四个内容包：

| 包 | game.js 大小 | SHA-256 前 12 位 |
|---|---|---|
| 1-forest-temple | 2,273,198 | `98666CF49947` |
| 2-light-temple | 2,274,993 | `8555C8A58347` |
| 3-ice-temple | 2,275,187 | `2ED1AF4BC944` |
| 4-crystal-temple | 2,276,960 | `5E741621B1D5` |

差异只在关卡数据与图集，**adapter 层（`adapters/fireboy-html5/`）与权威房间（`server/html5-research-room.mjs`）是共用的**。所以机关类型、投影、动画、输入、重开这些修复都应在共用层做一次，四款自动受益。

### 8.2 关卡机关类型分布（2026-12-04 修正版，见 §4.5）

旧的按 `layers[].objects[].type` 直接统计的口径是错的：**Tiled 的 gid 对象类型在 `tilesets[].tiles[].type`，必须按每关 `tilesets[].firstgid` 换算**（Objects.json 的 firstgid 在不同关卡是 16/23/24…，不是固定 16）。正确统计见 §4.5。

结论：

- `SUPPORTED_MECHANISMS` / `mechanismTypes` 现已覆盖 `lever,pusher,platform,box,hanging,pulley,roman,beamer,rotmirror,infinitemirror,boxmirror,boxheavy,ball,slider,timedpusher,lightpusher,wind,portal`。
- 未纳入：`cover`（BackgroundCover，纯背景）、`window`（Window，风窗视觉）、`decal`（装饰）。这些是装饰/视觉类，纳入收益低且会放大快照体积；若后续有明确问题再加。
- `type` 为空的 object 是地形/装饰/危险物，不能一股脑投影。

### 8.3 通用实现方案（已于 2026-12-04 落地）

1. **类型白名单集中一处**：`state-snapshot.mjs` 的 `SUPPORTED_MECHANISMS` 与 `spectator-projection.mjs` 的 `mechanismTypes` 必须同步（已同步，测试覆盖）。
2. **通用位置/精灵解析**（已替换按 kind 写的分支）：位置按 `object.body → platform.body → object.pos → sprite` 顺序取；显示按 `object.sprite → platform.sprite → platform → button → body.sprite` 取；pusher/lever 保留原顺序；slider 用 prismatic joint 的米制坐标再退回 Tiled 坐标。
3. **危险物动画（水/火/毒）**：**不是** `hazards` 类别，而是新增顶层 `snapshot.liquids[]`（Liquid 在 `game.layers.liquids`，与 Portal 共享该层，按原型过滤）。每格只写 `frameName/frame/x/y/visible/alpha`，不推进动画时钟。
4. **激光**：`beamer` 的射线是 `game.layers.lights` 里的 Graphics，不是 sprite。快照导出 `beam`（米制折线）+ `graphicsColor`；投影端 `repaintBeam()` 三遍线宽重画，按 `JSON.stringify(points)+color` 去重。
5. **镜子方块**：`rotmirror` 由 revolute joint + motor 驱动（组联动 `state`），`infinitemirror` 静态，`boxmirror` 可推；投影端只同步 body 位置/旋转与 `body.sprite` 显示，不需要新增按键。

### 8.4 原版对照结论（2026-12-04 已做）

- 水/火/毒：原版在动（`Liquid.createLiquidGraphics()` 对每格 `animations.play('loop')`，30fps 循环 0–14 帧）→ 必须补投影，已补。
- 激光：原版由 `Beamer.update()` 每帧 RayCast 重算 `points` 并重画 Graphics → 静态投影必然错误，已按折线重画。
- 暗关（light_18/light_06/light_15）的黑暗遮罩由 `drawDarkMask` 画在 canvas 上，观战端未重放；目前只是“暗处不可见”，不影响玩法，未处理。

### 8.5 验收要求（与本次一致）

任何机关类型/动画/交互改动，都必须：

1. 跑 §3 的本地两轮重开闸门（连跑两次 `status=passed`）；
2. 全量 `node --test tests/*.test.mjs`（当前 317）+ `python scripts/check_utf8.py`；
3. 至少两款神庙（建议 forest + light）各做一次真实浏览器进关截图，确认 `playableCore=true`、`mechanisms` 数量合理、`unsupported` 不再出现新类型的 `not-projected`；
4. 过了再发版；发版后按 §3 做公网冒烟与两房间重开验收。