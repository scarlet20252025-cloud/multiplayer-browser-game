# 已确认构建与恢复

## 神奇小妖怪：用户确认成功的 v3

- 源码固定标签：`verified/square-meal/20261210-v3`，对应 `87e67a6`。
- 精确文件清单：[square-meal-20261210-user-confirmed-v3.json](manifests/square-meal-20261210-user-confirmed-v3.json)。
- 完整运行包：`archives/square-meal-20261210-user-confirmed-v3.enc`，是正式服务器包的逐字节快照，包含 66 个文件、变换后的游戏、50 关资源和固定的 Ruffle 运行时。
- 原作资源按现有私有资源约定保存，因此仓库内完整包使用 AES-256-GCM 加密。恢复密钥保存在本机 `local/build-archives/keys/` 和用户服务器 `D:/GameLobby/conf/build-keys/`，**不在 Git 内**。仓库有完整密文，而非只记录一个已经可能消失的外部下载链接。
- 明文包另存 `D:/GameLobby/build-archives/square-meal-20261210-user-confirmed-v3.tar.gz`。文件 SHA-256 和私有恢复路径均在清单中。已实际解密、解包并核对全部 66 个文件。

迁移其它游戏时禁止覆盖此包或移动基线标签。新实验使用新构建 ID、独立目录及新标签。开发分支上的修改不会改变已经保存的构建。

## 恢复与比对

从仓库当前分支取得恢复脚本和密文，然后在本机执行：

```powershell
New-Item -ItemType Directory local/build-archives/keys -Force
scp pcs:D:/GameLobby/conf/build-keys/square-meal-20261210-user-confirmed-v3.key local/build-archives/keys/
node scripts/archive-private-build.mjs --mode decrypt --input builds/archives/square-meal-20261210-user-confirmed-v3.enc --output local/build-archives/restored-square-meal-v3.tar.gz --key local/build-archives/keys/square-meal-20261210-user-confirmed-v3.key
New-Item -ItemType Directory local/restored-private-games -Force
tar -xzf local/build-archives/restored-square-meal-v3.tar.gz -C local/restored-private-games
node scripts/verify-build-manifest.mjs --manifest builds/manifests/square-meal-20261210-user-confirmed-v3.json --root local/restored-private-games/square-meal
```

脚本不覆盖已有输出；如已经恢复，直接执行校验。恢复失败、密钥不符、内容篡改或有额外文件会明确报错。

需要回到当时的平台代码时，可在独立 checkout 中切到上述标签，执行 `npm ci`，使用恢复的私有包启动。只有神奇小妖怪的测试清单可这样准备：

```powershell
New-Item -ItemType Directory local/square-meal-only -Force
Copy-Item config/games/retro-magic-monster.json local/square-meal-only/
node --input-type=module -e 'import path from "node:path"; import {startGameLobby} from "./scripts/start-game-lobby.mjs"; await startGameLobby({root:path.resolve("local/restored-private-games"),shanyiRoot:path.resolve("local/restored-private-games"),manifestsDir:path.resolve("local/square-meal-only"),viewerPort:19601,lobbyPort:19602,host:"127.0.0.1"});'
```

选择单款manifest目录使用上述 `startGameLobby` API；现有CLI没有 `--manifests-dir` 参数，不要把API选项当成已安装CLI能力。

不要把私有密钥、解密后的包或带席位票据的网络记录加进 Git。

## 后续“通关/下一关”验收

本节描述 v3 基线冻结时的待验范围。v6 现已实现共用下一关流程，并对冰淇淋普通输入通关及进入第二关单独取证；最新结论见文末 v6 和其验收记录，不修改历史基线的通过范围。

用户确认的是正常联机可玩；现有自动验收证明了选关、移动/攻击、死亡结算和重开。**自然通关及通关后直接投票进入下一关，尚未因此获得通过结论。**

后续须分别记录以下场景的双端关卡、种子、帧号和状态摘要：

1. 用普通输入完成当前关卡，双方在相同帧确认通关，动画和结算完整。
2. 仅一人选择下一关时不提前开局、不重置另一人的确认状态。
3. 双方同意后同时进入下一关，并生成新的、相同的初始摘要。
4. 在结算、确认期间以及新关卡加载时断线/刷新，席位与关卡不会串局。
5. 最后一关不产生不存在的第 51 关入口；重开与返回房间仍可用。

每项保留通过或失败的实际证据，并与这份已确认基线比较。不能把直接改 `level_complete`、跳关或仅看到关卡列表当成自然通关证明。

## 其它原作迁移构建

`98baa6d` 保存双刃战士、坏蛋冰淇淋和混乱大枪战的自编适配器、生成器与真实验收脚本。逐文件快照清单：

