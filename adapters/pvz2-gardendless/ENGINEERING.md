# PvZ2 Gardendless 联机：工程经验与验收档案

> 给后续维护者 / 新会话：读完这份文档 + `README.md` + `PROGRESS.md` 就能接手。这里记录**为什么**这样设计、踩过的坑及证据、如何复现验证。所有结论都来自真实浏览器探针/验收，不靠猜测。

## 1. 现状与产物索引

- 线上：`http://39.108.93.52:10011/`，运行 release **`20261218-pvz2-m`**（2026-12-19），私有包与部署记录见 `builds/verification/pvz2-gardendless-20261218-*.json`（e/f/g/h/i/j/k/l/m，最新 m）。
- 页面适配器：`adapters/pvz2-gardendless/web/coop.js`（279,240 B，sha256 `ce892e39…`）。
- 协议/打包/本机/公网测试：`adapters/pvz2-gardendless/protocol.mjs`、`scripts/provision-pvz2-gardendless.mjs`、`scripts/verify-pvz2-gardendless-room.mjs`（平台验收）、`local/pvz2-gardendless/dev/verify-round*.mjs`、`verify-round13-public.mjs`、`verify-round14-public.mjs`。
- 逐轮记录：根 `PROGRESS.md`（每轮时间线、数字、部署哈希、坑）；适配器 `README.md`（每轮改动）；详细调研报告 `local/pvz2-gardendless/REPORT-*.md`（已入库：COOP / ENGINE / GAMECODE / INTEGRATION / INTEGRATION-IMPL / MENUSAVE / MIRROR / ROUND5）。
- 验收结果 JSON：`local/pvz2-gardendless/dev/coop-round*-result.json`、`coop-round13/14-public-result.json`、`guest-empty-race-result.json`，以及 `builds/verification/pvz2-gardendless-20261218-*.json`、`pvz2-gardendless-20261219-round14.json`。
- 工具/探针：`local/pvz2-gardendless/dev/*.mjs`（69 个：验证脚本 + 根因探针 + relay.mjs/serve-dev.mjs/build-package-zip.mjs，已入库；日志、截图、镜像站 `site/`、私有包仍为 ignored 本地资源）。
- 部署脚本（本地 ignored）：`local/pvz-deploy/`（stage/refresh/switch/candidate/rollback/stop-workers、overlay 构建、clean-qa.js、qa 清理与旧 release）。

## 2. 架构与权威模型（核心设计）

