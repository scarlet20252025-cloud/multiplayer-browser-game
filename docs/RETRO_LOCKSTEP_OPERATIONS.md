# 经典小游戏原作锁步：维护与发布

更新于 2026-12-10。本文件描述当前 Windows 大厅的实际链路；早期 `npm start` 的服务端 Chromium 探针并不是这些原作的生产启动方式。验收结果和范围见 [迁移记录](RETRO_LOCKSTEP_MIGRATION.md)，已确认的神奇小妖怪精确快照见 [构建恢复](../builds/README.md)。

## 一次输入经过哪里

大厅 `public/lobby/lobby.mjs` 创建/加入统一房间，双方确认 `levelId`。`server/room-lobby.mjs` 发放各自席位票据，由 `server/lockstep-match.mjs` 确认输入顺序、限制领先帧数、核对检查点和处理断线。浏览器 `public/lockstep/client.mjs` 在父页维护真实网络时间，加载游戏包的 `netplay.mjs`。后者创建独立 iframe，里面才安装固定时钟并运行完整原作 Ruffle。

每个玩家只提交自己的按键；服务器广播有序输入，不模拟原作，也不传图像或角色坐标。每端本地运行全部玩家、敌人、碰撞和关卡机关。检查点是原作未来行为相关的完整语义状态摘要；失步时停局，禁止偷偷覆盖坐标来掩盖错误。

合作闯关的最终ACK还核对原作 outcome。下一关/重试由各席独立选票达成一致，关卡切换同步更新大厅 session、票据和浏览器地址；窗口宽高适配只影响显示。当前 v6 的维护入口见 [闯关与适配方案](RETRO_CAMPAIGN_FLOW.md)。

## 修改位置

| 修改内容 | 入口 |
| --- | --- |
| 大厅名称、顺序、容量、公开与否、原始帧率 | `config/games/retro-*.json` |
| 双人合作文案、关卡号和确认流程 | `public/lobby/lobby.mjs` |
| 对局壳、加载、键位、重连与重开 | `public/lockstep/` |
| 某款原作启动/输入/结果/状态访问器 | `adapters/<包名>/` |
| 原作补丁与完整运行包生成 | `scripts/provision-<包名>.mjs` |
| iframe 固定时钟 | `scripts/ruffle-clock.mjs` |
| 游戏包静态路由、压缩与缓存 | `scripts/html5-research-host.mjs` |
| 房间/席位/输入协议 | `server/room-lobby.mjs`、`server/lockstep-match.mjs` |

原作 SWF、完整反编译源码、XML 和生成包在忽略的 `local/` 中。Git 提交自己编写的注入代码、变换器、验收脚本和清单。不要把反编译原作整段复制进补丁；不要提交票据、密钥或含票据的原始浏览器网络记录。

## 复用时必须重新核对

1. 先核对片内标题、作者、SWF SHA、AVM1/AVM2 和原始帧率。旧文件名和旧调查结论都不能代替证据，例如 legacy `retro-chaos-faction` 实际是 **Gun Mayhem Redux**。
2. 初始化使用真实菜单/控制器的双人入口。资源要等待响应体完成；XML 密码散列必须来自原作初始化参数。跳过菜单不代表可以跳过原作控制器、输入或音效初始化。
3. AS2 `ExternalInterface.addCallback` 是三个参数，AS3 是两个。Ruffle 配置 `allowScriptAccess` 用布尔 `true`。固定 Date/performance/rAF 要先于 Ruffle，仅作用于 iframe；父页 WebSocket、超时和界面继续使用真实时钟。
4. 隔离每次重放的 SharedObject/localStorage。游戏内存档是否存在会影响初始化分支和随机数消耗，不能让两位玩家读取各自旧存档。
5. iframe 阻止 Ruffle 自带的隐藏暂停；父页照常释放按键。否则隐藏后网络还在发帧，而 Flash 没有推进。
6. 语义检查必须包含私有变量、随机行为计时器、活动物体、接触冲量和机关静态字段。AS3 `for..in` 不枚举封闭字段；不能只摘要坐标。只读访问器重编译父类后，必须核对继承闭包的命名空间兼容性。
7. `hostFrame++` 不是原作正常运行证明。读取真实 world/update 帧，捕获原作 ErrorEvent；若原作停止更新却宿主继续，须失败并报告原因。结算的原生停战则单独按真实结果判断。
8. 运行时固定 `@ruffle-rs/ruffle@0.7.1`。改变运行时、访问器、资源或启动路径即是新构建，必须重新验收，不覆盖用户确认的基线标签。

