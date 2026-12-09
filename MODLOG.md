## 2026-12-03 fix6 公网验收 A/B/C/D 全部通过，长期目标完成

- 部署一致性：公网 `spectator-client.mjs` / `spectator-projection.mjs` / `state-snapshot.mjs` 与 `20261203-multiplegame-forest-fix6-0105.zip` 逐字节一致（sha256 `9d171ad8…` / `19aa3e10…` / `b4b7a2dd…`）。
- **A 第 2 关开局 2/2**：`session-start` 5905/5841ms，`playableCore=true`，`mechanisms=8`（4 pusher + 2 platform + 2 hanging）。
- **B 连续两次重开 4/4 轮通过**：房间 `fr-fix6-a-1493`、`fr-fix6-b-1621` 均完成 1→2→3 轮；`noReload=true`、`newDocs=0`、`navsAfter=[]`；URL 始终在 `/1-forest-temple/index.html`；`__game`/`state.current=level`/`levelStarted=true`/`#game-boot` 隐藏；状态栏第 2/3 轮、`suspended=null`；canvas 纯黑 7.34%–7.46%（基线 7.44%–7.54%）；重开后 KeyD 0.4s 位移 `dx=76.63/82.34/85.82/82.02`。
- **C 吊杆投影通过**：`unsupported` 仅 `sourceGameSha256`，不含 `mechanism-type-not-projected:hanging` 与 `body-position-unavailable`；hanging 位置 `(384,408)/(864,424)`、rotation 0。真实站立**未到达**：P2 键盘仅走约 83px（x 152→235）即被熔岩阻断——属关卡路线/陷阱阻塞，非投影或物理缺陷，按口径判“投影通过”。
- **D 跳跃角度通过**：3 次真实起跳（y 860.5→约 742），viewer 头 rotation 最大 0，无整圈翻转。
- 最终门禁：JavaScript `317/317`、UTF-8 `329`、关键文件 `node --check` 全过。
- 报告 `local/tmp/forest-fix6-acceptance.md`；证据 `forest-fix6-a/b.json` 与 `forest-fix6-{a,b}-*.png`；部署审计副本 `local/tmp/fix6-audit/`。

## 2026-12-03 闸门通过：根因是重开后 Box2D 仍 paused；fix6 已发布

- **根因**：重开时 `level.togglePause()` 只解除了 `game.paused`，`game.physics.box2d.paused` 仍为 `true`；权威输入桥的 `wrappedUpdate` 在 `physics.paused` 时整段跳过，导致输入排队不消费（`queued=1 / ack=-1 / gameplayUpdates` 停在旧值）。
- **修复**：`enginePause(value)` 在调用 `level.togglePause()` 后显式把 `__game.physics.box2d.paused` 同步为 `value`，确保重开后物理与输入桥同时恢复。
- 配合本轮其他修复：
  - `spectator-projection.rebind()`：同关重开不重建场景、不重载页面；
  - `state` 广播携带实时 `room`，客户端镜像后不会再因 pre-ready room 停发输入；
  - 权威桥在 `accept/resetSlot` 失败时惰性重装并重试；
  - harness 加反节流 flags，避免测试环境误判。
- **本地闸门（`verify-html5-round-restart.mjs`，真实 Forest 双 Chromium）连续两次 `status=passed`**，10 项检查全过（含 `second-death-and-dual-vote-restart`、`second-restart-viewers-render-canvas`），`errors=[]`。
- 全量测试 `317/317` 通过；`node --check` 全过。
- 发布 `20261203-multiplegame-forest-fix6-0105`（7,646,835B，SHA-256 `E940E854…1B9DB1`），回滚点 `20261202-multiplegame-forest-fix3-2310`；staging 哈希/关键文件/`node --check` 通过（appFiles=529），激活后 `GameLobby-Lan/Public` 均 Running；公网 `/`、`/api/games`、森林页均 200。
- 公网验收（第 2 关开局、两房间两次重开+输入、吊杆、跳跃角度）由 R9 执行中。

## 2026-12-03 重开闸门第 2 轮：画布/房间状态已通，权威输入队列仍不消费

- 依次排除了三个客户端侧原因：
  1. 重开后 `round-reset` 里的 room 是 **ready 之前的快照**，客户端 `bothReady=false` 会永久停发输入 → 已在 `state` 广播里带上实时 `room`，客户端同步镜像（`acceptsInput` 现在稳定为 true，`heldKeys=["KeyD"]`、`lastSent.moveX=1`）；
  2. 权威输入桥可能绑在上一场景 → tick 内 `accept/resetSlot` 失败时惰性重装 `installHtml5AuthorityInput(window.__game)` 并重试一次；
  3. 本地 harness 的后台标签页 rAF 节流 → 给 Chromium 加 `--disable-background-timer-throttling` / `--disable-backgrounding-occluded-windows` / `--disable-renderer-backgrounding`。
- 结果：`acceptsInput=true`、viewer 确实发出 `seq0/moveX1`，但权威页 `inspect().slots[1]` 仍为 `lastSeq=1, queued=1, ackSeq=-1`；同时 `slots[1].gameplayUpdates` 显示 1023（说明包装器跑过），排队项却未被消费。缺口收敛为“`pers2.update` 在重开后被调用的时点/次数与包装器计数不一致”，需要在权威页做逐槽位时间序列探针（每 200ms 采 `inspect()` 与 `level.pers2.update===wrapper`）。
- 本地 harness 的 `TICKDBG` 日志本轮未落盘（PowerShell `*>` 重定向编码问题），下一轮改用 `[IO.File]::WriteAllText` 或 node 侧写日志，避免再被编码坑。
- 公网仍是 `forest-fix3-2310`；WIP 未发布。闸门仍未通过。

## 2026-12-03 建立长期目标；按 field guide 原则改“页内 rebind”，本地闸门仍卡在重开后输入

- 用户要求“有条件就逆向重构不妥协”，已创建长期目标（goal-5039e544…），以本地双 Chromium 两轮重开为闸门，闸门不过不发版。
- 依 `SWF-Netplay-Field-Guide` 的 `17-原生权威联机架构`/`23-双人合作专项`：客户端应“只重建视觉状态、从快照恢复、重新绑定原槽”，不应重建原生场景或整页重载。
- 实现（未发布）：
  - `spectator-projection.mjs` 抽出 `mapScene()`，新增 `rebind(snapshot)`：对同一关卡的重开，保留冻结场景与 WebGL 绘制目标，只按 `sourcePaths` 重新映射实体；
  - `spectator-client.mjs`：`action==='restart'` 时优先 `projection.rebind(...)`，失败才回退原生重建；重载阈值恢复到 `roundResets>=4`（不再是每次重载）；
  - `html5-research-room.mjs`：tick 内 `accept/resetSlot` 失败时惰性重装 `installHtml5AuthorityInput(window.__game)` 并重试一次（应对“桥绑定到上一个场景”的 stale）。
- 本地两轮回归（`verify-html5-round-restart.mjs`，真实 Forest 双 Chromium）：
  - **画面/投影通过**：重开后两 viewer `initial=true`、`frames 484/476`、`lastApply.accepted=true`（17 实体）、无 lifecycle、无黑屏；
  - **仍卡输入**：重开后按 D，房间 buffer `lastSeq=1/queued=1/ackSeq=-1`、`gameplayUpdates=0`，且该输入 `moveX=0`（按键未进入客户端 key 集合），测试在“第二次死亡”等待处超时（18s）。
  - 结论：rebind 解决了绘制，但“重开后按键→moveX”的这一环还没打通；下一步查客户端 keydown 状态在 rebind 后的清空/焦点问题，以及 room buffer 为何未 drain。
- 公网未变：仍是 `20261202-multiplegame-forest-fix3-2310`（回滚点 `forest-fix5-2345`）。WIP 只在本地区。

## 2026-12-03 fix5 复验仍 0/2 掉大厅 → 回滚 fix3，“重载重连”路线放弃

- fix5（8 次 reload 重试）复验：第 2 关开局 2/2 通过（22.9/25.4s 就绪），但两次重开 **0/2**，2/2 最终掉大厅。每房间 9 次游戏页装载、9 次 WS 握手全部 `Connection closed before receiving a handshake response`，复用同一张 resume ticket；掉大厅时房间列表仍显示“已满 2/2 在线·第 2 关”，说明服务端仍把旧席位算在线，resume 一直被拒。
- 结论：**reload 路线与房间断线语义冲突**——重载即断开旧 socket，而服务端在宽限窗口内不释放座位，新连接在 upgrade 阶段被关；加重试只把掉大厅从 ~14s 推迟到 ~91s。
- **处置**：回滚到 `20261202-multiplegame-forest-fix3-2310`（两任务 Running），fix4/fix5 均标记为失败版本，不再重复该路线。
- 当前 fix3 的实际状态：第 2 关可用、吊杆投影已修、跳跃角度已改最短路径；**连续两次死亡重开在部分房间仍会黑屏**（A 房间 100% 黑），但不会掉大厅。
- 下一步技术方向（未实施）：① 服务端允许 resume 立即顶替旧成员（或断线即 detach），使重载重连可行；② 或者在页内做 projection 重绑（不 uninstall/reinstall、不 reload），避免 WebGL 绘制目标失效；③ 或加画布健康检测（`renderer.snapshot` 取像素）仅在确认黑屏时才采取恢复动作。三条都需要先用本地 `verify-html5-round-restart.mjs` 两轮真实回归做闸门，再考虑上线。

## 2026-12-02 fix4 反而每次重开掉大厅 → 回滚 → fix5 加重连重试

- **fix4 复验失败**：3/3 房间每次重开确实触发 reload（`roundResets>=1` 生效），但 reload 后 WS resume 握手被拒（`Connection closed before receiving a handshake response`），页面 `location.assign('/?room=…')` 回大厅，25s 内无游戏画面 → **把偶发黑屏变成确定性“每次重开掉大厅”**。
- 根因：reload 后旧 socket 刚断，服务端 presence 仍保留旧 member（宽限窗口），新连接按 seat 重连在 upgrade 阶段被关；客户端失败即跳大厅、无重试。
- **处置**：立即回滚到 `20261202-multiplegame-forest-fix3-2310`，确认两任务 Running。
- **fix5**：保留“每次重建都 reload”，但在 `spectator-client.mjs` 增加 resume 重试——首个 state 前 WS 关闭时，用 `sessionStorage['html5-resume-retries']` 计数，最多 8 次、每次 1200ms 后 `location.reload()`；成功收到首个 state 即清计数；耗尽才回大厅。
- 全量 `317/317`；发布 `20261202-multiplegame-forest-fix5-2345`（7,645,910B，SHA-256 `20791346…06C00F`），基线 fix3，激活后两任务 Running；R7 复验中。
- 记录一个判据修正：第 2 关正常画面纯黑约 7.5%–17.1%，此前“<5% 黑像素=正常”的阈值不适用，改为 URL/`__game`/`game.state`/轮次/`#game-boot` 组合判定。

## 2026-12-02 fix3 复验：第 2 关恢复、吊杆投影修复；重开 1/2 → fix4 改为每次重建都重载

