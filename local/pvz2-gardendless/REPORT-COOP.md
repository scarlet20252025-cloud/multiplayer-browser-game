# PvZ2 Gardendless 双人合作联机原型 · 交付报告（REPORT-COOP）

> 范围：`local/pvz2-gardendless/site`（0.16.31 / Cocos Creator 3.8.4）上的**主机权威 + 客机镜像 + 意图转发**原型。
> 不修改镜像本身，不引入构建步骤；协议/实现细节以本报告为准。

## 0. 交付文件

| 文件 | 作用 |
|---|---|
| `adapters/pvz2-gardendless/web/coop.js` | 浏览器端 ES module 适配器（注入到 `index.html` 末尾）：自动进关、HUD、连接/重连、主机快照、客机冻结/镜像、意图拦截与主机执行、`window.__coop` |
| `local/pvz2-gardendless/dev/relay.mjs` | 最小 WS 中继：`?room=&seat=0|1` 配对、转发所有文本/二进制帧、注入 `peer-joined/peer-left/session-closed` 控制帧、同 seat 重连替换旧 socket |
| `local/pvz2-gardendless/dev/serve-dev.mjs` | 开发静态服务：复用 `site/`，对 `/` 的 `index.html` 在 `</body>` 前注入 `<script type="module" src="/__coop__/coop.js"></script>`，`/__coop__/*` 映射到 `adapters/pvz2-gardendless/web/*` |
| `local/pvz2-gardendless/dev/coop-verify.mjs` | 端到端自动验收（dev relay + serve-dev + 两个 msedge 页面）：进关/清屏/种植/意图/阳光/僵尸/**投射物**/**host 真实鼠标**/**胜利结算**，46 项检查；输出 `coop-verify-result.json` 与 `shots/*.png` |
| `local/pvz2-gardendless/dev/verify-reconnect.mjs` | 重连验收：**guest 刷新**（host 不重启、guest 自动重进+resync 镜像恢复）与 **host 刷新**（guest 等待 peer-left→新 host start→清空旧镜像重建）；输出 `coop-reconnect-result.json` |
| `local/pvz2-gardendless/dev/verify-levels.mjs` | `level=1/2`（egypt2/egypt3）覆盖验证：自动进关+开局+清屏+种植+阳光+僵尸；输出 `coop-levels-result.json` |
| `local/pvz2-gardendless/dev/verify-round3.mjs` | 第三轮功能验收：中文 UI / 双向光标 / guest·host 重启 / 自由选关 egypt1→pirate1→lostcity5（19 项）；输出 `coop-round3-result.json` |
| `local/pvz2-gardendless/dev/levels-catalog.json` | dev 用 13 世界选关目录（serve-dev 在 `adapters/pvz2-gardendless/web/levels-catalog.json` 缺失时回退；正式目录由平台 provision 生成到包根） |
| `local/pvz2-gardendless/dev/probe7.mjs`、`probe-guest-zombie.mjs`、`probe-lostcity.mjs` | 一次性探针（可删） |

## 1. 架构（为什么是 A 而不是锁步）

- **主机（seat 0）**：跑真实 `inGameScene` 模拟（原版全部逻辑、波次、出怪、阳光、关卡判负），不 patch 游戏逻辑（仅安装 `__coop.frozen` 守卫，但主机从未置 true）。
- **客机（seat 1）**：也自动进同一关（`egypt1` 等）到选卡界面；收到主机 `start` 后选同样卡并 `letsRock()`，`gameStarted` 后立刻 `frozen=true`：
  - `Character.prototype.update` 首行 `if (__coop.frozen && !(this.__coopMirror && this.DroppingType==='sun')) return;`（**唯一例外**：客机镜像阳光继续走 `dropping.update`，这样鼠标悬停/点击收阳光的输入链仍然可用，`collect()` 被拦截成意图）；
  - `levelController.prototype.update` 首行 `if (__coop.frozen) return;`（冻结 `gamedTime`、波次、自然出怪）；
  - **不动 `director.gameSpeed`**、不 `director.pause()`：渲染、dragonBones 动画、tween、UI、鼠标命中（`Square.update`/`Mouse`）照常。
- **客机镜像**：每 83ms 快照到达时按 `__netId` 对账 `plants/zombies/suns/projectiles`（新增→生成接口；已存在→写位置/血量/朝向/动画；消失→`node.destroy()`），投射物位置在 16ms 定时器里做指数平滑（`smoothProjectileMirrors`），并把 `SunCount`、`PlantFoodCount`、`UIInGame.index`、卡片冷却写回本地，让客机 UI 尽量一致。
- **开场叙事清理**：进入 `inGameScene` 后等 `NPC_Controller` 拿到对话 flow（`npc_controller.HasFlow()` 为真），把 `CurrentFlowStep = CurrentFlow.length` 再调 `RunFlow()`，走其收尾分支（隐藏 NPC 气泡、`isIntroNarrating=false`、清 tip、0.1s 后 `judgeMoveCamera`）；`gameStarted` 后双方再 `clearGameplayOverlays()` 隐藏 `levelObjectiveShower` / `levelDescriptionLabel`（"New Player's Trip to Ancient Egypt!"）/ `levelNameLabel`（"Ancient Egypt - Day 1"）并 `KeyListener.clearGameTips()`。截图与断言均确认两页无气泡、无字幕、无目标面板，内容一致。
- **客机意图**：拦截 `UIInGame.prototype.tryChangingIndex`、`LnC.prototype.onMouseDown`、`dropping.prototype.collect`，只发 `{t:'intent', seq, kind, ...}`，**不执行**本地原函数（UI 视觉由主机快照 `ui` 字段回写时再调用原 `tryChangingIndex`）。主机校验后在本地入口执行（`tryChangingIndex` / `PlaceUIPlant` / `removePlant` / `plantfood` / `sun.collect`）。胜利/失败后 `sendIntent()` 返回 0，`onGuestData` 忽略后续快照。
- **结算/胜负**：主机每帧检查 `LevelPlay.gameWon/gameLost`，首次置位时发 `{t:'ended', result:'win'|'lose', gt, ts}` 并每 ~700ms 重发（快照里的 `won/lost/over` 也始终携带）；不改变主机自己的结算流程。客机收到 `ended` 或快照 `won/lost` 后进入 `ended` 状态：显示 `#pvz2-ended-overlay`（"胜利"/"失败" + 把 `#pvz2-return-lobby` 按钮移入覆盖层 + 可点回 `/?room=…`），停止镜像/意图，**不写**客机本地 `gameWon/gameLost`、不触发本地结算 scene。
- **重连**：中继/平台 `peer-left` 后客机保持冻结画面等待（HUD 显示"等待主机重连…"，7s 后显示 `#pvz2-reenter` 手动重进按钮）；新 host 连接会发 `start`（新 `ts`）。客机看到 `ts` 变化即 `guestAdoptNewHost()`：销毁全部旧镜像、清零快照计数、把 `ui.index` 复位为 -1、按新 `start.sun/pf` 写回、递增 `adoptedEpoch`、等待新主机快照重建；15s 内无快照则记 `resyncError` 并显示 `#pvz2-reenter`（点击 `location.reload()`）。**guest 页面刷新**：新客机页照常自动进关，host 的 `peer-joined`/`hello` 触发 `sendHostStart(true)` 重发 `start`，新 guest 进关后选卡、`letsRock`、冻结并按主机现有快照恢复（host 不重启）。

## 2. 协议（WS 文本 JSON 帧）

所有自定义帧带 `t` 字段；中继控制帧只有 `type`、没有 `t`（`coop.js` 用 `if (m.t) 数据帧 else 控制帧` 区分，二者不冲突）。

### 2.1 主机 → 客机

```jsonc
// 选卡/开局（主机在选卡界面、等 guest peer 后发送；重复 3 次并在 resync 时重发）
{ "t": "start", "levelId": "egypt1", "cards": ["sunflower","peashooter","wallnut","potatomine"],
  "lawn": "GreenStage", "sun": 50, "pf": 0, "hostName": "A", "ts": 1766000000000, "resync": true }

// 快照（约 12.5Hz，SNAPSHOT_MS=83；字段名尽量短）
{ "t": "snapshot", "seq": 120, "gt": 13.54, "wave": 0, "waves": 5,
  "started": true, "won": false, "lost": false, "over": false,
  "sun": 500, "pf": 0, "ui": -1, "lawn": "GreenStage",
  "plants":      [{ "id": 1, "type": "sunflower", "l": 2, "c": 2, "hp": 300, "dead": false, "x": 528.6, "y": 261.3, "anim": "Idle" }],
  "zombies":     [{ "id": 7, "type": "basic", "l": 2, "c": 7, "x": 1020.0, "y": 261.3, "ht": 0,
                    "hp": 190, "armor": [], "dead": false, "rev": false, "hyp": false, "anim": "Walk" }],
  "suns":        [{ "id": 9, "v": 50, "x": 610.0, "y": 261.0, "h": 0, "mode": "Normal" }],
  "projectiles": [{ "id": 12, "type": "pea", "l": 3, "x": 700.0, "y": 300.0, "ht": 20.0,
                    "enemy": 1, "mint": false, "rot": 0.0, "anim": "Idle" }],
  "mowers":      [{ "l": 0, "has": true, "x": 120.0, "st": "idle" }],
  "cards":       [{ "type": "sunflower", "cost": 50, "cd": 0.0, "aff": true, "sel": true }] }

// （快照另带 won/lost/over；主机首次检测到胜负、以及每 ~700ms 重发，直到 peer 离开）
{ "t": "ended", "result": "win", "gt": 34.44, "ts": 1766000000000 }
```

字段说明：

- `id`：主机首次快照遇到实体时赋的稳定 `__netId`（`entity.__netId ||= ++netSeq`），**与游戏内部 ID/枚举无关**；客机镜像实体也写同一 `__netId`，按它做新增/删除/更新。`l/c` 为逻辑行/列（`Plant.lIndex/cIndex`；僵尸 `lIndex` 不在 0..4 时回退 `inLane.LaneIndex`）。
- `plants[].type` = `Plant_Type`（如 `sunflower/peashooter/wallnut/potatomine`）；`zombies[].type` = `Zombie_Type`（如 `basic`、`mummy` 等 spawn 类型名，可直接回传 `SpawnZombieByZombieType`）。
- `zombies[].hp` 为 `z.health`，`armor` 为 `z.armors[].health` 数组；`rev/hyp` 对应 `reversed/hypnotized`；`anim` 为 `db.armature().animation.lastAnimationName`（尽力取，取不到为 `null`）。
- `suns[]` 只含 `Droppings.controller.sunPool` 中 `!collected` 的落地阳光（飞行中尚未入池的阳光不在内；`sun` 组件落地后由 `specialDroppingUpdate` 注册进池）。
- `cards[].cd` 来自 `Cards.cardsUIUpper[i].CD`（秒，剩余冷却）；`aff`/`sel` 来自 `cf.ca.affordable` / `cf.ca.getSelectable()`。
- `projectiles[]`：`id` 同实体 `__netId`；`type` 来自 `projectileRes.getProjectile(type,parent,mint)` 打标（`coop.js` 在双方 `installProjectileTagging()` 包装该静态方法，`PrjFunctions.*` 全部经它创建；如寿星豌豆默认 `"pea"`）；`l` 为 `lIndex`（不在 0..4 时回退 `inLane.LaneIndex`，未入 lane 时为 -2 但客机按行 0 兜底放置、以 x/y 为准）；`ht`=`height`；`enemy`=`enemyType`（`ProjectileEnum` 数值）；`mint` 来自打标时的第三个参数；`rot`=`node.angle`；`anim` 尽力取。池来源为 `Projectiles.projectile.manager.prjPool`（`ProjectileManager` 节点不在场景根，不能 `cc.find('ProjectileManager')`），最多 60 条。
- `mowers` 只含 `lane.mower` 是否存在及 x；割草机 `launch()` 后会立即 `lane.mower=null`（游戏自身行为），所以发射后的滑行阶段主机快照为 `has:false`。

### 2.2 客机 → 主机

```jsonc
{ "t": "hello", "seat": 1, "role": "guest", "room": "verify", "name": "B", "levelId": "egypt1", "phase": "level", "frozen": false }
{ "t": "status", "seat": 1, "phase": "chooser", "levelId": "egypt1" }
{ "t": "guest-ready", "seat": 1, "room": "verify", "levelId": "egypt1", "frozen": true }
{ "t": "guest-ended", "seat": 1, "room": "verify", "result": "win" }   // 客机确认收到结算（仅日志/提示）
{ "t": "intent", "seq": 3, "kind": "select",     "index": 1 }
{ "t": "intent", "seq": 4, "kind": "cell",       "l": 3, "c": 2 }
{ "t": "intent", "seq": 5, "kind": "collectSun", "id": 9 }
{ "t": "intent", "seq": 6, "kind": "mower",      "l": 0 }   // 可选，主机调 lane.mower.launch()
```

### 2.3 中继控制帧（`relay.mjs` 注入；平台 `server/pvz2-match.mjs` 同约定）

```jsonc
{ "type": "peer-joined", "seat": 1, "peerSeat": 0, "paired": true }   // 自己加入时 peerSeat=对面；对面加入时发给已在场者
{ "type": "peer-left",   "seat": 1, "peerSeat": 0 }
{ "type": "session-closed", "reason": "replaced" | "server-shutdown" } // 同 seat 新连接替换旧 socket / 中继关闭
```

`coop.js` 行为：

- `peer-joined paired=true`：host → 重置 `intent.lastSeq=0`；若已开局则重发 `start`（`resync:true`）并立刻补一帧快照（若 `hostEnded` 也会补发 `ended`）；guest → `paired=true`、`peerLeftAt=0`、隐藏 `#pvz2-reenter`。
- `peer-left`：`paired=false`，host 暂停发快照（保留模拟继续跑）；guest 保持冻结画面等待，HUD 显示"等待主机重连…"，7s 内仍未配对则显示 `#pvz2-reenter`（点击 `location.reload()`）。
- `session-closed`：HUD 标 `ws:closed`，随后自动重连（800ms 起指数退避到 4s）。
- `start` 的 `ts` 标识主机会话：同一 `ts` 的重发（resync）客机只当作提示；`ts` 变化且客机已在关卡内冻结 → `guestAdoptNewHost()`（清旧镜像、复位 UI/SunCount、按新快照重建，`adoptedEpoch++`）。

### 2.4 意图校验（主机）

- 仅接受 host `gameStarted` 后的 `t:'intent'`；`seq` 必须严格递增（`seq <= lastSeq` 丢弃，防重放/乱序）；同 seat 重连时重置 `lastSeq=0`。
- 限频：1 秒窗口最多 30 条（超出丢弃并记 warning）。
- 参数校验：`select.index ∈ [-5,9]`；`cell.l ∈ [0,4]`、`cell.c ∈ [0,8]`；`collectSun.id` 在 `sunPool` 中找到且 `collectable()`。
- `cell` 按主机当前 `UIInGame.component.index` 分发：`0..9 → LnC.PlaceUIPlant()`，`-2 → LnC.removePlant()`，`-3 → LnC.plantfood()`（`gameStarted` 才执行），其他丢弃。
- 执行结果写入 `window.__coop.intents`（host 侧 `{at,seq,kind,ok,err?,index?,l?,c?}`；guest 侧 `{at,t,seq,kind,...}`）。

## 3. 自动进关流程（双方相同，实测配方固化在 `coop.js: enterLevel()`）

1. 等 `window.cc` 且 `System.has('chunks:///_virtual/KeyListener.ts')`（`System.import` 需要模块已注册；与 `REPORT-GAMECORE` 一致）。
2. 等 `cc.director.getScene().name === 'mainScene'`；期间每 400ms `dismissDialogs()`：调用 `electronAPI.closeUpdateWindow?.()` 并点击 `dialog[open] .game-dialog-close`（"About This Update" 弹窗在 top layer 会挡住真实鼠标点击）。
3. `KeyListener.GoToWorldmap()` → 等 `worldMapScene` → 等 `LevelJsonAssets.cp` 就绪（`Levels.ts`，最多 5s）+ `sleep(1100)` → `KeyListener.goToLevel([LEVEL_ID],[],false,false)` → 等 `inGameScene` → `sleep(1800)`。
4. **跳过开场叙事**：`skipIntroNarrative(15000)`：等 `npc_controller.HasFlow()` 为真后令 `CurrentFlowStep=CurrentFlow.length` 并调 `RunFlow()` 走结束分支（否则等 `!isIntroNarrating` 1.2s 视为无叙事）；随后清掉所有 NPC 节点/气泡。`sleep(200)` 后轮询（250ms）：`levelController.levelObjectiveShower.node.active && !faded` 时 `continue()`；若 !narrating 且面板 inactive 且 `levelDescriptionLabel.string` 为空则调一次 `judgeMoveCamera()`；直到 `Cards.maxSlotCount>0 && Cards.laid===true`，再等目标面板 `node.active===false`（淡出 tween ~1s）。
5. host：等 `peer-joined`（最多 45s；超时记 warning 并继续本地开局，不卡死）→ 发 `start` ×3 → 自己 `addCardByPlantTypeFromSeedbank` 全部可选卡（`seedChooser.CFs`）→ `LevelPlay.component.letsRock()` → 等 `gameStarted` → `clearGameplayOverlays()`（隐藏 `levelObjectiveShower`/`levelDescriptionLabel`/`levelNameLabel`，清 gameTip，确保画面干净）→ 开启 83ms 快照定时器。
6. guest：等 `start`（最迟 90s 提示）→ 按 `start.cards` 选卡（失败/缺失时用本地 `seedChooser.CFs` 补满）→ `letsRock()` → 等 `gameStarted` → 立即 `frozen=true` → `clearGameplayOverlays()` → 发 `guest-ready` → 应用缓存的最近一帧快照 → `ready=true`。
   - 注：`letsRock()` 之后 `moveCameraToNormal` tween → `judgeReadySetPlant` → `readySetPlant` 用 `scheduleOnce` 等待约 4s 再 `gameStart()`。冻结只拦截 `Character.update` 与 `levelController.update`，不拦 tween/schedule，因此客机同样能正常走到 `gameStarted`；`gameStarted` 由 60ms 轮询捕获后立刻冻结，客机自己的波次/计时从未推进（实测 `gamedTime` 停在 ~0.06s）。
   - guest 在 `frozen` 前不拦截 `tryChangingIndex`/`onMouseDown`/`collect`（`letsRock` 与 `gameStart` 内部调用不受影响）。
   - 实测（egypt2/egypt3 无 IntroNarrative）：`skipIntroNarrative` 1.2s 后判定无 flow 退出、`introSkipped=false`，画面同样干净（无气泡/字幕/目标面板）。

## 4. 客机镜像实现

| 实体 | 生成接口 | 镜像更新 | 删除 |
|---|---|---|---|
| 植物 | `LnC.SpawnPlantByType(type, false, false, false, true, false, true)`（await）→ 写 `__coopMirror/__netId` | `worldPositionX/Y`（>0.11 才写）→ `judgeInLnC()`；`health=hp`；仅回放**空闲类**动画（`/^idle/i`）——`Shoot/Food` 动画的 dragonBones `FRAME_EVENT` 会在客机本地触发 `_shootAnmEvent → shootOnePea`，故 shooter 在客机保持 idle | `node.destroy()`（触发游戏自身 `characterOnDisable` 清理 `plantPool`/`Lane`/`LnC`，不另手动删池） |
| 僵尸 | `LnC(l, min(8,c)).SpawnZombieByZombieType(type, undefined, false, 0.5)`（await；失败回退 `'basic'`）；`SpawnZombieByZombieType` 走 `SpawnZombieFromLaneByID → getZombieCompByID → getZombieCompByType` | `worldPositionX/Y/height`、`health`、`armors[i].health`、`reversed`/`hypnotized`（变化才写）、`correctDepth(1000)`、`anim`；并按 `!displayed && hiddenWhenTooFar && (x>1200||x<-200)` 显式写 `body.db.color`（隐藏=alpha0；在草坪内=白色/催眠绿）——`characterOnEnable` 在生成点 x≈1217 把 alpha 置 0，冻结后不会自己恢复 | `node.destroy()` → `Zombie.characterOnDisable` 清 `zombiePool`/`Lane` |
| 阳光 | `sunflower.produceSun(value, new cc.Vec2(x,y), 0, false)`（导出名是 `Sunflower.ts -> sunflower` 静态助手类，不是 `SunflowerPlant`！多返回的阳光节点销毁）；把 `linearVelocity=(0,0), bodyLinearVelocity=0, gravity=0, existTime=1e9, height=h, mode` 写死 | 位置/`height`/`value`/`mode` 变化才写；`__coopIntentSent` 600ms 后允许重发 | `droppings.deleteSun(e)` + `node.destroy()` |
| 投射物 | `PrjFunctions.shootOnePea(type, new Vec2(x,y), ht, lane.prjLayer, new Vec2(0,0), enemy, mint)`（await；`type` 来自主机快照的 `__coopPrjType`，缺省 `RTID(pea@ProjectileTypes)`；失败占位并记 warning）；生成时 `co._allowMirrorPrj=true` 放行守护 | 目标 `__coopTx/Ty/Tz` 每快照写入；`updateProjectileMirror` 写 `node.angle=rot`、大跳瞬移；16ms `smoothProjectileMirrors` 把当前位置按 45% 比例逼近目标（12.5Hz 快照间平滑）；`anim` 按名称回放 | `projectileHelper.deleteProjectile(e)` + `node.destroy()` |
| 割草机 | 双方各自 `gameStart()` 已生成；`adoptedEpoch>0` 且 host `has:true` 而本地缺失时 `lane.spawnMower(type)` 补回（host 刷新后） | `lane.mower.worldPositionX = x`（仅在 host `has:true` 时） | host `has:false` 时销毁本地 `lane.mower.node` 并清 `lane.mower` |

客机 UI 写回（`applySnapshot → applyCardsAndUi`）：

- `SunCount.component.setSunCount(snap.sun)`；`PlantFoodCount.component.setPlantFoodNum(snap.pf)`。
- 每张卡：`cf.ca.affordable = aff`、`cf.ca.cooling = cd>0`；`Cards.cardsUIUpper[i].CD = cd`（`Cooldown` 不够大时抬高）；卡片每帧 `cardUpdate` 仍会在客机本地重算 affordable/颜色，下一帧快照再覆盖。
- `UIInGame.index`：本地 `index !== snap.ui` 时以 `_applyingUi=true` 调原 `tryChangingIndex(snap.ui)`（`plantInHand` 等视觉照常），若原函数拒绝（卡不可选）则直接 `ui.index = snap.ui` 兜底。
- 客机 `LnC.onMouseDown` 拦截只对左键 + `isInLawn()` 生效；被拦后 `e.preventSwallow=true` 并返回。真实鼠标点草坪的坐标链：`Mouse.position`（UI 像素，左下原点）+ `Square.LawnPrjX/Y/SquareWidth/SquareHeight`（见 `coop-verify.mjs` Step 7，已实测命中 `(4,4)`）。**host 真实鼠标**：`coop-verify.mjs` Step 8 用 `page.mouse` 点卡片槽 0（UI 节点 `worldPosition` 是 1024×640 可见区内的左下原点像素：`px = wp.x*1280/1024`，`py = (640-wp.y)*720/640`，实测 (499,42)）与草坪格 `(1,4)`（`Canvas/CameraLawn.worldToScreen` + y 翻转，实测 (812,326)），host 原生输入链种植成功并被客机镜像。
- **客机防本地开火**：`installMiscHooks()` 包装 `PrjFunctions.shootOnePea`：客机 `frozen` 且非镜像生成（`co._allowMirrorPrj`）时返回 `coopDummyShot()`（可链式调用 no-op 的 Proxy，带 `damage/splashDamages` 等默认值），避免镜像植物动画事件在客机本地生成幽灵弹药/抛错；同时植物镜像只播 idle 动画（双保险）。

## 5. `window.__coop` API

```js
window.__coop = {
  version, role: 'host'|'guest', seat: 0|1, room, levelId, levelParam, names, name,
  ready, frozen,                 // ready: host gameStarted / guest frozen+首帧快照（adopt 新 host 后重新等待首帧）；frozen: 客机冻结标志（守卫读取）
  ended,                         // 新增：null | 'win' | 'lose'（客机收到结算；host 见 state().hostEnded）
  snapshot,                      // 客机：最近应用的快照；主机：co.lastSnapshot
  intents: [...], logs: [...],   // 意图日志 / 适配器日志（环形，≤120/200）
  sendIntent(kind, payload),     // guest 专用；返回 seq（未连上/已结算返回 0）
  send(obj),                     // 直接发一帧（调试）
  state(),                       // 汇总：phase/wsState/paired/error/warnings/scene/gameStarted/won/lost/over/gamedTime/wave/sun/uiIndex/frozen/ready/
                                 //       ended/hostEnded/introSkipped/resyncError/adoptedEpoch/peerLeftCount/startTs/hostName/
                                 //       seq/snapshots/snapAgeMs/intentsSent/intentsApplied/startCards/mirror{plants,zombies,suns,projectiles}
  mirrorInfo(),                  // [{id,type,has,pending,failed,l,c,x,y}] × plants|zombies|suns|projectiles
  mirrorEntities(kind),          // 客机镜像实体组件数组（'plants'|'zombies'|'suns'|'projectiles'；验收用）
  toggleDebug(), dismissDialogs(), returnToLobby(),
  remoteCursor(),                // 第三轮新增：{x,y,vis,name,seat,color,updatedAt,screenX,screenY,rect}
  switchLevel(levelId), restartLevel(), // 第三轮新增：host 直接执行 / guest 发 intent
}
// 另外定义了两个 getter：__coop.gameStarted、__coop.scene（平台 verify 可直接读）
// 可用 URL 参数：seat, room, level, names, coopws, token（也接受 location.hash 的 #token=...）
```

HUD：`#coop-hud`（`pointer-events:none`，左上角 `top:54px`——移到阳光计数下方避免遮挡；两行：角色/房间/名字/ws/paired + phase/seq/frozen/mirror 计数（含 `j` 投射物）/sun + `ENDED`；底部有 `ERR:`/`RESYNC:`/"等待主机重连…" 行）；调试面板 `#coop-debug` 默认隐藏，`#coop-debug-btn`（右下角底部）或反引号键切换，`__coop.toggleDebug()` 也可。DOM 契约：
- `#pvz2-return-lobby`（`pointer-events:auto`）：`el.click()` 或 `__coop.returnToLobby()` 跳回 `/?room=<room>&game=pvz2-gardendless`（平台大厅验收用）。客机胜利/失败时该按钮被**移入** `#pvz2-ended-overlay`（仍是同一 id / 唯一元素）。
- `#pvz2-ended-overlay`（仅客机结算时显示，全屏 `z-index:99995`、`pointer-events:auto`、flex 居中、覆盖 1280×720）：内含 `#pvz2-ended-title`（"胜利" 金色 / "失败" 红色）、`#pvz2-ended-sub`（说明文字）、`#pvz2-return-lobby`。结算后客机不再镜像/发意图；新 host `start`（新 ts）会 `hideEndOverlay()` 并把按钮放回右下角。
- `#pvz2-reenter`（默认 `display:none`，右下角 bottom:54px，`pointer-events:auto`）：guest 在 host `peer-left` 后 7s 仍未重新配对、或 adopt 新 host 15s 无快照时显示，点击 `location.reload()`。
- 除这些按钮外 HUD 不拦截任何游戏点击（验收中有 `#coop-hud pointer-events:none`、`#coop-debug display:none` 的断言）。

## 6. 已知缺口 / 未验证项

- **投射物支持范围（已实现，见 §4）**：客机镜像统一走 `PrjFunctions.shootOnePea(type, pos, ht, lane.prjLayer, vel, enemy, mint)`，已实测 `pea`（豌豆射手）从开火、移动、到消失的全过程（`coop-verify` Step 6b 4 项断言全 PASS）。同函数的直线射手（寒冰/双发/仙人掌等不同 `type`）理论上可用；经 `lobOneCabbageOnPos`/回旋镖等其它 `PrjFunctions` 入口的抛物线/特殊弹道**未镜像**（只有经 `projectileRes.getProjectile` 打标的投射物带 `__coopPrjType`；未打标的 `type` 为 `null`，客机按缺省 `RTID(pea@ProjectileTypes)` 生成，外观可能回退为豌豆）。客机镜像投射物不跑碰撞/伤害逻辑（位置由快照驱动 + 16ms 平滑），不产生本地命中/音效；客机本地 `shootOnePea` 被 dummy-shot 拦截。
- **更多植物/僵尸/关卡**：镜像统一走 `SpawnPlantByType(type)` / `SpawnZombieByZombieType(type)`；已实测 `egypt1/2/3`（level=0/1/2）的 `sunflower/peashooter/wallnut`（`potatomine` 在选卡里未种）与 `basic` + 自然波次 `RTID(mummy@ZombieTypes)` 僵尸。特殊植物（vine/lilypad/pot/imitater、boost/进化）、带护甲僵尸、Boss、沙尘、从天而降等生成方式未验证；未知类型在 `__coop.state().warnings` 记 `mirror spawn ... failed` 并跳过（占位防重复重试、`failed:true`）。`egypt2` 初始有墓碑占格：实测 `(2,2)` 不可种，`(2,3)` 可种。
- **僵尸/植物动画**：主机尽力读 `db.armature().animation.lastAnimationName`；僵尸回放该动画（相位不同步；受击/死亡动画未还原，死亡时节点直接消失；按 `hiddenWhenTooFar` 显式恢复/隐藏 body alpha，已不出现“僵尸已进草坪却仍透明”的问题）；**植物镜像只回放 idle 类动画**（`Shoot/Food` 等会触发 dragonBones FRAME_EVENT 本地逻辑，故不重播；shooter 在客机保持 idle 姿态，投射物由快照镜像正常出现）。受击变红/特效无。
- **镜像实体非完全“无逻辑”**：`Character.update` 冻结挡住了 `characterUpdate`，但 `onEnable`/`characterOnEnable` 在生成时仍执行一次（`Zombie.detectPlant(.01)`、`Lane.addZombie` 等）；客机 `ZombiePool/PlantPool/Lane/僵尸网格` 会含镜像实体，悬停/碰撞检测（`LnC.getAllPlants()`）会把镜像植物当本地植物（例如 `plantGhost`、客机 `plantMouseReact` 可能出现本地反应）。`LnC.onMouseDown` 已拦截、`shootOnePea` 已守护、植物只播 idle 动画，但不是严格零副作用。
- **客机本地阳光/冷却微小漂移**：`Cards.cardsUIUpper[i].CD` 在客机每帧 `cardUpdate` 会递减，快照 12.5Hz 覆盖；两次快照之间最多领先 ~80ms。`cardUpdate` 里 Tutorial/提示分支仍可能触发（客机本地 `Tutorial_*` 通常已关）。
- **客机 `gaming` 状态**：客机 `levelController.gameStarted=true`，`gaming` getter 为真；`dropping.characterUpdate` 的自动收集条件因此不会误触发（只走鼠标命中 → 意图）。客机 `gameWon/gameLost/gameOver` 不写回（不触发结算场景）；结算仅由 `ended`/快照 `won/lost` 驱动 `#pvz2-ended-overlay`，结算后忽略后续快照与意图。
- **结算测试触发方式**：验收在 host 调游戏自身的 `LevelPlay.component.victory()`（内部置 `gameWon=true` 并走原版胜利逻辑/生成奖励，不直接改字段；若返回后仍未置位才回退 `gameWon=true`，实测 `victory()` 直接成功）。host 自身继续正常游戏视图，不弹客机覆盖层。`lose` 走同一 `finishGuestGame('lose')` 代码但未单独自动化验证；`t:'ended'` 每 ~700ms 重发，且 `hello/status/guest-ready` 时若已结算会补发；最后快照的 `won/lost` 可兜底。
- **重连边界（已实测，见 §9）**：guest 刷新 → 新 guest 自动进关并恢复镜像，host 不重启（实测 25.9s，主要受页面/关卡加载 + `letsRock→gameStart` ~4s 排程限制，无法到 12-20s）。host 刷新 → guest 收 `peer-left` 保持冻结等待；新 host（新 `ts`）`start` 到达后 guest 清空旧镜像、等待首帧新快照重建（实测 `adoptedEpoch=1`、旧向日葵清除、新 host 新种向日葵按新 `__netId` 镜像）。15s 无快照 → `resyncError` + `#pvz2-reenter`；7s 无配对 → `#pvz2-reenter`。host 刷新后新 host 的关卡必须与客机同一个（`levelId` 不同时客机不会切场景，需要刷新/换房间）；客机本地已消耗割草机在 adopt 后按新 host 快照 `spawnMower` 补回，其余状态以新 host 快照覆盖。重连凭据/座位由 URL 参数决定，未做 token 校验（平台侧 relay 负责）。
- **mowers**：位置/消失同步；`launch` 后的滑行由主机自己模拟，客机在 `lane.mower=null` 后立即销毁（看不到滑行）；`adoptedEpoch>0` 且本地缺失时用 `lane.spawnMower(type)` 补回。
- **大小**：快照未做数字压缩/差分；一波大量僵尸/植物/投射物时 JSON 会变大（投射物上限 60 条，未实测上限）。
- **其他**：`level` 映射 0→egypt1、1→egypt2、2→egypt3（`levels.json`，三关均实测通过基础镜像，见 §9）；客机选卡界面不会自行选卡（等 host `start`），若 host 超时 45s 仍无 peer 会本地开局，之后客机加入将通过 `resync start` 进入。HUD `#coop-hud` 移到 `top:54px`（不遮阳光计数）。`server/pvz2-match.mjs` 等平台文件不在本报告修改范围内；**coop.js 已改动（69KB→ 见 §9），平台需重新 provision 后再跑 verify**。

## 7. 如何运行

```bash
# 1) 开发自测（分别开终端）
node local/pvz2-gardendless/dev/relay.mjs 8790
node local/pvz2-gardendless/dev/serve-dev.mjs 8125
# 浏览器开（或 Playwright）：
#   http://127.0.0.1:8125/?seat=0&room=dev&level=0&names=A|B&coopws=ws%3A%2F%2F127.0.0.1%3A8790%2F
#   http://127.0.0.1:8125/?seat=1&room=dev&level=0&names=A|B&coopws=ws%3A%2F%2F127.0.0.1%3A8790%2F

# 2) 自动验收（自带 relay+serve-dev+两个 msedge 页面；约 55s）
node local/pvz2-gardendless/dev/coop-verify.mjs
# 产物：local/pvz2-gardendless/dev/coop-verify-result.json、shots/{host-clean,guest-clean,host,guest,host-ended,guest-ended}.png

# 3) 重连验收（guest 刷新 + host 刷新；约 85s）
node local/pvz2-gardendless/dev/verify-reconnect.mjs
# 产物：local/pvz2-gardendless/dev/coop-reconnect-result.json、shots/reconnect-{host,guest}.png

# 4) 关卡覆盖（egypt2/egypt3；约 65s；也可传参数 `... verify-levels.mjs 1`）
node local/pvz2-gardendless/dev/verify-levels.mjs
# 产物：local/pvz2-gardendless/dev/coop-levels-result.json、shots/level{1,2}-{host,guest}.png
```

`coop-verify.mjs` 共 **46 项 check**（`checks[]`，全部 PASS 才 `ok:true`）：双端自动进 `egypt1` + `gameStarted` + 客机 `frozen`/`gamedTime` 停住 + 同 4 卡；**清屏**（host/guest 各 1 项：`isIntroNarrating=false`、无 NPC flow/气泡、目标面板/关卡名/描述标签隐藏、无 "Welcome/Player's Trip/Ancient Egypt - Day 1" 等可见文本）；host `tryChangingIndex(0)+PlaceUIPlant(2,2)` 向日葵→客机镜像；阳光 500 同步；客机 `select` 意图→host `ui.index=1`；客机 `cell` 意图→host `(3,2)` 豌豆→客机镜像；`produceSun(50)`→客机镜像阳光→`collect()` 意图→host +50→客机同步；`SpawnZombieByZombieType('basic')`（lane 3，与豌豆同线）→客机镜像；**投射物 4 项**（host 豌豆射手开火并带 `__coopPrjType='pea'`、客机按 `__netId` 镜像、客机镜像位置移动 ≥4px/400ms 或重生、host 消失后客机移除）；**客机真实鼠标**点 `(4,4)`→意图→host 坚果→镜像；**host 真实鼠标**点卡片槽 0（(499,42)）→`ui.index=0`，再点草坪 `(1,4)`（(812,326)）→host 种向日葵→客机镜像；**结算**（`LevelPlay.victory()`→`gameWon=true`、guest `ended=win`、覆盖层 `#pvz2-ended-overlay` 标题"胜利"+含 `#pvz2-return-lobby`、覆盖 1280×720 且 `pointer-events:auto`、host 无覆盖层仍 `inGameScene`、结算后 host 新植物不被客机镜像、`sendIntent` 返回 0 且 `intentsSent` 不变）；HUD 两按钮契约；无 `pageerror`；最终镜像计数。
`verify-reconnect.mjs` 12 项 check（详见 §9）；`verify-levels.mjs` 每关 13 项 check（详见 §9）。所有脚本失败时打印 host/guest/client 日志尾与 `window.__coop.state()` dump。

## 8. 平台集成约定

- **页面 URL**（平台大厅生成）：`?room=<room>&game=pvz2-gardendless&level=0|1|2&seat=0|1&names=A|B#token=<48hex>`；`coop.js` 读 `seat/room/level/names` 与 `location.hash` 的 `token`（也兼容 query `token`）。`level` 数值按 `adapters/pvz2-gardendless/web/levels.json`：`0→egypt1`、`1→egypt2`、`2→egypt3`（也接受直接传 `egypt1` 字符串）。
- **WS**：无 `coopws` 参数时连接 `${ws|wss}://${location.host}/pvz2-gardendless?token=<token>&seat=<0|1>&room=<room>`（平台中继按 token 配对、转发文本帧、注入控制帧；`coop.js` 不解析平台私有字段；控制帧无 `t` 已兼容；`peer-joined` 必须到达才会被视为 paired）。平台侧已实测接受附加 `seat/room` 参数。
- **`window.__coop`**：平台 verify 可读 `__coop.ready`、`__coop.state().ready`、`__coop.state().gameStarted`、`__coop.gameStarted`（getter）、`__coop.role/seat/room/levelId/levelParam/names`、`__coop.state().wsState/paired`、`__coop.ended`（客机 `null|'win'|'lose'`）、`__coop.state().hostEnded/resyncError/adoptedEpoch/introSkipped`；`__coop.state().phase` 可取 `boot/modules/wait-scene/level/chooser/starting/frozen/started/error`。**原有字段全部保留**；新增 `ended`、`state().hostEnded/introSkipped/resyncError/adoptedEpoch/peerLeftCount/startTs/hostName/ended`、`mirrorInfo().projectiles`、`mirrorEntities('projectiles')`。
- **返回房间按钮（已实现）**：默认在 HUD 右下角 `#pvz2-return-lobby`（`pointer-events:auto`，`el.click()` 生效）：`location.href = '/?room=<room>&game=pvz2-gardendless'`；同时暴露 `__coop.returnToLobby()`。客机结算后该按钮移入 `#pvz2-ended-overlay`（仍可点回）；`#pvz2-reenter` 为断线 7s / resync 失败时的刷新按钮。平台 `scripts/verify-pvz2-gardendless-room.mjs` 已用 02:08 版 coop.js 实测通过；**02:48 后 coop.js 已更新（清屏/投射物/结算/重连；原 API 未破坏），平台需重新 provision 并复跑 verify**（新 `#coop-hud` 位于 `top:54px`，`#pvz2-return-lobby` 默认位置/行为不变）。
- **旧版差异提示**：`start`/`snapshot` 仍是 JSON 文本帧，`t` 字段不变；新增 `t:'ended'`、`t:'guest-ended'`（平台中继不解析，直接转发即可）；`snapshot.projectiles[]` 增加 `type/l/ht/enemy/mint/rot/anim` 字段（旧字段 `id/x/y` 保留）。
- **离线 shim**：`relay` 控制帧/WS 常量依赖 `offline-shim.js` 的 `WebSocket.CONNECTING/OPEN/...` 静态常量（平台 provision 已补丁）；`coop.js` 自身用 `ws.readyState===1`，不依赖静态常量。`dev/serve-dev.mjs` 对 `/favicon.ico` 返回 204（否则 Chromium 会因 404 记 console error），平台 provision 也注入了 `<link rel="icon" href="data:,">`/favicon 204。
- **平台 relay 不解析我们的帧**：本协议全部 JSON 文本帧，`t` 字段与平台控制帧的 `type` 字段分离。
- **第三轮增量（详见 §10.5）**：新增帧 `{t:'cursor',x,y,vis,name}`（双向，直接转发即可）与 intent `restart`/`switchLevel`；coop.js 会 `fetch('./levels.json')`、`fetch('./levels-catalog.json')`（包根）；新增 DOM `#coop-restart-btn`、`#coop-level-btn`、`#coop-level-panel`（含 `.coop-level-day[data-level]`）、`#coop-cursor-layer`/`#coop-remote-cursor`；旧 `#pvz2-return-lobby`/`#coop-hud`/`#pvz2-ended-overlay`/`__coop` 字段全部保留。**coop.js 已更新为 102,591 B / sha256 `2b66d151986f4f53…`（§10.6），平台需重新 provision 并复跑 verify。**
- **联调结论 1（02:13）**：`scripts/verify-pvz2-gardendless-room.mjs` 用第一版 `coop.js`（46,392 B）provision 后 PASS（大厅→游戏页→relay 配对→ready→gameStarted→返回大厅）。
- **联调结论 2（02:53，第二轮 `coop.js` 02:42 版 69,361 B）**：平台 9a–9f 全过（HUD 昵称、向日葵/僵尸镜像、guest 意图→豌豆、阳光同步、CDP offline 重连 `converged [1,2]`、`ended=win` + `#pvz2-ended-overlay` 可见 + 标题"胜利" + `#pvz2-return-lobby` 在 overlay 内且 `pointer-events:auto`、返回房间）；但平台 `consoleErrors` 断言抓到 4 条（host/guest 各 2）：`imp('Levels.ts')` 被拼成 `Levels.ts.ts` → CORS/ERR_FAILED。**已修复**为 `System.has('chunks:///_virtual/Levels.ts')` 守卫下 `imp('Levels')`；三个 dev 验收脚本也新增 `no console errors` 断言。**最终 `coop.js` 为 70,149 B / sha256 `14922c1706f7205e…`（比 70,026 B 版仅多 `state().peerLeftCount` 字段），平台需按此最终版再 provision 一次（改动仅为新增字段，不改变行为）。**
- **联调结论 4（03:04，平台用最终 70,149 B / `14922c17…` 版复跑，`--port 19653`）**：`scripts/verify-pvz2-gardendless-room.mjs` **PASS**：9a–9f 全过（HUD 昵称；向日葵 netId1 sun 500/500；guest select/cell 意图→豌豆 netId2 sun 400/400；basic 僵尸 netId3 镜像；CDP offline 重连 guest 快照 70→130、host 状态不变、mirrorConverged [1,2]；9f `ended=win`、"胜利"、overlay 可见、`#pvz2-return-lobby` 在 overlay 内且 pointer-events:auto；返回房间）；`errors=[]`、`consoleErrors=[]`、`badResponses=[]`（仅断线窗口 4 条音频网络错误记入 `checks.reconnect.offlineConsoleErrors`）；assets host 736 / guest 735；`overlay5/` + `pvz2-overlay.zip`（195,525 B）已重建，`build-package-zip.mjs --check-only` 通过；私有包/overlay/仓库三处 coop.js 哈希一致（`14922c17…`）。`REPORT-INTEGRATION-IMPL.md` 已同步最终版结果。
- **联调结论 3（03:01，平台曾用 70,026 B 版复跑）**：`scripts/verify-pvz2-gardendless-room.mjs --port 19643` PASS：9a–9f 全过（HUD 昵称；向日葵 netId1 sun 500/500；guest select+cell→豌豆 netId2 sun 400/400；basic 僵尸 netId3 镜像；CDP offline 重连 guest 快照 70→100、host 状态不变、mirrorConverged [1,2]；9f 结算：host `send({t:'ended',result:'win'})`→guest `ended='win'`、overlay 可见、"胜利"、`#pvz2-return-lobby` 在 overlay 内可点返回）；`errors=[]`、`consoleErrors=[]`、`badResponses=[]`（仅断线窗口 2 条音频网络错误记入 `checks.reconnect.offlineConsoleErrors`）；assets host 735 / guest 736；overlay5 已重建。

## 9. 实测记录

- run1（2026-12-18 02:05，11 checks）：自动进关 / 双端 `gameStarted` / 客机 `frozen` / 向日葵镜像 / 阳光同步通过；暴露两个问题：`Sunflower.produceSun` 在导出 `sunflower`（静态助手类）上而不是 `SunflowerPlant`；客机 `select` 意图在主机卡片初始冷却期间被 `tryChangingIndex` 合法拒绝（属于游戏规则，不是 bug）→ 验收脚本改为等待主机卡片 `ca.getSelectable()` 为真再发意图。
- run2（36 checks 部分）：0..4 步骤全 PASS，暴露 `Droppings.controller` 实际是导出 `droppings.controller`（`Droppings` 类无 `controller` 静态）→ 修正验收脚本与 coop 的读取。
- run3（15 checks）：向日葵 500→客机镜像阳光失败（同 `sunflower` 导出问题，验收 host 侧生成也用了错误导出）→ 修正。
- run4（27/28）：除“坚果后阳光一致”外全部 PASS；实为真实鼠标移动路径上 `dropping.update → judgeCrossLine → collect()` 顺带收了 1 个阳光（意图 `collectSun` 被主机接受），导致 -50+50 抵消；属游戏真实的“鼠标扫过收阳光”行为。同时观察到自然波次僵尸（`type: "RTID(mummy@ZombieTypes)"`）也被客机成功镜像。
- run5（27/28）：同上，收集了 2 个向日葵阳光（+100，坚果 -50）→ 验收改为按主机 `__coop.intents` 中 step7 窗口内 `collectSun ok` 次数精确计算期望值。
- **run6（最终，2026-12-18 02:13）：RESULT PASS · 30/30 checks · 52.6s（boot 32.8s）**，`coop-verify-result.json` 中 `ok:true, passed:30, failed:0`，`hostStateFinal.warnings=[]`、`guestStateFinal.warnings=[]`、无 `pageerror`。截图：`shots/host.png`、`shots/guest.png`（host 3 植物+僵尸，guest 同款镜像）。30 项 check 覆盖：双端 `inGameScene`+`gameStarted`、客机 `frozen` 且 `gamedTime` 冻结、双端同 4 卡、host `gamedTime` 前进、host `tryChangingIndex(0)+PlaceUIPlant` (2,2) 向日葵 → 客机按 `__netId` 镜像、阳光 500 同步、客机 `select` 意图 → host `ui.index=1`、客机 `cell` 意图 → host (3,2) 豌豆 → 客机镜像、阳光 400 一致、host `produceSun(50)` → 客机镜像阳光 → 客机 `collect()` 意图 → host 阳光 +50 → 客机 450、host `SpawnZombieByZombieType('basic')` → 客机镜像僵尸（`zombiePool` 有 `__coopMirror`）、**真实 `page.mouse`** 在客机点击 (4,4)（先验证 `Mouse.mouseInLnC` 命中；坐标来自 `Canvas/CameraLawn.worldToScreen` + y 翻转/缩放探测，实际 `px=812,py=599`）→ host (4,4) 坚果 → 客机镜像、坚果后阳光按意图精确核对、`#pvz2-return-lobby` 存在且 pointer-events:auto、`#coop-hud` pointer-events:none 且 `#coop-debug` 默认隐藏、无 `pageerror`、最终镜像计数。
- **最终复跑（02:15，`dev/verify-final.log`，`serve-dev.mjs` 对 `/favicon.ico` 返回 204 后）：RESULT PASS · 30/30 · 51.3s**，结果 JSON 与截图已更新；`grep -c "error:"` 为 0（页面 console 无 error/404）。`coop.js` 自 02:08 未再改动（46,392 B，sha256 `ede9cd74efe6f9df…`）。
- 平台联调：`pvz2-platform` 用同一 `coop.js`（46,392 B）跑 `scripts/verify-pvz2-gardendless-room.mjs` PASS（含 `#pvz2-return-lobby`、`window.__coop.ready`、`gameStarted`、无 console error/4xx/5xx；host/guest 各 734 个 `/pvz2-gardendless/` 请求）。

### 第二轮（体验补全：清屏 / 投射物 / 结算 / 重连 / host 真实鼠标 / egypt2·3）

- **run7（02:27）**：接入开场跳过 + 投射物打标初版，旧 30 项仍 30/30 PASS；截图确认 Dave 气泡与底部字幕消失，但 host 仍有 Wall-nut 提示（原版首次种植教学，后续在 `gameStarted` 统一 `clearGameTips` / `clearGameplayOverlays` 清掉）。
- **run8（02:30）**：新增清屏/投射物/host 鼠标/结算检查；清屏 2 项 PASS；投射物失败 → 根因 `ProjectileManager` 不在场景根（`cc.find` 为空），改用 `Projectiles.projectile.manager.prjPool`；同时发现僵尸被客机镜像后 `zombies` 需显式处理 `shouldColor` 透明度（生成点 x≈1217 > 1200 → alpha0，冻结后不恢复）。host 鼠标卡片失败 → `cf.node` 无 `UITransform`，直接用 `node.worldPosition`（1024×640 可见区左下原点，`px=wp.x*1.25, py=(640-wp.y)*1.125`）。
- **run9（02:33）**：僵尸与客机豌豆镜像开始出现；发现验收里 host `index===0` 被 `waitEval` 当作 falsy → 改为返回对象；客机镜像豌豆射手回放 host 的 `Shoot` 动画触发 dragonBones 事件在客机本地 `shootOnePea` → `setDamage` TypeError → 客机 `shootOnePea` 加 dummy-shot 守护 + 植物镜像仅回放 idle 动画。
- **run10/11（02:35/02:38）**：全部功能点跑通，**run11 = 46/46 PASS（53.0s）**；后续仅做显示优化（`#coop-hud` 移到 `top:54px` 不遮阳光计数；客机僵尸绿色着色修复：`shouldMaterial()` 需手动调用，probe `dev/probe-guest-zombie.mjs` 验证调用后恢复原色）。
- **重连 run1（02:40）**：guest 刷新 PASS（28.6s，host 未重启、gamedTime 继续走、向日葵重新镜像）；host 刷新除 `guestReady` 瞬时值外全 PASS（验收读取 `state()` 时 guest 尚未置 `ready=true`）→ 验收等待 `adoptedEpoch>=1 && ready===true`；同时把排队/加载 sleep 收紧（`LevelJsonAssets.cp` 改为等待、worldmap 3.5s→~1.1s、inGame 2.5s→1.8s），**重连 run2 = 12/12 PASS（82.9s；guest 刷新 25.9s、host 刷新 25.8s、adopted 后 <1s 恢复 ready）**。
- **关卡 run1（02:44）**：egypt2/egypt3 都能自动进关+gameStarted+冻结+基础镜像；两关都因 `introSkipped=false`（无 IntroNarrative，画面本来干净）被验收误判 → 检查改为只看可见状态；egypt2 `(2,2)` 初始有墓碑不可种 → 验收自动选第一个可种格，run2 在 egypt2 种 `(2,3)`、egypt3 种 `(2,2)`。**关卡 run2（02:45）= L1 13/13 PASS、L2 13/13 PASS（61.6s）**。
- **平台联调（02:53，pvz2-platform 用 02:42 版 coop.js 69,361 B）**：9a–9f 全过（HUD 昵称、向日葵/僵尸镜像、意图→豌豆、阳光同步、CDP offline 重连收 converged [1,2]、`ended=win` + `#pvz2-ended-overlay` 可见 + "胜利" + `#pvz2-return-lobby` 移入 overlay 且可点返回房间）；但平台断言 `consoleErrors` 为空时抓到 4 条：`imp('Levels.ts')` 被拼成 `Levels.ts.ts` 触发 CORS/ERR_FAILED（`imp()` 自带 `.ts`）→ 已修为 `System.has('chunks:///_virtual/Levels.ts')` 守卫下 `imp('Levels')`，并在三个 dev 验收脚本新增 `no console errors` 断言；同时用探针确认 `shouldMaterial()` 修掉客机僵尸绿色。
- **最终版 `coop.js`：70,149 B，sha256 `14922c1706f7205e092854a2fba0c2dd0d540f24e259bf13ebe34e7dfef1cdff`**（在平台已验的 70,026 B/`7b6e1015…` 上仅新增 `state().peerLeftCount` 字段；`peer-left` 观察到即 +1，用于可靠断言 host 刷新时 guest 确实收到 `peer-left`）。
- **最终三套验收（03:00–03:01 串行复跑，最终 `coop.js`）全部 PASS**：
  - `coop-verify`：**47/47 PASS · 50.1s**（`verify-final4.log`；含 host/guest `no console errors` 断言，均为 0）。
  - `verify-reconnect`：**13/13 PASS · 82.5s**（`verify-reconnect-final2.log`；guest 刷新 25.8s、host 刷新 25.8s、`peerLeftCount=1`、`adoptedEpoch=1`、`resyncError=null`、无 console/page error）。
  - `verify-levels`：**L1(egypt2) 14/14 PASS、L2(egypt3) 14/14 PASS · 60.2s**（`verify-levels-final2.log`；每关含 `no console errors`；egypt2 在 `(2,3)`、egypt3 在 `(2,2)` 种向日葵并完成镜像/阳光/僵尸全链路）。
  - 三份 JSON：`coop-verify-result.json`（`ok:true, passed:47, failed:0`）、`coop-reconnect-result.json`（`ok:true, passed:13, failed:0`）、`coop-levels-result.json`（`levels[].ok:true`）；截图 `shots/{host-clean,guest-clean,host,guest,host-ended,guest-ended,reconnect-host,reconnect-guest,level1-host,level1-guest,level2-host,level2-guest}.png`。
  - 注：`probe-guest-zombie.mjs` 是一次性探针（验证 `shouldMaterial()` 修复客机僵尸绿色、`db.color`/`hypnotized` 等 dump），可删。

## 10. 第三轮（用户真实反馈 4 项：默认中文 / 客机重启跟随 / 自由选关 / 光标同步）

### 10.1 默认中文
- `MultiLanguage.currentLanguage` 默认虽为 1，但存档 `Language=0` 会在 `splashScene.onLoad` 与 `SettingWindow.readSettings` 中覆盖为 0（`SettingWindow` 的 `isWhiteList` 本身恒为 true，不是障碍）。
- 实现：`coop.js` 在游戏 bundle 注册后立即 `forceChinese()`，`loadModules()` 后再 `forceChinese(true)` 调 `Setting.saveSettings()` 把 `Language: 1` 写进 localStorage；`sceneWatcherTick` 每 250ms 兜底一次（发现 `currentLanguage !== 1` 就改回 1 并重存），`hostStartCycle` 前也会强制。因此首次进入 mainScene 之后、世界地图 / 关卡 / 暂停 / 结算均中文；重开页面时 splash 直接读 `Language=1`，中文从加载起生效。`SettingWindow.switchLanguage` 仍可用，但会被 watcher 拉回 1（默认中文并保持；需要多语言可另开用户开关）。
- 验证（`coop-verify` 2 项 + 截图）：host/guest 均 `MultiLanguage.currentLanguage===1`、`levelNameLabel`="神秘埃及 - 第 1 天"（海盗/遗落古城关卡同理："遗落古城 - 第 5 天"）、`levelDescription`="New Player的神秘埃及之旅！"、暂停菜单 `pauseScreen.tooltips`：标题"游戏暂停"、继续"继续游戏"、重新开始"重新开始"、退出"退出游戏"、确认"重来/重新开始？"；`MultiLanguage.getStringByPropsWithoutTricks('GamePaused','Title')`="游戏暂停"；截图 `host-cursor.png`/`guest-cursor.png` 中 "种植!" 亦为中文。

### 10.2 客机重启 & host 重启跟随
- 根因：原生 `PauseScreen.restart()` 在 `LevelPlay.gaming` 时打开 `RestartWindow` 确认框，确认按钮（`restartSure`）只设 `UIInGame.restartNextTick=true`，客机冻结后本地 `UIInGame.update` 不消费或只重开本地局；不会通知 host。
- 实现：
  - `installPauseRestartPatch()` 在 **guest** 上包装 `PauseScreen.prototype.restartSure`：`this.RestartWindow.active=false` + `sendIntent('restart', {})`（不执行原逻辑）；`restart()` 原样执行（打开确认窗/或直接进 `restartSure` 被拦截）。真实按钮事件是 `this.restartSure` 动态分发，patch 原型即可覆盖。
  - host `handleIntent` 的 `restart`（允许在 `gameStarted` 前/结算后）：`hostRestart()` → 置 `awaitingNewLc`、停快照、`ui.restartNextTick = true` → 原生 `UIInGame.update → UIInGame.restart() → KeyListener.restartRelease() → goToLevel(thisLevelsID, nextLevelsID, true, true)` 重进 `inGameScene`；看门狗 6s 未产生新 `LevelPlay` 时回退直接 `restartRelease()+goToLevel`。
  - **多关卡实例**：新增 250ms `sceneWatcherTick()`：host 发现 `lc() !== hostLastLc` → `waitChooserReady()` → `hostStartCycle(false,false)`（新 `ts` `start` ×3 + 选卡 + `letsRock` + 等 `gameStarted` + `clearGameplayOverlays` + 恢复快照）；guest 发现 `lc() !== guestLastLc` → `guestOnNewLevelInstance()`（`frozen=false`、清零镜像/快照/ended、`waitChooserReady()`、按 pendingStart 调 `tryGuestStart()`）。
  - guest 收到**新 `ts` 的 `start`**（host 重启/选关/刷新）：`guestBeginTransition(m)` → 保持冻结画面、`ui.gotoNextLevel(target)`（失败回退 `restartRelease()+goToLevel([target],[],false,false)`）→ 新关卡实例经 watcher 进入 chooser → 跟随新 start 选卡/letsRock/冻结/镜像；`adoptedEpoch++`。同 `ts` 重发仅当 resync 忽略。`state.ended` 下 `sendIntent` 只放行 `restart`/`switchLevel`（其余仍返回 0）。
  - HUD 新增 `#coop-restart-btn`「重启本关」：host 直接 `hostRestart()`，guest 发 `restart` 意图。
- 验证（`coop-verify`）：胜利后 host 点 HUD 重启 → 双方新 `ts`、guest 覆盖层隐藏、`ended=null`、镜像清空、阳光 50/50、host gamedTime 继续推进；guest 走 `pauseMenu()→pauseScreen.restart()→RestartWindow.active=true→restartSure()` → host `intents` 收到 `{kind:'restart'}`、`restartCount++`、双方重新 `gameStarted/frozen`、阳光 50/50、镜像清空，随后 host 种向日葵客机再次镜像。重启一轮实测 ~19.5s（含两次 `inGameScene` 加载 + `letsRock→gameStart` 排程）。

### 10.3 自由选关
- 数据：`fetch('./levels-catalog.json')`（包根，格式 `{worlds:[{id,name,days:[...]}]}`；平台已生成 13 世界/499 天），失败回退内置 `egypt1-3`（并提示 warning）；`level` 数值参数改为 `fetch('./levels.json')` 按 `id`/索引找 `name`（平台已扩为 15 条），字符串直接当 levelId；都失败回退 `egypt1-3`。dev：`serve-dev.mjs` 新增 `/levels.json`、`/levels-catalog.json` 路由（优先 `adapters/pvz2-gardendless/web/*`，catalog 缺失时用 `dev/levels-catalog.json` 13 世界）。
- UI：HUD `#coop-level-btn`「选关」→ `#coop-level-panel`（13 世界按 `WORLD_NAMES` 中文名分组、按天渲染 `.coop-level-day[data-level="pirate1"]` 按钮、当前关高亮、`#coop-level-close` 关闭、点背景关闭）；host 点击直接 `hostSwitchLevel(id)`，guest 点击发 `{kind:'switchLevel', levelId}`；host 校验 `isValidLevelId`（世界在目录中且天数存在）。
- 切换：host `hostSwitchLevel` → 置 `pendingLevelId`/`awaitingNewLc` → 原生 `ui.gotoNextLevel(levelId)`（回退 `restartRelease()+goToLevel([id],[],false,false)`）→ watcher 走新关卡 `hostStartCycle`（新 `ts`、新 `levelId`）→ guest 走 `guestBeginTransition` → 双方进入新关卡（`co.levelId`、`state().currentLevelId` 同步更新）。host 侧 `LevelJsonAssets.cp` 已含全部世界数据，pirate1/lostcity5 均直接加载成功。
- **无选卡关卡支持**（实测发现 lostcity5 是传送带关卡：`LevelPlay.chooseCardMode === false`、`Cards.maxSlotCount=0`、`Cards.laid=false`、开局即自动 `judgeReadySetPlant`）：`waitChooserReady` 增加 `chooseCardMode()===false` 分支（intro/目标面板结束后即就绪）；`startHostSession`/`tryGuestStart` 在无选卡时不选卡、`start.cards=[]`、`start.noChooser=true`，仅等待游戏自动 `gameStarted`。`lostcity5` 的向日葵验证用 `LnC.SpawnPlantByType('sunflower', false, true, false)`（游戏生成接口）。
- 验证（`coop-verify`）：面板 13 世界/385 个日按钮（dev 目录）；guest 点 `pirate1` → 双方 `currentLevelId=pirate1`、`gameStarted`、guest frozen、host 种卡牌向日葵 (2,2) 客机镜像、阳光 250/250；host 点 `lostcity5` → 双方进入（~10.6s，比带选卡关卡快）`gameStarted/frozen`、host 向日葵直接生成 (2,2) 客机镜像、host 刷 basic 僵尸（id 为自然/生成）客机镜像；截图 `host-pirate1.png`/`guest-pirate1.png`/`host-lostcity5.png`/`guest-lostcity5.png`。另 `verify-round3.mjs` 独立复测 19/19 PASS（115.1s）。
- 已知缺口：传送带关卡（`conveyor`）的传送带槽位/卡池状态未进快照（`cards[]` 为空），由客机本地 `Cards` 自行推进，与 host 可能不同步；`lostcity5` 初始场上僵尸由快照镜像正常（实测 `RTID(lostcity@ZombieTypes)` 与自然生成的 basic 均镜像成功）。

### 10.4 双向光标同步
- 帧：`{t:'cursor', x, y, vis, name}`，`x/y` 为 canvas `getBoundingClientRect()` 归一化坐标（0..1，保留 3 位），`name` 为发送者昵称；监听 window `pointermove`/`mousemove`（capture），30Hz 节流（33ms，尾帧补发），指针离开 canvas 或 `mouseleave`/`blur` 时发 `vis:false`；本地真实鼠标不绘制，仅显示对端。
- DOM：`#coop-cursor-layer`（fixed inset0，`pointer-events:none`，z-index 99992）；`#coop-remote-cursor`（fixed，内含 `#coop-remote-cursor-arrow` SVG 箭头 + `#coop-remote-cursor-label` 名字标签）；host 光标色 `#4caf50`（客机页显示），guest 光标色 `#ff9800`（host 页显示）；位置 `left=x*innerWidth px`、`top=y*innerHeight px`；`vis:false` 隐藏。窗口 resize 重绘。
- API：`__coop.remoteCursor()` → `{x,y,vis,name,seat,color,updatedAt,screenX,screenY,rect}`；`state().cursor` 含 `{x,y,vis,name,seat}`。
- 验证（`coop-verify` 2 项）：host `page.mouse.move` 到 (701,350) → guest `remoteCursor()` `vis=true, x≈0.548, y≈0.486, name='Host', color='#4caf50'`，DOM `display:block`、label "Host"、arrow fill `#4caf50`、rect.left≈701；guest 移到 (320,520) → host `vis=true, x=0.25, y=0.722, name='Guest', color='#ff9800'`，label "Guest"、arrow fill `#ff9800`、rect.left≈320；截图 `host-cursor.png`/`guest-cursor.png` 可见绿色箭头+标签，且 host 真实鼠标种植等既有交互不受影响。
- 已知缺口：对端停止移动后光标停在最后位置（仅离开画布才隐藏），无“空闲自动隐藏”计时；不区分触摸/笔；光标帧无节流丢帧确认（sendFrame 在 ws 未开时丢弃，重连后下次移动重新发）。

### 10.5 新增/变更 API 与 DOM（保持旧契约）
- 帧：`{t:'cursor', ...}`（双向）；guest→host intent 新增 `kind:'restart'`、`kind:'switchLevel', levelId`；`start` 新增 `noChooser?`，`levelId` 随选关变化、新 `ts` 代表新 session。
- `window.__coop` 新增：`remoteCursor()`、`switchLevel(levelId)`（host 直接切 / guest 发意图）、`restartLevel()`；`state()` 新增 `currentLevelId/awaitingNewLc/restartCount/switchCount/transitionError/lang/peerLeftCount/cursor`；旧字段/方法全部保留（`#pvz2-return-lobby`、`#coop-hud`、`#pvz2-ended-overlay`、`#pvz2-reenter`、`sendIntent('select'|'cell'|'collectSun'|'mower')` 等不变）。
- DOM 新增：`#coop-restart-btn`（右下 bottom:78px）、`#coop-level-btn`（bottom:102px）、`#coop-level-panel`（`display:none/flex`，内含 `#coop-level-title`、`#coop-level-note`、`#coop-level-close`、`#coop-level-worlds` 与 `.coop-level-day` 按钮，`pointer-events:auto`）、`#coop-cursor-layer`（none）、`#coop-remote-cursor`/`#coop-remote-cursor-arrow`/`#coop-remote-cursor-label`（none）。`#coop-hud` 仍 `top:54px;pointer-events:none`；这些按钮不会遮挡草坪点击（位置在右侧底部，原有真实鼠标测试全部仍 PASS）。
- 新增 dev 文件：`dev/verify-round3.mjs`（独立第三轮验收：19 项）、`dev/levels-catalog.json`（dev 用 13 世界目录）、`dev/probe-lostcity.mjs`（lostcity5 无选卡/传送带探针，可删）、`dev/probe-guest-zombie.mjs`（可删）。

### 10.6 第三轮实测记录
- `coop-verify`（**62/62 PASS · 131.4s**，`verify-r3-full1.log`）：原 47 项全部保留 + 中文 2 项 + 光标 2 项 + 重启/选关/传送带关卡 11 项；含 `no page errors`、`no console errors`；最终 `coop-verify-result.json`（`ok:true, passed:62, failed:0`）。
- `verify-round3` 独立脚本 run2：**19/19 PASS · 115.1s**（`verify-r3-round3.log`、`coop-round3-result.json`）。
- 回归（最终 `coop.js` 上重跑，`r3-suite-summary.log` 全 EXIT=0）：`verify-reconnect` **13/13 PASS · 91.1s**（`verify-r3-reconnect.log`；host 刷新走 guest 原生重进同关 + 新 start，`adoptedEpoch=1 && ready && frozen && scene==='inGameScene'`；guest 刷 25.8s/host 刷 26.0s）；`verify-levels` **L1(egypt2) 14/14 + L2(egypt3) 14/14 PASS · 63.5s**（`verify-r3-levels.log`）；`verify-round3` **19/19 PASS · 113.9s**（`verify-r3-round3.log`）。
- **最终 `coop.js`：102,591 B，sha256 `2b66d151986f4f53be7af3dcf6c288076ab743c9764cbd74e05fea43f98ee8d7`**（仓库/私有包/overlay5 三处哈希一致）。
- **平台最终复验（09:20，`--port 19653`，用 102,591 B / `2b66d151…` 版）PASS**：`provision --sync` fileCount 8341 / bytes 520,596,564 / levelsCatalog 13 世界 499 天；9a–9f 全过（15 张关卡卡中文 title；8b catalog；assets 738/738；9e 快照 72→123、镜像收敛 [1,2]；9f 结算呈现），新增 9a2 非阻塞 round-3 探测通过：`state().lang=1`、`currentLevelId=egypt1`、`awaitingNewLc=false`、`restartCount=0/switchCount=0`，`#coop-restart-btn`/`#coop-level-btn` pointer-events auto，`#coop-level-panel` 打开后 `display:flex` 且 499 个 `.coop-level-day`（含 egypt1/pirate1/lostcity5），`#coop-cursor-layer`/`#coop-remote-cursor` pointer-events none，`remoteCursor/switchLevel/restartLevel` 均为函数，`#coop-hud` 仍 pointer-events none；`errors=[]`、`consoleErrors=[]`、`badResponses=[]`（仅断线窗口 4 条音频错误归 `checks.reconnect.offlineConsoleErrors`）。`overlay5/` + `pvz2-overlay.zip`（37 文件 / 560,631 B；zip 222,464 B）已重建，`build-package-zip.mjs --check-only` 通过，私有包 zip 未打（按约定）；`REPORT-INTEGRATION-IMPL.md` 已同步最终版。

## 11. 第四轮（完整联机体验：主菜单/世界地图/选卡/对战/结算/商店 + 房间存档 + 掉线检测/自动修正）

> 本轮改变了默认启动流程：**两端都不再自动 GoToWorldmap/goToLevel**，而是停在主菜单 `mainScene`，由 host 原生游玩、guest 串行跟随。旧的 round-1..3 自动进关验收脚本（`coop-verify.mjs`/`verify-round3.mjs`/`verify-reconnect.mjs`/`verify-levels.mjs`）针对旧的自动进关流程，已被**`dev/verify-round4.mjs`**（新主验收，31+ 项）取代（保留于仓库作历史参考，不再适用于当前 `coop.js`）。

### 11.1 启动与场景级同步
- 启动：两端加载 bundle → 安装 patch → **停在主菜单**；host 等房间存档 2.5s（有则应用并重载主菜单，无则生成 coop 自由档并保存）；guest 应用房间存档；`state.phase='menu'`、`ready=true`。`gameStarted` 仅在真正进入关卡且开局后为 true。
- host 场景广播 `{t:'scene', seq, scene, ts, hostName, currentWM, levelId, levelEpoch, choosing, phase, startTs, gameStarted, tab, award}`：`sceneWatcherTick`（250ms）检测 host 场景/世界地图 `currentWM`/商店页签/关卡实例 `levelEpoch` 变化并广播（变化即发 + 至少每 700ms 重发；世界地图 `currentWM` 仍为 null 时不发，避免过渡帧把 guest 带去选世界页）。`hostMaybeNewLevel()` 在 watcher 与 `computeHostSceneInfo()` 中都先执行，保证新 `LevelPlay` 一出现就递增 `levelEpoch`，scene 帧不会泄漏旧 epoch（修复 guest 连续两次进同一关）。
- guest 串行跟随 `guestApplyHostScene(info)`（全局 `sceneState.applying` 锁 + `screenColorTweening` 等待/重试）：
  - `mainScene`：`KeyListener.GoToMain()`（仅在 guest 自身 splash→main 启动完成后才接受跟随，`mainMenuReady` 守卫避免打断 splash 加载）。
  - `worldMapScene`：`GoToWorldmap()` → 等 `LevelJsonAssets.cp` → 等世界地图自身进入 tween 结束 → 目标世界与当前不同则 `worldMapScene.component.switchWM(want)`（等 `isBusy` 结束、清 pointer 标记、按 1.2s 重试，最多 35 次）；进入时只调用与当前不同的 switchWM。
  - `storeScene`：`GoToStore()`；页签不同则 `switchToPlants/Upgrades/Coin/Gem/Zen/Costume`。
  - `awardScene`：同步 `AwardScene.ForceNextLevel/ForceToWorldMap`（类静态 + 组件实例）后 `GoToAward()`。
  - `inGameScene`：同 `levelEpoch` 已在该实例则跳过；当前也在 inGame 则 `ui.gotoNextLevel(levelId)`；从 main/store/award/worldMap 进入则先 `GoToWorldmap()` 等 `cp` 再 `KeyListener.goToLevel([levelId],[],false,false)`；之后 watcher 的 `guestOnNewLevelInstance` 重置实例状态并等选卡。
  - 离开 inGame 时清除 guest 的对局状态（`guestGameStarted/guestLastLc/pendingStart/...`），下一次 start 按新会话处理（修复 award→下一关时误走 transition 卡住）。
- **guest 菜单点击转发**：窗口 capture 阶段拦截 `mousedown/mouseup/mousemove/click/dblclick/contextmenu`（仅事件目标为 `#GameCanvas` 且 `guestForwardClicks()` 为真：非 inGame、或 inGame 未 gameStarted / paused / 暂停屏打开），`preventDefault + stopImmediatePropagation` 阻止本地游戏处理，发 `{t:'intent', seq, kind:'click', type:'down'|'up'|'move', fx, fy}`（canvas 归一化坐标；move 仅按住时 33ms 节流）；host `hostHandleClickIntent` 按自己 canvas rect 换算 client 坐标，向 `#GameCanvas` 派发合成 `MouseEvent`（mousedown 前补 mousemove；down/up 之间由 guest 自然间隔）。实测 guest 真实鼠标点主菜单 Play 按钮 → host 进入世界地图；guest 点商店 Upgrades 页签 → host 切换页签 → guest 跟随页签。对局中仍走原有 `select/cell/collectSun/mower` 意图（不拦截）。
- **选卡阶段（原生 UI 镜像）**：host 不再自动选卡/自动 letsRock——进入关卡后等 `waitChooserReady()`（等 `levelNameString` 已解析、跳过 Dave 旁白/目标面板、选卡槽就绪），发 `start{choosing:true, cards:[]}` 新 `ts` 并开始快照（`phase:'choosing', chosen:[...], chooser:{max,laid,picked,avail}`）。host 用原生选卡 UI 选卡/开始；guest 收到快照后 `mirrorGuestChosenCards()`（`spliceAllCards` + `addCardByPlantTypeFromSeedbank`，`ensureCardSlots()` 修复引擎 `Cards.start()/laySlots()` 竞态导致的槽位缺失），当快照 `started=true` 时 `guestFinalizeStart()` 以同样卡组调用 `letsRock()`、等自身 `gameStarted` 后立即冻结。无选卡关卡（`chooseCardMode=false`，如 lostcity5 传送带）走 `noChooser:true, cards:[]`，双方等游戏自动 `gameStarted` 后冻结。实测 egypt1（自由档解锁 11 张可选卡，6 槽）host 选 6 张，guest 逐张实时镜像（每次 320ms 间隔内完成），Let's Rock 后 guest 约 4s 跟随冻结。

### 11.2 房间存档（host 权威，房间为单位）
- 协议（与平台 `server/pvz2-match.mjs` 一致；dev `relay.mjs` 已实现同语义模拟：`rooms.set(key).save`，host-only、JSON 规范化、200KB 上限、`rev=旧+1`、两席广播、新 attach 立即补发）：
  - host → relay：`{t:'save', data, rev}`（仅 host；不转发给 guest）。
  - relay → host+guest：`{type:'room-save', data, rev}`（无 `t` 控制帧；host 当 ack，guest 应用；attach 时若有存档立即补发）。
  - relay → 发送者：`{type:'save-error', error:'host-only'|'save-invalid'|'save-too-large'|'persist-failed'}`。
- 存档 blob 形状：`{v:1, room, game:'pvz2-gardendless', hostName, pp:<localStorage["PvZ2_PlayerProperties"] JSON 字符串>, settings:{Language:1, PlayerIndex:0}, free:true, savedAt}`（host 自带 `pp` 全量玩家档 = 全部进度/金币/钻石/关卡/商店购买/世界地图状态）。大小 ~17-24KB（<200KB）。
- host：`AllPlayerProperties.savePP` 包装（非 `_applyingRoomSave` 时 `scheduleHostSave('savePP')`，300ms 防抖）＋ 250ms `hostSavePollTick`（仅当无 pending timer 时才能重新 arm——修复了“每 250ms poll 重设 300ms debounce 导致永不 flush”的 bug）＋ 关键触发（开局、离开关卡、peer-joined、页面 pagehide/beforeunload 同步 flush）；`flushHostSave` 只需 WS 打开（不要求 paired，单 host 也能落盘）；ack 2.6s 超时重试 ×3，`save-error` 重试；`saveState.bootPhase` 期间（启动决定读档/建档前）禁止任何 savePP 触发的保存（否则主菜单启动时的 savePP 会把默认档写成房间档）。
- 新房间首次进入（无 room-save）：`patchFreeSaveData()` 生成**联机自由档**：`forceLevel=''`、全部 features/tutorial=true、`worldProps[0..27]` unlocked+viewed、`currentWM=1`（Play 直接进埃及地图）、`worldChooserPos=0`、catalog 中全部关卡 `progress=max(cur,3)`（解锁+可购买需关卡进度的商品）、tutorial1..4 progress=3、coin≥20000、gem≥300、ticket≥10、worldkey≥5；`GoToMain()` 重载主菜单后保存并广播。已存在 room-save 时：写回 localStorage + `getPlayer(0,false)` + 重载主菜单（让 mainScene.start 的 features/forceLevel 逻辑读新档）。
- guest：`savePP` 包装为**禁止本地持久化**（`_applyingRoomSave` 时放行以让 `getPlayer` 刷新内存），localStorage 只由收到的 room-save 写入；收到 rev 更大的 room-save → 写 localStorage（若变化）+ 更新 settings(PlayerIndex=0,Language=1) + `getPlayer(0,false)` + `refreshSaveUi()`（就地刷新 CoinCount/GemCount/TicketCount 组件与商店已购商品 soldout，**不重载当前场景**，避免与场景跟随/switchWM 竞态）；rev 幂等（≤appliedRev 忽略）。
- 持久化验证：host 刷新（`page.reload`）→ 同房间 attach 收到 relay 的 room-save → 金币/钻石/已购植物/rev 恢复，guest 跟随回到主菜单并保持配对；guest 刷新 → 同 room-save 恢复；新房间 → 独立新档（coin 20000/gem 300/未购、rev 从 1 开始）。冷却/重启 relay 由平台 registry 持久化（`rooms.json` `blobs[roomKey]['pvz2-gardendless']`）。

### 11.3 心跳 / 状态条 / 掉线检测 / 自动暂停 / resync
- 心跳：`{t:'ping', ts}` 每 1s（双端），对端回 `{t:'pong', ts}`；收到任何数据帧/控制帧都 `notePeerMessage()` 更新 `lastPeerAt`；`rttMs` 用 pong 滑动平均。
- 状态机 `connectionStatusNow()`：ws 非 open → `reconnecting`；未 paired → `waiting`；paired 且 `lastPeerAt` 年龄 >2.2s → `unstable`；>4.5s → `offline`；否则 `ok`。`updateConnectionState()`（250ms）驱动 UI：
  - HUD `#coop-status`（`#coop-hud` 首行加粗）：绿 `联机正常 · 队友:Guest · 12ms` / 黄 `网络不稳定…` / 红 `队友已离线，已暂停等待重连…（Ns）` 或 `主机已离线，正在重连…（Ns）` / `等待队友加入…` / `连接断开，正在重连…`。
  - 覆盖层 `#coop-offline-overlay`（全屏 pointer-events:none，内卡片 auto）：`#coop-offline-title`、`#coop-offline-sub`（含等待秒数）、`#coop-wait-cancel`（host 等待时可“取消等待，继续单人”，置 `ignorePeerPause` 继续模拟）、`#coop-offline-back`「返回房间」；`#coop-toast` 顶部提示（“检测到状态偏差，正在同步修正…” / “同步已修正 (#N)”）。
- **guest 掉线时 host 暂停**：host `setHostPaused(true)` 置 `co._hostPaused`，`Character.prototype.update` 与 `levelController.prototype.update` 守卫 `if (w._hostPaused) return;`（渲染/UI/输入照常，`gamedTime`/波次/角色全部冻结）；同时停止发快照；显示 host-wait 覆盖层与秒数。恢复：`peer-joined` 或 状态回到 ok → `setHostPaused(false)`、隐藏覆盖层、发 `resync`、`hostTickSnapshot(true)`；若用户点了取消等待则保持单人运行直到 peer 回来。
- **host 掉线时 guest 等待**：`peer-left`/离线 → guest-wait 覆盖层 + 红状态；WS 自动重连（800ms→4s 退避）；`session-closed` → `room-closed` 覆盖层（“房间已关闭或主机已离开”+返回房间）。新 host 连上（peer-joined/hello/scene）→ guest 隐藏覆盖层、跟随新 host 场景（主菜单/读档），并发送 `{t:'resync-req', reason}`。
- **resync 协议**：host `sendResync(reason)` → `{t:'resync', epoch, reason, scene, start, levelId, levelEpoch, saveRev, snapshot, choosing, hostEnded}` + 立即一帧 snapshot；触发时机：guest `hello`、`resync-req`、intent `resync`、host 从 offline 恢复（peer-recovered）。guest `guestApplyResync`：记录 epoch/reason、若在关卡且 frozen 且同 levelEpoch → `clearMirrors()` 后以全量快照重建（不重建则先存 pendingSnapshot 待进入），显示 toast“同步已修正 (#n)”，`resync.guestCount++`。
- **guest 防偏差看门狗**：watcher 每 250ms 在冻结且 `guestGameStarted` 时 `guestCheckMirrorIntegrity()`：把最近快照的 plants/zombies/suns/projectiles 与本地 mirror map 对照——缺条目/被移除/条目节点已销毁(`!node.isValid`)/hp 差 >25/快照中不存在的旧条目 → 发 `{t:'intent', kind:'resync', reason:'integrity:...'}`（1.5s 节流）；host 收到后 `sendResync('guest-intent:...')` 并 `resync.hostCount++`。实测：guest 销毁一株镜像向日葵节点后 1 个看门狗周期内检测并重建，双方 resync 计数递增，toast 显示“同步已修正”。
- 健壮性：WS 单帧 >400KB 忽略；JSON 解析失败/非对象忽略；未知 `t`/未知控制帧忽略；intent 严格递增 seq 去重 + 限频 90/s + 参数范围校验（cell 0..4/0..8、index -5..9、click 归一化坐标 clamp）；所有消息/hook 处理 try/catch，例外只记 `warnings` + console.warn；`visibilitychange` 隐藏时发 cursor vis:false + 清 pending，恢复时立即 ping 并在长时间无 peer 消息时发 resync-req；`pagehide/beforeunload` 同步 flush host 存档。

### 11.4 同步质量（本轮新增，仍存在的缺口见 §11.5）
- 快照新增/增强：`levelId, levelEpoch, phase('choosing'|'playing'), chosen[], chooser{max,laid,picked,avail}, prog(=levelProgressPercentage), hash(FNV-1a of level/phase/sun/pf/wave/gt/植物/僵尸/阳光/投射物), plants[].animT, zombies[].animT/eat`；`cards[]` 保留（类型/费用/剩余CD/affordable/selectable）。
- 客机：`applySnapshot` 忽略跨关卡/跨 epoch 与重复/乱序快照；`levelProgressPercentage` 回写进度条；`applyAnimEx` 以 dragonBones `gotoAndPlayByTime(name, time, 1e9)` 对齐进度（偏差 >0.22s 才跳，避免抖动）；植物动画恢复回放（含 Shoot/Food；`PrjFunctions.shootOnePea` 的 guest dummy-shot 守护 + 冻结 `Character.update` 阻止本地射击/生长逻辑副作用）；僵尸 `shouldColor` / `shouldMaterial` / 护甲 health / `reversed/hypnotized` / 颜色（远离屏幕 alpha 0，草坪内白/催眠绿）；`smoothProjectileMirrors()` 升级为 60Hz 位置平滑（投射物 45%、僵尸 22%+judge 每 180ms 一次、阳光 25%；超过 160px 直接吸附；节点失效时跳过）；`reconcileMowers` 保留。
- 选卡/卡槽同步：`chosen[]` 与 `chooser` 进快照；`ensureCardSlots()` 保证 6/4 槽 UI；guest 选卡面板随 host 选卡逐张镜像、`GameStartable` 状态一致。
- 结算/奖励/商店/主菜单同步：win → `ended` + 覆盖层；host 进入 award → guest 跟随并清覆盖层；award continue（ForceNextLevel egypt2）→ 双方进入 egypt2 选卡；host 离开关卡回世界地图/主菜单/商店 → guest 跟随；商店页签同步（`__coopTab`，guest 点击转发）；购买 → savePP → room-save → guest 就地刷新货币/已购状态。

### 11.5 已知缺口（如实列出，未完成/仅部分支持）
- **传送带关卡卡池/槽位未同步**：`lostcity5` 等 `chooseCardMode=false` 关卡走 `noChooser` 流程，只同步 `gameStarted` 后的植物/僵尸/阳光/投射物；传送带队列与槽位仍由 guest 本地 `Conveyor`/`Cards` 自行推进，可能与 host 不同步（未把 `Conveyor.getCards()/dropCountdown` 进快照并回写）。Free save 的 `lostcity5` 未在 round-4 验收中重测（round-3 时通过；新流程只验证了 egypt1、egypt2）。
- **其它掉落物**：只镜像阳光（`sunPool`）；金币/宝石/能量豆掉落（coin/gem/plantFood 等）未镜像/未收集。墓碑/墓碑生成（Tomb/grave）未同步（双方各自本地生成，位置可能不同）；玉米加农炮/能量豆/铲子沿用原意图；波次旗帜/关卡进度百分比 UI 仅 `prog` 进度条回写，波次文字/旗帜节点未逐项同步。
- **投射物**：仅 `PrjFunctions.shootOnePea` 路径（豌豆及同函数直线射手不同 `type` 共用）；抛物线/回旋镖（lob/boomerang 等）未镜像；未知类型 spawn 失败记 warning 后跳过（不重试）。
- **动画**：植物动画名称+进度已对齐，但 Shoot/Food 动画仍会在 guest 触发 dragonBones 帧事件（由 dummy-shot 守护返回空对象、冻结 update 挡住大部分逻辑；声音/特效可能本地播放）；僵尸死亡仍是节点直接消失（无淡出/倒地动画），受击红闪/掉头等部分表现未同步；动画对齐是“偏差>0.22s 跳转”的近似同步。
- **guest 本地逻辑窗口**：guest 在进入关卡到 `letsRock→gameStarted` 之间未冻结 `levelController.update`（需要它完成自身 gameStart 排程）；此窗口内若有本地自然出怪/初始墓碑等逻辑可能与 host 不一致（目前未观测到，但未严格消除）。
- **award/结算**：guest 不写 `gameWon/gameLost`；host `victory()` 后的奖励领取流程未自动镜像；`UIInGame` 原生 `exitNextTick` 等由 host 正常走，guest 只是跟随场景。
- **商店**：仅验证了 Plants 页签商品用 gem 购买 → 货币/已购状态/存档同步；其它页签（Upgrade/Gem/Coin/Zen/Costume）购买逻辑未逐一实测；guest 转发点击依赖合成 MouseEvent，按钮若使用 drag/长按等非 click 交互未覆盖。
- **自由选关 HUD 面板**（第三轮功能）在第四轮保留：host 在菜单/关卡内点击 `#coop-level-btn` 仍可直接切关（菜单场景经世界地图进新关）；但常规验收以“世界地图真实点击选关”为主。
- **语言**：默认中文并由 watcher 每次发现非 1 就改回 1 并重存；用户在设置里切换语言会被拉回中文（默认中文优先，未做用户语言选择持久化）。
- **引擎异步销毁竞态（已加守卫，非静默）**：快速切场景（guest 在 host 选关/结算/下一关时跟随）会让引擎自身的异步流程在场景销毁后继续访问已销毁组件：`WorldMap.showPlant()/unlock()`、`worldMapScene.switchWM()/loadWM()`（如 `setEpicButton` 读 null node）、`LevelPlay.showZombies()/readLevelJson()`（读 null `zombieDisplayer.node`）、`splashScene` 被提前打断。处理：① guest 启动期间用 `mainMenuReady` 忽略任何 scene 跟随，直到自己的 splash→mainScene 完成；② 对 `WorldMap`/`WorldMapScene`/`LevelPlay` 的相关异步原型方法加包装，**仅当错误消息匹配** `/Cannot read properties of null|undefined \(reading|is not a scene|addRef/` 时吞掉迟到 rejection 并写入 `state().warnings`（`worldmap … late rejection ignored` / `levelController.…` / `worldMapScene.…`），其他异常照常抛出；③ `refreshSaveUi` 只写 `node.isValid && activeInHierarchy` 的货币组件（曾因写已销毁 worldMap 的 CoinCount/GemCount 导致 `reading 'node'`），不做场景重载；④ guest 离开 inGame 时清理会话状态。最终 `verify-round4` 全程 `pageErrs=[]`、真实 console error 为 0（仅离线窗口音频/网络与 `[audio] load error` 归入 `noiseConsole`）。这些是引擎自身 teardown 竞态的防御，若未来出现其它未包装的异步入口仍可能触发，需按同一模式处理。
- **旧验收脚本**：round-1..3 的 4 个脚本（`coop-verify.mjs`/`verify-round3.mjs`/`verify-reconnect.mjs`/`verify-levels.mjs`）针对旧的自动进关流程，已不适用于新 `coop.js`；原文件保留在 `dev/legacy/*-round3.mjs`，原路径改为薄包装器（打印 superseded 并转跑 `verify-round4.mjs`）。

### 11.6 本轮新增协议/API/DOM
- 帧：`{t:'scene', ...}`、`{t:'scene-ack', ...}`、`{t:'resync', ...}`、`{t:'resync-req', reason}`、`{t:'ping'|'pong', ts}`；intent 新增 `kind:'click'`（`type:'down'|'up'|'move', fx, fy`）与 `kind:'resync'`；`start` 新增 `choosing/noChooser`；snapshot 新增 `levelId/levelEpoch/phase/chosen/chooser/prog/hash/animT/eat`。控制帧新增 `room-save` / `save-error`（服务端→页面）。
- `window.__coop` 新增/扩展：`state()` 增加 `choosing/chosenCards/chooser/conn{status,rttMs,lastPeerAgeMs,peerName,hostPaused,ignorePeerPause,overlay,pings,pongs}/hostPaused/save{rev,ackRev,appliedRev,pending,dirty,error,bytes,revisions,lastSavedAt,lastAckAt}/sceneSync{hostSeq,appliedSeq,hostScene,hostLevelId,hostWorldWM,hostLevelEpoch,guestLevelEpoch,applying,failCount,lastError}/resync{count,hostCount,guestCount,reqCount,epoch,lastReason}/hash/guestReadyAt/peerLeftAt`；`hostPaused` 顶层字段。`co.send({t:'save'...})` 等调试仍可用。`switchLevel/restartLevel/remoteCursor` 保留。
- DOM 新增：`#coop-status`（HUD 内状态行）、`#coop-offline-overlay`（含 `#coop-offline-title`、`#coop-offline-sub`、`#coop-wait-cancel`、`#coop-offline-back`）、`#coop-toast`。原有 `#coop-hud`(pointer-events none, top:54px)、`#pvz2-return-lobby`、`#pvz2-ended-overlay`、`#pvz2-reenter`、`#coop-restart-btn`、`#coop-level-btn`、`#coop-level-panel`、光标层全部保留。
- dev 变更：`dev/relay.mjs` 增加房间存档模拟（内存，host-only/规范化/200KB/rev 递增/广播/attach 补发/save-error）；`dev/verify-round4.mjs` 新主验收；`dev/probe-r4.mjs` 为排查用探针。

### 11.7 实测记录
- **最终 `coop.js`：183,853 B，sha256 `89c52ecd9656b890e55d251666cc56a940bb94d394f6ca9d5ac59c8f8259442e`**（最终版；平台需按此版再 `provision --sync` + 适配后的 verify）。
- **`dev/verify-round4.mjs` 最终结果：RESULT PASS · 36/36 checks · 149.6s**（`verify-r4-final.log`）（`dev/verify-r4-final.log`、`dev/coop-round4-result.json`）：主菜单启动（两页停在 mainScene、ready、paired、自由档 room-save 创建/应用、货币/解锁字段校验、HUD 绿色状态条+rtt、guest savePP 抑制）；guest 真实鼠标点 Play 转发 host → 世界地图 → 埃及 WM=1 双端同步；host 真实点 egypt1 节点 → 双端 inGame/选卡；选卡阶段 guest 逐张镜像 6 张卡并与 host 一致；host Let's Rock → host/guest gameStarted、guest frozen、gamedTime 冻结；种植（向日葵/豌豆）镜像、僵尸镜像+可见、僵尸位置平滑采样、投射物镜像、guest select+cell 意图→坚果→镜像、阳光生成→guest 镜像→guest collect 意图→host +50→guest 同步；快照质量（phase/levelEpoch/prog/hash/cards/animT、guest seq/snapshots）；中文（lang=1、暂停菜单"游戏暂停/继续游戏/重新开始"）；双向光标；host victory → guest 覆盖层；host 去 awardScene → guest 跟随并清覆盖层；award continue ForceNextLevel=egypt2 → 双端 egypt2 选卡；离开关卡回世界地图；host 进商店 → guest 跟随；host 购买 iceweed（gem 300→280）→ save rev++ → guest 应用并刷新（货币一致）；guest 真实点击商店 Upgrades 页签 → host 切换 → guest 跟随；host 刷新 → room-save 恢复（rev/coins/plant）且 guest 回主菜单保持配对；guest 刷新 → room-save 重发并恢复；新房间 → 新档（coin 20000/gem 300/未购/rev 1）；重载后再入 egypt1 并开局；CDP guest 离线 → host 检测离线/覆盖层/gamedTime 暂停；guest 恢复 → host 自动解暂停/恢复模拟/resync；CDP host 离线 → guest 离线覆盖层；host 恢复 → guest 重连/清覆盖层/resync；注入客机镜像节点销毁 → 看门狗检测 → resync 请求 → host 全量重发 → 镜像恢复、双方 resync 计数 +1；坏帧/非法意图忽略不崩；全程 `pageErrs=[]`、真实 console error 0（仅离线网络/音频 `[audio] load error` 等登记为 noiseConsole）。
- **平台联调（11:04，平台已自行适配新默认流程并用 10:59 版 coop.js `179,265 B / b9f7cb57…` 复验）PASS**：主菜单 → host 真实点 Play → 世界地图 → Egypt1 节点 → 原生选卡（6 张）→ Let's Rock → 双端 gameStarted/guest frozen；9b/9c 向日葵 netId6、豌豆 netId7、僵尸 netId8 镜像；CDP offline 重连收敛 [6,7]；9f 结算；返回房间；8c 房间存档：`rooms.json` `blobs[roomKey]['pvz2-gardendless']` 得 `{rev:1, data:{v:1,game,free,hostName,room,pp(23KB)}}`，两端收到 `room-save`；9a2 探测新 DOM/`state().conn/save/sceneSync/resync/chooser`。平台还修复了其共享 WebSocketServer `maxPayload` 8KB→512KB（24KB save 帧会被 close(1009)；我方 save ≤24KB、单帧均 <256KB）。**平台随后用最终版 183,853 B / `89c52ecd…` 复验（11:20，`--port 19653`）同样 PASS**：9a–9f/8c/8d0（guest 点击转发）/8d/8e/9a3/9d2/9e2/9g 全过；`errors=[]`、`consoleErrors=[]`、`badResponses=[]`；assets 538/538；断线窗口 2 条音频错误归 `offlineConsoleErrors`；8c registry blob rev1/23,040 B；9e2 篡改镜像 → resync 4→5 + toast“同步已修正 (#5)”；9g host reload rev 20→22、coin 20000、guest 跟随 mainScene/paired。私有包已 sync 最终版（fileCount 8341 / bytes 520,677,826 / coop `89c52ecd…`，`build-package-zip --check-only` 通过，zip 未打）；`overlay5/` 39 文件 711,684 B、`pvz2-overlay.zip` 262,334 B 已重建；平台 relay 对“guest 未加入时 host 单独 save”会持久化并给 host ack、guest 后续 attach 补发（`room-save-isolation.mjs` 验证房间独立）。`REPORT-INTEGRATION-IMPL.md` 已同步最终版。
- 运行：`node local/pvz2-gardendless/dev/verify-round4.mjs`（自带 relay + serve-dev + 2 个 msedge 页面，约 2.8 分钟；输出 `coop-round4-result.json`、`shots/r4-*.png`：`r4-host-store.png`/`r4-guest-store.png`/`r4-host-ingame.png`/`r4-guest-ingame.png`）。旧脚本路径现为转跑 round4 的包装器。
- 调试过程（run1→run12）：修复了 free-save 建档前 savePP 抢占房间档（`bootPhase`）、`Cards.start()/laySlots()` 槽位竞态（`ensureCardSlots`）、guest 选卡槽位缺失、`hostSavePollTick` 250ms poll 重置 300ms debounce 导致永不 flush、host 单独保存被 `paired` 拦截、save 后重载场景与跟随/switchWM 竞态（改 `refreshSaveUi` 就地刷新）、host 场景帧泄漏旧 `levelEpoch`（`hostMaybeNewLevel`）、世界地图过渡帧 WM=null 误广播、guest 离开 inGame 未清会话状态导致 award→下一关卡 transition、guest 在 splash 期间被 scene 跟随打断（`mainMenuReady`）、商店页签命中节点（`upgradeIcon.listener`）、注入节点销毁后平滑访问失效节点、以及上述引擎异步 teardown 竞态（WorldMap/worldMapScene/LevelPlay 守卫 + `refreshSaveUi` 有效性）。
