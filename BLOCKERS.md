## 2026-12-03 Forest 黑屏/输入失效已修复并公网验收（吊杆站立受关卡熔岩阻塞）

- 重开黑屏与重开后输入失效：**已修复**（根因 `physics.box2d.paused` 未随 `game.paused` 解除 + 客户端 pre-ready room 停发输入）。公网两独立房间 × 两次重开 4/4 轮通过：无 reload、无掉大厅、画面正常、KeyD 位移 76–86px。
- 吊杆“穿透”：**投影已修复**（hanging 位置/显示有限且一致，`unsupported` 无相关项）。真实站立未到达——P2 键盘仅走 83px 即被底部熔岩杀死，属关卡陷阱/路线阻塞，非本次缺陷；已在验收报告记录。
- 第 2 关开局、跳跃角度（头 rotation 0、无整圈翻转）均无回归。
- 当前公网：`20261203-multiplegame-forest-fix6-0105`（回滚 `forest-fix3-2310`）；门禁 `317/317`、UTF-8 `329`。

## 2026-12-03 闸门已通过并发布 fix6，等公网验收

- 根因：重开后 `physics.box2d.paused` 未随 `game.paused` 解除，权威输入桥整段跳过 → 输入排队不消费。
- 修复：`enginePause()` 同步 `physics.box2d.paused`；配合 rebind（不重建场景）、实时 room 镜像、权威桥惰性重装。
- 本地闸门连续两次 `passed`（10 项含两轮重开与第二次画布检查，errors 空）；全量 `317/317`。
- 已发布 `20261203-multiplegame-forest-fix6-0105`（回滚 `forest-fix3-2310`），两任务 Running，公网三处入口 200。
- R9 公网验收中（A 第 2 关开局、B 两房间两次重开+输入、C 吊杆、D 跳跃角度）；全部通过前目标不结束。

## 2026-12-03 闸门第 2 轮：客户端/房间已修好，剩“权威输入队列不消费”

- 已修：`round-reset` 的 pre-ready room 导致客户端停发输入（state 广播带实时 room + 客户端镜像）；权威桥惰性重装；harness 加反节流 flags。
- 现状：viewer `acceptsInput=true`、`heldKeys=[KeyD]`、`lastSent.seq0/moveX1`；权威 `slots[1]` 仍 `queued=1 ack=-1`，但 `gameplayUpdates=1023`（包装器跑过）。矛盾点：包装器计数在涨、队列却不消费 → 需在权威页按 200ms 采样 `inspect()` 与 `level.pers2.update===wrapper`，看 `pers2.update` 是否在重开后停止被调用，或调用的是另一个 actor 实例。
- 公网未变（fix3），WIP 未发布；闸门未过。

## 2026-12-03 长期目标已建；页内 rebind 解决绘制，重开后输入仍不通

- 目标：彻底解决 Forest 两次重开黑屏/输入失效，以本地两轮回归为闸门，必要时逆向重构；未达验收或确认阻塞前不结束。
- 依据 field guide「客户端只重建视觉状态、快照恢复、重绑原槽」，改为页内 `projection.rebind()`，不再重建场景/整页重载；权威侧在 `accept/resetSlot` 失败时惰性重装输入桥并重试。
- 本地闸门结果：重开后画面正常（viewer `frames 484/476`、`lastApply.accepted` 17 实体、无 lifecycle）；但输入 `moveX=0`、房间 buffer `queued=1/ackSeq=-1`、`gameplayUpdates=0`，第二步超时。缺口收敛为“重开后客户端按键状态/焦点”与“房间 buffer 未 drain”。
- 公网仍为 `forest-fix3-2310`；WIP 仅在本地，未发布。

## 2026-12-03 重开黑屏仍未解（reload 路线放弃），公网回滚到 fix3

- fix5 复验 0/2：每次重开后 9 次 WS 握手全部被拒（复用同一 resume ticket），最终掉大厅；服务端仍把旧席位算在线。
- reload 即断线、服务端宽限内不释放座位，两条语义冲突；加重试只是延后掉大厅。fix4/fix5 均判失败，已回滚 **fix3**（两任务 Running）。
- fix3 可用范围：第 2 关开局、吊杆投影、跳跃角度最短路径；**连续两次死亡重开仍可能黑屏**（未修复）。
- 后续方向：服务端 resume 顶替/断线即 detach，或页内 projection 重绑，或画布健康检测后再恢复；任何一条都必须先过本地 `verify-html5-round-restart.mjs` 两轮真实回归再上线。

## 2026-12-02 fix4 掉大厅已回滚；fix5 加重连重试待复验

- fix4“每次重建都 reload”导致每次重开 WS resume 被拒 → 自动跳大厅（确定性回归，3/3 房间）；已回滚到 `forest-fix3-2310`。
- fix5 在客户端加 resume 重试（最多 8 次、1200ms 间隔，成功即清计数），其余保持每次重建 reload；已发布 `forest-fix5-2345`（回滚 `forest-fix3-2310`），两任务 Running。
- 判据修正：第 2 关正常画面纯黑 7.5%–17.1%，“<5%”不适用；改用 URL 仍在游戏页 + `__game`/`game.state==='level'`/`levelStarted` + `#game-boot` 隐藏 + 轮次正确。
- R7 复验中；通过前不写“已修复”。

## 2026-12-02 第 2 关已恢复、吊杆投影已修；重开改“每次重建都重载”待复验

- fix3 公网：第 2 关 5/5 开局成功（`playableCore=true`、`mechanisms=8`）；hanging 位置/显示有限且 `unsupported` 无相关项；真实站立未完成（被熔岩杀死）。
- 重开只有 1/2：房间 A 第二次重开未 reload、canvas 全黑；C/B reload 后截图仍在加载页（未等到就绪）。根因 `roundResets` 跨 reload 归零导致阈值 2 失效。
- fix4 改为每次重建后都 reload（`roundResets>=1`，1000ms），已发布 `forest-fix4-2328`（回滚 `forest-fix3-2310`），两任务 Running。
- R6 正在复验：要求 reload 后等 `#game-boot` 隐藏再判 canvas 黑像素；通过前不写“已修复”。

