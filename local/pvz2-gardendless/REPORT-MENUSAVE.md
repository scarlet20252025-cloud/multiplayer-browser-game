# PvZ2 Gardendless · 菜单/存档/商店/结算 分析报告（REPORT-MENUSAVE）

> 范围：`local/pvz2-gardendless/site`（0.16.31，Cocos 3.8.4，`web-mobile`）。只读技术分析，未改仓库业务文件与 `coop.js`。
> 方法：读 `analysis/pretty/*.pretty.js`（行号均指 pretty 版）+ Playwright(msedge headless) 真机实测。脚本：`analysis/menu_probe1..8.mjs`；输出：`analysis/shots/*.json`、`*.log`、`菜单_*.png`、`地图_worldMap_*.png`、`商店_storeScene.png`、`结算_awardScene.png`、`关卡_egypt1_点节点进入.png`。
> 注意：REPORT-GAMECODE 说“`Setting.allowCheat` 默认 true”只对静态默认值成立（SettingWindow.ts L671）；`onLoad`（L504-505）用 `PvZ2_Settings.AllowCheats` 覆盖，**全新存档实测为 false**。

## 1. 存档系统

### 1.1 存储位置（实测 fresh：localStorage 只有 2 个键）
- `localStorage["PvZ2_PlayerProperties"]`：`PlayerProperties.ts` L107 `UserDataDocument`，值为 **`AllPlayerProperties.allPlayers` 数组 JSON**（多档）；实测初始 7608 bytes，1 个玩家。
- `localStorage["PvZ2_Settings"]`：`SettingWindow.ts` L384-406 `Setting`（`Bi="PvZ2_Settings"`），对象 JSON；实测初始 1907 bytes。
- IndexedDB `pvzge-github-levels`（DB）/`levels`（store）：只存 GitHub/本地导入关卡文本（`tmpPatch.js`），不是进度。
- 无定时自动保存；也没有房间/服务器存档概念（房间存档见 §6.4）。

### 1.2 `PvZ2_PlayerProperties[i]` 字段（PlayerProperties.ts L183-185 构造，实测 fresh）
```
name:"New Player", version:"0.16.31", worldkey:0, gem:0, ticket:0, sprout:0, coin:0,
forceLevel:"tutorial1",                 // 主菜单 Play 的目标：非空→直达该关；""→世界地图
features:{feature_lod,feature_zengarden,feature_almanac,feature_coins,feature_worldmap,
          feature_worldkeys,feature_plantfood,feature_powerup,feature_store} // 全 false
github_level_paths:[], github_levels:{}, experience:0,
tutorial:{plantfood,worldmap,worldkey,almanac_open,almanac_intro,zengarden_open,zengarden_intro,
          store_open,store_intro,premium_light_up,premium_bring_out,premium_unlock}, // 全 false
level_of_the_day:{date_changed:true,finished:false,events:{}},
plant_of_the_week:{current_plant:"",last_read_time:{date,month,year},plants_read:[]},
date:{date,month,year,lunar_date,lunar_month,lunar_year,hour,minute,second,plantCostumeToday:[]},
time:<ms>, arcade_plant_decoding:{played_today:false,gem_today:0,max_base_count:5,max_code_count:4},
yeti_spawned_today:false, zombieProps:{},                       // zombieCODENAME→{progress}
plantProps:{peashooter:{medal:false,progress:1,tutorialLevel:0,costume:-1,costumes:[],boost:0},...},
player_upgrades:{}, player_trophies:{},
levelProps:{"tutorial1":{progress:0},...},                      // levelID→{progress 0..4}
zengarden:{sprout:0,slotsInMain:[],slotsInMushroom:[],slotsInBeach:[],slotsInNight:[],
           plantsInMain:[],plantsInMushroom:[],plantsInBeach:[],plantsInNight:[],plantInCart:null},
cardDecks:[], memoryPlantChoose:[], difficulty:3,
worldProps:{0..27:{unlocked:false,viewed:false,wmx:0}, currentWM:0, worldChooserPos:0},
player_dangerroom:{chooser/egypt/...:{level:1,plants:[],plants_choice:null,plantfood:0,mower:[true×5],plantChosen:false}},
player_dangerroom_minigame:{chooser:{level:1},...}
```
- `getPlayer` 迁移后 `obtainedPlants/obtainedUpgrades/obtainedTrophies/upgradeProps/trophyProps/advancedLevels/worldProgress/memorySeedChoose` 被转成 `plantProps/player_upgrades/player_trophies/levelProps/worldProps` 并置 undefined（JSON 中消失）；**文档/同步一律用 `plantProps/player_upgrades/player_trophies/levelProps/worldProps`**。
- 进度枚举 `LevelProgress`（L83-87）：0 locked / 1 unlocked_neverPlayed / 2 unlocked_played / 3 unlocked_willbeFinished / 4 finished；`PlantObtainProgress`（L117-121）：0 locked / 1 obtained_toBeUnlocked / 2 obtained。
- 初始 `levelProps` 只有 tutorial1..4(0)、egypt1/2/5/6/7(0)；`worldProps` 28 项全 false；初始 `plantProps` 4 个（peashooter/sunflower/wallnut/potatomine progress=1）。
- 子结构：`LevelComplishmentData{levelID,progress}`（L88）、`PlantInPlayerProps{plantID,medal,progress,tutorialLevel,costume,costumes[],boost}`（L114）、`UpgradeInPlayerProps{upgradeID,progress,enabled}`、`WorldInPlayerProps{worldID,unlocked,viewed,wmx,endlessProps,endlessMiniGameProps}`（L130）、`CardDeck{plants,planttypes,leader_index,name}`（L70）、`GitHubLevelInPlayerProps{last_played_time,last_victory_time,last_victory,comment}`（L162）。

