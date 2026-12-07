## 2026-12-03 fix6 公网验收 A/B/C/D 全通过（目标完成）

- A 第 2 关开局 2/2（5.9s/5.8s，`playableCore=true`，`mechanisms=8`）。
- B 两独立房间×两次重开 **4/4 轮通过**：`noReload=true`、`newDocs=0`、URL 始终在游戏页、`__game/level/levelStarted` 正常、状态栏第 2/3 轮、`suspended=null`、canvas 纯黑 7.34–7.46%（基线 7.44–7.54%）、KeyD 位移 76.63/82.34/85.82/82.02px。
- C 吊杆投影通过（`unsupported` 仅 `sourceGameSha256`，hanging 位置 `(384,408)/(864,424)`、rotation 0）；真实站立被熔岩阻断（P2 仅走 83px 死亡），属关卡路线阻塞，已记录。
- D 跳跃角度通过（3 次起跳 y 860.5→742，头 rotation 最大 0，无整圈翻转）。
- 部署一致性逐字节核对通过；门禁 `317/317`、UTF-8 `329`。
- 报告 `local/tmp/forest-fix6-acceptance.md`。

## 2026-12-03 闸门通过：根因=重开后 Box2D paused；fix6 已发布待公网验收

- 根因：重开后 `game.paused` 解除但 `physics.box2d.paused` 仍 true，权威输入桥跳过消费 → 输入排队不 ack。
- 修复：`enginePause()` 同步 `physics.box2d.paused`；配合 `projection.rebind()`（同关重开不重建场景）、state 携带实时 room、权威桥惰性重装。
- 本地闸门连续两次 `passed`（10 项含两轮重开与第二次画布检查，`errors=[]`）；全量 `317/317`。
- 发布 `20261203-multiplegame-forest-fix6-0105`（7,646,835B / `E940E854…1B9DB1`），回滚 `forest-fix3-2310`；两任务 Running，公网三入口 200。
- R9 公网验收 A/B/C/D 进行中；通过前不结束目标。

## 2026-12-03 重开闸门第 2 轮：客户端与房间已通，权威输入队列仍不消费

- 修掉 pre-ready room 导致客户端停发输入：state 广播携带实时 `room`，客户端同步镜像后 `acceptsInput=true`、`heldKeys=[KeyD]`、`lastSent=seq0/moveX1`。
- 权威桥惰性重装 + harness 反节流 flags 已加；但 `slots[1]` 仍 `queued=1/ack=-1`，而 `gameplayUpdates=1023`。
- 缺口：需在权威页按时间序列采 `inspect()` 与 `level.pers2.update===wrapper`，判断 `pers2.update` 是否重开后不再被调用，或调用了另一个 actor 实例。
- 公网仍 fix3；WIP 未发布；闸门未过。

## 2026-12-03 fix5 仍掉大厅 → 回滚 fix3，reload 路线放弃

- fix5 复验：第 2 关 2/2 可用；两次重开 0/2，2/2 掉大厅；9 次 WS 握手全被拒（同一 resume ticket），房间列表仍显示 2/2 在线 → 服务端未释放旧座位。
- reload 与断线语义冲突，加重试只延后掉大厅（~14s→~91s）。已回滚 `forest-fix3-2310`，fix4/fix5 标记失败版本。
- fix3 当前能力：第 2 关开局、吊杆投影、跳跃角度；**两次重开黑屏未修复**。
- 后续方向（未实施，需本地两轮回归闸门）：服务端 resume 顶替/断线即 detach、页内 projection 重绑、画布健康检测后恢复。

## 2026-12-02 fix4 掉大厅回滚；fix5 加重连重试

- fix4 每次重建 reload 后 WS resume 被拒（旧座位未释放），3/3 房间掉回大厅 → 已回滚 `forest-fix3-2310`。
- fix5：`spectator-client.mjs` 增加 resume 重试（最多 8 次、间隔 1200ms，成功清计数），保留每次重建 reload；发布 `forest-fix5-2345`（回滚 fix3），两任务 Running。
- 判据改为 URL 仍在游戏页 + `__game`/`game.state='level'`/`levelStarted` + `#game-boot` 隐藏 + 轮次正确（第 2 关正常黑像素 7.5–17.1%，旧 5% 阈值不适用）。
- R7 复验中。

## 2026-12-02 fix3 复验：第 2 关恢复、吊杆投影修复；重开 1/2 → fix4 每次重建都重载