## 2026-12-02 fix2 第 2 关启动回归已回滚，fix3 修复上线待复验

- `forest-fix2-2255` 因 hanging 顶层无 body/sprite 导致第 2 关 `playableCore=false`，所有 level-2 会话 `SESSION_START_FAILED`；已回滚到 `shanyi-audit-2146` 并确认服务恢复。
- `forest-fix3-2310` 修正 body/sprite 解析（`platform.body` / `platform` / `pos`），单测覆盖真实结构并断言 `playableCore=true`；全量 `317/317`；已激活，两任务 Running。
- 另修“跳跃后空翻”：rotation 平滑改用最短路径角度差，避免环绕时转整圈。
- 公网复验（第 2 关开局、两次重开、吊杆站立）由 R5 进行；在通过前不写“已修复”。

## 2026-12-02 Forest 两个投诉已修并部署，公网复验中

- **重开黑屏**：复现证据显示状态机正常（`round=2`、`suspended=null`、快照推进、`lastApply.accepted=true`、WebGL 未丢），黑的是画布——场景连续重建后绘制目标失效。修复：`restartLocked` 保护（断线不再取消已批准重开）、自动重开入 `enqueue` 队列、输入桥 stale 降级、干净重载阈值 `4→2`。
- **吊杆穿透**：确认为观战投影缺失（`mechanism-type-not-projected:hanging`），非权威物理穿透。修复：白名单扩 `hanging/pulley/roman` + `spriteOf` + `deviceGroups` 路径。
- 全量测试 `317/317`；已部署 `20261202-multiplegame-forest-fix2-2255`（回滚 `20261202-multiplegame-shanyi-audit-2146`），两任务 Running，公网森林页 200。
- 公网复验（两次重开、吊杆站立）由 R3 进行；未复验前不写“已修复”。

## 2026-12-02 项目收口：发布完成，Level5 通关按用户决定不再追求

- **发布已上线**：`20261202-multiplegame-shanyi-audit-2146` 为活动版本，回滚点 `20261201-multiplegame-lobby-visual-0335`；`GameLobby-Lan/Public` 均 Running，8787/8788 正常监听；loopback 与公网单次冒烟全 200。
- **Shanyi Level5 收口**：Boss 自然击杀、世界崩坏修复、每页放置、帧率 29.92fps 均已验证；剩余失败是躲避操作质量（FireMan 8 次被 DroppingBee 命中），**按用户判断属执行水平而非代码缺陷，不再追加尝试**。因此 Level6 第二枚冰翼与飞行 2 轮保持“未测”，不作为阻塞项继续推进。
- **已确认、不再改动的结论**：两枚冰翼按拾取次数解锁（首枚二段跳、次枚飞行）、本版本无实体门（GotoArea 链通关）、Level1 正常单跳走位几何封闭。
- **联机链路**：229 项测试通过 + 真实大厅往返 E2E 通过；3 条中危风险（6h token/席位占用、E2E 默认端口冲突、结算仅进程内）记录在案，未在本次发布中修改。
- **若需回滚**：把 `current-release.txt` 指回 `20261201-multiplegame-lobby-visual-0335`，并将两个任务 Arguments 的 release 名替换回 0335 后重启任务。

## 2026-12-02 已发布激活 `…shanyi-audit-2146`；Shanyi Level5 存活仍未达成

- 发布：ZIP 7,644,332B / SHA-256 `2EC73DC1…A3F593`，基线 0335 → staging 校验通过 → 激活；`current=20261202-multiplegame-shanyi-audit-2146`、`previous=20261201-multiplegame-lobby-visual-0335`、两任务 Running；loopback 与公网单次冒烟全 200。
- 发布范围：验收脚本+文档级，未改 `server/`/`public/` 运行时与 room/client cadence。
- **仍未达成**：Shanyi 正常链 Level5 91s 存活。G8 已把帧率修到 **29.92fps**、进关血线 3/3 与 2/3、每页放置正确，但仍于 61.9s 死亡（FireMan 8 次被 DroppingBee 命中，集中在左边界 x≈84–146）。下一轮只改躲避算法（加密威胁扫描/扩大反向距离），不要动帧率与入口血量。
- 因此 Level6 第二枚翼、`girlCanFly=false`、飞行 2 轮仍为未测；两枚翼解锁规则与首翼二段跳已确认。

## 2026-12-02 联机链路核验通过（229 项），遗留 3 条中危风险

- 22 个测试文件 **229 pass / 0 fail**；真实大厅 E2E（端口 8811/8812）**exit 0、ok:true、browserErrors:0**：两席位建房→加入→确认→forest 1 关（25.4Hz 双端、权威移动、聊天/表情）→刷新回席→双票回大厅→再开 ice 房，存档落盘。
- 五类不变量（建房/席位/开局/结算/回大厅）均有代码与测试行号支撑，结论为正确；两处语义需注意：大厅选关是“所有在线成员确认”而非“全员”，`listed:false` 仍出现在 `/api/games`（仅标记，非安全边界）。
- 中危风险：① 在线超 6h 后 token 过期但席位仍占用；② E2E 脚本默认端口与 Shanyi 冲突且无占用检测；③ 结算/会话仅在进程内 Map，lobby 重启会丢进行中会话与事件且无重放。
- 未覆盖：真实胜局→下一关存档推进、失败/平局结算、断线结算补发、真实 Tank/Brawl/Bomb It 浏览器对局、6h TTL 与重启实验。
- 报告 `local/tmp/matchmaking-audit.md`。

## 2026-12-02 Boss 收尾卡在 1 血（两次正常链），L5/L6/飞行未验证

- 两次正常链（`usedSetCurrentLevel=false`）均 L1→L4 三次真实转场、L2 首翼拾取；Boss 两次都 **10→1（9 击）**，第 10 击未打出：
  - run1 血≤2 落地收尾 → 被 Boss 贴脸，boy/girl 各掉 1/3 → `both heroes <=1 blood, abort`；
  - run2 改高空平移有地板列（fire 1334/ice 950, y=560）→ girl 在高空 x≈1010 被击飞到 (215.7,83.7) 2→1，后于 Boss 中心 986 近身被打到 0 → abort（fire 3/3）。