### 1.3 `PvZ2_Settings` 字段（SettingWindow.ts L177-178 默认；`Setting.saveSettings` L387-393）
`AutoPause, MusicSpeedMax=1, MusicSpeedMin=1, MusicVolume=1, SFXVolume=1, CardsLayer=0, LnCSelectionMode=0, AllowCheats=false, AnimationFrameRate=0, ShowKeyTips, PlantKeyTips, ShowFPS=false, Language=0, cursor=0, ClassicCardBG=false, CamelPlayedTime, PocketUI=false, PlayerIndex=0, AudioLoadMode=1, KeyBinds{约60键}, ZombieAlert`。
- `PlayerIndex` = `allPlayers.indexOf(currentPlayer)`（保存时写）；`mainScene.onLoad` L294-295 读它并 `AllPlayerProperties.getPlayer(n, true)`。
- `Setting.currentSetting` 有内存缓存 `_currentSetting`（L399-401）；`saveSettings` 调用点 28 处（SettingWindow 各开关、PauseScreen、SoundsController、PlayerSelector 切/删档、UI.cardsLayer、levelController camel 计时等）。

### 1.4 加载/保存/切档/导出导入（关键函数）
- `AllPlayerProperties.getPlayer(index, showUpdate)`（PlayerProperties.ts L204-217）：读 `PvZ2_PlayerProperties` → `allPlayers=JSON.parse`；越界/为空则 new 玩家 + push "New Player"；`currentPlayer=allPlayers[index]`；迁移/补齐各 Props；`updateAllWorldProgress()`；`refreshZenGardenPlants()`；`compareVersions` 时 `mainScene.showUpdates()`；写 `version/time`；**末尾 `savePP()`**。
- `AllPlayerProperties.savePP()`（L200-203）：`localStorage.setItem("PvZ2_PlayerProperties", JSON.stringify(allPlayers.concat()))` —— 全量覆盖写**整个数组**（所有档）。
- 保存频率：**每个改存档的入口立即 savePP**（升级/解锁/货币/关卡进度/购买/切场景等，见下）；`mainScene.start()` 末尾、`WorldMap.onDisable`、`WorldMap.unlock/pushPath`、`WorldMapChooser.currentI` setter、`Store.switchPage`（`TicketCount.readNextWeek` 调 `savePP`）、各 `CurrencyCount.onValueSet` 等。无防抖。
- 切档：`PlayerSelector.changePlayer(e)`（PlayerSelector.ts L271-273）→ `AllPlayerProperties.getPlayer(e)` + `Setting.saveSettings()`；`mainScene.update` 每帧把 `currentPlayer.name` 写到 `playerNameLabel`。
- 导出（完整单档 JSON）：`PlayerSelector.cp.exportPP()`（L237-239）→ `SettingWindow.createExportElement(currentPlayer, name+"(v"+version+")")`（L255-275，`JSON.stringify(obj,null,"\t")` + Blob 下载）。导出的是**单个 PlayerProperties 对象**，不含设置；整个数组可直接读 localStorage。
- 导入：`PlayerSelector.importPP()`（L240-242）→ `SettingWindow.createImportElement(cb)`（L276-301，`input#fileInput accept=.json,.json5`，JSON5 解析）→ `importPP` 回调（L76-79）：`allPlayers.push(obj); savePP(); PlayerSelector.cp.restartPlayerLabels()`。程序化导入=向 `allPlayers` push/替换后 `savePP()`（或直接 localStorage 整体替换数组）。
- **整体替换存档后如何生效**：写 `localStorage["PvZ2_PlayerProperties"]`（数组）+ 可选 `PvZ2_Settings.PlayerIndex`，然后 `AllPlayerProperties.getPlayer(idx)`（不刷新 UI，需重进/重载）或 `page.reload()`；实测 reload 后 `mainScene.onLoad` 按 `PlayerIndex` 读档，`mainScene.start()` 再做教程/特性修正。若只改内存：改 `AllPlayerProperties.currentPlayer` 字段后 `savePP()`；主菜单名字每帧自动刷新；世界地图/商店货币组件**不会自动刷新**，需重进场景或赋值 `component.value=n`（setter→onValueSet→savePP）；`Setting` 缓存 `_currentSetting` 需 `saveSettings()` 或重载。

### 1.5 实测：改存档→重载验证（menu_probe2/3/4/7）
- 写回 `tutorial1..4=4, egypt1=4, forceLevel="", features.*=true, tutorial.*=true, worldProps[*].unlocked/viewed=true, currentWM=0, coin=99999, gem=500, worldkey=10` 后 reload：名字变 HostTest；`mainScene.start()` 把 `tutorial1..4` 强制改回 **3**（因为 egypt1.progress>0，mainScene.ts L395-396）；`feature_coins=true`；`forceLevel` 保持 `""`。
- Play → `worldMapScene`：因 `feature_worldkeys && !tutorial.worldkey` → 进**世界选择器**；`WorldMapChooser.onEnable` 把 `tutorial.worldkey=true` 且 `worldChooserPos++`（L214-215）并 savePP。
- 进入 Egypt 世界地图：`WorldMap.init` 对 `startingLevels`（egypt1）与 `_finished` 相邻岛执行 `unlock()` → 把 `levelProps` 中后续关卡从 0 改 1（实测 `egypt9..egypt35`、`squash0=1` 等被写入 0/1，Egypt 岛 63 个、关卡节点 41 个）；`WorldMap.start()` 会为 41 个关卡 id 懒创建 `levelProps` 条目（`getLevelProgressByID`，L341-346，内部 `savePP`）。**进世界地图本身就会改存档，且随世界/进度不同而变**。
- 商店浏览：`StoreCommodity.readCommodity` 对每个植物调 `getPlantProgressByID`，为全部 41 个植物懒创建 `plantProps`（progress 0）并 `savePP`（实测 `plantProps` 键数 4→45）；这是**隐藏的写存档副作用**，需要 host/guest 以 host 存档为权威。

## 2. 主菜单（mainScene）