## 本机验收

先运行各适配器 README 的构建与逐帧测试，再跑真实房间：

```powershell
node scripts/verify-retro-lockstep-room.mjs --game retro-double-edged --port 19612
node scripts/verify-retro-lockstep-room.mjs --game retro-bad-ice-cream --port 19614
node scripts/verify-retro-lockstep-room.mjs --game retro-rotate-racer --port 19616
node scripts/verify-retro-lockstep-room.mjs --game retro-chaos-faction --port 19618
```

默认 Chromium/Firefox 混合端。真实移动/攻击、隐藏恢复、初始及持续检查点、短断网、刷新输入重放、故意失步停止都要通过。结束/自然通关/下一关另外用原作正常输入证明；不能写死健康或通关字段来伪造。

性能验证和功能验证分开记录。避免多位代理同时跑大量 Ruffle 浏览器导致测试机 CPU/内存饱和；这曾造成席位重连超时，串行复验才区分出真问题。记录每帧模拟、检查点耗时和刷新重放总时间；不得仅靠放大超时或删除状态检查宣布成功。

## Windows 服务器发布

SSH 别名 `pcs` 指向 `10.13.24.1`，部署根为 `D:/GameLobby`。局域网主页面 8787、公网内部 22333 经已有 FRP 映射到公网 10011；大厅 WebSocket 分别为 8788 / 22334（公网 10012）。不要修改其它游戏的 FRP 或 BVN 服务。

2026-12-11准备v7时发现旧任务wrapper含无效残留行，另一个旧副本又丢失Glorton配置。维护源码现为 `scripts/windows/Run-GameLobbyWorker.ps1`，部署时使用服务器 `ops/` 下核对过的副本并查看实际Scheduled Task Actions。它必须保留Glorton回环服务 `18781`、`glorton-provider`和固定runtime根目录等现用环境，不能只修语法却让其它游戏从目录消失。本次已将LAN/Public任务统一到此有效worker并启动v7；BVN/FRP未重启。实际大厅、原版资源入口和GreatRace双端玩法已验，见 [v7记录](../builds/verification/great-race-20261211-v7.json)。`ValidateOnly` 仍仅证明启动参数，不能视为整站玩法通过。

私有子目录也属于发布闭包：v6曾因漏复制 `app/glorton-provider` 而使 `/glorton-local/index.html` 实际404。v7已按旧已用包保全21文件/73,449,746字节，并恢复入口HTTP200，不代表Glorton玩法重新验收。必须在候选目录验证这些真实入口和依赖，不能只看Git文件齐全或大厅HTTP200。[私有包与回退范围](../builds/README.md#v7还需保全的非git私有子包)

1. 使用新release名，复制当前 `releases/<当前>/app` 为新app并覆盖本次源文件，暂不切指针。另查BVN等独立worker的实际进程/任务路径：应用指针不等于正在运行的侧车版本；若worker启动器会从新release恢复，则同时保留兼容的 `bvn/` 等子包，不能只复制app。
2. 运行 `stage-private-lockstep-builds.mjs` 到全新目录。只选 `build.mjs` 指定的 SWF，排除早期试验留下的旧文件；打包后保存逐文件 SHA 清单。
3. 新私有包位于 `assets/private-games/<包名>`。已确认的 `square-meal` 不重建、不覆盖。先解包到临时目录并按清单校验，再原子移动新目录到正式位置。
4. 用临时 Scheduled Task、独立回环端口和独立 rooms 文件启动候选版本。SSH 会话里的 `Start-Process` 子进程可能随会话退出而被 Windows Job 清理，不能拿它当持久服务。
5. 运行语法/协议回归和候选房间验证。切换前查询两个大厅 `/api/rooms`，有在线玩家或进行中的对局时先继续其它工作，不能误杀。
6. 备份 `current-release.txt`，写入新 release，重启 `GameLobby-Lan` 和 `GameLobby-Public`。保留此前 app 和全部数据；不删除用户房间。`GameLobby-Retro` 仅承载历史静态资源和封面，若改它的入口也要更新其活动路径。
7. 在实际公网入口跑混合浏览器房间；记录部署版本、包清单与结论。测试房间用独立前缀，验证后退出，按现有空房 TTL 回收。
8. 失败回滚时只恢复 release 指针并重启上述大厅；原作包用独立目录/备份恢复。禁止覆盖固定的 `verified/square-meal/20261210-v3` 标签。

地震小恐龙现有资源版本没有得到正确联机入口的证明，本轮隐藏并保留供后续核对，不能把其它原作迁移通过外推给它。
