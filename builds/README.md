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
node scripts/start-game-lobby.mjs --root local/restored-private-games --shanyi-root local/restored-private-games --manifests-dir local/square-meal-only --viewer-port 19601 --lobby-port 19602 --host 127.0.0.1
```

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