- 场景 `mainScene`；组件 `mainScene` 挂在 `Canvas`（**没有** `mainScene.cp` 静态；`cc.find('Canvas').getComponent(M.mainScene)`；静态字段 `version/gameOpened` 用 `M.mainScene.version`）。`Canvas` 子节点（probe1）：`mainScreenBg, ScreenCover, SettingButton, UpdateButton, ExitButton, PlayerSelectorButton, PlayButton, ppButton(inactive), InfoButton, SettingWindow, NPC_Controller, ScreenSlash, Camera, LoaderFlower, PlayerSelector, GamingTips, FPSLabel`。
- 按钮（`cc.Button.clickEvents` 实测，target=Canvas，comp 为空→Canvas 上的组件；handler 是 mainScene 方法名）：
  | 节点 | 位置(world) | handler | 动作 |
  |---|---|---|---|
  | PlayButton | (512,59.5) | `goToGame` | 若 `settingsShown||playersShown` 直接 return；否则 `KeyListener.darken()` → `getForceLevel()` 非空→`goToLevel([forceLevel],[],false,false)`，否则 `GoToWorldmap()`（mainScene.ts L120-149） |
  | SettingButton | (989,35) | `setting` | 切 `settingWindow.active`（SettingWindow.ts 设置面板） |
  | UpdateButton | (934,35) | `updates` | `showUpdates()`+`fetchForUpdate()`（electronAPI markdown/检查更新） |
  | ExitButton | (35,35) | `quit` | `ElectronAPI.quit()`（浏览器无操作） |
  | PlayerSelectorButton | (512,143) | `players` | 切 `playersWindow.active`（PlayerSelector 多档窗口） |
  | ppButton（默认隐藏） | (824,35) | `pp` | 打开 `PlayerPropertiesWindow`（显示 currentPlayer JSON 的 EditBox，L64-66） |
  | InfoButton | (52,554) | `info` | `openMarkdownWindow(docs/about...)` |
- 键盘：onLoad 里 SPACE→`goToGame()`（L287）；start 里 ESC/ENTER/SPACE 关设置/玩家窗口。
- `mainScene.start()`（L356-397）另做：隐藏玩家/设置窗；`S.getFeatureProps(); S.getLevelProgressByID("tutorial1")...` 决定 `forceLevel`（tutorial1→2→3→4 未完成时强制设置）；`egypt1.progress>0`→tutorial1..4=3、feature_coins=true；`egypt1>=3`→feature_plantfood/worldmap=true；`egypt5>=3`→feature_powerup/zengarden；`egypt6>=3`→feature_store；`egypt7>=3`→feature_lod；`egypt2>=3`→feature_almanac；`savePP()`。
- 没有“继续/退出游戏”存档逻辑；`goToGame` 只读 `forceLevel`。**主菜单显示的数据只有 `playerNameLabel=currentPlayer.name`**（update L322，每帧），以及玩家列表（名字、非当前档的日期）；不显示金币/钻石/等级。guest 同步主菜单：写 `currentPlayer.name`（自动刷新）、`forceLevel`（决定 Play）、`features/tutorial`（决定弹窗/按钮/引导）、`SettingWindow`/`PlayerSelector` 开关状态、`PlayerIndex`（切档才需 getPlayer）。
- “About This Update”弹窗：由 `mainScene.showUpdates()`/`electronAPI.openMarkdownWindow` 的 DOM `dialog.game-dialog`（site/game-dialog.js，`dialog[open] .game-dialog-close`）实现，仅在版本比较变化时触发；coop 已有 `dismissDialogs` 处理。

## 3. 世界地图 / 选关