- **主机权威（host-authoritative）**：host 运行真实游戏模拟，按 ~12Hz 发快照（`{t:'snapshot', seq, levelId, levelEpoch, phase, started, sun, pf, ui, plants, zombies, suns, projectiles, mowers, cards, gcards, gdeck, gready, chosen, chooser, conveyor, drops, graves, dyingZombies, paused, prog, lawn, hash}`）。客机 `frozen`：屏蔽本地 `Character.update`/`levelController.update`，按快照生成/更新镜像实体；客机输入发意图（select/cell/shovel/pause/restart/switchLevel/collectDrop…）由 host 校验后执行。
- **场景串行跟随**：`{t:'scene', seq, scene, currentWM, levelId, levelEpoch, choosing, phase, startTs, tab, award}`；guest 依次走原生入口（`KeyListener.GoToWorldmap/GoToStore/GoToMain/goToLevel` 等），处理 tween / `screenColorTweening` / `isBusy`；`inGameScene` 必须先过 world map 初始化 `LevelJsonAssets.cp`。主菜单/世界地图/图鉴/花园/商店/选关/结算/下一关均可跟随，且 guest 菜单点击以 capture 转发到 host（`{kind:'click',fx,fy}` → host 合成 MouseEvent）。
- **选卡与卡组**：`hostAutoStart` 仅跳过主菜单/世界地图，**停在原生选卡**（`chooseCardMode` 关卡）；两边各自本地原生选卡（同/异卡组合法，非互斥）；客机 `guestDeck`（types/suncost/cooldown）同步给 host；客机种卡由 host `LnC.SpawnPlantByType` 直接生成并扣共享阳光、记客机独立冷却；host 自己的 Cards 走原生。卡组空时的补全只能用客机自己的可用列表 + 经典 4 卡兜底。
- **房间存档**：服务端 `room-registry.mjs` 的 `blobs[roomKey][gameId] = {data, rev, updatedAt}`（≤200KB，不进 `/api/rooms`）；host 发 `{t:'save', data, rev}`，服务端持久化并广播 `{type:'room-save', data, rev}`；形状 `{v:1,room,game,hostName,pp,settings:{Language:1,PlayerIndex:0},free,savedAt}`；新房间建正常推进基线（Egypt1 解锁，后续锁定），不是全解锁；guest 禁写本地存档、只应用 host 存档；host 刷新同房间恢复。
- **连接/恢复**：1s ping/pong（2.2s/4.5s 阈值）、`#coop-status` 状态条（名字+RTT）、断线等待覆盖层、host 在 guest 离线时暂停（`hostPaused`）并重连后全量 resync；快照状态哈希 + 客机镜像看门狗（`resync`/`resync-req`、`同步已修正 (#N)`）。Lobby WebSocketServer `maxPayload` 8KB→512KB（存档帧 17–24KB，曾触发 1009 关闭）。
- **暂停**：host 权威共享状态 `paused`：`UI.prototype.pauseMenu` 包装（客机暂停/恢复发 `intent pause`，host 切自身 pauseMenu）；快照 `paused` 驱动客机 `applySnapshot` 跟随（host 暂停→客机自动开暂停界面；host 继续→客机自动关）。客机暂停界面点击本地处理（`guestForwardClicks` 在暂停时返回 false）；`PauseScreen.exitSure` 客机走 `returnToLobby()`，`restartSure` 转 restart 意图；**战斗中禁用失焦自动暂停**（`KeyListener.onWindowUnFocused` no-op + `AutoPause` 强制 false，`applyCoopRuntimeSettings`）。
- **窗口/点击坐标**：页面壳把 `#GameDiv/#Cocos3dGameContainer/#GameCanvas` 固定 100%，引擎 SubFrame 在 resize 时因缓存样式不变不派发 `window-resize`，`cc.view` 缩放陈旧（frame 644×403 但 scaleX 0.8016/821×513 → 主机小窗点击错位）。壳脚本 `syncCocosView()` 在 resize/orientationchange/fullscreenchange 调 `cc.view._updateAdaptResult(frame*dpr)`；探针 `probe-small-window.mjs` 验证小窗真实点卡正确。
- **语言/音量/默认值**：默认中文（`ensureSettingsChinese` 仅在未手动切换时强制，`manualLang` 后尊重玩家选择；`LANG_MANUAL_KEY`）。默认音乐/音效 50%（`applyDefaultVolume50`：`MusicController.MusicVolume/SoundFXController.SoundFXVolume=0.5`、设置写入、标记 `PvZ2_Coop_Volume50_Applied`）。
- **隐藏标签保活**：Blob Worker 每 16ms 驱动 rAF 队列 + `cc.game.resume()`（`installBackgroundLoop`/`keepGameAlive`），确保后台标签下快照/模拟继续；Windows 并排双窗口用 localStorage 按 `room+seat` 命名空间 shim（provision 在 `<head>` 最前注入 `pvz2-seat-storage-shim`），避免两个页面抢同一 PP/Settings。

## 3. 根因与修复经验（按轮，均带实测证据）