- **第 2 关恢复**：5/5 自建房间 6078–6820ms 收到 `session-start`；baseline `playableCore=true`、`allObservedPositionsFinite=true`、`mechanisms=8`、`counts={characters:2,diamonds:16,doors:2,mechanisms:8}`，`unsupported` 仅剩 `sourceGameSha256`，fix2 的 `body-position-unavailable` 消失。
- **吊杆投影修复**：hanging `position===display` 且有限 `(384,408)/(864,424)`；`unsupported` 无 `body-position-unavailable`、无 `mechanism-type-not-projected:hanging`；显示与权威坐标差 0。真实键盘站立未完成（两次尝试均被底部熔岩杀死，升降台静置未抬升）。
- **重开 1/2**：房间 A 第二次重开未触发 reload、canvas 100% 黑；房间 C reload 发生但截图停在加载 overlay 58%；房间 B reload 后停在 8%。根因：`roundResets` 在 reload 后从 0 重计，阈值 2 在“重载后下一次重建”永远到不了。
- **fix4 修复**：把干净重载改为**每次成功重建后都 reload**（`roundResets>=1`，延迟 1000ms）。理由：绘制目标在单次重建后就可能失效，累计计数跨 reload 不可靠。
- 发布 `20261202-multiplegame-forest-fix4-2328`（7,645,648B，SHA-256 `BF73DB40…11FF4`），基线 fix3，激活后两任务 Running；公网复验由 R6 执行（要求 reload 后等到 `#game-boot` 隐藏再判黑）。

## 2026-12-02 “跳跃后空翻”定位：原版给出未归一化 head.rotation，投影线性插值转整圈

- 公网单页实测 8 跳（50ms 采样，7 跳有效离地，y 860.5→741.7~764.8）：
  - `pers1.sprite.rotation` 与 `body.angle` **全程 0**（`fixedRotation=true`）；
  - 可见子对象 `bodyParts.head.rotation` 在“向右跑动跳”起跳帧被赋 **5.329 / 5.500 / 5.528 rad**（≈305–317°）未归一化，1–2 帧后归零；“向左跑跳”为 0.928/0.931；原地跳为 0；
  - 关键序列 j2：0 → 75ms 5.329 → 5.254 → 归零（约 80ms）；head 帧 `jumping0003→0005→0006→rising→idle→falling`；
  - 截图 `local/tmp/forest-jump-game-air1.png` 抓到 `head.rotation=5.276`、`frame=jumping0002` 的翻转时刻。
- 结论：**不是 body/sprite 旋转投影**，是原版皮肤状态机给了未归一化角度；观战投影再线性插值 `0→5.329` 就会转一整圈，即“后空翻”。
- 已修：`spectator-projection.mjs` 的 rotation 平滑改为最短路径（`atan2(sinΔ,cosΔ)`），5.329 等价于 -0.954 rad，按原意倾斜而不是整圈。
- 未改原版游戏资源（`jumping` 资源属私有包，不应改）；如需彻底消除权威端跳变，应在皮肤状态机赋值处归一化，但那是原版逻辑，本次不动。
- 限制：R4 的双席位 viewer 逐帧未取到（其 WS 连 10013/10012 均 403），viewer 端证据缺失；该 403 另行核查。
- 报告 `local/tmp/forest-jump-flip.md`、数据 `forest-jump-analysis.json`。

## 2026-12-02 fix2 引入第 2 关启动回归 → 已回滚 → fix3 修复并上线

- **事故**：`forest-fix2-2255` 上线后，第 2 关所有会话在 baseline 阶段失败：`SESSION_START_FAILED: Original level did not expose a playable snapshot baseline`（约 6 秒；第 1 关正常）。根因是白名单加了 `hanging` 后，`level.objects[6]/[7]`（fullRotation 链点）顶层 `body=null`、`sprite=null`，快照位置取到 0/0 → `allObservedPositionsFinite=false` → `playableCore=false` → 权威拒绝开局。
- **处置**：立即回滚到 `20261202-multiplegame-shanyi-audit-2146`（指针 + 任务 Arguments + 重启），确认两任务 Running、公网森林页 200。
- **修复（fix3）**：
  - `state-snapshot.mjs`：hanging/pulley/roman 的 body 依次取 `object.body → object.platform.body → object.pos`，sprite 取 `object.sprite → object.platform.sprite → object.platform`；
  - `spectator-projection.mjs`：`spriteOf` 对应改为 `obj.platform?.sprite ?? obj.platform ?? obj.sprite ?? obj.body?.sprite`；
  - 单测改为真实结构（`pos` + `platform(body+sprite)`），断言 `position=(384,408)`、`allObservedPositionsFinite=true`、`playableCore=true`。
- 另有“跳跃后空翻”修复：`applySprite` 的 rotation 平滑改为最短路径（`atan2(sinΔ,cosΔ)`），避免 0↔2π / ±π 环绕时转整圈。
- 全量 `317/317` 通过；发布 `20261202-multiplegame-forest-fix3-2310`（7,645,640B，SHA-256 `0926ABC8…058BE8`），基线 2146，激活后两任务 Running。
- 公网复验（第 2 关开局 → 两次重开 → 吊杆）由线 R5 执行中；第 2 关可用性以复验为准。

## 2026-12-02 Forest 重开黑屏与吊杆穿透修复，发布 `forest-fix2-2255`

- 公网双 Chromium 复现（上一轮）：第 2 次重开（第 3 轮）后 canvas 100% 纯黑，但 `round=2`、`resetting=false`、`suspended=null`、`frames 280→317`、`lastApply.accepted=true`、`gl.isContextLost()=false` —— 状态机正常、WebGL 上下文未丢，是场景连续重建后绘制目标失效；快照里同时记录 `mechanism-type-not-projected:hanging`。
- 修复（4 处产品代码 + 2 条回归）：
  1. `server/html5-room-core.mjs`：新增 `restartLocked`，`prepareAutoRestart` 置位、`beginNewRound` 清零、`detach` 在锁定期间不再因空票集清掉 `restartPending`（此前刷新/断线会取消已批准的重开，抛 `ROUND_RESTART_NOT_APPROVED` 后 `failed` 403 → 永久黑屏）；
  2. `server/html5-research-room.mjs`：自动重开改走 `enqueue()` 串行队列（原来裸 `void restartNativeRound` 与 tick/close 并发）；`resetSlot/accept` 包 try/catch，stale 时返回 `{stale:true}` 而不是抛出；
  3. `adapters/fireboy-html5/state-snapshot.mjs` + `spectator-projection.mjs`：机关白名单扩到 `hanging/pulley/roman`；`spriteOf` 支持三类；`valueAtPath` 新增 `game.MechManager.deviceGroups["x"][N]` 映射；
  4. `adapters/fireboy-html5/spectator-client.mjs`：干净重载阈值从 `roundResets>=4` 提前到 `>=2`（第二次重建后 800ms 重载，阈值过高正是黑屏落点）。
- 新增回归：`tests/html5-room-core.test.mjs`「auto restart survives a viewer detach during the restart window」、`tests/html5-snapshot.test.mjs`「hanging and pulley platforms are projected instead of dropped」；全量 `317/317` 通过。
- 发布：`20261202-multiplegame-forest-fix2-2255`（7,645,118B，SHA-256 `38DBE9BB…872C56`），基线 2146，staging 哈希/关键文件/`node --check` 通过；激活后 `current=forest-fix2-2255`、`previous=shanyi-audit-2146`、两任务 Running；loopback `/`、`/api/games`、`/1-forest-temple/index.html` 与公网森林页均 200。
- 公网复验（两次重开 + 吊杆）由线 R3 执行中，结论以复验报告为准，未先写“已修复”。

## 2026-12-02 清理公网大厅测试房间（保留用户房）

- `D:\GameLobby\data\rooms-public.json` 原有 18 个持久房间，其中 16 个是 E2E 残留 `shy-mx*`（gameId=shanyi、saves 空）。
- 操作：备份 → `D:\GameLobby\data\rooms-public.backup-20261202-222042.json`；停止 GameLobby-Lan/Public → 删除 key 前缀 `shy-` 的条目（UTF-8 无 BOM 重写）→ 重启两任务。
- 结果：registry 剩 `2333,23333`；`GameLobby-Lan:Running`、`GameLobby-Public:Running`；公网 `/api/rooms` 返回 2 间（`23333` shanyi、`2333` forest，forest 存档 levelId=2），无 `shy-mx*`。
- 说明：loopback 8787 是 Lan 角色，读 `rooms-lan.json` 故返回空列表属正常；公网角色读 `rooms-public.json`。
- 回滚：把备份文件复制回 `rooms-public.json` 并重启任务即可恢复 18 间。

## 2026-12-02 发布 `20261202-multiplegame-shanyi-audit-2146`（已激活，公网 200）

- 包：`local/tmp/20261202-multiplegame-shanyi-audit-2146.zip`，**7,644,332 bytes**，SHA-256 `2EC73DC139E5B029BA4BBD5D5EAD1008258FA094AF622ECD6D6E507516A3F593`；含 `adapters/config/experiments/public/scripts/server/tests` + `package.json`/`package-lock.json`，排除 `local/private-games/node_modules`。
- 上传到 `D:\GameLobby\incoming\`（scp，exit 0）；staging 以活动版本 `20261201-multiplegame-lobby-visual-0335` 为基线复制后覆盖 `app/`，校验 ZIP 哈希一致、关键文件在位（含新 `scripts/verify-shanyi-boss.mjs`）、`node --check` 通过，`appFiles=529`。
- 激活：`previous-release.txt` 写入 0335 → 原子切换 `current-release.txt` → 两个任务 Arguments 改指向 2146 → 停止/启动；结果 `GameLobby-Lan:Running, GameLobby-Public:Running`，Actions 均指向 `releases\20261202-multiplegame-shanyi-audit-2146\Run-GlortonLobby.ps1 -Role Lan/Public`。脚本内置失败回滚（catch 里恢复指针）。
- **Loopback 冒烟（全 200）**：`/` 3587B、`/api/games` 10414B、`/shanyi/index.html` 11908B、`/__ruffle__/ruffle.js` 682116B、`/__lobby__/lobby.mjs` 78350B、`/__lobby__/lobby.css` 32440B、三张大厅 PNG（1,113,435 / 818,063 / 983,458）、`/loader/carnival-loader.mjs` 11523B、`ruffle_web-wasm_mvp_bg.V2SS23MS.wasm` 14,260,783B（`application/wasm`）。
- 说明：`/lobby/...` 路径返回 `HTML5_UNSAFE_PATH` 属 host 白名单行为；大厅实际路由是 `/__lobby__/...`，冒烟已按真实路由校验。
- **公网单次探测（全 200）**：`http://39.108.93.52:10011/` 3642B、`/api/games` 10414B、`/shanyi/index.html` 11912B。此前 502 未复现，未做重试。
- 回滚点：`20261201-multiplegame-lobby-visual-0335`（目录与指针均在）。
- 本次发布内容为“验收脚本 + 文档”级别改动，未改 `server/`、`public/` 运行时逻辑与 room/client cadence；Shanyi Level5 存活仍未达成，详见 `BLOCKERS.md`。

## 2026-12-02 线 G8：Boss 自然 10→0 击杀、L5 帧率修复到 29.9fps，但仍死于躲避

- Boss：run2 **10→0 / 133.2s**（9 条命中记录 + 最后 1 击；endgame 双方手动压按钮 0 次，恢复“整组换边拖 midPlayer 过按钮”后自然命中即够）；死后 `ga10 global y=361.25`，稳定，无 -177813。run1 停在 10→2、240s 预算耗尽（4→3 用 48s、3→2 用 38s），IceMan 0 次压按钮、girl 全程 3/3（保血修法生效）。
- 进 L5 血线：page `boy 3/3 / girl 2/3`，peer `boy 3/3 / girl 3/3`。
- **v7b 每页放置验证通过**：入口 `page=Level5 / peer=Level5`，两页均在出生台（fire 177.75,156.5；ice 215.7,158.75–159.35），peer 446ms 就位，未再出现 y=1808→7265。
- **L5 帧率修复成功**：实测 **29.92fps**（overall 29.94），`delayTime 2724→897 / 61.9s`，按帧估算剩余约 30s。
- **L5 仍未存活**：61.9s 进 `UpLoadScorePage`，FireMan 3→0（8 次命中，page/peer 两个副本同死），IceMan 2 血存活。失败点是躲避走法质量（命中集中在左边界 fire x≈84–146），不是帧率或入口血量。
- L6 未到达、第二枚翼 null、`girlCanFly` 未激活、飞行 0 轮执行（未测）。
- 报告 `local/tmp/shanyi-boss-normal-v8.json`；副本脚本 `node --check` 通过；未改 mirror。