- 因此 **Boss 死亡瞬间未出现**，`ga10 global y=-177813` 崩坏既未复现、修法也未验证（死亡前 ga10 正常：run1 y=364.1 / run2 y=318.2）。
- Level5 未进入、Level6 未到、第二枚翼 null、`girlCanFly` 未激活、飞行未执行（0/2 属未测）。
- 两次 E2E exit 0、端口无 LISTEN；报告 `local/tmp/shanyi-boss-normal-v6.json`。
- 下一步（G6 建议）：blood≤1 时改由 **3/3 的 FireMan** 在 Boss center 落入 [981,1125] 时短按 ray3；endgame（blood≤4）即把 ice park 移到 x=950；保留死后两步落地+压回。

## 2026-12-02 Level5 存活可达成 1/2；Boss 死瞬间世界崩坏待修（G6）

- Level5 诊断：最好一次 `delayTime 2710→0` 正常切 Level6（fire 3/3、ice 2/3、命中 4 次），但 3 次运行只有 1 次成功，属运气型。
- 有效走法：开局 7s 吃包；连续单向扫掠 44px/轮，fire/ice 保持 200px 间距；每 2 轮读 bee，距英雄 x<58 且 y<210 时反向跳 110px；命中后反向跳 130px；**不要回出生台补血**（回台是最大死因）。
- 正常链新回归：Boss 10→0、两席 3/3 击杀成功，但 Boss 死后 `ga10 global y=-177813`、两席被甩出世界，未进 Level5。触发条件为 Boss 死时两席仍在高空 park。
- Level6 第二枚翼坐标已确认 `(622.8,286.95)`；飞行仍为**未测**（非失败）。
- 报告 `local/tmp/shanyi-boss-normal-v5.json`；G6 正在修 Boss 死前拉回地面并跑最后一次正常链。

## 2026-12-02 Level5 致死源=天花板箭雨（非秒死）；正常链未存活，飞行严格口径 0/2

- Level5 出生即在 `GotoArea#__id171_(-2,7.1,400x300)` 内，`delayTime≈2747(91s)`；14 个 `DroppingArrowBee/DroppingBombBee`（y≈29，`ai=findHero`）横移越过英雄 x 时掉箭/炸弹，血线渐进 3→2→1→0；探针原地站 47.7s 才进 `UpLoadScorePage`。
- 正常链未存活：两轮 30.3s / 31.8s 死亡；阻塞是**进 Level5 时 FireMan 只有 1/3 血**（Boss 最后两击），存档延续；血包可回 3/3 但箭雨下仍磨死。
- Level6 第二枚翼 `(622.8,286.95)` 与 `girlCanFly=true` 仅经诊断入口确认（`usedSetCurrentLevel=true`）。
- 飞行严格口径（起跳→松开→长按）**0/2**；`lift-fall`（人为抬升后落体）1/1 成立，故悬停机制存在但正常输入未稳定复现。
- 报告 `local/tmp/shanyi-boss-normal-v3.json`；线 G4 正在试“Boss 收尾保满血 + Level5 方形波躲箭 + 高处自然坠落测飞行”。

## 2026-12-02 Level4 Boss 已正常击杀并进 Level5；剩 Level5 速死与飞行复现

- 正常玩法（`usedSetCurrentLevel=false`）Boss `blood 10→0`，10 击命中序列完整（`17490ms→9 … 105.8s→0`），`ga10 jihuo=true`，自然转场到 Level5；两席 laser 阶段全程 3/3。
- 三处修法已验证：Level2 高空走廊（5 次 L2→L3 全过）、FireMan 停 (1334,748) 不进 Trigger、**两页都要点 Dialogue2**（否则 peer paused、IceMan 被近身帧打死）。
- 新卡点：Level5 `GotoArea#__id171_ local=-2,7.1`，`delayTime≈2748(91s)`；把两席塞进 y≈157 后约 2 秒变 `UpLoadScorePage`（血仍 3/3，瞬死/掉出），continue 8 次未满 91s。
- 第二枚翼（Level6 `≈622.8,286.95`）与飞行复现（目标 2/2）待线 G3。
- 报告 `local/tmp/shanyi-boss-normal-v2.json`。

## 2026-12-02 飞行降级为“条件性成立、不可稳定复现”（线 H 独立复跑）

- 线 H 两次独立运行（未改源码，端口 8897/8898）均正常结束（exit 0，`ok:true`，无 `Target crashed`）；两枚翼顺序两次一致（Level6→双跳，Level2→飞行），**冰翼按拾取次数解锁**被独立确认。
- 飞行判定：run A `fall-threshold` 组成立（32 点/8.88s、`vy [-1.8,0.2]`、26 个 `vy≈0.2`、末段离地 11.4px、`landed=false`；对照落地 578.1）；**run B 全部 `landed=true`**，按键时已落地。
- 结论：飞行机制存在但 **2 次复现 1 次**、触发窗口窄，只能算条件性成立；脚本自身 verdict 两次也是 `flying=false/hover=false`。
- 证据修订：上一轮 `lift-fall`（人为 `applyHero` 抬到 y=378.2、y 恒定）不计作按键飞行；上一轮脚本版本与当前不同，不能逐字复跑。
- 报告 `local/tmp/flight-repro-report.json`。
- 仍开放：飞行稳定触发条件（`|vy|>2.5` + 第二次 jump 边沿 + 长按，需在真实下落中抓住窗口）；Level4 Boss 正常击杀（线 G 进行中）。

## 2026-12-01 飞行/悬停实测成立；冰翼按拾取次数解锁；剩 Level4 正常击杀

