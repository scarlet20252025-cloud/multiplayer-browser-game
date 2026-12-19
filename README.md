# 肥鱼乐园多人游戏工程

> PvZ2 Gardendless 联机的工程经验、根因记录、验证脚本与验收档案见 [adapters/pvz2-gardendless/ENGINEERING.md](adapters/pvz2-gardendless/ENGINEERING.md)。

大厅、房间、游戏适配器、网页设计和验收工具集中在这个仓库。玩家游戏在浏览器本地绘制；不同游戏使用经过验证的输入锁步、原生权威引擎或 HTML5 权威适配器。

## 接手入口

- [联机卡顿排查与新项目验收模板](docs/NETPLAY_VISUAL_QA.md)（含双端数据复核命令和失败案例）
- [联机加载与缓存复用指南](docs/NETPLAY_LOADING.md)（含异机启动、故障注入和换游戏验收）

- [当前方向与证据索引](docs/NETPLAY_DIRECTION.md)：先辨认游戏、运行时与实际验证范围。
- [原作锁步维护与发布](docs/RETRO_LOCKSTEP_OPERATIONS.md)：当前 Windows 大厅、私有运行包、候选验收与发布。
- [联机工程总结](docs/NETPLAY_ENGINEERING_GUIDE.md)：房间、输入、准备、重连、性能和跨组件回退。
- [网站设计流程](docs/WEBSITE_DESIGN_WORKFLOW.md)：大厅、房间、预览、封面、加载与对局 UI 修改位置。
- [新游戏接入](docs/NEW_GAME_ONBOARDING.md)：先核实原作及已有联机协议，再选择适配路线。
- [精确构建与恢复](builds/README.md)：冻结的运行包清单、服务器完整归档和恢复方式。

## 当前构建与边界

当前房间流程版本为 `20261211-great-race-room-v8-final`：生死时速在统一房间选择角色/交通工具/文章并准备，资源就绪后自动倒计时；回房再战保留选择和胜场。采用全局/个人双版本、有限资源重试与加载中退出保护。[房间设计](docs/GREAT_RACE_ROOM_FLOW.md) · [最终验收](builds/verification/great-race-room-20261211-v8-final.json)

原版路线基线：已发布 `20261211-great-race-v7`，运行源提交 `5b210fbe9812611aa2500ba6155d0036f79a0468`：新增金山打字游戏2010《生死时速》的原版素材网页移植。本机及公网Edge/Firefox已通过实际抓捕、2090字符整篇逃脱、准备/刷新、断线恢复/到期、双方再战和返回；局域网另验房间与操作流程。BVN音量40%也已在实际公网双端独立通过。[v7部署与双端验收](builds/verification/great-race-20261211-v7.json)。[生死时速实现/原生证据](adapters/great-race/README.md) · [BVN音量记录](builds/verification/bvn-volume40-20261211.json)


最近完成的原作合作闯关版本为 `20261210-retro-campaign-v6`，运行源提交 `f98ab69821e1bca1c19f70d8500660b928a73c05`，验收记录提交 `33e9f70`。[机器可读记录](builds/verification/retro-campaign-20261210-v6.json) · [闯关与自适应方案](docs/RETRO_CAMPAIGN_FLOW.md)

