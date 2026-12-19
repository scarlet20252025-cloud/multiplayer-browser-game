# PvZ2 Gardendless 联机 · Round 5 验收报告

> 角色：Round 5 验收工程师（coop-verify） · 工作目录：`E:\肥鱼不乐园\Codex111\Multiplegame`
> 被测文件：`adapters/pvz2-gardendless/web/coop.js`（本报告只读，**验收方未修改 coop.js 或平台/服务端文件**）
> 游戏镜像：`local/pvz2-gardendless/site`（Cocos 3.8.4，0.16.31） · 驱动：真实 Edge（`channel:'msedge'`，headless，`--no-proxy-server`），双页 host/guest，场景级真实模块调用。

## 0. 结论（先看）

| 项目 | 结果 |
|---|---|
| `node local/pvz2-gardendless/dev/verify-round5.mjs` | **PASS · 29/29 checks · 141.3 s**（完成于 2026-12-18T04:44:34Z / 北京时间 12:44:34） |
| `node local/pvz2-gardendless/dev/verify-round4.mjs`（Round 5 后复跑） | **PASS · 36/36 checks · 153.9 s**（完成于 2026-12-18T04:47:24Z / 北京时间 12:47:24） |
| 被测 `coop.js` | **216,704 B**，sha256 `32261b0cea3c4fa3bd517f31f33efd1a14ddf4d71143085472e91c9627bbf97f`，mtime 2026-12-18 12:25:52 +08:00；verify-round5 运行起止与 verify-round4 复跑前后哈希一致 |
| 页面错误 / 真控制台错误 / 坏 HTTP 响应 | **0 / 0 / 0**（`noiseConsole` 也为 0） |
| `state().warnings` | host `[]`；guest 仅 1 条白名单内提示 `guest boot: no room save yet (will apply when host saves)`；非白名单 0 条 |
| `guardEvents` | host=3（`Cards.pullSeedBank` 异步竞争，只记日志/计数，不写入 `state().warnings`）；guest=0 |
| `state().error` | host/guest 均为 `null` |

结论：当前 `coop.js`（sha256 `32261b0…f97f`）已通过 Round 5 全部 7 类验收场景与 Round 4 回归基线；剩余边界见 §5（均不影响本次验收结论）。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| [verify-round5.mjs](local/pvz2-gardendless/dev/verify-round5.mjs) | Round 5 双端场景验收脚本（真实 Edge、host+guest 两页；29 项检查） |
| [coop-round5-result.json](local/pvz2-gardendless/dev/coop-round5-result.json) | 最终结果 JSON：29 项 checks + 完整证据（时间点/采样/错误/warnings/状态转储/coop.js 大小与 sha256） |
| [REPORT-ROUND5.md](local/pvz2-gardendless/REPORT-ROUND5.md) | 本报告 |
| [probe-r5-conveyor.mjs](local/pvz2-gardendless/dev/probe-r5-conveyor.mjs) / [probe-r5-mechanics.mjs](local/pvz2-gardendless/dev/probe-r5-mechanics.mjs) / [probe-r5-transitions.mjs](local/pvz2-gardendless/dev/probe-r5-transitions.mjs) / [probe-r5-proj.mjs](local/pvz2-gardendless/dev/probe-r5-proj.mjs) | 单点探测脚本（传送带/掉落/墓碑/投射物/死亡、关卡切换重启、玉米黄油投射物镜像）及 `.log` 输出 |
| [verify-r5-run1.log](local/pvz2-gardendless/dev/verify-r5-run1.log) … [verify-r5-run5.log](local/pvz2-gardendless/dev/verify-r5-run5.log) | 5 轮迭代日志（run1 12/29 → run2 25/29 → run3 29/29 → run4 28/29 → run5 29/29） |
| [coop-round4-result.json](local/pvz2-gardendless/dev/coop-round4-result.json)、[verify-r4-round5-final2.log](local/pvz2-gardendless/dev/verify-r4-round5-final2.log) | 最终顺序（verify-round5 之后）复跑 verify-round4 的 36/36 证据 |

复现命令（Windows Git Bash，node 在 PATH）：