- 第 2 关 5/5 开局成功，`playableCore=true`、`mechanisms=8`、`unsupported` 仅剩 `sourceGameSha256`。
- hanging 投影修复：`position===display` 有限 `(384,408)/(864,424)`，无相关 `unsupported`；真实站立未完成（被熔岩杀死）。
- 重开 1/2：A 房间第二次重开未 reload 且 canvas 全黑；C/B reload 后截图停在加载页。根因 `roundResets` 跨 reload 归零使阈值 2 失效。
- fix4：每次成功重建后都 reload（`roundResets>=1`，1000ms）；发布 `20261202-multiplegame-forest-fix4-2328`（回滚 `forest-fix3-2310`），两任务 Running；R6 复验中。

## 2026-12-02 fix2 第 2 关回归：已回滚，fix3 修复上线

- `forest-fix2-2255` 上线后第 2 关全部 `SESSION_START_FAILED`（hanging 顶层无 body/sprite → `playableCore=false`）；**已回滚**到 `20261202-multiplegame-shanyi-audit-2146` 并确认两任务 Running、公网森林页 200。
- `forest-fix3-2310`：`state-snapshot` 对 hanging/pulley/roman 取 `platform.body`/`platform`/`pos`；`spriteOf` 同步；单测用真实结构断言 `position=(384,408)`、`playableCore=true`。另修“跳跃后空翻”：rotation 平滑改最短路径角度差。
- 全量 `317/317`；已激活 fix3（两任务 Running）。公网复验由 R5 执行，结论待回填。

## 2026-12-02 Forest 重开黑屏与吊杆投影修复并部署

- 公网复现：第 2 次重开后 canvas 100% 黑，但 `round=2`、`resetting=false`、`suspended=null`、`frames 280→317`、`lastApply.accepted=true`、`gl.isContextLost()=false`；快照含 `mechanism-type-not-projected:hanging`。
- 修复 4 处：`restartLocked` 保护重开不被断线取消；自动重开入 `enqueue`；输入桥 stale 降级；干净重载阈值 `4→2`。机关白名单加 `hanging/pulley/roman`，补 `spriteOf` 与 `deviceGroups` 路径。
- 新增 2 条回归测试，全量 `317/317` 通过。
- 发布 `20261202-multiplegame-forest-fix2-2255`（7,645,118B / SHA-256 `38DBE9BB…872C56`），回滚 `20261202-multiplegame-shanyi-audit-2146`；两任务 Running，loopback 与公网森林页 200。
- 公网复验由 R3 执行，结论待回填。

## 2026-12-02 清理公网大厅测试房间

- `rooms-public.json` 18 → 2：删除 16 个 E2E 残留 `shy-mx*`（shanyi、saves 空），保留 `23333`(shanyi) 与 `2333`(forest, levelId=2)。
- 备份：`D:\GameLobby\data\rooms-public.backup-20261202-222042.json`。
- 两任务恢复 Running；公网 `/api/rooms` 返回 2 间、无测试房。

## 2026-12-02 项目收口（最终状态）

- 活动 release：`20261202-multiplegame-shanyi-audit-2146`；回滚点：`20261201-multiplegame-lobby-visual-0335`；两任务 Running，8787/8788 监听正常。
- 发布包：`local/tmp/20261202-multiplegame-shanyi-audit-2146.zip`，7,644,332 bytes，SHA-256 `2EC73DC139E5B029BA4BBD5D5EAD1008258FA094AF622ECD6D6E507516A3F593`。
- 冒烟：loopback 全 200（首页/API/Shanyi/Ruffle/lobby/三张 PNG/loader）；公网单次 200（`/`、`/api/games`、`/shanyi/index.html`）。
- **Shanyi Level5 收口**：Boss 自然 10→0、世界崩坏修法、每页放置、帧率 29.92fps 均验证；剩余是躲避操作质量（FireMan 8 次被 DroppingBee 命中）。按用户决定**不再追求通关**，Level6 第二枚翼与飞行 2 轮保持“未测”。
- 门禁：JavaScript `315/315`、UTF-8 `329`、`verify-shanyi-boss.mjs --check=0`。
- 联机链路：22 文件 `229 pass / 0 fail`，真实大厅 E2E `exit 0 / ok:true / browserErrors:0`；3 条中危风险记录在 `local/tmp/matchmaking-audit.md`。
- 回滚方式：`current-release.txt` 指回 0335 + 两个任务 Arguments 换回 0335 + 重启任务。

## 2026-12-02 发布并激活 `20261202-multiplegame-shanyi-audit-2146`