| 轮 | 症状 | 根因（证据） | 修复 / 验证 |
|---|---|---|---|
| 4 | 菜单/存档不同步、买不了东西 | host 存档被 guest 覆盖；scene 切换未走原生入口；存档帧 >8KB 被 1009 关闭 | 房间存档通道 + 512KB maxPayload；scene 串行跟随；verify-round4 36/36 |
| 5 | 传送带/掉落/墓碑/抛射/死亡表现缺失 | 这些实体/状态不在快照；见 REPORT-ROUND5.md | 传送带队列/槽位、coin/gem/PF 掉落+收集意图、墓碑、cabbage/boomerang/butter 投射物、dyingZombies/fade/hurting；verify-round5 29/29 |
| 6 | 页面丑、光标错位、默认全解锁、选卡抢鼠标 | 原页面全屏铺满；快照 ui 覆盖；自由档默认全解锁 | 标准三栏壳+独立全屏、canvas rect 光标映射、正常进度基线、按玩家隔离选卡/放置、场景跟随；verify-round6 19/19 |
| 7 | P2 种植物看不到、希望直接开战、P2 卡顿 | 同浏览器两标签共享 localStorage 存档回环；隐藏标签 rAF/Cocos 自动 pause；intro 竞态；splash 跟随风暴 | per-room+seat storage shim、Worker rAF+cc.game.resume、auto-start（coopmenu=1 可回菜单）、intro/skip 修复；verify-round7 8/8 |
| 8 | 迟到客机卡在选卡、按钮锁定 | 迟到客机把 chooser 关误判为 no-chooser → 在 SeedChooser 等 45s；本地 `chooseCardMode` 初始 false | 由 host start 元数据判 chooser，等本地槽位就绪再 finalize；verify-round8 5/5 |
| 9/10 | P2 不能种植、音量要 50%、选卡不能跳过/可同可异 | 快照 `ui` 是 host UI index 每 80ms 覆盖客机选卡；hostGuestSel 被 select -1 清掉；客机点冷却卡/无卡提示；共享冷却假设 | host 快照下发 `gsel`（客机自己手持）；客机选卡仅本地可选才发、不可用 toast、不上送 -1；host 校验/消费选卡；音量 50%；双方原生选卡（不互斥、同/异卡组）、独立客机卡组/冷却（gdeck/gcards/guestDeck/SpawnPlantByType）；verify-round10 14/14、round9 12/12 |
| 11 | 主机小窗点击错位；客机选卡后仍准备中 | resize 后 cc.view 缩放陈旧；`guestFinalizeStart` 本地就绪门槛过严&只 letsRock 一次 | syncCocosView resize/fullscreen；放宽本地就绪（chooseCardMode+max>0+laid）、卡组兜底、letsRock 3 次重试+清 rocked；verify-round12 暂停 8/8、verify-round13 真实鼠标 10/10 |
| 12 | 客机暂停不能取消、不应单边暂停 | 暂停界面点击被 guestForwardClicks 转发给 host；AutoPause 在窗口失焦时单边开暂停 | 主机权威 pause 同步（pauseMenu 包装、快照 paused、applySnapshot 跟随、guestForwardClicks 暂停返回 false、exitSure→returnToLobby）；KeyListener.onWindowUnFocused 战斗 no-op + AutoPause 关；verify-round12 8/8 |
| 13 | 客机 0 张卡 | host 在客机 boot/解析期间点 Let's Rock：guestFinalizeStart 用本地未解析的 `chooseCardMode=false` 误当无选卡关，跳过补卡组（maxSlotCount 仍 0），letsRock 以 0==0 开局 | 改由 host start 元数据判断 wantsChooser，最多等 35s 到本地 chooseCardMode && maxSlotCount>0 && laid 再补卡+上报+letsRock；probe-guest-empty 4/4、verify-round13 本地+公网 10/10 |
| 14 | 菜单/选关/退出重开验收 | 无产品缺陷；测试侧：Store 页签需 `listener` 节点坐标且等 `Store.waiting=false`；HUD/原生重开先回原生选卡需重选卡；Esc 需页面聚焦 | verify-round14 本地+公网 21/21（主菜单设置/玩家档转发/Play、世界地图锁定节点无效、图鉴/花园/商店与 Esc 返回、客机商店点击转发、Coin/Gem 页签、选关面板 13 世界/499 天锁定与解锁 Egypt2 真实点击切换、HUD/原生暂停继续/重新开始/退出游戏+确认窗、客机退出回大厅+host 等待、HUD 返回房间） |

