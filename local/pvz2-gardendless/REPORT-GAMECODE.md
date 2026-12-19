# PvZ2 Gardendless 网页版 · 游戏代码分析与双人联机技术结论

分析对象：`https://play.pvzge.com` 0.16.31（Cocos Creator 3.8.4，`web-mobile`）。产物：`recon/main_index.js` = `assets/main/index.js`（3,785,921 字符，661 个 `System.register` 模块）、`recon/main_config.json`、`resources_config.json`（2694 个路径，其中 `levels/*` 1368 个）、`settings.json`；引擎 `cocos-js/_virtual_cc-937a2166.js` 与 `tmpPatch.js` 已 curl 到 `site/`。
方法：`analysis/beautify.py` 拆分+重排版 661 个模块（`analysis/modules/*.js` 原文、`analysis/pretty/*.pretty.js` 可读版，本文行号均指 pretty 版）；Playwright+Chromium headless 实测（`analysis/probe_runtime{2..5}.mjs`，全部关键结论已真机验证）。

## 0. 结论（先看）

- **推荐 A：主机权威 + 客机镜像渲染 + 输入转发（意图指令）**。主机跑完整原版模拟；客机加载同一关卡场景后冻结本地逻辑，用 `window.__pvzge` 快照按 `__netId` 对账创建/更新/销毁节点；客机点击只发 `{select, place, shovel, food, collect, mower}` 意图，主机在**本地输入入口**执行（`tryChangingIndex` → `PlaceUIPlant` 等）。
- **不推荐 B（确定性锁步）**：逻辑与动画/UI/异步耦合太深，改动面大且易分叉。最大风险是 `Math.random`（428 处 / 143 文件，无 RNG 抽象、表现与逻辑混用）、实时 `dt` + `director.gameSpeed` 本地改写（暂停/superSlowed 置 0、2x 置 1.5、沙盒 4x）、`FRAME_EVENT` 动画事件驱动物理逻辑（88 处）、异步资源加载与 `await` 导致的实体创建顺序差异、以及 `currentPlayer.difficulty` 等本地档案/设置参与逻辑。
- 已实测可用：`System.import("chunks:///_virtual/<X>.ts")`（返回模块命名空间、同一模块多次 import 同一对象）；`KeyListener.GoToWorldmap()` → `goToLevel(["egypt1"],[],false,false)` 进关卡；`LevelPlay.component.gameStart()`；`Square.getLnC(2,2).SpawnPlantByType("sunflower",true,true)`；`CharacterManager.plantPool` 等池子；`SunCount.component.CurrentValue`；`director.gameSpeed` 与 `cc.game.step()` 固定步长。
- 隐藏力量：`Setting.allowCheat` 默认 `true`（`SettingWindow.ts` pretty L671）→ 阳光槽 “+” 按钮（左键 +1000，右键 -1000）、能量豆 “+”、铲子等作弊按钮默认可见；关卡 `SandBoxMode` 有整套 Ctrl+快捷键 沙盒（`Square.allLnCSpawnPlant/foodAllPlants/shovelAllPlants`）；F10 显示调度器调试文字。无 `GM`/`debug` 全局，无网络代码，`window.electronAPI` 为 `tmpPatch.js` 伪造的本地桥（无网络/无 devtools）。

## 1. 场景与调用链（Q1）

| 场景 | 驱动组件/模块 | 关键行为 |
|---|---|---|
| `preSplashScene` | `preSplashScene`（preSplashScene.ts） | `start()`：`electronAPI.getVersionInfo()` 取版本 → `mainScene.version` → `director.loadScene("splashScene")` |
| `splashScene` | `splashScene`（splashScene.ts） | `onLoad` 读 `lyrics/musicFeaturesJson`；`start()` 播放 IntroMusic、tween 淡出后 `loadRes()`：`resources.load("resouce_prefabs/{Materials,Plants,Zombies,Dinosaurs,Musics,SFXs,LevelNodes,Droppings,Trophies,Particles,...}RP")`（13 步进度）→ `KeyListener.darken()` → `KeyListener.GoToMain()` |
| `mainScene` | `mainScene`（mainScene.ts）、`PlayerSelector`、`SettingWindow`、`NPC_Controller`、`PlayerSelectorWindow` | `PlayButton → goToGame()`：`AllPlayerProperties.currentPlayer.forceLevel` 非空则 `KeyListener.goToLevel([forceLevel],[],false,false)`，否则 `KeyListener.GoToWorldmap()`；`initPlayListener()/initChangedPathsListener()` 挂 `electronAPI` 的 GitHub 关卡回调（浏览器中为空） |
| `worldMapScene` | `worldMapScene`（worldMapScene.ts）、`WorldMap`（WorldMap.ts，每个关卡节点一个）、`WorldMapChooser`、`WorldMaps` | `worldMapScene.switchWM()/loadWM()/unloadWM()`；`WorldMap` 节点点击 → `KeyListener.goToLevel(e.levelJsonsID)`（level 按钮、史诗关、EndlessZone、LOD 同理） |
| `inGameScene` | `levelController`、`FrontYard`、`CharacterManager`、`Square`、`UIInGame`（UI.ts）、`Cards`、`SeedChooser`、`ShovelUIController`、`Mouse`、`Levels`（`LevelJsonAssets`）、`Droppings`、`ProjectileManager`、`KeyListener`、`PauseScreen` 等 | 实测 `Canvas` 子节点自 `FrontYard` 起依次含 `ShadeInGame/LawnCommon/UIInGame/UIInGameUpper/VictoryAndLose/PauseScreen/CameraLawn/...`；`CharacterManager` 为根级节点（`cc.find('CharacterManager').getComponent(CharacterManager)` 实测可取到池子）；`Mouse`、`Levels` 等节点由代码 `find("Mouse")/find("Levels")` 定位 |
| `awardScene` | `awardScene`（awardScene.ts） | 结算界面；入口 `KeyListener.GoToAward()`（由 `UIInGame.update` 在 `awardScene=true` 时经 `goToAwardScene()` 调用）；返回走 `KeyListener.GoToLastScene()` |
| 其它 | `almanacScene/storeScene/zenGardenScene/arcadePlantDecoding` | 均由 `KeyListener.GoToScene(name)` 加载；**`PvPScene.ts` 是空壳组件（start/update 为空），不是 PvP 功能**；`PlayerSelector` 是本机多存档管理，不是联机 |