- 冰翼解锁按**拾取次数**：第1枚→`girlCanDoubleJump`，第2枚→`girlCanFly`（不按关卡）；Level6 先拾只给双跳，Level2 再拾才给飞行。
- 飞行/悬停已实测：`local/tmp/shanyi-flight-test-report.json` verdict `flying=true/hover=true`；`ascent-edge-90ms` 与 `lift-fall` 两组 `tailAbsVy` 0.00–0.20 且 `landed=false`，对照 `hold-only-control` 正常落地。
- 触发条件：空中 `|vy|>2.5` + 第二次 jump 边沿 + 长按上键。
- 仍开放且明确：Level4 `FatRabbitBoss` 未在正常玩法下击杀（需约 10 次射线压放，`boyLife=0` 且弹幕把 FireMan 打到 1 血即 game over）；飞行实测走的是诊断跳关入口。
- 报告：`shanyi-flight-test-report.json`、`shanyi-flight-report.json`。

## 2026-12-01 冰翼两枚已证实、girlCanFly=true；飞行悬停待线 F

- 第一枚 Level2 `RedFlashWing (955,209.5)` 真实拾取 → `girlCanDoubleJump=true`；第二枚 **Level6 (622.8,286.95)**（诊断跳关）拾取 → `girlCanFly=false→true`。
- 射线击杀 Boss 机制实测有效：btn3 压下 0→6.75、controller 1/5→5/5、`ray3 13/13→2/13`、`boss1.blood 10→9` 两次；但需约 10 次压放，FireMan 无备用命（`boyLife=0`）被弹幕打到 1 血即 game over，故未击杀。
- Boss 进入光束需再右移 26–60px（ray1/2/3 x≈1295/1174/1053，y 604–758；Boss sprite 69px 宽）。
- 飞行行为未证实：峰值 `vy=2.40000057` 未达 `Hero.as` 的 `|vy|>2.5` 阈值。线 F 正在用“按下→松开→长按”的二次跳边沿重测。报告 `local/tmp/shanyi-flight-report.json`。

## 2026-12-01 Level4 Boss 真身=FireRabbit：致死靠射线按钮，踩头无效

- 运行时 `boss1=enemy::FatRabbitBoss`（非 BirdBoss），踩头 120 次不扣血；`hurt()` 唯一调用点是 `VRay` 命中（`FatRabbitBoss.as:130-184,395-402`）。
- 门激活成功：Trigger#__id145_ + Dialogue2 点击 5 次 → `boss1.jihuo=true` → `ga10.jihuo=true`。
- 射线触发：`RayShooterController.check` 在 Hero body 或 **Boss foot** 压住 `btnHitBox` 时推进，`btn.y>=5.5` 发射 VRay。打法=把 Boss 引到按钮上。
- 第二枚 ice 翼（Level5+）与飞行仍待线 E 实测；若走诊断式进 Level5 会在报告中明确标注。

## 2026-12-01 关卡链到 Level4；Level4 是 Boss 激活门，第二枚冰翼/飞行待线 D

- 链 Level1→2→3→4 实测通过；Level2 第一枚 ice 翼已拾取。Level3/4 翼为 type=fire。
- Level4 `GotoArea#ga10 jihuo=false` 为 **Boss 门**：`boss1.blood=10`，英雄下落踩头/身扣血，血尽死亡动画结束才 `jihuo=true`（`Level4.as:1069/1076`、`BirdBoss.as:293-390`）。已实测排除定位/镜像/钻石/火翼四种误因。
- 第二枚 ice 翼在 Level5+、飞行 girlCanFly 未实测；线 D 正在实测踩 Boss 续链。报告 `local/tmp/shanyi-level-chain-report.json`。

## 2026-12-01 Level1 正常走位几何封闭（线 B）；阻挡物为运行时对象，sim 需补入

- `local/tmp/level1-walkability.md`：正常单跳走位不可达 GotoArea；上方绕越、右侧反向、跳跃通道三条路线均几何封闭。需二段跳或冰翼飞行，Level1 英雄皆无。
- 旧“9px 狭缝”表述修正：ba2 底与 MapBox 顶实际重叠 7.25px；跳顶 body 与 ba2 重叠封死跳跃通道。纯走位走廊静态开放，实测停 x766.1 疑为运行时站立面右边缘，待纯 D 探针确认。
- ba2/MapBox/Ladder/GotoArea/站立面不在静态显示树，sim 必须运行时补入；`bound1`(cid141) 全关实心矩形是不可见边界，**不得**写进 solids；worldTwips 对旋转/缩放不可靠，用 worldMatrix。
- 该项不阻塞“转场/冰翼”结论（已用诊断入口验证机制），只影响“正常按键通关”与原生 sim 的精确 solids。

## 2026-12-01 Shanyi 冰翼二段跳实测通过；全关卡具名实例审计确认该版本无门

- **冰翼拾取已实测**：`Level2` 里由 P2 页把 IceMan 移到 `RedFlashWing (955,209.5)`，拾取后该对象从运行时清单消失。
- **二段跳已实测**：拾取后两次 `ArrowUp`，下落中 `vy` 由 `+1.2` 翻成 `-0.8`（`t=840ms, y=165.15`），第二跳生效；第一跳顶点 `y=155.55`，落地 `y=217.95`。`Hero.as:484-520` 的能力条件在真实运行时成立。
- **该版本没有门**：新增 `local/tmp/swf_setprop.py` 提取 ABC 里全部 `__setProp_<实例名>_<所属类>_`，共 `266` 条覆盖 `Level1`–`Level14`；没有任何 `fireDoor`/`iceDoor` 实例名。`FireDoor`/`IceDoor` 只作类型引用存在，无 `new`，`Level.as` 里仅用于 `getChildAt(...) != this.fireDoor` 这类比较，为 null 时逻辑照常。
- 因此“真实门交互”不再是阻塞项：通关链路是 `GotoArea` 链（Level1→Level2→…→Level14→`AllPassPage`），Level1→Level2 已实测通过。
- 仍开放：第二枚冰翼后的 `girlCanFly` 飞行、Level3–Level14 的转场与可达性、Level1 正常按键走位（上方约 `9px` 狭缝 < Hero body 约 `23px`）。
- 方法注记：WorkBuddy 会话已通过 `import_chat`（workbuddy 格式）导入。

## 2026-12-01 Shanyi 转场已通过、冰翼已定位；旧“无门/无冰翼”结论作废