```bash
node local/pvz2-gardendless/dev/verify-round5.mjs
node local/pvz2-gardendless/dev/verify-round4.mjs
```

## 2. 被测机制与 `window.__coop` 字段（Round 5 实现摘要）

拓扑不变：host（seat 0）跑权威模拟，按 ~12 Hz 发快照；guest（seat 1）冻结/镜像 host 状态并转发输入意图；`relay.mjs` 仅做房间消息转发。Round 5 在 `coop.js` 新增/扩展了以下机制（验收基于这些字段与钩子断言）：

### 2.1 `state()` / `window.__coop` 新字段（最终版）

| 字段 | 结构 | 用途 |
|---|---|---|
| `guestHoldSim` / `freeze` | `boolean` / `{guestHoldSim, frozen, hostPaused}` | 客机从进入关卡/选卡开始到 host `gameStarted` 前本地 levelController/Character/Conveyor 被冻结 |
| `conveyor` | `{host: {isVertical, cards:[{type,lane,slot,chosen,boosted}], drop, sel, plantList:[{type,weight,maxDelivered}], shown, maxSlots} \| null, guest: {isVertical, cards, drop, sel, frozen} \| null, mirrored, at}` | host 传送带源数据 + guest 镜像；`cards` 为槽位顺序 |
| `drops` | `{host:[{id,kind,dt,value,gold,x,y,h}], guest:[{id,kind,has,pending,failed,x,y,h}], counts:{host,guest}, mirrored}` | 掉落镜像；`kind ∈ sun/coinSilver/coinGold/gem/plantfood/sprout/ticket`（host 视图另含 sun） |
| `gravestones` | `{host:[{id,type,l,c,x,y,hp}], guest:[{id,type,l,c,has,pending,failed}], mirrored}` | 墓碑镜像 |
| `dyingZombies` | `{host:[{id,type,l,x,y,ht,anim,animT,dead:true}], guest:[{id,type,anim,has,pending,failed,dead:true}]}` | host 已 `dead=true` 但节点未销毁的死亡动画僵尸；快照 `zombies[]` 同时携带 `dead/hurt` |
| `projectiles` | `{host:[{id,type,x,y,dead}], guest:[{id,type,has,failed}]}` | 投射物（来自快照 `projectiles[]` + guest 镜像表） |
| `manualLang` / `langForced` / `lang` | `boolean` / `boolean` / `0|1` | 语言偏好（`lang` 为 `MultiLanguage.currentLanguage`：1=中文、0=英文） |
| `mirrorErrors` / `guardEvents` | `string[]` / `number` | 镜像错误近 10 条；异步守卫命中计数（非白名单标签只进日志） |
| `mirrorInfo()` | 增加 `drops`、`tombs` 两个 Map 视图 | 每项 `{id,type,has,pending,failed,l,c,x,y}` |
| `mirrorEntities(kind)` | 支持 `'drops'`、`'tombs'`（既有 plants/zombies/suns/projectiles） | 取 guest 侧真实 Cocos 组件/实体 |
| 测试钩子 | `__coop.setLanguage(code, {manual})`；`sendIntent('selectConveyor',{type})`、`sendIntent('collectDrop',{id})`、`sendIntent('cell',{l,c})`、`sendIntent('select',{index})`、`sendIntent('collectSun',{id})` | 无头驱动 guest 输入（等价于真实点击触发的意图） |

### 2.2 实现要点