核心调用链（函数名 + pretty 行号）：
- 进关：`KeyListener.goToLevel(levelIDs, nextIDs, withSplash, ?, ghLevelName)`（KeyListener.ts L611）→ `LevelPlay.setLevelData(ids, nextIDs)`（levelController.ts L1227，`getRandom(ids)` 选一个 → `getLevelJson(id)`）；`getLevelJson`（Levels.ts）→ `LevelJsonAssets.cp.getLevelJson(id)` → `resources.load("levels/"+id)` 取 `.json.objects`。**注意：`Levels.cp` 只在 worldMapScene 的 `Levels` 节点 onLoad 时赋值，从 mainScene 直接 `goToLevel` 会抛 `Cannot read properties of undefined (reading 'getLevelJson')`（实测）；必须先 `GoToWorldmap()` 进一次世界地图。**
- `KeyListener.GoToGame(levelObjs, playSplash, ghLevelName)`（L470）：按 level modules 收集音乐包，`GoToScene("inGameScene", !playSplash)`（L576：`director.loadScene` → `director.runScene`）→ `KeyListener.isInGame=true`。
- 关卡初始化：`levelController.start()`（L6526）→ `_promise_start()`（L6498）：重置 `gameStarted/gameWon/gameLost/gameOver`、`diffculty=currentPlayer.difficulty+3` → `readLevelJson()`（L3272，解析 `levelData` 里 LevelDefinition）→ `module_SetLevelDefinition`（L3312：`SunCount.setSunCount(StartingSun + LevelPlay.StartingSunBoost)`、`FrontYard.changeLawnByRTID(StageModule 或 getRandom(StageModuleOptions))`、读 `CardDecks` 等）→ `readModules()`（L3030，读 `levelModuleJson.json.objects` 中的 `Modules`：`WaveManagerModuleProperties` → `module_SetWaveManagerModuleProperties` L1690；`LevelIntroProperties`、`StartingGraveStones` 等）→ `WaveEventsStatistic()`（L1610）→ `showZombies()`（预览僵尸）→ `judgeMoveCamera()` / `playStartingMusic()` → `sleep(2)` → `judgeCardChooser()` → `Cards.createSeedbank()`（Cards.ts L152，SeedChooser）→ 玩家选卡并按 “Let's Rock” → `Cards.cardChooseOn` → `letsRock()`（L5935）→ `gameStart()`（L5801：`spawnMowers()` L5941、`gameStarted=true`、Cards/Shovel/PF 的 `gameStart`、`initialZombies.detectPlant` 等）→ 首波倒计时开始（`NextWaveCountdown` 在 `update` 中递减）。
- 结算/返回：`levelController.update` 内判定 `gameWon/gameLost`（`gaming` getter：`(!isCowboyMinigame||!cowboyMinigameWaiting)&&gameStarted&&!gameLost&&!gameOver&&!gameWon&&!lastStandPrepareStarted`）；胜：`spawnPrize` + `AllPlayerProperties.savePP()`；`UIInGame.update`（UI.ts L847）处理 `exitNextTick/restartNextTick/awardScene` → `victoryExit()`；`awardScene=true` 时 `l.goToAwardScene()`（同模块闭包，UI.ts L537：销毁 `FrontYard.CurrentLawn`、`NodePools.clearAll()`）→ `KeyListener.GoToAward()`；普通出口 `l.exit()/l.gotoNextLevel()` → `KeyListener.GoToLastScene/RestartScene/GoToWorldmap`；`awardScene.ts` 的 `awardScene` 组件驱动结算界面。

## 2. 战斗核心状态（Q2）

**`Lawn` 不是类**：`main_index.js` 中独立 token `Lawn` 出现 354 次（578 是包含 `Lawn*` 前缀的搜索结果），全部是名字（`LawnUpper/LawnCommon/LawnProps/LawnStageEnum/LawnMower/LawnRTSprite/LawnRenderTexture/LawnType` 等）或组件 `lawn`（lawn.ts）及其子类（`lawnSky`、`lawnSkyShipless`、`lawnPirate`、`lawnTutorial`）。当前草坪实例是 `FrontYard.CurrentLawn`（`FrontYard.changeLawnByRTID/changeLawn`，prefab 为 `resources` 的 `lawns/<RESNAME>LAWN`；`FrontYard.CurrentLawnID/CurrentLawnProps`）；`FrontYard.loadLawn` 加载 prefab。