- **转场**：Level1 的两名 Hero body 进入 `GotoArea#__id21_` 后 `haveHeros=true`，`delayTime` 从 `50` 递减，归零约 `1.5–1.8s` 后页面真实变为 `Level2`。真实双席位报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`，`transitionReached=true`。
- **冰翼**：`Level2` 运行时直接读到 `baowu::RedFlashWing#instance9182 local=955,209.5 type=ice visible=true`；出口为 `GotoArea#__id55_ local=13.55,271.35 gotoPageName=Level3`。冰翼位置不再未知，剩下的是“拾取后二段跳/飞行”的行为验证。
- **作废旧推断**：此前“Level1 及整包没有 FireDoor/IceDoor/FlashWing”的结论来自 `extracted-C-lightning.swf`，它确实不含这些类；运行时的 `core_4_abc.swf` 含 `GotoArea=6`、`FireDoor=2`、`IceDoor=2`、`FlashWing=8` 与 `Level1`–`Level14`。结论改为：门与冰翼存在于完整核心包，Level1 本身不含门。
- **正常走位仍受限**：Level1 上方 `BlackArea#ba2` 与 `MapBox` 之间约 `9px`，小于 Hero body 约 `23px`；`goto-teleport` 验证的是触发器机制，不等于普通按键能走到。正常通关路线仍需另找，或改为原生实现。
- 未完成：IceMan 拾取冰翼后的二段跳/飞行轨迹、`FireDoor`/`IceDoor` 在具体关卡的实例坐标与开门交互、其余关卡（Level3–Level14）的可达性。
- 方法注记：本机 WorkBuddy 会话已通过 `import_chat`（workbuddy 格式）导入，此前“正文不可取得”的限制解除。

- Forest 连续两轮真实死亡/双席位重开已通过：修复客户端 `KeyR` 拦截，并将研究房自动重开从 700ms 延后到 5s；报告 `local/tmp/forest-round-restart-two-rounds/native-round-restart-report.json`，第二轮 canvas 可绘制。当前未复现黑屏；部署版本仍需独立验收。


- 已把 standalone 参考中的女孩替换 PNG、旗帜角色、宝箱、入口黄色选中勾和轻量待机动画接入真实大厅；API/房间/观战逻辑保持原样。
- 本地静态 host 测试 9/9、真实双 Chromium lobby E2E 退出码 0；桌面 1440px 与手机 390px 素材加载且无横向溢出。
- 已激活 `20261201-multiplegame-lobby-visual-0335`，回滚为 `20261130-multiplegame-ruffle-wasm-fix-1245`；LAN/Public 任务指向新 release。SSH loopback viewer/API/三张 PNG smoke 通过。
- 公网单次探测曾返回 `502 Bad Gateway`；SSH 确认 FRP 任务退出并握手超时。随后只重启一次 FRP，`frpc` 登录成功，lobby/website/bvn33 health check 与五个 proxy start 均成功。未再次发送公网 HTTP 请求，因此外部端到端可达性仍未复验。


- 当前 PCSERVER release：`20261130-multiplegame-ruffle-wasm-fix-1245`；rollback：`20261130-multiplegame-glorton-local-1128`。该发布已修复 Ruffle nightly WASM 文件名 allowlist，并由真实公网双席 Shanyi E2E 验证到 Level1。
- 公网 Glorton 冷缓存双席位实际通过：`githubGameResourceRequests=[0,0]`、16 common checkpoints、recovery tick 364、rejoin catch-up tick 402、无 desync、刷新恢复；runtime 与 PyGBag index/wheel 均从 `/glorton-local/` 同源加载。另启用 `GLORTON_VERIFY_STALL=1` 后停帧恢复复验通过，RTT `[21,531]ms`、render `[5,6]ms`。此前未启用该测试时输出的 `renderStallRecovered=false` 不是失败证据。
- 公网仅 HTTP、无 TLS/鉴权，属于可信测试环境。
- Shanyi 公网实际双席验收已通过基础玩法链：两端通过 `/shanyi/index.html` 启动 Ruffle，镜像进入 `IntroPage`/`Level1`，P1 D 使 FireMan `x=65→82.6`；报告 `local/tmp/public-shanyi-dual-report.json`。这关闭了原先“WASM 路由修复但公网未进菜单”的阻塞，但只覆盖 Level1 入口与短时输入，不代表完整玩法或长期同步。
- 新增只读 `shanyiObjectives` 探针在本地双席位 E2E 中确认 `GotoArea#__id21_` 为 `gotoPageName=Level2` 的转场候选，但 `haveHeros=false`，本次未触发切关；两名 Hero 的位置尚未通过实际操作进入其触发区。
- 最新 100ms 双席位探针：两 Hero 附着梯子后上移至地面 `(x≈745.5,y≈231.8)`；同时按 `W+D`，样本 y 到 `169.4` 再回落，x 在 `766.1` 停止；`gotoBody=false` 始终不变，页面仍为 Level1。报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-trace.json`。该运行的退出码 0 仅表示探针完成，不表示转场通过。
- 只读对象 bounds 显示附近 `BlackArea#ba2` 约为 x=779.7、y=92.3..170.3，旁接 `MapBox` 平台 x=786.3、y=163.05..178.05；其狭缝约 9px，小于 Hero body 约 23px，符合该直线跳跃路线被阻挡的现象。只记录为当前路线的几何解释，不据此声称所有路径都封闭；后续需换地图上部或其他路线，或进入 Level2 扫描目标对象。
- 2026-12-01 源码复核：`Level.as` 仅声明 `fireDoor:FireDoor`、`iceDoor:IceDoor` 字段并在构造时绑定时间轴子对象；脚本中没有 `new FireDoor`、`new IceDoor` 或 `new FlashWing` 的关卡实例化。`RedFlashWing`/`BlueFlashWing` 只有类定义，实际位置来自 SWF 时间轴。因此当前可证实的只是能力逻辑和 Level1 无直系门/冰翼；仍需通过另一关卡的真实运行时对象扫描取得坐标和拾取轨迹。
- 四款神庙报告仍为本地 staging（`originalPackageBaseline=false`、`publicDeploymentVerified=false`）；不得当作公网原包玩法通过。
- WorkBuddy 对话正文未取得；现有结论只基于本地源码、工程文档和可复现测试。