## 2026-12-02 线 G7：Boss 10→0 击杀复现、世界崩坏修法验证通过；L5 瓶颈=帧率

- **Boss 击杀复现**：run1 `blood 10→0`（9 次自然命中 + 第 10 击由 FireMan 在 Boss center=1124.3 时短按，`btnY [0,6.75,6.75]`，blood 1→0）；`ga10 jihuo=true`，自然转场 L4→L5。
- **世界崩坏修法验证通过**：Boss 死后 `ga10 global y=316.15`（不再是 -177813），`jihuo` 等待期 320.8–324.8s 正常。
- run2 卡在 `blood 10→2`：endgame 让 IceMan 兜底踩按钮，girlBlood 3→2→1→0。**修法：endgame 全程只由 FireMan 补射**。
- **L5 新瓶颈**：巡逻期仅约 **21fps**，`delayTime` 按帧计（2745 帧），21fps 需约 **130 秒**，而策略只撑到 84s（两次 ~84s / ~41s）。进关血线低（fire 2/3、ice 1/3）来自 Boss 死亡交接损失。
- **新定位**：Boss 死时 peer 页可能先切 Level5，仍用 L4 坐标 applyHero 被 `skip-far`，IceMan 在 L5 从 y=1808 坠到 7265；v7b 已改为按每页 `queryPage()` 分别放置（本次 run2 未到 Boss 死亡，未验证）。
- L6 未到达、第二枚翼未拾、`girlCanFly` 未激活、飞行未执行（0 轮执行，不是 0/2）。
- Level2 首翼 `picked=true`；L2 高空走廊、两页 Dialogue2、FireMan 第 10 击均生效；`node --check` 通过；未改 mirror 脚本。
- 报告 `local/tmp/shanyi-boss-normal-v7.json`（+run1/run2 原始件与日志）。
- 已派线 G8：endgame 只让 FireMan 补射、L5 巡逻采样降到 500ms 换帧率（目标 28–30fps，墙钟 ~95s）、验证 per-page 放置、到 L6 拾第二枚翼并测飞行 2 轮。

## 2026-12-02 联机匹配/开局/结算/回大厅专项核验（线 H2）

- 22 个相关测试文件逐个跑（`--test <file>`）：**229 pass / 0 fail**，全部 exit 0。覆盖 room-lobby(17)、room-lobby-core(9)、room-registry(6)、room-expiration(5)、seat-presence(6)、tank-arena(38)、tank-arena-match(13)、tank-laser(8)、html5-room-core(18)、platform-brawl-match(5)、lockstep-match(12)、html5-level-progression(5)、html5-snapshot(14)、html5-spectator-lifecycle(3)、protocol(7)、server-lifecycle(11) 等。
- 仓库没有 `*ready*/*restart*/*result*/*round*/*rematch*/*reconnect*/*resume*` 命名的测试文件，已用等价主题文件替代并在报告写明。
- **五类不变量结论（均有代码+测试行号）**：
  1. 建房/加入：房间名 NFC+空白压缩+小写键、2–24 字符、重名写盘前拒绝、scrypt+盐+`timingSafeEqual`、未接入游戏 `GAME_UNKNOWN`、`listed:false` 禁止新建但允许既有绑定房加入；
  2. 席位：2–6 席、第三人 `ROOM_FULL`、token 顶替旧 socket（4001、token 不变）、选关离线 90s 释放、游戏中不释放、HTML5 租约 20s；
  3. 开局：HTML5 每席 ready 才 running；大厅选关要求“所有在线成员”确认（离线保留席位者不投票，六人房两人可开局，属设计）；Tank `MIN_PLAYERS=2`+READY_GRACE；换人/断线清 proposal；Bomb It 房主离开自动转移；
  4. 结束/结算：Tank `winner=null` 平局，`stop()` 用 `ended` 短路只广播一次，`onEnd` 只调一次；`endSession` 先删 sessions 再广播（重复调用直接 return）；存档推进用 `wonSaved` 去重；HTML5 重开用 `restartPromise` 防重入；断线 45s（Tank）/20s（HTML5）/空房 5s/缺员 15s 各有结束路径；
  5. 回大厅：`stopSession` 清 session/proposal、`phase=select`、重置 `lastSeen`；`leave` 释放席位；空房 10 分钟回收内存房间与持久名记录，名字可再次创建（有测试）。
- **真实 E2E**：`scripts/verify-multiplayer-lobby.mjs` 用 `E2E_VIEWER_PORT=8811`/`E2E_LOBBY_PORT=8812`（避开 8797/8798），**exit 0、ok:true、browserErrors:0**；两真实 Chromium 席位建房→加入→确认→进 forest 1 关（25.4Hz 双端、权威移动、聊天/表情）→A 刷新仍回 seat 0→双票返回大厅→回到选关“等候开局”→再建 ice 房进 ice 0 关；存档 `forest.levelId=1`、`ice.levelId=0` 落盘。日志 `local/tmp/e2e-lobby.log`。
- **风险（按严重度）**：
  - 中1：token TTL 6h，但 sweep 只清离线席位——在线超 6h 后大厅操作报 `LOBBY_TOKEN_EXPIRED` 而席位仍占用（未测）；
  - 中2：E2E 脚本默认 8797/8798，与并行 Shanyi E2E 冲突，需环境变量覆盖，脚本无占用检测；
  - 中3：结算/会话只在进程内 Map，lobby 重启会丢失进行中会话与 `session-ended` 事件且无重放（未做重启实验）；
  - 低1：宽限期五档不一致（90s/20s/20s/45s/5s+15s），无跨层组合测试；
  - 低2：“全员 ready”实为“所有在线成员”，可能与产品文案不符；
  - 低3：`listed:false` 游戏仍出现在 `/api/games` 并带标记，可被枚举（非安全边界）。
- **未覆盖**：真实胜局 `LEVEL_WON`→下一关存档推进、失败/平局结算、断线玩家结算补发、`verify-html5-round-restart`/`verify-restart-vote`/`verify-lobby-resume`、真实 Tank/Brawl/Bomb It 浏览器对局、6h TTL 与进程重启实验。
- 报告 `local/tmp/matchmaking-audit.md`；产品代码未改动。

## 2026-12-02 线 G6：两次正常链停在 Boss 1 血，L5/L6/飞行未验证

- 两次正常链（`usedSetCurrentLevel=false`）均 L1→L2→L3→L4 三次真实转场，L2 第一枚 ice 翼 `picked=true`。
- Boss 两次都是 **10→1（9 击）**，第 10 击未打出：
  - run1：血≤2 按“落到地面”执行，两席落 (1334,752.4)/(949.9,752.4) 后被 Boss 近身帧贴脸，boy/girl 各掉到 1/3，触发 `both heroes <=1 blood, abort`；
  - run2：改为血≤2 高空平移到有地板列（fire=1334 / ice=950，仍 y=560）避近身；但 girl 在 155.8s 于 x≈1010 高空被击飞到 (215.7,83.7) 2→1；164.5s 平移到 x=950 后，174.7s 在 Boss 中心 986 近身处被打到 0，abort（fire 仍 3/3）。
- **世界崩坏既未复现、修法也未在死亡瞬间验证**：死亡前 `ga10 global` 正常（run1 y=364.1 / run2 y=318.2，`jihuo=false`）。
- Level5 未进入、Level6 未到达、第二枚翼 null、`girlCanFly` 未激活、飞行未执行（0/2 属未测，不是通过）。
- 代码：`verify-shanyi-boss.mjs` 新增 ground-column park（血≤2 把 y=560 park 平移到 ga10 内有地板的两列）、Boss 死后两步 applyHero 落地（y690→752.4）、jihuo 等待期每 300ms 压回并记录坐标；`local/tmp/merge-v6-report.mjs` 合并脚本；`node --check` 通过。
- 两次 E2E 均 exit 0；端口无 LISTEN；未改 mirror 脚本；未写公网。报告 `local/tmp/shanyi-boss-normal-v6.json`（+`.run1/.run2.json`、`boss-normal-v6.run1/run2.log`）。
- 下一步（已由 G6 给出）：blood≤1 且 Boss center 落在射线窗口 [981,1125] 时，让 **3/3 的 FireMan** 短按 ray3（而不是低血席）；endgame（blood≤4）就把 ice park 移到 x=950；死亡后保留两步落地+压回，再跑一次正常链验证转场。

## 2026-12-02 线 G5：Level5 存活可达成（1/2）；正常链在 Boss 死瞬间被甩出世界

- **Level5 诊断调参（`usedSetCurrentLevel=true`，仅调参证据）**：3 次运行×2 局，最好成绩 diag3-2：`delayTime 2710→0` 并正常切 Level6，89.5s 时 delayTime=65、`fire=3/3`、`ice=2/3`、命中 4 次（x=83.85/188/102/133.5）。未达连续 2/2。
- 有效走法（相对 v4 明显改善）：开局 7s 出生台吃包；连续单向扫掠每轮 44px（fire=x-100、ice=x+100，保持 200px 间距）；每 2 轮读 14 只 DroppingBee，bee 距英雄 x<58 且 y<210 时反向跳 110px；命中后立即反向跳 130px；**取消回台补血**（v4 的 4/4 次死亡都在回台途中或出生台 x≈156-178，回台是最大死因）。
- 失败主因：fire 被 3 次命中打死，命中集中在扫掠端点，bee 从两侧夹击。
- **正常链新回归**：Boss `10→0`、`fire 3/3、girl 3/3`（v4 为 2/3、1/3，说明“两席都撤”有效），但 Boss 死后 `GotoArea#ga10 global y=-177813`，两席被甩出世界 → `chain level failed Level4`，未进 L5/L6。触发条件：Boss 死时两席仍在高空 park（fire 1370 / ice 1010）。
- Level6 `RedFlashWing local=(622.8,286.95) global=(1005,497.6)` 在诊断 diag3 拾到；但跳关使 conf 初始 false、只拾 1 枚，`girlCanFly` 未变 true；`highFallFlightTest` 未触发。**飞行 0/2 属未测，不是失败**。
- 进程：4 次运行无 `parseBlood` 崩溃（已修 parseBloodV4）；normal exit 0；diag3 超时手动停止但报告已写完；未改 mirror 脚本；未写公网。
- 报告 `local/tmp/shanyi-boss-normal-v5.json`（+`.diag1/2/3.normal.json`、`boss-normal-v5-*.log`）。
- 已派线 G6：Boss 血≤2 时把两席拉回 ga10 附近地面再收尾、Boss 死后立即拉回安全坐标；Level5 沿用已证走法；Level6 同会话两枚翼 → 飞行 2 轮。

## 2026-12-02 线 G4：两席残血进 Level5 仍死（38s/75s），命中集中在方波端点