| 状态域 | 持有者（类/文件） | 字段 / 方法 |
|---|---|---|
| 关卡全局 | `LevelPlay`（levelController.ts L1125，纯静态 façade，`component` = 唯一 `levelController` 实例） | 静态：`component, levelData[], thisLevelsID[], nextLevelsID[], sandBoxModeOn, sandBoxWithAllLawns, chooseCardMode, letsRocked, GitHubLevelName, StartingSunBoost, BaseSeedSlotcount=6, BasePFSlotcount=3, ManualMower, ZombieWarnOn, BoostedPlantsUsed[]`；转发方法 `setLevelData/getLevelDefinition/getLevelModule/getLevelName/gameStart/sleep/setPlayed/registerZombieInThisWave` 等 |
| 关卡运行时 | `levelController` 组件（同上） | `levelDefinition, currentLevelObjects[], levelModulesObjects[], waveManagerProps, currentWave, NextWaveCountdown, currentLevelObjects, gameStarted, gameWon, gameLost, gameOver, gamedTime, _ZombiesInThisWave[], levelDeadline, levelVictoryCountDown, currentMowerLanes[], mowerProps[], difficulty, levelNameString, _levelProgressPercentage, _defaultZombieCountdownFirstWaveSecs, waveFlags[], levelModulesObjects, graveProps[], carddeck_displayer, ExcludePlantList[], presetSeedToChoose[], presetSeedBank[]` |
| 草坪格子 | `Square`（Square.ts，场景组件）+ `LnC`（LnC.ts，45 个格子：5 lane × 9 col + `SquaresLeft/Right/Here/There`） | `Square` 静态：`getLnC(l,c)` L162、`getLane(l)` L214、`getAllLnC()` L166（实测 45）、`getSquareWorldPosition(l,c,u,v)`、`getAllLane()`、`getRandomLnC/getRandomLane`、`allLnCSpawnPlant/foodAllPlants/shovelAllPlants`；`LnC` 实例：`lIndex,cIndex,inLane, plantInSquare[], vineInSquare[], tilePlantInSquare[], tombstone, lilypad/floawerpot/imitater, TileLiquids[], tilesInSquare[], selectionDB, index`；`getAllPlants(includeVine,...)`（L424）、`SpawnPlantByType(type, ...)`（L592）、`SpawnPlant(...)`（L611）、`removePlant()`（L1470）、`plantfood(t=false)`（L1525）、`PlaceUIPlant()`（L1425）、`readIndex/selection`；`getSquareType()`、`setSquareType()` |
| 行 | `Lane`（Lane.ts，5 条） | `LaneIndex, zombies[], hypnoZombies[], plants[], tombStones[], dinosaurs[], gums[], mower, prjLayer, zombieLayer, hypnoZombieLayer, tileLayer, tileLiquidLayer, foodPlantLayer, iceTile(s), haveDeepWater, isSea, plantProjectiles[]`；`addZombie/deleteZombie/addPlant/deletePlant/addTomb/deleteTomb/zombiePool()/hypnoZombiePool()/plantPool()/tombPool()` |
| 实体池 | `CharacterManager` 组件（CharacterManager.ts，节点 `CharacterManager`） | 实测字段：`plantPool[], zombiePool[], hypnoZombiePool[], zombieInLawnPool[], tombPool[], Icepool[], flowerLines[], umbrellas[]`（`update` L391 → `characterManagerUpdate` → 更新 `zombieInLawnPool`、僵尸叫声、`Cards.cardsUpdate`）；`PlantPool/ZombiePool` 为内部静态类（模块同时导出 `CharacterManager,PlantPool,ZombiePool,TombPool,Icetiles,Umbrellas,FlowerLinePool`） |
| 植物 | `Plant`（Plant.ts）继承 `Character`（Character.ts） | `Plant_Type, Plant_Type_Data, SUNCOST, health, toughness, objdataOwn, plantInLnC, PlantCategory, fooding, dead, evolution…`；`onEnable` 里 `PlantPool.registerPlant(this)`（注册进池），死亡 `die()`（L648）→ `deletePlant`；实例化：`LnC.SpawnPlant` 内 `resources.load` prefab + `NodePools.instantiatePooly` → `addComponent(Plant)`（按 `plants.getPlantEnumWithPropByPlantTypes(type)` 取 `id/prop`） |
| 僵尸 | `Zombie`（Zombie.ts）继承 `Character` | `ID, Zombie_Type, health, toughness, armors[](各 armor.health), walkSpeed, reversed, hypnotized, existTime, inLane, inLnC, bodyRec, poison, zombieHeight, objdataOwn, …`；`ZombiePool.registerZombie(this)` 在 enable 时调用，`Lane.addZombie` 在 `judgeInLnC`；`totalHealth()` L658、`dealDamage` L791；生成：`LnC.SpawnZombieByZombieType(type, style, isInLawn=true, offset=0.5, delay=0, cfg=null, ...)`（L1020）→ `zombies.spawnZombieFromLaneByID(laneIndex, zombieEnum, cfg, fromLane, ...)`；行内还可 `Lane.spawnZombie` 等 |
| 子弹 | `ProjectileManager` 组件（ProjectileManager.ts，`prjPool[]`，`onLoad` 里 `Projectiles.PrjFunctions.manager=this`）+ `projectile` 类（Projectiles.ts 导出） | `projectile.registerProjectile(p, from)/deleteProjectile(p)/pool()`；`ProjectileManager.throwSnowBall` 等；`projectileRes`、`PrjFunctions` 为弹道资源/函数注册表（`commonShot.ts`、各 `*Shot/*Prj` 类） |
| 阳光 | `sun`（sun.ts）继承 `dropping`（dropping.ts）继承 `Character`；`Droppings` 组件（Droppings.ts，`sunPool[]` + 各掉落 prefab）；`SunCount` 组件（SunCount.ts） | 静态 `droppings.registerSun/deleteSun` → `Droppings.controller.sunPool`；`sun.value/mode/collected/absorber`，收集：`dropping.collectable_after`（鼠标悬停命中 `Rectangle.judgeInRecP(Mouse.position)` 或 `Mouse.moveLine`）→ `collect()/goToUI()` → `specialGoToUI` → `SunCount.component.SunAdd(value,false)`；`SunCount.CurrentValue`（真值）/`TargetValue/ShownValue`（显示动画），`SunAdd(v)` L75、`SunDec(v)`、`setSunCount(v)` L69；`sunflower.produceSun(value, worldPos, heightOffset, calcTask=true, …)`（Sunflower.ts L200，返回 sun 数组）；`A` 键 `Game_CollectAll` → `dropping.onKeyDown` 自动收 |
| 能量豆/道具 | `PlantFoodCount` 组件（PlantFoodCount.ts）、`PowerupFingers`、`ShovelUIController`、`LawnMower`（LawnMower.ts）/`Lane.mower` | `PlantFoodCount`：`plantFoodNum, maxCount=3, slot[], chosen, busyCollecting`；`plantFoodAdd()`（L128）、`plantFoodDec()`（L131）、`setPlantFoodNum(n)`（L114）；`LnC.plantfood()` → `t.food()` + `plantFoodDec()`；`UIInGame.index=-3` 触发；铲子 `index=-2` → `LnC.removePlant`；`PowerupFingers` 管一次性道具（`UIInGame.index` -4/-5 等） |
| 选卡 | `Cards` 组件（Cards.ts）、`CardFeature`、`SeedChooser`、`CardUIUpper` | `Cards.CFs[]`（每项 CardFeature：`Type, SUNCOST, BOOSTED, isImitater, TypeData, ca.affordable/cooling/getSelectable()`）、`CUs[]`、`maxSlotCount, seedChooser, cardsUIUpper[], fromCards`；`createSeedbank()` L152、`readMemoryCards()` L286（读 `currentPlayer.memoryPlantChoose`）、`cardChooseOn()` L294（写入 `memoryPlantChoose`）；`SeedChooser` 选卡 UI |
| 波次/出怪 | `levelController` + `waveManagerProps` + `levelModulesObjects` | `module_SetWaveManagerModuleProperties`（L1690）解析 `WaveManagerModuleProperties.Waves[][objclass/objdata]`（`readWave` L4283 按 objclass 分发：`SpawnZombiesJitteredWaveActionProps`、`SpawnZombiesFromGroundSpawnerProps`、`SpawnGravestonesWaveActionProps`、`WaveSchedulerProps`、`DinoWaveActionProps`…）；`nextWave()`（L4555）、`judgeWaveCount()`（L4492）、`registerZombieInThisWave()`（L4447）、`hugeWave()`；`initialZombies`、`_zombieTypesToShow` 等 |