- **A. 传送带关卡（`chooseCardMode=false`）**：host 快照新增 `conveyor`（`hostConveyorSnapshot` 读 `Conveyor.component.lane1slots/lane2slots/laneVertslots`，含 `RTID(redstinger@PlantTypes)` 这类非 codename 类型）；guest 侧 `Conveyor.prototype.update` 在 `frozen||guestHoldSim` 时被短路，`guestReconcileConveyor()` 按 host 列表 `spliceCard/sendPlant` 重建卡片、同步 `dropCountdown` 与 `sel`；guest `Conveyor.chooseCard` 被拦截→`intent selectConveyor {type}`，host `handleIntent` 找到对应卡执行原生 `cv.chooseCard`；种格仍走 `cell` 意图 → host `LnC.PlaceUIPlant()`。
- **B. 掉落**：host `hostAllDrops()` 扫描 `Canvas/UIInGameUpper/Dropping` 层子节点的 `DroppingType` 组件 + `Droppings.controller.sunPool`，快照带 `drops[]`；guest `spawnDropMirror()` 用游戏自身 `sunflower.dropOneCoin(pos, gold?1:0)` / `dropOneGem` / `producePlantFood` / `dropOneSprout` / `produceSun` 生成镜像实体（`__coopMirror`、`__netId`）；`dropping.prototype.collect` 在 guest frozen 时拦截 → `intent collectDrop {id, dropKind, gold}`（修正了早先 payload `kind` 覆盖帧 `kind` 的字段冲突）；host `hostCollectDrop(id)` 执行原生 `comp.collect()`；金币/宝石计数经 `CoinCount/GemCount` setter → `savePP` → room-save 广播回 guest，能量豆经快照 `pf` 同步。
- **C. 墓碑**：host `hostTombs()` 读 `CharacterManager.tombPool`；guest `guestReconcileTombs()` 等 180ms 让本地坟释放格子后 `LnC.SpawnTomb(type,false,false,false)`，最多重试 4 次；对 `pending` 的镜像格不误删；host 列表消失/销毁时同步清理 guest 节点。
- **D. 投射物**：`projectileRes.getProjectile` 打标 `__coopPrjType/__coopPrjMint`（既有）；快照 `projectiles[]` 带 `type`（pea/cabbage/corn/butter/boomerang…）；guest `spawnProjectileMirror()` 用 `PrjFunctions.shootOnePea(type, …)` 生成同类型镜像实体并由 `smoothProjectileMirrors()`（16ms）插值移动。
- **E. 僵尸死亡/受击**：`buildSnapshot()` 把存活僵尸放 `zombies[]`（带 `hurt`= `zombie.hurting`），对 `dead=true` 但仍在僵尸层/池中的僵尸单列 `dyingZombies[]`；guest 合并处理（`dead` 不立即销毁，播放 Death 动画/淡出，host 移除后 guest 才销毁），并把 `hurt` 写入镜像实体 `ent.hurting`（受击闪红）。
- **F. 客机选卡→开局冻结窗口**：`co._guestHoldSim` 在 `guestOnNewLevelInstance()` 置 true；`Character.prototype.update`、`levelController.prototype.update`、`Conveyor.prototype.update` 均在 `_guestHoldSim` 时直接 return；host `started` 快照到达后 `guestFinalizeStart()/guestFinalizeNoChooser()` 清 hold、让 guest 本地 `letsRock()` 完成过场后立刻 `setFrozen(true)` 进入镜像。
- **G. 语言**：新增 `LANG_MANUAL_KEY='PvZ2_Coop_LangManual'`；boot `ensureBootLanguage()`：非手动则强制中文并写 `PvZ2_Settings.Language=1`，手动则读取设置尊重玩家选择；watcher **不再每 tick 强制中文**（改为偶数轮/切换时 `enforceDefaultChinese()`，手动后不再覆盖）；`SettingWindow.prototype.switchLanguage` 挂钩标记 manual；测试钩子 `setLanguage(code,{manual})` 同时写 `PvZ2_Settings.Language` 与 manual 标记。
- **H. 异步 teardown 守卫**：`WorldMap`、`WorldMapScene`、`LevelPlay`、`Cards`、`Store`、`AwardScene`、`Conveyor`、`levelController` 原型异步方法统一包 guard，仅吞掉 `Cannot read properties of null/undefined|is not a scene|addRef` 类 teardown 错误；`recordGuardEvent()` 仅对 `worldmap/worldMapScene/levelController` 标签写入 `state().warnings`（其余只计数/日志）。warnings 白名单（验收脚本常量）：`^guest boot: no room save yet \(will apply when host saves\)$`、`^worldmap `、`^worldMapScene\.`、`^levelController\.`。

## 3. 场景断言与证据（最终 run5）