- ZIP `local/tmp/20261202-multiplegame-shanyi-audit-2146.zip`：7,644,332 bytes，SHA-256 `2EC73DC139E5B029BA4BBD5D5EAD1008258FA094AF622ECD6D6E507516A3F593`。
- 上传 `D:\GameLobby\incoming\` → 以 `20261201-multiplegame-lobby-visual-0335` 为基线 staging（哈希一致、关键文件在位、`node --check` 通过、appFiles=529）→ 激活（previous 写 0335，指针原子切换，两任务 Arguments 改指 2146 并重启）。
- 结果：`current=20261202-multiplegame-shanyi-audit-2146`、`previous=20261201-multiplegame-lobby-visual-0335`、`GameLobby-Lan/Public=Running`。
- Loopback 冒烟全 200：`/`、`/api/games`、`/shanyi/index.html`、`/__ruffle__/ruffle.js`、`/__lobby__/lobby.mjs`、`/__lobby__/lobby.css`、三张 PNG、`/loader/carnival-loader.mjs`、`ruffle_web-wasm_mvp_bg.V2SS23MS.wasm`（application/wasm）。
- 公网单次冒烟全 200：`/` 3642B、`/api/games` 10414B、`/shanyi/index.html` 11912B。
- 说明：`/lobby/...` 返回 `HTML5_UNSAFE_PATH` 是 host 白名单行为，真实路由是 `/__lobby__/...`。
- 本次改动为验收脚本+文档级，未改 `server/`/`public/` 运行时与 cadence；门禁 `315/315`、UTF-8 `329`、`verify-shanyi-boss.mjs --check=0`。

## 2026-12-02 线 G8：正常链两次（上限用尽）· Boss 10→0 + L4→L5 放置修复验证 + L5 帧率达标但 FireMan 仍死

- 两次正常链（`usedSetCurrentLevel=false`，端口 8797/8798，两进程 exit 0；报告 `local/tmp/shanyi-boss-normal-v8.json`）：
  - run1：Boss `10→2` 后卡住（4→3 用 48s、3→2 用 38s），240s 击杀预算耗尽；endgame IceMan 0 次压按钮（v8 保血修法生效，girl 全程 3/3），FireMan 补射 8 次仅 1 次掉血（3→2）。
  - run2：**Boss `10→0`，133.2s**（9 次记录命中 + 最后 1 击；endgame 双方 0 次手动压按钮——恢复「整组换边拖 midPlayer 过按钮」后自然命中就够了）；`ga10 global y=361.25`、jihuo 等待期稳定；**FireMan/IceMan 进 L5 血线 page 3/2、peer 3/3**。
- **v7b 每页 queryPage 放置修复已验证**：L5 入口 `page=Level5 / peer=Level5`，两页 seats 均为出生台（fire 177.75,156.5 / ice 215.7,158.75–159.35），peer 页 446ms 就位；未再出现 y=1808→7265。
- **L5 帧率修复达标**：采样 500ms + bee 2s 后实测 **29.92–29.94fps**（`delayTime 2724→897`，61.9s），按帧估算剩余 ~30s；但 FireMan 仍 3→0（8 次命中，page/peer 两个 FireMan 副本同死，IceMan 2 血存活），61.9s 进 `UpLoadScorePage`。失败点=躲避走法，不是帧率/血量入口。
- L6 未到、第二枚翼 null、`girlCanFly` 未激活、飞行 **0 轮执行（未测，不是 0/2）**。2 次正常链用尽即停。
- 代码改动（副本 `scripts/verify-shanyi-boss.mjs`，`node --check` 通过；`verify-shanyi-mirror.mjs` 未改）：endgame 只 FireMan 补射、IceMan 固定高空带、死后用 ≤150px hop 落地；L5 采样降载 + fps/剩余帧估算 + 每页放置；L6 等 peer 页再拾翼/测飞行；v8 报告。

## 2026-12-02 线 G6 收口：正常链两次，Boss 击杀与 L4→L5 转场通过，L5/L6/飞行未达

- 两次正常链（`usedSetCurrentLevel=false`，端口 8797/8798，进程 exit 0；上限 2 次已用尽）：
  - run1：Boss `10→0`（9 次自然命中 + 第 10 击 FireMan 在 center=1124.3 短按 ray3，`blood 1→0`），`ga10 jihuo=true`；死后 `ga10 global y=316.15`、jihuo 等待期 320.8–324.8（未复现 `-177813`），自然转场 L4→L5。
  - run2：Boss `10→2` 停住；IceMan 在 endgame 7s 兜底踩按钮时 `girlBlood 3→2→1→0`。
- Level5 未存活：两次尝试分别 ~84s / ~41s 死亡。`delayTime 2734→969` 用 84s（约 21fps），2745 帧需 ~130s；入口血线 fire 2/3、ice 1/3。
- 已定位：Boss 死时 peer 页比 page 页先切 Level5，用 L4 坐标 `applyHero` 被 skip-far，IceMan 在 L5 从 y=1808 坠到 7265；v7b 已按每页 `queryPage` 放回地板列/L5 出生台（run2 未到 Boss 死亡，未验证）。
- 未到 Level6、第二枚翼未拾、`girlCanFly` 未激活、飞行未测（0 轮执行，不是 0/2）。
- 报告 `local/tmp/shanyi-boss-normal-v7.json`（含 2 次 attempts、失败点、下一轮建议）；run1/run2 原始 JSON 与日志在 `local/tmp/`。

## 2026-12-02 联机匹配/开局/结算/回大厅专项核验通过（229 项 + 真实 E2E）

- 22 个测试文件：**229 pass / 0 fail**，全部 exit 0（房间/席位、开局/对局、结束/重开/返回、协议/生命周期四组）。
- 五类不变量均有代码+测试行号支撑并判为正确：建房/加入（NFC 规范化、重名写盘前拒绝、scrypt 校验、`GAME_UNKNOWN`、未列出游戏仅允许既有房）、席位（2–6、`ROOM_FULL`、token 顶替旧 socket、90s/20s 租约）、开局（HTML5 每席 ready；大厅“所有在线成员确认”；Tank `MIN_PLAYERS=2+READY_GRACE`）、结算（平局 `winner=null`、`ended` 短路只广播一次、`wonSaved`/`restartPromise` 防重）、回大厅（`stopSession` 清理、空房 10 分钟回收、名字可复用）。
- 真实大厅 E2E（8811/8812 端口）：**exit 0、ok:true、browserErrors:0**；两席位建房→加入→确认→forest 1 关（25.4Hz、权威移动、聊天）→刷新回席→双票回大厅→再开 ice 房，存档落盘。
- 中危遗留：在线超 6h 后 token 过期但席位仍占用；E2E 默认端口与 Shanyi 冲突且无占用检测；结算/会话仅在进程内 Map，lobby 重启会丢会话与事件。
- 未覆盖：真实胜局→下一关存档、失败/平局结算、断线结算补发、真实 Tank/Brawl/Bomb It 浏览器对局、6h TTL 与重启实验。
- 报告 `local/tmp/matchmaking-audit.md`，日志 `local/tmp/e2e-lobby.log`；产品代码未改动。

## 2026-12-02 线 G6：两次正常链停在 Boss 1 血，L5/L6/飞行未验证

- 两次正常链（`usedSetCurrentLevel=false`）均 L1→L4 三次真实转场、L2 首翼 `picked=true`。
- Boss 两次 **10→1（9 击）**：run1 血≤2 落地收尾被贴脸，boy/girl 各 1/3 → `both heroes <=1 blood, abort`；run2 改高空平移有地板列（fire 1334/ice 950,y=560），girl 在 x≈1010 被击飞到 (215.7,83.7) 2→1，后于 Boss 中心 986 近身被打到 0 → abort（fire 3/3）。
- **Boss 死亡瞬间未出现**：ga10 死亡前正常（y=364.1 / 318.2，`jihuo=false`），`ga10 global y=-177813` 崩坏未复现、修法未验证。
- Level5 未进入、Level6 未到、第二枚翼 null、`girlCanFly` 未激活、飞行未执行（0/2 属未测）。
- 代码：`verify-shanyi-boss.mjs` 加 ground-column park、死后两步落地、jihuo 期 300ms 压回；`node --check` 通过。报告 `local/tmp/shanyi-boss-normal-v6.json`。
- 停止继续追加同类尝试；下一步按 G6 建议（FireMan 3/3 补第 10 击 + ice park 移 950）。

## 2026-12-02 线 G5：Level5 存活可达成（1/2）；Boss 死瞬间世界崩坏

- Level5 诊断调参（`usedSetCurrentLevel=true`，仅调参）：diag3-2 让 `delayTime 2710→0` 并正常切 Level6，89.5s 时 delayTime=65、`fire 3/3`、`ice 2/3`、命中 4 次（x=83.85/188/102/133.5）；3 次运行仅 1 次成功，属运气型。
- 有效走法：开局 7s 出生台吃包 → 连续单向扫掠 44px/轮（fire/ice 保持 200px 间距）→ 每 2 轮读 14 只 bee，距英雄 x<58 且 y<210 时反向跳 110px → 命中后反向跳 130px → **不回出生台补血**（回台是最大死因）。
- 正常链新回归：Boss `10→0`、两席 `3/3` 击杀成功（“两席都撤”有效），但 Boss 死后 `ga10 global y=-177813`、两席被甩出世界，`chain level failed Level4`；触发条件为 Boss 死时两席仍在高空 park。
- Level6 第二枚翼 `(622.8,286.95)` 已在诊断链确认；`girlCanFly` 需同会话两枚翼；`highFallFlightTest` 已就绪但未触发 → 飞行**未测**（不是失败）。
- 报告 `local/tmp/shanyi-boss-normal-v5.json`；G6 已启动修 Boss 死前拉回地面并做最后一次正常链。

## 2026-12-02 线 G3：Level5 箭雨致死源查清；正常链未存活；飞行严格口径 0/2

- 推翻 v2“2 秒速死”：Level5 是空中生存关，出生即在 GotoArea 内（`haveHeros=true`，`delayTime≈2747=91s`），伤害来自天花板 14 个追踪式 `DroppingArrowBee/DroppingBombBee`（y≈29，横移越过英雄 x 时掉落）。探针原地站：boy 27.1s→2、34.5s→1、39.5s→0；girl 39.5s→2；47.7s 进 `UpLoadScorePage`。
- 正常链未存活：两轮 30.3s / 31.8s 死亡；关键阻塞是**进关时 FireMan 仅 1/3 血**（Boss 最后两击），血包可回 3/3（约 6s）但箭雨下仍磨死。
- 第二枚翼 `(622.8,286.95)`、`girlCanFly=true` 仅由诊断入口确认（`usedSetCurrentLevel=true`，已标注）。
- 飞行严格口径（起跳→松开→再按上键长按）**0/2**（地面起跳 vy 峰值≈2.4，抓不到空中 >2.5 窗口）；`lift-fall`（人为抬升 100px 后落体）1/1 成立（12 个 `|vy|≤0.3`、`landed=false`、y 稳定 141.5），故悬停机制存在但正常输入未稳定复现。
- 存活策略记录：y=157 三角波失败；y=290 方波失败（IceMan 贴左墙坠落）；y=250/x=110..270 方波已改好未跑。
- 报告 `local/tmp/shanyi-boss-normal-v3.json`；线 G4 已启动（Boss 收尾保满血 + 方形波躲箭 + 高处自然坠落测飞行）。

## 2026-12-02 线 G2：Level4 Boss 正常击杀（10 击）并自然进入 Level5

- 正常玩法（全程 `usedSetCurrentLevel=false`）：`boss1.blood 10→0`，laser 阶段 106.7s；命中序列 `17490ms→9、22926→8、24681→7、48605→6、77701→5、79633→4、81390→3、97271→2、104779→1、105.8s→0`，按钮压下 11 次；`ga10 jihuo=true`，**自然转场 Level4→Level5**。
- 血线：FireMan 对话前/后/laser 开始 3/3，10 击时仍 3/3；IceMan 全程 3/3。
- 三处修法全部生效：Level2 高空走廊（5 次 L2→L3 全过）；FireMan 停 (1334,748)（(1500,748) 是虚空，实测掉 y=14827）；**镜像页 peerPage 也会弹 Dialogue2，必须两页都点**（否则 peer paused、IceMan 冻结在 Trigger 中心被近身帧连扣 3 血）；命中免疫用 hurt label 等待，诱饵悬停 y≈560 只用 x 拖动。
- 未达成：Level5 `GotoArea#__id171_ local=-2,7.1` 需 `delayTime≈2748(91s)`，但两席被塞进 y≈157 后约 2 秒变 `UpLoadScorePage`（血 3/3，瞬死/掉出），8 次 continue 未满 91s；未到 Level6、第二枚翼未取、飞行 0 次复现。
- 报告 `local/tmp/shanyi-boss-normal-v2.json`；线 G3 已启动处理 Level5 存活与飞行复现。