- 场景 `worldMapScene`；组件静态 `worldMapScene.component`（L294 onLoad 赋值）。Canvas 子节点（实测）：`WMLower, background, MouseListener, WM, WheelListener, WMChooserSlot, LODEntrance, QuestionEpic, background_cover, Buttons, WorldDescriptionWindow, ArcadeWindow, SettingWindow, NPC_Controller, Camera, TutorialEpicLevels, TutorialPremium, LoaderFlower, GamingTips, FPSLabel`。`Buttons` 下：`Guthub_BG(handler github), exitButton(exit), settingButton(setting), arcadeButton(arcade), almanacButton(almanac), zengardenButton(zengarden), WorldKeyCount, CoinCount, GemCount, TicketCount, storeButton(store)`；顶部货币节点是纯 Label 组件（**没有** cc.Button；`WorldKeyCount.buyKey`/`TicketCount.buyTicket` 未被任何 clickEvents 引用，像遗留/调试）。
- `WorldMapSceneDisplayEnum`（PlayerProperties.ts L133-137）：`chooser=0, egypt=1, pirate=2, cowboy=3, future=4, dark=5, beach=6, iceage=7, lostcity=8, epic=9, eighties=10, dino=11, modern=12, kongfu=13, epic_egypt..epic_kongfu=14..25, sky=26, epic_sky=27, amount=28`。`WMSlot`=世界地图容器；`WMChooserSlot`=选择器容器。
- `worldMapScene.start()`（L440-449）：`t=getTutorialProps, n=getFeatureProps; i=!t.worldkey&&n.feature_worldkeys; r=!t.worldmap&&n.feature_worldmap; r&&(t.worldmap=true); o = r ? egypt : i ? chooser : getWorldProps().currentWM; switchWM(o)`；按钮可见性：`feature_zengarden/almanac/store` 为 false 时隐藏对应按钮；`this.settingWindow` 先开再关、arcade 先开再关。
- `switchWM(displayEnum, willGoToLevel?, willGoToPlant?)`（L359-410）：`isBusy()==false` 才执行；`tween` 淡出 → `unloadWM()`（销毁 WMSlot/WMChooserSlot 子节点、`plants.unloadPlantsInCard()`）→ `loadWM(t)`（`resources.load("worldmaps/"+wmfs[t].RESNAME+"WORLDMAP")`）→ `currentWM = c.getComponent(WorldMap)`（**chooser 时为 null**）→ 设置 MapProps、可选定位 willGoToLevel/Plant、`init()`、`setEpicButton`；最后 `getWorldProps().currentWM=t; savePP()`。`wmfs` 来自场景 `worldmapFeaturesJson.json.WORLDMAPS`（实测 28 项：RESNAME/CODENAME/DIFFICULTY/LEVELS 数，如 Egypt 41、Pirate 41、LostCity 44、Modern 54）。
- `exit()`（L221-256）：`isBusy()/wmSwitchingTween` 时 return；`worldProps.currentWM != chooser(0)` 时：unlockWindow 可见→shutDown；设置打开→setting()；arcade 打开→arcade()；否则 `switchWM(chooser)`；处于 chooser → `darken()`+`GoToMain()`。ESC 同 exit（onLoad L312-323）。
- `isBusy()`（L127-130）：`npc_controller.CurrentFlow?.length>0 || currentWM?.busy || almanacPointed || storePointed || zengardenPointed`。`worldMapScene.willGoToLevel / willGoToPlant` 为静态（L503）。
- `WorldMap` 组件（L569-829）：字段 `isEpic, levelIslands(WorldMapIsland[]), atNight, levelNodeLayer, levelPathLayer, MapProps, islandParent, levelParent, levelNodes[], startingLevels[], farIslands[], displayEnum, busy`。`init()`（L666-735）为每个 island 实例化节点（normal/gargantuar/minigame 等）；`startingLevels` 且 `worldProgress[displayEnum].unlocked` 的 island 调 `unlock()`；等 2s 后 `laterStart()`；`judgeNarrative()` 若 `!worldProgress[display].viewed && unlocked` 触发 INTRO NPC flow。
- `WorldMapIsland`（`WorldMap.ts` L234 起）：字段 `islandDisplay(0 level/2 plant/…), islandNode, levelJsonsID[], epicLevelJsonsID[], levelNodeName, levelJsonsID, _unlocked/_finished/_willPush, _levelNode, _levelNodeDB, _plantIcon, _commodity`；`start()`（L237-331）按 `levelProps[最靠后关卡].progress` 设 `_unlocked/_finished/_willPush` 与节点动画：0 locked→IdleUnopen；1/2→IdleUnfinish+_unlocked；3→_willPush+IdleUnfinish；4→IdleFinished+_unlocked+_finished。
- **点击关卡节点**（L282-302）：`_levelNode.getChildByName("listener").on(TOUCH_END)` → 若 `npc_controller.CurrentFlow.length>0` return；若 `!_unlocked && !_finished` return；否则 `sounds.playLevelEnter()` + `KeyListener.goToLevel(levelJsonsID)`（**只传第 1 参**，withSplash 默认 true，其余默认）。`goToLevel(levelIDs, nextIDs=[], withSplash=true, o=false, ghLevelName)`（KeyListener.ts L611-660）：检查 `screenColorTweening`（为 true 则 return）→ `LevelPlay.setLevelData(ids)`；withSplash 时 darken+预载音乐，然后 `GoToGame(levels, o, gh)`；`GoToGame` → `GoToScene("inGameScene", !playSplash)`。**node tree 实例**：`normalLEVELNODE{display,title,listener}`，还有 `minigameLEVELNODE`、`gargantuarLEVELNODE`，listener 都有 TOUCH_END。
- **世界选择器**（`WorldMapChooser` 在 `WMChooserSlot` 的 `WorldmapChooserWORLDMAP` 节点上）：`WorldMapIcon{node, enterable, enterTo, atNight, _unlocked, x}`；`onLoad` 遍历 `icons`，节点 `TOUCH_START` 记录 `currentI`、`TOUCH_END`：`dist=|icon.x - mid.x|<5` 且 `_unlocked` → `worldMapScene.component.switchWM(enterTo)`（否则 `showWorldDescription(icon, +(currentPlayer.worldkey)>0)`）；点击未解锁世界 → `WorldUnlockWindow` 弹出，需 `currentPlayer.worldkey>0`，其 `unlockWorld()` 调 `WorldKeyCount.component.decKeyCount(1)`（`value--`→`onValueSet` 写 `currentPlayer.worldkey`）+ `AllPlayerProperties.unlockWorld(display)`（`worldProps[t].unlocked=true` + savePP）。
- `WorldMapChooser.currentI` setter（L256-273）：tween iconParent 0.2s，写 `worldProps.worldChooserPos=e`、`savePP()`；`onEnable` 在 `feature_worldkeys && !tutorial.worldkey` 时置 `tutorial.worldkey=true`、`worldChooserPos++`、提示。
- 滚屏/拖拽：`WorldMap.mapX` setter（L780-790）写 `worldProps[displayEnum].wmx`；`MouseWheel`（`0.2*e.getScrollY()` 调 `moveBy`）；`worldMapScene.MouseWheel/TouchMove` 转发给所有 WorldMap；`WorldMap.TouchMove(e)` 用 `e.getDeltaX()*node.worldScale.x`。
- **`UnlockAll`**：不存在全局设置/存档字段。`LevelPlay.UnlockAll`（levelController.ts L1431 构造=false；getter L1358-1359）只由关卡定义 `UnlockAll`/沙盒（L5590/5634）置 true，作用仅是选卡时全植物可选（Cards.ts L281/284），**不解锁世界/关卡**。`PlayerSelector.fixPlayerProperties`（L134-186）是“修复存档”（补发已完成关卡的 features/首通奖励），不是 UnlockAll。
- **能否 host 主菜单 Play→世界地图→选关**：能。实测：`tutorial1..4` 完成 + `forceLevel=""` + `features.feature_worldmap=true` 时 Play 进世界地图；要让选择器出现需 `feature_worldkeys=true` 且 `tutorial.worldkey=false`（首次进入会自增 worldChooserPos，或用 `worldProps.currentWM=1` 直进埃及）；世界图标需 `worldProps[enterTo].unlocked=true`；关卡节点需 `levelProps[id].progress>=1`（或者进度=4 已完成也解锁）。也可跳过解锁直接 `switchWM(displayEnum)` 或 `KeyListener.goToLevel([levelId])`（**但必须已进过一次 worldMapScene，使 `LevelJsonAssets.cp` 初始化**；否则 `goToLevel` 抛 `Cannot read properties of undefined (reading 'getLevelJson')`）。
- 实测（probe4/7/8）：埃及地图实测 63 个 island、41 个 levelNodes；`egypt1` 节点 world (512,320)、listener 可 `emit('touch-end',{})` 或合成鼠标点击 (640,360)；进入后 ~3–5s 到 `inGameScene`（`LevelPlay.thisLevelsID==["egypt1"]`，`levelNameString="Ancient Egypt - Day 1"`）。开场/选卡 10s 后 `gameStarted=false`。

## 4. 商店（`storeScene`）