## 4. 验证工具与运行方法

前置（本地私有用，不在 git）：`local/pvz2-gardendless/site/`（0.16.31 镜像）、`local/private-games/pvz2-gardendless/`（由 provision 生成，含 coop.js/index.html/levels-catalog/some assets）、Playwright + Edge（`channel:'msedge'`）。多数开发验证脚本自带静态服务与 relay（`local/pvz2-gardendless/dev/relay.mjs`、`serve-dev.mjs`），并会在开头调用 `scripts/provision-pvz2-gardendless.mjs --sync`。

- 核心联机回归（本地，真 Edge 双端）：
  - `node local/pvz2-gardendless/dev/verify-round13.mjs`（真实鼠标选卡/开局/卡槽/主客种植/暂停/缩放，10/10）
  - `node local/pvz2-gardendless/dev/verify-round13-public.mjs`（同上，公网 origin，走大厅 UI 建房/加入）
  - `node local/pvz2-gardendless/dev/verify-round14.mjs`（真实菜单/选关/退出重开，21/21）
  - `node local/pvz2-gardendless/dev/verify-round14-public.mjs`（同上，公网；大厅建房后 `coopmenu=1` 回原生主菜单）
  - `node local/pvz2-gardendless/dev/verify-round10.mjs`（独立卡组/冷却/客机种植，14/14）
  - `node local/pvz2-gardendless/dev/verify-round12.mjs`（暂停/失焦隔离，8/8）
  - `node local/pvz2-gardendless/dev/verify-round8-late-guest.mjs`（迟到客机 5/5）
  - `node local/pvz2-gardendless/dev/verify-round4.mjs` / `round5` / `round6` / `round7` / `round9`（各 36 / 29 / 19 / 8 / 12 项）
- 平台端到端（lobby→房间→双端联机→平台验收）：`node scripts/verify-pvz2-gardendless-room.mjs --port 19653`（本地），`--origin <candidate/public URL>`（候选/公网）；`scripts/provision-pvz2-gardendless.mjs --sync` 同步私有包；`node local/pvz2-gardendless/dev/build-package-zip.mjs` 打包私有包 zip。
- 根因探针（按需）：`probe-guest-empty.mjs`（host 在客机 boot 时开局→客机仍 4 卡）、`probe-chooser-click.mjs`/`probe-chooser-state.mjs`、`probe-pause-sync.mjs`、`probe-small-window.mjs`（resize view 同步 + 点击）、`probe-menu-nodes.mjs`（菜单/商店/暂停节点坐标）、`probe-topup.mjs`、`probe-hidden-tabs.mjs`/`probe-visibility.mjs`、`probe-pause.mjs`、`probe-r5-*.mjs`（传送带/掉落/投射物/墓碑机制）。
- 单测：`node --test tests/pvz2-match.test.mjs tests/pvz2-room-save.test.mjs tests/pvz2-platform.test.mjs tests/game-adapter.test.mjs tests/game-catalog-manifests.test.mjs`（36 pass）；`python scripts/check_utf8.py`（710 files）。

## 5. 调试与测试踩坑（写下来避免重复）