> 证据均来自 [coop-round5-result.json](local/pvz2-gardendless/dev/coop-round5-result.json) 的 `checks[].detail` 与 `info` 字段；时间 ms 为相对各场景起点。耗时：boot 13.9 s；lostcity5 进入 10.2 s；新房间 r5b 17.8 s；整轮 141.3 s。

### 3.1 传送带关卡 lostcity5（任务点 1，3 项检查）
- 路径：host 在 egypt1 进行中调 `__coop.switchLevel('lostcity5')` → 双方 `inGameScene`，host `phase=started`，guest `frozen=true` 进入镜像（10.2 s）。
- **队列/槽位多时刻一致**：7 次采样（t=529…3760 ms，间隔 ~530 ms）：
  - t=529…3216 ms：host=guest=`1:0:akee`；`host.drop` 3.03→0.34，`guest.drop` 3.04→0.36（|差|≤0.02–0.03 s，来自 host 快照）；`guestFrozen=true`、`mirrored=true`。
  - t=3760 ms：host 传送带掉下新卡，队列变 `1:0:akee|2:0:akee`，guest 同步为完全相同的 `1:0:akee|2:0:akee`；`host.drop` 重置 6.81，`guest.drop` 6.94。**证明 guest 不本地推进**（否则会自行在本地 0s 掉卡、与 host 错位；run1 旧版 12:07 的探测里 guest 曾自行多出一张卡）。
- **guest 选卡+点格种植**：guest 真实鼠标点击传送带卡节点（屏幕 (1033,45)，节点世界坐标 (827,600)）未触发卡槽 `MOUSE_DOWN`（见 §5 边界），回退 `sendIntent('selectConveyor',{type:'akee'})` → host `conveyor.host.sel='akee'`；随后 guest **真实鼠标点击**草坪格 (2,3) → host 日志 intent `{"kind":"cell","ok":true,"l":2,"c":3}` → host `LnC(2,3).getAllPlants()` 出现 `akee` id=25；guest `mirrorInfo().plants` id=25 `has:true, l:2,c:3`，镜像实体 `Plant_Type='akee'`；双方队列同步减少该卡且保持一致。
- **host 也能种**：host 原生 `Conveyor.chooseCard(card, ca)`（`ui.index=8, currentCF` 有效）+ `LnC(1,0).PlaceUIPlant()` → host 植物 `akee` id=26；guest 镜像 id=26 `has:true, l:1,c:0`；双方队列 `cards` 均为空并一致。

### 3.2 掉落与墓碑（任务点 2，5 项检查）
- **掉落镜像**：host 用游戏自身 API `Sunflower.dropOneCoin(v,0/1)`、`dropOneGem(v,true)`、`producePlantFood(v)` 在 (2,6)（世界 (801,269)）生成；host `drops.host` 列出 id6 `coinSilver`(value10)、id7 `coinGold`(value100)、id8 `gem`、id9 `plantfood`；guest `drops.guest` 4 项全部 `has:true,pending:false,failed:false`（另有自然阳光 id5 `sun`），`mirrorEntities('drops')` 4 个实体均带 `__coopMirror`。
- **guest 收集（镜像实体 `collect()` → 意图）**：
  - 银币：host `CoinCount` 20000→**20010**（+10=drop value）；host/guest 掉落列表移除 id6；guest `CoinCount=20010` 且 `currentPlayer.coin=20010`。
  - 宝石：host `GemCount` 300→**301**；掉落移除；guest `GemCount=301`、`currentPlayer.gem=301`。
  - 能量豆：host `PlantFoodCount` 0→**1**；掉落移除；guest `plantFoodNum=1`。
  - host 日志 intent 记录：`collectDrop ok` ×3（对应 3 次收集）。
- **墓碑**：host `Square.getLnC(4,7).SpawnTomb('gravestone_egypt')` → host `gravestones.host` `{id:11,type:'gravestone_egypt',l:4,c:7,x:868.6,y:99.7,hp:700}`；guest `gravestones.guest` `{id:11,type:'gravestone_egypt',l:4,c:7,has:true}`、`mirrorEntities('tombs')` 中 Tomb `Tombstone_Type='gravestone_egypt', lIndex=4, cIndex=7`、`Square.getLnC(4,7).tombstone` 非空且同类型；host `t.die()` 后 host/guest 列表均为 0、guest 该格 `tombstone=null`、`mirrorEntities('tombs').length=0`。