- 正常链 L1→L5 全通、Boss 10→0 击杀；Boss 阶段把 FireMan 撤 (1376,625)、IceMan 留 (1015,581) 当诱饵，Boss 最终被 IceMan 在场时自踩按钮打死。`confAtEnd`：FireMan 2/3（挨 1 发 PigAmmo）、IceMan 1/3（最后 4 击被近身 2 次）。
- 进 Level5 血量：第1局 FireMan 2/3、IceMan 1/3；第2局 FireMan 2/3、IceMan 4/4（吃到血包）。两局分别约 38s（delayTime 1662 时 FireMan 0，命中 3 次：28.6/31.2/37.9s）与 75s（delayTime 951，FireMan 1→0，命中 4 次：9.7/16.3/27.5/33.7s）死亡。
- 命中点 x=108/168/221/228/292 —— **全落在方波折返端点**，说明“固定周期方波”会把停顿点变成落箭点。
- 未到 Level6；`highFallFlightTest`（方向键自然走落 + vy>2.5 按住上键，2 轮+对照）已写入脚本但未执行。
- 汇总阶段曾 `parseBlood is not defined`（已修 parseBloodV4）；本次 E2E exit 1（报告已出），历史三次 exit 0；端口无 LISTEN。
- 报告 `local/tmp/shanyi-boss-normal-v4.json`。
- 已派线 G5：先用诊断入口 `START_LEVEL=5` 快速调出连续 2 次存活 91s 的走法（事件驱动换向、避免端点停留、bee x 前馈），再用 1 次正常链确认并到 Level6 测飞行。

## 2026-12-02 线 G3：Level5 致死源查清（箭雨），正常链未存活；Level6 翼与 conf 经诊断入口确认

- **推翻 v2 的“2 秒速死”**：Level5 是空中生存关，两席出生即在 `GotoArea#__id171_(-2,7.1,400x300)` 内，`haveHeros=true`、`delayTime≈2747(91s)`；伤害来自天花板 14 个 `enemy::DroppingArrowBee`/`DroppingBombBee`（y≈29，`ai=findHero`，横移越过英雄 x 时掉落箭/炸弹）。只读探针原地站：boy 27.1s→2、34.5s→1、39.5s→0；girl 39.5s→2、45.2s→1；47.7s 才进 `UpLoadScorePage`。血线渐进，不是瞬死。
- **正常链未存活**：Level4 Boss 正常 10→0 击杀后进 Level5，两轮分别在 30.3s（boy 6 次掉血）、31.8s（3 次）死亡。关键阻塞：**进 Level5 时 FireMan 只有 1/3 血**（Boss 最后两次 hurt 3→2→1），continue 后存档仍 1/3；巡逻可把血包吃回 3/3（约 6s），但箭雨下仍被磨死。
- **Level6 经诊断入口到达**（`usedSetCurrentLevel=true`，明确标注，不冒充正常通关）：第二枚 ice 翼 `local=(622.8,286.95)=global(1022,497.6)`，拾取后 `shanyiConf` 为 `girlCanDoubleJump=true, girlCanFly=true, boyBlood=3/3, girlBlood=3/3`。
- **飞行严格口径 0/2**：任务指定的“起跳→松开→再按上键长按”两轮都没触发（`trigger=null`；地面起跳 vy 峰值约 2.4，空中 >2.5 窗口抓不到）。补充 `lift-fall`（抬升 100px 后自由落体再按上键）**1/1 成立**：2s 窗口内 12 个 `|vy|≤0.3`、`landed=false`、y 稳定在 141.5（地面 302.45），对照正常落地。故悬停机制存在，但正常输入下未稳定复现。
- 尝试过的存活策略：y=157 三角波（正常链两轮失败）、y=290 方波（诊断两轮，IceMan 12s 贴左墙 x=83.85 后坠落失败）；y=250/x=110..270 方波已改好未跑。
- 报告 `local/tmp/shanyi-boss-normal-v3.json`（77KB，含三轮原始采样/时间线/退出码），正常链部分备份 `shanyi-boss-normal-v3.normal-run1.json`；三次 E2E exit 0，端口已释放。
- 已派线 G4：Boss 收尾时让 FireMan 撤退保满血 + Level5 方形波躲箭 + Level6 高处自然坠落测飞行（2 轮）。

## 2026-12-02 线 G2：Boss 正常击杀成功（10 击），自然进入 Level5

- run5 正常玩法（全程 `usedSetCurrentLevel=false`）：Level4 `FatRabbitBoss` 血 **10→0**，laser 阶段 106.7s，命中序列 `17490ms→9、22926→8、24681→7、48605→6、77701→5、79633→4、81390→3、97271→2、104779→1、105.8s→0`，按钮压下 11 次；`ga10 jihuo=true`，**自然转场 Level4→Level5**。
- 血线：FireMan 对话前/后/laser 开始均 3/3，10 次命中时仍 3/3；IceMan 全程 3/3。
- 三处修法全部验证：
  - Level2 高空走廊（竖直抬到 y=100 → 定高横移 → 垂直落入）5 次运行全部 L2→L3 正常；
  - FireMan 停 (1334,748) 不进 Trigger（(1500,748) 是虚空，实测掉到 y=14827）；
  - **peer 页也会弹 Dialogue2**：只点本页不点 peer 时 peer 关卡 paused、IceMan 冻结在 Trigger 中心 (1136,741)，被 Boss 近身帧（sprite frames 40-46/shortSight）连扣 3 血；两页都点后 `peerDialogueCleared=true`、血线全程 3/3；
  - 命中免疫：每击记录 hurt label（9 个采样），等非 hurt 再压；诱饵悬停 y≈560（高于射线 604..758 与 Boss shortSight），只用 x 拖 midPlayer，安全带 right 1310/1370、left 1010/1070，Boss 卡 8s 整组换边。
- 未达成：Level5 入口 `GotoArea#__id171_ local=-2,7.1 haveHeros=true delayTime≈2748（91s）`，但链式传送把人放进 y≈157 后约 2 秒变 `UpLoadScorePage`（血 3/3，属瞬死/掉入致死区）；continue 重复 8 次未满 91s，未到 Level6，`girlCanFly` 仍 false，飞行 0 次复现。
- 报告 `local/tmp/shanyi-boss-normal-v2.json`（含击杀序列、三处修法证据、Level5 blocker、flight=not-reached）；日志 `boss-normal-v2-run5.log`，run1–4 局部报告保留。进程 exit 0，端口已释放。
- 已派线 G3：先诊断 Level5 致死源、存活过 91s 转场、Level6 自然拾取第二枚翼、飞行 2 次复现。

## 2026-12-02 线 G：正常玩法杀 Boss 未达成，但三处卡点已定位并给修法

- 3 轮 E2E（副本脚本 `scripts/verify-shanyi-boss.mjs`，原脚本未改，端口 8797/8798，全程 `usedSetCurrentLevel=false`）：
  - run1：正常链 Level1→2→3→4 三次真实 GotoArea 转场，Level2 第一枚翼真实拾取（955,209.5，`girlCanDoubleJump` false→true）。Boss 阶段从 ga10 直线传送到 Trigger 中心被地形推回，30 hops 未到达。
  - run2：再次到 Level4 并成功激活（Dialogue2 点完）。射线几何 `ray3 box=1051.3,604.45,3.65,153.55`、`btn3 box=1033.6,766.5,41,15.35`；**唯一命中证据**：`btnY=6.75`、boss center=1063.5 落在 ray3 窗口内、`blood 10→9`。但激活时两席一起进 Trigger（936..1336 x 692..772，正好覆盖按钮/Boss 活动区），Boss 立即用 PigAmmo 把 FireMan 3/3→1/3，保护逻辑 abort；命中 1 次，击杀需约 10 次。
  - run3：改「只让 IceMan 进 Trigger、FireMan 撤 (1334,748)」，但本轮在 Level2→3 转场踩地钉死亡（`pages::UpLoadScorePage`），修复版未能在 Level4 验证。
- 血线：run2 FireMan 进 Level4 时 3/3，对话期间 3/3→1/3，abort 时 1/3；IceMan 全程 3/3；`boyLife=0`、`girlLife=0` 无备用命。
- 报告 `local/tmp/shanyi-boss-normal-report.json`（+ `.run3.json`、日志 `boss-normal-run{1,2,3}.log`）。3 个 node 进程均 exit 0，端口已释放。
- 已派线 G2 按三条修法（Level2 高空走廊、IceMan-only 激活、等 `hurt` 结束再压）再跑一轮，目标：Boss 击杀→Level5 自然第二枚翼→飞行复现 2 次。

## 2026-12-02 线 H 独立复现：飞行只“条件性成立”，降级线 F 结论

- 两次独立运行（flight 模式，端口 8897/8898，`START_LEVEL=6`，**未改任何源码/wrapper**），两次进程均正常结束：run A `exit 0`/290s/`ok:true`（仅 1 条 Ruffle wasm `ERR_ABORTED`）；run B `exit 0`/315s/`ok:true`，无异常行，无 `Target crashed`。
- 两枚翼顺序两次一致：Level6 后 `girlCanDoubleJump=true`，Level2 后 `girlCanFly=true` → **冰翼按拾取次数解锁**这一点被独立确认。
- 按判定规则（非对照组 hold 中某 ≥2s 窗口 ≥5 个 `|vy|≤0.3` 且 `landed=false`，同时对照组落地）：
  - **run A 成立**：`fall-threshold` 组 32 点/8.88s，`vy [-1.8,0.2]`，`y 558.3→566.7`，`minY=536.7`，`vy≈0.2` 采样 26 个，2s 窗口内 7 个慢采样，末段离地 11.4px，`landed=false`；对照组 `vy -2.6→+2.6` 落地 `y=578.1`。
  - **run B 不成立**：所有组 `landed=true`；`fall-threshold` 实际走 `fall-peak-fallback`（`thresholdMet=false`、`airborne=false`，按键时已落地 `y=577.95`）。
- **结论降级**：飞行/悬停机制确实存在（原始采样中 `vy` 被钳到 0.2 的缓降），但两次只复现 1 次、触发窗口很窄，只能算**条件性成立、不可稳定复现**；脚本自身 verdict 两次均为 `flying=false/hover=false`（其 hover 还要求 `tailY<groundY-30`，run A 只离地 11.4px），与人工规则口径有分歧。
- **前一轮证据修订**：上一轮把 `lift-fall`（`applyHero` 人为抬到 `y=378.2`、`y` 恒定）计为飞行属人为摆位，**不应作为按键飞行证据**；上一轮 attempts 名（`ascent-edge-90ms/55ms`）与当前脚本（`scheduled-edge-90ms/60ms`+`fall-threshold`）不同，脚本 mtime 12-01 18:51 晚于该报告，不能逐字复跑。
- 报告 `local/tmp/flight-repro-report.json`，原始产物 `flight-repro-runA/B.json`、日志 `flight-repro-runA/B.log`。

## 2026-12-01 线 F：飞行/悬停（后经线 H 降级为条件性成立）；冰翼按拾取次数解锁（修正线 E 结论）

- **拾取顺序修正**：fresh Conf 下先拾 Level6 `(622.8,286.95)` 只给 `girlCanDoubleJump=true`、`girlCanFly` 仍 false；再拾 Level2 `(955,209.5)` 才 `girlCanFly=false→true`。即**按拾取次数解锁**（第1枚→二段跳，第2枚→飞行），不按关卡；线 E 报的“Level6 直接给 fly”是会话残留（`pickups[].confBefore` 可证：Level6 前 `doubleJump=false/fly=false`，Level2 前 `doubleJump=true/fly=false`）。
- **飞行/悬停成立**：`local/tmp/shanyi-flight-test-report.json` verdict `{girlCanFly:true, flying:true, hover:true, holdOnlyHover:false}`。关键数字：
  - 对照 `hold-only-control`：`holdVy -2.60..2.40`，最后 `landed=true`、`tailAbsVy=0.00`（正常落地）。
  - `ascent-edge-90ms`：`holdVy -1.80..0.20`、`holdMinY=503.8`、`holdEndY=541.6`、`tailAbsVy=0.20`、`hover=true/flying=true/landed=false`。
  - `lift-fall`：`holdVy 0.00..0.00`、`holdEndY=378.2`、`tailAbsVy=0.00`、`hover=true/flying=true/landed=false`。
  - 结论：第二次 jump 边沿后长按上键出现持续缓降/悬停（|vy|≈0.2 且不落地），纯按住上键的对照组加速下落并落地，飞行行为成立。