## 2026-11-30 final-0620 发布状态与剩余边界 (superseded by glorton-local-1128)

- 当前公网 release：`20261130-multiplegame-final-0620`，回滚：`20261130-multiplegame-bombit`。本地包 `4,634,587` bytes，SHA-256 `0D60163175D7E5A0398389289491B86659238E7E6F685FFACD83A5BF6CD6F264`；PCSERVER staging 与远端哈希校验通过，指针及 `GameLobby-Lan`/`GameLobby-Public` 任务均已切换并运行。
- 独立公网请求：`/`、`/api/games`、`/bomb-it-7/index.html`、`/glorton-local/index.html`、`/glorton-online/browser-health` 为 200；`/health`、`/bvn33/index.html` 为 404。前者没有通用 health 路径，后者不是 BVN 的实际服务入口；不把这两个结果包装成玩法通过。
- 四款神庙为临时 staging 的 authority + 双 viewer 证据，非公网正式玩法验收；BVN 公网双席位已通过 `/bvn33/` 正确入口；Shanyi 真实门、IceMan 冰翼后二段跳/飞行、fasting 和部分碰撞仍未验证。
- Bomb-It 7 本地设置/刷新重连/缓存重入与 Glorton 公网双席位恢复已通过；WorkBuddy 正文仍不可读；公网无 TLS/鉴权，仅可信测试环境。

- 当前公网 release：`20261130-multiplegame-bombit`，回滚：`20261130-glorton-ack-local`。PCSERVER staging/激活通过，LAN/Public/FRP 任务运行；公网关键路由及 Glorton 双席位 E2E 通过（`commonCheckpoints=16`、`recoveryTick=364`、`rejoinCatchUpTick=396`、`desyncRequests=0`）。Bomb-It 7 本地双席位设置、刷新重连、checkpoint 和缓存重入通过。
- Bomb-It 根因包括验收默认 preview 未同步 seeded RNG 桥接，以及清理阶段等待隐藏 loader 文本。运行 `scripts/prepare-bomb-it-netplay.mjs` 后两端地图状态一致；清理改为检查返回按钮可见性。最终 `scripts/verify-bomb-it-room.mjs --test-setup --test-reconnect` 退出码 0，`confirmedFrame=180`，8 matching checkpoints。
- 森林、光明、冰雪、水晶神庙均已在临时 staging（四份原包 + 共享 `lib/require.js`）完成真实 authority + 两个 Chromium viewer 验收，均退出码 0、14 项检查通过；报告分别为 `local/tmp/accept-forest/viewer-report.json`、`local/tmp/accept-light-staged/viewer-report.json`、`local/tmp/accept-ice-staged/viewer-report.json`、`local/tmp/accept-crystal-staged/viewer-report.json`。报告明确是 `originalPackageBaseline=false`、`publicDeploymentVerified=false`，不能外推为公网正式玩法验收。Light/Ice/Crystal 的实际关卡无可验证 movable Box 与低层 Fireboy 宝石安全路线，相关检查按条件 skipped。
- BVN33 本地锁定候选包与 sidecar 已通过真实双 Chromium：两端到达角色选择，进入 `xianshi` 实战，`matchingCombatCheckpoints=33`、`hpLost=[40,400]`、`videoTransport=false`、返回大厅成功。原先“卡 SelectFighterStage”仅适用于旧探针，已被本地 same-origin 流程解除；公网仍缺私有 SWF/sidecar 部署，不把 `/bvn33/index.html` 的 404 当成玩法失败或通过。
- 最近 loopback `/api/games` 实测返回 `forest,light,ice,crystal,shanyi,tank-trouble`；`shanyi-native` 和 `platform-brawl` 均不公开。Glorton、Bomb-It、BVN 使用独立入口/服务，不以 manifest API 数量判定九款覆盖。
- WorkBuddy 正文不可读；公网无 TLS/鉴权，仅可信测试环境。真实 FireDoor/IceDoor、IceMan 获冰翼后的双跳、fasting、飞行和部分碰撞仍未验证。

- 历史 release `20261130-multiplegame-bombit` 的目录、Glorton 公网双席位和 Bomb-It 本地验收证据已保留；当前现场以顶部 `20261130-multiplegame-final-0620` 为准。
- 目录 API 返回 8 个 catalog 条目，其中 `shanyi-native` 是内部原生条目；Glorton 使用独立 `/glorton-local` 入口。因此目录条目数不等于有效九款全部在同一 catalog 中。
- 仍未完成的玩法证据：四款神庙是 staging 而非公网正式玩法验收；BVN33 本地和公网双席位均已通过；Shanyi 真实 FireDoor/IceDoor 交互、IceMan 获冰翼后的双跳、fasting、飞行和部分碰撞分支未验证。森林神庙真实 viewer 研究验收已通过，但不是公网正式游戏验收。WorkBuddy 正文不可读，只能依赖本地源码、文档和实测。
- 公网无 TLS/鉴权，仅可信测试环境；公网 HTTP 200、health 和目录不能替代未完成游戏的玩法验收。

## 2026-11-30 当前验收状态 (historical snapshot; superseded)

- Glorton ACK 停帧已在同源构建中修复并完成公网双席位验收；当前 release 记录见 `PROGRESS.md`，旧的“公网同源发布仍待部署”条目已过时。
- Bomb-It 7 已通过最新双席位设置、约 40Hz 对局、断线恢复、刷新重连和缓存重入验收：`passed=true`、`confirmedFrame=180`、8 个匹配 checkpoint。修复已打入并部署到 `20261130-multiplegame-bombit`。
- Glorton 生产 `/glorton-local/` 已使用服务端同源 `index.html`、`app.apk` 和 PyGBag runtime。冷缓存双席位复验通过：`githubGameResourceRequests=[0,0]`、17 个共同 checkpoint、无 desync、刷新恢复；runtime、WASM、repo index 均为 `/glorton-local/`。`public/glorton-online/provider-loader.mjs` 只由显式 `--provider-only` 构建分支引用，当前大厅 host 不暴露该模块、生产 index 不加载它。它依赖的 37,359,606-byte browser archive 不存在，故 provider-only 模式仍不能自托管；这不阻塞当前 APK 生产入口。
- 公网为无 TLS、无鉴权可信测试环境；HTTP 200、health 和静态目录不能替代玩法验收。