## 2026-12-02 线 H 独立复跑：飞行“条件性成立、不可稳定复现”（降级）

- 两次独立运行（flight 模式，端口 8897/8898，未改源码/wrapper），进程均正常结束：run A `exit 0`/290s/`ok:true`，run B `exit 0`/315s/`ok:true`，无 `Target crashed`/`pageerror`。
- 冰翼顺序两次一致：Level6 后 `girlCanDoubleJump=true`、Level2 后 `girlCanFly=true` → 按拾取次数解锁被独立确认。
- 飞行判定（≥2s 窗口 ≥5 个 `|vy|≤0.3` 且 `landed=false`，对照落地）：
  - run A `fall-threshold` 成立：32 点/8.88s、`vy [-1.8,0.2]`、26 个 `vy≈0.2`、`y 558.3→566.7`、`minY=536.7`、末段离地 11.4px、`landed=false`；对照 `vy -2.6→+2.6` 落地 578.1。
  - run B **不成立**：全部 `landed=true`，`fall-threshold` 实为 `fall-peak-fallback`（`thresholdMet=false`、`airborne=false`）。
- 结论：机制存在，但 **2 次复现 1 次**，触发窗口极窄；脚本自身 verdict 两次均 `flying=false/hover=false`（其 hover 要求 `tailY<groundY-30`，run A 仅离地 11.4px，口径分歧已记录）。
- 证据修订：上一轮 `lift-fall`（人为抬到 y=378.2、y 恒定）不算按键飞行；上一轮脚本与当前不同，不能逐字复跑。
- 报告 `local/tmp/flight-repro-report.json`、`flight-repro-runA/B.json`、`flight-repro-runA/B.log`。