- 说明：该实测经 `shanyiSetCurrentLevel` 诊断跳关进入 Level6（`IntroPage.start()` 硬编码 Level1），属诊断入口；飞行**能力与行为**已实测，**正常通关路径**未打通（Level4 Boss 未击杀）。
- 触发阈值记录：需要空中 `|vy|>2.5` 且第二次 jump 边沿 + 长按；线 E 单次注入只到 `2.4` 故未触发。

## 2026-12-01 线 E：射线打 Boss 实测有效但被弹幕耗死；第二枚冰翼在 Level6 已拾取；飞行阈值未达

- **Path A 真实玩法**：FireMan 站上 btn3 → `btn.y 0→6.75`、`RayShooterController frame 1/5→5/5`、`ray3 13/13→2/13`；`boss1.blood 10→9` 实测两次（sprite 中心≈1021 与≈1172–1220）。几何：三道竖激光在各自按钮正上方（ray1/2/3 x≈1295/1174/1053，y 604–758；btn3 box 1033.6,766.5,41,15.35），Boss sprite 66–69px 宽，需再右移约 26–60px 才进光束。未击杀原因：FireMan 无备用命（`Conf boyLife=0`），Boss 弹幕在一个压放周期内把血 3→1，再中一次即 `UpLoadScorePage`，故中止。证据 `local/tmp/shanyi-level-chain-boss-report.pathA-run3.json`。
- **Path B 诊断捷径（已标注）**：第二枚冰翼在 **Level6** `baowu::RedFlashWing local=(622.8,286.95)`；经 `shanyiSetCurrentLevel(6)`+SharedObject+MainPage continue 进入并拾取，`girlCanFly` false→true（`girlCanDoubleJump` 已为 true）。第一枚仍是 Level2 `(955,209.5)` 真实拾取。证据 `…pathB-hybrid.json`。
- **飞行未证实**：注入 ArrowUp 后跳起 `y 302.45→239.45`（第一跳升程 63px 正常），随后下落 vy 0.6→2.4 落地；持续按住 17 帧全部 `vy=0`（已站地）。`controlMaxFallVy=2.40000057`、`flightMinVy=-0.19999985`，**峰值 2.4 未达 `Hero.as` 的 |vy|>2.5 触发阈值**，flySkin 未进入。结论：能飞标志已证实，飞行/悬停行为未证实。
- 线 E 改动：`ShanyiHost.as` 新增 `shanyiConf/shanyiDevices/shanyiEntityState/shanyiSetCurrentLevel/shanyiClickPageChild`；wrapper 10798B，legacy 链（L1→L4、L2 拾翼、二段跳、trace）回归通过；`verify-shanyi-mirror.mjs` 加激光 Boss 策略、诊断跳关、score page 处理、delayTime 自适应 settle、`shanyiKey` 注入。报告 `local/tmp/shanyi-flight-report.json`。
- 已派线 F 专测飞行：用“按下→松开→再按下长按”制造第二次 jump 边沿，并在 vy≥2.5 时触发，读 `shanyiConf`/`shanyiEntityState` 与 y/vy 序列，对照组单调下落。

## 2026-12-01 Level4 Boss 真身与致死机制（源码+实测）

- 线 D 实测纠正前提：Level4 运行时 `boss1` 是 `enemy::FatRabbitBoss#boss1 xy≈992.7,732.4 bounds≈956.6,690.95,201.1,171.45`，**不是 BirdBoss**；踩头/落身 3 种策略共 120 次均不扣血。
- 门激活已成功：`Trigger#__id145_` 两席进区 → `Dialogue2` 播放（鼠标点击 5 次）→ 对话移除 → `boss1.jihuo=true` → `ga10.jihuo=true`（`Level4.as:1345 enableBossName="boss1"`）。
- Boss 致死路径（`FatRabbitBoss.as:130-184,395-402`）：`hurt()` private，唯一调用点是 `move()` 内 `VRay.hitbox.hitTestObject(sprite) && vr.currentFrame<=12`；`blood=10`，归零 `died/die()`。踩头无路径。
- 射线触发（`jiguan/RayShooterController.as:100-210`）：Hero 的 `hitTestBody` 或 **Boss 的 `foot`** 与 `btnHitBox` 重叠 → 控制器帧递增；`btn.y>=5.5 && canShoot` → `shooter.openShooter()`；`btn.y<5.5` 复位。即**把 Boss 引上按钮才发射射线**。
- 线 D 另修复 Level2 地钉致死：进 `ga` 改走“高空走廊”（顶上方80px水平移动再垂直落入），链稳定通过。
- 已派线 E：按射线按钮机制实测击杀 Boss→Level5+ 找第二枚 ice 翼→测飞行；8 分钟无进展则走诊断式进入 Level5 的兜底并明确标注。

## 2026-12-01 关卡链 Level1→4 实测；Level4 为 Boss 激活门（源码确认）

- 线 A 真实双席位 `level-chain` 5 轮：Level1→2→3→4 切关成功；Level2 第一枚 `RedFlashWing type=ice @(955,209.5)` 拾取确认；Level3/4 的翼为 `type=fire`（非冰翼）。报告 `local/tmp/shanyi-level-chain-report.json`（run1..4 备份）。
- **Level4 卡点定性**：`GotoArea#ga10 jihuo=false`，两 Hero body 进区、收满钻石、拾火翼均不激活（实测排除）。源码确认是 Boss 门：`Level4.as:1069 boss1.blood=10`、`:1076 enableGotoAreaName="ga10"`；`BirdBoss.as:293-337` 英雄下落接触头/身扣血，`:375-390` 血尽死亡动画到 230 帧才 `ga10.jihuo=true`。即**踩头 10 次击败 Boss 才开门**，不是定位/镜像/钻石问题。
- 第二枚 ice 翼在 Level5+，因 Level4 未过而不可达；飞行（girlCanFly）尚未实测。已派线 D 实测踩 Boss→续链→找第二枚冰翼测飞行。
- 线 A 修复的 E2E 机制：切关即刻快照拾翼；镜像大位移失步改步长150/等待200ms；Level4 水平传送被 x≈642 墙推回改对角路径。

## 2026-12-01 Level1 走位可达性几何分析（线 B）：三路线封闭，阻挡物为运行时对象

- 报告 `local/tmp/level1-walkability.md`（脚本 `local/tmp/analyze_walk2.py`）。结论：正常单跳走位不可达 GotoArea；需二段跳（升程≥68.75px 越过 MapBox 顶 163.05）或冰翼飞行，而 Level1 英雄两者皆无（冰翼在 Level2）。
- **修正旧“9px 狭缝”解读**：ba2 底 170.3 与 MapBox 顶 163.05 实际重叠 7.25px（不是缝）；跳跃通道封死是因为跳顶 body[146.4,169.4] 与 ba2[92.3,170.3] 重叠。纯走位 body[208.8,231.8] 在 ba2/MapBox 下方，静态几何开放（走廊到 x1100 无阻挡）；实测停 x766.1 更可能来自运行时站立面右边缘，需补纯 D 不跳探针。
- **ba2/MapBox/Ladder/GotoArea/梯子顶站立面均为运行时动态创建**，不在 `level1-twips.json` 静态树；shapes.json 也无精确匹配。sim 必须运行时补入这些对象，不能只靠静态树。
- **bound1(cid141) 是 (0,0)-(1600,600) 完整实心矩形但运行时可移动** → 必为不可见边界/遮罩，sim 绝不能写进 solids。#316 越界为装饰层排除。7 个缺失形状全属 flash1 皮肤小件，非地形。
- **worldTwips 对旋转/缩放对象不可靠**（右墙 __id2_ 静态 worldTwips y255..305 错，worldMatrix 变换给 (1570,-20)-(1600,580) 才吻合）；坐标一律以 worldMatrix×pointsTwips 为准。
- 替代路线全封闭：上方 y<92 无可站平台（需升程>139.8 ≫ 跳高 62.4）；右侧底部走廊 x1151 被箱子(1166.2,394.05,100,100)挡（箱顶升程 85.95>62.4），右台阶每级 66–80px 均>62.4；x1042..1328 在 y179..257 为 285.75px 空带无地面。
- sim solids 建议：静态 36 多边形（Ground×6 + #315 28 矩形 + 箱子 + #262，右台阶逐矩形）+ 运行时 ba2/MapBox/站立面；Ladder 作可攀爬区、GotoArea 作触发器；排除 bound1/#316/BG2/CPS/传送门/camera/flash/boom。

## 2026-12-01 部署现场只读核对：主机冲突解除、公网恢复 200（线 C）

- 子智能体只读核对，报告 `local/tmp/deploy-reconcile.md`。`pcs`=10.13.24.1/hostname PCserver 是部署主机（D:\GameLobby、9 个 GameLobby-* 任务 Running）；`XT-20250409GXPM`=10.113.66.1 是另一台机器（正确 SSH 别名 `xt`），从来不是部署主机，历史“无”报告属主机误认。`XT-20250409GXPM` 不是 SSH 别名，直连会 DNS 失败。
- 活动 release `20261201-multiplegame-lobby-visual-0335`、回滚 `20261130-multiplegame-ruffle-wasm-fix-1245`；Lan/Public Actions 指向 0335 runner。三张大厅 PNG 与两个 nightly wasm 在位，allowlist 正则闭环。
- 公网单次探测 `/` 与 `/api/games` 均 200；历史 502 根因=12/1 01:07–01:12 QUIC handshake 超时致 Frp-worker 退出，04:09 自愈。未做任何远端变更。
- 遗留：22335/22336 未监听（不影响 10011）、两次 pool full 警告待观察、本地 `local/tmp/flag-mascot.png` 与远端 treasure.png 同尺寸（命名错位，以远端为准）。

## 2026-12-01 Level2 冰翼拾取与二段跳实测通过；全 14 关具名实例审计显示该版本无门

- `scripts/verify-shanyi-mirror.mjs` 的 `goto-teleport` 模式增加 `E2E_SHANYI_WING=1` 阶段：切到 `Level2` 后由 P2 页把 IceMan 分步移到冰翼坐标，再按两次 `ArrowUp` 采样。
- 真实双席位结果：
  - `Level2` 出生点右侧 `(2423.15,135.05)`，分 9 步（每步 ≤170px）移到冰翼 `(975,218)`。
  - 拾取前 objectives 有 `baowu::RedFlashWing#instance9241 xy=955,209.5 visible=true`；**拾取后该对象从清单消失**，只剩 `GotoArea#__id55_` → 冰翼被真正拿走。
  - 二段跳轨迹（P2 `ArrowUp` 两次）：`t0 y=217.95 vy=0`；`t480 y=155.55 vy=+0.2`（第一跳顶点）；`t600 y=167.55 vy=+1.2`（下落）；**`t840 y=165.15 vy=-0.8`**（vy 由 +1.2 翻成 -0.8，第二次起跳生效）；`t1440 y=217.95 vy=0`（落地）。