- [双刃战士](manifests/retro-20261210-v4-double-edged.json)：当前选定原作补丁 `8fbf6e23a99d79276ad6`，仅12份正确关卡XML。
- [坏蛋冰淇淋](manifests/retro-20261210-v4-bad-ice-cream.json)：修复继承命名空间及终局弹窗的 `bcaf634579e9b760175a / e0d0fd90d0a6663d8425` 组合。
- [混乱大枪战](manifests/retro-20261210-v4-chaos-faction.json)：片内证实为 Gun Mayhem Redux，当前 `d2b528af2ca470c055c5`；旧gameId保持兼容。

三款的完整私有快照保存在用户服务器 `D:/GameLobby/build-archives/retro-three-20261210-v4b.tar.gz`，SHA-256 为 `633dbaafb46901f4bb9375283167f297deca850b05ee23fb09d635f2a504fe0d`。下载到新目录后，分别使用本节清单和 `verify-build-manifest.mjs` 校验各包。它与神奇小妖怪已确认基线是独立构建，不替换或移动上述固定标签。

快照保存不代表每关自然通关已验收；以 [迁移记录](../docs/RETRO_LOCKSTEP_MIGRATION.md) 中逐项证据为准。新构建必须产生新清单，不要改写这些历史清单来适配未来产物。

赛车另有独立的 [431b/99b运行包清单](manifests/retro-20261210-v4-rotate-racer.json)，完整私有快照为 `D:/GameLobby/build-archives/retro-racer-20261210-v4.tar.gz`，SHA-256 `01ba5c01c84a4d0a196475d9c630091addc9eac5470ecf885231f69e290311f3`。它通过原视图/优化视图及正常/重放340帧完整语义对照和实际混合房间刷新恢复。Firefox实时25Hz仍未达到，不能将重放修复或归档当作帧率结论。

正式运行代码为 `a9fa76e`，release `20261210-retro-original-lockstep-v4`。[公网验收汇总](verification/retro-20261210-v4.json) 单独保存已通过项目和待验范围；[赛车第一赛道自然胜利轨迹](verification/flipside-track1-natural-inputs.json) 可以在相同种子/构建中重放，后续验证进入下一关不必先伪造终局。验证文档/脚本的后续提交不会改变这些冻结SWF和基线标签。

## 后续响应修复 v5

2026-12-10 后续使用 `8a1d6af` / `20261210-retro-responsive-v5` 修复小妖怪和冰淇淋的控制延迟：[修复与实测](../docs/RETRO_RESPONSIVENESS_FIX.md)、[机器可读验收](verification/retro-responsive-20261210-v5.json)。原用户确认标签保持不变。

- 小妖怪：[清单](manifests/retro-20261210-v5-square-meal.json)，服务器 `D:/GameLobby/build-archives/retro-responsive-square-v5.tar.gz`，SHA-256 `b1d85fde2acc8543d9b2fc45f90abafb4bccba80f82593e0c256538b675d423b`。
- 冰淇淋：[清单](manifests/retro-20261210-v5-bad-ice-cream.json)，服务器 `D:/GameLobby/build-archives/retro-responsive-badice-v5.tar.gz`，SHA-256 `a2574f73910e056d6d706753b29aea367b37a7e6edfc6eb1c30b6c2b7194e8b7`。

两包正式路径仍为 `assets/private-games/square-meal` 和 `bad-ice-cream`；v4前版完整备份在相邻的 `square-meal.before-responsive-v5` / `bad-ice-cream.before-responsive-v5`。回滚须同时恢复匹配的应用release和私有包，不能只换源代码或只换SWF。

## 合作闯关与画面优化 v6

构建 ID：`20261210-retro-campaign-v6`。方案见 [结算、下一关与适配设计](../docs/RETRO_CAMPAIGN_FLOW.md)。此前 v3/v4/v5 的固定标签、清单和完整服务器快照保持不变。

本版运行包清单：

- [冰淇淋](manifests/retro-20261210-v6-bad-ice-cream.json)：bcaf 宿主、022e 原作，有限动画树栅格缓存和明确的成功/失败结果接口。
- [小妖怪](manifests/retro-20261210-v6-square-meal.json)：保留 fcbf 响应原作，仅桥接成功/失败结果。
- [双刃战士](manifests/retro-20261210-v6-double-edged.json)：保留 8fbf 原作，仅桥接成功/失败结果。

完整三包归档位于用户服务器 `D:/GameLobby/build-archives/retro-campaign-v6-runtime.tar.gz`，SHA-256：`61967153c9df267cf8aa3c2ec6edad43c305cfcc81d59424b536f262286187bd`。恢复到新目录后，逐一使用本节清单和 `verify-build-manifest.mjs` 校验，不以目录名代替文件身份。

