# HANDOVER — Multiplegame / Forest 联机修复（2026-12-04）

面向下一个会话。只写已经在本机实测过的事实；未验证的会标注“未验证”。

## 1. 当前线上状态

- 部署机：SSH 别名 `pcs`（hostname PCserver，10.13.24.1）。**不要用 `XT-20250409GXPM` 当别名**，那是另一台机器，正确别名是 `xt`。
- 活动 release：`20261203-multiplegame-forest-fix6-0105`
- 回滚点：`20261202-multiplegame-forest-fix3-2310`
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

## 4. 未解决问题（用户已提出，下一个会话继续）

> 这四条都属于**整个 Fireboy & Watergirl 系列**（四款神庙共用同一 adapter 与同一套引擎代码），不要按单款神庙各修一遍。系列级证据与通用方案见第 8 节。

### 4.1 死亡后自动重开等待太长

- 现状：`evaluateBoundary()` 死亡后 `scheduleAutoRestart()` 固定 `5000ms` 再自动重开（`server/html5-research-room.mjs`，`autoRestartTimer = setTimeout(..., 5000)`）。
- 历史上这个 5s 是为了给双席位手动投票（`R`）留窗口；但用户体感“太长”。
- 建议方向：缩短到 2–3s、或“双票立即重开 + 超时才自动”、或在等待期间给可点击/可按键的“立即重开”。改动后必须重跑 §3 闸门，因为 `restartLocked` 与投票窗口有耦合（`html5-room-core.mjs` 的 `prepareAutoRestart` / `detach` / `beginNewRound`）。

### 4.2 水、火、毒页面似乎没有动画

- 现状：观战端只按快照回写 sprite 的位置/帧/缩放，**动画时钟是冻结的**（`spectator-projection.mjs` 里 `game.paused` 恒 true、`animations.currentAnim.isPlaying` 被强制 false）。
- 因此凡是“靠 Phaser 动画帧推进”的水面、火焰、毒液、粒子，在观战页都会静止；**权威端是真在跑的**（快照坐标会变）。
- 未验证：原版单机页面里这些 hazard 是否也偏静态（部分模板本来就是静态贴图）。排查方法：公网单开一个未联机页面（或本地静态服务）对同一关截图，对照 hazard 是否在动；再决定是“补投影动画”还是“原版本来如此”。
- 若要补：不要放开本地 update；应从快照里增加 hazard 的 `animation.frameIndex/animation.name`，在 `applySprite` 里写 `sprite.animations.currentFrame.index` 或 `sprite.frame`（只改显示帧，不推进动画），并在 `state-snapshot.mjs` 的 `mechanisms`/新类别里暴露这些对象。

### 4.3 光明神殿激光静止不更新

- 现象（用户截图，level 18）：激光看着是静止的黄线，不随开关/昼夜更新。
- 尚未定位。已知线索：
  - 观战投影白名单只有 `lever/pusher/platform/box/hanging/pulley/roman`；激光类（原版 `shooter*`/`VRay`/`HRay` 或 Tiled 的 `shooter`/`laser` 类型）**很可能被 `mechanism-type-not-projected:` 丢弃**，因此从未回写。
  - 验证方法：进光明神殿对应关，读 baseline 快照的 `unsupported`，看是否有 `mechanism-type-not-projected:*`；同时用 `scripts/verify-html5-mechanisms.mjs --root ... --script 2-light-temple/js/game.js ...` 调 `app.inspectMechanisms()` 拿运行时 `options.type` 全集。
- 修复方向：把该类型加入两处白名单（`state-snapshot.mjs` 的 `SUPPORTED_MECHANISMS`、`spectator-projection.mjs` 的 `mechanismTypes`），补 `spriteOf` 映射与位置来源（参考 hanging 的 `platform`/`pos` 写法），再跑 §3 闸门确认第 2 关不回归。

### 4.4 镜子方块无法交互、直接被穿过

- 现象（用户截图，光明神殿）：可推动/可旋转的镜子方块，联机页里角色直接穿过。
- 可能原因（未验证）：
  1. 镜子方块属于 `box`/`mirror` 类，`box` 已在白名单，但若其 `options.type` 是别的名字（如 `mirror`、`rotatable`），会被丢弃；
  2. 即便投影存在，**角色碰撞发生在权威端**；若权威端该方块是静态碰撞体而镜子需要玩家交互（推动/旋转），则可能是权威端没暴露该交互，或输入只映射了移动/跳跃；
  3. 观战端不做本地物理，穿透感也可能只是显示不同步（权威端挡住但画面没画）。