- 结论：`Hero.as:484-520` 的能力条件在真实运行时成立——IceMan 首次拾取 `type=="ice"` 的 `RedFlashWing` 后获得二段跳。此前“初始 FireMan 双跳无第二次上升”不再能用来否定该能力。
- 新增 `local/tmp/swf_setprop.py`：提取 ABC 常量池里全部 `__setProp_<实例名>_<所属类>_` 记录。对 `core_4_abc.swf` 共得 `266` 条，覆盖 `Level1`–`Level14`。
- **该版本没有门实例**：14 关的具名实例中没有任何 `fireDoor`/`iceDoor`（只有 `fireMan`/`iceMan`/`shooter*`/`boss1`/`ga10`/`ba1`/`ha*` 等）。`FireDoor`/`IceDoor` 在 ABC 里只作为类型引用出现，没有 `new`；`Level.as` 里它们只用于 `getChildAt(...) != this.fireDoor` 这类比较，为 null 时逻辑照常。通关链路是 `GotoArea` 链：Level1→Level2→…→Level14→`AllPassPage`。
- 因此“真实门交互”这一项的准确表述是：**该版本不存在门实例，无需验证开门**；旧任务里“门未定位”应归档为“类存在但未使用”。
- 报告：`local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`（含 `newLevelTargets`、`newLevelDoors`、`wing.jumpTrace`）。

## 2026-12-01 Shanyi Level1→Level2 转场真通过 + Level2 冰翼坐标，并更正静态分析包

- 用 `import_chat`（workbuddy 格式）导入 `~/.workbuddy/projects/e-肥鱼不乐园-Codex111-Multiplegame` 三份会话，补齐此前读不到的交接正文：那是「闪翼双星脱离 SWF 的原生还原」自动化历史，已完成形状解析 `365/490`、Level1 引用形状 `51/58`、实例 `211/251`，产物在 `local/rea/`、`scripts/rea_shanyi_*.py`、`docs/SHANYI_NATIVE_REA.md`。
- 新增 `local/tmp/swf_symbols.py`（独立 SymbolClass 提取）与 `local/tmp/swf_strings.py`（ABC 常量池字符串检索），对候选包做接收审计。
- **更正方向性错误**：此前静态分析用的 `extracted-C-lightning.swf` 里 `GotoArea=0`、`FireDoor=0`、`IceDoor=0`、`FlashWing=0`；运行时实际加载的 `local/private-games/shanyi/core_4_abc.swf` 里这些类都有（`GotoArea=6`、`FireDoor=2`、`IceDoor=2`、`FlashWing=8`），且含 `Level1`–`Level14`、`AllPassPage`、`SelectLevelPage`、`FireMan`、`IceMan`、`QuestionAndAnswerDoor`、`ElectronicDoor`。因此“包里没有门/冰翼”的旧推断是拿错了包，不是游戏缺内容。
- `scripts/verify-shanyi-mirror.mjs` 新增 `goto-teleport` 模式：镜像模式下每页只拥有自己那一席的控制权，必须 P1 页移动 FireMan、P2 页移动 IceMan，另一名角色由镜像跟进；直接改本页对方的角色会被下一帧覆盖（首次实验 IceMan 一直停在 `103`，就是这个原因）。
- 真实双席位结果：角色 body 进入 GotoArea 后 `gotoBody=true`、`haveHeros=true`，`delayTime` 从 `50` 递减；归零后约 `1.5–1.8s` 页面真正变成 `Level2`，`transitionReached=true`。报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`。
- **Level2 运行时可读目标**：`baowu::RedFlashWing#instance9182 local=955,209.5 type=ice visible=true disabled=false`；出口 `jiguan::GotoArea#__id55_ local=13.55,271.35 gotoPageName=Level3`。这是首次拿到冰翼的真实关卡与坐标，此前只有 `Hero.as` 的能力条件。
- 说明：`shanyiApplyHero` 是既有只读诊断入口，用于验证触发器机制本身；它不代表正常通关路线。Level1 的走位受 `BlackArea#ba2` 与 `MapBox` 约 `9px` 狭缝限制，正常路线仍需另找。

- 最新全量 JavaScript 门禁：`D:/nodejs/node.exe --test tests/*.test.mjs`，315/315 passed，exit code 0；包含 Forest 重开回归和 Shanyi 轨迹回归。

- `adapters/fireboy-html5/spectator-client.mjs` 移除死亡生命周期下阻止 `round.restart.vote` 的矛盾条件。
- `server/html5-research-room.mjs` 自动重开延时由 700ms 调整为 5s，避免和双席位投票竞争。
- `scripts/verify-html5-round-restart.mjs` 扩展第二轮死亡/投票/重建并检查 canvas；真实 Forest 双 Chromium 退出码 0，报告 `local/tmp/forest-round-restart-two-rounds/native-round-restart-report.json`。


- 修复 `scripts/verify-shanyi-mirror.mjs` 中遗漏的 `tapBoth` helper，并移除每次重复输出的完整关卡子对象清单；对组合按键阶段改为 100ms 采样。`node --check` 与真实双席位 Ruffle goto 探针退出码均为 0。
- 运行时确认双 Hero 能附着 Ladder：位置约 `(743.95,256.45)` / `(744,247.85)`，`inLadder=true`。W 使两角色到上层地面约 `(745.5,231.8)`。W+D 后 FireMan x 从 `745.5→754.5→766.1`，y 最低到 `169.4`，随后回落；x 停在 `766.1`。持续样本 `gotoBody=false`，`haveHeros=false`，双方页面仍 `Level1`。报告：`local/tmp/shanyi-launcher/artifacts/level1-goto-trace.json`。
- 只读 Level 子对象 bounds 显示附近 `BlackArea#ba2` (x≈779.7,y≈92.3..170.3) 与 `MapBox` (x≈786.3,y≈163.05..178.05)，约 9px 的狭缝小于约 23px Hero body，与当前路线的停滞相符；不据此推断其它路线不可达。`GotoArea` 是转场候选，不是 `FireDoor`/`IceDoor`。
- Ruffle 控制台仅报告 WebGL `GPU stall due to ReadPixels` 性能 warning；探针通过不等于切关成功。保持原 room/client cadence 未改；没有公网操作。

## 2026-12-01 大厅参考视觉补齐并本地双端验收

- 保持真实 API/房间业务不变；替换右侧女孩为参考页原始 PNG，并接入左下旗帜角色、右下宝箱。入口当前页显示黄色勾，角色增加轻微 idle 浮动；背景和角落素材遵循现有视差/减少动态处理。
- 同源 host allowlist 显式允许三张 PNG，host 回归要求合法图片 HTTP 200 + `image/png`，未知 PNG 仍 404。
- Playwright 本地桌面/手机检查：`girl.png` naturalWidth 1244、旗帜 892、宝箱 1276；三图均完整加载，公网入口选中态恰有一枚勾；1440px 与 390px viewport 均无横向溢出。截图在 `local/tmp/lobby-visual-desktop.png` 和 `local/tmp/lobby-visual-mobile.png`。
- `scripts/verify-multiplayer-lobby.mjs` 双 Chromium E2E 退出码 0，浏览器错误 0；建房、双席、Forest/Ice 入口、移动、聊天/表情、刷新恢复、回大厅和存档检查通过。
- 本地门禁：JS `314/314`、Python `24 tests (1 skipped)`、网络 `8/8`、UTF-8 `326` 个文本文件；HTML5 host 定向 `9/9`。
- 发布包 `local/tmp/20261201-multiplegame-lobby-visual-0335.zip`：7,555,303 bytes，SHA-256 `CF23BF678575C6A6E95FCEDFF4793B9EA6191C8FED6859D9D9560FF71EAA7AA8`；PCSERVER staging 校验通过，基于 `20261130-multiplegame-ruffle-wasm-fix-1245` 激活，回滚为该版本。LAN/Public 任务 Running 且 action 指向新 release。
- 之后 SSH 只重启一次 `GameLobby-Frp`；`frpc` 登录成功并加入五个 proxy（authority、bvn33、lobby、mirror、website），其中 lobby/website/bvn33 health check success，五项 proxy start success。此前公网 502 的根因是 FRP 任务退出/握手超时；未重复公网 HTTP 探测。


- 使用大厅 API 创建/加入有效房间并取得真实票据，两 Chromium 分别进入公网 `/shanyi/index.html`。双端 Ruffle 均完成菜单启动；P1 点击镜像使两端进入 `IntroPage`，剧情推进后两端均到 `Level1`。
- Ruffle nightly WASM、`shanyi-host.swf`、`core_4_abc.swf` 公网同源请求返回 200；无 pageerror。P1 D 输入使 FireMan x 从 65 增至 82.6。完整报告：`local/tmp/public-shanyi-dual-report.json`。
- 验收边界：一条 WASM 资源请求被 Chromium 标记 `ERR_ABORTED`，但资源亦有 200 响应且游戏成功进入 Level1；不能宣称零 requestfailed。此 smoke 不等于完整玩法/长期同步验收，门与冰翼能力分支仍未测。


- `verify-shanyi-mirror.mjs` 退出码 0：Level1 `shanyiDoors=none`，报告保存 115 个 Level 直接子对象；包含 `GotoArea`、机关、钻石和两个 Hero，没有 `FireDoor`/`IceDoor`。该证据只适用于 Level1 当前运行时容器。
- `verify-shanyi-dual.mjs` 和 `verify-shanyi-sync.mjs` 均退出码 0：双 Ruffle 菜单/剧情推进、输入镜像、Hero 状态纠偏、暂停/恢复通过，浏览器错误为空。
- `verify-tank-trouble.mjs` 退出码 0：本轮真实 Chromium 覆盖移动、射击、反弹、计分、重连、刷新和六席布局。


- `scripts/verify-tank-trouble.mjs` 退出码 0：双端共享随机迷宫、无侧移、刷新保留迷宫与席位、第三玩家认证/重试/刷新/重入不清分、弹反自杀和敌方一击计分/复活、加特林按住/松开、激光反射、赛后自动续局、六席布局和独立房间均通过。
- `scripts/verify-shanyi-dual.mjs` 退出码 0：双 Ruffle 均进入 `MainPage`，座位 0 开始点击镜像后双端进入 `IntroPage`，无浏览器错误。


- `cpythonrc.py` 在 `aio.pep0723.async_repos()` 前设置 `PYGPI` 与 `Config.PKG_INDEXES` 到 `/glorton-local/pygbag-runtime/archives/repo/`；`scripts/html5-research-host.mjs` 把相对 `cp312/`、`pkg/`、`vendor/` 请求映射到该仓库；`pythons.js` 的移动端检测改为安全读取 `navigator.userAgentData?.mobile`。
- 公网旧 release 曾在能进入 `playing` 的情况下仍请求 GitHub 三项 repo/wheel，并报 `window.mobile` TypeError，故不满足同源验收。此次修复版本先在 PCSERVER 不切换指针 staging 并校验，再激活新 release。
- 发布输入：code ZIP 4,644,561 bytes / SHA-256 `87151C8B6E8D4270F8165D745975C42F81B4D7D59F3083A14EE476B817104357`；runtime ZIP 12,803,128 bytes / SHA-256 `5BC397D08FD87B639C5202A35EDC2C4946CCEF9AE3A52CDBA9809909F1643359`。
- PCSERVER 当前 `20261130-multiplegame-glorton-local-1128`，rollback `20261130-multiplegame-glorton-local-0815`；LAN/Public runner 指向新 release 并运行，FRP/BVN worker 保持运行。
- `GLORTON_VERIFY_STALL=1` 专用公网复验退出码 0，`renderStallRecovered=true`，RTT `[21,531]ms`、render `[5,6]ms`；同源资源零 GitHub 请求、无 desync、刷新恢复。先前未启用 stall 模式的输出 `false` 仅表示未执行该子测试。
- 保持边界：provider-only publisher archive/source 尚未完整自托管；公网无 TLS/鉴权。

## 2026-11-30 Glorton PyGBag wheel 同源映射与公开目录修正