发布时三包前版备份使用相邻的 `*.before-campaign-v6` 目录。回滚需同时恢复应用 release、三包和对应选择器；不能把只换 CSS/桥接器当成完整恢复。v6 的少量透明叠加 RGB 舍入差异和仍存的检查点卡顿记录在 [冰淇淋 MODLOG](../adapters/bad-ice-cream/MODLOG.md)，不宣称所有浏览器已满 30FPS。

通关/下一关的实际验证范围见本次 `builds/verification/retro-campaign-20261210-v6.json`；40 关启动不等于 40 关自然通关。


## v7已发布：生死时速网页移植与BVN40%音量

release：`20261211-great-race-v7`，运行源提交 `5b210fbe9812611aa2500ba6155d0036f79a0468`。本机与公网Edge/Firefox均完成真实输入抓捕和2090字符逃脱、准备与重开、20秒恢复/到期、返回；局域网另验房间和操作流程。[实际发布/验收](verification/great-race-20261211-v7.json)。此前v3/v4/v5/v6清单、完整归档与冻结标签全部保留。

- 生死时速采用原版素材与经VB6/DirectPlay4静态取证的进度同步结构，网页运行新服务器权威WebSocket协议；不是在浏览器执行原exe，也不承诺原exe协议互通。[原作身份/构建说明](../adapters/great-race/README.md) · [可复现原生取证](verification/great-race-native-20261211.json)
- 本机实际输入覆盖准备/角色/文章、P1准备刷新与P2工具变更隔离、追捕/完成文章逃脱、双方再战、20秒恢复/到期和返回。生死时速82文件运行包已冻结：[逐文件清单](manifests/great-race-20261211-v7.json)。其中 `cover.webp` 由原版菜单自动裁取，随私有素材包保存，不是生图或另造封面。新版本不覆盖旧确认包。
- BVN40%声音是已独立完成的公网变更：[双端原Ruffle音量与原版战斗记录](verification/bvn-volume40-20261211.json)。默认静音0，开启0.4，关闭0。实际worker可来自独立旧release路径，新应用release中的兼容 `bvn/` 子包也须保留供worker恢复，不能仅恢复app目录。

完整运行包：服务器 `D:/GameLobby/build-archives/great-race-20261211-v7.tar.gz`，SHA-256 `9f9facb2e193686b6ada0a84718247497f6a533a6b883de1d8c69f4d4105bc03`。归档顶层为 `great-race/`；解到独立目录后验证，不能只检查压缩包存在或页面能开。

```powershell
New-Item -ItemType Directory local/build-archives -Force
scp pcs:D:/GameLobby/build-archives/great-race-20261211-v7.tar.gz local/build-archives/
if ((Get-FileHash local/build-archives/great-race-20261211-v7.tar.gz -Algorithm SHA256).Hash -ne '9F9FACB2E193686B6ADA0A84718247497F6A533A6B883DE1D8C69F4D4105BC03') { throw 'Archive hash mismatch' }
New-Item -ItemType Directory local/restored-great-race-v7 -Force
tar -xzf local/build-archives/great-race-20261211-v7.tar.gz -C local/restored-great-race-v7
node scripts/verify-build-manifest.mjs --manifest builds/manifests/great-race-20261211-v7.json --root local/restored-great-race-v7/great-race
```

仓库还保存完整包密文 [great-race-20261211-v7.enc](archives/great-race-20261211-v7.enc)，SHA-256 `23175363d29d7866b5a0da89e792694955c4859b38f0a515478734b4e82c4c63`。AES-GCM密钥保存在本机 `local/build-archives/keys/great-race-20261211-v7.key` 与服务器 `D:/GameLobby/conf/build-keys/` 同名文件，密钥不进Git。已实际解密、解包并核对82文件。

```powershell
New-Item -ItemType Directory local/build-archives/keys -Force
scp pcs:D:/GameLobby/conf/build-keys/great-race-20261211-v7.key local/build-archives/keys/
node scripts/archive-private-build.mjs --mode decrypt --input builds/archives/great-race-20261211-v7.enc --output local/build-archives/restored-great-race-v7.tar.gz --key local/build-archives/keys/great-race-20261211-v7.key
New-Item -ItemType Directory local/restored-great-race-v7-encrypted -Force
tar -xzf local/build-archives/restored-great-race-v7.tar.gz -C local/restored-great-race-v7-encrypted
node scripts/verify-build-manifest.mjs --manifest builds/manifests/great-race-20261211-v7.json --root local/restored-great-race-v7-encrypted/great-race
```