- 排查顺序：先读该关 baseline 的 `unsupported` 与 `counts.mechanisms`，确认类型是否被丢弃；再做“权威端角色 x 是否被挡住”的坐标对比（若权威挡住而画面穿过 = 投影问题；若权威也穿过 = 物理/关卡数据问题，需要看原版 `game.js` 的该机关实现）。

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

### 8.2 关卡机关类型分布（全量扫描，实测）

扫描 `games/<包>/data/<temple>/levels/*.json` 的 `layers[].objects[].type`：

```
1-forest  => (无 type):994, platform:223, hanging:20, pulley:11, roman:6, window:2
2-light   => (无 type):717, platform:143, slider:12, pulley:9, hanging:3, roman:3
3-ice     => (无 type):1031, platform:245, pulley:13, slider:11, hanging:10, beamer:2, window:1, roman:1, infinitemirror:1
4-crystal => (无 type):1067, platform:95, pulley:4, roman:1, hanging:1, slider:1
5-elements/6-fairy-tales 也出现 cover / decal 等
```

结论：

- 当前白名单（`lever,pusher,platform,box,hanging,pulley,roman`）**仍缺少 `slider`、`beamer`、`infinitemirror`、`cover`、`window`、`decal`**。
- 光明神殿的激光/镜子很可能正是 `slider`（12 个）或 `type` 为空的具名对象；冰神殿的 `beamer`（2）与 `infinitemirror`（1）是同类机关的明确类型名。**先补类型，再去查具体关卡**，比按神庙逐个猜更有效。
- 大量 `type` 为空的 object 是地形/装饰/危险物，必须有选择地纳入，不能一股脑投影（否则 `playableCore` 和路径映射会出问题）。

### 8.3 通用实现方案（一次改完，四款共用）

1. **类型白名单集中一处**：把 `slider/beamer/infinitemirror/cover` 加进 `state-snapshot.mjs` 的 `SUPPORTED_MECHANISMS` 与 `spectator-projection.mjs` 的 `mechanismTypes`（两处必须同步，否则会“采样有、投影无”或者反过来）。
2. **通用位置/精灵解析**（替换现在按 kind 写的分支）：按顺序尝试 `object.body` → `object.platform?.body` → `object.sprite` → `object.platform` → `object.base`，取第一个带有限 `x/y` 的作为 position；sprite 取第一个是显示对象且带 `frame/x` 的。hanging 的 `platform/pos` 特例可以并进这个解析器。
3. **危险物动画（水/火/毒）**：在快照里新增 `hazards` 类别（或给 mechanism 增加 `animation` 字段），采集 `sprite.frame` / `animations.currentFrame.index` / `currentAnim.name`；投影端 `applySprite` 只写显示帧，不推进本地动画时钟。先按 8.4 的方法确认原版是否本来就在动。
4. **激光**：`beamer`/`slider` 若带 `state`/`open`/`enabled` 属性，一并放进快照；投影端按状态切换帧或可见性。射线本体若是单独对象（如 `VRay` 类似的线），需要按 8.2 的扫描结果补类别。
5. **镜子方块**：`infinitemirror`/镜子若属于“可推动/可旋转”交互，先确认权威端是否有对应输入映射；没有就需要新增交互键位并在 `authority-input.mjs` 里扩按钮位，而不是只改投影。

### 8.4 先做一次“原版是否也这样”的对照（避免改错方向）

1. 用本地静态服务直接打开 `2-light-temple/index.html`（不联机、不注入 spectator），观察同一关的水/火/毒/激光是否在动；
2. 记录 `window.__game.level` 里对应对象的 `frame`、`currentAnim.name`、`state` 是否随时间变化；
3. 若原版也不动 → 是素材/关卡本身如此，不要补投影动画；若原版在动 → 按 8.3 第 3 条补。

### 8.5 验收要求（与本次一致）

任何机关类型/动画/交互改动，都必须：

1. 跑 §3 的本地两轮重开闸门（连跑两次 `status=passed`）；
2. 全量 `node --test tests/*.test.mjs`（当前 317）+ `python scripts/check_utf8.py`；
3. 至少两款神庙（建议 forest + light）各做一次真实浏览器进关截图，确认 `playableCore=true`、`mechanisms` 数量合理、`unsupported` 不再出现新类型的 `not-projected`；
4. 过了再发版；发版后按 §3 做公网冒烟与两房间重开验收。