- `scripts/html5-research-host.mjs` 将 package index 的相对 `cp312/`、`pkg/`、`vendor/` 路径映射到本地 `pygbag-runtime/archives/repo/`；修复此前 `/glorton-local/cp312/pygame_static...whl` 404。
- `tests/html5-host.test.mjs` 增加本地 wheel 映射和缺失 wheel 404 回归，HTML5 host 定向测试 `8/8` 通过。
- `GLORTON_VERIFY_LOCAL_RUNTIME=1` 双席位 E2E 连续两次通过：`githubGameResourceRequests=[0,0]`，`commonCheckpoints=17`，`desyncRequests=0`，刷新恢复通过；`renderStallRecovered=false` 仍未覆盖通过。
- `config/games/shanyi-native.json` 设为 `listed:false`。实际 loopback `/api/games` 不再列出 `shanyi-native` 或 `platform-brawl`。
- 改动目前仅本地通过，尚未打包部署。完整发行包导入器 `public/glorton-online/provider-loader.mjs` 仍有 GitHub Pages/raw GitHub URL；它与已验证的 `glorton-local` runtime 资源流不同，完整 publisher archive 缺失时不应改指不存在的本地路径。

## 2026-11-30 BVN33 公网双席位玩法验收通过

- 正式入口为 `/bvn33/`；`/bvn33/index.html` 不是该代理入口。公网 `/bvn33/`、`client.js`、`game/net.swf` 和 Ruffle 资源均返回 200，PCSERVER `GameLobby-Bvn` 运行且 sidecar health 返回 200。
- 新增 `scripts/verify-bvn33-public.mjs`，两个真实 Chromium 完成大厅创建/加入、角色选择、`xianshi` 战斗及 lockstep WebSocket 验收。首次原地攻击未造成双方 HP 变化；按移动靠近后攻击策略重跑通过。
- 结果：`fighters=[ichigo,naruto]`、`map=xianshi`、`hpLost=[20,280]`、两个 `/bvn33/socket`、`errors=[]`。


- `provider-loader.mjs` 的五个 `chunks/app-*.bin` 请求原本指向作者 GitHub Pages，`requestSource()` 指向 raw GitHub；原因是这些请求实际承载 PyGBag 浏览器运行时和在线 Python 源码，发布包没有约 37,359,606 bytes 的浏览器归档。
- 旧 `james123wang5` Pages 分片当前返回 404；当前 `z3Ra1n` Release 的 `glorton-runtime-assets-1x.zip` 为 45,582,249 bytes 的素材包，仅含 `assets/`，不含 `app-*.bin`，不能替代浏览器归档。
- 本地源码树、历史 zip、PCSERVER `D:\GameLobby\assets`/`glorton` 均未找到完整 PyGBag 归档或五个分片。未把 loader 改成不存在的本地路径，避免直接造成冷启动必失败；取得并校验完整归档后再切同源路径。


- 正式 `npm test`（`package.json` 的 `tests/*.test.mjs` 范围）通过 `312/312`；`npm run test:network` 通过 `8/8`。
- `C:\Python314\python.exe -m unittest discover -s tests -p 'test_*.py'` 通过 `24 tests`、`1 skipped`；`C:\Python314\python.exe scripts/check_utf8.py` 通过 `323` 个文本文件。
- 直接执行 `node --test` 会递归扫入 `local/bvn-candidates` 与 `local/lan-playtest` 历史快照，产生与当前源码无关的缺文件/外部运行时失败；该命令不是项目门禁，未将其结果记入通过或失败统计。

## 2026-12-01 Shanyi GotoArea 双席位实际推进

- 使用含 `shanyiObjectives` 的本地 wrapper，Flex SDK PlayerGlobal 27.0 编译输出 7,810 bytes；原 wrapper 备份于 `local/tmp/shanyi-host-before-objective-probe.swf`。
- 真实双席位 goto 探针修正 P2 键为 `ArrowRight` 后，两席位均移动：IceMan 约 `x=103→217.9`；最终仍为 `Level1`，`GotoArea.haveHeros=false`，未发生 Level2 切换。报告：`local/tmp/shanyi-launcher/artifacts/level1-goto-trace.json`。
- `scripts/verify-shanyi-mirror.mjs --trace-mode=goto` 的本地运行退出码 0；`node --check` 和 Shanyi native 定向回归均通过，12/12。


- `ShanyiHost.as` 新增只读 `shanyiObjectives`，读取 Level 直系 `GotoArea`、门类和 `FlashWing` 的局部/全局坐标及状态字段，不改变游戏行为；用 PlayerGlobal 27.0 编译为本地诊断 wrapper。
- 双席位 Ruffle E2E 退出码 0，Level1 普通移动轨迹通过；`GotoArea#__id21_` 返回 `jihuo=true haveHeros=false delayTime=50 gotoPageName=Level2`，所以本次未满足双 Hero 触发条件。Level1 未发现 `FireDoor`/`IceDoor`/`FlashWing` 直系实例。
- 该证据不能外推其它关卡，也不能称真实门或冰翼能力已验收。


- `scripts/prepare-bvn33-sidecar.mjs` 准备锁定候选包成功；`scripts/verify-bvn33.mjs local/tmp/temple-research-root http://127.0.0.1:18745 --same-origin` 真实双 Chromium 退出码 0。
- 两个客户端到达角色选择并进入 `xianshi`，`fighters=ichigo,ichigo`，`hpLost=[40,400]`，`matchingCombatCheckpoints=33`，`videoTransport=false`，返回大厅通过。
- 旧“卡 SelectFighterStage”结论由本地 same-origin 流程修正；公网仍未部署私有 BVN SWF/sidecar，故只记录本地通过，不宣称公网 BVN 玩法通过。


- 生成 `local/tmp/20261130-multiplegame-final-0620.zip`：4,634,587 bytes，SHA-256 `0D60163175D7E5A0398389289491B86659238E7E6F685FFACD83A5BF6CD6F264`；包排除 `local/`、`private-games/`、`node_modules/`。
- PCSERVER 以活动 `20261130-multiplegame-bombit` 为基线完成远端 staging 和 SHA-256/大小校验，激活 `20261130-multiplegame-final-0620`，回滚保留为 `20261130-multiplegame-bombit`。首次激活脚本调用 Windows PowerShell 不存在的 `Restart-ScheduledTask`，指针已先切换；随后用 `Stop-ScheduledTask`/`Start-ScheduledTask` 修复两个任务，最终 LAN/Public actions 均指向 final-0620 且运行。
- 独立请求 `http://39.108.93.52:10011`：`/`、`/api/games`、`/bomb-it-7/index.html`、`/glorton-local/index.html`、`/glorton-online/browser-health` 返回 200；目录含 forest/light/ice/crystal/shanyi/shanyi-native/tank-trouble/bomb-it-7/bvn33。`/health` 和 `/bvn33/index.html` 返回 404，未将它们当作玩法证据。
- 本次发布仍不能宣称九款完整玩法通过：四款神庙报告是 staging、BVN 卡 `SelectFighterStage`、Shanyi 门和解锁能力分支未完成；WorkBuddy 正文不可读，公网无 TLS/鉴权。


- `scripts/verify-html5-viewers.mjs` 新增 `--temple-id` 参数，viewer 的存储前缀、选庙逻辑和错误信息不再固定为 Forest；固定 `entityCount=17`、必须有 movable Box、必须存在低层 Fireboy 宝石的假设改为按实际关卡条件检查。
- Light、Ice、Crystal 现在均在同一临时 staging（四份原包 + 共享 `lib/require.js`）完成真实 authority + 两个独立 Chromium viewer 验收，均退出码 0、14 项检查通过。报告分别为 `local/tmp/accept-light-staged/viewer-report.json`、`local/tmp/accept-ice-staged/viewer-report.json`、`local/tmp/accept-crystal-staged/viewer-report.json`。
- Light SHA-256 `8555c8a58347f22b8c055d758a034b67ac336c581853b7f589bbebeb066f1a6e`；Ice `5e741621b1d530ab74f59c5ae5c05883949a219f49599db5ffece454c6d95811`；Crystal `2ed1af4bc9449801d51a3927cd4fea562a417ccf49bf5501f696eabcd7420ff8`。
- 三款实际统计均为 `diamonds=5`、`doors=2`、`mechanisms=5`，无可验证 movable Box；低层 Fireboy 宝石路线也不满足脚本的安全候选条件，故这两项明确记录为 skipped。双席位连接、冻结 viewer 物理、双角色输入/渲染同步、暂停/恢复、离开暂停、晚加入和控制权恢复均通过。
- 早期 60 秒菜单超时和 `null.x` 现象未在当前 staging 重现；shared-assets 与 RequireJS 已满足 host，不能再把历史现象当稳定根因。原始私有包未修改，staging 仅用于本地研究验收。


- 将四份私有神庙包复制到 `local/tmp/temple-research-root`，并复用同一外部目录中的 `lib/require.js`；没有修改原包。
- 森林神庙真实 authority + 两 viewer 报告 `local/tmp/accept-forest/viewer-report.json` 通过 14 项核心检查，覆盖双角色输入/同步、画面更新、箱子、宝石拾取、暂停/恢复、离开及晚加入。
- 光明、冰雪、水晶神庙 authority 页面 60 秒未进入菜单；结果见 `local/tmp/accept-light/viewer-report.json`、`accept-ice/viewer-report.json`、`accept-crystal/viewer-report.json`。尚无浏览器异常细节，仍视为未通过。
- `scripts/verify-shanyi-mirror.mjs` 退出码 0：双席位进入 Level1、输入 relay 生效，46 帧 D 轨迹由 FireMan x=65 至 x=238.8；探针为 `doors=none`。真实门与未覆盖物理仍未验证。
- `scripts/verify-tank-trouble.mjs` 退出码 0，真实 Chromium 覆盖控制、房间/刷新、射击、激光、击杀重生、系列重开和多人模式。

- `scripts/verify-bomb-it-room.mjs` 修正了响应式验收的 DPR 计算：直接使用 iframe CSS `getBoundingClientRect().width`，并将显示宽度与实际可用舞台宽度比较。实测 `displayedWidth=670`、`availableWidth=670`、40Hz 目标运行约 40 FPS。
- 修正刷新重连判定：原版 SWF 初始化会先发 `resume frame 196`，随后产生一次内部 `resume frame 0`；脚本现在要求正帧 resume、至少 3 个与原席位匹配的权威 checkpoint，并接受对局自然结束，不再用不存在的“最高采样帧 + 60”误报失败。
- 通过命令 `node scripts/verify-bomb-it-room.mjs --test-setup --test-reconnect`：双玩家进入、设置 `FashionShop/kill`、刷新保留、断线恢复、重载恢复、8 个 matching checkpoints、缓存重入均通过；最终输出 `passed=true`、`confirmedFrame=180`、退出码 0。
- `scripts/prepare-bomb-it-netplay.mjs` 已重新同步 `experiments/bomb-it-netplay/netplay.mjs` 的 `randomSeed` 时钟修复到默认 `local/bomb-it-preview`，消除了刷新后地图网格分叉和 `MATCH_DESYNC`。

## 2026-11-30 Bomb-It 修复 release 激活与公网复验