**数据注册表（不是实例）**：`Plants.ts` 导出 `plants`/`PlantEnum`/`PlantProperty` 等，`Zombies.ts` 导出 `zombies`/`ZombieEnum`/`ZombieProps`，`Projectiles.ts` 导出 `projectiles`/`projectileRes`，`JSONs.ts` 是 `RTID(...)` → 对象注册表（`Ue.getObjects / getObjectsByRTID`）。`GameData/LevelData/World` 类不存在；关卡数据即 `LevelPlay.levelData`（JSON 对象数组 `{objclass,objdata}`）+ 场景内 `levelModuleJson`。
**实例化/注册位置**：植物 `LnC.SpawnPlant` → `PlantPool.registerPlant`；僵尸 `zombies.spawnZombieFromLaneByID` → `ZombiePool.registerZombie`；子弹 `projectile.registerProjectile`；阳光 `droppings.registerSun`；`CharacterManager` 在 `onLoad` 里给各静态池赋 `cm`（`onLoad` L414）。

## 3. 输入与操作链（Q3）

- `UIInGame`（UI.ts，`UIInGame.component`）是输入总闸：`onLoad`（L835）里 `input.on(KEY_DOWN, this.onKeyDown)`，绑定 `Canvas/UIInGame/PlantFoodSlot/Button`、`s2xButton`；`start()` L840；`update()` L847（每帧写 `director.gameSpeed`、处理退出）；`onMouseDown` L759、`onMouseUp` L682、`onMouseScroll` L686；`onKeyDown` L364。
- 坐标：`Mouse` 组件（Mouse.ts）在节点 `MOUSE_MOVE` 事件里更新静态 `Mouse._position`（`positionOrg`）；`Square.update`（L664）把 `Mouse.position` 映射为 `Mouse.mouseInL/mouseInC/mouseInLnC`（`Square.judgeLIndex/judgeCIndex`），并调用 `UIInGame.onMouseInLnCChanged(prev, cur)` → `LnC.onMouseEnter/Leave`。
- 键位默认（`KeyListener.DefaultKeyBinds`，KeyListener.ts pretty 尾）：`Game_Pause=SPACE, Game_SpeedUp=V, Game_Card1..8=1..4/Q,W,E,R, Plantfood=F, Shovel=D, CollectAll=A`；`UIInGame.onKeyDown` 中：数字/QWER → `tryChangingIndex(0..7)`；`F` → `tryChangingIndex(-3)`；`D` → `tryChangingIndex(-2)`；`SPACE` 暂停；`V` 加速；`A` 收全部阳光；`F10` 切 `LevelPlay.component.showDebug`（调度器调试文本）；Ctrl+1..8 等在 `sandBoxModeOn` 下 `Square.allLnCSpawnPlant(type)`、Ctrl+K 清场、Ctrl+铲/能量豆 `shovelAllPlants/foodAllPlants`（`UI.ts onKeyDown`）；`KeyListener.onKeyDown` 维护 `ctrlDown/shiftDown/altDown`，F11/F4 全屏、F12 devMenu（electron）。
- 鼠标选卡：`UIInGame.onMouseDown` L759：若 `UIInGame.index` 有效且点到草坪 → `Mouse.mouseInLnC.onMouseDown(e, true)`；`LnC.onMouseDown` L777 按 `BUTTON_LEFT` + `UIInGame.index` 分发：`0..8 → PlaceUIPlant()`（L1425，真实路径）、`-2 → removePlant()`（L1470）、`-3 → plantfood()`（L1525）、`-4` 狙击（`currentSniperPlant.trigger(this)`）、`-5` 樱桃 3×3、`9` 沙盒放僵尸（`SpawnZombie(...)`）。
- `tryChangingIndex(i, t)`（L621）：`0..7` 取 `cards.CFs[i]`，`getSelectable()` 则 `this.index=i; plantInHand(cf)`（选中时 `this.index==i` 再按取消）；`8` 免费卡；`9` 沙盒僵尸卡；`-1` 取消；`-2` 铲子；`-3` 能量豆；`-4` 狙击；再校验 `paused/indexLocked/gameLost`。
- `PlaceUIPlant()`（L1425 起）：`cf=UIInGame.currentCF` → `getPlantEnumWithPropByPlantTypes(cf.Type)` → `putPlantAvailable(...)`/`replantable`/`plantEvolvable` 校验 → `a.spawnPlantCost()`（**扣阳光 + 卡冷却**：`SunCount.SunDec`，`CardFeature.ca`）→ `a.index=-1; a.tryChangingIndex(-1)` → `SpawnPlantByType(type, ...)`（async，内部处理 imitater/boost/进化/任务计数）→ `PlantPool.registerPlant`。
- 阳光：`dropping.collectable_after`（鼠标位置命中或 `Mouse.moveLine` 扫过）→ `collect()` → `goToUI()` → tween 飞向 UI → `SunCount.SunAdd`。能量豆：`LnC.plantfood()` 对格内可 food 植物 `food()`，成功则 `PlantFoodCount.plantFoodDec()`。
- 铲子：`removePlant()`（L1470）：对 `plantInSquare/vineInSquare/tilePlantInSquare/lilypad/floawerpot/tile...` 依次 `shovelable()` → `die(false)` + `node.destroy()`，返还阳光（`SunShovelRate`），随后 `selection()` 刷新。
- **可注入（已实测）**：不用真实鼠标，直接 `UIInGame.component.tryChangingIndex(i)` 选卡，再 `Square.getLnC(l,c).PlaceUIPlant()`（等价点击）；或 `Square.getLnC(2,2).SpawnPlantByType("sunflower", true, true)` 直接种（实测返回 `Plant{Plant_Type:"sunflower", health:300}`，并进入 `CharacterManager.plantPool` 与 `Square.getLane(2).plantPool()`）；僵尸 `Square.getLnC(l,c).SpawnZombieByZombieType("basic", ...)`；阳光 `SunCount.component.SunAdd(50)` 或 `sunflower.produceSun(50, pos, 0, false)`；能量豆 `PlantFoodCount.component.setPlantFoodNum(3)`；`LevelPlay.component.gameStart()` 可直接开始（实测 `gameStarted=true, gaming=true`、`gamedTime/NextWaveCountdown` 开始走）。

## 4. 帧循环、时间与随机（Q4）