- 入口：世界地图 `Buttons/storeButton`（`cc.Button` handler `store`，L198-220）→ `darken()` + `KeyListener.GoToStore()`（KeyListener.ts L412-440：LastScene=CurrentScene，CurrentScene=`GoToStore` 闭包，`GoToScene("storeScene")`）。主菜单没有商店按钮。退出：`Store.exit()`（L119-136）→ darken + `KeyListener.GoToLastScene()`（回进店前场景；实测世界地图进→退出回 `worldMapScene`）；ESC 同 exit（onLoad L315-318）。
- 场景 `storeScene`，Canvas 子节点（实测）：`background, CoinCount, GemCount, TicketCount, QuestionEpic, Store, TutorialPinataParty, NPC_Controller, Camera, LoaderFlower, GamingTips, FPSLabel`。`Store.component` 为 Store 组件实例（静态 `Store.component`，L315）。
- `Store` 组件字段：`commodityPF(prefab), commodityParent, scrollview(水平), commodityJson(JsonAsset), plantIcon/upgradeIcon/coinIcon/gemIcon/zenIcon/costumeIcon(tab), sproutShower, costumeDisplayerPF, ticketTutorialPage, mouseListener, commodities{Plants,Upgrade,Gem,Coin,Zen}, waiting`。实测商品数：**Plants 41, Upgrade 5, Gem 6, Coin 8, Zen 6**；`commodityParent` 只渲染可购买项（实测 12 个节点；已拥有或 UnlockLevel 未达标的植物/升级在 `readCommodity` 里 `node.destroy()`，L181-185/193-197）。植物 41 项：前 9 项 ticket 1000（Imitater/BuduhBoom/Headbutter/DarkMatterDragonfruit/SnapPea/WitchHazel/Turkeypult/ShootingStarfruit/SlingPea），其余 gem 20–50 且多带 `UnlockLevel`（如 iceweed gem20 egypt9）；Gem 包 6 项用 coin（16000→20 … 990000→1800）；Coin 包 8 项用 gem。
- `StoreCommodity`（L117-120 `StoreCommodityProps`）：`CommodityType:"plant"|"upgrade"|"gem"|"coin"|"sprout", CommodityName, CommodityCount, StackLevel, CurrencyType:"coin"|"gem"|"ticket", CurrencyRequired, UnlockLevel, PlantWeekDiscount`。**购买流程**：`buy()`（L133-145）→ `unlockable()`（L146-154：`!soldout` 且 `currentPlayer.coin/gem/ticket >= CurrencyRequired`）→ `unlockCommodity()`（L155-171：plant→`AllPlayerProperties.unlockPlant(plantEnum)`（`plantProps[CODENAME].progress=1`）；upgrade→`unlockUpgrade(name)`；gem/coin/sprout→对应 `add*Count`）→ 扣款 `CoinCount.component.addCoinCount(-required)` / `GemCount...` / `TicketCount.decTicketCount(required)`。货币组件 `value` setter（`CurrencyCount` L~95-107）→ `onValueSet` → 写 `currentPlayer.coin/gem/ticket/sprout` + `savePP()`（`TicketCount` L118-119、`CoinCount` L62、`GemCount` L62、`SproutCount` L47、`WorldKeyCount` L61-62）。`update()` 每帧根据 `unlockable()` 灰按钮；`readCommodity` 生成展示节点（植物用 `plants.getPlantsInCard`；upgrade 用 UpgradeTrophy）。
- 页签：`switchToPlants/Upgrades/Coin/Gem/Zen/Costume`（L166-312）→ `switchPage(list)`（L137-165）：`commodityParent.destroyAllChildren()`，逐个 instantiate `commodityPF` + `readCommodity`；随后 `TicketCount.component.readNextWeek()` + 切页音效。`switchToCostume`（L281-312）不走 commodities，而是遍历 `AllPlayerProperties.getToday().plantCostumeToday`（`date.plantCostumeToday` 每日 8 个未拥有装扮，`getToday` L463-476）创建 `costumeDisplayerPF`+`StoreCostumeSeller`。`StoreCostumeSeller`（L71 cost=3000 coin）：`buy()` → `unlockPlantCostume({plant_type,costume})`（写 `plantProps[CODENAME].costumes.push(costume)`、`costume=costume`、savePP）→ `CoinCount.addCoinCount(-3000)`。滚动：`scrollview` 水平，`scrowL/scrowR` ±500px（L104-111），**滚动位置不存存档**。
- 实测购买：jalapeno（gem 40）→ `gem` 500→460，`localStorage` 立即变 460（savePP）；`unlockPlant` 使 `plantProps.jalapeno.progress=1`。进入商店未购买也观察：浏览触发全部植物 `plantProps`（progress 0）懒创建（见 §1.5）。
- 同步商店所需状态：`currentPlayer.coin/gem/ticket/sprout`、`plantProps`（owned→progress>0、costume/costumes、boost）、`player_upgrades`（{upgradeID:{progress,enabled}}）、`levelProps[UnlockLevel]`（商品是否显示）、`date.plantCostumeToday`（装扮页）、`plant_of_the_week.last_read_time`（周重置票）。UI：当前页签（`plantIcon` 等谁被 `choose()`）、`commodityParent` 重建、`scrollview` 偏移、`ticketTutorialPage.isActive`。**host 购买后 guest 刷新**：写字段+`savePP()` → `Store.component.switchToPlants()`（或当前页签方法）重建 + `CoinCount/GemCount/TicketCount.value=n` 更新显示；或 `GoToStore()` 重进（需 LastScene 处理）最稳。

## 5. 结算/奖励（`awardScene`）