## 2026-12-01 飞行/悬停（后经线 H 降级为条件性成立）；冰翼按拾取次数解锁（修正线 E）

- **解锁规则修正**：冰翼按**拾取次数**解锁，不按关卡——fresh Conf 先拾 Level6 只给 `girlCanDoubleJump=true`；再拾 Level2 才 `girlCanFly=false→true`。`pickups[].confBefore` 可证（Level6 前双跳=false/飞=false；Level2 前双跳=true/飞=false）。
- **飞行/悬停实测**：`local/tmp/shanyi-flight-test-report.json` verdict `{girlCanFly:true,flying:true,hover:true,holdOnlyHover:false}`。
  - 对照 `hold-only-control`：`holdVy -2.60..2.40`、`landed=true`、`tailAbsVy=0.00`。
  - `ascent-edge-90ms`：`holdVy -1.80..0.20`、`holdMinY=503.8`、`holdEndY=541.6`、`tailAbsVy=0.20`、`flying=true/hover=true/landed=false`。
  - `lift-fall`：`holdVy 0.00..0.00`、`holdEndY=378.2`、`tailAbsVy=0.00`、`flying=true/hover=true`。
- 触发条件：空中 `|vy|>2.5` + 第二次 jump 边沿 + 长按上键；线 E 单次注入只到 2.4 故未触发。
- 边界：飞行实测走 `shanyiSetCurrentLevel` 诊断跳关（`IntroPage.start()` 硬编码 Level1）；正常通关仍卡 Level4 Boss（未击杀）。