- `update(dt)`：63 个模块定义（源码扫描），核心为：`Character.update`（Character.ts L235；子类覆写 `characterUpdate(dt)`，所有植物/僵尸/子弹/掉落/阳光共用，`lateUpdate` L245 重置 `runLogic=false`）、`levelController.update`（L6155，`gaming` 时推进 `gamedTime`、波次倒计时、`judgeNextWave/nextWave`、关卡目标判定）、`CharacterManager.update`（L391）、`Square.update`（L664）/`lateUpdate`（L698）、`Lane.update`、`LnC.update`、`UIInGame.update`（L847：退出/重开状态机 + `director.gameSpeed`）、`FrontYard.update`、`Droppings.update`、`KeyListener.update`（FPS/提示计时）、`SunCount.update`（数字动画，用 `game.deltaTime` 而非 scaled dt）。
- 时间源：引擎 `Director.mainLoop` → `game._calculateDT(false)` = `performance.now()` 真实增量（超过 `DEBUG_DT_THRESHOLD=1s` 则回退 `frameTime=1/60`）；`Director.tick(t)` 内 `i = t * this.gameSpeed`（引擎 `_virtual_cc-937a2166.js` 中确有 `gameSpeed` 补丁，共 2 处）。`UIInGame.update` 每帧写：`director.gameSpeed = 0`（`paused` 或 `superSlowed` 时）或 `gamingSpeed(1|1.5) * (sandBoxModeOn&&!gameStarted?4:1)`；暂停/`superSlowed`（置 0）/2x（1.5）/沙盒未开战（4x）都是**本地状态**，会同时改所有 `update/schedule/tween/dragonBones` 的 dt。
- 固定步长可用性：引擎 `Game.step()` = `director.tick(this._calculateDT(true))`（固定 `1/60`，`_startTime` 重置）；`Game.pause()` 停 pacer（不再 rAF tick），`resume()` 恢复。锁步可用 “`cc.game.pause()` + 自驱 `cc.director.tick(1/60)`”，但必须同时阻止 `UIInGame.update` 改 `gameSpeed`（否则下一 tick dt=0 或 1.5x）。
- `Math.random`：428 处 / 143 文件。Top：`levelController` 51（随机选关 `getRandom(ids)`、`StageModuleOptions.getRandom`、出怪列/行 `Math.floor(9*Math.random())`、`getRandomLnC` 调用点、阳光掉落计时 `SunCountdownRange*Math.random()`、`ChanceToReverse`、硬币/奖励等），`Zombie` 16，`ZombossMechZombie` 14，`Sunflower` 12（阳光飞溅速度/位置、`dropOneSunBomb`），`SkyZombossMechZombie` 11，`commonShot` 9，`LnC` 9，`Dandelion` 8，`PirateImpCannonZombie` 8 等。辅助函数全部走 `Math.random`：`ArrayGet.getRandom`（L77）、`ArrayGet.shuffle`（L84）、`ArrayGet.getRandomByWeight`（L106）、`ValueRange.getRandom`（L139）。**无任何可注入 RNG 抽象**。
- 其它非帧源：`Date.now` 6 处（LOD 失败时间/`last_played_time`/`last_victory_time` 等存档时间戳）、`new Date` 16 处（存档日期/LOD 刷新）、`setTimeout` 仅 `SoundManager`（等 `window.audioEngine`）、`setInterval` 仅 `TauriAudioAPI`；逻辑计时全部是 `schedule/scheduleOnce`（85 处，`levelController.sleep` 基于 `scheduleOnce`）。**无物理引擎**（`PhysicsSystem/RigidBody/Collider/Box2D` 0 处；`dropping` 用自写 `linearVelocity/bodyLinearVelocity/gravity`，`Character` 用 `height/depth` 与 `worldPositionX/Y` 手动运动），物理不构成障碍。
- 动画与逻辑耦合：dragonBones/`ArmatureDisplay`/`playAnimation` 共 1,567 处引用；`EventObject.FRAME_EVENT` 88 处（例：`Zombie.animationListener`、`ChiHole.animationListener`、`BeachZombossShark.animationListener`、`stickyriceTrap`、`Dandelion`、`levelController.bossHealthProgressBarParticle` 等）——攻击/生成/死亡/伤害等大量时机由动画帧事件驱动；`tween/.to/.by` 368 处（相机、UI、掉落飞行动画，均为表现或状态过渡）。
- **确定性判断**：不能用原样锁步。按障碍排序：① `dt` 实时且 `director.gameSpeed` 由本地暂停/superSlowed/2x/沙盒每帧改写；② 全局 `Math.random` 混用（逻辑+音效+粒子+相机抖动+奖励；任一本地表现调用顺序不同即分叉）；③ 逻辑绑在动画帧事件 + async 生成（`SpawnPlant`/`SpawnPlantByType` 内 `await resources.load`/`getPlantsInCard`/`scheduleOnce`），创建完成顺序可因加载/微任务而不同 → `CharacterManager.plantPool/Lane.zombies/LnC.plantInSquare` 顺序不同 → 遍历顺序不同；④ `currentPlayer.difficulty`（`difficulty = currentPlayer.difficulty + 3`）、`allowCheat`、`sandBoxModeOn`、`PocketUI`、`AutoPause`、`gamingSpeed`、`superSlowed`、`StartingSunBoost` 等本地档案/设置直接进入逻辑；⑤ 关卡/场景随机选择（`LevelPlay.setLevelData` 的 `getRandom(ids)`、`StageModuleOptions`、各 `readWave_*` 里随机列/行）需先由主机固定。**若做锁步，最小前置 = 固定步长 + 全局种子 RNG + 表现 RNG 隔离 + 输入定帧 + 预加载 + 档案统一；仍要改 async 生成顺序。**

## 5. 存档（Q5）

- `localStorage["PvZ2_PlayerProperties"]`（`PlayerProperties.ts` 导出 `UserDataDocument = "PvZ2_PlayerProperties"`）：值是 `AllPlayerProperties.allPlayers` 的 JSON 数组（多档），`AllPlayerProperties.currentPlayer` 为当前档，`savePP()` 全量写回，`getPlayer(index)` 读取。`PlayerProperties` 字段（构造 L184）：`name, version, worldkey, gem, ticket, sprout, coin, forceLevel("tutorial1"), features, github_level_paths, github_levels, experience, tutorial, level_of_the_day, plant_of_the_week, date, time, arcade_plant_decoding, yeti_spawned_today, zombieProps, plantProps, obtainedPlants[], player_upgrades, upgradeProps, obtainedUpgrades[], player_trophies, trophyProps, obtainedTrophies[], worldProgress[], levelProps, advancedLevels[], zengarden, cardDecks[], memorySeedChoose, memoryPlantChoose, difficulty, worldProps, player_dangerroom, player_dangerroom_minigame`。
  - 子结构：`LevelComplishmentData{levelID, progress}`（L88）；`PlantInPlayerProps{plantID, medal, progress, tutorialLevel, costume, costumes[], boost}`（L114）；`UpgradeInPlayerProps{upgradeID, progress, enabled}`；`TrophyInPlayerProps{trophyID, progress}`；`WorldInPlayerProps{worldID, unlocked, viewed, wmx, endlessProps, endlessMiniGameProps}`（L130）；`CardDeck{plants[], planttypes[], leader_index, name}`（L72）；`DangerRoomProperties{level, plants[], plants_choice, plantfood, mower[5], ...}`（L108）。