- 发布包 `local/tmp/20261130-multiplegame-bombit.zip` 大小 `4,633,862` bytes，SHA-256 `DDD1F72D16A1CDF30A22E1FEAB673B0F909098B86A399F05E287A87B1FF67A64`；PCSERVER 从 `20261130-glorton-ack-local` 创建 `20261130-multiplegame-bombit`，回滚点保留。
- staging、激活、catalog 和 Glorton health 均通过；LAN/Public/FRP 任务运行，LAN/Public Action 指向新 release runner。
- 公网入口和资源 HTTP 200；公网 Glorton 双席位通过：`commonCheckpoints=16`、`recoveryTick=364`、`rejoinCatchUpTick=396`、`desyncRequests=0`、`refreshRecovered=true`。
- 最新本地门禁为 JS `312/312`、Python `24 (1 skipped)`、UTF-8 `323`、网络 `8/8`、Tank E2E 通过。公网目录包含 8 个 catalog 条目（含内部 `shanyi-native`），Glorton 使用独立入口。

- 根因：旧 stage 构建使用了无 `frame_ack` 的旧 `sync_client.py`，浏览器收到 12 帧后 credit 耗尽；主工作区 `scripts/build-glorton-local.py` 重建后 APK 内含 `acknowledge(snapshot["tick"], True)` 与 `acknowledge(tick, False)`。
- 本地双席位回归通过：`startupCatchUpTicks=[58,58]`、`recoveryTick=363`、`rejoinCatchUpTick=413`、`allInputs=true`、`refreshRecovered=true`、`desyncRequests=0`；JS 全量 312/312。
- 新 release：`20261130-glorton-ack-local`，从 `20261129-multiplegame-full-2325` 复制，旧 release 保留回滚；PCSERVER 当前指针和 LAN/Public 任务均已切换到新 release。
- 同源 `app.apk` 远端 SHA-256 `C368E3D74573E2E8C68A5CFB07023E830DE71C151AEB784283CB24943B504498`，大小 `44,796,579` bytes；公网 `/glorton-local/index.html` 和 `/glorton-local/app.apk` 均 HTTP 200。
- 公网双席位回归退出码 0：`startupCatchUpTicks=[47,43]`、`recoveryTick=365`、`rejoinCatchUpTick=398`、`desyncRequests=0`、`allInputs=true`、`refreshRecovered=true`。`renderStallRecovered=false` 表示本次未触发渲染停顿恢复场景，不是失败。
- 说明：同源 APK 消除了 GitHub 游戏分片跨域依赖；Pygbag `pythons.js`/Python runtime 仍由其 CDN 加载，若要完全离线还需单独镜像整套 runtime。公网仍为无 TLS、无鉴权可信测试环境。


- Package: `local/tmp/20261129-multiplegame-full-2325.zip`, 12,440,403 bytes, SHA-256 `04DB0D519A901BEA8B12488195A7E5EF2387CB44DF85EA37F6BE0C2C352B46F7`; 465 entries, excluding `local/`, `node_modules/`, `private-games/`, and nested ZIP files.
- Fixed the staging script package filename and the activate script's undefined `$tasks`/`$ports`. Both viewer task actions now point to the 2325 `Run-GlortonLobby.ps1`; remote task states are Running and worker logs confirm 2325 startup.
- Active release: `20261129-multiplegame-full-2325`; rollback: `20261129-multiplegame-full-2130`. `GameLobby-Frp` is Running and the configured `D:\\GameLobby\\bin\\frpc.exe` process exists.
- Local gates: JS `312/312`, Shanyi simulator/native-room focused `14/14`, Python `24` tests (1 skipped), UTF-8 `323` files, network authority `8/8`, and Tank Trouble Chromium E2E exit code 0.
- Independent post-switch HTTP probes returned 200 for `/`, `/api/games`, Glorton health, Tank, lobby JS, Shanyi, Bomb-It 7, and BVN entry. The catalog lists `forest,light,ice,crystal,shanyi,shanyi-native,tank-trouble,bomb-it-7,bvn33`; `shanyi-native` is an extra listing, not a substitute for Shanyi Flash.
- Full original-game gameplay is not established for all nine. FireDoor/IceDoor interaction, unlocked IceMan double jump, fasting, flight, and several private-service/package-dependent game paths remain open. WorkBuddy正文 is still unavailable; public HTTP has no TLS/authentication.

## 2026-11-29 历史部署快照（superseded by 2325）

- Current at that point: JavaScript `312/312`, but UTF-8 scan covered 322 text files; the 11-30 scan covers 323.
- Active release `20261129-multiplegame-full-2130`, rollback `20261128-glorton-cover`; LAN/Public actions were found drifting to the retired 20261126 Bubble runner. This was corrected in 2325.



- Added the real Ruffle `air-brake` artifact and fixture. The fit window is FireMan frames 20-29, before Level1 terrain contact at frame 30.
- Implemented the `Hero.as:1669-1681` airborne idle branch in the native 60Hz simulator: source-step drop `0.15` world units, separate `>0.2` braking and `<=0.05` stop conditions, represented as two native ticks per source frame.
- Focused simulator regression passes 12/12. Air-brake residual is x MAE `6.32e-15px`, max `2.84e-14px`, mean velocity residual `0` after source-time normalization.
- Room/client cadence is unchanged. This fit covers only the Level1 FireMan airborne release segment; landing impulse, fasting, IceMan flight, other collisions and doors remain open.


## 2026-11-29 Shanyi runtime and physics

- Target: private original package `local/private-games/shanyi/core_4_abc.swf`; no public deployment or writes.
- Real lobby E2E now opens two Ruffle browser seats, reaches `pages::MainPage`, advances through `pages::IntroPage`, and enters `Level1`. IntroPage timing varies; the test clicks at the arrow coordinate up to six times and stops only after the page actually changes.
- Reproducible trace artifact: `local/tmp/shanyi-launcher/artifacts/level1-hero-trace.json`. The wrapper buffers one sample per `ENTER_FRAME` and records frame number, both Hero local x/y, Box2D velocity, and current page. Input is fixed to P1 D down at frame 2 and release at frame 38; this is a frame-indexed trace, unlike the earlier wall-clock polling run.
- Decompiled source facts:
  - `wck/World.as:56`: default conversion scale is 60 pixels per Box2D unit, invalidating the earlier 200 px/unit estimate based on sprite bounds.
  - `wck/World.as:58,405-416`: each ENTER_FRAME step passes a fixed 0.05-second timestep.
  - `Level.as:364-367`: regular levels set gravityY=4; Level9 overrides to 2. `World.as:66` gravityY=10 is only the base default.
  - `hero/Hero.as:1498-1514`: the right-input path applies a 0.15 impulse, then directly assigns normal x velocity 1.5; fasting sets it to 3.
  - `hero/Hero.as:1633-1645`: 1.1 is only the IceMan flight branch cap, not normal running speed.
  - `hero/Hero.as:1570-1575`: jump handling applies -1.6 impulse then sets y velocity to -2.8.
- `data/shanyi/hero.json` separates source constants, runtime measurements and fitted results. Native cadence remains 60Hz, with two native ticks per Level1 frame. Ordinary run fit: input offset 2/alignment 0, x MAE `0.02210px`, max `0.04934px`. Single jump fit: `gravity=540px/s²`, `jumpSpeed=267.75px/s`, input offset 2/alignment 0, y MAE `1.05px`, max `2.10px`. Ground-brake trace: D held 7 observed source frames on the flat start floor; `Hero.as:1652-1668` subtracts one world velocity unit per step while `|vx|>=1`, then measured contact friction reduces velocity by about `0.0309839` units/source step. Native fit uses a 90px/s drop per source step and low-speed friction `83.656436px/s²`; replay from the observed pre-brake state gives x MAE `0.105505px`, max `0.203080px`, mean vx residual `1.82e-8px/s`. Air braking, double jump, fasting, flight and collisions remain provisional; room/client cadence was not changed.
- Post-jump landing trace and fixture: `local/tmp/shanyi-launcher/artifacts/level1-jump-brake-trace.json` and `tests/fixtures/shanyi-level1-jump-brake-trace.json`. FireMan lands on the elevated surface at `y=157.35` at frame 37; after D release, frames 38-43 fit with x MAE `0.049656px`, max `0.122806px`, and mean vx residual `1.14e-8px/s`. This confirms the existing ground-brake model for the post-landing tail, not the landing collision impulse. Latest verification: focused simulation 11/11, native-room 2/2, full JavaScript 311/311. Cadence unchanged; no public deployment was touched.
- Level1 has no `FireDoor`/`IceDoor` object in the live `shanyiDoors` query or its 115 direct children at initial gameplay state. It does have `jiguan::GotoArea#__id21_`, Level-local x/y `(781.2, 179.05)`, bounds `(781.2, 179.1, 261, 78)`, `visible=false`.
- `Level1.as:286-290` configures that GotoArea to `gotoPageName="Level2"`, `setCurrentLevelTo=2`, `jihuo=true`, `selfControll=true`, `selfMove=true`; `GotoArea.as:123-125` requires both Hero hit bodies in the trigger, and `:214-265` performs the page transition. This is a level-transition trigger, not a FireDoor/IceDoor location.
- Static search across decompiled `script/scripts/**/*.as` found no `new FireDoor` / `new IceDoor` expressions or assignments to `fireDoor` / `iceDoor`; the fields are declared in `Level.as` and referenced by cleanup logic only. Runtime/timeline instantiation remains a possibility, so this does not prove doors are absent from every level.

## 2026-11-29 公网发布

- 本地发布包 `local/tmp/20261129-multiplegame-full-2130.zip`：4,575,982 bytes，SHA-256 `9D423CAABD768EFFBA4844C30E000603B6317E5E8BA42CE39428AF44B99CEAA7`；包排除 `local/`、`node_modules` 和私有原始游戏。
- PCSERVER 以 `20261128-glorton-cover` 为基线创建 staging，10 项 app/资源依赖通过；两次验收脚本问题（误将 `platform-brawl` 当 listed 游戏、PowerShell 5.1 中文 JSON 解码）均自动回滚，未污染活动指针。
- 最终原子切换为 `20261129-multiplegame-full-2130`，回滚点保留为 `20261128-glorton-cover`。LAN/Public/FRP 任务和端口恢复运行。
- 独立线上检查：公网首页、`/api/games`、Glorton browser health、Tank Trouble HTML、`/__lobby__/lobby.mjs`、Glorton 封面、Shanyi 页面均 200；`verify-network.mjs` 的真实 WebSocket/AS3 authority 检查通过。
- 公网目录返回 8 个 listed 游戏；`platform-brawl`（云台乱斗）为 `listed:false`，排除在有效范围外。BVN 直接静态路径 404，属于独立服务/票据入口限制，不能据此声称 BVN 玩法已做公网浏览器验收。
- WorkBuddy 分享页只返回标题，正文不可读；已记录为证据限制。公网无 TLS/鉴权，只按可信测试环境处理。

## 2026-12-02 Shanyi v5：Level5 91s 存活诊断与正常链（未通关）

- 诊断入口（`E2E_SHANYI_START_LEVEL=5`，`usedSetCurrentLevel=true`）3 次运行：diag1 0/2、diag2 0/2、diag3 1/2（第二次满 91s 切 Level6）。未达连续 2/2。
- 策略：7s 出生台吃包；连续 44px/轮单向扫掠、两席相隔 200px；bee 距 x<58 且 y<210 时反向跳 110px；命中后反向跳 130px；取消回台补血（4/4 次死亡在回台途中/台上）。
- 正常链 1 次：Boss 10→0、两席 3/3，但 Boss 死后 Level4 GotoArea global y=-177813（世界坐标崩坏），两席掉出世界，未进 Level5；exitCode 0。
- 诊断切 Level6 拾到第二枚 ice 翼 local=(622.8,286.95) global=(1005,497.6)，但跳关时 girlCanDoubleJump=false，girlCanFly 未激活，飞行未测（0/2 未执行）。
- 报告 `local/tmp/shanyi-boss-normal-v5.json`；`parseBlood` ReferenceError 未再现（v4 报告段已用 parseBloodV4）。