解密脚本拒绝覆盖已有输出；已恢复时直接运行核对，不删除用户现有包。该归档只恢复网页游戏包；部署/回退还需匹配的应用代码及BVN子包。源码与验收分别提交，标签 `verified/great-race/20261211-v7` 固定于包含验收记录的提交；运行源身份见上文，不将本机报告改成公网来源。


### v7还需保全的非Git私有子包

v7准备时确认v6应用缺少 `app/glorton-provider`，实际 `/glorton-local/index.html` 返回404/ENOENT。发布包从已有 `20261205-multiplegame-retro-mirror9/app/glorton-provider` 保全21文件、73,449,746字节，不在本轮重构该引擎；入口index的SHA-256为 `40e54d17c71ac3b88741683c2feb6ba35858c6943e8b541f4ec516769e865f40`。复制及HTTP恢复不是Glorton玩法重新验收。

BVN独立worker所用完整侧车也已复制到v6/v7，以免今后按新指针重启时缺少 `bvn/`。它不是仅凭应用源码即可重建的静态目录。发布/回退需核对应用、GreatRace运行包、`app/glorton-provider`、兼容BVN侧车以及wrapper的实际环境；Git归档和新游戏密文只覆盖各自注明的部分，不能把这些非Git依赖视为已经包含。


## v8早期候选：统一房间准备（保留研究快照）

`20261211-great-race-room-v8` 将角色、工具、文章及准备合并至统一大厅房间，游戏页不再二次选择。双方资源自动就绪后再倒计时，回房再战保留选项和胜场并重新准备。[流程/并发设计](../docs/GREAT_RACE_ROOM_FLOW.md)。v7标签与完整包保持原样；候选须通过当次局域网/公网验收后才作为现行版本。

[82文件清单](manifests/great-race-room-20261211-v8.json) · [完整包密文](archives/great-race-room-20261211-v8.enc)。运行包相对v7只变更 `client.mjs`、`index.html`；原版资源与规则模块散列相同。完整tar保存于服务器 `D:/GameLobby/build-archives/great-race-room-20261211-v8.tar.gz`，SHA256 `a572558d169b3e4d31035fd7bd3e7eeb97e1fa6edcaeffba7c4070c26eba30c5`。密文SHA256 `ab3e16c89e596a80bf6f2616fd22bb6bbdaaf6daa779d42dfd06995d3f2a1a83`，密钥位于本机 `local/build-archives/keys/great-race-room-20261211-v8.key` 与服务器 `conf/build-keys/` 同名文件，不进Git。已实际解密恢复并严格核对82文件。

```powershell
scp pcs:D:/GameLobby/conf/build-keys/great-race-room-20261211-v8.key local/build-archives/keys/
node scripts/archive-private-build.mjs --mode decrypt --input builds/archives/great-race-room-20261211-v8.enc --output local/build-archives/restored-great-race-room-v8.tar.gz --key local/build-archives/keys/great-race-room-20261211-v8.key
New-Item -ItemType Directory local/restored-great-race-room-v8 -Force
tar -xzf local/build-archives/restored-great-race-room-v8.tar.gz -C local/restored-great-race-room-v8
node scripts/verify-build-manifest.mjs --manifest builds/manifests/great-race-room-20261211-v8.json --root local/restored-great-race-room-v8/great-race
```

完整回退需恢复匹配的应用和网页包，不能仅换大厅JS或仅换角色资源；共用的BVN/Glorton私有依赖继续保全。


### v8最终83文件包

早期v8公网复测出现单张原图瞬时502，最终包新增有界资源重试、四并行下载和加载中结束清理；不以本机通过掩盖这次实际失败。最终运行包与清单独立于早期候选：[83文件清单](manifests/great-race-room-20261211-v8-final.json)、[完整私有密文](archives/great-race-room-20261211-v8-final.enc)。当前发布为 `20261211-great-race-room-v8-final`，运行源提交见 [最终验收](verification/great-race-room-20261211-v8-final.json)；旧候选一次公网502失败单独记录，不当成成功基线。

服务器tar：`D:/GameLobby/build-archives/great-race-room-20261211-v8-final.tar.gz`，SHA256 `4d405cab837e569b4ebe95e1756061ff505828e50f6bd0d7afc7dcf7aaf863e6`；密文SHA256 `723685c57fd31bdc3a425a0fd09d6d87203995dae5f2809f9f5b062604ae4fd8`。私钥位于本机 `local/build-archives/keys/great-race-room-20261211-v8-final.key` 与服务器 `conf/build-keys/` 同名文件，不在Git内。恢复步骤沿用上节，但输入/密钥/输出文件均使用 `v8-final` 独立名称，验证manifest也改为83文件的最终清单，不覆盖任何旧恢复目录。