- `localStorage["PvZ2_Settings"]`（SettingWindow.ts `Bi="PvZ2_Settings"`，写入 L392，读取 L395）：`{AutoPause, MusicSpeedMax/Min, MusicVolume, SFXVolume, CardsLayer, LnCSelectionMode, AllowCheats, ShowKeyTips, PlantKeyTips, ShowFPS, Language, cursor, ClassicCardBG, CamelPlayedTime, PocketUI, AudioLoadMode, PlayerIndex, KeyBinds, ZombieAlert, AnimationFrameRate}`；`SettingWindow.ts` 静态默认 `allowCheat=true`（L671；若 `PvZ2_Settings.AllowCheats` 存在则被其覆盖），`SunCount._show` 只在 `!allowCheat && !sandBoxModeOn` 时把 “+” 按钮挪出屏幕。
- IndexedDB：`electronAPI.saveLevel/loadLevel/removeLevel/listLevels`（`tmpPatch.js`）→ DB `pvzge-github-levels` 的 `levels` store，保存 GitHub/本地导入关卡文本；`PlayerProperties.github_levels` 记录元数据（`last_played_time/last_victory_time/last_victory/comment`，L162）。
- 未发现密钥、token 或服务端凭证；也无联网请求（`fetch(`/WebSocket 0 处）。

## 6. 联机可行性对比与推荐（Q6）

### A) 主机权威 + 客机镜像/输入转发（推荐）

- **为什么**：不用碰 428 处随机和异步生成链；主机保留原版全部行为；唯一要写的是“快照导出 + 客机实体对账/插值 + 意图转发”。工作量集中在客机镜像层（每类实体一个适配器），可增量交付。
- **客机进入同一关卡**：`KeyListener.GoToWorldmap()` →（等 `worldMapScene`）`KeyListener.goToLevel([hostChosenLevelId], [], false, false)`；**不要传多 id**（`LevelPlay.setLevelData` 会 `getRandom(ids)`）。Host 必须下发：`levelId`、`FrontYard.CurrentLawnID` + `CurrentLawnProps`（`StageModuleOptions` 在 `module_SetLevelDefinition` 里随机，可能两端不同草坪）、`memoryPlantChoose`（Cards.readMemoryCards 用）、`currentPlayer.difficulty`、`StartingSunBoost`（升级项）。客机在 `goToLevel` 前写 `AllPlayerProperties.currentPlayer.memoryPlantChoose/difficulty`；进场景后若草坪不一致调 `FrontYard.changeLawn(hostLawnID, true, hostLawnProps, true)`（或 `changeLawnByRTID`）。
- **客机冻结本地模拟而保留渲染**：可行，且**不要用 `director.gameSpeed=0`**（会同时停 dragonBones 动画、tween、UI，画面全冻结）。推荐：
  1. 用 `Character.prototype.update` 与 `levelController.prototype.update` 的首行守卫（patch 成 `if (window.__pvzge?.frozen) return;`）。`Character.update` 本身有 `L.component.gameOver` 判断可作全局冻结（`LevelPlay.component.gameOver=true` 会冻结所有 Character 且 `levelController.update` 直接 return）——实测状态层可用，但语义上是败局，建议仍用显式 `frozen` 守卫，避免 `UIInGame.update` 把 `gameOver` 解读成结算。
  2. 保留 `ArmatureDisplay` 组件继续 `update`（动画照播）；镜像实体用 `host` 下发的动画名/进度驱动 `db.playAnimation(name, times)`；若不想让镜像实体的逻辑跑，`Character.disabled=true` 或上面的 `frozen` 守卫二选一（`frozen` 是全局的，进入游戏后统一生效即可）。
  3. 镜像层挂在 `cc.director.on(cc.Director.EVENT_AFTER_UPDATE)`，按 `__netId` 对账；位置用 `worldPositionX/Y` 或 `node.setWorldPosition`，插值 100ms 缓冲。
- **客机可在自己的 Cocos 场景中创建/更新节点**：可以（实测）。`Square.getLnC(2,2).SpawnPlantByType("sunflower", true, true)` 会真实实例化 prefab、进 `CharacterManager.plantPool`/`Lane.plantPool()`；僵尸用 `LnC.SpawnZombieByZombieType(type, style, true, offset)` 或 `LnC.SpawnZombie(...)`（两者都返回僵尸数组）；阳光 `sunflower.produceSun(value, pos, 0, false, ...)`（返回 `sun[]`）；也可以直接用 `droppings`/`Droppings` 池里的 prefab 实例化（`Droppings` 组件暴露 `sunSmall/sunMid/...` 模板、`layer`）。关键类/入口：`Square.getLnC(l,c)`、`Square.getLane(l)`、`LnC.SpawnPlantByType/SpawnZombieByZombieType/PlaceUIPlant`、`FrontYard`、`Droppings`、`ProjectileManager`、`levelController`、`UIInGame`、`SunCount`、`PlantFoodCount`、`Cards`、`CharacterManager`。
- **客机输入**：拦截 `UIInGame.prototype.onKeyDown/onMouseDown/onMouseUp/onMouseScroll`（不调原实现），把意图发主机；主机侧执行（与本地真实点击同一入口，保证扣阳光/冷却/任务统计一致）：
  - 选卡：`UIInGame.tryChangingIndex(i)`；种卡：`Square.getLnC(l,c).PlaceUIPlant()`（需先选好同一张卡；若按类型种：遍历 `cards.CFs` 找到 `Type===type` 的索引再 `tryChangingIndex(idx)` → `PlaceUIPlant()`）。
  - 铲子：`tryChangingIndex(-2)` → `LnC.removePlant()`；能量豆：`tryChangingIndex(-3)` → `LnC.plantfood()`；收阳光：对指定 `sun` 调 `collect()`（`Droppings.controller.sunPool` 里按 `__netId` 找）；割草机：`Square.getLane(l).mower.launch()`（`LawnMower` 组件 L89；也有 `onMouseDown()` L113）；暂停/加速/选卡 UI 可只做主机→客机单向显示。
  - 若允许“客机仅做大致交互”，直接 `SpawnPlantByType`/`setSunCount` 也能改状态，但会绕过扣费/冷却，**不推荐**。