- 场景 `awardScene`；Canvas 子节点（实测）：`background, Title, RewardDisplayer, Note, ScreenSplash, continue2, MouseListener, Camera, LoaderFlower, GamingTips, NPC_Controller, FPSLabel`；组件 `awardScene` 挂 Canvas。静态：`awardScene.ForceNextLevel, ForceToWorldMap, RewardParam, RewardType`（L276）；实例：`ForceNextLevel, ForceToWorldMap, continued, waiting, exitCD`。`start()`（L268-270）把静态 `ForceNextLevel/ForceToWorldMap` 拷到实例并清空；`readAward(RewardParam/RewardType)`；`continue()`（L114-150）：guard `continued`/`npc_controller.HasFlow()`/`waiting` → `darken()` → `ForceNextLevel` 则 `goToLevel([ForceNextLevel],[],false)`；`ForceToWorldMap` 则 `GoToWorldmap()`；否则 `GoToLastScene()`。鼠标点 `mouse_listener`（MOUSE_DOWN）或 SPACE/ENTER → `runflow()`；无 NPC flow 时 `continue()`。实测：从 inGame 调 `KeyListener.GoToAward()` 进 awardScene；设 `ForceNextLevel="egypt2"` 后 `component.continue()` → `inGameScene`（egypt2 加载成功）。
- 胜利流程：`levelController.victory()`（L6274-6333）：`UIInGame.victory()`；`GitHubLevelName`/LOD 特殊；**写 `forceLevel`**（若 `thisLevelsID.includes(forceLevel)`→`ForceNextLevel` 或 `""`，否则 `""`；L6284-6285）；`GameFeaturesToUnlock` → `features[...]=true`（L6286-6292）；`_metZombies` → `zombieProps[...]=known`；普通关 `thisLevelsID.forEach(progress<finished → progress=unlocked_willbeFinished=3)`（L6327-6330，**不是 4**）；`saveDangerroomPlayerProperties/MiniGame`；**`me.savePP()`（L6331）**。随后 `spawnPrize()`（L6334-6359）：若 `FirstRewardType/Param` 且 `levelProgress<finished` 则设置 `awardScene.RewardParam/RewardType`、`UIInGame.component.awardScene=true`；否则掉金币袋。
- 奖励发放点：首通奖励 prize 组件 `specialPrizeOnEnable` 执行：`newplantLevelPrize` L69-70 `unlockPlant(plantEnum)`；`upgradePrize` L60 `unlockUpgrade(r)`；`trophyPrize` L71 `unlockTrophy(n)`（`worldkey` 奖杯 → `currentPlayer.worldkey++`，PlayerProperties L403）；coin/gem 掉落 `coin.ts` L69 / `gem.ts` L68 `addCoinCount/addGemCount`（写存档）。`LevelPrize.collect` 由收集线 `g.moveLine` 越过触发（L179）。
- `UI.ts` 结算链：`update`（L847-871）→ `_exitDealt` 处理 `exitNextTick/restartNextTick`（ForceNextLevel/ForceToWorldMap/`awardScene` 分支 L861-868）；`goToAwardScene()`（L537-557）销毁 `FrontYard.CurrentLawn`、清池、`KeyListener.GoToAward()`；`victoryExit`（L872-886）播 OutroNarrative 或 `victoryExitTween`（L887-917，tween 完置 `exitNextTick=true,nextLevel=true`）；`exit(e)`（L558-564）：e=true→`GoToWorldmap()`，否则 `GoToLastScene()`；`gotoNextLevel(t)`（L565-585）→ `KeyListener.goToLevel([t],[])`。`GoToAward()`（KeyListener L308-324）：`defaultRelease()`,`getTrophyProgressProps()`,`GoToScene("awardScene")`。
- 下一关/回地图/主菜单：下一关=`awardScene.ForceNextLevel`/`UI.gotoNextLevel(next)`；回地图=`GoToWorldmap()`；回主菜单=`GoToMain()`；重开=`UI.restart()`/`KeyListener.RestartScene()`；返回上一场景=`GoToLastScene()`。

## 6. 建议的联动方案（给 coop.js）

### 6.1 场景级同步
- 检测：`cc.director.getScene().name`（实测出现：`preSplashScene`→`splashScene`→`mainScene`→`worldMapScene`/`storeScene`/`almanacScene`/`inGameScene`/`awardScene`）；结合 `KeyListener.isInGame`、`KeyListener.cp.screenColorTweening`、`KeyListener.cp.darkening`。host 场景切换事件（或 300ms 轮询）广播 `{t:'scene', seq, name, levelId?, displayEnum?}`。
- guest 应用映射（全部走原生入口以保持 `LastScene/CurrentScene` 一致）：
  | host 场景 | guest 调用 | 备注 |
  |---|---|---|
  | `mainScene` | `KeyListener.GoToMain()` | 等 `KeyListener.screenColorTweening===false` |
  | `worldMapScene` | `KeyListener.GoToWorldmap()`；到达后若 host 在具体世界（`displayEnum>0`）调 `worldMapScene.component.switchWM(displayEnum)` | 需先同步 `features/tutorial/worldProps/levelProps`；`switchWM` 被 `isBusy()` 挡住时清 `almanacPointed/storePointed/zengardenPointed`、等 `currentWM.busy=false`/`wmSwitchingTween=null`、NPC flow 结束；`switchWM` 期间会写 `worldProps.currentWM` |
  | `storeScene` | `KeyListener.GoToStore()`；或 `worldMapScene.component.store()`（带 darken） | 从不同场景调用会改 `LastScene`（exit 回处不同）；建议跟 host 同一入口 |
  | `awardScene` | 先设 `awardScene.ForceNextLevel/ForceToWorldMap`（或 undefined/false）再 `KeyListener.GoToAward()` | 或由 host 直接发下一动作（见 5/6.2），guest 不必自己进 award |
  | `inGameScene` | `KeyListener.GoToWorldmap()` → 等 `worldMapScene` + `LevelJsonAssets.cp` → `KeyListener.goToLevel([hostLevelId],[],false,false)` | **必须先过世界地图**；只传单 id（避免 `LevelPlay.setLevelData` 的 `getRandom(ids)`）；由现有 coop 的 `start` 握手接管选卡/冻结/镜像；`goToLevel` 在 `screenColorTweening` 时直接 return，要串行重试 |
- 注意：`KeyListener.GoToScene`/`goToLevel` 都有 `!screenColorTweening` 守卫（L583/618）；`darken()` 的 tween 期间（约 0.3–1s）调用会被丢弃。切场景后至少等 1s（世界地图等 `switchWM` 完成/`busy=false`，约 3–7s 实测）再发下一条；`LevelPlay.thisLevelsID`、`GoToLastScene/RestartScene`（KeyListener L541-575）、`awardScene.ForceNextLevel/ForceToWorldMap` 是 host 必须下发的。