## 2026-12-01 两枚冰翼与 girlCanFly 已证实；射线打 Boss 有效但被弹幕耗死

- 第一枚 `RedFlashWing` Level2 `(955,209.5)` 真实拾取 → `girlCanDoubleJump=true`；第二枚 **Level6 `(622.8,286.95)`** 经诊断跳关拾取 → `girlCanFly=false→true`。诊断入口明确标注（`shanyiSetCurrentLevel(6)`+SharedObject+MainPage continue；`IntroPage.start()` 硬编码 Level1）。
- Level4 射线机制实测：FireMan 站 btn3 → `btn.y 0→6.75`、`RayShooterController 1/5→5/5`、`ray3 13/13→2/13`、`boss1.blood 10→9` 两次。未击杀：需约 10 次压放，`boyLife=0` 且弹幕一个周期把血 3→1。
- 飞行未证实：注入上键后第一跳升程 63px 正常，下落峰值 `vy=2.40000057`，未达 `Hero.as` 的 `|vy|>2.5` 飞翼触发阈值；按住 17 帧全部 `vy=0`（已落地）。线 F 用二次跳边沿重测中。
- 新 wrapper 10798B，新增 `shanyiConf/shanyiDevices/shanyiEntityState/shanyiSetCurrentLevel/shanyiClickPageChild`，legacy 链（L1→L4、L2 拾翼、二段跳）回归通过。
- 报告 `local/tmp/shanyi-flight-report.json`、`…pathA-run3.json`、`…pathB-hybrid.json`。

## 2026-12-01 Level2 冰翼拾取 + 二段跳实测通过；该版本无门实例