- **快照字段（`__pvzge.state()`，10–20Hz）**：`{t:gamedTime, clock:{wave:currentWave, nextCD:NextWaveCountdown, started:gameStarted, won:gameWon, lost:gameLost, over:gameOver}, sun:SunCount.component.CurrentValue, pf:PlantFoodCount.component.plantFoodNum, cards:CFs.map(cf=>({type:cf.Type, sun:cf.SUNCOST, cooling:cf.ca.cooling, affordable:cf.ca.affordable, boosted:cf.BOOSTED, imitater:cf.isImitater, cd:...})), plants:[{id, type:Plant_Type, l, c, x, y, hp, tough, anim, fooding, dead, cat}], zombies:[{id, type:Zombie_Type, lane, l, c, x, y, hp, armors:[hp..], reversed, hypnotized, anim, existTime}], projectiles:[{id,type,x,y,height,anim}|可选], suns:[{id, value, x, y, height, mode, collected}], mowers:[{lane, x, used}], lawn:{id, props}}`。`id` = 实体 `__netId`。
- **必须的 `window.__pvzge` 接口**：
  - `mods`（已 import 的模块：`levelController/SQUARE/LnC/Lane/CharacterManager/Plant/Zombie/UI/Cards/SunCount/PlantFoodCount/FrontYard/Droppings/Projectiles/KeyListener/Levels/PlayerProperties/Character`）；`role:'host'|'client'`；`frozen`；`netId(obj)`。
  - `state()` / `clock()` / `entities()` / `apply(snapshot, opts)` / `exec(cmd)` / `startMirror(levelId, cfg)` / `freeze(bool)`。
  - 事件：`on('snapshot'|'intent'|'levelStart'|'levelEnd', cb)`；传输适配：`transport.send(obj)` / `transport.onmessage(obj)`（WebSocket / WebRTC DataChannel / 同机验证可用 `BroadcastChannel`；**浏览器端 `electronAPI` 没有网络 API，需用户脚本注入传输层**）。
  - 调试：`cmd(...)`、`toConsole()`、`dumpPools()`。
- **最小 patch 清单**（全都可在注入脚本里运行时 monkey-patch，不必改仓库源码）：
  1. 注入 `net-bootstrap.js`（在 `assets/main/index.js` 执行后、`mainScene` 加载后）：`System.import` 各模块 → 定义 `window.__pvzge`。
  2. 包装 `CharacterManager.ts` 导出的 `PlantPool.registerPlant`、`ZombiePool.registerZombie`、`Projectiles.ts` 的 `projectile.registerProjectile`、`Droppings.ts` 的 `droppings.registerSun`：赋 `obj.__netId = ++seq`（`delete*` 不用改，按池子成员差集判定消失）。
  3. `Character.prototype.update`、`levelController.prototype.update` 头部加 `if (window.__pvzge?.frozen) return;`（或包装原函数）。
  4. 客机拦截 `UIInGame.prototype.onKeyDown/onMouseDown/onMouseUp/onMouseScroll` → 生成意图；主机 `exec` 落到 `tryChangingIndex/PlaceUIPlant/removePlant/plantfood/collect`。
  5. 客户端镜像渲染挂在 `Director.EVENT_AFTER_UPDATE`；对每个 `__netId`：新实体 → `LnC.SpawnPlantByType`/`SpawnZombieByZombieType`/`produceSun` 创建并记录；已有 → 写位置/血量/动画；消失 → 从池删除 + `node.destroy()`；可选延迟补偿/插值。
  6. 关卡入口统一：客户端写 `memoryPlantChoose/difficulty`、同步 `lawn`；`LevelPlay.setLevelData` 只传单个 host 选定 id。
  7. 客机 UI 防误触：客户端 `frozen` 后可禁用本地点选（或拦截 `LnC.onMouseDown` 不发本地调用）。

### B) 确定性锁步（结论：不推荐，除非后续重写）

- 必需改造：① 固定步长：`cc.game.pause()` + `director.tick(1/60)`（或 `cc.game.step()`），同时 patch `UIInGame.update` 不再写 `director.gameSpeed`（或强制 `paused=false, gamingSpeed=1`）；② 在 `main` 模块执行前替换 `Math.random` 为可播种 PRNG（如 `mulberry32`），每关由主机下发 seed；**并把表现层随机隔离**（音效数组、粒子、相机抖动、音频随机选曲等），否则调用顺序差异即分叉；③ 输入定帧（所有意图 `{tick,cmd}`，延迟 N tick 同时应用）；④ 预加载全部关卡/植物/僵尸 prefab，屏蔽 `await resources.load` 造成的完成顺序差异（或把这些 async 生成改同步）；⑤ 统一 `currentPlayer` 的 `difficulty/obtainedPlants/upgrades`、`allowCheat=false`、`sandBoxModeOn=false`、`PocketUI`、`StartingSunBoost`，固定 `StageModule` 与关卡 id；⑥ 实体创建顺序必须一致（`CharacterManager.plantPool`、`Lane.zombies`、`LnC.plantInSquare` 的遍历顺序决定 update/伤害顺序）；⑦ `FRAME_EVENT` 动画事件在相同固定 dt 下需保持完全一致（dragonBones 由 `ArmatureDisplay.update(dt)` 推动，理论上可行，但动画切换由逻辑触发，循环依赖需验证）。
- 只有满足 ①–⑦ 才可能跑锁步；其中 ②③④⑥ 的改动深度远超 A，且 `Math.random` 遍布 143 个文件，回归成本高。**建议：先 A 上线，再评估 B。**

## 7. 隐藏能力与调试入口（Q7）