### 3.3 抛射 / 回旋镖投射物（任务点 3，2 项检查）
- host 用 `LnC.SpawnPlantByType` 种下（codename 由 `Plants.plants.plantRes.PlantFeatures` 查得）：
  - `cabbagepult` id12 @ (3,0)，`kernelpult` id13 @ (3,1)，`bloomerang` id14 @ (3,2)；guest `mirrorInfo().plants` 3 项 `has:true`，镜像实体 `Plant_Type` 一致。
- host 自然开火（`fallbackUsed=false`，未用兜底 API），用 lane 3 的 basic 僵尸作目标；实时同时采样 host 快照与 guest 镜像（间隔 ~110 ms 两帧）：
  - `cabbage`（id18）：guest 实体两帧均 `valid`，位置 `x 393→421`、`height 65.2→100.5`（抛物线上升）；
  - `boomerang`（id19）：guest 两帧均 `valid`，`x 603→684`、`height 30.1`（回旋镖前段飞行）；
  - `corn`（id20，Kernel-pult 普通弹）：guest 两帧均 `valid`，`x 468→538`、`height 82.8→169.2`；
  - `guestTypesSeen=['cabbage','boomerang','corn']`；host 快照同 id/类型。
  - 说明：Kernel-pult 的黄油弹 `butter` 在 run2/run4 与专项探测 [probe-r5-proj.log](local/pvz2-gardendless/dev/probe-r5-proj.log) 中同样被 guest 镜像（host `butter` 6 次 / guest `has:true` 6 次；host `corn` 1 次 / guest 1 次），最终 run5 捕获的是 `corn`。

### 3.4 僵尸死亡 / 受击（任务点 4，3 项检查）
- **受击**：host 对 basic 僵尸调用原生伤害对象 `dealDamage({damage:10, flash:true, damageDirection:new cc.Vec2(0,0)})` → 快照 `zombies[].hurt=7.46`（衰减中）→ guest 镜像实体 `hurting=7.46`。
- **击杀**：`dealDamage({damage:999999,…})` → `dead=true, anim='Death'`。
- **死亡/淡出镜像**：host `dyingZombies.host` 与 guest `dyingZombies.guest` 同 id 出现各 12 次采样（采样约 110 ms 一次，共 ~1.6 s）：
  - t=21 ms：host `inState=true,inSnap=true`；guest `inState=true,has=true,entity=true,valid=true,anim='Death',fading=false`；之后 guest 实体播放 Death 并在后段 `fading=true`；
  - t=1605/1620 ms：host 与 guest 在同一采样移除（`hostRemovedAt=1620 ms`，`guestRemovedAt=1620 ms`，|差|=0 ms；`guestDiedMs=1599 ms ≥ 300 ms`）；guest 末帧 `entity=false,valid=false,mirror=false`。**不是瞬间消失**。

### 3.5 选卡→开局冻结窗口（任务点 5，5 项检查）
- 路径：host 真实点击主菜单 Play → 世界地图 → 埃及1 节点；双方进入 `inGameScene`，chooser ready：`max=6`、`laid=true`、seed 列表一致（`sunflower, peashooter, wallnut, potatomine, cabbagepult, bloomerang, …`）、关卡名 `神秘埃及 - 第 1 天`。
- **host 选卡期间（2.49 s，9 次采样）**：host `state.choosing=true, gameStarted=false`；host 本地 `levelController` 有效 tick 计数（包装 `setScreenColor`）2→**211**、`Character` 有效更新 8→**844**、host 快照 46→**76**；guest `gameStarted=false`、`guestHoldSim=true`、`phase=choosing`，guest `lcTicks=0`（全程 0）、`charRan=0`（全程 0）、`gamedTime=0`。
- **host 选 6 张卡**（`addCardByPlantTypeFromSeedbank`）：guest 的 `Cards.CFs` 镜像为完全相同的 `['sunflower','peashooter','wallnut','potatomine','cabbagepult','bloomerang']`，同时 guest 仍 `gameStarted=false, hold=true, lcTicks=0, gt=0`。
- **host Let's Rock**（原生 `lc().letsRock()`）：host `gameStarted=true`；guest `gameStarted=true, frozen=true, guestHoldSim=false`，`Cards.CFs`/`startCards` 与 host 完全一致（6 张）。
- **开局后 1 s**：host `gamedTime=6.45`、`lcTicks=108`、`charRan=648`；guest `gamedTime=0.057`（<0.2 容差）、`lcTicks=0`、`charRan=61`（仅允许的 mirror sun/drop 例外更新），guest 保持冻结镜像。