### 6.2 菜单“点击转发”可行性（实测）vs 意图
- **实测可行（合成鼠标事件）**：对 `document.getElementById('GameCanvas')` `dispatchEvent(new MouseEvent('mousemove'|'mousedown'|'mouseup', {bubbles:true,cancelable:true,view:window,clientX,clientY,button:0,buttons:1|0}))` 能触发 Cocos 3.8.4 的鼠标输入源（引擎 `website` bundle 在 `#GameCanvas` 上监听 `mousedown/mousemove/mouseup`），进而触发 `cc.Button`/节点 TOUCH_END。实测：主菜单 Play (640,653) → worldMapScene 2.2s；世界选择器 Egypt 图标（第一次 (343,360) 仅居中选中，第二次 (640,360) 触发 `switchWM(1)`）；Egypt 关卡 egypt1 节点 (640,360) → inGameScene；世界地图 storeButton (1163,37) → storeScene。**合成 `TouchEvent` 实测无效**（15s 仍 mainScene）；纯 `PointerEvent` 不保证（带 MouseEvent 的复合发送有效）。
- 坐标换算（实测 1280×720 视口）：`cc.view.getVisibleSize()`=1024×640，`getViewportRect()`={x:64,y:0,width:1152,height:720}，`getScaleX/Y`=1.125，`#GameCanvas` rect=(0,0,1280,720)，dpr=1。`clientX = canvasRect.left + vp.x + wx*(vp.width/visibleSize.width)`；`clientY = canvasRect.top + vp.y + (visibleSize.height - wy)*(vp.height/visibleSize.height)`（`wx/wy` = 节点 `worldPosition`/Canvas 设计坐标，y 向上）。动态读取 view/canvas 数据，勿写死。
- **评估**：点击转发能覆盖按钮/列表/节点，但风险高：①两端分辨率/缩放不同或 host 弹窗/动画中，坐标会点亮别的节点；②世界地图图标需先居中（`dist<5`）才进入，关卡/世界需拖动（`TouchMove`）——坐标转发需模拟拖拽；③`cc.Button` 有 hover/press 状态，合成事件要成对 mousedown/up；④无法区分“guest 误点”；⑤guest 看到的 UI 状态若滞后，转发会错位。**推荐：菜单/商店/世界地图用逐功能意图（host 校验后调原生函数），点击转发只作兜底（例如点击设置页签、滚动等非关键交互，且仅 host 场景匹配时接受）**。
- 推荐意图（host 端执行入口）：`menu.play`→`mainScene.goToGame()`；`menu.openSettings`→`ms.setting()`；`menu.openPlayers`→`ms.players()`；`gotoWorldMap`→`KeyListener.GoToWorldmap()`；`gotoMain`→`KeyListener.GoToMain()`；`selectWorld(displayEnum)`→`worldMapScene.component.switchWM(e)`（校验 0≤e≤27 且 `worldProps[e].unlocked` 或允许 host 解锁）；`selectLevel(levelId)`→`KeyListener.goToLevel([levelId],[],true,false)`（校验 `levelProps[levelId].progress>=1`、`LevelJsonAssets.cp` 存在；或直接把节点监听 `emit('touch-end')`）；`openStore`→`KeyListener.GoToStore()`；`storeTab(tab)`→`Store.component.switchToPlants/Upgrades/Coin/Gem/Zen/Costume()`；`buyCommodity(commodityParentIndex)`→ 找 `commodityParent.children[i].getComponent('StoreCommodity')` 校验 `unlockable()` 后 `buy()`；`storeExit`→`Store.component.exit()`；`worldChooserSet(index)`→`chooser.currentI=index`；`worldMapScroll(deltaX)`→`WorldMap.moveBy(deltaX,0)`；`awardContinue(mode)`→设 `ForceNextLevel/ForceToWorldMap` 后 `awardScene.component.continue()`。

### 6.3 菜单/商店状态快照（同步字段与 guest 应用）
- 主菜单：`name, forceLevel, features.*, tutorial.*`（+`SettingWindow`/`PlayerSelector` 开关：`ms.settingsShown/playersShown`，节点 active）；guest 写字段（`AllPlayerProperties.currentPlayer.*`+`savePP()` 或仅镜像内存）→ 名字自动更新；弹窗状态可仅用 host 的 `settingsShown/playersShown` 同步（`ms.setting()`/`ms.players()` 切 active）。
- 世界地图：`worldProps( currentWM, worldChooserPos, [i]{unlocked,viewed,wmx}), levelProps, features, tutorial.worldmap/worldkey`；UI：`worldMapScene.component.currentWM?.displayEnum`（chooser=null）、`WorldMapChooser.currentI`、`WorldMap.mapX`、`isBusy()` 组成（`npc_controller.CurrentFlow.length`、`currentWM.busy`、`*Pointed`）、`unlockWindow.node.active`、`settingWindow.active`、`arcadeShown`；顶部货币 `CoinCount/GemCount/TicketCount/WorldKeyCount.value`。guest 应用：写字段+`savePP()`；`worldProps.currentWM` 决定下一次进入世界；当前显示世界用 `switchWM`；滚动 `mapX` 用 `WorldMap.mapX=wmx`（或 `moveBy`）；货币设 `component.value=n`；关卡节点状态由存档+重进/`WorldMap.start()` 刷新（运行期改 `levelProps` 后需重进世界地图或重调 `mapX`/`switchWM`）。
- 商店：`coin/gem/ticket/sprout, plantProps, player_upgrades, date.plantCostumeToday, levelProps[UnlockLevel], plant_of_the_week.last_read_time`；UI：当前 tab、`scrollview.getScrollOffset().x`、商品节点列表、`ticketTutorialPage.isActive`。guest 应用：写字段+`savePP()` → `Store.switchToPlants()` 等重建 + 货币 `value=n`；最稳 `GoToStore()` 重进（避免 `switchPage` 的 `destroyAllChildren` 半状态）。
- 弹窗/NPC：`npc_controller.CurrentFlow`、`NPC_Controller` 节点；host 若在 NPC 对话，guest 可显示提示或跳过（不推荐逐 NPC 同步）；主菜单 `settingWindow/playersWindow`、世界地图 `settingWindow/arcadeWindow/unlockWindow`、商店 `ticketTutorialPage` 建议只同步“打开/关闭”枚举。
- 商店滚动不存存档，若同步则发 `scrollOffsetX`。