| 游戏 | 实际路线 | 已有证据与范围 |
| --- | --- | --- |
| 生死时速（网页移植） | 原版VB6素材/规则取证，浏览器本地绘制、WebSocket服务器权威打字进度 | 原作LAN采用DirectPlay4；网页是新传输/规则移植，不承诺原EXE互通。本机/公网混合端准备、追捕/逃脱、再战与20秒恢复/到期通过；局域网操作流程通过 |
| 神奇小妖怪 / Square Meal | 原作 AVM1、本地完整模拟、25 Hz 输入锁步 | 用户确认可玩；v3 精确快照保留，v5 输入响应修复，v6 接入共用下一关协议；自然全关通关未验 |
| 坏蛋冰淇淋 / Bad Ice Cream | 原作 AVM2、30 Hz 输入锁步 | v6 公网混合浏览器普通输入完成第1关、进入第2关、刷新恢复及检查点一致；40关启动/操作检查通过，不等于40关全通 |
| 双刃战士 / Double Edged | 原作 AVM2、30 Hz 输入锁步 | 12关资源，真实房间、死亡结算和重开有记录；v6 接入共用下一关协议，原生自然通关需单独验收 |
| 双人旋转赛车 / Flipside | 原作 AVM2、25 Hz 输入锁步 | 完整物理状态、刷新重放及第一赛道普通输入完成有记录；Firefox 实时性能仍有不足 |
| 混乱大枪战 / Gun Mayhem Redux | 原作 AVM1 输入锁步 | 片内标题已核实；legacy gameId 保留，不能误称另一个 Chaos Faction 版本 |
| 死神 vs 火影 3.3 | 固定浏览器构建、本地模拟与帧同步 | 同源 `/bvn33/`、资源缓存、玩家对战及只读观战；启用声音目标40%，默认静音保留，公网双端0→0.4→0及真实战斗通过 |
| Q版泡泡堂7 | 原版 SWF、本地运行、40 Hz 输入锁步 | 2–4 人、原版资源、角色/装扮、规则和准备，见 [泡泡堂说明](docs/BOMB_IT_NETPLAY.md) |
| 疯狂小人乱斗 / Glorton | 固定 Python/Pygame 引擎、浏览器 WASM、本地绘制与原生权威确认帧 | 2–4 真人、自动人数、选角、地图投票、准备和重连，见 [Glorton说明](docs/GLORTON_MULTIPLAYER_RESEARCH.md) |
| 森林/光明/冰雪/水晶神庙 | 原 Phaser/Box2D 权威实例与结构化快照显示 | 具体版本、关卡、机关及重开证据分开记录，见 [HTML5手感与验证](docs/HTML5_FEEL_AND_LATENCY.md) |
| 迷宫坦克 | 本仓库服务端模拟与客户端插值绘制 | 2–6 人；计分、道具、命中和连续小局由统一模拟裁决 |
| 闪翼双星 | 现有输入镜像实验 | 不具备完整确定性证明，不能当作后续游戏正式联机的兜底方案 |
| 地震小恐龙 | 排除错误资源版本 | 当前材料未证明对应原作局域网/多人入口，不作为已完成联机游戏 |
| 原版 PvZ1 / pvz-coop | 原版 GOTY 数据 + PvZ-Portable C++→WASM；房主权威双端完整客户端 | 20261217-pvz1-g：标准页面、自动加入、中文昵称、断线等待/重连、gzip+4 分片并行加载；本机/公网双端验收（见 `adapters/pvz-coop/README.md`、`builds/verification/`） |
| PvZ2 Gardendless / pvz2-gardendless | 官方 0.16.31 Cocos Web 构建镜像；主机权威模拟 + 客机冻结镜像/意图转发；两席 JSON 中继 | 20261218-pvz2-f：Round 5 同步保真补齐——传送带关卡卡池/槽位镜像（客机冻结本地传送带）、金币/宝石/能量豆掉落与墓碑镜像及客机收集意图、抛射/回旋镖投射物（cabbage/corn/butter/boomerang）与僵尸死亡淡出/受击表现镜像、客机选卡→开局窗口完全冻结、默认中文但尊重手动语言（新房间仍默认中文）、异步 teardown 守卫；verify-round5 29/29、verify-round4 36/36 回归、本机/候选/公网双端验收（`adapters/pvz2-gardendless/README.md`、`builds/verification/pvz2-gardendless-20261218-f.json`）  Round 6/5：PvZ1 风格标准页面 + 独立全屏、正常推进存档与单一自由选关入口、按玩家隔离选卡/放置、按画布矩形映射光标、图鉴/花园/商店场景同步；传送带/掉落/墓碑/抛射/死亡/语言/teardown 同步与 verify-round6 19/19、round5 29/29、round4 36/36；本机/候选/公网验收记录见 `builds/verification/pvz2-gardendless-20261218-f.json`；**20261218-pvz2-g（Round 6）**：PvZ1 风格标准页面 + 独立全屏（画布 SubFrame 适配）、正常推进存档（coin/gem 0、egypt1 解锁，其余锁定）与大厅单一「自由选关」入口、按玩家隔离选卡/放置（客机选卡不改主机 ui.index）、按画布矩形映射远端光标、图鉴/花园/商店场景同步、HUD 集成面板（调试按钮隐藏）；verify-round6 19/19、round5 29/29、round4 36/36，本机/候选/公网验收记录见 `builds/verification/pvz2-gardendless-20261218-g.json`；**20261218-pvz2-h（Round 7）**：修复同浏览器双标签联机——后台标签 rAF/定时器节流导致 P2 看不到 P1 新种植物与卡顿（Worker 驱动 rAF + rAF 化定时器 + 隐藏时自动 `cc.game.resume()`）、localStorage 按 room+seat 隔离（guest 不再写存档/主机 storage-diff 去重节流）、消除 guest splash 跟随风暴与 host intro/chooser 竞态；大厅 `?level=..` 房间改为自动进入关卡并自动选卡开局（跳过主菜单/世界地图/选卡/Let's Rock，`coopmenu=1` 可关闭）；verify-round7 8/8、round6 19/19、round5 29/29、round4 36/36，验收记录见 `builds/verification/pvz2-gardendless-20261218-h.json`；**20261218-pvz2-i（Round 8 热修）**：修复迟到客机（主机先自动开局后客机才加载完成）被误判为无选卡关、卡在 SeedChooser/植物锁定界面进不来的竞态——改由 host `start` 元数据/快照选择分支，`guestFinalizeStart` 等本地选卡槽就绪后再镜像卡片与 `letsRock`；`probe-late-guest.mjs` 复现并验证，记录见 `builds/verification/pvz2-gardendless-20261218-i.json`；**20261218-pvz2-j（Round 9 热修）**：修复客机不能种植——快照改为下发客机自己的选卡态 `gsel`（不再用 host 的 `ui.index` 覆盖客机）、客机只转发可选卡并拦截冷却/阳光不足点击（附提示）、主机校验 select 并放置后消费客机选卡；默认音量设为 50%（音乐+音效，`applyDefaultVolume50`，之后玩家手动调节仍生效）；verify-round9 11/11 及全部回归通过，记录见 `builds/verification/pvz2-gardendless-20261218-j.json`；**20261218-pvz2-j（Round 9+10）**：修复客机不能种植（快照改下发客机自己的选卡态 gsel、客机只转发可选卡并提示、主机校验并消费选卡、客机卡组/冷却独立）；默认音乐/音效 50%；自动开局进入原生选卡不跳过——双方各自选卡（可用相同或不同卡组，非互斥），客机按自己卡组/冷却由主机生成并镜像；verify-round10 与全部回归通过，记录见 `builds/verification/pvz2-gardendless-20261218-j.json`；**20261218-pvz2-k（Round 11 热修）**：修复主机小窗/非最大化窗口鼠标点击错位（窗口 resize 后页面壳强制刷新 `cc.view` 适配缩放，原先 SubFrame 缓存样式导致 view 缩放陈旧）；加固客机开局收尾（放宽本地选卡就绪等待、卡组补全回退、`letsRock` 最多 3 次重试并清 rocked），避免主机已开局而客机停在 SeedChooser；真实鼠标选卡/客机先点 Let's Rock/主机点击开局全流程探针验证；记录见 `builds/verification/pvz2-gardendless-20261218-k.json`；**20261218-pvz2-l（Round 12 热修）**：暂停改为主机权威并双向同步（客机 Esc/继续游戏本地可点、发送 pause 意图，主机快照带 paused，主机继续/取消时客机暂停界面自动关闭，主机暂停时客机自动打开）；战斗中禁用失焦自动暂停（`KeyListener.onWindowUnFocused` 拦截 + AutoPause 强制关闭），修复切窗口导致客机单边暂停卡死；客机选卡收尾增加 epoch/phase 容错、`guestReady` 重发与看门狗重试；记录见 `builds/verification/pvz2-gardendless-20261218-l.json`；**20261218-pvz2-m（Round 13 热修）**：修复客机空卡——`guestFinalizeStart` 改为按主机 start 元数据判断选卡关（不再因本地 chooseCardMode 尚未解析而跳过补卡组），等待客机本地选卡模式解析后再补卡并 letsRock；新增真实鼠标全流程验收 `verify-round13.mjs` 10/10（双方真实点击选卡、客机先点 Let's Rock、主机原生按钮开局、客机种子库 4 张卡非空、主机真实点卡种向日葵、客机真实点卡种土豆雷并镜像/扣阳光、Esc 暂停同步与主机取消自动关闭、窗口缩放后视图自动同步且点击正确、无页面错误）；记录见 `builds/verification/pvz2-gardendless-20261218-m.json`；**2026-12-19 Round 14（真实菜单/选关/退出重开验收，release m 不变）**：真实鼠标 21 项本地+公网 21/21 PASS —— 主菜单设置/玩家档/Play、世界地图锁定节点无操作、图鉴/花园/商店真实点击与客机点击转发、商店 Coin/Gem 页签、游戏内选关面板（13 世界/499 天、锁定不可点、解锁 Egypt2 后真实点击切换并双端跟随）、HUD 与原生暂停的继续/重新开始/退出游戏（含确认窗口）、客机退出回大厅/主机等待、HUD 返回房间；未发现产品缺陷（仅测试侧适配），公网仍为 `20261218-pvz2-m`；记录 `builds/verification/pvz2-gardendless-20261219-round14.json`；**20261218-pvz2-n（Round 15 热修）**：修复客机显示主机掉线而主机看客机正常——pairing 自愈（`notePeerMessage` 收到对端任意数据帧即恢复 `paired=true`、隐藏过期离线覆盖层/重请 resync），中继控制帧不再因背压丢弃；探针 `probe-lost-peer-joined` 4/4、平台候选/公网 PASS，记录 `builds/verification/pvz2-gardendless-20261219-n.json`；**20261218-pvz2-o（Round 16 热修）**：修复选卡界面内 HUD 选关/重开被 `hostCycleRunning` 拒绝、客机只比 epoch 不比关卡 ID 及 inGame 切关不等待新 `LevelPlay`、客机自动开局等待原生 2s 镜头平移+Ready/Set/Plant 过场（4.4s→0.25s）；新增 `probe-switch-chooser`（选卡中切关+重开+自动开局 PASS）、`probe-late-guest-started`（房主先进战斗后客机加入自动同关 4/4，5.4s）、Round14 真实鼠标 21/21；记录 `builds/verification/pvz2-gardendless-20261219-o.json`；**20261218-pvz2-p（Round 17 大修）**：显式客机确认后才开局、取消选卡发 -1、原生占格校验防重叠、共享阳光真值、僵尸护甲别名同步（egypt_armor1）、加速 1↔1.5 双向同步、客机设计坐标点击/面板同步/地图直接 moveBy 拖拽同步、胜利不再停镜像+原生奖励注入（时空地图/新植物 火爆辣椒 双端一致）、通关/购买植物双端内存+localStorage+刷新恢复；探针 battle 12/12、menu 12/12、end 9/9、plantreward 5/5、round14 21/21，候选/公网 PASS；记录 `builds/verification/pvz2-gardendless-20261220-p.json`；**20261218-pvz2-q（Round 18 热修）**：修复主机提前点「一起摇滚吧」绕过等待门槛单独开局、客机准备状态无 ACK（客机误报已选好/主机收不到真实准备）、选卡界面入场动画期间真实点击丢失（`waitChooserReady` 等 `seedChooser` 实际滑入显示后才进入可交互状态）；双向准备 ACK/拒绝计数、撤卡即撤销准备并重新确认；两项新探针 late-chooser 6/6、early-host 5/5，回归 battle 12/12、menu 12/12、end 9/9、plantreward 5/5、round14 21/21，候选/公网 PASS；记录 `builds/verification/pvz2-gardendless-20261220-q.json`；**20261218-pvz2-r（Round 18b）**：客机选卡中 HUD 由「准备中」修正为「选卡中」（`sceneLabelForHud` 识别 `hostChoosingStage/phase`）；Round13 主机真实鼠标种植改用扫描空格 (2,2) 后 10/10 PASS；原生 PlantBriefIntroduction 预览/右键/Esc 记为原生边界；候选/公网 release r PASS；记录 `builds/verification/pvz2-gardendless-20261220-r.json` |