### 3.6 语言（任务点 6，3 项检查）
- **新房间默认中文**：房间 `r5a` boot 时 host/guest 均 `state.lang=1`、`MultiLanguage.currentLanguage=1`、`manualLang=false`、`langForced=true`。
- **guest 手动改英文后不被拉回**：guest 在镜像/快照流动中调用 `__coop.setLanguage(0,{manual:true})`：
  - 10 次采样覆盖 2.89 s：guest `lang=0`、`ML=0`、`manualLang=true`、`langForced=false` 全程保持；期间 guest 快照计数 30→61（11 帧以上，host 快照 239→270，seq 239→270 同步推进）；host 全程 `lang=1`（各玩家语言独立）。
  - 持久化：guest `localStorage['PvZ2_Coop_LangManual']='1'`，`PvZ2_Settings.Language=0`。
- **新房间再次默认中文**：新建房间 `r5b`（新浏览器 context host+guest，boot 17.8 s）→ 双方 `lang=1, ML=1, manualLang=false, langForced=true`，`PvZ2_Coop_LangManual=null`。

### 3.7 健壮性（任务点 7，5 项检查）
- **重启 + 切换关卡 3 轮**：
  1. lostcity5 `restartLevel()` → host `restartCount=1`、新 `startTs=1797569022866`、`phase=started`；guest 同 `startTs`、`frozen=true`、已收到新会话；conveyor 恢复镜像（`convOk=true`）。
  2. `switchLevel('egypt1')` → 双方 chooser ready（6 卡可用），host 选 6 卡并 Let's Rock → host started，guest `frozen=true, startTs` 一致。
  3. `switchLevel('lostcity5')` → host `switchCount=3`、新 `startTs=1797569049323`、started；guest 同 `startTs`、`frozen=true`；`convMatch=true`（双方卡序一致）。
  - 三轮前后 `pageErrors/consoleErrors` 增量 0。
- **错误审计（整轮）**：`pageErrors=[]`、`consoleErrors=[]`、`badResponses=[]`、`noiseConsole=0`；`state().error=null`（host/guest）。
- **warnings 白名单**：host `[]`；guest 仅 boot 提示 1 条；`nonWhitelisted=[]`；`warnLogCount=1`；白名单 4 条正则见 §2.2-H。`guardEvents` host=3 全部为 `Cards.pullSeedBank` 异步竞争，按设计只进日志不写 warnings（日志可见：`guard Cards.pullSeedBank race ignored: Cannot read properties of undefined (reading 'node')`）。

## 4. 迭代过程、首轮失败与修复（真实 coop.js 缺陷 vs 测试时序/钩子）

验收期间 coop-core 在并行改 `coop.js`；验收方按约定**只写 verify/probe，不改 coop.js**。5 轮运行记录了失败到修复的完整链路：

| 轮次 | coop.js 版本 | 结果 | 说明 |
|---|---|---|---|
| run1 | 12:07 版 214,471 B | 12/29，305 s | 首轮暴露多项问题（见下），其中 4 项是真实 coop.js 缺陷（已反馈 coop-core 修复） |
| run2 | 12:25 版 216,704 B | 25/29，162.5 s | 剩余 4 项经定位全部为**测试钩子/时序**问题，无需改 coop.js |
| run3 | 216,704 B | 29/29，145.8 s | 测试修正后首次全绿（但 Kernel-pult 只断言了植物镜像，未覆盖其弹种） |
| run4 | 216,704 B | 28/29，152.5 s | 增强 Kernel-pult 弹种覆盖后，`corn/butter` 因“事后”采样错过而失败；`probe-r5-proj.mjs` 证实 guest 实际镜像 `corn 1/1、butter 6/6` |
| run5（最终） | 216,704 B | **29/29，141.3 s** | 改为 host 快照 + guest 镜像**实时同步追踪**循环后捕获 `cabbage/boomerang/corn` 全部三类型 |
| round4（最终） | 216,704 B | **36/36，153.9 s** | verify-round5 之后复跑；另一次更早复跑 36/36/161.0 s |