- 全局对象：无 `GM`/`cheat`/`debug`/`window.__*` 业务全局；`globalThis` 0 处；`EventTarget` 0 处；`dispatchEvent` 1 处（`KeyListener.onWindowFocused` 合成 focus 事件）。`window.electronAPI`（`tmpPatch.js`）仅浏览器替代：`window/setSize/center/quit/openUrl/getCurrentResolutionSync/captureScreenshot/onWindowFocused/onWindowUnfocused/saveLevel/loadLevel/removeLevel/listLevels/isFullScreen/fullScreen/enterFullscreen/exitFullscreen`（**`openDevTools/closeDevTools/toggleDevTools` 恒 false**）；大量 `electronAPI.getVersionInfo/openGithubWindow/onGithubPlayLevel/...` 在浏览器中为 `undefined` 被可选链跳过。`window.audioEngine`（TauriAudioAPI 的音频引擎，`site/` 未含相应脚本）、`window.spriteFrame`、`window.waiting` 是零散实现。
- 既有作弊/沙盒面：`Setting.allowCheat`（默认 true）→ `SunCount` 的 “+” 按钮 `onAddDown`（左键 `SunAdd(1000)`、右键 `SunDec(1000)`）、`PlantFoodCount.addButton`、`ShovelUIController`；`SandBoxMode`（关卡数据或 `SandBoxLevelSettingWindow`）→ `LevelPlay.sandBoxModeOn` + `Square.allLnCSpawnPlant(type)`/`foodAllPlants`/`shovelAllPlants`、Ctrl+1..8 全图种卡、Ctrl+K 清屏、`fe.SpawnRandomZombies()`（沙盒出怪）等；`UIInGame.onKeyDown` F10 → `LevelPlay.component.showDebug`（`debugLabel` 显示 “Advanced Time” + `getLevelSchedulerDescriptions()`）；`KeyListener.ctrlDown/shiftDown/altDown`、`KeyListener.cp`、`KeyListener.isInGame`、`LevelPlay.sandBoxModeOn`、`UI.ts` 导出的可变绑定 `gamingSpeed`/`superSlowed`（`e("superSlowed", !Wt)` 等）都可在 console 改；`ArcadeDecodingPlants` Ctrl+Shift+Alt+P 打印 `CodePlants`。
- 模块级注入入口：`System.import("chunks:///_virtual/<Name>.ts")` 返回模块命名空间（**实测**，同一模块多次 import 返回同一对象，如 `LevelPlay` 同一引用；`CharacterManager.ts` 额外导出 `PlantPool/ZombiePool/TombPool/...`；`levelController.ts` 还导出 `levelController, LevelPlay, playLevel, playGitHubLevel`；`UI.ts` 导出 `UIInGame, gamingSpeed, superSlowed`；`Droppings.ts` 导出 `Droppings, droppings`；`Projectiles.ts` 导出 `projectile, PrjFunctions, projectileRes`；`KeyListener.ts` 导出 `KeyListener`）。`System.registerRegistry` 保存未实例化模块的 `[deps, declare]`。
- 引擎注入点：`cc.director.gameSpeed`（每帧可改）、`cc.game.pause()/resume()/step()`、`cc.director.tick(dt)`、`cc.director.on(cc.Director.EVENT_BEFORE_UPDATE|EVENT_AFTER_UPDATE|EVENT_BEGIN_FRAME|EVENT_END_FRAME, cb)`、`cc.director.getScene()`、`cc.find()`；Cocos 事件 `input.on(KEY_DOWN/KEY_UP)`、`node.on(Node.EventType.MOUSE_*)`、dragonBones `db.on(EventObject.FRAME_EVENT)`。
- `site/` 里没有发现任何对战/联网代码；`PvPScene.ts` 空壳。

## 8. 可直接在浏览器 console 运行的探测表达式（Q8，已实测）

```js
// 0) 模块与场景
(await System.import('chunks:///_virtual/levelController.ts')).LevelPlay.component && 'inGame OK'
cc.director.getScene().name; cc.find('Canvas').children.map(c => c.name)
cc.director.gameSpeed; cc.game.frameTime; typeof cc.game.step

// 1) 进关（先世界地图，再进埃及第 1 关；必须等场景切换）
const K = await System.import('chunks:///_virtual/KeyListener.ts');
await K.KeyListener.GoToWorldmap();                         // 等 cc.director.getScene().name === 'worldMapScene'
await K.KeyListener.goToLevel(['egypt1'], [], false, false); // 等 'inGameScene'，等 ~10s 初始化

// 2) 关卡状态与波次
const LC = await System.import('chunks:///_virtual/levelController.ts');
const c = LC.LevelPlay.component;
({ name: c.levelNameString, started: c.gameStarted, wave: c.currentWave, waves: c.waveManagerProps.Waves.length,
   nextCD: c.NextWaveCountdown, t: c.gamedTime, sun: (await System.import('chunks:///_virtual/SunCount.ts')).SunCount.component.CurrentValue });
c.gameStart(); // 直接开战（会 spawnMowers + 启动波次）

// 3) 格子/池子
const SQ = await System.import('chunks:///_virtual/Square.ts');
SQ.Square.getAllLnC().length;                                // 45
SQ.Square.getLnC(2, 2).getAllPlants().map(p => p.Plant_Type);
const CMm = await System.import('chunks:///_virtual/CharacterManager.ts');
const cm = cc.find('CharacterManager').getComponent(CMm.CharacterManager);
({ plants: cm.plantPool.length, zombies: cm.zombiePool.length, hypno: cm.hypnoZombiePool.length });
SQ.Square.getLane(0).zombiePool().length;

// 4) 注入种卡 / 生成僵尸 / 改资源
await SQ.Square.getLnC(2, 2).SpawnPlantByType('sunflower', true, true);  // 实测返回 Plant
const UI = await System.import('chunks:///_virtual/UI.ts');
UI.UIInGame.component.tryChangingIndex(0);                   // 选 0 号卡（需 seedbank 已建；CFs 为空则切不了）
SQ.Square.getLnC(1, 3).PlaceUIPlant();                       // 等价点击种植（扣阳光/冷却）
SQ.Square.getLnC(3, 7).SpawnZombieByZombieType('basic', undefined, false, 0.5);
(await System.import('chunks:///_virtual/SunCount.ts')).SunCount.component.SunAdd(50);
SQ.Square.getLane(0).mower;                                  // 割草机对象

// 5) 帧/时间/RNG 探测
const oldRandom = Math.random; Math.random = () => 0.5;      // 可播种 PRNG 的替换点（全局）
cc.game.pause(); cc.director.tick(1/60);                     // 固定步长（注意 UI 每帧写 gameSpeed）
```

## 9. 产物与备注

- `analysis/modules/*.js`（661 拆分模块原文）、`analysis/modules_index.json`（名称/字节/依赖/原始偏移）、`analysis/pretty/*.pretty.js`（格式化；行号为本文引用）、`analysis/beautify.py`（仅换行/缩进，非语义变换，可能对正则字面量有轻微破坏，逻辑以原文为准）。
- `analysis/probe_runtime.mjs`（首屏/引擎探测）、`probe_runtime2.mjs`（mainScene、System.import）、`probe_runtime3.mjs`（worldMap→goToLevel→gameStart→SpawnPlantByType）、`probe_runtime4.mjs`（池子、时间推进、UI 选卡失败原因）、`probe_runtime5.mjs`（CharacterManager.getComponent 与 plantPool 验证）；`analysis/shot*.png`。
- 实测环境：Chromium headless（`--no-proxy-server --use-angle=swiftshader`），加载时长 ~11s 到 mainScene；`GoToWorldmap` 后需等 `worldMapScene`（约 1–4s）再 `goToLevel`；从 mainScene 直接 `goToLevel` 因 `LevelJsonAssets.cp` 未初始化会失败（已复现）。
- 未做的事：未改仓库业务文件；未做真实双端联机原型（仅给出接口/补丁清单与已验证注入点）；LOD/GitHub 关卡、ZenGarden、竞技场解码等分支未展开。