### 6.4 存档以房间为单位（coop.js 侧；游戏没有房间档）
- 游戏只认 `PvZ2_PlayerProperties` / `PvZ2_Settings`；房间档由 coop.js 维护，例如 `localStorage["PvZ2_RoomSave_v1"] = { [roomId]: {rev, updatedAt, hostName, pp:<PvZ2_PlayerProperties 字符串>, settings:<PvZ2_Settings 字符串>}}`，或每房间一键 `PvZ2_RoomSave:<roomId>`。
- 时序：**在游戏首次 `mainScene.onLoad`（`getPlayer`）之前**写入房间档（coop.js 若在 main bundle 后注入，最好在 `System.has` 检测前/或在 `mainScene` 加载前完成，或在首次 `mainScene` 就绪后立即 `AllPlayerProperties.allPlayers=[roomPP]; AllPlayerProperties.getPlayer(0)` + `savePP()` 再按需要 `GoToMain()` 重载场景）；否则 `getPlayer` 会把全局档/新档写进 `allPlayers`。退出房间/切房前先保存 `pp = localStorage.getItem('PvZ2_PlayerProperties')`（host）；guest 不写全局档（或写入临时档），避免污染。
- 房间档应包含：`PvZ2_PlayerProperties` 数组（建议只存 1 档/房，`PlayerIndex=0`）与必要设置（`Language/PlayerIndex/AllowCheats`）；`Setting.PlayerIndex` 与 `PvZ2_Settings` 单独处理。
- 存档变化捕获：wrap `AllPlayerProperties.savePP`（静态方法，原函数 `orig.apply(this,arguments)` 后读 localStorage 并去抖 300ms 保存房间档/broadcast `{t:'save', rev, pp}`）；host 为权威；guest 收到 `save` 后写 `allPlayers/currentPlayer` 并刷新 UI（不调用 savePP 写回，或写回镜像但不回传）。也可周期性 ±1s 比较 `PvZ2_PlayerProperties` 字符串。
- 加入房间时 host 广播完整 `pp`（可能 7–30KB，随进度增长，实测初始 7.6KB），guest 应用后重进当前场景（主菜单/世界地图/商店）以刷新全部 UI；`getPlayer()` 会做迁移并 `savePP()`，所以 guest 应用后应再对齐一次。

### 6.5 联机状态检测 / 同步质量
- 状态机：`scene`（期望/实际/seq）、`transitioning`（host 正在切场景，guest 禁止发意图）、`ready`（guest 到位后回 `scene-ready`，host 才开始接受菜单意图）、`busy`（`KeyListener.cp.screenColorTweening||darkening||worldMapScene.isBusy()`）；guest 收到意图后校验场景与 busy，失败重试≤3 次并报错。
- 心跳：复用现有 WS；每 1s 发 `{t:'state', scene, saveRev, inGame:KeyListener.isInGame, ts}`；失联/peer-left 时按现有重连路径处理；场景不一致持续>3s 则 guest 重新对齐（`GoTo*`）；防止循环（加 seq/期望场景）。
- 存档一致性：所有 `savePP` 仅 host 权威；host 每次广播 `saveRev`，guest 快照中带 `saveRev`；`PvZ2_Settings` 仅同步 `Language/PlayerIndex/AllowCheats`（可选）。
- 已知会**自动修改存档**的隐式点（两端都要注意）：`mainScene.start()`（tutorial1..4→3、features、forceLevel）；`WorldMap.init`（unlock 相邻关卡、懒建 levelProps）；`WorldMap.start`（`mapX`→wmx）；`WorldMapChooser.onEnable`（tutorial.worldkey、worldChooserPos++）；`StoreCommodity.readCommodity`（懒建 plantProps）；`TicketCount.readNextWeek`（非本周则清票）；`getPlayer()`（version/time/迁移）。**guest 绝不要让本地自动修正/保存覆盖 host 档**（例如 guest 禁用 `savePP` 写回并定时从 host 的 `save` 覆盖），否则两端会分叉。

## 7. 实测记录与未测项

- 脚本：`analysis/menu_probe1.mjs`（fresh localStorage/主菜单树/存档）、`menu_probe2.mjs`（按钮 clickEvents、改存档 reload、Play→世界地图、世界地图 WMSlot/chooser 数据）、`menu_probe3.mjs`（主菜单→Play→世界选择器→fallback 关卡→awardScene→continue→storeScene→购买→退出→主菜单）、`menu_probe4.mjs`（世界选择器→Egypt→节点 emit→inGame→回地图）、`menu_probe5/6/6a/7/8.mjs`（点击注入/坐标/合成 mouse/touch/全链路）。结果在 `analysis/shots/*.json` 与 `*.log`。
- 关键实测值：fresh 存档 7608B、设置 1907B；世界列表 28、Egypt 41 关/63 island；商店 Plant 41/Upgrade 5/Gem 6/Coin 8/Zen 6（渲染 12）；购买 jalapeno gem 40→500/460；合成鼠标坐标：Play (512,59.54)→client(640,653)、Egypt 图标 (248,320)/(512,320)→(343,360)/(640,360)、egypt1 节点 (512,320)→(640,360)、storeButton (977,607)→(1163,37)；view 见 §6.2。
- 截图：`analysis/shots/菜单_main_初始.png`、`菜单_main_补丁后.png`、`菜单_main_世界解锁后.png`、`地图_worldMap_世界选择.png`、`地图_worldMap_埃及.png`、`商店_storeScene.png`、`结算_awardScene.png`、`关卡_egypt1_点节点进入.png`。
- **未测/仅读码**：真实通关后 award 首通奖励到账（prize 收集/`FirstReward` 全链）未在本轮跑游戏胜利；升级/装扮购买未逐一实测；从主菜单直接 `GoToStore()` 的返回链未测；ZenGarden/Almanac/Arcade/LOD 未展开；双端真实联机（房间档写入时序 + 场景跟随）未实现/未测（仅给方案）；`WorldMap` 不同世界的 unlock 副作用集合可能不同（以 host 实际存档为准）。
- 最大风险：①两端各自 `savePP` 与隐式写存档（§6.5 列表）导致房间档分叉，必须以 host 为唯一权威并在 guest 禁写；②场景切换依赖 `KeyListener.screenColorTweening` 与 `worldMapScene.isBusy()`，并发的意图/点击会静默丢弃或错位，必须串行+握手；③`worldMapScene` 没有 `LevelJsonAssets.cp` 时直接 `goToLevel` 会抛错，guest 必须先过世界地图；④商店/世界地图的 lazy 写存档与 NPC flow 会改变状态/阻塞 UI。