- **真实竞态必须设计能触发的探针**：空卡 bug 不在“等界面就绪”的测试出现；要模拟 host 在 guest boot 时开局。`probe-guest-empty.mjs` 即此模式的回归。
- **不要用本地未解析状态判断关卡模式**：`LevelPlay.chooseCardMode` 在关卡数据解析前是 false；跨端语义用 host `start` 元数据（choosing/noChooser）。
- **快照不要下发 host 自己的 UI 状态覆盖客机**：客机应有自己的 `gsel`、`gdeck/gcards`（Round 9/10 根因）。
- **测试断言不要依赖自然经济增长**：向日葵产阳光会让“扣 25 卡费→阳光减少”误报；改校验双端阳光一致 + 目标实体/镜像/意图成功（Round 10/13 修正）。
- **Store 页签**：节点有独立 `listener` 命中节点；`Store.waiting` 为 true 时点击被忽略；先等 waiting=false 再点 `icon.listener` 坐标。
- **重开语义**：HUD「重启本关」与原生暂停「重新开始」都会把双方带回原生选卡（需重选卡再开战），不是直接回到战斗；等待 `startTs` 变化后走 pick+Let's Rock。
- **暂停/退出**：客机 `Esc` 需页面聚焦（Playwright 下 `bringToFront`；兜底真实点原生暂停按钮）；guest 原生暂停退出（确认 Delete）会走 `returnToLobby()` 返回大厅，host 进入等待覆盖层；host 原生暂停退出（确认 Delete）退出关卡到 worldMap，guest 跟随。
- **游戏暂停/失焦**：AutoPause 默认 true 会在任一窗口失焦时本地 pauseMenu；联机必须关掉（已修），只在手动 Esc/暂停按钮时同步暂停。
- **窗口 resize**：SubFrame 缓存样式导致 view 缩放不更新；任何改变 canvas CSS 尺寸的操作（最大化、全屏、浏览器窗口缩放）都要主动 `cc.view._updateAdaptResult(frame*dpr)`。
- **WebSocket 配对**：验收需等 `peer-joined` 消息到达后再断言（早前只等 open 会偶发失败）；lobby 的 `maxPayload` 曾 8KB 导致存档帧 1009。
- **部署/清理坑**：PowerShell 5.1 对含大 JSON/blob 的 `rooms-public.json` 的 `ConvertFrom-Json` 会失败/卡死服务；用服务器 Node `local/pvz-deploy/clean-qa.js`（先停 worker、备份、删 `qa-*` 及 blobs、写回 UTF-8、重启任务）。`Stop-ScheduledTask -TaskName a,b` 数组参数在 PS5.1 会失败，逐个停。私有包目录移动前先停 worker（否则句柄占用）。上传部署脚本时连同 stage/refresh/switch/candidate 一起上传（曾因默认 Release 名没更新而空转）。`.ps1` 保持 UTF-8 BOM。
- **本地/公网 URL**：大厅默认带 `level=0` 会自动进选卡；需要原生主菜单时用 `&coopmenu=1`（Round14 公网验收通过大厅后给游戏页 URL 加 `coopmenu=1` 重载实现）。

## 6. 已知边界（未覆盖/需知）

- 真实“后台标签节流”仍以确定性 `document.hidden` 模拟 + Worker rAF 保活验证；未在真实 Chrome 长时间后台省电模式做长时压测。
- 平台脚本（`scripts/verify-pvz2-gardendless-room.mjs`）在选卡阶段用游戏 API 选卡（真实鼠标选卡由 `verify-round13*` / `verify-round14*` 覆盖）。
- 只验证到 Egypt1/Egypt2 真实点击选关；13 个世界的地图切换器图标/后续关卡节点未逐个真实点击（选关面板可见全目录，锁定判定按房间存档 `levelProps.progress`）。
- 原生暂停菜单的“设置”滑块（音乐/音效）、自动暂停勾选、卡槽拖拽等细粒度 UI 未做专项真实拖拽验收；音量默认 50% 与持久化由 code+探针覆盖。
- 服务端单机 Node 进程；`main.pak` 首次下载 45MB 原始/约 34MB gzip + wasm/字体约 37MB 压缩传输（已做 4 分片并行+gzip；冷启动仍取决于带宽）。