- `goto-teleport` 增加 `E2E_SHANYI_WING=1` 阶段，真实双席位 Ruffle 中把 IceMan 从 `Level2` 出生点 `(2423.15,135.05)` 分 9 步移到冰翼 `(975,218)`。
- 拾取前清单含 `baowu::RedFlashWing#instance9241 xy=955,209.5 visible=true`；拾取后该对象消失，只剩 `GotoArea#__id55_`。
- 二段跳轨迹：第一跳顶点 `y=155.55`（`t=480ms`），下落中 `t=840ms` 时 `vy` 由 `+1.2` 翻成 `-0.8`、`y=165.15`，第二跳生效，`t=1440ms` 落地 `y=217.95`。`Hero.as:484-520` 的能力条件在真实运行时成立。
- 新增 `local/tmp/swf_setprop.py`，提取 `core_4_abc.swf` 的 `266` 条 `__setProp_` 记录，覆盖 `Level1`–`Level14`：**没有任何门实例名**，`FireDoor`/`IceDoor` 只作类型引用且无 `new`。结论：该版本通关走 `GotoArea` 链，不需要开门。
- 报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`。
- 仍未完成：第二枚冰翼后的飞行、Level3–Level14 转场与可达性、Level1 正常按键走位。

## 2026-12-01 Shanyi Level1→Level2 转场真通过、Level2 冰翼定位、静态分析包更正

- 通过 `import_chat`（workbuddy 格式）导入本机 WorkBuddy 三份会话，补齐此前读不到的交接正文：那是「闪翼双星脱离 SWF 的原生还原」自动化历史，形状解析已到 `365/490`（74.5%），Level1 引用形状 `51/58`、实例 `211/251`；产物在 `local/rea/`、`scripts/rea_shanyi_*.py`、`docs/SHANYI_NATIVE_REA.md`。
- 新增两个只读审计脚本：`local/tmp/swf_symbols.py`（独立 SymbolClass 提取）、`local/tmp/swf_strings.py`（ABC 常量池字符串检索），用于确认“哪些类真的在哪个包里”。
- **方向性更正**：静态分析一直用的 `extracted-C-lightning.swf` 里 `GotoArea=0`、`FireDoor=0`、`IceDoor=0`、`FlashWing=0`；运行时实际加载的 `core_4_abc.swf` 里这些类全部存在（`GotoArea=6`、`FireDoor=2`、`IceDoor=2`、`FlashWing=8`），并含 `Level1`–`Level14`、`AllPassPage`、`SelectLevelPage`、`QuestionAndAnswerDoor`、`ElectronicDoor`。因此“游戏里没有门/冰翼”是拿错包导致的错误结论。
- **转场实测通过**：`scripts/verify-shanyi-mirror.mjs` 新增 `goto-teleport` 模式，真实双席位 Ruffle 中两名 Hero body 进入 `GotoArea#__id21_` 后 `gotoBody=true`、`haveHeros=true`，`delayTime` 由 `50` 递减，归零后约 `1.5–1.8s` 页面真实切换为 `Level2`，`transitionReached=true`。报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`。
- **冰翼坐标首次取得**：`Level2` 运行时对象为 `baowu::RedFlashWing#instance9182 local=955,209.5 type=ice visible=true`；该关出口为 `GotoArea#__id55_ local=13.55,271.35 gotoPageName=Level3`。
- 镜像模式的方法要点：每个页面只拥有自己那一席的控制权，必须 P1 页移动 FireMan、P2 页移动 IceMan，另一名角色由镜像同步跟进；直接改本页对方角色会被下一帧覆盖。
- 门禁：JavaScript `315/315` 通过。
- 仍未完成：IceMan 拾取冰翼后的二段跳/飞行行为轨迹、`FireDoor`/`IceDoor` 在具体关卡的实例与开门交互、Level3–Level14 可达性、Level1 正常按键走位（上方狭缝约 `9px` 小于 Hero body 约 `23px`）。

## 2026-12-01 Forest 连续两轮死亡重开回归通过

- 原始 Forest `1-forest-temple/js/game.js` SHA-256 `98666cf499473dfadb9b708af10ef2e5e13b50300881a32b7c8d65d7756a5700`。
- 修复 spectator client 死亡生命周期下 `KeyR` 被错误拦截；将研究房自动重开从 700ms 延后到 5s，避免自动重开抢先于双席位投票。
- 真实双 Chromium 完成两轮自然死亡、双席位投票与 native 场景重建；第二次重开后两 viewer 仍有可绘制 canvas。报告：`local/tmp/forest-round-restart-two-rounds/native-round-restart-report.json`，退出码 0。
- 该证据覆盖用户报告的连续两轮黑屏场景；当前未复现黑屏。部署版本仍需单独回归。


- 使用新增只读 `shanyiObjectives` ExternalInterface 查询，真实双席位 Ruffle E2E 退出码 `0`，两端进入 `Level1`，普通 D 轨迹仍成功（44 个采样，FireMan `x=65→233.85`）。
- Level1 `jiguan::GotoArea#__id21_` 实测：`local=(781.2,179.05)`、`global≈(1500.6,293.95)`、`jihuo=true`、`haveHeros=false`、`delayTime=50`、`gotoPageName=Level2`、`disabled=false`、`visible=false`。本次两名 Hero 尚未同时进入，不能宣称已触发切关。
- 同一查询在 Level1 直系对象中未发现 `FireDoor`、`IceDoor` 或 `FlashWing`；这只覆盖当前 Level1 容器，不能外推其它关卡。
- 报告：`local/tmp/shanyi-launcher/artifacts/level1-hero-trace.json`。浏览器仍有 Ruffle/WebGL 性能警告和 wasm `ERR_ABORTED`，没有页面错误。