## 2026-11-30 Glorton 停帧已修复，公网同源发布仍待部署

- 停帧根因不是 authority：旧 stage 构建脚本打包了没有 `frame_ack` 的 `sync_client.py`，tunnel 的 credit=12 用尽后浏览器固定在 tick 12。
- 主构建脚本 `scripts/build-glorton-local.py` 打包当前 `adapters/glorton-browser`；新 APK 已确认包含 ACK 客户端。viewer `http://127.0.0.1:8967` 双席位回归通过，达到 `recoveryTick=363`、`rejoinCatchUpTick=413`，输入、刷新恢复和重连路径均通过。
- `public/glorton-online/provider-loader.mjs` 仍从作者 GitHub Pages 跨域读取五个 PyGBag 分片，并从 raw GitHub 读取在线 Python；当前未找到匹配的 `37,359,606` bytes 浏览器归档或五个 `app-*.bin`，因此不能安全切换到不存在的本地路径。公网 Glorton 既有 ACK 双席位通过不等于冷缓存自托管完成。
- 本地 Glorton JS 测试 7/7 通过；Python authority 测试当前因缺少 installed Glorton runtime 被 `SkipTest`，不是通过证据。

## 公网发布后的剩余边界

- 当前 release：`20261129-multiplegame-full-2325`；回滚：`20261129-multiplegame-full-2130`。本次 staging 的 10 项依赖检查通过；远端任务已改指向 2325 runner，worker 日志记录新版本启动。
- 切换后公网首页、目录、Glorton health、Tank、lobby JS、Shanyi、Bomb-It 7、BVN 路由直接请求均 200；目录实际列出九项，包括 `shanyi-native`。Tank 浏览器 E2E 与本地 8 项 WebSocket authority 检查通过。HTTP 状态码不代表各原版游戏玩法验收通过。
- 公网仍是无 TLS、无鉴权的 HTTP 可信测试环境，不应当作生产级公开服务。
- `platform-brawl`（云台乱斗）明确 `listed:false`，已从公开目录排除；它不是有效游戏范围。Glorton 是独立游戏，不能与之混淆。
- WorkBuddy 分享页只能返回标题，正文仍不可读；本地源码、运行时探针和测试结果是当前唯一工程证据。
- Shanyi 已覆盖 Level1 普通跑动、单跳、初始平地制动、跳后地面制动，以及 FireMan 碰撞前空中松键制动（第 20–29 帧）；fasting、IceMan 飞行、着地碰撞瞬间、其它碰撞分支和真实门坐标未验证。
- Level1 的 `GotoArea` 是切关触发器，不是门。没有可靠 FireDoor/IceDoor 世界坐标前，不应继续补门位置或声称门交互完成。
- 四款神庙、Shanyi、Tank Trouble 和部分其它游戏有不同程度的真实浏览器/网络证据；BVN 由独立服务/票据入口提供，直接静态路径 404 不等于服务不可用。缺少私有包或独立服务的游戏不得用静态清单冒充完整玩法验收。

1. **形状边记录对不齐**（shape 79 差 1 bit）：改为对记录区起点试 0–7 bit，按「终止位置优先、面积接近 RECT 次之」选优；最终换用 FFDec SVG 作为几何来源，彻底绕开。
2. **116 个形状缺 SVG**：`ffdec -export shape` 全量导出 490 个，missing 0。
3. **地形全叠在原点**：矩阵带旋转（Ground: a=0,b=12,c=-0.6,d=0），补全 a/b/c/d 变换后成形。
4. **关卡尺寸误判**：基准图含舞台外装饰；以 BG2 的 2828×600 为准。

## 未解决

- 门（传送门_光）：sprite 258 无矢量子对象，只能拿到 181×40 的位图 bbox；世界矩阵平移为 0，说明位置由 AS3 在运行时设置。已知结论：**不能用 SWF 时间轴定位门**，要从 Level.as/Behavior 里找门的创建逻辑，或改用行为录制定位。
- 已完成 Level1 普通右移、单跳、平地制动、跳后制动和 FireMan 碰撞前空中松键制动的黄金轨迹；fasting、IceMan 飞行、着地碰撞瞬间、其它碰撞分支和门交互仍未完成。

## 历史尝试记录

以下条目是早期接线阶段的历史记录；当前发布和大厅 E2E 已完成，剩余项目以“公网发布后的剩余边界”和 TASKS.md 为准。

- `server/room-lobby.mjs:365` 的运行时分支需要新增 `game.runtime==='shanyi-native'` → `startShanyiNativeRoom({levelPath: <repo>/public/shanyi-native/level-1.json, port: mirrorPort, bindHost})`。
- `server/room-lobby.mjs:398` 的 ws 地址拼接按 authority 处理；native 房需要改成 `room.localUrl` + `/ws`。
- 席位入口需要 `/shanyi-native/index.html?ws=<room.localUrl>&seat=<n>`，当前大厅只对 flash 房拼 seat 参数，native 房要加同样分支。
- `config/games/shanyi-native.json` 的 `listed` 仍为 false，接线完成前不应出现在大厅。

### 大厅入口：已接线，缺端到端验证

- 房分支与 health 形状已接好，`tests/room-lobby.test.mjs` 10 项通过；但**还没有**一次「大厅建房 → 两席进 /shanyi-native/index.html」的真实 E2E。
- 已验证：大厅前端 `navigateToGame()` 会把 `ws`、`seat`、`room`、`game`、`level` 一并拼进 entryPath（lobby.mjs:1085-1103），所以席位参数不是问题。
- **已解决（静态路由）**：`html5-research-host` 增加白名单静态路由，三个资源实测 200。
**原诊断保留**：`room-lobby` 只提供 API（`/health`、`/api/games`、`/api/rooms`），实测 `/shanyi-native/index.html` 返回 404；游戏页面由 `start-html5-research-host` 按 catalog 的 `ensureGame()` 逐个提供，其 `servedGames` 只登记 html5 脚本类游戏。原生页要可用，必须在 viewers host 里加一条静态路由（`/shanyi-native/*` → `public/shanyi-native/*`），或让 ensureGame 支持没有脚本的静态包。