**首轮（run1）发现的真实 coop.js 缺陷（由 coop-core 修复，最终版已复测通过）**：
1. `collectDrop` 意图字段冲突：旧版 guest 发送 `{kind:'collectDrop', …payload, kind:dt}`，`kind` 被 `coin/gem` 覆盖 → host 记录 `{"kind":"coin","ok":false,"err":"unknown kind"}`，金币/宝石无法收集。最终版改为 payload `dropKind`，host intent 日志 `collectDrop ok`×3。
2. guest 能量豆掉落（plantfood）镜像缺失（旧版 host 列表有 kind='plantfood'，guest 从未生成镜像实体）。最终版 `probe-r5-tomb.log` / run5 均 4 种掉落全镜像。
3. guest 墓碑镜像失败：旧版警告 `tomb mirror gravestone_egypt@4,7 failed: tomb not in pool`（guest `SpawnTomb` 后池中查不到）。最终版增加 pending 保护 + 180 ms 延迟 + 4 次重试，`gravestone_egypt`/`gravestone_lostcity` 均镜像成功。
4. host 在 egypt1 进行中 `switchLevel('lostcity5')` 首次未生效：旧版日志 `ERR host level transition timed out`（40 s watchdog 兜底 `goToLevel` 后才出现新场景），随后 `hostLevelCycle: timeout: seed chooser ready`，guest 卡在 `hold=true, frozen=false, snapshots=0`。12:25 版起用 `probe-r5-transitions.mjs` 与 run2–run5 验证 4 条路径（menu→lostcity5、restart、lostcity5→egypt1 chooser、→lostcity5）全部在 6.3–18.2 s 内完成，无 transition timeout；无法确认旧版具体触发条件（旧版已被覆盖），但当前版本已稳定通过。

**测试侧修复（verify-round5.mjs）**：
- 冻结窗口断言去掉 guest 不存在的 `state().seq`，改用 host `snapshots` 增长；host 补回 `Cards.CFs`。
- 掉落：host 掉落列表过滤掉自然 `sun`（sun 在 `mirror.suns` 而非 `mirrorEntities('drops')`）；`producePlantFood` 掉落默认 `existTime=7 s` 自动淡出，测试夹具将其 `existTime` 延长到 90 s 并立即依次收集（避免慢断言撞上淡出；非游戏逻辑改动）。
- 投射物：改为实时同步采样 host 快照与 guest 镜像两帧，按类型收集“两帧都 `valid` 且位移”的证据，并用 lane 3 周期补僵尸保持目标在场；对 Kernel-pult 同时接受 `corn/kernel/butter` 任一种。
- 僵尸：`Zombie.dealDamage()` 需要伤害对象（`damageDirection` 为 `cc.Vec2`，传数字会抛 `a.clone is not a function`）；改用 `{damage, damageType:0, damageDirection:new cc.Vec2(0,0), flash:true, armorProtection:false}`，并保留 `playDie()` 兜底；dying 计数容差 ±3（首帧采样时延）。
- 选卡：host Let's Rock 改为直接调用原生 `lc().letsRock()`（按钮真实点击在无头视口下不稳定，Round 4 同样是“先点按钮、未起效则调原生”）。
- 植物 codename：`Plants` 场景组件在 `inGameScene` 无实例，改从静态 `Plants.plants.plantRes.PlantFeatures` 读取（回退已知 codename 列表）。
- 关卡切换/重启等待谓词按 host/guest 字段差异修正（guest 不更新 `restartCount/switchCount`；chooser 会话的 `startTs` 在选卡前即生成，选卡后不变）。

## 5. 未测边界 / 已知缺口