- 从 `E:\Downloads\standalone(1).html` 提取并接入参考女孩 PNG、左下旗帜角色和右下宝箱；保留原有大厅 API、房间、观战和游戏入口逻辑。`lobby.mjs` 仅替换女孩素材路径并渲染两张角落装饰和当前入口选中勾。
- `scripts/html5-research-host.mjs` 的静态资源白名单新增 `girl.png`、`flag-mascot.png`、`treasure.png`；`tests/html5-host.test.mjs` 增加同源 200、`image/png`、文件体积和未授权 PNG 404 回归。
- `public/lobby/lobby.css` 增加网络入口黄色勾、桌面/窄屏角落图布局和轻微角色待机浮动；减少动态偏好继续禁用动画。
- 本地 Playwright 检查：桌面 1440px、手机 390px；女孩 naturalWidth=1244，旗帜/宝箱自然宽度 892/1276、三图均完整加载，公网入口选中勾 1 个，横向滚动宽度分别 1440/390（无溢出）。截图：`local/tmp/lobby-visual-desktop.png`、`local/tmp/lobby-visual-mobile.png`。
- 随后通过 SSH 只重启一次 `GameLobby-Frp`：新 `frpc` 成功登录，加入 `game-authority`、`game-bvn33`、`game-lobby`、`game-mirror`、`game-website` 五个 proxy；`game-lobby`、`game-website`、`game-bvn33` health check 均 success，proxy start success。之前公网 502 的直接根因是 FRP 任务退出并持续握手超时；未重复从本机发送公网 HTTP 请求。

## 2026-12-01 Shanyi Level1 梯子运行时路线

- 双席位 Ruffle E2E 中，P1 `D/S/W/D`、P2 `ArrowRight/ArrowDown/ArrowUp/ArrowRight` 能触发真实梯子状态；按下附着样本两 Hero 均 `inLadder=true`、`climbingLadder=jiguan::Ladder`，位置约 `(743.95,256.6)` / `(743.95,253.6)`。
- 上行阶段 Hero y 从约 `256` 到 `231.8`，随后脱离梯子并停在上层地面；此处按 `W+D` 有上升样本到 `y≈181.4`，但 x 停在 `766.1`，之后回落。之前提及的 `y≈143–144` 实际是 `GotoArea` 的 global y，不是 Hero 坐标，已纠正。
- 运行时探针一直记录 `GotoArea` 为 `gotoBody=false`、`haveHeros=false`，页面仍为 `Level1`。因此已验证可附着、沿梯上移并能跳起，未验证 Hero body 命中切关区域或进入 Level2。
- 100ms 双席位样本确认：两 Hero 从约 `(745.5,231.8)` 按 `W+D` 起跳，Hero y 到 `169.4` 后回落，x 均停在 `766.1`；每帧采样中 `gotoBody=false`，双端仍在 Level1。运行成功只代表诊断脚本通过，不代表切关通过。
- Level1 子对象 bounds 在该狭口附近有 `BlackArea#ba2`（约 x=779.7、y=92.3..170.3）和 `MapBox` 平台（约 x=786.3、y=163.05..178.05）；两者垂直交叠区之间仅约 9px，窄于约 23px Hero body。此几何与 x=766.1 停止现象相符；未经新路线实测，不推断所有可能路线均不可达。
- 最新报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-trace.json`；Ruffle 有 WebGL `ReadPixels` 警告，未见 JS pageerror。不要重复同一条梯子+W+D 序列；下一步改走地图上部/另一条已实测通路，或切换 Level2 直接扫描其真实目标对象。
- 新增只读 `shanyiHeroFlags` 输出 `inLadder`、`active`、最近梯子、head/body 相交状态、Hero body 与转场 bounds/hit 状态；本地诊断 wrapper 经 Flex SDK 4.16.1 / PlayerGlobal 27.0 编译为 8,691 bytes。该 wrapper 仅安装于本地私有测试资源，未发布。


- 使用包含 `shanyiObjectives` 的本地 wrapper（Flex SDK PlayerGlobal 27.0，输出 7,810 bytes）运行真实双席位 Ruffle；原 wrapper 已备份到 `local/tmp/shanyi-host-before-objective-probe.swf`。
- 首次 goto 探针发现 P2 误用了 P1 的 `D`，IceMan 仍为 `x=103`；脚本已修为 P1 `D`、P2 `ArrowRight`。
- 修正后两席位均有真实位移：P1 FireMan 约 `x=120.75`，P2 IceMan 约 `x=217.9`，但两端仍为 `Level1`，`GotoArea.haveHeros=false`、`delayTime=50`，未发生 Level2 切换。报告：`local/tmp/shanyi-launcher/artifacts/level1-goto-trace.json`。
- 这证明 P2 键映射和基础输入有效，不证明门/转场通过。当前 Level1 仍未发现 `FireDoor`、`IceDoor` 或 `FlashWing`；后续需真实走完平台/梯子路线或在其它关卡继续对象探针。