v6 冰淇淋同机 Firefox120帧对照中，推进中位耗时由135ms降至72ms。完整状态检查仍可能造成短顿，不能宣称所有设备达到30FPS。完整条件与细微 RGB 舍入差异见 [性能边界](docs/RETRO_LOCKSTEP_PERFORMANCE.md)。

## 本地开发

需要 Node.js22或以上和 `npm ci`。私有游戏、运行时、原版素材及构建工具按各适配器文档准备，不包含在公开源码目录中。

```powershell
npm ci
npm test
node scripts/verify-lockstep-layout.mjs
```

多游戏大厅入口是 `scripts/start-game-lobby.mjs`，不是 `npm start`。资源参数及服务器实际配置见 [维护与发布](docs/RETRO_LOCKSTEP_OPERATIONS.md)。真实原作验收使用 `verify-retro-lockstep-room.mjs`、`verify-retro-campaign.mjs` 等脚本，必须记录所选运行包身份与入口。

`npm start` 仍启动早期原创 AS3 两方块探针。它用于网络基础回归，不是当前多游戏网站，也不能替代原作游戏测试。[探针说明](experiments/as3-probe/README.md) · [历史探针报告](docs/VERIFICATION_REPORT.md)

## 代码与资料位置

| 路径 | 修改内容 |
| --- | --- |
| `config/games/`、`server/game-adapter.mjs`、`server/game-catalog.mjs` | 游戏清单、实际运行时、目录及能力验证 |
| `server/room-lobby.mjs`、`server/room-registry.mjs` | 房名、密码、席位、会话与持久化 |
| `server/lockstep-match.mjs`、`public/lockstep/` | 有序输入、完整状态检查、重连回放、结算与下一关 |
| `adapters/<game>/`、`scripts/provision-*.mjs` | 自编原作桥、只读检查器、可复现构建转换 |
| `public/lobby/`、`scripts/html5-research-host.mjs` | 大厅/房间 UI 和共用对局外壳 |
| `scripts/prepare-bvn33-sidecar.mjs`、`server/bvn33-*` | BVN 私有侧车的生成、同源代理与大厅协调 |
| `adapters/glorton-browser/`、`public/glorton-online/` | Glorton 引擎输入、绘制、浏览器会话与备战 |
| `adapters/great-race/`、`server/great-race-match.mjs` | 生死时速原生规则证据、原版素材网页显示、权威逐字/进度协议 |
| `tests/`、`scripts/verify-*`、`builds/verification/` | 协议回归、实际游戏验收和去敏结果 |
| `builds/manifests/`、`builds/archives/` | 冻结清单与注明的私有加密快照 |

## 发布与回退

PCSERVER：`ssh pcs`，部署根 `D:/GameLobby`。局域网入口 `http://10.13.24.1:8787/`，公网入口 `http://39.108.93.52:10011/`。实际活动版本读取服务器 `current-release.txt`，不能从旧交接文件猜测。

在独立候选目录/端口验收，核对应用、桥接器、所选 SWF 和资源清单。切换前检查在线玩家；只调整本次必要的任务。公网需用真实入口复验游戏和刷新恢复。回退时恢复同一组应用、游戏包和选择器，保留用户房间与固定验证标签。

## 证据与旧结论

当前维护依据是实际源码、冻结文件摘要和注明条件的运行记录。早期流媒体画面、坐标终点、加载完成或原创夹具，均不能证明原作完整联机。已被推翻的操作建议已从接手入口清除；历史原文仍可通过 Git 查阅。[旧结论纠正表](HANDOVER-RETRO.md#已撤销的结论)

仓库保存自编代码、验证工具和来源说明。原版游戏、素材、私有访问凭据及反编译完整输出按各自私有资源约定管理。