### 大厅 E2E 进展（脚本已存在）

`scripts/verify-shanyi-native-lobby.mjs` 已经能跑完前半段，并暴露一个具体错误：

- 大厅 API 地址是 `app.lobbyUrl`（**不是** `app.url`，后者是观看端，POST 返回 HTML5_UNSAFE_PATH）；
- 建房 / `POST /api/rooms` 返回 **400 GAME_UNKNOWN「未接入这个游戏」** —— 说明 `startGameLobby({manifestsDir:'config/games'})` 的目录里没有 `shanyi-native`。
- 已排除：运行时已注册（`RUNTIME_POLICY` 有 `shanyi-native`）；清单文件本身能通过 `game-catalog` 的格式校验（`tests/game-catalog-manifests.test.mjs` 通过）。

下一步定位方向（按顺序试）：
1. `loadGameCatalog` 是否要求清单里有 `levels` 数组（我们的 manifest 只有 `package.levels` 路径）；
2. `listed:false` 是否被归入 `unlistedGames` 并从 `gameFor()` 的查找表里排除（测试里隐藏游戏是直接塞进 catalog 的）；
3. 用 `loadGameCatalog({root, manifestsDir:'config/games'})` 单独打印返回的 id 列表，确认到底加载了什么。

### 目录加载：最新实测（下一条命令已确定）

- 传 `manifestsDir` 时目录返回空，即使只放我们一条清单、`root` 指到 `public`。已排除「文件路径不存在」：`public/shanyi-native/` 与新增的 `levels.json` 都在。
- 已做的改动（无回归，306 测试全过）：`game-catalog.mjs` 把 `shanyi-native` 归入静态包分支；manifest 的 `package.levels` 指向 `levels.json`。
- 下一条命令：直接在 `loadGameCatalog` 内部打印 `definitions.length` 与 `definition.dir/stat` 的结果（`server/game-manifest.mjs` 的实际导出名要以文件为准，上一轮猜错了模块名）。

## Level1 普通跑动、单跳、平地与跳后地面制动已拟合；其余 Hero 物理和门仍阻塞

- 双席位 Ruffle E2E 通过 `MainPage`、`IntroPage` 到达 `Level1`；wrapper `ENTER_FRAME` 采样产出 `local/tmp/shanyi-launcher/artifacts/level1-hero-trace.json`（46 帧）和 `level1-jump-trace.json`（45 帧）。
- D 输入请求帧 2、松开帧 38（36 帧），实际运动起点为帧 4。帧 3-14 的平地右移窗口中 y=178.35、`vx≈1.469016`；34 个有效位移样本的 scale 中位数 59.9、均值 60.46 px/unit。
- W 单跳轨迹在第 4 帧起跳，初始 `vy=-2.8`，第 17-18 帧到达 y=115.35，第 32 帧回到地面。回归在保持原生 60Hz tick 的前提下把每个原版 30fps 帧映射到两个 native tick；普通右移和单跳均为 input offset 2、sample alignment 0。普通右移 x MAE 0.02210px、最大误差 0.04934px；单跳 y MAE 1.05px、最大误差 2.10px、平均 vy 残差 1.4483px/s。
- 双跳探针在初始 Level1 FireMan 上未产生第二次上升（第一次最低约 `y=118.95`，全段最低 `y=115.35`）；源码 `Hero.as:1603-1616` 明确二段跳只在 `heroType=="ice"` 且 `Conf.nowConf.girlCanDoubleJump=true` 时触发，能力由 `FlashWing(type=="ice")` 收集逻辑 `Hero.as:484-503` 开启。初始 Level1 尚未证明拥有该能力，因此这次不把 FireMan 结果当作二段跳物理回归失败；需要先定位并采集 IceMan 获得能力后的轨迹。
- 平地松键制动 fixture `tests/fixtures/shanyi-level1-brake-trace.json` 的释放后帧 12-20 回放结果为 x MAE `0.1055px`、最大误差 `0.2031px`、平均 vx 残差 `1.82e-8px/s`。
- 跳后制动 fixture `tests/fixtures/shanyi-level1-jump-brake-trace.json`：FireMan 第 37 帧落到 `y=157.35` 的抬高平台，第 38-43 帧回放 x MAE `0.04966px`、最大误差 `0.12281px`、平均 vx 残差 `1.14e-8px/s`。

已验证的 wrapper 编译命令：

```
$env:PLAYERGLOBAL_HOME = '<SDK>/frameworks/libs/player'
<SDK>/bin/mxmlc.bat -output=local/private-games/shanyi/shanyi-host.swf -source-path=adapters/shanyi-flash/src adapters/shanyi-flash/src/ShanyiHost.as
```

## 门的坐标：精灵内容坐标 ≠ 世界坐标

- 实测：把 alpha bbox (84,357) 当世界坐标画出来，门悬在地面下方约 400px（截图 `_door.png` 已确认）。
- `Door.as` 里没有位置赋值，门是 sensor，位置来自关卡显示对象；但显示对象的矩阵平移接近 0，说明真实位置由运行时（关卡脚本或 Stage 坐标）决定。
- 结论：**不能用精灵内容 bbox 定位门**。需要运行轨迹，或反编译出 `Level1` 构建门的那段逻辑（当前 core-decompiled 版本里没有 `.x=` 赋值，可能在被混淆的 `§§` 段里）。

## 已关闭

- 大厅入口、静态宿主、公开发布和线上基础验收均已通过；剩余未完成项见文档开头和 TASKS.md（Shanyi 未覆盖物理分支、真实门、WorkBuddy 正文与受私有依赖限制的玩法验收）。