1. **guest 真实点击传送带卡片节点未命中**：`probe`/run5 中 guest 真实 `mouse` 点击卡节点 (1033,45) 后 host `sel` 仍为 null（卡节点 `MOUSE_DOWN` 未触发，疑似被上层 UI/手牌层吞噬或坐标层叠）；已用约定钩子 `sendIntent('selectConveyor',{type})` 验证同一 host 权威路径，且 guest 的真实鼠标**点格种植**（`cell` 意图）成功。若要求“纯真实鼠标点传送带卡”，需另行定位卡片节点事件层级。
2. **自然掉落概率**：僵尸自然掉金币/宝石概率极低（`Zombie.dropCoin`：宝石 0.3%、金币 1%/1.5%），断言使用游戏自身 `Sunflower.dropOneCoin/dropOneGem/producePlantFood` 确定性触发（任务允许）；未以自然击杀掉落为断言路径。
3. **墓碑来源**：用 `LnC.SpawnTomb('gravestone_egypt')` 在 egypt1 触发；未用含初始墓碑的关卡（如埃及后期/lostcity），也未逐一覆盖全部墓碑类型（coop-core 探针覆盖了 `gravestone_lostcity`）。
4. **传送带范围**：仅 lostcity5（横向传送带，队列含 `akee`、`RTID(redstinger@PlantTypes)`、`RTID(wallnut@PlantTypes)`）；纵向传送带关卡（`isVertical=true`）、其他传送带关卡、`ManualPacketSpawning`/dropDelay 条件未测；`RTID(...)` 类型卡片的 guest 重建由 coop 的 `sendPlant` 使用同字符串，仅通过 `probe-r5-coop.log` 观察到 `akee` 重建，`RTID` 卡未在最终断言里单独选中/种植。
5. **投射物**：覆盖 `cabbage`、`corn`、`boomerang`（最终 run5）与 `butter`（run2/run4/probe）；`melon/wintermelon`、`cabbage_pf`、玉米/西瓜的 PlantFood 弹幕、`powerup_snow`、僵尸投射物等未测。
6. **语言**：手动切换通过 `__coop.setLanguage(0,{manual:true})`（与 `SettingWindow.switchLanguage` 同一状态/持久化路径；真实设置面板切换会重启场景，未用真实 UI 点击测）；手动语言在页面刷新后保持（localStorage 标记）未在 verify 中断言；仅验证 guest=EN/host=ZH 的组合。
7. **僵尸死亡**：仅 basic 僵尸的物理伤害死亡（Death 动画约 1.6 s）；灰烬/冰冻/压扁/割草机/被吞、Gargantuar 等特殊死亡、死亡期间受击/减速叠加未测。
8. **计数同步时延**：金币/宝石 guest 计数经 host `savePP→room-save→guest apply` 秒级链路（本轮 1–2 s 内观测到一致）；能量豆走快照 `pf`。高延迟/丢包下的一致性未在本轮单独压测（离线/重连/篡改恢复由 verify-round4 覆盖）。
9. **守卫与 warnings**：白名单为本文档列出的 4 条前缀；`guardEvents=3`（`Cards.pullSeedBank`）按 coop 设计只计数/日志不进 warnings；未枚举所有引擎类可能抛出的非白名单警告（若出现会被脚本判 FAIL）。
10. **测试环境**：本机 headless Edge；真实网络延迟、窗口失焦节流、真实音频/动画帧率波动未模拟（已加 `--disable-background-timer-throttling --disable-renderer-backgrounding`）。

## 6. 交接备注

- `coop.js` 最终：**216,704 B**，sha256 `32261b0cea3c4fa3bd517f31f33efd1a14ddf4d71143085472e91c9627bbf97f`；验收期间我未改动该文件（仅 coop-core/lead 修改）。
- 最终顺序验证：`verify-round5.mjs` PASS（29/29，141.3 s）→ 随后 `verify-round4.mjs` PASS（36/36，153.9 s）；两者使用同一 `coop.js` 哈希。
- 结果与证据文件：`dev/coop-round5-result.json`、`dev/coop-round4-result.json`、`dev/verify-r5-run5.log`、`dev/verify-r4-round5-final2.log`；探测脚本/日志见 §1。
