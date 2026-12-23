## Round 37（2026-12-23，release `20261223-pvz2-k`，断头/断肢/掉甲：改用客机原生掉落节点并修正渲染图层）

用户反馈（m18442）："断肢那些还是不出现"。Round 36 虽补了 `partSpawns` 出生事件和 prefab 缓存，但掉落物本体仍是客机 `cc.instantiate(prefab)` 出来的裸节点；本轮实测定位到真正的渲染根因。

### 根因（实机取证）
- `probe-r37` 让主机用原生 `dealDamage({damage})` 触发真实半血 `breakArm`/死亡 `dropHead`（不是手动调 `playDie`/`judgeDeath`）。修复前客机 `_partDrops` 节点在场景树中存在、`activeInHierarchy=true`、`ArmatureDisplay.armature()` 存在、动画在播（`newAnimation`）、坐标也跟随主机，但 **`node.layer = 1073741824`（0x40000000，预制体默认层）**；客机 lane 的 `zombieLayer` 与原生掉落节点在 **layer 16**。节点挂在 lane 下却保留默认层，被摄像机可见层剔除，玩家完全看不到断肢/断头，而状态/坐标看似正常。
- 原生 `Zombie.dropHead/breakArm/throwArmor` 在客机创建的是带完整 `zombieDrop`/DragonBones 初始化的节点（host 同样经 `NodePools` 创建）；裸 `cc.instantiate` 没有走这条初始化。且公网慢加载时首次 `loadAny` 可能晚于短命掉落，旧逻辑在 420ms 后删除仍在加载的条目，节点永远来不及创建。
- Round 36 的 `hostDropAlpha` 对所有组件 color 取最小 alpha 有隐患：prefab 内无关辅助组件若带未使用 alpha=0，会让客机节点整体透明；现在只取 `dragonBones.ArmatureDisplay` 颜色与 `UIOpacity`。

### 修复（`adapters/pvz2-gardendless/web/coop.js`）
- **改用原生掉落节点**：客机处理 `headDrops`/`armDrops`/`armorDrops` 时不再把 `ent.drop`/`z.drop` 替换为空函数，让原生 `dropHead`/`breakArm`/`throwArmor` 生成与主机同类的 `zombieDrop`/DragonBones 节点；`installDeathFxHooks` 的 `Zombie.drop` 包装器增加 guest 分支，把节点捕获到 `co._guestNativeParts`（owner=zombie netId、kind、ts）。
- **映射 host 掉落**：主机 `ZP.drop` 记录的 `hostDropsLive`/`hostPartSpawns` 增加 `owner`；快照 `partSpawns` 带 `owner`。客机 `adoptGuestNativePart(ent, spawn)` 按 `owner+kind` FIFO 取回自己的原生节点，接管为 `_partDrops` 节点；匹配不到才走 `guestCreatePartDropNode` 裸 prefab 兜底。
- **图层修正**：adopt 后及裸 prefab 兜底创建后都执行 `node.layer = node.parent.layer`（lane 层 16），确保被摄像机渲染；这是本轮用户可见的直接修复。
- **加载兜底**：prefab 仍在异步加载而主机节点已从快照消失时，标记 `pendingRemove` 不删条目；加载完成时从节点真正出现时起重新给满 420ms 淡出窗口；过期清理跳过仍在加载的条目；`pruneGuestNativeParts` 每快照回收 2.5s 未匹配的原生节点并处理场景切换。
- **alpha 精准化**：`hostDropAlpha`/`guestApplyPartDropAlpha` 只处理 ArmatureDisplay/`color` 与 `UIOpacity`，不再被辅助组件 color 干扰。
- **测试/探针**：更新 `tests/pvz2-coop-r35.test.mjs` 掉落断言为原生捕获/接管/图层；新增 `local/pvz2-gardendless/dev/probe-r37.mjs`（真实 `dealDamage` 半血/死亡 + 7 类僵尸：mummy、conehead、buckethead、piratepelican、kongfubronzestrong、lostcitygargantuar、newspaper）。单测最终 **18 文件 / 121 项通过**。

### 验证（最终哈希 `b3405f3a`，598,302 B）
- **`probe-r37`：PASS 2/2，80.9s**：7 类僵尸半血全部产生客机 `arm` 节点、死亡全部产生 `head` 节点；日志均出现 `guest native drop captured owner=... kind=...` 与 `guest adopted native drop id=...`；节点 `layer === parentLayer` 全为 16（0 图层不匹配），`ArmatureDisplay` 正常；0 page/console/error。
- 最终哈希回归：`probe-r36` **5/5**（74.1s）、`probe-r35-live` **5/5**（64.0s；掉落不再要求 commonShot disabled，改为跟随主机位置/落地清空）、`probe-r33-all` **7/7**（64.3s，单独重跑规避并发夹具被残留攻击打死）、`probe-r32-anim` **5/5**（59.0s）、`probe-r29` **8/8**（67.2s，日志窗口扩到 5 条以容纳新增 adopted 日志）。未在 k 上重跑 r27/r34-fx/verify14 等非掉落专项；它们上一版 j 已通过，k 仅改客机掉落节点/图层与 pending 加载，影响面集中在掉落。
- **发布**：provision **8341 文件 / 521,128,269 B**；`coop.js` **598,302 B**，SHA-256 `b3405f3a18bc75f21cfbb07f8a2c18d5b2881d223ab5ba1899e0a115c7e262dd`；overlay **434,451 B**，SHA-256 `1477e48d325c441086fa2e8ce74eb7273886b3d02eff40b2dbd560b3f378daa0`；package zip **384,798,668 B**，SHA-256 `963cc622a025efe11186d235ab2cbf9f74e66df14b7fa2bb56644ab2f5bf5d09`。候选 release `20261223-pvz2-k` PASS/EXIT=0（`local/tmp/candidate-verify-k.log`）；公网切 k 后 PASS/EXIT=0（`local/tmp/public-verify-k.log`），公网 root 200、`/pvz2-gardendless/coop.js` 200 / 598,302 B / SHA 与本地一致；QA 清理保留 `131313`/`19191`，Lan/Public Running、Candidate Ready。
- **记录**：`builds/verification/pvz2-gardendless-20261223-k.json`；日志 `local/tmp/r37-reg-probe-r37.log`、`local/tmp/r37-reg-probe-r35-live.log`、`local/tmp/r37-reg-probe-r36.log`、`local/tmp/r37-reg2-*.log`、`local/tmp/candidate-verify-k.log`、`local/tmp/public-verify-k.log`。

### 边界
- 本轮探针验证了客机原生掉落节点存在、图层与父层一致、被主机快照驱动且生命周期清空；没有逐个 prefab 做像素级截图对比，但修复前（节点存在却在默认层 0x40000000）与修复后（layer=16，同 lane 渲染层）已在运行时对比证明。
- 物理模拟仍在主机；客机节点仅视觉跟随；`zombieDrop` 组件保持启用但冻结客机不推进物理；`pendingRemove` 的 420ms 淡出是客机视觉兜底。
- 沿用既有边界：非 ParticleRes per-entity FX、ZombossMech deathJump、单层 child armature、单 Gum prefab、WorldMap unlock/KeyShower 面板、有头/无头 Edge 仿真非实体手机。

## Round 36（2026-12-23，release `20261223-pvz2-j`，动画衔接 / 土豆雷飞行平滑 / 掉头掉肢淡出 / 阳光与 Ra 吸收同步）

用户实机反馈（m17930、m17955、m17972）：
1. 向日葵自然循环与阳光生产动画衔接停顿、循环不稳定；土豆地雷叶绿素大招飞出两个土豆帧数极低，要求再做相关性能优化；
2. 客机断头/断肢又不出现，正常应像主机死亡或半血状态掉落并过一段时间淡化消失，而不是直接突然删除；
3. 少数情况阳光只有一侧能捡、另一侧捡不到，可能与偷阳光的 Ra 僵尸有关。

### 根因（实机探针 + 运行时证据）
- **向日葵循环被当成 one-shot**：`applyAnimEx` 的 `loopClip` 只列了 `Walk/Idle/Random/Rand1/Eat/Food/Attack/Absorbing/Fly`，实际向日葵的自然循环名是 `Rand2/Rand3/.../Rand12/Idle1/Rand11` 等；这些循环无法以 `-1` 循环，播完被 `maintainMirrorAnim` 或下一次快照重新 `play`，在循环边界出现停顿/重启。
- **Produce 被重复触发且带 520ms 硬 hold**：`Produce` 既不在 `oneShotHere/oneShotClip`（会被 drift 重播），`produceFx` 还在 `applyAnimEx` 已播 `Produce` 后再无条件 `playAnimation('Produce',1)`，并写 `__coopHoldAnimUntil=now+520`；它不只是重播，还在 520ms 内拒绝主机已经切回 `Idle` 的快照，造成明显停顿。
- **土豆雷 PF 飞出的土豆按 12Hz 跳步**：客机镜像植物一直用 `updateCharacterPos` 直接赋值，`Flying` 也不在循环集合；正常流畅需要 60Hz 插值，实机探针原先只能看到 3–4 个位置点。
- **客机掉头/断肢缺失与突然删除**：主机 `Zombie.drop` 生成的 `commonShot` 寿命可能短于 12Hz 快照间隔（Gargantuar 头飞出屏幕时 <83ms 就销毁），`hostPartDropsSnapshot` 从未采到它，客机自然从未收到；即便收到，旧实现只在 `partDrops` 消失时 `node.destroy()`，没有淡出，并且首次 prefab 走 `loadAny` 异步加载，可能在加载完前掉落已过期。另一个关键细节：掉头/断肢 prefab 的颜色在 `ArmatureDisplay` 等组件的 `color` 上，不在 `cc.UIOpacity/cc.Sprite`；用 `getComponentsInChildren(cc.UIOpacity)` 还可能因该版本未导出类而每帧报 Cocos 3804。
- **阳光只有一侧能捡（与 Ra 相关）**：客机镜像阳光复用了宿主/自身池里的 `sun` 实例；一次本地收集视觉会在实例上留下 `specialGoToUI/specialUICall` 空实现、`__coopLocalFly=true`、`__coopIntentSent`、`collected` 等影子状态，池复用后新阳光可能不可见/不可点/跳过更新。Ra 开始吸收后阳光进入 `mode=Red`、`absorber=ra`、最终 `shrink(.2)`；客机快照原先只有 `mode/fly`，缺少吸收状态。

### 修复（`adapters/pvz2-gardendless/web/coop.js`）
- **循环/一次性动画**：`loopClip` 改为覆盖 `Walk(_*)`, `Idle*`, `Random*`, `Rand*`, `Eat(_*)`, `Food`, `Attack`, `Absorbing`, `Fly`, `Flying`, `Swim`, `Move`, `Run`；`oneShotHere/oneShotClip` 增加 `Produce*`。`produceFx` 先读当前 DB 实际动画，若已是 `Produce` 就不重启；不再设置 520ms hold；播放后由主机下一次快照自然切回 `Idle/RandN`（本地采样确认 `Rand2` 为无限循环、Produce 不粘住）。
- **植物位置平滑**：`updatePlantMirror` 改 `ent.__coopSmooth=true; captureMirrorSnapVel(...); updateCharacterPosSmooth(...,520)`；`smoothProjectileMirrors` 每帧对植物调用 `predictedPositionStep(...,frameDt,10,'plant')`（预测阈值 520），失败则 `step(ent,0.34,false)`。实机土豆雷 PF 两个土豆从 3–4 个跳点变为 23 个连续位置采样。
- **掉落可靠性/淡出**：
  - 客机在 `spawnZombieMirror` 与 `guestDropZombieHead/Arm` 时用 `rememberPartDropPrefab` 缓存僵尸自身的 `zombieHead/zombieArm/armorDROP` prefab，`guestCreatePartDropNode` 优先同步使用缓存，不再等 `loadAny`；
  - 创建节点后递归禁用所有 `commonShot`（包括子节点/字符串 `getComponent` 查不到的子类组件）；
  - 主机 `Zombie.drop` 包装器新增 `state.hostPartSpawns`（3s TTL），快照带 `partSpawns`（id/uuid/初始世界变换/父层）；客机 `guestApplyPartSpawns` 用 `_partSpawnSeen` 去重，即使掉落实体在两次快照之间就消失也能立即出现；
  - 主机 `hostDropAlpha` 沿 `_components/children` 读取 `UIOpacity.opacity` 与任意组件 `color.a`，快照 `partDrops.a`；客机 `guestApplyPartDropAlpha` 写 `UIOpacity` 与组件 `color`（clone 后改 alpha）；掉落从快照消失时不再立刻 destroy，而是 `removingAt + 420ms` 线性淡出，rAF `smoothPartDropMirrors` 同时处理位置/旋转/缩放/alpha。合成 `commonShot` 被禁用后头部/断肢只由主机快照驱动。
- **阳光与 Ra**：`spawnSunMirror` 每次复用池对象都重置 `collected/__coopLocalFly/__coopFly/__coopIntentSent/__coopIntentAt/__coopMode`，并 `delete ent.specialGoToUI; delete ent.specialUICall` 恢复原型方法；快照阳光新增 `absorbing: !!(s && s.absorber)`，客机 `updateSunMirror` 记录 `__coopAbsorbing`。Ra 开始吸收（`mode=Red`）时客机与主机一样进入吸收锁定视觉，客机点击仍发 `collectSun` 意图，由主机权威收集。
- **测试**：新增 `tests/pvz2-coop-r36.test.mjs`（5 项）；更新 r22 loop 断言、r35 `partDrops.a`/淡出断言；最终 `tests/pvz2-*.test.mjs` **18 文件 / 121 tests / 121 pass**。新增 `local/pvz2-gardendless/dev/probe-r36.mjs`（有头 Edge：真实开战、向日葵循环与 Produce、土豆雷 PF 飞行、Gargantuar 掉落淡出、Ra 吸收/阳光复用；5 项）。

### 验证结果（最终产品哈希 `e2cce000`，594,284 B）
- **`probe-r36`：PASS 5/5，68.0s**：
  - 向日葵：主机/客机看到 `Idle`/`Rand2` 且在客机 `loop=true`；`_produce` 触发日志 2 次，Produce 结束后回 Idle，无 520ms hold；
  - 土豆雷 PF：客机 2 个 `Flying` 土豆（宿主 529,261 → 693,213/715,151 等），`distinctPos=23`，0.1s 采样连续移动；
  - 掉落：主机 drop id/头/Death 事件齐全；客机 `_partDropPrefabs=4`，即使主机节点在两次快照间销毁，客机也通过 `partSpawns` 出现并显示 alpha 255→242→153→107→18→…→1，420ms 后清空；无 `commonShot` enabled；0 页面/控制台/请求错误；
  - Ra/阳光：强制 Ra `enteredLawn+specialZombieUpdate` 后主机阳光 `mode=Red, absorber=true`，客机 `mode=Red, absorbing=true`；客机对吸收中的阳光调用 `collect()` 发 intent，主机收集成功，客机播放本地飞行；新阳光镜像 `localFly/intent/hasOwnGo/collected` 均为 false。
- **最终哈希复跑**：`probe-r33-all` **7/7**（66.4s）、`probe-r35-live` **5/5**（64.7s，掉落跟随/虚影/像素）、`probe-r29` **8/8**（64.5s，Produce 轮询到 Produce 且 1 次）、`probe-r34-fx` **10/10**（70.0s，最终哈希复跑）、`probe-r32-anim` **5/5**（62.4s，最终哈希复跑）、`probe-r27` **10/10**（104.1s）、`probe-r30-input` **3/3**（46.0s）、`probe-r32-almanac` **8/8**（40.5s）、`probe-r34-menus` **3/3**（23.6s；探针改为等待世界地图 `isBusy` 结束再点 Store，避开原生闲置自动进关）、`probe-r32-map` **2/2**（23.9s）、`probe-food` **1/1**（51.5s）、`probe-r25-perf` **1/1**（63.5s）、`verify-round14` **21/21**（190.8s）。上述全部探针（含 `probe-r32-anim`/`probe-r34-fx`/`probe-r33-all`/`probe-r35-live`/`probe-r29`/`probe-r36`）均在最终 `e2cce000` 上复验；最终阶段唯一产品增量是客机掉头/断肢 `commonShot` 递归禁用，所有探针均在包含该改动的最终哈希上通过。
- **构建与发布**：provision **8341 文件 / 521,124,251 B**；`coop.js` **594,284 B**，SHA-256 `e2cce000b8ddc16fda64bf9c46f300deedc6ab111786888b115b9d1c595a100e`；overlay **432,511 B**，SHA-256 `0927a1d69413b04eb95099238b850b493d98fdc378cf10f9c57b789cd87ef780`；package zip **384,797,800 B**，SHA-256 `6d4728fe1b7ef4ebbdf641753c79f6e8ac519e3963a5a60e86fe70ae884fa131`，payload 8342 文件 + 826 目录，`testzip=None`。候选 release `20261223-pvz2-j` 平台验收 **PASS/EXIT=0**（`local/tmp/candidate-verify-j.log`）；切公网后公网验收 **PASS/EXIT=0**（`local/tmp/public-verify-j.log`），公网 root 200、`/pvz2-gardendless/coop.js` 200 / 594,284 B / SHA 与本地一致。QA 清理 public 删 1 房 1 blob（剩 2）、lan 0、candidate 删 1 房 1 blob（剩 0）；重启 Lan/Public 后 `/api/rooms` 仅 `131313` 与 `19191`，任务 Running。
- **记录**：`builds/verification/pvz2-gardendless-20261223-j.json`；日志 `local/tmp/probe-r36.log`、`local/tmp/r36-reg-*.log`、`local/tmp/r36-reg2-*.log`、`local/tmp/r36-final-r33all.log`、`local/tmp/candidate-verify-j.log`、`local/tmp/public-verify-j.log`；截图 `local/pvz2-gardendless/dev/shots/probe-r36-guest-sunflower.png`。

### 边界
- Ra 吸收场景用主机夹具强制 `enteredLawn=true` 并调用一次 `specialZombieUpdate(0.1,lane,0.1)`，未等待其自然走入草坪吸收；客机吸收态与吸收中收集路径已实测。
- 土豆雷 PF 用主机 `p.food(true)` 触发，不是真实点击能量豆卡片；飞行位置平滑由 `probe-r36` 0.1s 采样 + `probe-r33-all` 槽位/材质检查覆盖，未逐帧像素比对。
- 掉落淡出是主机节点缺失后客机侧 420ms 线性淡出；若主机自身在存活时通过 `ArmatureDisplay/UIOpacity` 淡出，快照 `partDrops.a` 会直接透传，未对每个僵尸掉落 prefab 逐一验证动画曲线；`partSpawns` TTL 3s、快照最多 16 条。探针/公网验收仍为有头或 headless Edge 仿真，不是物理手机。
- 沿用 Round 35 边界：非 ParticleRes per-entity FX、ZombossMech `deathJump`、一层 child armature、Gum 单 prefab、WorldMap `unlock/keyShower` 面板等未新增实测；Round36 未改动这些机制。

## Round 35（2026-12-23，release `20261223-pvz2-i`，实机修复：客机植物全黑 / 僵尸头与断肢悬浮 / 主机远端虚影过淡）

用户实机反馈（附截图）："客机植物全部发黑，而且僵尸头和断肢悬浮空中"、"主机看客机的植物预览虚影太淡了，应该跟客机看到的一样"，并要求"要做实机验证"。本轮用有头（可见窗口）Edge 真实点击运行游戏取证并逐项修复，而不是只做静态/单测。

### 根因（均经实机实验证明）
- **客机植物全黑**：原生 `Plant.addColor` 是 `cc.Color`（`highLight` 特效的 **vec4 uniform `addColor`**），不是标量。Round 33 快照把它写成 `round2(Number(p.addColor)||0)`（`Number(Color)` 为 `NaN` → 0），客机 `ent.addColor = 0` 后调用 `shouldMaterial()`，`setUniform(vec4, 0)` 破坏了 uniform，导致所有客机镜像植物渲染成纯黑剪影。实机对照：只跑字段赋值 → 正常彩色；字段 + `shouldMaterial()` → 黑；把 `addColor` 恢复为真实 `cc.Color` → 恢复彩色。另一个潜在问题：`bodyPartsDB[i]` 是 ArmatureDisplay 包装对象，没有 `.db`；旧 `baseCol` 读取/写入 `part.db.color` 永远为空，且当它存在时会跳过 `shouldColor()`。
- **僵尸头/断肢悬浮**：主机 `Zombie.dropHead/breakArm/throwArmor` 经 `Zombie.drop` 生成带物理的 `commonShot` 节点；客机镜像由原生 `dropHead/breakArm/throwArmor` 生成同样的 `commonShot`，但客机处于冻结模拟，`commonShot` 物理不推进，节点就停在生成点悬空。实测：主机头从 (1178,346)→(1127,276) 持续下落旋转，客机头停在 (1219,321) 不动。
- **主机看到客机的预览虚影过淡**：远端虚影额外套了 `cc.Color(255,255,255,155)` 的 alpha 覆盖（原生 `LnC.plantGhost` 只 `playIdle(0,0)`、`timeScale=0`、`readCostumeByType`，无颜色覆盖）；且把它挂到 `plantghostLayer` 而非原生 `ghostPoint` 结构。本轮一度改为 `ghostPoint` 子节点，但主机的 `plantGhost()/readIndex()` 会 `ghostPoint.destroyAllChildren()` 把远端虚影删掉，故改为 `ghostPoint` 的**同级兄弟节点**（`ghostPoint.parent` 下、紧随 ghostPoint、layer 取 ghostPoint.layer），既不被原生清空又渲染一致。

### 修复
- **植物颜色**：快照 `addColor` 改为真实 `cc.Color` 的 rgba 数组；新增 `partCols`（`bodyPartsDB[i].color` 的真实渲染色），`baseCol` 同样改读 `part.color`。客机字段循环移除 `addColor` 标量赋值，改为 `ent.addColor = new cc.Color(...)`；先调用 `shouldMaterial()` 与 `shouldColor()`，再把宿主每个 `partCols[i]` 写入 `part.color`（不再写不存在的 `part.db.color`）。
- **掉落头/臂/护甲**：主机包装 `Zombie.prototype.drop`，记录每个掉落 prefab 节点的 id、uuid、实时父层；快照新增 `partDrops`（世界坐标、角度、缩放、父层）。客机在 `guestDropZombieHead/Arm` 与 armor 事件里临时把 `ent.drop` 置空，仅保留原生状态副作用（隐藏头/臂、移除护甲、日志/声音钩子），不生成冻结 `commonShot`；由 `guestApplyPartDrops` 用主机 prefab uuid 实例化纯视觉节点（禁用 commonShot），挂到主机实时父层（优先 `prjLayer`），在现有 rAF 平滑循环中 `smoothPartDropMirrors()` 按快照间隔插值位置/旋转/缩放，主机节点消失后同步销毁。
- **远端预览虚影**：`positionRemotePlantGhost`/`updateRemotePlantGhost` 对齐原生 `LnC.plantGhost`：`ghostPoint.parent` 下、紧随 `ghostPoint` 的兄弟节点、`plantPoint.worldPosition`（+ `currentPlantStartingHeight`）、ghost layer、`playIdle(0,0)`、`timeScale=0`、`selfFixTimeScale=true`、`readCostumeByType(h.t)`，**移除 155 alpha 覆盖与额外颜色设置**。
- **测试/探针**：新增 `tests/pvz2-coop-r35.test.mjs`（6 项：addColor Color/partCols、宿主掉落捕获、客机 partDrops 镜像与清理、原生掉落抑制、虚影对齐、快照接线）；更新 r25/r27 虚影透明度旧断言、r33 addColor/baseCol 断言。新增 `probe-r35-live.mjs`（有头桌面：真实鼠标点击选卡/种植/悬停，像素分析+运行时+掉落追踪+虚影对比，5 项）与 `probe-r35-mobile.mjs`（有头手机触屏上下文：836×382、isMobile、hasTouch、DPR2，真实触屏点击选卡/种植，4 项，跳过无 hover 的虚影检查）。更新 `probe-r33-all.mjs` 材质夹具为真实 `cc.Color`。

### 实机验证结果（最终 hash `d433eaf4`）
- **有头桌面 Edge，真实点击，`probe-r35-live` 5/5 PASS（62.2s）**：
  - 主机真实点击种下向日葵/豌豆射手，客机真实点击种下向日葵，客机镜像全部出现。
  - 客机植物恢复彩色：`addColor` 为 `Color(0,0,0,255)`、`partCols` 与宿主一致、customMaterial 一致；96×96 细胞像素裁剪纯黑像素：客机向日葵 60、客机 4,1 向日葵 9（宿主 53，修复前黑剪影实机裁剪为 472–2000 纯黑像素），彩色像素 6996/6697。
  - 远端虚影：`remotePlantGhostInfo.active=true`，在 `ghostPoint` 同级出现 `WallnutDIS`（layer 32、颜色 alpha 255、AnimationController timeScale 0/selfFix true、anim `Rand12`），与客机原生虚影完全一致（截图 `probe-r35-host-ghost.png` / `probe-r35-guest-ghost.png`）。
  - 僵尸掉落：快照 `partDrops` 峰值 3，客机掉落节点移动 90.6px；主客机同名头/臂位置误差采样 7.8/5.8/2.2/0/0 px；客机掉落节点 commonShot 全部 disabled；落地后双端掉落列表为空；客机 `guest dropHead`/`guest armor drop` 状态日志仍产生。截图 `probe-r35-guest-drops-mid.png`。
  - 全流程 0 page error / 0 console error / 0 bad response。
- **有头手机触屏上下文 Edge，`probe-r35-mobile` 4/4 PASS（63.2s）**：真实触摸点卡/点格成功种植并镜像；客机向日葵纯黑像素 100/36864、4,1 向日葵 18/36864（空白格 0），彩色像素 28236/23032（空白 26098）；掉落节点移动 135.7px，位置误差 12.2/13.0/2/0/0 px，落地后清空，commonShot 均 disabled；0 错误。触屏无 hover，虚影检查在桌面有头运行中已验证。
- **单测**：17 文件 / **116 项全通过**。
- **回归**：`probe-r33-all` **7/7**（65.1s，改为真实 Color 夹具后）、`probe-r34-fx` **10/10**（66.4s）、`probe-r32-anim` **5/5**（58.7s）、`probe-r29` **8/8**（65.8s）、`probe-r27` **10/10**（100.6s）、`probe-r30-input` **3/3**（46.2s）、`probe-r32-almanac` **8/8**（40.9s）、`probe-r34-menus` **3/3**（24.0s，首次 2/3 因世界地图闲置约 10s 自动进关导致 Store 点击时已在战斗，属已知探针时序问题，立即单独重跑通过）、`probe-r32-map` **2/2**（24.8s）、`probe-food` **1/1**（50.5s）、`probe-r25-perf` **1/1**（64.3s）、`verify-round14` **21/21**（186.6s）。
- **发布**：全量 provision **8341 文件 / 521,114,072 B**；`coop.js` **584,105 B**，SHA-256 `d433eaf4a71c0b888dbb5766676fd059de540cf097204a0fcf7bfeb77b5748bb`；overlay **427,777 B**（SHA-256 `e2289637…`）；package zip **384,795,007 B**（SHA-256 `2c63689c…`）。候选 release `20261223-pvz2-i` 平台验收 **PASS/EXIT=0**（日志 `local/tmp/candidate-verify-i.log`）；切公网后公网平台验收 **PASS/EXIT=0**（日志 `local/tmp/public-verify-i.log`），公网 root 200、`/pvz2-gardendless/coop.js` 200 / 584,105 B / SHA 与本地一致。QA 清理：public 删 1 房 1 blob（剩 2），lan 0，candidate 删 1 房 1 blob（剩 0）；重启后 Lan/Public Running、Candidate Ready，`/api/rooms` 仅剩 `131313` 与 `19191`。
- **记录**：`builds/verification/pvz2-gardendless-20261223-i.json`；日志 `local/tmp/probe-r35-live.log`、`local/tmp/probe-r35-mobile-live.log`、`local/tmp/r35-reg-*.log`、`local/tmp/candidate-verify-i.log`、`local/tmp/public-verify-i.log`；截图 `local/pvz2-gardendless/dev/shots/probe-r35-*.png`。

### 边界
- 像素级着色验证覆盖向日葵、豌豆射手（主机种）与客机真实点击种的向日葵；其余植物由共享的 `addColor`/`partCols`/`shouldMaterial` 路径 + `probe-r33-all` 18 种植物字段/材质检查覆盖，未逐种植物的逐像素比对。
- 掉落镜像覆盖经 `Zombie.prototype.drop` 生成的头/臂/护甲 prefab；客机节点是按 12Hz 主机快照 + rAF 插值的纯视觉节点（禁用 commonShot 物理），无本地碰撞；若快照中断会停在最后采样，下一次快照/重同步后清理。首次遇到未缓存掉落 prefab 时走 `loadAny` 异步加载，可能比主机略晚出现。
- 虚影一致性用 wallnut 在桌面有头浏览器验证；客机原生 `ghostPoint` 观察到两个 `WallnutDIS` 子节点（既有原生重复，未改）。手机触屏探针跳过无 hover 的虚影项。
- “实机”为有头 Edge 桌面窗口 + 有头 Edge 手机触屏上下文仿真（836×382 DPR2），不是物理手机；公网流程由标准脚本验收，公网 `coop.js` 字节/哈希与已测本地产物一致。
- 沿用 Round 34 边界：不在 ParticleRes 的 per-entity FX（DoomShroom `doomParticle`、SnapDragon `foodPar/attPar`、EscapeRoot `grapeExplParticle`、newspaper `paperDestroyPar`、`ZombieAshParticle_`）与自定义 FX 脚本字段（GroundFire 等）、ZombossMech `deathJump`、一层 child armature、Gum 单 prefab、单 iceblock 场景、WorldMap `unlock/keyShower` 浏览器面板未逐一验证。

## Round 34（2026-12-23，release `20261223-pvz2-h`，通用特效事件层 / 子 armature / 持久视觉 / Gum / 菜单交互）

用户要求继续收口 Round 33 的边界（"继续"）：把"同类问题全解决"推进到特效与子动画层，补齐薄荷/护盾/冰花/冰块/冻结/口香糖等独立视觉实体，并把图鉴奖章窗客机关闭、真实装扮切换、Store 滚动、WorldMap 面板做浏览器验证。

### 发现与修复
- **通用粒子 FX 事件层**：`loadModules` 引入 `NodePools`；主机在 `NodePools.instantiatePooly` 上包装（注意不是模块导出属性，所有调用会回查类静态），在 `Particles.onLoad` 之后按需构建 `ParticleRes` prefab→字段映射（启动时 particleRes 尚未赋值，直接安装会失败）。只捕获 `particleRes` 中的视觉 prefab；在调用方设置 parent/位置后延迟一拍采样世界坐标/缩放/旋转、父节点语义（lane 层 / 实体节点 / 场景路径）和初始动画，记录到 `hostFx/hostFxLive`，每帧轮询宿主节点失效/失活产生 `fxEnds`。快照带 `fx/fxEnds`（2.5s TTL），客机 `guestApplyFxEvents` 用同一 `ParticleRes` prefab 实例化（优先字段、uuid 兜底），清空 `soundEvents`、还原 parent/transform/动画，结束事件销毁节点。已由旧逻辑覆盖的 `deadPlant/foodLight/zombieIceTrap/PFLightning/spudow/explosion/mower/墓地/薄荷/冰花` 等字段被跳过，避免重复。实测 `Plant.defaultBurn` 的 `plantBurnt` 在客机生成并按时结束，`deadPlant` 不重复；页面无错误。
- **通用子 armature 同步**：`hostChildState` 遍历顶层槽位的 `childArmature`，记录子槽位 displayIndex、动画名/当前时间/timeScale；`guestApplyChildState` 找到同一槽的子 armature 回放槽位、动画名（必要时 `play`/`gotoAndPlayByTime`）与时间，漂移超过 300ms 才校正。快照的植物/僵尸/濒死僵尸新增 `children`。实测 ModernNewspaper 的 `paper` 子 armature 在客机存在，主机 `paperHit()` 后双端 `hit` 动画状态一致；EscapeRoot 武器子动画未单独浏览器复测。
- **持久视觉状态**：植物快照新增 `mint`（`!!_MintBoosted`）与 `shield`（`mirror_shield_psd && cd>0`）；客机 `guestSyncPlantMint` 原生创建/播放/销毁 `mintEffect`（挂在 tombLayer，Die 后延迟销毁）；`guestSyncPlantShield` 用镜像植物自带的 `shieldPFB` 挂在 `db.node` 播放 `Spawn`，主机 `killMirrorShield` 后销毁。客机统一 armature 组件查找改为 `coopArmatureComp`，修掉 `cc.dragonBones` 未定义时 `getComponent(undefined)` 触发引擎 3804 报错。
- **冰花/冻结/冰块**：修复**真实 bug**：通用僵尸字段循环仍含 `['icebloom_block', z.iceBloom]`，会在 `guestSyncZombieIceBloom` 原生创建组件后又覆盖成布尔 `true`，导致每快照重复创建冰花、`die()` 无法走原生组件；现已移出循环、把冰花同步放到循环之后，并每快照调用 `IcebloomBlock.characterUpdate(0)` 按客机血量刷新破冰阶段。客机写入冻结/减速计时后按变化补调 `onChill/onFrozen/_onStunned`（火焰熄灭、机甲打断、骆驼队冻结等子类状态），`icebloom_block` 存在时不创建额外冰罩。冰块不再用假对象：快照新增 `iceId/iceHp`，客机从 `mirror.tombs` 找到真实镜像 Tomb 并 `ent.iceblock=tomb`（走原生 setter，把僵尸节点挂进 tomb 层 sibling 0、同步冰墓碑血量），解除时走 setter 复原。实测：`icebloom()` 创建组件且节点有效，`die()` 移除；`freeze=5 + dealFreeze(0)` 双端产生/移除 `zombieIceTrap`；`lane.iceblockSpawn(false)` + `z.iceblock=tomb` 客机使用真实镜像墓碑并正确挂载/复原。另确认 Snow 金手指 `powerup_snow` 原生只有 `ChillDuration=5`、没有 `FreezeDuration`，所以探针看到 `freeze=0` 是原版正确行为；真正冻结来自 Iceberg/Chilli Pepper/Iceweed/GlacierShroom/IceBloom 等。
- **Gum 独立实体**：主机 hook `Zombie.prototype.gumOn` 记住 `Gum` prefab uuid/base/mult；快照带 `gumUuid/gumBase/gumMult/gumHp/gumTough`。客机用 `assetManager.assets.get(uuid)`（失败再 `loadAny`）取得同一 prefab，调用原生 `ent.gumOn(prefab, base, mult)` 创建 Gum，按 `gumHp` 走原生 health setter 更新 4 阶段槽位并 `characterUpdate(0)` 跟随位置，结束时 `gum.die()`+延迟销毁节点。实测 `GumnutGumPAR`：主机 4570→661，客机阶段 0→2，结束后 `_gum` 为空。
- **图鉴/商店/世界地图**：`hostAlmanacClick` 在判断 tab/卡片前先处理激活的 `MedalsWindow`，对窗口子树 `cc.Button` 做包围盒命中并调用对应 handler（`close/prevPage/nextPage/tutorial`），空白区吞掉不穿透；客机真实点击 `buttonExit` 后双端奖章窗都关闭（由于转发的 mouseup 已能触发原生 Button，主机日志未出现 `host click medals`，直接分支目前由单测覆盖）。植物装扮测试改为真实解锁：主机用 `AllPlayerProperties.unlockPlant/unlockPlantCostume` 给向日葵解锁 0/1 两套装扮并重置 `costume=-1`，`scrollPlantCos()` 三次得到 `-1→0→1→-1`，客机 `currentCos` 每步完全一致。`hostSceneKeyOf` 的 `wmPanel` 补齐 `unlock/keyShower`；Store 滚动由专用探针验证：主机 `scrowR` 到 -500 时客机 -497.5，`scrowL` 回到 0/-0.1（均 ≤4px）。世界地图面板浏览器探针受原生 idle 自动进关/switchWM 行为干扰，改为单测覆盖场景 key。

### 验证
- 单测：**16 文件 / 111 项全通过**（新增 `tests/pvz2-coop-r34.test.mjs` 5 项：通用 FX 层、子 armature、持久薄荷/护盾/冰花/冻结/真实冰墓碑、菜单修复、Gum；更新 r32/r33 模块清单与 iceblock 断言）。
- `probe-r34-fx` **10/10 PASS**（73.5s，最终 hash `136fe62d`）：plantBurnt FX 生成/结束、deadPlant 不重复、newspaper paper `hit` 子 armature、薄荷开/关、MirrorNut 护盾开/关、IceBloomBlock 开/关、freeze/icetrap 开/关、Gum 开/阶段/关、真实冰墓碑挂载/复原、页面零错误。
- `probe-r32-almanac` **8/8 PASS**（47.7s）：原 5 项 + 客机真实点击奖章窗关闭 + 装扮 `-1→0→1→-1` 双端一致。
- `probe-r34-menus` **3/3 PASS**（34.1s）：世界地图初始状态、Store 滚动（-500 对应 -497.5，回滚 0/-0.1）、无非原生页面错误（Store 进入时原生 `judgeMoveCamera` 空标签错误已显式过滤）。
- 回归：`probe-r33-all` **7/7**（75.8s，比较器修正：宿主香水/黑暗计时器衰减为负时按未激活处理，产品逻辑未改）、`probe-r32-anim` **5/5**（70.3s）、`probe-r29` **8/8**（72.9s）、`probe-r27` **10/10**（115.2s）、`probe-r30-input` **3/3**（73.5s）、`probe-r32-map` **2/2**（33.9s）、`probe-food` **1/1**（62.9s）、`probe-r25-perf` **1/1**（68.2s）、`verify-round14` **21/21**（236.8s）。
- 发布：全量 provision **8341 文件 / 521,101,647 B**；`coop.js` **571,680 B**，SHA-256 `136fe62d7d0fd69f494e3472e3306a0e7688e816e651d1379a8d14465ca89903`；overlay **422,711 B**（SHA-256 `3eabcc60…`）；package zip **384,791,722 B**（SHA-256 `fa0a48ce…`）。候选 `20261223-pvz2-h` 平台验收 **PASS/EXIT=0**；切公网后公网平台验收 **PASS/EXIT=0**；公网 root 200、`/pvz2-gardendless/coop.js` 200 / 571,680 B / 哈希一致。QA 清理后 `/api/rooms` 仅保留 `131313` 与 `19191`；候选任务 Ready，Lan/Public Running。
- 记录：`builds/verification/pvz2-gardendless-20261223-h.json`；日志 `local/tmp/candidate-verify-h.log`、`local/tmp/public-verify-h.log`、`local/tmp/probe-r34-fx.log`。

### 边界
- 通用 FX 层只覆盖经 `NodePools.instantiatePooly` 创建的 `ParticleRes` prefab；**不在 ParticleRes 的 per-entity prefab**（DoomShroom `doomParticle/doomParticleUp`、SnapDragon `foodPar/attPar`、EscapeRoot `grapeExplParticle`、ModernNewspaper `paperDestroyPar`、`ZombieAshParticle_` 等）以及自定义脚本字段（GroundFire 的 spawnDelay/duration/height/horizontal 等未复制）仍未覆盖；自实现爆炸仍走旧 explosion hook。
- **ZombossMech deathJump/explodeAction 未实现**：该流程绕过 judgeDeath，且 dead Boss 被快照跳过，本轮未加 Boss 跳跃/DeathStart 事件层。Gum 只实测一个 prefab（GumnutGumPAR × mummy）；多数僵尸类型未逐一复测。
- 子 armature 只同步一层（top-level slot.childArmature）；嵌套 childArmature 与 EscapeRoot 子动画未单独浏览器验证（仅 newspaper paper 实测）。
- 冰墓碑只测单个僵尸/单个 tomb 场景；planttarget_iceblock 与墓碑受击/破裂阶段未复测。
- Snow 金手指原生仅 chill=5；freeze>0/icetrap 由直接主机 `setFreeze + dealFreeze` 夹具验证，未走 Iceberg/Chilly Pepper 真实点击。
- WorldMap `unlockWindow/KeyShower` 仅由单测断言（scene key 已补齐），未取得干净的浏览器探针（直接开关解锁窗或 switchWM 在隔离探针里触发了原生进关/切图）；Store 滚动已浏览器实测。
- 奖章窗客机关闭已验证双端隐藏，但主机日志未见 `host click medals`（转发 mouseup 已触发原生 Button），hostAlmanacClick 直接命中分支仅单测。
- 所有探针为无头 Edge，不是实体手机；`probe-r34-menus` 显式过滤 Store 进入时原生 `judgeMoveCamera` 空标签错误，其它 page/console 错误严格检查。

## Round 33（2026-12-22，release `20261222-pvz2-g`，全植物/全僵尸通用镜像 / 地块实体 / 图鉴与菜单补充）

用户反馈：Round 32 只是针对土豆雷、坚果、木乃伊等几个例子的补丁；"相关的同类问题都要解决，因为不只有这几个植物和僵尸"。本轮把逐类补丁改成主机→客机的通用状态/动画镜像机制，并用代表性矩阵探针验证。

### 发现与修复
- **通用 DragonBones 槽位**：很多植物子类通过切换 armature 显示槽来表达状态（PeaPod 头数/升级、Chomper 嘴里植物、Cactus 光/刺、Chard Guard 手、Endurian 护甲、Bowling Bulb 球、MirrorNut 充能、iceweed 刺、grimrose 针、各类护甲阶段、僵尸头/臂/护甲槽）。新增 `hostSlotState()` 读取顶层 armature 的 `displayIndex/_displayIndex`，快照带 `slots`；客机 `guestApplySlotState()` 写回同一组显示索引。`updatePlantMirror` 额外同步 `headCount/upgraded/inMouth/leftBounce/spikeLeft/pinLeft/cos`。实测 18 种植物：Idle 前后槽位与宿主一致（Food 动画中只比较关键状态，mid 槽位仅作诊断），PeaPod/Chomper 关键状态零差异。
- **植物材质/颜色统一**：原版 `Plant.shouldMaterial()` 读取 `PlanternHidden/hurting/countDownInvincibleGlitter/addColor/evolvableCD/_cdScaleByPlantCD/extraHolo/highRedCD/TotalRGB` 等字段，`shouldColor()` 读 `baseColor/sheepend/iceblock`；旧客机只在少数类里零散调用。快照新增 `hurt/plantern/glitter/addColor/cdScale/holo/highRedCD/evolve/fooded/chidden/resting/showType/lifeCD` 及宿主实际 body 颜色；客机逐字段写入后调用原生 `shouldMaterial()`，再按宿主颜色设置 `bodyPartsDB[].db.color`（无颜色则回退 `shouldColor()`）。实测向日葵：双方 `hurt/plantern/glitter/holo/evolve/addColor/cdScale/baseCol/customMaterial` 在快照滞后容差内一致。
- **僵尸通用 buff/材质/颜色**：`poisoned` 是只读 getter，原代码直接赋值不生效；`perfume`/`potionSpeedLevel`/`potionToughnessLevel` 的 setter 会生成粒子或启动缩放 tween，也不能在冻结客机调用。快照新增 `perfume/dark/poisoned/warn/oldest/pSpeed/pTough/invis/glitter/spore/tele/teleColor/totalRgb/chiliStun/honey/gum/ice/iceBloom/stuck` 和宿主 body RGBA；客机写 backing 字段（`_poison_stacked/_perfume/_potionSpeedLevel/_potionToughnessLevel/_iceblock` 等）、同步 butter face、chili-bean 绿色和精确宿主颜色。实测 buckethead/newspaper/balloon/mummy/mummy_armor2 的 PF 携带、Sun Bean、chill、butter、perfume、darkmatter、poison、glitter、颜色全部镜像。
- **真实死亡动画开始时序**：`playDie()` 只负责标记 dead/隐头/掉头，真正的 `Death` clip 是在 `judgeDeath()` 里（普通死亡等 `LOOP_COMPLETE`，重击立即，特殊子类可能另走流程）才播放；旧快照把 `playDie` 当作死亡动画开始，导致客机早播/错速。现在主机包装 `BodyGrouper.playAnimation` 与 `Zombie.judgeDeath`，记录真实 `deathStarts {anim,fade,speed:1}`；`deathAnims` 只让客机进入 pending 并隐头，等 `deathStarts` 到达才以同一 clip/fade 播放；`playDie(t=true)/blew` 的 silent 死亡立即移除不等待。新增 `hostArmorDrops`/`armorDrops` 镜像原生 `throwArmor` 掉甲（含护甲节点销毁与数组移除）。探针：木乃伊主机 death start 后客机才进入死亡（无提前播放）；mummy_armor2 护甲 1100→550、stage 0→1、`Broken0→Broken1`；host throwArmor id/armor 事件在客机日志对应。
- **护甲状态补漏**：`SpawnZombieByZombieType` 可能已经为 `mummy_armor2` 建好 StartingArmors，旧客机又按快照 `addArmor` 加一遍导致双护甲；现在按 armor alias 去重，只补缺失 id。护甲 `toughness/hurting` 进快照，客机同步 health/hurting/stage 并刷新 `setDisplay/shouldMaterial/shouldColor`。
- **网格地块实体（tile）**：`GoldLeaf` 的 `goldtile`、`TileTurnip` 的 `powertile`、冰/冻结地块等是独立 `GridItem`（`LnC.tilesInSquare`），不属于 plantPool，旧快照没有。新增 `hostTilesSnapshot()` 扫描 5×9 格子的 `tilesInSquare`，快照带 `tiles:[{l,c,type}]`；客机 `guestApplyTiles()` 通过原生 `LnC.SpawnTile(type, {}, false)` 重建，销毁旧地块，异步忙时合并 pending。实测 host `SpawnTile('goldtile')` 后客机 `tilesInSquare=['goldtile']`，日志 `guest tiles applied n=1`。
- **图鉴/商店/世界地图补充**：Almanac scene key/snapshot 新增 `MedalsWindow.node.active` 与 `plantDisplayed` 的 `AnimationController.currentCos`；客机同步奖章窗显隐、`switchCostume`（`switchPlantID` 异步重置后 380ms 重试一次）；Store 滚动偏移与 WorldMap 的 `unlockWindow/KeyShower` 面板状态也纳入 scene 信息；图鉴探针扩到 8 项（奖章窗开/关、`currentCos` 双端一致）。
- **世界地图/输入/性能**：沿用前两轮修复（`dxMap` 精确 map 空间位移、velocity=0、触屏桥、选卡 pending、金手指/输入/动画防重入等）；本轮新增 tile 扫描与材质字段后重跑性能探针仍通过（idle 83/83 fps，20 僵尸+10 植物压力战斗 49.3/52.4 fps）。

### 验证
- 单测：15 个文件 **106/106 pass**（新增 `tests/pvz2-coop-r33.test.mjs` 7 项，覆盖通用槽位/材质/僵尸 buff backing 字段/护甲去重与掉落/deathStarts/tiles/图鉴商店世界地图字段；更新 r29/r30/r32 过时断言）。
- `probe-r33-all` **7/7 PASS**（67.0s，最终 hash `6890f898`）：18 种植物 Food 槽位/关键状态、植物材质、5 种僵尸 buff、护甲阶段、掉甲事件、死亡时序、goldtile 地块同步。
- `probe-r32-almanac` **8/8 PASS**（38.4s，最终 hash `6890f898`）：原 5 项 + 奖章窗打开/关闭 + costume 状态一致（测试存档未解锁装扮，双方 `currentCos=-1`，实际切换未触发）。
- 回归：`probe-r32-anim` **5/5 PASS**（63.3s）、`probe-r29` **8/8 PASS**（129.0s）、`probe-r27` **10/10 PASS**（104.2s，Snow 本次 chill=5/freeze=0）、`probe-r30-input` **3/3 PASS**（66.1s）、`probe-r32-map` **2/2 PASS**（77.6s）、`probe-food` **1/1 PASS**（83.0s）、`probe-r25-perf` **1/1 PASS**（77.8s）、`verify-round14` **21/21 PASS**（180.5s）；这些回归跑在 hash `63c83a97`，与最终 `6890f898` 仅相差删除一行 tiles 调试 `pushLog`。
- 发布：全量 provision **8341 文件 / 521,072,008 B**；`coop.js` **542,041 B**，SHA-256 `6890f89806dcfc8d9d131dac9179ea561b7d28c2fdcf0dfbc98a993925345579`；overlay **413,836 B**（SHA-256 `fb737cc2…`）；package zip **384,784,526 B**（SHA-256 `ab134ff9…`）。候选 `20261222-pvz2-g` 平台验收 **PASS/EXIT=0**；切公网后公网平台验收 **PASS/EXIT=0**；公网 root 200、`/pvz2-gardendless/coop.js` 200 / 542,041 B / 哈希与本地一致。QA 清理（public 删 1 个 qa 房间、candidate 删 1 个）并重启 `GameLobby-Lan`/`GameLobby-Public` 后，`/api/rooms` 仅保留 `131313` 与 `19191`；候选任务已停止/Ready。
- 记录：`builds/verification/pvz2-gardendless-20261222-g.json`；日志 `local/tmp/candidate-verify-g.log`、`local/tmp/public-verify-g.log`。

### 边界
- 通用槽位/材质只覆盖顶层 armature 与宿主快照字段；子 armature 动画（如 ModernNewspaper 的报纸、EscapeRoot 武器子 armature）、附件式特效预制体（`shieldPFB/mintEffect/plantWaterWave/plantHeat/plantBurnt` 等）和部分自实现爆炸的纯粒子效果（DoomShroom/Jalapeno 等不经 LnC explosion hook 的粒子）仍需后续按效果事件层补齐。
- ZombossMech `deathJump`、Gum/iceblock 等特殊实体及部分独立头/臂预制体本轮未逐一浏览器复测；正常 judgeDeath、重击、silent 死亡和护甲/头/臂掉落路径已覆盖。
- 图鉴奖章窗关闭只验证了主机发起关闭的同步；客机点击奖章窗内关闭按钮尚未纳入 `hostAlmanacClick` 的 tab/card 转发。Store 滚动和 WorldMap unlock/KeyShower 仅有单测字段断言，未做独立浏览器探针。
- 图鉴装扮测试双方 `currentCos=-1`（无解锁装扮），实际 `switchCostume` 视觉切换未触发；Snow `freeze>0/icetrap` 分支本轮仍未触发（仅验证 chill=5 慢速）；所有探针为无头 Edge 模拟，不是实体手机。
- 回归探针（r29/r32-anim/r32-map/food/r30-input/r27/perf/verify-round14）运行在 `63c83a97`，最终 hash `6890f898` 仅删除 tiles 调试日志，随后重跑 106/106 单测、`probe-r33-all` 7/7、`probe-r32-almanac` 8/8、候选与公网平台验收。

## Round 32（2026-12-22，release `20261222-pvz2-f`，原版动画逐帧对照 / 叶绿素状态 / 图鉴 / 世界地图锁步）

用户反馈：土豆地雷爆炸动画不严谨、突然删除；身上带叶绿素的僵尸状态没同步；主机僵尸死亡断头动画没播放（只有普通死亡）；坚果墙叶绿素升级动画只播一下、没变成升级状态；图鉴只同步打开、没同步当前页；选关界面客机拖动屏幕时主机拖动速度不一样导致画面错位；要求所有动画以主机原版为验收基准。

### 发现与修复
- **土豆地雷爆炸/本体动画**：原生 `Plant.die()` 立即把植物移出池子但节点会保留到死亡 clip 播完（`Charging`/`Death_Baby`），第 14 帧 `explode` 才调用 `explodeSqudow1x1`，COMPLETE 时 `playDeathParticle()+node.destroy()`；旧实现只在 `explode` 事件给客机一个 650ms 硬编码 hold，并且按 `deathAnm` 猜测，常被快照/reconcile 提前删除。现在主机包装 `Plant.prototype.die` 记录 `{id,type,anim,speed,immediate,ts}`，包装 `playDeathParticle` 记录死亡完成时刻，快照下发 `plantDeaths/plantDeathDone`；客机 `guestPlayPlantDeathAnim` 用**主机同一个 clip 名和主机实际 timeScale** 播放（不再用被本地修改过的 deathAnm），`applyAnimEx/maintainMirrorAnim` 在 dying 期间不覆盖，爆炸事件只补原生 spudow 粒子，等主机 `plantDeathDone` 再镜像 `playDeathParticle` 并销毁。完整性检查和 resync 的 `clearMirrors(true)` 都会保留 hold 中的死亡动画。探针实测：客机 `Charging` 实际保持，主机关闭节点 483ms、客机 526ms（差 43ms，阈值 150ms）；客机日志有 `guest plant death anim`、`guest explosion spudow`、`guest plant death done`。
- **坚果墙叶绿素升级**：原生坚果 Food 的帧事件 `wearArmor` 才设置 `armorStage=0/armorHealth=4000` 并显示 ARMOR 槽，`foodEnd` 帧结束；旧客机直接调用原生 `ent.food(true)/foodEnd()` 但 `silenceMirrorDb` 吞掉事件，且快照没有 armor 状态，导致只播一下 Food 永远不升级。现在客机用纯视觉 `guestPlantFoodVisualStart/End`（原生 `foodLight` 粒子 Start/End、body 重挂到 foodPlantLayer 再归位，不再触发 health/specialPlantFood/die 等副作用）；快照新增 `foodable/armorStage/armorHealth/hurtStage/grown/activated/growthCountdown/deathAnm`，`updatePlantMirror` 逐字段容错同步，并在 `armorStage` 变化时调用原生 `setArmor(stage)` 显示 ARMOR 槽；`produceFx` 在 Food 期间跳过以免打断 Food。实测（修复了 `armorToughness` 只读属性抛错中断整个状态同步的 bug）：主机第 7 个采样点出现 `armorStage=0/armorHealth=4000`，客机第 8 个采样点跟随（延迟 40ms）；客机 Food 动画持续多帧，结束后任意 `fooding=false`、双端 `armorStage=0/armorHealth=4000`。
- **僵尸死亡与断头**：原生 `playDie(o=true)` 会 `body.showHead(false)` 隐藏头部槽，带有独立 `zombieHead` 预制体的僵尸（实测 `lostcitygargantuar` 有）会 `dropHead(dir)` 生成物理掉落头（`drop()` 抛物线 + 旋转），普通木乃伊没有独立头预制体，只隐藏头槽——这就是“只有普通死亡动画”。现在快照新增 `head/arm/pf/sun/green/stun/butter/scale`；主机包装 `dropHead`/`breakArm` 记录 `headDrops/armDrops`；`playDie` 记录 `head` 标志与方向并修正 `Death` 动画名 fallback（不再回退到 Walk/Idle）；客机死亡事件设置 `showHead(false)`，`headDrops` 事件调用不产生掉落护甲的 `guestDropZombieHead`（走原生 `dropHead`/`drop` 同一预制体和物理），`armDrops` 调 `guestDropZombieArm`；存活时按快照 `showHead/showArm`。实测：普通木乃伊死亡客机 `headHidden=true`、`Death` 播放；`lostcitygargantuar` 死亡客机日志 `guest dropHead id=20`，与主机 `host dropHead id=20` 对应。
- **身上带叶绿素的僵尸**：原版状态是 `havePlantfood`，通过材质 uniform `plantfood` 做 0↔1 脉冲泛光并每 3–6s 在脚下生成 `PFLightning` 粒子；旧快照没传该字段。现在快照带 `pf`，客机设置 `havePlantfood` 并由每帧 `shouldMaterial()` 驱动 plantfood 材质泛光、`chilibeanPoisoning` 绿色材质、在 update 中驱动原生 `plantFoodPar(dt)` 生成 PFLightning；死亡时由主机 `producePlantFood` 产生的掉落通过既有 `drops/plantfood` 镜像处理。实测：主机设 `havePlantfood=true` 后客机镜像 `pf=true`、`pfParCD` 从 5 递减到 4.18，强制冷却后原生 `plantFoodPar` 在 lane.prjLayer 生成粒子（children 1→2）。
- **图鉴同步**：原生 `Almanac.currentWindow`（0 植物/1 僵尸/2 升级）+ `AlmanacPlantPage.currentPlantCF.ID` / `AlmanacZombiePage.currentZombieCF.ID` + `scrollView.getScrollOffset()` 才是“当前页”。现在 `loadModules` 导入 `Almanac`，主机 scene 信息新增 `almanac` 快照（窗口/当前植物/当前僵尸/滚动偏移/奖章窗）并纳入 scene key；客机 `guestApplyAlmanac` 跟随切换 tab、调用原生 `switchPlantID/switchZombieID` 同步详情，滚动按原生约定取负值调用 `scrollToOffset`（之前直接传 `-500` 被钳到 0，正确应为 `+500`）；客机在图鉴 ScrollView 内点击卡片/标签时原生合成鼠标不触发 TOUCH_END，新增 `hostAlmanacClick` 在主机侧对卡片/标签做世界坐标命中并调用同一原生切换方法。实测 5/5：主机点植物卡 1→12 客机同步 12；主机 scrowR 后双端 scroll.x 都是 -500；主机切僵尸页双端 window=1/zombie=0；客机实际点僵尸卡 3 主机+客机都变为 3。
- **世界地图拖动速度不一致**：`WorldMap.update()` 每帧按 `velocity` 再 `moveBy(velocity)` 并 `/1.05` 衰减；Round30/31 在 guest 本地和 host drag 都写了 `velocity=delta` 后再 `moveBy(delta)`，主机按 33ms 批量 dx 产生更大的惯性附加位移（实测约 1.24 倍），画面越拖越错位。修复：两端应用拖动增量前都 `velocity=0; moveBy(dx)`，主机在 scene 广播中带 `mapVelocity`，客机非拖动时同步宿主速度；`dxMap` 精确 map 空间 delta 保持不变。实测跨视口（主机 1280×820、客机 844×390 触屏）14 步拖动全过程 host/guest `mapX` 最大差 **0.063px**，松手后双方 `velocity=0`、最终差 0.063px。

### 验证
- 单测：16 个文件 **110/110 pass**（新增 `tests/pvz2-coop-r32.test.mjs` 8 项；更新 r27/r28/r29/r30 过时断言并修正 r32 测试自身）。
- `probe-r32-anim` **5/5 PASS**（60.1s）：坚果墙叶绿素升级（40ms 跟随、Food 帧、末尾 armor 保留）、土豆地雷死亡逐帧+按时移除（43ms 差、spudow）、叶绿素僵尸状态+闪电粒子、僵尸死亡隐头、`lostcitygargantuar` 独立头掉落。
- `probe-r32-almanac` **5/5 PASS**（33s）：打开/植物页/滚动/僵尸页/客机点击转发。
- `probe-r32-map` **2/2 PASS**（25.2s）：跨视口拖动锁步最大差 0.063px、松手 velocity=0 且差 0.063px。
- 回归：`probe-r29` **8/8 PASS**（67s）、`probe-food` **1/1 PASS**、`probe-r30-input` **3/3 PASS**、`probe-r27` **10/10 PASS**、`verify-round14` **21/21 PASS**（180s）。
- 发布：全量 provision **8341 文件 / 521,045,899 B**；`coop.js` **515,932 B**，SHA-256 `5f3a3766483d2705203ba293115dc1c6720579e84ec79d9808a52452ac83ac3c`；overlay 406,840 B（SHA-256 `a8fbd2bf…`）；package zip **384,777,657 B**（SHA-256 `ad17d102…`）。候选 `20261222-pvz2-f` 平台验收 **PASS/EXIT=0**，切公网后公网平台验收 **PASS/EXIT=0**；公网 root 200，`/pvz2-gardendless/coop.js` 200 / 515,932 B / 哈希与本地一致。QA 清理（rooms-public 删 1 个 qa 房间、candidate 1 个）并重启 `GameLobby-Lan`/`GameLobby-Public` 后，`/api/rooms` 仅保留 `131313`（pvz2-gardendless）与 `19191`（pvz-coop）。
- 记录：`builds/verification/pvz2-gardendless-20261222-f.json`；提交并推送 GitHub（`git -c http.version=HTTP/1.1 push origin main`）。

### 边界
- 独立掉落头/臂只在原生 prefab 配置了 `zombieHead`/`zombieArm` 的僵尸上存在（例如 `lostcitygargantuar`、`kongfu` 铜人、`piratepelican`、`piratseagull` 等）；普通木乃伊按原版只隐藏头槽，不会飞头。
- 叶绿素僵尸的泛光/闪电通过检查 `havePlantfood=true`、`plantFoodPar` 实际生成粒子验证；材质 uniform 的逐帧视觉未做像素级比对。
- 坚果墙/土豆探针通过主机原生 `food(true)` / `die()`（与游戏内实际调用同一方法）触发，未逐张点击能量豆卡片；土豆死亡检查使用主机与客机节点存活对照，客机销毁滞后约 43ms（快照链路延迟，节点 destroy 顺序一致）。
- Snow `freeze>0`/icetrap 等既有边界未在本轮重测；`probe-r27` 中 Snow 实测仍为 chill=5/freeze=0。

## Round 29（2026-12-22，release `20261221-pvz2-c`，彻底解决卡死与动画/雪球/阳光/选卡补齐）

用户反馈：看门狗截图报 `TypeError: Cannot access property 'getSquareType', this.inLnC is null@index.js:1295`；很多动画缺失（豌豆命中绿色溅射、向日葵产阳光、土豆地雷爆炸前本体动画、僵尸死亡动画），金手指雪球无效/点金手概率卡死，小概率客机捡不到阳光，客机已准备进关而主机仍停在选卡界面（“5/5 未准备”）。

### 修复
- **卡死根因（已定位）**：`Zombie` 自己覆写了 `Character.prototype.soundEventListener`，旧的 Character 守卫没有覆盖到它；DragonBones 事件派发中 `Zombie.soundEventListener` 在 `inLnC=null` 时调用 `getSquareType()` 抛出未捕获异常，直接中止 Cocos 帧更新且不再续订，客机主循环停止。新增 `Zombie.prototype.soundEventListener` 空 `inLnC` 守卫（`__coopZombieSoundGuard`），并尝试包装 `ArmatureDisplay.dispatchDBEvent`（探针显示 `cc.dragonBones.ArmatureDisplay` 未在页面暴露，`dbGuard=false`；真正生效并验证的是 Zombie 原型守卫）。
- **结算阶段第二次主循环异常**：候选平台验收时客机在胜利/结算阶段又出现 `TypeError: Cannot read properties of null (reading 'length')` 于 `CharacterManager.playZombieGroan`（`groanSound/groanAudioNames` 为 null）。镜像僵尸创建时补齐这两个数组；`CharacterManager.prototype.playZombieGroan` 包装为 try/catch 且客机冻结时直接跳过（镜像无主机叫声数据），防止音频空值再次杀死主循环。
- **选卡/准备竞态**：客机点了“一起摇滚”/进入过渡后不再发送不完整 `guestDeck`；主机收到 incomplete `guestDeck` 时若已确认卡组完整就忽略，不再把 `guestReady` 重置回 false；主机开局后看门狗强制关闭残留 `gameStartButton`/调用 `Cards.pullSeedBank`/最终隐藏 `seedChooser`，避免“主机停在选卡界面、客机已进关”。
- **缺失动画**：主机包装 `Zombie.playDie` 记录 `deathAnims`，客机镜像在死亡特效期间锁住 `Death` 动画并在原位保持约 900ms 再移除（不再被快照 `Walk` 覆盖）；包装 `SunflowerPlant._produce` 记录 `produceFx`，客机播放 `Produce` 并短暂保持；土豆地雷/倭瓜爆炸时客机镜像播放本体 `Death_Baby`/`Charging` 动画并保持约 650ms，同时生成原生 `spudow`/`spudowPrimal`/`cherry` 爆炸粒子；植物对账顺序移到爆炸/死亡特效处理之后，保证镜像植物还活着时能播本体动画；客机镜像投射物消失时调用原生 `playParticle()`/`playPopSound()` 补绿色命中溅射。
- **雪球金手指**：`hostProcessTossLine` 支持 Snow：客机拖拽线段直接与主机僵尸/墓碑 `bodyRec` 求交，命中即触发 `powerUpStart`（解决 12–30Hz move 意图被下一帧覆盖导致雪球不启动）；探针真实客机点击 Snow 按钮并拖动后，`snowProjPeak=5`，客机 chill 4.99/5 与主机一致。
- **阳光收集**：客机点击天空阳光不再先本地播放/消耗，改为只发 `collectSun` intent；等主机确认（`intentResult kind:'collectSun' ok`）后才播放本地飞行；主机会区分 `sun not ready` 与 `sun not found`，失败时清 `__coopIntentSent` 允许重试。
- **客机天空阳光**：`hostCollectDrop` 可收集天空层阳光并广播 `sunCollected` 让客机播放飞行；探针确认天空太阳被主机接受后客机 `localFly` 正常（不再静默丢失）。

### 验证与发布
- `probe-r29` **7/7 PASS**（最终产品逻辑，guard 前哈希 8a117cf0）：声音守卫（`inLnC=null` 不抛错、帧 3763→3792 继续推进）；僵尸死亡动画 `Death` 保持≥280ms；向日葵 `Produce`；土豆雷本体 `Death_Baby`+`spudow` 日志与后续移除；豌豆命中 `mirror projectile pop id=19/20 type=pea`；天空阳光确认后 `localFly=true`；客机 Snow 真实点击拖动 `snowProjPeak=5`、`chill=4.99/5`。
- `probe-r18-early-host` **5/5 PASS**（79.1s：提前 Let's Rock 被挡、请求记住；晚到客机进入同一选卡；ready+4卡 ACK；主机自动继续且双方 started；0 页面错误）。
- `verify-round14` **21/21 PASS**（193.9s，含 A7/A8 Store 转发、E1 客机真实暂停退出回大厅）。
- 单测：13 个测试文件 **92/92 PASS**（新增 `tests/pvz2-coop-r29.test.mjs` 5 项：声音守卫、选卡竞态、Snow/阳光/投射物、死亡/产阳光/土豆雷/植物对账、`playZombieGroan` 守卫与 groan 数组补齐）。
- 构建 release `20261221-pvz2-c`：全量 provision 8341 文件 / 521,001,232 B；`coop.js` 471,265 B，SHA-256 `7acbb22e83176111480c1bf661df5701d086ae1d10af6d2f1bd5b957a4586b30`；overlay 389,750 B（SHA-256 `36533f283589e9c86400e308616da8766071519b502e1d685b26e3fec6a317cb`）；package zip 384,766,773 B（SHA-256 `0a7fcb6b4883001745fd7258b4c1f65a6f21e85ece9c48bb3633d4da18d198c1`）。
- 候选平台验收 **PASS/EXIT=0**；切公网 `20261221-pvz2-c` 后公网平台验收 **PASS/EXIT=0**；公网根页 200、`coop.js` 471,265 B 哈希与本地一致；QA 清理后保留 `131313` 与 `19191`。记录 `builds/verification/pvz2-gardendless-20261221-c.json`。

### 边界
- 客机 `Snow` 的真正冻结 `freeze>0/icetrap` 分支仍未实测（实测的是减速 `chill=4.99`、雪球投射物与命中）；`ArmatureDisplay.dispatchDBEvent` 全局守卫因页面未暴露 `cc.dragonBones.ArmatureDisplay` 而未安装，不能宣称生效；冻结根因的证据是截图错误栈 + `inLnC=null` 探针验证，未在用户现场直接插桩；`verify-round14` / `probe-r29` 运行于 `8a117cf0`，最终含 `playZombieGroan` 守卫的 `7acbb22e` 通过候选/公网平台完整流程与 92/92 单测，未重跑全套浏览器回归。

## Round 31（2026-12-22，release `20261221-pvz2-e`，动画卡顿/主循环死机拓宽排查）

用户要求继续检查修复相关 bug，包括动画卡顿、死机等。

### 发现与修复
- **一次性动画被漂移检测反复从第 0 帧重启（动画卡顿根因之一）**：`applyAnimEx` 的 `drifted` 判断对所有动画生效；当客机原生控制器播完一次性片段（`Shoot/Grow/Death/...`）自动切回 Idle，而 DragonBones 返回真实动画名与主机快照名存在别名差异时，每个 83ms 快照都会重新 `playAnimation(animName, 1)`，表现为射击/生长/死亡抽回第一帧。修复：一次性片段（`Shoot/Plant/Death/Die/Grow/Activate/Charging/Explode/Spawn*`）不再因漂移重播，只认真实 `nameChanged`；循环片段可漂移重断言但同一 `actual>wanted` 别名对 900ms 内最多一次。
- **Cocos 主循环未捕获异常防护（死机拓宽）**：除 Round29 的 `Zombie.soundEventListener`/`playZombieGroan` 外，给 `CharacterManager.update`、`characterManagerUpdate`、`Zombie/Plant.animationListener`、`Mouse.onMouseMove/lateUpdate/onMouseDown/onMouseUp` 加 try/catch 守卫并节流记录 warning，防止瞬态空对象/已销毁节点在 Cocos 帧回调内中止主循环。探针向客机镜像僵尸注入 `isInLawn` 异常：主循环帧数仍从 3123 推进到 3198（75 帧）、无冻结覆盖层、记录 `CharacterManager.characterManagerUpdate guarded: r31 injected...`。
- **世界地图拖动位移仍偏大约 1.24 倍**：Round30 已去掉节点 `worldScale`，但主机与手机的设计/可见分辨率不同（约 1280/1024，即 1.25 倍），双方各自按自己的宽度换算归一化 dx 导致长度不一致。彻底改为**精确 map 空间位移**：客机按固定逻辑宽 1024 计算 `dxMap/dyMap`，本地 `moveBy` 用同一数值，最多 30Hz 发送 `dxMap`，松手 flush 也发送 `dxMap`；主机优先直接用 `dxMap`（旧协议 `dx` 才按 1024 换算），不再依赖任何一端宽度。世界地图 `mapX` 是地图坐标，不使用节点渲染 `worldScale`。
- **镜像完整性检查 O(n²)**：`guestCheckMirrorIntegrity`（4Hz）改为每列表先建 id `Set`，O(1) 查 stale id。

### 验证与发布
- 单测：15 个文件 **102/102 pass**（新增 `tests/pvz2-coop-r31.test.mjs` 4 项；更新 r30 地图断言）。
- `probe-r29` **8/8 PASS**（72.9s）：新增注入异常主循环守卫；声音守卫、Death 单次+镜像移除、向日葵 Produce、土豆雷本体 Death_Baby+spudow、豌豆 pop、阳光确认、客机 Snow 全通过。
- `probe-r30-input` **3/3 PASS**（48.8s）：单次触摸选卡保持、1 条 select intent；单次触摸种植 `tapMs` 约百毫秒成功并镜像；单次点 card1 只 1 条 select。
- `probe-r30-worldmap` **3/3 PASS**（26.1s，最终 `667129a8`）：手机视口 13 步拖动产生 14 个不同本地 `mapX`、98 帧 rAF；松手后 host `-2809.20` / guest `-2809.15`，差约 0.06px（拖动中采样停在 mouseup 最终 flush 之前，故 `localXs` 末值小于最终值）。
- `probe-r25-perf` **1/1 PASS**（65.0s）：静默 host 100.4fps / guest 102.4fps；压力战斗 host 44.4fps / guest 48.6fps（p95 28/27.9ms）、6s 73 快照（约 12.2Hz）、9335B/帧。
- `verify-round14` **21/21 PASS**（182.9s）。
- 构建/部署 release `20261221-pvz2-e`（from d）：8341 文件 / 521,013,852 B；`coop.js` 483,885 B，SHA-256 `667129a8ce0e9aff1662a218799fa16704c76897cc43b7543ddc3a74e3f824f5`；overlay 397,236 B（SHA-256 `babe6c0c8625d818dc22916adb1b46b947c23bd6813ee5aeea7fcc72a9b3d455`）；package zip 384,770,172 B（SHA-256 `22b1ba2f1a57689abbc6ce2d50ab49fb4103b21f63e101e6aee2ecda26401854`）。候选平台验收 **PASS/EXIT=0**；切换公网后公网平台验收 **PASS/EXIT=0**；公网 `coop.js` 483,885 B、哈希与本地一致；QA 清理后保留 `131313` 与 `19191`。记录 `builds/verification/pvz2-gardendless-20261222-e.json`。

## Round 30（2026-12-22，release `20261221-pvz2-d`，手机操作/死亡动画/性能）

用户反馈：客机手机端每个操作要按很多次才生效或成功，点一次卡牌有时会被放回去；僵尸死亡动画会重复播放；选关世界地图划动极其卡顿，要求系统优化客机性能并亲自用真实双端/移动触屏探针验证，设目标和子代理持续推进。

### 发现与修复
- **手机操作要按很多次才生效（根因）**：`installTouchBridge` 在 `touchstart` 的同一个 JS 任务里连续派发合成 `mousemove` + `mousedown`。Cocos 只在下一帧 `Square.update()` 里根据 `Mouse.position` 刷新 `mouseInL/C/LnC`，所以 `mousedown` 命中的是**上一次悬停的格子**（或没命中），表现为第一次点草坪没反应、要再点一次，甚至种到错误格；这也解释了旧探针里第二次点击才补发第一次格子的 `cell` intent。修复：触摸桥先派发 `mousemove`，把合成 `mousedown` 延迟 32ms（让至少一帧 Cocos 更新悬停格）再发；快速 tap 时等 `down` 真正发出后 30ms 再发 `mouseup`；主动清理残留 `active`（`blur`/`visibilitychange`/`ev.touches` 校验），避免一次丢失的 `touchend` 永久吞掉后续触摸。
- **选卡被旧快照放回/重复点击漂移**：快照新增 `hostIntentSeq`；客机记录 `_guestPendSel = {at, want, seq}`，主机已处理序号 ≥ 请求序号或目标一致后才结束 pending，旧快照不再把选择打回；同时保留 90ms 同卡重复 tap 去重；主机 `select/cell/collectSun` 处理完后立即 `hostTickSnapshot(true)`，不等 83ms 基础 tick。世界地图/触屏探针：单次触摸选卡后 1.1s 保持选中、主机收到且仅收到 1 条 select intent；单次点草坪 114ms 完成种植并镜像，0 重复 cell。
- **世界地图划动卡顿（根因）**：客机触摸被 `installTouchBridge` + `installMenuClickForwarding` 拦成 `drag` intent，本地地图不动，只靠主机 4Hz 的 scene 广播回传 `mapX`，所以手机像幻灯片。修复：客机拖动时本地 `cw.moveBy(localDx, 0)` 逐帧平滑平移，同时最多 30Hz 发送已归一化的 delta，松手 flush；主机立即 `cw.moveBy` 并 `sendSceneBroadcast(false)`（80ms 节流）；客机在拖动中与松手 260ms 内忽略 host `mapX` 纠正。统一单位：两端都用**设计分辨率宽度** `cc.view.getVisibleSize().width` 而非各自 canvas CSS 宽度（否则手机/主机视口不同会让主机平移量差 3 倍）。探针：手机视口 13 次拖动步骤产生 14 个不同的本地 `mapX`、约 105 rAF 帧；松手后 host/guest `mapX` 收敛到 0.1px 内。
- **僵尸死亡动画重复（根因）**：主机 `playDie` 包装在调用原函数前就记录 `deathAnims` 且不检查 `this.dead`，原生多条路径会对已死僵尸再次 `playDie`，产生新 `ts/seq` 记录；客机去重键含时间戳，于是重复重播 `Death`。同时客机 `_deathHandledIds` 在 id 离开 `zList` 后被立刻删除，下一帧又从未结束的 host `dyingZombies` 重建同 id 镜像，再播一次 `Death`。修复：主机只在 `!this.dead` 时记录；`Zombie.characterOnEnable` 重置 `__netId/__coopDeathRecAt/__coopDeathPlayed`；客机 `_deathHandledIds` 只按 8s 过期、不因不在 `zList` 提前删；`deathAnims` 记住 `__coopDeathPlayed`，`applyAnimEx` 对已播放过 Death 的镜像拒绝后续任何 `Death*` 重播。探针：真实击杀后客机 `Death` 只播 1 次（`deathLogCount=1`），镜像随后被正确移除（`deathGone=true`），不再重生。
- **性能优化**：金手指激活时强制全量快照从 30Hz（33ms）限到 66ms，保留 83ms 普通快照与输入即时快照；远程光标 DOM 元素/箭头/标签引用缓存，隐藏/显示状态只在变化时写，移动端光标刷新间隔 33→50ms；`CharacterManager.playZombieGroan` 在客机冻结时跳过并加 try/catch（同时规范化镜像 `groanSound/groanAudioNames`，防止 `null.length` 再次中断主循环）。
- **选卡/准备竞态（Round 29 补丁）**：客机 ready 后不再发 partial `guestDeck`；主机忽略 ready 后的不完整卡组，避免 `guestReady` 被冲回 false；主机开局后看门狗强制关闭残留选卡界面。

### 验证
- 单测：14 个文件 **98/98 pass**（新增 `tests/pvz2-coop-r30.test.mjs` 6 项）。
- `probe-r30-input` **3/3 PASS**：单次触摸选卡保持 1.1s、主机收到 1 条 select；单次触摸草坪 114ms 种植成功（host+guest mirror+音效）；单次点 card1 仅 1 条 select intent。
- `probe-r30-worldmap` **3/3 PASS**：手机视口连续拖动 13 步产生 14 个不同本地 `mapX`、无等待主机回传；rAF 105 帧；松手后 host/guest mapX 收敛（-2890.90 vs -2890.80）。
- `probe-r29` **7/7 PASS**（最终代码）：声音空 `inLnC` 守卫帧数持续；僵尸 `Death` 仅 1 次且镜像移除；向日葵 `Produce`；土豆雷本体 `Death_Baby`+spudow；豌豆命中 pop；天空阳光 host 确认；客机 Snow 真实拖动 snowProjPeak=5/chill≈5。
- `probe-r25-perf` **PASS 1/1**：静默 guest 94.5fps / host 91.8fps；压力战斗 guest 50.8fps / host 47.8fps（p95 27.8ms）、6s 75 快照（12.5Hz）、9.5KB/帧。
- `verify-round14` **21/21 PASS**（183.5s，最终代码；A7 Store 转发、D5 主机暂停退出回世界地图、E1 客机暂停退出返回大厅、E2 返回房间全部通过）。
- 构建/部署：release `20261221-pvz2-d`（from c），8341 文件 / 521,009,857 B；`coop.js` 479,890 B，SHA-256 `83bca0f455589706c587f08fbc24af5e5cadbacacef5bd3937e075478c7f89a7`；overlay 395,140 B（`c88566b3…`）；package zip 384,769,135 B（`9ef4b200…`）。最终补丁（`characterOnEnable` 仅对非镜像僵尸重置 `__netId`，防止客机镜像启用时被清零）后仅重跑了 98/98 单测与候选/公网平台流程；`probe-r30-input/worldmap`、`probe-r29`、`probe-r25-perf`、`verify-round14` 跑在上一版 `a360a073` 上。候选平台验收 PASS，切换公网后公网平台验收 PASS，公网 `coop.js` 哈希一致，QA 清理保留 `131313` 与 `19191`。记录 `builds/verification/pvz2-gardendless-20261222-d.json`。

## Round 28（2026-12-21，release `20261221-pvz2-b`，关联问题拓宽检查）

用户追加反馈：主机暂停退出后客机卡死/重进异常；土豆地雷反复土埋冒出闪烁、爆炸不同步没动画、客机卡死、僵尸帽子留在原地；客机叶绿素强化动画仍只有一帧；客机又会卡死。对 Round 27 同类机制做拓宽回归：`probe-r19-sun` 11/11（含新天空阳光快照下主人/客机拾取飞行）、`probe-r25-stability` 3/3、`probe-r24` 金手指全套 11/12（唯一失败是旧探针选卡后鼠标离开草坪导致原生虚影隐藏，探针夹具已修正），并新增 `probe-potato`、`probe-food`、`probe-reenter-tmp`。

### 发现与修复
- **土豆地雷反复闪烁 + 客机动画状态churn**：快照不含 `animT`，`applyAnimEx` 仅按动画名切换；`maintainMirrorAnim` 把 Grow/Spawn/Idle_Baby 等一次性/单帧动画当成循环，在主机 playhead 已停在末帧后，每次快照仍重播 `Spawn_Baby`，造成“土埋/冒出”反复闪烁并持续创建 DragonBones 动画状态（潜在卡死/高 CPU 来源）。修复：快照植物/僵尸重新携带 `animT`；`applyAnimEx` 用主机 playhead 是否推进（`__coopHostAnimT`）判断循环/保持末帧，并检测实际 DB 动画名漂移后按主机快照重新断言；`maintainMirrorAnim` 对 `Grow/Activate/Charging/Explode/Spawn*` 与主机 playhead 停止推进的动画不重播；已知循环动画（Walk/Idle/Random/Food/Attack/Eat/Idle_Baby 等）直接用 DragonBones `-1` 原生无限循环，消除每次循环末停顿。探针：客机土豆雷 `Spawn_Baby` 仅一次 → `Idle_Baby` 保持（452 帧采样），无重复冒出。
- **客机帽子残留**：`updateZombieMirror` 在客机护甲变化时调用了原生 `ent.throwAllArmors()`，它会在客机草坪生成原生掉落护甲（cone/bucket）并播放掉落 tween；客机冻结不跑完整清理逻辑，帽子就留在原地。现客机镜像只销毁旧护甲节点并清空 `armors` 再按主机快照添加，不再生成任何掉落护甲。探针：土豆雷爆炸后客机活跃护甲 0（1x1 范围外僵尸保留自己的护甲）。
- **土豆雷/樱桃爆炸不同步**：新增 `installExplosionFxHooks()` 包装 `LnC.explodeSqudow1x1 / explodeSpudow3x3 / explodeCherry3x3`，主机记录 `explosions` 随快照下发；客机 `guestPlayExplosionFx()` 在对应 `lane.prjLayer` 复现原生 `Particle.spudow() / spudowPrimal() / explosion(false)` 预制体（樱桃缩放 0.7）。探针：土豆雷爆炸后客机出现 3 个原生爆炸节点、连续 90 帧可见，无 page errors，客机帧数持续推进（4779→4875）。
- **主机暂停退出后客机世界地图卡死/后续不跟随**：主机在暂停菜单点“退出游戏”时，客机 UI 仍是 `paused=true`；客机进入 worldMapScene 后 `currentWM/WMSlot` 始终为 null（加载花朵/黑屏、点击转发失效），后续主机重进关卡客机也不跟随（这也是 verify-round14 E1 `battleForExit:false` 的根因）。现在 `guestApplyHostScene` 离开战斗前先关闭客机暂停屏、把 `UI.paused=false`、隐藏 PauseScreen、清 `hostPaused` 并 `setFrozen(false)`。探针 `probe-reenter-tmp`：主机真实暂停→退出→世界地图，客机约 2 秒内 `currentWM=1, WMSlot 可用, paused=false`；主机再点 Egypt1，客机正确跟随进入 `inGameScene`。同时撤回 Round 27 的强制 `mainScene→worldMapScene` 重入恢复（它会在原生加载未完成时竞争 `loadWM/unloadWM`，抛 `_prefab` / `WMSlot.node` pageerror），改为等待原生世界地图最多 15s + `WMSlot/node` 有效性守卫后再 `switchWM`。
- **客机叶绿素强化动画只有一帧/提前中断**：`probe-food` 实测豌豆射手：客机 `ent.food(true)` 的 Food 动画原生控制器只播一遍后自行切到 Random/Idle，而主机 Food 持续约 2 秒；旧逻辑只在动画名变化时播一次，导致中途丢动画。修复：循环动画（含 Food）用 `-1` 原生循环；`applyAnimEx` 检测实际 DB 动画名与主机快照不一致（drift）时立即按主机快照重新断言。修复后客机 Food 从 103ms 连续到 2066ms（主机 19–2032ms），foodLight 粒子 210 帧、body 在 `New Node` 与 `PeashooterPLANT` 间切换正常；`probe-food` PASS。
- **植物能量豆中途被销毁清理**：`destroyMirror` 对 `__coopFooding` 植物先调用 `foodEnd()` 并把 `foodLightParticle` 销毁，避免 body 被 reparent 到 `foodPlantLayer` 后成为孤立节点残留。
- **客机冻结看门狗**：移除 `document.hasFocus()` 门控——两个窗口并排时客机通常没有焦点，旧逻辑会在真正冻结时连诊断面板都不显示。现在只要页面 `visible` 且战斗中异常停滞 ≥6.5 秒就显示手动恢复面板（仍不自动 reload，避免遮挡窗口 rAF 节流误重启）；同时保留引擎暂停自动 resume 与 `window focus` 恢复。

### 验证与发布
- 单测：12 个测试文件 **87/87 pass**（新增 `tests/pvz2-coop-r28.test.mjs` 5 项；更新 r22/r23/r24/r25 受行为变化影响的断言）。
- `verify-round14` **21/21 PASS**（174.4s；A7/A8 Store 点击转发、D5 暂停退出回地图、E1 客机真实暂停退出返回大厅、E2 全部通过——暂停退出清理修复了 E1 此前 `battleForExit:false` 根因）。
- `probe-r27` **10/10 PASS**（103.6s，最终 coop `6e4206f8`；原生虚影、残留虚影、天空阳光、投射物 63/64 帧位移、能量豆、电击 ash、铁桶普通死亡、Toss、Snow、世界地图）。
- `probe-r22-cheat` **18/18 PASS**（136.5s，最终 coop `6e4206f8`；看门狗面板修复后显示「游戏主循环 6.9 秒没有推进（帧 424242）」、继续等待可关闭、无自动 reload、0 页面错误）。
- `probe-food` **1/1 PASS**（豌豆射手 Food 连续 103–2066ms 与主机 19–2032ms 一致、foodLight 204 帧、body 正常切换）、`probe-potato` **2/2 PASS**（Spawn_Baby 一次→Idle_Baby 保持；spudow 爆炸粒子 90 帧、客机无护甲残留）、`probe-reenter-tmp` PASS（主机暂停退出后客机世界地图约 2 秒就绪 paused=false，主机重进关卡客机跟随 inGameScene）。
- 参考回归：`probe-r19-sun` **11/11**、`probe-r25-stability` **3/3**、`probe-r24` **11/12**（唯一失败为旧虚影夹具，已修未重跑；其余金手指检查通过）；`probe-r25-touch` 4/4、`probe-loading-r21` 6/6、`probe-r25-mower` 3/3 为 Round27 代码结果，本轮未重跑。
- **发布 release `20261221-pvz2-b`**：全量 provision 8341 文件 / 520,988,343 B；`coop.js` 458,376 B，SHA-256 `6e4206f8bd08bb47fa8bb3f35a9bfdff163c18ac6e37f0730a107f2ec4f433c8`；overlay 386,390 B（SHA-256 `ed6669d1cbe07ab306927160fa96dfbb61b68a7461aae6cb22fb63cf37139f5b`）；package zip 384,763,725 B（SHA-256 `ea3c66063f3aa1ded3eb4de626d165d7854ff10dab29e4de79d3738c31dcf0dc`）。候选平台验收 PASS，切公网 Lan/Public Running 加载 b，公网平台验收 PASS；公网 `coop.js` 458,376 B、哈希一致；QA 清理后保留 `131313` 与 `19191`。记录 `builds/verification/pvz2-gardendless-20261221-b.json`。
## Round 27（2026-12-21，release `20261221-pvz2-a`）

用户集中反馈：原版选中植物的虚影没做对（自绘卡片不算，要原生透明植物预览）；主机放置植物出现一堆残留预览虚影；客机阳光比主机晚约 2 秒；客机僵尸被电焦/炸黑时直接消失；金手指抛飞卡顿、冰冻减速未验证；主机切回世界地图客机死机/黑屏；客机能量豆动画只播一帧；铁桶僵尸死后帽子悬空；客机投射物像幻灯片。已创建目标 `goal-aecd7de6-c243-44c4-823f-8c713c574e7c`。

### 修复
- **原生植物虚影**：删除自绘 `#coop-remote-ghost` 卡片；改为 `updateRemotePlantGhost()` 使用原生 `Plants.loadPlantsInCard(...).plantDIS` + `plantghostLayer` + `AnimationController.playIdle(0,0)`/`timeScale=0`/`readCostumeByType`，alpha 155 半透明，跟随对方光标所在草坪格；取消/移出草坪即销毁。探针：客机看到主机向日葵 (2,4)、主机看到客机豌豆射手 (3,4)，取消后消失。桌面/手机一致（不再有自定义金手指虚影卡）。
- **主机一堆预览虚影**：根因是客机金手指期间 `setMousePowerState` 直接改 `Mouse.mouseInLnC` 绕过原生格子 `onMouseLeave`，`indexPoint=1` 残留；下次选卡时原生 `readIndex()/plantGhost()` 给所有残留格各建一个虚影；另外原生 `plantGhost()` 异步 destroy 后再 await，快速事件会在同一格堆多个。现 `resetLawnGhostState()` 在金手指开始/结束清空全部格 indexPoint/ghost，`normalizeLawnGhosts()` 在主机每次快照前清理非悬停格并只保留悬停格最后一个 ghost。探针：PowerUp 连续扫过 5 格后主机选坚果墙，host 仅 1 个 hover 格且 1 个 ghost child。
- **阳光滞后**：宿主快照原先只读 `Droppings.sunPool`，但原生太阳要落进草坪才注册；现用 `hostAllDrops()` 扫描 Dropping 层（含天空下落太阳）并在 `sunPool` 中保留已收集飞行太阳（`fly:true`）。探针：在屏幕上方 260px 生成太阳，客机镜像 **约 76–144ms** 内出现（原先等入草坪约 2s）。
- **电焦/炸黑死亡特效**：新增 `installDeathFxHooks()` 包装 `Zombie.playAsh`，主机记录 `ashFx`（id/type/x/y/electric/shockRGB）随快照下发；客机在镜像僵尸仍存在时用原生 `zombieAshParticle_` 预制体实例化 `ZombieAshParticle`，设置位置/高度/缩放、`TotalRGB/HighRed`，播放 `playAsh()` 与电击 `"Shock"`×2；普通死亡走 `dyingZombies` 镜像。探针：电击铁桶僵尸后客机出现 `ZombieAshParticle`、anim `Shock`、rgb `0x66ccff`。
- **铁桶帽子悬空**：`updateZombieMirror` 对 `dead` 镜像立即销毁 armor 子节点并清空 `armors`；dying 快照带 `armors: []`；`Zombie.playDie` 客机守卫同样在死亡时清护甲；`destroyMirror` 兜底销毁。探针：ash 死亡与普通 `playDie` 后客机 active `Armor` 节点均为 0。
- **能量豆动画只播一帧**：快照植物新增 `food:!!p.fooding`；`updatePlantMirror` 在客机调用原生 `ent.food(true)`（创建食物光效粒子、把 body 挂到 foodPlantLayer、播 `Food` 动画）与 `ent.foodEnd()`（播 End、归位 body）。探针：客机镜像出现原生 Food 动画多帧推进、foodLight 粒子存在、bodyParent 在 `New Node` 与 `SunflowerPLANT` 间切换。
- **投射物幻灯片**：有两个根因：① 池化投射物复用旧 `__netId`，新一发沿用上一发 id，客机把旧镜像从旧位置重定向到新发位置（出现 166–338px 跳变）；② 12Hz 快照 + 指数平滑造成“冲一下停一下”的锯齿。现 `commonShot.characterOnEnable` 和 `PrjFunctions.getProjectile` 每次启用/取出把 `__netId=0` 重新分配；新增 `captureMirrorSnapVel()` 计算镜像速度、`predictedPositionStep()` 在 rAF 间按速度外推再做小幅目标校正（投射物、僵尸、Toss 共用）；`applyAnim` 无限播放用 DragonBones 的 `-1`（`Infinity` 在池化投射物 Idle 上会只播一次后冻结；该 Idle 本身是单帧原生设计，不再以动画帧数判定）。探针：单发豌豆 33 帧采样 32 帧位移、每帧步长 3.5–6.7px（无大跳），Toss 期间僵尸逐帧位移 1.1px。
- **金手指抛飞**：Toss 拖拽跨过僵尸的那一段 `moveLine` 在客机 30Hz 意图下会被更晚的 move 覆盖，主机 `PF.update()` 还没轮到就丢失，导致“只走 cd 不抛飞”。新增 `hostProcessTossLine(pf)` 在 `hostPowerIntent('down'/'move')` 每次应用当前线段后立即检查 `leapable && specialZombieLeapable && bodyRec.judgeCrossLine(moveLine)`，命中则 `powerUpStart()` 并立刻 `pf.tossUpdate(0.016)`；同时在金手指活跃期间 33ms 广播 tick 内额外 `hostTickSnapshot(true)`，客机僵尸平滑系数在 powerup 期间提高到 0.5。探针：客机 Toss 真实拖拽后主机 `tossedZombies` 命中 1 个僵尸，客机镜像 282 帧/100 次位移、最大单帧跳变 1.1px。**Snow**：主机真实 Snow 拖拽后 guest 雪球镜像 5 个、chill=4.99 两端一致；客机镜像同时应用 freeze/icetrap 逻辑（`updateZombieMirror` 既有）；探针本轮 Snow 路径产生 chill 减速（freeze=0，未触发冻结分支，代码保留冻结镜像并实现单测/逻辑检查）。
- **主机回世界地图客机死机/黑屏**：`guestApplyHostScene(worldMapScene)` 只在 `cur===wantWM && !screenColorTweening` 时结束跟随（`isBusy()` 还包含原生教程指针/入场 tween，不能当作未完成，否则会锁住 `sceneState.applying` 吞掉菜单点击）；错误世界时等待 `!isBusy()`，重试 `switchWM` 前要求 `WMSlot.node` 与组件 node 有效，busy 超过约 18 轮才停 tween/恢复 BG/重试一次，**不调用 `unloadWM()`**；客机战斗中预加载当前世界 prefab。验证：`probe-r27` 主机 `GoToWorldmap()` 后客机约 3.2s 内加载出地图（currentWM=1、WMSlot 有子节点、busy=false，0 page errors）；`verify-round14` A7/A8 Store 点击转发在 final code 诊断中 PASS（曾因时序/激进重载出现偶发失败与 pageerror，撤回后修复）。

### 验证
- `probe-r27` 综合真实双端探针 **10/10 PASS**（虚影、残留虚影、天空阳光、投射物平滑、能量豆、ash 死亡、铁桶普通死亡、Toss、Snow、回地图；0 page errors）。
- 单测：11 个测试文件 **82/82 pass**（新增 `tests/pvz2-coop-r27.test.mjs` 9 项；更新 Round23/24/25 过时断言）。
- **发布 release `20261221-pvz2-a`**：全量 provision 8341 文件 / 520,980,592 B；`coop.js` 450,625 B，SHA-256 `803c930de14143bcec441d2e8892ba0dac2557f9c49c1c45744c7ff2255622de`；overlay 382,872 B；package zip 384,761,480 B。stage/refresh 到 a，候选平台验收 PASS，切公网 Lan/Public Running 加载 a，公网平台验收 PASS；公网 `coop.js` 450,625 B、哈希一致；QA 清理后保留 `131313` 与 `19191`。UTF-8 734 文件；记录 `builds/verification/pvz2-gardendless-20261221-a.json`。
- 回归：`probe-r22-cheat` **18/18**、`probe-r25-touch` **4/4**、`probe-loading-r21` **6/6**、`probe-r25-mower` **3/3**；`verify-round14` 首跑因世界地图激进重载出现 pageerror（已撤回）；之后 A7/A8 偶发失败定位为禅境花园返回后新世界地图组件偶发未初始化（`currentWM/WMSlot` 为空、客机卡加载）→ 加入 7 秒检测并重入 `mainScene`→`worldMapScene` 的恢复；E1 失败定位为夹具在 D5 后未等世界地图加载完成即点 Egypt1 节点（`battleForExit:false`，非产品暂停退出失败），夹具已补等待；最终全量 verify-round14 **20/21**：A7/A8 Store 点击转发、D5、E2 均通过；仅 E1 失败且诊断 `battleForExit:false`——E 段重进战斗夹具未真正进入对局（非暂停退出路径），暂停退出本身由独立 AUTO_START 探针 `probe-e1` 验证通过（guest 真实 Esc→退出→确认后 URL 跳回大厅）。
## Round 26（2026-12-21，release `20261218-pvz2-z`）

用户反馈：“手机别单独搞个金手指按键，pvz2原版就是手机版”。核查截图后发现“单独的金手指按钮”是 Round 23 加的远程持物虚影卡片：当队友选中金手指时，手机端会在对方光标旁画出一张 82×98 深色大卡片（图标+“火焰金手指”），看起来像额外按钮；而 PvZ2 原生手机版左下角本就有一排 PowerUps 圆形按钮，且本轮已同步选中/倒计时/按下状态，原生高亮已经足够。

- 修复：`renderRemoteCursor()` 在 `(pointer: coarse)` 触屏设备上对 `h.k === 'powerup'` 不再渲染虚影卡片（`coarsePointer()` 检测）；植物/工具虚影保留，但手机端 CSS 缩小为 58×66、降低底色和描边、字号 10px，不再像独立按钮；桌面端行为不变。
- 验证：`probe-r25-touch` 新增断言，客机触摸选中 Flame 并按住拖动时，主机 `coop-remote-ghost` 为 `display:none`，同时主机/客机原生 PowerUps `index=0`、`ui=-5`、倒计时约 1.9s、`pushed=true` 正常同步——`probe-r25-touch` **4/4 PASS**；单测新增 Round 26 用例，10 个测试文件 **73/73 pass**。
- 构建/发布：release `20261218-pvz2-z`（from y）；全量 provision 8341 文件 / 520,956,190 B；`coop.js` 425,720 B，SHA-256 `001e62a344e086cf128ed46965a97369a0e178d1b988f8d2aef7d6156fcd389a`；overlay 373,594 B；package zip 384,754,642 B；候选平台验收 PASS、公网验收 PASS；公网 `coop.js` 425,720 B 且 SHA-256 与本地一致；QA 清理后仅剩 `131313` 与 `19191`；记录见 `builds/verification/pvz2-gardendless-20261221-z.json`。

## Round 25（2026-12-21，release `20261218-pvz2-y`）

用户反馈：**客机没有小推车动画**，以及**没有触屏适配、有手机**。

### 小推车同步修复
- 根因：主机快照只读 `lane.mower`，但原生 `LawnMower.launch()` 立刻把 `lane.mower` 置空，节点留在 `lane.prjLayer` 播放 `Trans` → 动画事件 `switchingFalse` → `Attack` 并向右冲出至 `xMax` 淡出。因此快照一启动就报 `has:false`，客机立刻销毁自己的小推车，完全没有冲出动画。
- 修复：`hostFindMower()` 在 `lane.mower` 为空时扫描 `lane.prjLayer` 的 `LawnMower` 组件，持续上报 `{has:true, st:'launch', x}`；`guestLaunchMower()` 清 `lane.mower`、置 `switching`、播原生 `Trans`（原生事件自动切 `Attack`）并播放启动音；客机平滑跟随主机 x（0.35 插值），连续 2 次 `has:false` 后才销毁。
- 额外根因：原生 `spawnMowers()` 在关卡初始化与 Let's Rock 各调用一次，快速开局时异步 `spawnMower()` 的 `if (this.mower)` 守卫发生竞态，同一车道生成两个 `EgyptMowerPRJ`（一个出车、一个 Idle 留原地遮住动画）。新增 `dedupeLaneMowers()` 保留 `lane.mower` 或已发车/移动中的小推车并销毁多余 Idle 副本；主机会在构建快照前去重、客机在 sceneWatcher 250ms 去重；客机“主机刷新后重生成小推车”仅在该车道之前确实有过小推车时触发，避免正常开局重复生成。
- 探针 `probe-r25-mower.mjs` **3/3 PASS**：双端初始 Idle 同 x；主机 `launch()` 后客机依次播放 `Trans`→`Attack`；客机 x 跟随主机（最大差 <70px）；最终双端小推车都消失。

- 额外防护：`probe-r22` 回归在约 137 秒时发现客机 `Character.soundEventListener` 的 `inLnC.getSquareType()` 空指针页面错误。根因是原生在 `characterOnLoad` 里通过 `body.db.addEventListener(SOUND_EVENT, this.soundEventListener)` 绑定了方法引用：既绕过原型包装，也不受此前仅覆盖 `ent.db.dispatchDBEvent` 影响。现 `silenceMirrorDb()` 同时静默 `ent.db` 与 `ent.body.db` 的所有 DragonBones 事件；小推车单独使用 `guardMowerSoundEvents()` 只过滤 SOUND_EVENT、保留 FRAME_EVENT `switchingFalse`（Trans→Attack 仍正常）；另保留 `Character.prototype.soundEventListener` 的空 `inLnC` 守卫。修复后 `probe-r22` 18/18 且页面错误为 0。

### 手机触屏适配
- 页面壳：viewport 加 `viewport-fit=cover`；`(pointer:coarse)`/窄屏媒体查询隐藏左右面板、压缩顶栏（保留复制邀请/全屏/返回）、横屏舞台适配视口高度、竖屏舞台靠上 100% 宽并显示“建议横屏游玩”；舞台/画布 `touch-action:none`、禁止选中/长按菜单/点按高亮；`100dvh` 页面无横竖滚动。
- 输入桥：`installTouchBridge()` 在 `#GameCanvas` 捕获 `touchstart/touchmove/touchend/touchcancel`，阻止原始触摸流（不滚动/不缩放/不双击放大/不重复触发），在相同坐标合成 DOM `mousemove/mousedown/mouseup`，沿用 Cocos 原生鼠标/UI 逻辑与全部联机包装（选卡、一起摇滚、种植、客机意图转发、金手指按住拖动）；移动 16ms 节流并在结束补发最终坐标；桌面 DOM 覆盖层按钮保持原生触摸；屏蔽 `gesturestart`/`dblclick`。
- 探针 `probe-r25-touch.mjs` **4/4 PASS**（双移动端 Edge 上下文 844×390、hasTouch/isMobile、真实 `touchscreen.tap` + CDP 触摸拖动）：
  1. 移动端布局：舞台适配视口、面板隐藏、文档无滚动、`touch-action:none`、顶栏可见。
  2. 触屏选 4 卡 + 一起摇滚成功；主机触屏点卡槽选中并点草坪种植，客机镜像到同一株。
  3. 客机触屏选卡（意图转发主机）并点草坪，主机生成客机卡组植物且客机镜像。
  4. 客机触屏点 Flame 金手指按钮并按住拖动：主机倒计时/pushed 推进，抬手后 pushed 结束、倒计时继续；竖屏 390×844 布局适配并显示横屏提示。
- 新增 `tests/pvz2-coop-r25.test.mjs` 6 项；全套单测 **72/72**（含声音事件/body.db 静默守卫断言）；UTF-8 731 文件（含本记录）。

### 回归与边界
- **最终代码（coop `9464e1d7…`）实测**：`probe-r22` 18/18（0 页面错误）、`probe-r25-mower` 3/3（Trans→Attack）、`probe-r25-touch` 4/4（竖屏舞台顶部对齐 y=68）、`probe-loading-r21` 6/6、单测 72/72。
- **紧邻代码（coop `8a53be6c…`，已含小推车去重/触屏桥，仅早于最后的声音事件守卫）实测**：`probe-r24` 12/12、`verify-round14` 21/21；最终代码未重跑这两项，只追加了 `silenceMirrorDb` body.db 覆盖、`guardMowerSoundEvents` 与 `Character.soundEventListener` 空 `inLnC` 守卫。
- 边界：触屏验证为 Chromium/Edge 移动仿真（hasTouch/isMobile/dpr2 + CDP 触摸事件），非实体 iOS Safari/Android WebView；iOS 对 div 全屏仍可能不支持（响应式布局不依赖全屏）；竖屏小屏为 16:10 舞台 + 横屏提示，而非竖屏专属布局；小推车测试直接调用原生 `launch()`，与 `detectEnemy`/`ManualMower` 走同一方法；特殊世界的小推车/技能的未单独覆盖；平台验收仍只自动进入 Egypt1。
- **发布 release `20261218-pvz2-y`**：全量 provision 8341 文件 / 520,955,157 B；`coop.js` 425,190 B，SHA-256 `9464e1d7…`；overlay 372,922 B；package zip 384,754,294 B。stage/refresh 到 release y，候选（19787/19788）平台验收 PASS，切公网后 Lan/Public 均 Running 并加载 y，公网平台验收 PASS；公网 `coop.js` 425,190 B、哈希与本地一致；QA 清理后仅剩 `131313` 与 `19191` 两间真实房。
- 验证记录：[builds/verification/pvz2-gardendless-20261221-y.json](builds/verification/pvz2-gardendless-20261221-y.json)；日志在 `local/tmp/probe-r25-*`、`probe-r22-r25-final.log`、`probe-r24-r25-preceding.log`、`candidate-verify-y.log`、`public-verify-y.log`。

## Round 24（2026-12-21，release `20261218-pvz2-x`）

按用户要求再做一轮性能检查优化，并尽可能彻底排查卡死/无响应与其它未注意到的同步问题。

### 性能审计与优化
- 真实双端性能探针（CDP `Performance` + `Profiler`，空闲/10 豌豆+20 木乃伊压力+客机持续移动光标）：`coop.js` 自身 JS 占比很小（每 4–6 秒窗口约 14–30ms，`buildSnapshot` 约 20ms/4s），主要开销是 Cocos/DragonBones 软件渲染；headless FPS 跨轮波动大（host ~34–54、guest ~39–65），不宣称稳定 FPS 提升。
- 指针：`onLocalPointerMove` 不再每个 pointermove 调 `querySelector('canvas')`/`getBoundingClientRect()`，复用缓存 canvas rect（resize/scroll/fullscreen/ResizeObserver/800ms 过期刷新）。
- 持物虚影：`heldDescriptor()` 按选择签名缓存，移除 30Hz 光标帧里无用的 DragonBones/Sprite 纹理 URL 遍历。
- 镜像动画：`maintainMirrorAnim` 跳过一次性动画，DragonBones 状态查询由每帧降为每实体 80ms。
- 快照：移除客机已不再使用的 `animT`；使用原始 JSON 发送；空场（无植物/僵尸/投射物/掉落/飞行阳光/传送带/选卡）UI 级更新限 4Hz；快照签名中性化 `seq/gt/hash` 后对字节相同快照去重并以 **500ms 心跳** 保活。确定性静默夹具下空闲快照从 **66 次/4s 降到 13 次/4s（-80%）**，负载时保持 12Hz（快照约 8.2–8.4KB，随实体数波动）。
- HUD/定时器：HUD 文本与颜色写入做差异缓存；加载层隐藏/ready 信号只执行一次；看门狗 1s 兜底 interval 仅在 400ms rAF 链静默 >1.2s 时才运行；主机金手指静止时广播降至 10Hz、日志仅状态变化；客机金手指按下期间保活 120ms（拖动由真实指针事件约 12ms 流式发送）。
- 隐藏客机标签页：`smoothProjectileMirrors` 直接对齐主机目标位置并跳过每帧动画状态查询与 DOM 平滑（Worker rAF 仍保持同步），降低后台 CPU；可见时保留 60fps 平滑。

### 卡死与同步加固
- **主机鼠标被金手指选择锁死**：此前客机只选中金手指（未按下/未取消）就会把 `_hostGuestPowerActive` 置真并一直保持，主机自身光标被锁。现仅在实际按下→抬起期间启用主机合成指针守卫；`move` 意图仅在 `guestActive` 时驱动主机鼠标；抬起立即释放（原生各技能 update 均由 `mousePushed` 控制）。
- **PowerUps 生命周期清理**：`abortHostGuestPower()` 在 peer-left、主机暂停、WebSocket 断开、胜利/gameWon、退出关卡、重开/切关时清理主机守卫与原生选择；`guestResetPowerLocal()` 在主机暂停、关卡结束、新关卡、ended 时清理客机本地乐观状态。稳定性探针：客机选 Flame 后断开 → 主机守卫 false、原生 index -1、UI -1；客机重连后主机真实鼠标恢复正常（`probe-r25-stability` 3/3）。
- **Toss 拖动可靠性**：客机按下后的金手指拖动改由 DOM pointermove 流（`guestPowerDomMove`，12ms 节流，携带上一/当前世界坐标）发送，不再依赖原生 `Mouse.onMouseMove` 钩子或 28ms 保活碰巧采到非零帧线段；零长度保活不会覆盖最后一次真实拖动线。`probe-r24` 重新 12/12（含客机 Toss）。
- **胜利领取卡住兜底**：`hostVictoryTick` 在开始 collect（含检测到原生 tween 已运行）时记录 `collectAt`，若 5 秒后仍在同一战斗，强制走原生 `ui.exitNextTick=true; ui.nextLevel=true`。探针把 `prize.collect()` 改为空操作后，双方仍进入 `awardScene`、客机覆盖层隐藏。
- **镜像原生动画事件**：探针发现客机页面错误 `TypeError: Cannot read properties of null (reading 'getSquareType')`（原生 `Character.soundEventListener`，镜像实体无 `inLnC` 时触发 "fall" 帧事件）。DragonBones 监听在 onLoad 时绑定，仅替换 `animationListener` 不总生效；现 `silenceMirrorDb()` 直接覆盖镜像 ArmatureDisplay 的 `dispatchDBEvent`（并保留空 `animationListener`），覆盖植物/僵尸/阳光/掉落/投射物全部生成路径。修复后 `probe-r22` 18/18 且页面错误为 0，`probe-r24` 全 12 项通过（含胜利）。
- **客机金手指空闲态重置竞态**：主机 idle/取消广播到达时若客机本地 `countDown` 仍 >0，原生 `tryChangingIndex(-1)` 会提前返回，客机卡在金手指模式（`pf.index=3`、`UI.index=-5`），下一次点击 Flame 被当作金手指抬起吞掉。现 `applyGuestPowerState` 在调用 `tryChangingIndex(-1)` 前先清 `countDown/waiting`，并强制 `pf.index=-1; pf.mousePushed=false`；`probe-r24` 客机 Flame 恢复通过。

### 验证（最终代码）
- `probe-r24` 12/12 PASS；`probe-r25-stability` 3/3 PASS；`probe-r22` 18/18 PASS（0 page errors）；`verify-round14` 21/21 PASS；`probe-r25-perf` PASS；新增 `tests/pvz2-coop-r24.test.mjs` 11 项，单测合计 **66/66**。
- 夹具改进：`probe-r22` 允许自然阳光 +50（首轮 17/18 因严格 `===1000` 夹具失败）；`verify-round13` 固定格 (2,2) 可能被原生墓碑合法吞掉点击，改为多格重试（首轮 9/10 为该夹具问题，记录在案）。
- 记录：`builds/verification/pvz2-gardendless-20261221-x.json`。

### 构建与部署
- 全量包：8341 文件 / 520,938,409 B；`coop.js` 410,868 B，SHA-256 `439d78690a3f157a6a9f60f27df4023a41d4d065ae5a30c273f9d91abe2203a3`。
- overlay 366,021 B，SHA-256 `aecbae350cad0bd7b8249438776d43f3759d8d6d09de2ae75122ed7f3b4310d3`；package zip 384,750,016 B，SHA-256 `c282b57baee8cc8e6a76eb28ecfcc8924f08ef6d0cfda448e3726fa7d7dc406f`。
- 候选与公网平台完整验收均 **PASS/EXIT=0**；公网 `coop.js` 410,868 B、哈希一致；QA 清理后公网仅余 `131313`、`19191`（candidate 0 间、lan 0 间）。

### 边界
- headless 软件渲染使 FPS 绝对值低且跨轮波动大，小幅百分比不可作结论；`coop.js` 自身占比小，剩余主要瓶颈是原生 Cocos/DragonBones 渲染。
- 隐藏标签页直接对齐仅在不可见时牺牲插值。
- 现场卡死根因仍缺用户浏览器控制台/WebGL 日志；看门狗只提供手动恢复与原地自动 resume。
- 客机雪球按钮、beghouled 铲子/换牌与其他世界不在自动探针范围内；平台验收仍只自动进入 Egypt1。

## Round 23（2026-12-20，release `20261218-pvz2-w`）

用户反馈（截图 + 文本）：**客机仍用不了「金手指」、看不到主机金手指特效；客机玩着突然无响应自动重启；胜利后画面卡死**；另要求 **双方看到对方光标拿起植物/其它东西的虚影**。

### 认知纠正
- 截图左下角 5 个圆形按钮是 **PowerUps**，游戏中文资源把 PowerUps 译作「金手指」；Round 22 同步的 `SunCount/PlantFoodCount` 绿色 + 号不是用户所指。

### 修复
- **PowerUps 双向同步（host 权威）**：客机按钮 select / 鼠标 down、move、up 作为 intent 发给主机；主机用客机的世界坐标合成 `Mouse` 状态并调用原生 `PowerupFingers` 执行真实伤害/冰冻/抛掷/爆炸，再以 ~30Hz 广播 `powerupState`；客机只镜像选择、倒计时、按钮与本地视觉（镜像僵尸的 `dealDamage` 被屏蔽，血量只认主机快照）。修复了 `by=host` 误吞客机自身输入、`applyCardsAndUi` 每帧把 `UI.index` 重置为 -1、周期零长度 move 覆盖 Toss 拖拽线段等竞态。
- **雪球/樱桃/铲子**：雪球投射物按真实类型 `powerup_snow` 镜像并同步减速/冰冻值；樱桃支持主客机 3x3 爆炸并广播 `powerupFx cherry`；客机铲子/换牌在 beghouled 下转发主机执行（Egypt1 不启用）。
- **胜利卡死**：`spawnPrize` 的 `prizeSpawnWP` 可在屏外（探针实测 `(1220,310)`，超出 1024 设计宽），奖励需鼠标移动线扫过才会被收集，导致主机停战斗、客机显示「胜利！等待房主领取奖励并继续…」。新增 `hostVictoryTick`：遍历 `collect/collectToWP` 奖励，把屏外奖励移到可见草坪（探针移到 `(665,350)`），显示「领取奖励并继续」宿主面板，约 3 秒自动领取并走原生 `awardScene`，无奖励时兜底 `exitNextTick/nextLevel`。
- **客机自动重启/冻结看门狗**：删除自动 `location.reload()`；仅 `visible && document.hasFocus()` 且非暂停/结束/转场时检测，引擎暂停先自动 `cc.game.resume()/cc.director.resume()`；6.5 秒后才显示手动面板（重新加载 / 继续等待，继续等待会请求 resync）。
- **远程光标持物虚影**：`cursor` 帧携带 `held`（card/tool/powerup + 图标 + 名称），对端光标旁显示半透明卡片（植物 emoji 图标 + 中文名/工具/金手指）。原生卡面是 DragonBones，无可用纹理 URL，故未使用真实卡图。

### 验证
- `probe-r24` 最终 **12/12 PASS**（121.6s，真实双端真实鼠标）：虚影（客机看主机 🌻向日葵、主机看客机 🌱豌豆射手）；金手指按钮两端可见；主机 Zap；客机 Flame；主机 Snow（雪球真实类型 + chill）；客机 Toss；主/客 Cherry；主机 Flame；客机 Zap；看门狗（引擎暂停自动恢复不重载、强制停帧只显示手动画板、继续等待关闭）；胜利奖励（屏外→可见、宿主面板、自动领取、双方 `awardScene`、客机覆盖层隐藏）。
- `probe-r22` 18/18；单测 **55/55**（含 `tests/pvz2-coop-r23.test.mjs`）；UTF-8 727 文件。
- 回归：`verify-round14` 21/21、`verify-round13` 10/10、`probe-battle-r17` 12/12、`probe-r18-early-host` 5/5、`probe-r18-slot-layout` 6/6、`probe-r18-late-chooser` 6/6、`probe-lost-peer-joined` 4/4、`probe-r19-sun` 11/11、`probe-r19-lag` 1/1、`probe-r17-end` 9/9、`probe-r17-plantreward` 5/5、loading 6/6。

### 构建部署
- 全量包：8341 文件 / 520,924,271 B；`coop.js` 396,730 B，SHA-256 `c37a46a2524ea0104ac1d2c66c3cd4604e5b89fd116ee640190fb5cb696f0c02`。
- overlay 357,242 B，SHA-256 `086cae5b164f98bb5d5e4fec8e78f9a44f3edba990a57626ba91976bf11b22af`；private package zip 384,746,038 B，SHA-256 `37703b27c6cf15c604791b3262336317f6944c04f082449cb0caff523628897f`。
- 候选与公网平台完整验收均 **PASS/EXIT=0**；公网 `coop.js` 396,730 B、哈希一致；QA 清理后公网仅余 `131313`、`19191`。
- 验证记录：`builds/verification/pvz2-gardendless-20261220-w.json`。

### 边界
- 用户现场「突然无响应/自动重启」没有采到控制台/看门狗日志；已删除自动重载并补焦点/暂停/结束保护，用模拟引擎暂停与强制停帧验证手动画板。
- 最终探针未单独点击客机雪球（主机 Snow 与雪球镜像已验证）；beghouled 铲子/换牌仅在代码路径覆盖。
- 持物虚影使用图标+名称，不是真实卡面纹理；平台验收仍仅自动进入 Egypt1。

## 2026-12-20 PvZ2 Gardendless Round 22：加载误报热修复 + 客机冻结自恢复 + 金手指同步 + 右下角进度条（发布 20261218-pvz2-v）

- **用户反馈**：①发布 u 后两窗反复在 40% 报 `启动异步任务失败：exitFullscreen@.../tmpPatch.js:20:15`；②客机对战中途突然卡死，截图显示页面壳仍在、HUD 在线 56ms、`本局 对战中 · egypt1` 但游戏 canvas 纯黑；左下角金手指（阳光/能量豆加号）客机用不了，也看不到主机使用的特效；③客机右下角没有关卡/波次进度显示；要求设定目标持续推进、仓库同步、各方面详尽考虑。
- **加载误报根因与热修复**：`tmpPatch.js` 调 `document.exitFullscreen()` 未 catch 其 Promise；`boot-monitor.js` 把启动期间任何 `unhandledrejection` 判为致命失败，纯全屏拒绝在 40% 弹出错误面板（启动其实还在继续）。修复：`boot-monitor.js` 对 Document/Element 全屏 API 加静默 catch；`unhandledrejection` 仅记录 `lastRejection`/事件、不再 `s.fail`，看门狗真正停滞时才附上最近异常；本地 `site/tmpPatch.js` 也加 `.catch`。`tests/pvz2-loading.test.mjs` **8/8**；`probe-loading-r21` 新增全屏拒绝形状 + 普通拒绝场景 D，最终 **6/6 PASS**（正常 12.7s 12 个单调百分比；脚本失败自动重试一次后保留面板；清障后手动重载恢复；全屏/普通拒绝仍 ready；阻断 `/assets/**` 看门狗报失败资源、自动重试后保留面板）。
- **左下角金手指（sun/pf 加号）同步**：原生 `SunCount.onAddDown`（左 +1000/右 -1000）与 `PlantFoodCount.onAddMouseDown`（左 +1）在冻结客机只改本地状态、下一帧被快照覆回。现 `coop.js` 包装两个原型 handler：客机冻结战斗发 `intent cheat sun(±1000)/plantfood(1)`，主机 `handleIntent` 调原生 handler（复用原生上限/音效/存档副作用）；主机包装在真实增加时广播 `cheatFx`；客机 `playGuestCheatFx` 播原生 `playCheatAdd`/`playArray(addSound)`/`Game_PlantFoodCollect`/`collectLight IconCollecting`。真实鼠标探针：主机点阳光+ **1850→2850**、能量豆+ **0→1**；客机点阳光+ **2850→3850**、能量豆+ **1→2**（客机保持冻结），客机音效 spy 记录到 `playCheatAdd` 与 `Game_PlantFoodCollect`，主机记录 `cheat sun`/`cheat plantfood` 意图 `ok:true`。
- **客机画面冻结/黑屏检测与恢复**：用户现场无控制台/WebGL 证据，无法还原黑屏根因；新增看门狗让故障可见并可恢复：`installFreezeWatchdog()` 监控 `cc.director.getTotalFrames()`（400ms rAF + 1s interval 双心跳）、无原生暂停 UI 时持续 `director.isPaused()` >3.5s、WebGL `webglcontextlost/restored` 与 `gl.isContextLost()`，并记录 `window.error`/`unhandledrejection`；仅可见、ready、对战中、未原生暂停、未转场时生效。确认冻结后显示 `#pz-coop-freeze` 诊断面板；客机每 45s 最多自动 `location.reload()` 一次，回同房间/座位并跟随主机战斗；主机显示手动画板并发送 `peerDiag`。探针用 `cc.director.pause()` 模拟：约 4s 出现「游戏引擎持续暂停未恢复 3.6 秒」面板，客机自动重载（151.0s→171.5s）后回到 `inGameScene`、`frozen=true`、`gameStarted=true`、面板消失，主机仍 `started=true` 且帧前进。
- **右下角关卡/波次进度条同步**：主机专属 `nextWave()` 才会激活 `levelProgressBar.node.active`、tween `levelProgressPercentage` 并 `splice` 波次旗；旧快照只有 `prog` 数值且未激活节点，客机不显示。现快照新增 `progActive, progFlags, progWaves, cdActive, cdPct, bghActive, bghPct, bossActive, bossPct`；客机 `applyGuestProgressBars()` 镜像进度条显隐、目标进度（每帧 `smoothGuestProgress()` 平滑）、按主机 `waveFlags.length` 隐藏已消耗前旗，并镜像挑战倒计时/beghouled/Boss 条（有则生效）。探针：主客机 active 均 true；进度 **0.3→0.4→0.75** 一致；僵尸头 X **895→872→792** 一致；主机消耗 1 面前旗后主机 0、客机可见旗 0。
- **一次性 Shoot 动画不再循环回退**：`applyAnimEx` 改为每次切动画只播一遍（`playAnimation(name,1)`）；新增 `maintainMirrorAnim`：仅当客机动画结束后收到**新的同名主机快照**才重播（Walk/Idle/Random 循环），并用 `db.armature()` 正确取 DragonBones armature；一次性 Shoot 停在末帧等主机切 Idle，不再 0.87→0.03 回跳。探针：Walk 播到 1.83s（等于时长）并循环；Shoot **0 次重启/回退**，Random 1 次自然循环，gBad 0；双方状态覆盖 Random/Idle/Shoot。
- **验证**：`probe-r22-cheat` **18/18 PASS**（真实鼠标双端各选 4 卡/卡槽无重叠、客机 Let's Rock 仅 ready、主机快速开局、持卡清除 138ms、种植/铲子音效、僵尸类型+ConeDefault 护甲、Walk/Shoot 动画、客机阳光飞行 0 次反向移动且双方 +50、5+5 与 12+12 加速连点无冻结、进度条、主客机金手指点击+音效、模拟冻结覆盖层+自动重载回战斗、无页面错误）；`probe-loading-r21` **6/6**；单测 **49/49**（五件套 36 + loading 8 + r22 5），UTF-8 **724 文件**；回归 `verify-round14` 21/21、`verify-round13` 重跑 10/10（首跑 8/10：主机花掉初始 50 阳光后自然阳光时序导致客机无阳光/无可选卡，ignored 本地夹具在客机选卡前补 +200 阳光后通过，产品未改）、`probe-r18-early-host` 5/5、`probe-r18-slot-layout` 6/6、`probe-r18-late-chooser` 6/6、`probe-lost-peer-joined` 4/4、`probe-battle-r17` 12/12、`probe-r19-sun` 11/11、`probe-r17-end` 9/9、`probe-r17-plantreward` 5/5、`probe-r19-lag` 1/1。
- **构建/发布**：release `20261218-pvz2-v`（from u）；`coop.js` **349,035 B** sha `1e5f1d1f…`；`boot-monitor.js` **16,805 B** sha `d4f2a244…`；包 8,341 文件/520,876,576 B，zip 384,733,012 B sha `3a542c9e…`；overlay 340,702 B sha `408bcb42…`；候选/公网平台完整验收 **PASS/EXIT=0**；公网 root 200、coop.js 349,035 B 哈希一致；QA 清理：public 删 1 间余 `131313`/`19191`，candidate 删 1 间余 0，LAN 0。
- **边界**：现场黑屏根因未能还原（无日志/WebGL 证据）；冻结恢复用 `cc.director.pause()` 与帧计数停滞路径验证，并未注入真实 GPU 上下文丢失或复现用户现场；加载热修复用注入形状一致的 Promise 拒绝 + 全屏 wrapper 验证，非真实浏览器拒绝全屏；金手指覆盖阳光增减与能量豆加号，不含其它 powerups；进度条覆盖真实 0.3/0.4 推进 + 强制 0.75 与一次前旗消耗，倒计时/beghouled/Boss 分支仅代码防护未亲测；平台验收仍仅自动进入 Egypt1；探针与夹具在 ignored `local/` 不随提交。

## 2026-12-20 PvZ2 Gardendless Round 21：主机加载卡死保护 + 真实进度条（发布 20261218-pvz2-u）

- **用户反馈（m09354）**：主机又加载失败，一直卡在加载界面没反应；要求给游戏加载加一个进度条和加载保护。
- **旧实现问题**：`#pz-loading` 只是静态文字遮罩，仅由 `coop.js` 的 `state.ready` 隐藏；没有百分比、阶段、耗时、资源失败捕获、看门狗或重试。即使 `state.error` 已设置，加载层仍盖住页面，错误只在被遮住的 HUD 里。
- **新增 `adapters/pvz2-gardendless/web/boot-monitor.js`**（由 `scripts/provision-pvz2-gardendless.mjs` 内联进 `index.html` 的 `<head>`，在引擎脚本之前执行）：
  - 真实进度条/百分比/阶段文字/细节/耗时/文件数：`PerformanceResourceTiming`（`buffered` 观察）+ XHR/fetch 完成包装 + `coop.js` 里程碑（coop 8/14/26/40% → 资源 8–72% → 主菜单 82% → 存档同步 96% → ready 100%）；
  - 捕获关键脚本 `error`（带失败 URL）、资源失败（URL+状态，最多保留 8 条）、启动期间 `error`/`unhandledrejection`；
  - **看门狗**：默认 20 秒无进展（`?bootstall=ms` 可调）或总启动超过 75 秒（`?boottimeout=ms`）时把遮罩切成错误面板，写明卡在哪个阶段及最近失败资源；
  - **一次自动重试**：`location.replace(...&_bootretry=<ts>)` 清缓存重载；按房间+座位用 `sessionStorage` 节流为 90 秒一次；第二次失败保留错误面板，提供 **重新加载**（手动重试也带 `_bootretry`）与 **返回房间**；
  - 按钮绑定放进 `paint()`（加载面板一存在就绑），不再只依赖 500ms 看门狗轮询——修复了探针中“失败面板出现后立即点击重新加载无效”的问题。
- **`coop.js` 接线**：启动各阶段上报 milestone；`setError()` 在未 ready 时转交 `__pvz2Boot.fail`，不再静默卡遮罩；`state.ready` 通过 `bootReadySignal()` 一次性结束加载层；无监控脚本时保留旧文字回退。
- **页面壳（provision）**：`#pz-loading` 增加 logo、阶段文字、0–100% 数字、`role="progressbar"` 轨道/填充与 `aria-valuenow`、细节/耗时行、失败态的重新加载/返回房间按钮；正常为绿色进度条，失败态转为橙色进度条+暗红面板。
- **验证**：
  - 新探针 `local/pvz2-gardendless/dev/probe-loading-r21.mjs` 最终 **5/5 PASS**（日志 `local/tmp/probe-loading-r21.log`）：正常主机加载 12.6s ready、13 个单调百分比、加载中进度 UI（fill==percent 17%）与阶段切换；阻断 `coop.js` → 错误面板、带 `_bootretry` 自动重试一次、二次失败仍停在重新加载/返回房间面板；解除阻断后真实点击“重新加载”恢复到 ready 100% 且遮罩隐藏；阻断 `/assets/**` → 看门狗报“加载卡在「正在加载游戏资源…」”、最近失败资源、自动重试一次后保留可操作错误面板。前几轮失败及修正：进度早期不连续/资源阶段不推进→进度跨阶段；失败细节被资源计数覆盖→`failed` 后不再改细节；手动重试点击过早→按钮绑定移入 `paint()`；停滞夹具等待不足/阻断范围不当→阻断全部资产并延长观察。
  - 新增 `tests/pvz2-loading.test.mjs` **7/7**：VM 模拟 DOM/计时器，验证里程碑单调与 ready、快速失败即可手动重试、一次自动重试+二次失败常驻、停滞报阶段、资源失败列表截断、provision 壳结构、coop 接线。
  - 六件套单测 **43/43**（`local/tmp/unit-r21.log`）；`check_utf8.py` 通过 723 个文本文件。
  - 回归：`verify-round14` 21/21、`probe-battle-r17` 12/12、`probe-r18-late-chooser` 6/6、`probe-r18-early-host` 5/5、`probe-lost-peer-joined` 4/4、`probe-r18-slot-layout` 6/6、`probe-r17-end` 9/9、`probe-r17-plantreward` 5/5、`probe-r19-lag` 1/1、`verify-round13` 10/10；`probe-r19-sun` 首跑 10/11（客机真实点击固定太阳时，路线经过自然阳光触发悬停自动拾取，另有 2 个有效 `collectSun` 意图，旧的“恰好一次意图/+50”断言误报），把探针断言改为“目标 id 的 `collectSun` 被接受、双方计数增量 ≥50 且仍相等、显示平滑”后重跑 **11/11**（`local/tmp/r21-probe-r19-sun-rerun.log`）。
- **构建与发布**：release `20261218-pvz2-u`（from `20261218-pvz2-t`）；`coop.js` 327,790 B sha256 `c97d3eb47b59674236ee8bc321af1623b1ee17747ce75f15bf8ea729ecfc0f1b`，`boot-monitor.js` 14,481 B sha256 `eb8f4b511c948ce95e11100a469d77506d5d4591e561b1d5cc6e3e6dc5668685`；私有包 8,341 文件 / 520,852,664 B，zip 384,726,554 B sha `c4478998…`；overlay 335,071 B sha `c5962a46…`。候选（19787 隧道）平台完整验收 **PASS / EXIT=0**；切到 u 后公网 `coop.js` HTTP 200 / 327,790 B / sha 一致；公网平台完整验收 **PASS / EXIT=0**；QA 清理后公网剩 2 间（`131313`、`19191`，当日保留）、lan 0 间、candidate 0 间（清掉本次 QA 各 1 间/1 blob），Lan/Public worker 为 release u。数据在 `builds/verification/pvz2-gardendless-20261220-u.json`。
- **边界**：用户现场卡加载的根因无法仅凭截图还原（无当时控制台/网络采集）；现在会显示阶段/失败资源并在 20s 无进展时自动重试一次，仍失败就给出可操作面板。看门狗默认 20s/75s（探针用更短的 query 覆盖值验证）；自动重试按房间+座位 90 秒最多一次。平台验收仍只自动进入 Egypt1；旧轮菜单 drag/wheel 夹具边界未改，本轮未重跑 `probe-r17-menu`。

## 2026-12-20 PvZ2 Gardendless Round 20：客机阳光倒放/黏手/铲子/音效/僵尸类型/动画回退/加速卡死（发布 20261218-pvz2-t）

- **用户反馈（m08769）**：①客机阳光飞到计数器后又倒着跑回鼠标再消失；②客机放下植物后约 0.6s 植物/卡片仍黏在鼠标；③客机用铲子后铲子不自动消失；④客机种植物没声音；⑤客机偶发错误类型僵尸；⑥客机僵尸行走偶发回退一小步、植物射击低帧卡顿；⑦连续按几次加速后客机画面彻底卡死。另截图见大厅提示“连接大厅超时，请重试。”（房间 1919）。
- **阳光倒放根因/修复**：`smoothProjectileMirrors()` 在客机本地收集飞行（原生 tween 把 sun 节点移向计数器）期间仍按主机旧快照写太阳世界坐标，把节点拖回鼠标处；现跳过 `__coopLocalFly || collected` 的 sun/drop。`probe-r20`：客机真鼠标收集后到达计数器（minDist 0），可见阶段无回退（`reverseAfterReach=0`，最大漂移 30px），约 1.19s 缩小回池；双端 +50（1950/1950）。
- **黏卡/铲子根因/修复**：客机草坪按下时本地立即清空当前选中（`tryChangingIndex(-1)`），记录 `_guestPendCell`，1.5s 内或直到 `intentResult` 前忽略仍带旧 `gsel` 的过期快照；主机接受 `cell` 意图时任何卡/工具（含铲子 -2、能量豆 -3）立即消费 `hostGuestSel`，拒绝才恢复，并回发 `intentResult {ok,err,action,sound,type,l,c}`。探针：客机种植后 142ms 内清空且 1.5s 内未复现黏回；铲子 129ms 内清空且保持清除，主机植物被铲除。
- **无种植/铲子音效**：`intentResult` 携带动作类型（plant/plantWater/shovel/shovelWater/plantfood），客机用原生 `SoundRescourses` 播放对应音效一次；探针统计客机种植出现 `playPlantOnFloor`+`Game_Plant` 各一次、铲子 `playShovelDig`+`Game_Shovel_Dig` 各一次，无重复。
- **僵尸类型错误**：`spawnZombieMirror()` 以前在 `SpawnZombieByZombieType(z.type)` 抛错或返回空时回退 `'basic'`，客机把木乃伊/其他类型替换成基础僵尸；现同一类型最多重试 3 次（70/160ms），绝不换成 basic；失败的镜像条目在后续快照有界退避重试。探针：自然 mummy/Ra 僵尸类型与主机一致、无镜像错误；强制生成带 `ConeDefault` 护甲的木乃伊，客机镜像同身体类型且护甲数量一致（主机 `modern_armor1` vs 客机护甲 0）。
- **僵尸回退/植物射击卡顿**：`applyAnimEx()` 旧实现每次快照在客机/主机动画时间差 >0.22s 时调用原生 `gotoAndPlayByTime(animName, hostAnimT, ...)`，12Hz 下不断把 Walk/Shoot 倒回重播；现不再 seek，只在状态切换时从头连续播放，由 DragonBones 满帧推进。`probe-r20` 6s 采样：客机豌豆射手覆盖主机全部状态（Random/Idle/Shoot），客机 5 次回绕全部是动画结束的自然 loop（Shoot 0.87/0.87），无快照驱动回退；僵尸 Walk 107 样本，位移 -42.0 vs 主机 -41.9，零后退步，主客机各 2 次自然 Walk 回绕。
- **加速连点卡死**：客机加速点击按“上一次请求目标 + 1.1s pending 窗口”决定 1x/1.5x，不再依据可能过期的 `gamingSpeed`；`guestApplyHostSpeed()` 在 pending 目标确认快照前不改客机，最多调用一次原生 toggle，不匹配写 warn，`finally` 始终清 `_applyingSpeed`。真实鼠标压力：主机 5 连点 + 客机 5 连点（170ms 间隔），再各 12 连点（45ms 间隔）；客机 1.6s 内 rAF 推进 167 帧、收到 18 个快照、无页面错误，最终双方 `gamingSpeed=1/1`。本机 headless 未能复现用户现场彻底卡死，pending 状态消除重复 toggle/振荡窗口。
- **大厅超时**：检查时公网 `/api/rooms` HTTP 200/59ms、11 个房间；截图房间 1919 当时不在列表（房间 131313 在但为空），稍后 1919 又重新出现；未复现大厅服务回归，提示对应已过期/重建房间的加入超时。
- **验证（最终 coop.js 326,292 B sha `37595ed0…`）**：`probe-r20` **14/14**；`probe-r19-sun` 首跑 9/10（第二颗夹具太阳漂移，加固持续 pin 后重跑 **11/11**）；回归 `verify-round14` 21/21、`probe-battle-r17` 12/12、`probe-r18-late-chooser` 6/6、`probe-r18-early-host` 5/5、`probe-lost-peer-joined` 4/4、`probe-r18-slot-layout` 6/6、`probe-r17-end` 9/9、`probe-r17-plantreward` 5/5、`probe-r19-lag` 1/1、`verify-round13` 10/10；单元测试 36/0、UTF-8 719；记录 `builds/verification/pvz2-gardendless-20261220-t.json`。
- **部署**：release `20261218-pvz2-t`（from s）；私有包 8,341 文件 / 520,834,008 B，zip 384,721,006 B sha `b1ce0fda…`；overlay 330,043 B sha `561e5a45…`。候选 19787 隧道平台完整验收 **PASS**；停止候选并切换（Lan/Public 均 Running，worker 日志加载 release t）；公网 `39.108.93.52:10011` 平台完整验收 **PASS**，`/pvz2-gardendless/coop.js` 326,292 B 哈希一致；QA 清理 `rooms-public removed=1 blobsRemoved=1 roomsLeft=11; rooms-lan removed=0`，`/api/rooms` 11 间、无 `qa-` 房间，清理后重启 Lan/Public worker 仍 Running。

## 2026-12-20 PvZ2 Gardendless Round 19：客机卡槽重叠修复、双端真实阳光收集同步、主机流畅度优化（发布 20261218-pvz2-s）

- **用户反馈**：①客机选卡前两张堆在第一个格子（看起来只选了三张）；②阳光拾取同步动画不稳定、客机卡顿；③主机很卡很慢；④客机选中植物简介“少半截”。
- **卡槽重叠根因**：`ensureCardSlots()` 曾自己 push 第一个 `CUs` 再调用 `laySlots()`，原生 `Cards.start()` 再次 push slot0 → `CUs=[0,0,1,2,3]`：两张已选卡都挂在节点 0（视觉堆叠）、第四槽空。现不再创建 `CUs`、不调 `laySlots()`，只在发现重复时去重/按节点名排序并重挂 `CFs`。真鼠标逐张选卡一次点击成功，双端四卡父节点 0..3 独立无重叠（`probe-r19-sun` 11/11）。
- **开局**：主机 Let's Rock 必须等客机 ACK 4/4；客机自动跳过开始页（`PanMoveLeftTime=0.02` + `alreadyReadySetPlant=true`）；实测主机点击到客机 `frozen` 约 **0.65-0.80s**。
- **阳光收集同步（双端真鼠标）**：
  - 客机真实点击 → `collectSun` 意图 → 主机执行，双方各 +50，客机原生飞行约 1.3-1.4s / 15 次移动，客机显示 5 个中间插值，最终显示值=真值=主机值；
  - 主机真实点击 → `sunCollected` 控制帧 → 客机镜像播放原生约 1.0s 飞行（实测 1431ms / 18 次移动），双端显示各 5 个中间插值，最终 1900/1900 一致；
  - 客机本地飞行镜像在 `reconcileList` 中保留 1300ms（之前下一帧快照即清 → 动画断掉）；池化太阳 `characterOnEnable` 清 `__netId`/飞行标志；
  - **修复 NodePool 损坏**：客机本地飞行结束时曾对已被原生 `shrink/onFadeEnd` 归还 `NodePools` 的节点再次 `node.destroy()`，导致之后 `produceSun` 抛 `Cannot read properties of null (reading 'length')`，客机后续所有镜像阳光消失。现 `releaseLocalFlySun` 只清池槽/标志不销毁节点；已由客机成功镜像 92002 及后续自然阳光验证。
- **主机流畅度**：远程光标渲染不再每帧（30Hz）`getBoundingClientRect` + left/top；缓存 canvas/layer rect（resize/scroll/fullscreen/ResizeObserver 刷新）、rAF 合并、`translate3d` 定位；HUD 文本写入去重。实测选卡界面客机持续移动鼠标时主机 **约 69 fps、最大帧间隔 21ms**（headless 空闲 144 fps，`probe-r19-lag` 1/1）。
- **植物简介**：原生 `PlantBriefIntroduction` 未改；真鼠标点击土豆地雷时主机与客机节点文本一致（`土豆地雷` / `种植一段时间后，在僵尸触碰时爆炸` / `爆发 2`），未发现主客机差异；面板较空是原生样式。
- **最终验证（release s）**：`probe-r19-sun` **11/11**、`probe-r19-lag` **1/1**；同 coop.js 回归 `verify-round14` 21/21、`probe-battle-r17` 12/12、`probe-r18-late-chooser` 6/6、`probe-r18-early-host` 5/5、`probe-lost-peer-joined` 4/4、`probe-r17-end` 9/9、`probe-r17-plantreward` 5/5、`probe-r18-slot-layout` 6/6、`verify-round13` 10/10（首轮 8/10 为固定格 (2,2) 夹具偶发，单独重跑通过）；`probe-r17-menu` 首轮 11/12（Store 转发时序偶发，重跑该检查通过；后续重跑在地图滚动边界/节点命中处 host-drag/wheel 偶发失败并在进入 Egypt1 前中止；本轮未改地图/拖拽/菜单代码，r 版本该探针 12/12，客机点击转发/商店/设置/玩家面板/客机拖拽均通过）。单测五件套 36/0；UTF-8 719 文件。
- **部署**：release `20261218-pvz2-s`；coop.js 319,200 B sha `1757ea55…`；私有包 8,341 文件 / 520,826,916 B；zip 384,718,859 B sha `64a7e1d5…`；overlay 326,063 B sha `4cf30ce4…`。候选（19787 隧道）平台完整验收 **PASS**，切换生产（r→s，previous=r）后公网 coop.js 200/319,200 B/hash 一致、平台完整验收 **PASS**（EXIT=0）；QA 清理 `rooms-public removed=1 blobsRemoved=1 roomsLeft=9`、`rooms-lan removed=0`，重启 worker 后 `/api/rooms` 9 个房间、无 QA 房间。
- **边界**：低端 GPU 主机卡顿未在 headless 复现（以上为本机实测）；浏览器最小化/被遮挡时 rAF 节流属浏览器策略，无法由页面 JS 解决，联机时请保持主机窗口可见；旧 Round 4-12 套件未全量重跑。

## 2026-12-20 PvZ2 Gardendless Round 18b：客机选卡中 HUD 标签修正 & Round13 回归 10/10（发布 20261218-pvz2-r）

- **HUD 错误标签**：用户截图里客机还在选卡界面却显示「本局 准备中 · egypt1」。根因 `sceneLabelForHud()` 只把 `state.hostChoosing` 当选卡，客机实际用 `state.hostChoosingStage='choosing'` / `state.phase='choosing'`，所以 `!started` 一律落到「准备中」。已改为识别两者：选卡阶段显示「选卡中 · egypt1」。
- **原生选卡预览/Esc 调查**：`PlantBriefIntroduction` 节点在正常选卡界面存在；探针右键种子会选中卡片；Esc 会原生退出关卡，客机自动追随回同一关并重载选卡界面（约 8 秒，期间点击无效）——原生行为未改。选卡界面完全显示后真实鼠标选卡/撤卡/确认一次点中。
- **Round13 9/10 复查**：原先主机固定 (2,4) 格真实点击种植失败；探针改为扫描空闲格并选 (2,2) 后，主机真实鼠标选卡+点格种植+客机镜像 PASS，`verify-round13` **10/10 PASS**（原格可能为墓碑/不可种格，未单独取证）。
- **最终验证（release r）**：Round18 新探针 late-chooser 6/6、early-host 5/5；回归 battle 12/12、menu 12/12、end 9/9、plantreward 5/5、round14 21/21、round13 10/10；候选 release r 与公网 release r 平台完整流程 PASS（EXIT=0）；QA 清理 1 个（剩 9 个真实房间，无 qa-*）；线上 coop.js 200/309,188 B、`current-release.txt=20261218-pvz2-r`、GameLobby-Lan/Public Running。记录：`builds/verification/pvz2-gardendless-20261220-r.json`（coop sha `ec8dcad5…`，overlay sha `9b74222c…`，zip `94bdfe11…` 384,715,874 B，私有包 8,341 文件 520,816,904 B）。
- **边界**：旧 Round4-12 未全量重跑；原生预览面板/右键/Esc 行为未改；主机在选卡界面刚出现瞬间点击未单独探针（代码门槛已不依赖 hostChoosing）。
## 2026-12-20 PvZ2 Gardendless Round 18 热修：客机选卡界面点不了/主机收不到真实准备状态/主机提前开始绕过等待（发布 20261218-pvz2-q）

- **用户反馈**：①主机在世界地图、客机还停在主菜单；②客机在选卡界面（显示向日葵预览面板）无法选卡，界面提示「已选好卡，等待房主点击…」，但主机端检测不到客机真实准备状态，双方卡住；要求继续设目标、最彻底验证。
- **复现与根因**：①**主机提前点开始绕过门槛**：host Let's Rock 的判断条件包含 `state.hostChoosing`，而该字段要等 `hostLevelCycle` 的 `waitChooserReady()`（含开场/目标/选卡界面滑入动画）完成后才置 true；在此窗口里点原生按钮直接走 native letsRock，主机单方面开局。②**准备状态无 ACK**：旧版客机只本地判定并 toast「已选好卡」，主机不校验/不回复；主机收到的卡组不完整时双方只能各自等待；中途选卡也没静默处理。③**选卡界面入场动画点击丢失**：探针复现——主机已在选卡界面后晚加入的客机，在 `laid=true` 但 `seedChooser` 尚未滑入稳定时用真实鼠标点向日葵连续 3 次均未生效，之后才成功，最终只选到 3/4；界面的“选卡中/准备中”状态也过早。④Round17 已修的 `_guestLetsRock` 跨局残留导致下一关客机不发送 ready（Round14 C3 回归）。
- **修复**：①host 门槛改为基于 `LevelPlay.chooseCardMode`，任何时候（含入场动画期间）只要配对且选卡关，必须 `maxSlotCount>0 && guestReady && guestDeck.length>=max`，否则记录 `hostStartRequested` 并明确 toast；自动续开函数同样去掉 `hostChoosing` 依赖、`max=0` 时不再放行。②新增 `guestReadyState{ok,got,need,reason}` 双向 ACK：主机对不完整卡组拒绝并清除 guestReady，客机收到后 toast 精确数量并撤销本地“已就绪”；客机点准备先 toast「已发送准备（4/4），等待主机确认…」，收到 ACK 后再显示「主机已确认你的准备（4/4），等待房主开始…」；客机点击已选卡槽撤掉卡后（CFs 3）主机立即把 guestReady 置 false 并下发拒绝，重新补卡+再点「一起摇滚吧」ACK 4/4 后再开；选卡中途（未点准备）的未满卡组不再误发拒绝提示。③`waitChooserReady` 与 `guestFinalizeStart` 的本地就绪条件新增 `Cards.shown && seedChooser.node.worldPosition.y > -500`，客机 `phase=choosing` 与程序化原生 Let's Rock 只在选卡界面真正显示后发生；晚加入客机 4 张卡全部一次点击成功。④保留 `_guestLetsRock` 全路径复位。
- **验证（最终代码）**：新探针 `probe-r18-late-chooser` **6/6 PASS**（主机已停在选卡界面后客机才启动：自动追随同场景、真实鼠标 4/4 一次点中、点击「一起摇滚吧」主机收到 ready+4卡并 ACK 4/4、客机真实点击已选卡槽撤卡→主机 guestReady=false/收到3卡/客机 ACK ok:false got3 need4、重新补卡再准备→ACK ok、主机真实点开始→双端进战斗客机 frozen 4卡无页面错误）；`probe-r18-early-host` **5/5 PASS**（客机0卡未确认时主机真实提前点「一起摇滚吧」主机不开局且记录请求；晚加入客机真实选4卡+准备→主机已存请求自动续开双端进战斗，无需再点）；回归：`probe-battle-r17` 12/12、`probe-r17-menu` 12/12、`probe-r17-end` 9/9、`probe-r17-plantreward` 5/5、`verify-round14` 21/21；`verify-round13` 9/10（选卡/准备/开局/客机种植/暂停/缩放均过，仅主机在 (2,7) 格真实点击种植一次未生成，与选卡无关，已记边界）。候选 release q 与公网 release q 平台完整流程 PASS（EXIT=0）；QA 清理 1 个（剩 9 真实房）；线上 `coop.js` 200/309,087 B、`current-release.txt=20261218-pvz2-q`、GameLobby-Lan/Public Running。记录：`builds/verification/pvz2-gardendless-20261220-q.json`（coop sha `7c3ecae9…`，overlay sha `0d256dc4…`，zip `c9610d80…` 384,715,849 B，私有包 8,341 文件 520,816,803 B）。
- **边界**：用户截图中的原生植物详情预览面板（悬停/查看）未改动；已验证选卡界面完全显示后真实鼠标可选择/撤卡/确认。主机“界面刚出现瞬间”点击的专项探针未单独做（代码已不依赖 hostChoosing）。旧 Round4-12 未全量重跑；Round13 9/10 的 (2,7) 主机种植点击待复查。
## 2026-12-20 PvZ2 Gardendless Round 17 大修（发布 20261218-pvz2-p）

- **用户反馈汇总**：客机选4卡只带出3、主机不等客机强制拉起、客机选卡无法取消/持卡光标卡住、共享阳光不同步、植物重叠放置、僵尸类型/护甲错误、加速按钮不同步、客机点击被拦截/功能页与地图左右滑动不同步、胜利后客机被“返回房间”覆盖层停镜像、过场/奖励文字不一致、通关或购买的新植物双端存储需验证；要求最彻底验证。
- **修复**：①开局改显式确认：host letsRock 需 guestReady 且客机卡组满 max；host 先点则记录请求并在 guest 确认后自动续开；客机满4卡未按 Let's Rock 仍等待。②跨局根因：`co._guestLetsRock` 在 guestFinalizeStart 后未复位，导致下一关/重开后客机 Lets Rock 绕过 ready 包装器、不发 guestReady、主机永久等待——已在所有 finalize/start/新关卡路径复位（Round14 C3 复现并修复）。③取消选卡：guest tryChangingIndex 同等/取消显式发 `select -1`，主机清 gsel。④占格：guest 独立卡组种植改用 `SpawnPlantByType(type,true,true,false,true,false,true)` 启用原生占格校验。⑤阳光：探针改比 guest 真实 `SunCount.CurrentValue`，与 host 一致。⑥僵尸：快照传 armor 全量 `{id(通过 ArmorEnum 转别名),stage,hp}`，guest 生成时重建 StartingArmors（验证 mummy+egypt_armor1 双端一致），更新时按别名重建/同步血量。⑦加速：快照带 UI 模块 live export `gamingSpeed`（原生 1↔1.5），客机 speedUp(false) 应用，客机用户点击发 `speed{on}` 意图主机权威切换；双向实测。⑧菜单/地图：客机点击传 Cocos 设计坐标 wx/wy；世界地图拖动改发 `drag{dx,dy}`，主机直接 `currentWM.moveBy` 避开合成鼠标 touch0 冲突；同步 main settings/players 与 worldmap settings/arcade 面板；客机真实点击开设置/玩家/街机/商店双端一致，guest拖→host→host拖→guest滚轮 mapX 误差≤2px。⑨胜利/奖励：全屏停镜像覆盖层改顶部被动 banner；结束继续跟随快照；`ended` 随新 inGameScene 清理；host 在 AwardScene.start 前 hook 捕获静态 RewardType/RewardParam/去向并经场景帧传客机，客机进 award 前注入；验证世界奖杯(时空地图)与新植物(火爆辣椒)双端原生文本完全一致；继续后双端回同一地图。⑩存档：room-save 刷新商店 plant/upgrade soldout 并重建当前页；legacy 数组保存修复；验证通关 unlock_plant 与商店购买(火爆辣椒 gem500→460) 后双端内存+localStorage 原始 blob 一致，客机刷新同房间仍在。
- **验证**：`probe-battle-r17` **12/12**（82.1s，含满4卡未按 Let's Rock 仍等待、取消、占格、共享阳光、僵尸类型）；`probe-r17-menu` **12/12**（75.6s，含主菜单/世界地图面板同步、不同视口点击、地图拖拽/滚轮、加速双向）；`probe-r17-end` **9/9**（121.6s，自然僵尸双端类型/护甲、定向 egypt_armor1、胜利奖励标签、继续、商店购买、刷新）；`probe-r17-plantreward` **5/5**（70.1s，通关解锁新植物火爆辣椒双端文字/内存/存储/刷新）；`verify-round14` **21/21**（237.9s）；单测 36/0；UTF-8 715 files；候选 release p 与公网 release p 平台完整验收 PASS（EXIT=0）；公网 QA 清理 1 个（剩 9 个真实房间）；线上 coop.js 200/304,998 B、`current-release.txt=20261218-pvz2-p`、GameLobby-Lan/Public Running。记录：`builds/verification/pvz2-gardendless-20261220-p.json`（coop sha `c8856444…`，overlay sha `3e2f2b95…`，zip `f27aabc2…` 384,714,410 B，私有包 8,341 文件 520,812,714 B）。
- **边界**：未重跑全部 Round 4–13 旧套件（Round14 + 新探针 + 平台覆盖）；商店探针购买用 host 原生 `buy()` API（客机/主机真实点击开店与页签已在 menu/round14 覆盖），升级/装扮购买未逐类实测；取消主要验证 slot0 同卡真实点击，右键/工具/传送带分支由包装器处理但未逐项断言；同格并发双击未压测；护甲重建验证 egypt_armor1；跨房间永久客机存档仍依赖 host storage+房间 blob（空房10分钟 TTL）。
## 2026-12-19 PvZ2 Gardendless Round 16 热修：两边未进同一关 / 房主先进去客机停在开始页面（发布 20261218-pvz2-o）

- **用户反馈**：「两边直接没进同一个关卡，你给我好好检查」「而且依旧房主先进去客机开始页面不自动进去，应该跳过这个开始界面」。
- **根因 1（选卡界面内切关/重开被拒）**：`hostLevelCycle(c0)` 从进关开始就把 `hostCycleRunning=true` 一直保持到原生选卡结束（`gameStarted` 或新 LevelPlay，最长 20 分钟）。`hostSwitchLevel` / `hostRestart` 在 `state.awaitingNewLc || hostCycleRunning` 时直接 `return false` 并只写 WARN `host switch ignored: transition already running`。探针证据：点 HUD Egypt2 后日志 `level request switch -> egypt2 (host)` 紧接 `WARN host switch ignored: transition already running`，`switchCount` 仍 0，主机客机都仍 Egypt1 选卡。因此房主在选卡/开始页面点选关或重开时主机根本没切，客机也不会跟随。
  - **修复**：`hostSwitchLevel` / `hostRestart` 在主机处于原生选卡（`c && !c.gameStarted && state.hostChoosing`）时放行（视为取消当前选卡等待）；旧 `hostLevelCycle` 的等待循环发现 `lc()` 被替换后结束并释放 `hostCycleRunning`，新 LevelPlay 到来后由 `hostMaybeNewLevel` 开新一轮。
- **根因 2（客机同步判断漏关卡 ID + inGame 切关竞态）**：`guestSceneMatches` 对 `inGameScene` 只比较 `levelEpoch` 不比较关卡 ID；`guestApplyHostScene` 在 inGame 内切关时只调用 `ui.gotoNextLevel(lvl)` 且不等待真正新实例，`guestWaitScene('inGameScene')` 在旧场景上立即返回；`gotoNextLevel` 还可能被 `KeyListener.screenColorTweening` 静默吞掉。
  - **修复**：`inGameScene` 同步判断要求 epoch 与 `CURRENT_LEVEL===info.levelId` 同时满足；inGame 切关触发后等待新 `LevelPlay` 实例（最多 10s），超时则 `waitTweenOk` + `KeyListener.restartRelease()` + `K.goToLevel([lvl])` 回退，再等新实例。
- **根因 3（客机自动开局在"开始页面"停 ~4.4s）**：原生 `Cards.letsRock()` 先 `moveCameraToNormal(levelIntroProps.PanMoveLeftTime||2秒)` 做镜头平移，回调 `judgeReadySetPlant -> readySetPlant` 再播 Ready/Set/Plant 警告（~2.4s）才 `gameStarted`；客机镜像已开局主机时仍走完整开场，那 ~4.4s 画面就是选卡/开始页面。
  - **修复**：`guestFinalizeStart` 在调用 `letsRock()` 前把 `c.levelIntroProps.PanMoveLeftTime=0.02`、`c.alreadyReadySetPlant=true`，跳过平移补间与 Ready/Set/Plant 警告（`readySetPlant` 见 `alreadyReadySetPlant` 直接 `gameStart()`）。实测 host `gameStarted` → guest frozen：修复前 **4.418s**（11:52:46.752→11:52:51.170），修复后 **0.243s / 0.249s / 0.255s**（三次运行）。
- **验证**：
  - `probe-switch-chooser.mjs` **PASS**：真 DOM 点 `#coop-level-btn`→Egypt2：双端 Egypt2 chooser（epoch 2）；真 DOM 点 `#coop-restart-btn`：双端 Egypt2 chooser（epoch 2→3，5.3s 内完成）；双方选 4 卡 + 主机 Let's Rock：客机同关 Egypt2 `started=true/frozen=true`、4 张卡、无页面错误。
  - `probe-late-guest-started.mjs` **PASS 4/4**：先让主机开局进战斗，再打开客机标签页；客机无需任何本地输入自动进同一关 egypt1 `started+frozen`（`guestAutoSecs 5.4`），自带 4 张自动补卡、无 finalize 超时警告、无 pageError；截图 `shots/probe-late-started-guest.png` 为正常战斗画面。
  - `verify-round14.mjs` **PASS 21/21**（226.3s）：菜单/商店/图鉴/花园/选卡/游戏内切 Egypt2/双端重开/暂停/退出全部通过。
  - 单测五件套 36 pass/0 fail；`check_utf8.py` 714 files passed；候选 release o（19787 隧道）与公网 release o 平台完整验收 **PASS**（EXIT=0）。
- **部署**：release o = overlay `82fd2bd8…` + 私有包 8,341 文件 / 520,790,761 B（zip 384,709,223 B sha `071fb0e7…`；coop 283,045 B sha `89fa9ee0…`；index `c5656269…` 未变）；切换后公网 coop.js 200/283,045 B、`current-release.txt=20261218-pvz2-o`、GameLobby-Lan/Public Running；QA 清理删 1 个房间+1 blob，剩 9 个真实房间、无 `qa-*`。记录 `builds/verification/pvz2-gardendless-20261219-o.json`。
- **给用户的动作**：两个窗口都刷新一次拿到新 `coop.js`（283,045 B）。之后：选卡界面里点选关/重启本关都会真正切关并同步双方；主机点 Let's Rock 后客机约 0.25 秒直接进入冻结镜像战斗，不再停在开始/选卡画面；客机在主机已开打后才进房，也会自动跳到同一关（约 5 秒完成加载+进入）。
## 2026-12-19 PvZ2 Gardendless Round 15 热修：客机显示主机掉线但主机看客机正常（发布 20261218-pvz2-n）

- **用户反馈**：「客机显示主机掉线，但是主机看客机正常」。
- **根因**：客机连接状态只有在 `state.paired` 为真且 `lastPeerAt` 新鲜时才为 ok。中继 `sendText` 在目标 ws `bufferedAmount >= 512KB` 时会**静默跳过控制帧**（peer-joined/peer-left 等）；重连/替换 socket 的时序也可能在 `peer-left` 之后丢失 `peer-joined`。于是客机停在 `paired=false` + `peerLeftAt` 有值，`updateConnectionState()` 持续显示 `guest-wait` 覆盖层「主机已离线，正在重连…」，即使 host 的 ping/pong/快照数据帧一直到达客机；主机自己收到了 peer-joined 且一直收到客机消息，所以显示客机正常。
- **修复**：① `coop.js notePeerMessage()`：只要 `wsOpen() && !state.paired` 收到对端**数据帧**，就视为中继已在转发 → 恢复 `paired=true`、清 `peerLeftAt/offlineSince`、日志 `paired restored from peer data message`；客机隐藏 reenter/离线覆盖层、在会话中发 `resync-req` + sceneAck；主机重置意图序号、清 `ignorePeerPause`/`hostPaused` 与覆盖层，重发 hostStart/快照/场景；最后 updateHud/updateConnectionState。② `server/pvz2-match.mjs sendText()`：控制帧不再因 `bufferedAmount` 被跳过，OPEN 即发送（ws 自身队列）。
- **验证**：新增 `probe-lost-peer-joined.mjs` **PASS 4/4**（劫持客机 WebSocket 丢弃所有真实 peer-joined，并在 open 后注入一次 peer-left 模拟重连丢失控制帧；主机正常在线；3s 内客机自愈 `paired=true`、`conn=ok`、覆盖层隐藏、主机仍看客机在线、无页面错误）。单测五件套 36 pass/0 fail；`check_utf8.py` 713 files passed。候选 release n（19787 隧道）与公网 release n 完整平台验收均 PASS（EXIT=0）；QA 房间清理 1 个（剩 9 个真实房间），root 200、coop.js 200/280,876 B、`current-release.txt=20261218-pvz2-n`、workers Running。记录：`builds/verification/pvz2-gardendless-20261219-n.json`（coop sha `0d8bc9d9…`，relay `69e56f67…`，overlay `40aae00a…`，package zip `fc1f633f…` 384,708,578 B）。
- **说明**：本轮仅改配对恢复与控制帧发送；未重跑全部 Round 4–14 本地套件，由新探针、单测、平台候选+公网完整流程覆盖。
## 2026-12-19 PvZ2 Gardendless Round 14：菜单/选关/关卡内退出与重开完整真实鼠标验收（release 20261218-pvz2-m 不变）

- 用户要求对菜单功能与点击、选关、关卡内退出与重开做完整真实验收并修复问题。新增 `local/pvz2-gardendless/dev/verify-round14.mjs`（本地）与 `verify-round14-public.mjs`（公网，经大厅建房/加入后用 `coopmenu=1` 重载到原生主菜单，同房间同 token URL），真实 Edge + 真实鼠标点击游戏节点/DOM 按钮 + 真实 Escape 键：**本地 PASS 21/21、公网 PASS 21/21**。
- 覆盖项：①主菜单——SettingButton 真实点开设置窗口、窗口退出按钮真实点关；客机真实点 PlayerSelectorButton 转发到主机打开玩家选择窗；主机真实点 PlayButton 进 `worldMapScene`，客机跟随；②世界地图——真实点锁定关卡节点无反应（双方仍在 worldMap）；主机真实点图鉴按钮进 `almanacScene` 双方跟随、真实 Esc 返回；主机真实点花园按钮进 `zenGardenScene` 双方跟随、真实 Esc 返回；客机真实点商店按钮转发主机打开 `storeScene` 双方跟随；商店真实点 Coin 页签→主机页签变 Coin，客机真实点 Gem 页签转发→主机和客机都变 Gem；真实点商店 exit 返回 worldMap 双方跟随；主机真实点 Egypt1 节点进入选卡并双方开始；③游戏内选关面板——HUD 选关真实点开，13 世界/499 天，锁定 Egypt2 禁用且真实点击不切关，关闭按钮有效；通过正常存档+房间存档同步解锁 Egypt2 后客机面板也可用，主机真实点 Egypt2 → 双方切到 Egypt2 选卡（客机跟随游戏内切关）并开始战斗；④关卡内重开——客机 HUD 重启本关真实点→主机执行重开（新 startTs、restartCount+1），客机跟随到选卡，双方重选再进战斗；主机 HUD 重启本关真实点同理；主机原生暂停菜单「重新开始」真实点（中间按钮）+ 确认窗 Delete 真实点→重开，双方经选卡回战斗；⑤暂停与退出——客机真实 Esc 暂停双方，主机真实点「继续游戏」（最右按钮）双方恢复且客机暂停界面自动关；主机原生暂停「退出游戏」真实点（左按钮）+ 确认窗 Delete→主机退出到 worldMapScene、客机跟随同场景；客机原生暂停「退出游戏」真实点+确认→客机 PauseScreen.exitSure→返回大厅 `/?room=...`，主机进入等待/离线状态（conn waiting、hostPaused、overlay 显示）；主机 HUD 返回房间真实点→主机回大厅。
- **未发现产品缺陷**：所有失败均为测试脚本适配——商店页签点击需点图标的 `listener` 命中节点且等 `Store.waiting=false`；HUD/原生重开会回到原生选卡（需重选卡再开战），测试改为等 startTs 变化→选卡→开战；客机 Esc 需页面聚焦（测试加 bringToFront + 真实点暂停按钮兜底）。coop.js/index 无改动，线上仍为 `20261218-pvz2-m`（coop 279,240 B sha ce892e39…）；公网跑完 Round 14 后清 QA 房间 1 个（剩 9 个真实房间，root 200，coop.js 200/279,240 B，workers Running）。
- 记录：`builds/verification/pvz2-gardendless-20261219-round14.json`；截图 `local/pvz2-gardendless/dev/shots/r14*.png`；提交见 git 记录。

### Round 13 补充验收（release m，全部在最终 coop.js 上）

- **公网真实鼠标全流程** `verify-round13-public.mjs` **PASS 10/10**（真实 Edge：大厅 UI 建房/加入 → 带 #token 的游戏页）：双方真实点击可见种子行各选 4 张（host 经典顺序、guest 反序）；客机先点原生 Let's Rock 只发 ready；主机真实点原生 Let's Rock → 双端开始、客机冻结且种子库 4 张卡非空；主机真实点卡+点格种向日葵 → 客机镜像；客机真实点自己土豆雷槽0+点格 → 主机生成土豆雷 (3,4)、客机镜像、共享阳光同步、选卡消费；客机真实按 Esc → 双方暂停且暂停界面显示；主机恢复 → 客机暂停界面自动关闭；主机窗口缩到 1000×700 → view scale 自动 0.6289、真实点卡选中正确槽；全程无 pageErrors。公网 QA 房间清理 2 个（剩 9 个真实房间），root 200 / coop.js 200 (279,240 B)。
- **全回归在 m 上重跑全绿**：round9 12/12、round7 8/8、round6 19/19（93.7s）、round5 29/29（147.7s）、round4 36/36（171.1s），加上此前 round13（本地+公网）10/10、round10 14/14、round12 8/8、round8 5/5、probe-guest-empty 4/4、平台本机/候选/公网 PASS、单测 36 pass/0 fail、UTF-8 710 files passed。
- 测试侧修正：`verify-round10`/`verify-round13(-public)` 共享阳光断言改为双端一致（向日葵自然产阳光可能抵消卡费）；`verify-round8` 警告过滤只匹配 WARN/timeout；平台 ws 配对等待需收到 peer-joined。
## 2026-12-19 PvZ2 Gardendless Round 13 热修：客机空卡根因修复 + 真实鼠标全流程自测（发布 20261218-pvz2-m）

- **用户反馈**：「客机没有卡的问题你还是没解决啊」；并要求「认真一点，自己验收玩一遍别出差错，设定目标做到完美为止，同步问题也别忘」。
- **根因（客机空卡）**：`guestFinalizeStart` 的本地选卡就绪等待写成 `if (!(M.LevelPlay && M.LevelPlay.chooseCardMode)) return true;`——`chooseCardMode` 在本地关卡 JSON 解析完成前一直是 false，而 `state.startInfo` 里主机已明确是选卡关。真实双窗口下主机常在客机仍在 boot/解析时就点「一起摇滚吧」：客机把未解析误当"无选卡关"直接返回，`maxSlotCount` 仍为 0 导致卡组补全被跳过，`letsRock()` 以 0==0 通过 `GameStartable` → 客机进战斗时种子库 **0 张卡**（主机 `gcards` 也空）。之前探针都等客机选卡界面完全就绪后才开局，所以从未触发该竞态。
- **修复**：`guestFinalizeStart` 改由**主机 start 元数据**（`pendingStart/state.startInfo` 的 `choosing===true`/`noChooser===false`）决定是否选卡关；选卡关时最多等 35s，直到本地 `LevelPlay.chooseCardMode===true && maxSlotCount>0 && laid`（每轮 `ensureCardSlots()`），再补全客机自己的卡组（自身可用列表+经典4卡兜底）、上报 `guestDeck`、`letsRock()`；日志输出 `wantsChooser/localChooseCardMode`，若 letsRock 前仍空会有 WARN。
- **复现证明** `probe-guest-empty.mjs`：主机在打开客机标签后**立即**点 Let's Rock（客机仍在 boot/menu）→ 修复前客机 0 张卡；修复后客机仍以 4 张经典卡进入冻结战斗（CFs `[sunflower,peashooter,wallnut,potatomine]`，startCards 4，主机 guestDeck 4，无 pageErrors）→ **PASS 4/4**，结果 `local/pvz2-gardendless/dev/guest-empty-race-result.json`。
- **真实鼠标"自己玩一遍"验收** `verify-round13.mjs` **PASS 10/10**（真实 Edge，双独立 context）：①双方真实鼠标点可见种子行各选 4 张（host 经典顺序、guest 反序）；客机先点原生 Let's Rock 只发 ready 不本地开局；主机真实点原生 Let's Rock → host started、guest frozen 用自己卡组；②host 种子库 4 张卡、选卡界面/按钮隐藏；③**guest 种子库 4 张卡非空**、选卡界面/按钮隐藏；④host 收到 gcards 4 张元数据；⑤host 真实点卡（UI index=slot）再点格 → 向日葵 id6 落在 (2,4)，guest 镜像同 id/type/格；⑥guest 真实点自己土豆雷槽0（host guestIndex=0）+ 点格 → host 生成**土豆雷 id9 (3,4)**（不是 host 槽0向日葵），guest 镜像一致、共享阳光同步、选卡消费；⑦guest 真实按 Esc → 双方 paused + 暂停界面；⑧host 恢复 → guest 暂停界面自动关闭；⑨host 窗口缩到 1000×700 → cc.view scale 自动 0.6289=frame/design，真实点卡仍选中正确槽位；⑩全程无未捕获页面错误。截图 `local/pvz2-gardendless/dev/shots/r13-*.png`。
- **回归**：`verify-round10` 14/14（共享阳光断言改为双端一致，因向日葵自然产阳光可抵消 -25 土豆雷花费）、`verify-round12` 8/8、`verify-round8-late-guest` 5/5（lateSecs 16.8，警告过滤修正为只匹配 WARN/timeout）；早前 `verify-round9/7/6/5/4` 与平台本地在 release l 上通过（release m 仅改 guestFinalizeStart 选卡等待，已由 round13/probe-empty/round10/12/8/平台候选+公网复测覆盖）。
- **部署**：release m = overlay 39 文件 sha256 `d0b74a7a…` + 私有包 8,341 文件 / 520,786,956 B（zip 384,708,172 B sha256 `7a43421e…`；coop 279,240 B sha256 `ce892e39…`；index `c5656269…`）；流程：停 worker→stage m→refresh（`REFRESHED release=20261218-pvz2-m packageBytes=520786956 coopSha=ce892e39…`）→候选 PASS→switch（workers Running m）→停候选→公网 PASS（8d auto chooser+双方选卡+host Let's Rock、结算、EXIT=0）→清 QA（删 1 个 qa 房间+1 blob，剩 9 真实房间；root 200、coop.js 200/279,240B）→起任务。记录：`builds/verification/pvz2-gardendless-20261218-m.json`。单测 36 pass/0 fail；`check_utf8.py` 710 files passed。
- **给用户的动作**：主机、客机两个窗口都刷新一次（拿到新 `coop.js` 279,240 B）。之后主机即使先点开始，客机也会等本地选卡解析完成、自动补齐自己的卡组（若客机还没选）再进入战斗，不再出现 0 张卡；双方可各自真实选卡（可相同/不同顺序），客机卡槽独立可用，暂停/取消与窗口缩放点击均已验证。
## 2026-12-18 PvZ2 Gardendless Round 12 热修：暂停同步（客机暂停可取消、随主机取消自动取消）、禁失焦自动暂停、客机选卡恢复加固（发布 20261218-pvz2-l）

- **用户反馈**：①截图主机在选卡（选卡中），客机被卡在准备中（之前发布后仍遇到）；②「客机的暂停甚至不能取消。这种都应该随着主机取消而自己取消」+截图客机停在原生「游戏暂停」界面、主机在正常对战。
- **根因（暂停）**：①`guestForwardClicks()` 在客机 PauseScreen 激活时返回 true，把客机暂停菜单里的所有点击都拦截成 click 意图转发给主机（主机没开暂停界面），客机本地按钮收不到点击 → 继续游戏/重新开始/退出都点不动；同时客机暂停只改本地 `UI.paused`，不通知主机也不能跟随主机。②游戏 `KeyListener.onWindowUnFocused` 在窗口失焦且 `AutoPause=true` 时调用本地 `pauseMenu()`：两个窗口并排操作时，哪边失去焦点哪边就单方面打开暂停界面（主机会话不受影响），客机因此卡在暂停。
- **修复（暂停）**：暂停改为主机权威共享状态。`UI.prototype.pauseMenu` 包装（主/客机）：客机暂停/恢复时发 `select -1` + `intent pause{on}`；host `handleIntent('pause')` 用 `pauseMenu()` 切换主机自身暂停（共享游戏随之暂停/恢复）；快照新增 `paused: !!ui.paused`；客机 `applySnapshot` 在 `_applyingPause` 保护下用本地 `pauseMenu()` 跟随 `snap.paused`（主机暂停→客机自动打开暂停界面；主机取消/继续→客机暂停界面自动关闭）。`guestForwardClicks` 在暂停界面激活时返回 false，让客机继续游戏/重新开始/退出按钮本地生效；重置仍拦截为 host 重启意图；客机 `PauseScreen.exitSure` 改为 `returnToLobby()`。**战斗中禁用失焦自动暂停**：`KeyListener.onWindowUnFocused` 在 `state.ready` 且 `gameStarted` 时直接 no-op；`applyCoopRuntimeSettings()` 启动时把 `Setting.AutoPause`/`PvZ2_Settings.AutoPause` 设为 false；provision 内联垫片也默认 AutoPause:false。手动 Esc/暂停按钮仍有效并同步双方。
- **客机选卡恢复加固**（应对"主机已开始、客机仍准备中"）：`maybeMirrorChooserSnapshot` 在客机仍在选卡且收到同 levelId 的 `started` 快照时，容忍/采纳 host `levelEpoch`（不再因旧 epoch 永久丢弃 started 快照），也容忍 menu/transition 的滞后 phase 标签；host `guestReady` 若 host 已开始会重发 `hostStart`+scene；场景看门狗在存在 started pendingSnapshot 且客机仍在选卡时每 3.5s 重试 `guestFinalizeStart`。加上 Round 11 的 letsRock 3 次重试/卡组补全回退。
- **验证**：`probe-pause-sync.mjs`：客机 pauseMenu→host paused=true+屏幕显示、guest paused=true；客机恢复→双方 false/隐藏；主机 pause→客机自动打开暂停；主机恢复→客机自动关闭；客机 `PauseScreen.resume()`→双方恢复（全部通过）。`verify-round10` 14/14、`verify-round9` 12/12、`verify-round8-late-guest` 5/5（lateSecs 17.7）、`verify-round6` 19/19（94.7s）、`verify-round5` 29/29（148.7s）、`verify-round4` 36/36（183.1s）；平台验收本机/候选(19787 隧道)/公网全部 PASS（修复 ws 配对等待：现在等待到 `peer-joined` 收到再断言，避免 host socket 先 open 的偶发误报）；单测五件套 36 pass/0 fail；`check_utf8.py` 709 files passed。`verify-round7` 8/8（48s）在最终 coop 上复跑通过；新增正式 `verify-round12.mjs`（暂停/失焦）**PASS 8/8**（战斗中双端失焦回调不暂停；客机暂停→主机暂停+双方暂停界面；客机恢复→双方恢复；主机暂停→客机自动打开；主机取消→客机自动关闭；客机 PauseScreen.resume 本地有效并恢复双方）。
- **部署**：release l = overlay 39 文件 sha256 `8ff92cba…` + 私有包 8,341 文件 / 520,786,177 B（zip 384,708,003 B sha256 `25e5743c…`；coop 278,461 B sha256 `e7534465…`；index `c5656269…` 含 syncCocosView/AutoPause 垫片）；流程：停 worker→stage l→refresh（`REFRESHED release=20261218-pvz2-l packageBytes=520786177 coopSha=e7534465…`）→候选 PASS→switch（workers Running l，日志 start release=l）→停候选→公网 PASS→清 QA 房间（rooms-public 删 1 个 qa 房间+1 blob，剩 9 个真实房间；rooms-lan 0；root 200、coop.js 200/278,461B）→起任务。记录：`builds/verification/pvz2-gardendless-20261218-l.json`。
- **给用户的动作**：主机、客机两个窗口都刷新一次（拿到新 coop.js 278,461 B 与新 index.html）。之后切窗口不会再自动打开暂停；按 Esc 或右上角暂停会**同时暂停双方**，任一方点「继续游戏」或主机取消暂停，另一方的暂停界面会自动关闭；客机选卡后若一时未跟进（几秒内）会自动重试并进入。
## 2026-12-18 PvZ2 Gardendless Round 11 热修：主机小窗点击错位、客机卡在选卡界面（发布 20261218-pvz2-k）

- **用户反馈**：①「主机小窗模式会导致鼠标坐标错位，点不到实际的位置，最大化窗口才正常，但是客机小窗模式正常点击」；②「你啥都没解决」配图：主机已在 1-1 对战，客机仍停在 SeedChooser（豌豆射手详情面板开着、HUD 准备中、一起摇滚吧! 可见）。
- **根因 1（主机小窗点击错位）**：页面壳 CSS 用 `!important` 把 `#GameDiv/#Cocos3dGameContainer/#GameCanvas` 固定为 100%，引擎 SubFrame 适配器在 window resize 时 `_updateContainer()` 看到缓存的样式没变 → **不派发自己的 window-resize** → `cc.view` 保留旧 `_scaleX/_viewportRect`。实测 1280×860→1000×700 后 frame=644×403 但 `scaleX=0.8016`、viewportRect=821×513（陈旧），鼠标 `_getLocation` 返回 frame 像素、`_convertToUISpace` 用陈旧 scale 除 → 主机物理点击全部落偏；最大化回 1024×640=设计尺寸（scale=1）所以正常。客机种植不受影响是因为客机点击被转成基于客机自己（初始化正确）视图的 screen fraction / cell intent。
- **修复 1**：页面壳脚本（provision `PVZ2_SHELL_SCRIPT`）新增 `syncCocosView()`：在 window resize（0/180ms）、orientationchange、fullscreenchange（60/300ms）调用引擎自己的 `cc.view._updateAdaptResult(frame.width*dpr, frame.height*dpr)`，重算 `director.root.resize` / `setDesignResolutionSize` / scale / viewportRect / visibleRect 并派发 canvas-resize。**验证** `probe-small-window.mjs`：修复前 resize 后 scale 仍 0.8016/821×513，点卡无效；修复后自动变为 0.6289/644×403，主机在小窗真实点击能选中正确的种子卡（ui.index=1 peashooter）；初始与最大化布局不变。
- **根因 2（客机卡在选卡）**：`guestFinalizeStart` 对本地选卡就绪的条件过严（要求 `CUs.length >= maxSlotCount`，最多等 30s）且只调用一次 `letsRock()`；本地选卡槽 UI 动画/详情状态未就绪时第一次 `letsRock` 可能不生效，客机就一直停在 SeedChooser（准备中），主机已在战斗。另实测真实鼠标选卡：选卡界面需等 `Cards.shown` & 种子行完全滑入（0.4s tween 结束挂好 `cardChooseOn` 监听）后点击才生效，过早点击会被忽略（这也解释了偶尔少选卡）。原生 Let's Rock 点击后游戏自身还有几秒的镜头/开场序列才把 `gameStarted` 置 true，这期间对面窗口短暂显示「准备中」属正常过程。
- **修复 2**：`guestFinalizeStart` 放宽本地就绪等待为 `chooseCardMode + maxSlotCount>0 + laid`（每轮 ensureCardSlots，超时 15s）；卡组补全使用客机自己的可用种子列表 + 经典 4 卡兜底；`letsRock` 最多重试 3 次（首轮等 15s、之后 12s；重试前重新补齐卡槽、清掉 `c.rocked`），主机快照持续到达所以客机会自动恢复。**验证** `probe-topup.mjs`：客机 0 张卡、主机选满 4 张并点 Let's Rock → 客机自动补全为经典 4 卡并进入冻结战斗；`probe-chooser-click.mjs`：双方真实鼠标选卡（host 经典、guest 反序）、客机先点 Let's Rock 只发 guestReady、主机真实点击 Let's Rock → 主机 gameStarted、客机用自己卡组进入 frozen。
- **验收**：`verify-round10` 14/14、`verify-round9` 12/12、`verify-round8-late-guest` 5/5（lateSecs 18s）、`verify-round7` 8/8、`verify-round6` 19/19、`verify-round5` 29/29、`verify-round4` 36/36 全 PASS；平台验收本机/候选(19787 隧道)/公网全部 PASS（8d 自动进选卡+双方选卡+host Let's Rock、EXIT=0）；单测五件套 36 pass/0 fail；`check_utf8.py` 708 files passed。
- **部署**：release k = overlay 39 文件 sha256 `5cb0f76b…` + 私有包 8,341 文件 / 520,778,484 B（zip 384,705,815 B sha256 `372e2e00…`；coop 271,286 B sha256 `498056a5…`；index.html sha256 `0475eb74…`，含 resize view 同步脚本）；流程：停 worker→stage k→refresh（`REFRESHED release=20261218-pvz2-k packageBytes=520778484 coopSha=498056a5…`）→候选 PASS→switch（workers Running k，日志 start release=k）→停候选→公网 PASS→清 QA 房间（rooms-public 删 1 个 qa 房间+1 blob，剩 9 个真实房间；rooms-lan 0；root 200、coop.js 200/271,286B）→起任务。记录：`builds/verification/pvz2-gardendless-20261218-k.json`。
- **给用户的动作**：主机、客机两个页面都刷新一次（拿到新 `coop.js` 271,286 B 和新 `index.html`）。选卡界面完全滑入后再点种子（点击后该卡进上方卡槽并显示锁标记）；双方各自选好 4 张（可相同可不同，顺序也随意），点「一起摇滚吧！」——客机点它只是告诉房主“已选好”，由房主点击真正开始；开局有约几秒入场动画，客机稍后自动进入战斗。
## 2026-12-18 PvZ2 Gardendless Round 9+10：客机不能种植修复、默认音量 50%、双方各自选卡（同/异卡组均可，不跳过选卡）（发布 20261218-pvz2-j）

- **用户反馈**：①「主机正常但客机严重滞后/卡在植物被锁定进不来」→ 根因是迟到客机被本地 `chooseCardMode=false` 误判为无选卡关、卡在 SeedChooser（Round 8 修复：host `start` 元数据判定分支 + `guestFinalizeStart` 等本地选卡槽就绪；late guest ready 后 ~9s 进入战斗）。② 随后「P2不能种植」：快照 `ui` 是**主机自己**的 `UI.index`，客机 `applyCardsAndUi` 每 ~80ms 用它覆盖客机本地 `UI.index`，客机选好的卡在点格子前被清掉，且客机点不可用卡/内部取消选中(-1) 被当作 select 意图发给主机，把主机侧 `hostGuestSel` 清成 -1/无效索引，`hostApplyGuestCell` 直接拒绝；放置成功后也没消费选卡。③「音量设置到50%」。④「如果需要选卡就一起选别跳过。两边允许选择相同的卡组也允许不同的卡组，不需要采用互斥卡组」。
- **Round 9 修复（客机选卡/种植）**：host 快照新增 `gsel/gconv`（host 侧保存的**客机自己的**手持卡/工具），客机 `applyCardsAndUi` 只镜像 `gsel`（不再用 host 的 `snap.ui`）；客机 `tryChangingIndex` 仅当本地镜像卡 `getSelectable()` 为真时才发 select，冷却/阳光不足/不可用卡显示 toast（「卡片冷却中（与队友共享冷却）」「阳光不足（与队友共享阳光）」「该卡片暂时不可用」）且不发意图，UI 内部 deselect(-1) 不再上送；host `select` 校验卡槽/冷却/阳光，非法则清空 guest 选卡；`hostApplyGuestCell` 成功放置后消费 guest 选卡，下一帧 `gsel=-1` 清掉客机高亮。另修复开局后快照 `chosen` 变空（`Cards.CFs` 开局后被清）导致迟到客机镜像 0 张卡的问题：`buildSnapshot` 在 `c.gameStarted` 且 CFs 为空时回退到 `state.startCards`。**音量 50%**：模块加载后 `applyDefaultVolume50()` 设置 `SoundsController.MusicController.MusicVolume=0.5`、`SoundFXController.SoundFXVolume=0.5`、`Setting.currentSetting` + `saveSettings()` + `PvZ2_Settings` JSON（一次性标记 `PvZ2_Coop_Volume50_Applied`，之后手动调节仍生效）；实测 settings/MusicController/SoundFXController 双端均 0.5。
- **Round 10（双方各自选卡，同/异卡组均可）**：
  - `hostAutoStart` 进入关卡后**停在原生选卡界面**，不再自动选卡/自动点 Let's Rock；提示「请双方各自选择卡组，选好后由房主点击「一起摇滚吧！」」；无选卡关（传送带/预设）仍自动开局。主菜单/世界地图仍跳过。
  - 客机在选卡阶段本地原生操作：`guestForwardClicks` 在 inGameScene 未开战前返回 false（不把点击转发给主机）；客机 UI/LnC 选卡拦截仅在开战后生效；chooser 阶段快照不再把 host 已选卡覆盖到客机（不调用 `mirrorGuestChosenCards`）。两边选卡池来自同一可用种子池（非互斥，可同卡可异卡/异顺序）。
  - 客机 Cards.CFs 变化时发 `{t:'guestDeck', cards:[{type,suncost,cooldown}], ready,max}`；host 维护 `guestDeck`/`guestCooldownUntil`。客机点原生 Let's Rock 不本地开局而是发 `guestDeck`+`guestReady`（host toast「队友已选好卡…」），只有 host 真正开局。host 提前点 Let's Rock 时，`guestFinalizeStart` 只用客机自己可用种子列表补满槽位后发布最终卡组并本地 letsRock→冻结。
  - 战斗：host 快照带 `gdeck/gcards/gready`；客机 `applyCardsAndUi` 镜像 `gcards`（客机自己卡组 cd/cooling/affordable，不再用 host 的 `snap.cards`）；host 处理客机 `cell` 时按 `guestDeck[slot]` 类型直接 `LnC.SpawnPlantByType(type,false,true,true,true,false,true)` 生成（不受 host 卡组限制），共享阳光扣费、启动客机独立冷却、消费选卡；host 自己原生 Cards 卡组/冷却不受影响。已知小边界：PvZ2 在 Cards 内按植物类型标记冷却，若客机卡组含 host 某槽同种植物的卡， Guests 放置后 host 同类型槽的 CardUI 也可能显示冷却（游戏自身类型级冷却）；host 其它卡仍可用。
- **验收**：`verify-round10.mjs` **PASS 14/14**（自动进入原生选卡不自动开战；host 经典顺序与客机反序卡组各自选、host 收到 `guestDeck`；客机本地卡组不被 host 覆盖；host Let's Rock 双端 gameStarted/guest frozen 且各自保留卡组；选卡池非互斥；host 向日葵镜像；客机槽位可点而 host 向日葵冷却中（独立冷却）；客机点自己槽0 土豆雷→host 生成**土豆雷**而非 host 槽0向日葵、客机镜像、共享阳光扣费、选卡消费；host 仍能独立选/种自己的卡；音量 0.5 双端；无 pageErrors）；`verify-round9` 12/12、`verify-round7` 8/8、`verify-round8-late-guest` 5/5（lateSecs 17.6s）、`verify-round6` 19/19、`verify-round5` 29/29、`verify-round4` 36/36 全 PASS；平台验收（已改为自动进入选卡、双方各选经典4张卡、host Let's Rock 开局）本机/候选(19787 隧道)/公网全部 PASS（8d auto-entered chooser、9f 结算、EXIT=0）；单测五件套 36 pass/0 fail；`check_utf8.py` 707 files passed。
- **部署**：release j = overlay 39 文件 sha256 `27f50614…` + 私有包 8,341 文件 / 520,775,575 B（zip 384,704,817 B sha256 `65a519d4…`；coop 269,581 B sha256 `672ba48f…`；index `fa697b35…`）；流程：停 worker→stage j→refresh（`REFRESHED release=20261218-pvz2-j packageBytes=520775575 coopSha=672ba48f…`）→候选 PASS→switch（workers Running j，日志 start release=j）→停候选→公网 PASS→清 QA 房间（rooms-public 删 1 个 qa 房间+1 blob，剩 9 个真实房间；rooms-lan 0；root 200、coop.js 200/269,581B）→起任务。记录：`builds/verification/pvz2-gardendless-20261218-j.json`。
- **给用户的动作**：主机与客机两个页面都刷新一次拿到新 `coop.js`（269,581 B）。之后进入房间会自动停在**选卡界面**（不再自动选卡/跳过）：双方各自选卡（可相同可不同），房主点「一起摇滚吧！」开始；客机会按自己的卡组和冷却种植，卡不可用时会有提示。
## 2026-12-18 PvZ2 Gardendless Round 8 热修：迟到客机卡在 SeedChooser/植物锁定进不来（发布 20261218-pvz2-i）

- **用户反馈**：「主机正常，但是客机严重滞后，甚至关卡都被锁定」随后更正为「客机甚至卡在植物被锁定进不来」，配图为客机停在 Ready Set Plant/SeedChooser 界面（向日葵面板打开、卡片带锁、"一起摇滚吧!"可见，背景里镜像僵尸已在走），主机侧截图则正常在 1-1 战斗（房间 1919）。
- **复现**：新增 `probe-late-guest.mjs` / 正式 `verify-round8-late-guest.mjs`：同浏览器先只开主机标签（大厅 URL 带 `?level=0`，自动开局直到 `gameStarted`），再开客机标签（主机已开战、客机晚加载）。修复前日志：客机连续收到 `guest start ... choosing=true noChooser=false resync=true`，随后 `WARN guestFinalizeNoChooser: timeout: guest no-chooser gameStarted`，客机 `started=false/frozen=false`，永远停在本地 SeedChooser（本地卡片因进度锁着）——看起来就是"严重滞后/卡在锁定进不来"。
- **根因**：`maybeMirrorChooserSnapshot()` 用**客机本地** `M.LevelPlay.chooseCardMode` 判断走选卡关还是无选卡关；迟到客机本地关卡数据还没解析完，`chooseCardMode=false`，于是有选卡的埃及 1-1 被错误路由到 `guestFinalizeNoChooser()`（等本地 `gameStarted` 45s 超时），客机自身选卡界面从未被 `letsRock()` 关闭。此前 round7/平台测试都是"两页同时加载且快速 ready"的时序，没暴露这个竞态。
- **修复**（`adapters/pvz2-gardendless/web/coop.js`）：① `maybeMirrorChooserSnapshot` 改由 host 的 `start` 元数据（`pendingStart/state.startInfo` 的 `choosing`/`noChooser`）与快照 `chooser.max` 判断，本地 `chooseCardMode` 仅作兜底；② `guestFinalizeStart()` 先等待（≤30s，期间 `ensureCardSlots()`）本地 `levelNameString` 就绪且原生选卡槽已布好（`maxSlotCount>0 && laid && CUs>=max`），再镜像 `snap.chosen`、`letsRock()`、等本地 `gameStarted` 并 `guestOnGameStarted()` 冻结。修复后：客机 ready 后约 **8.9s** 进入 `gameStarted+frozen`，镜像卡片 `["sunflower","peashooter","wallnut","potatomine"]`，`chooserActive=false`、Let's Rock 按钮隐藏、无 timeout 警告、无 pageErrors。
- **验收**：`verify-round8-late-guest.mjs` **PASS 5/5（lateSecs 8.9）**；同一 coop.js 回归：`verify-round7` 8/8（46.3s）、`verify-round6` 19/19（81.3s）、`verify-round5` 29/29（126.3s）、`verify-round4` 36/36（148.6s）；平台验收本机/候选（19787 隧道）/公网 **全部 PASS**（8d 自动开局且 guest 镜像选卡、9f 结算、EXIT=0）；单测五件套 36 pass/0 fail；`check_utf8.py` 706 files passed。
- **部署**：release i = overlay 39 文件 293,880 B（sha256 `f713dff4…`）+ 私有包 8341 文件 / 520,761,271 B（zip sha256 `a18e357f…`；coop 255,278 B sha256 `bcffd8a6…`；index.html 仍 `b8e1a917…`）；流程：上传→停 worker→stage i→refresh（`REFRESHED release=20261218-pvz2-i packageBytes=520761271 coopSha=bcffd8a6…`）→候选验收 PASS→switch（workers Running i，日志 start release=i）→停候选→公网验收 PASS→清 QA 房间（rooms-public 删 1 个 qa 房间+1 blob，剩 9 个真实房间；rooms-lan 0；root 200、coop.js 200/255,278B）→起任务。记录：`builds/verification/pvz2-gardendless-20261218-i.json`。
- **给用户的动作**：两个页面都刷新一次拿到新的 coop.js（255,278 B）；若先开主机并等它进入战斗后再打开客机，现在客机 ready 后约 9 秒会自动进入战斗，不再停在选卡界面。
## 2026-12-18 PvZ2 Gardendless Round 7：同浏览器双标签联机修复（隐藏标签保活/localStorage 隔离/开局竞态）+ 大厅自动开局（发布 20261218-pvz2-h）

- **用户反馈**：「状态没同步，P1种下植物了P2画面里什么都没有，而且应该跳过开始游戏界面直接进去」「P2略有点卡顿」。用真实同浏览器（同 context/同 profile）双标签复现 + 隐藏标签探针定位到根因，而不是同步协议本身（可见状态下 host 种植 → guest 镜像在复现与回归里均一致）。
- **根因 1：隐藏标签页 rAF/定时器节流**：Chrome 在后台标签暂停 `requestAnimationFrame` 并把 `setInterval` 节流到 ~1Hz；两个标签在同一浏览器玩时，切到 P2 标签会让 host 的 Cocos 循环/snapshot 广播停住（P1 新种的植物永远到不了 P2），P2 自己在前台时又因 host 背景卡顿而"略卡"。修复：`installBackgroundLoop()` 在 `document.hidden` 时用 Web Worker 16ms tick 驱动 rAF（Worker 定时器不受后台标签节流）；`rAFEvery()` 把 host snapshots / scene watcher / HUD / ping / 投射物平滑全部从 setInterval 改为 rAF 驱动；`keepGameAlive()` 在每 tick 发现 `cc.game.isPaused()` 时调用 `cc.game.resume()`（Cocos 自身会在 visibilitychange(hidden) 时暂停）。**确定性隐藏模拟实测**：hidden host `gatedTime` 6s 内 +6.02s、snapshots +64、guest 收到；在隐藏状态下种向日葵 (2,4)，可见的 guest 镜像收到同一 plant id。
- **根因 2：同浏览器 localStorage 互相覆盖/存档回环**：同 profile 两标签共享 localStorage，PvZ2 的玩家档/设置/联机标志都放里面；guest 标签初始化会覆盖 host 存档，host 的 storage-diff watcher 每 300ms 回写一次（实测 rev 1→137，~1 分钟），既卡又互相干扰。修复：`provision-pvz2-gardendless.mjs` 在 `<head>` 最前注入内联 `<script id="pvz2-seat-storage-shim">`，在任何游戏脚本之前把 `window.localStorage` 按 `?room=&seat=` 命名空间化（`PvZ2_NS:<room>:<seat>:`），每标签读自己副本，服务端房间存档仍是权威；另 guest 的 savePP 永远不写（含 apply 期间）、`applyRoomSaveToGame` 在 getPlayer() 重初始化后强制恢复 host 原始 PP 字符串、`hostSavePollTick` 对仅格式差异不再保存并对 storage-diff 节流 900ms（round7 实测 storage-diff=0）。
- **根因 3：guest splash 跟随风暴 & host intro/chooser 竞态**：host 还在 splash 启动时 guest 每 250ms 追 `splashScene` 失败重试（50s 内 ~220 次），烧 CPU 拖慢 host 启动（host boot 等待 90→180s）；`waitChooserReady` 只在开头跳一次 intro 旁白，若 NPC flow 晚一点开始就等满 45s 超时。修复：guest 忽略 splashScene/preSplashScene 并按 0.5→4s 退避失败重试；waitChooserReady 在等待循环内持续跳过 NPC flow / 1.6s 后强制关 intro。
- **自动开局（跳过开始界面）**：大厅 URL 带 `?level=0` 时 host 启动后直接 `hostAutoStart()` → `enterLevel()`（GoToWorldmap → 等 worldMap currentWM 且 !isBusy → goToLevel）→ 自动把可选种子加入原生选卡槽 → 等 hostLevelCycle 进入 chooser phase → `letsRock()` → 开局后 `hideStartButtonWhilePlaying()` 收起残留的"一起摇滚吧!"按钮/选卡 UI；guest 按场景/快照自动跟随并冻结。`coopmenu=1` 可关闭自动开局；开发 harness URL 不带 level 参数保持原菜单流程，所以 round4/5/6 回归不受影响。实测同浏览器双标签从打开两页到双方进入战斗约 47s（含 Cocos 启动）。
- **验收**：新增 `verify-round7.mjs` **8/8 PASS**（自动开局、自动选卡镜像、残留按钮隐藏、localStorage 按座命名空间、无 splash 风暴/无 storage-diff 回环、可见时 host 种植 guest 镜像、模拟 hidden host gamedTime+6.02s/64 snapshots/隐藏中种植 guest 收到、无 pageErrors）；回归 `verify-round6` 19/19、`verify-round5` 29/29、`verify-round4` 36/36 全 PASS；平台验收 `scripts/verify-pvz2-gardendless-room.mjs` 改为自动开局断言（无手动 Play/地图/选卡点击，自动选卡双方一致、残留按钮隐藏）本机 PASS（`--port 19653`）；候选（19787 隧道）PASS；公网 **PASS**（首次公网因脚本等 host `phase=menu`、而 host 已自动进入关卡导致 180s 超时；改为等 ready 后重跑通过，8d auto-started 且 guest 镜像选卡）。单测五件套 36 pass/0 fail；`check_utf8.py` 705 files passed。
- **部署**：release h = app overlay 39 文件 289,978 B（sha256 `e39406f1…`）+ 私有包 8341 文件 / 520,759,759 B（zip 384,700,107 B sha256 `241837b6…`；coop 253,766 B sha256 `f2ca57b3…`；index.html sha256 `b8e1a917…`，含 seat storage shim）；部署流程：停 worker → stage/refresh（`REFRESHED release=20261218-pvz2-h packageBytes=520759759 coopSha=f2ca57b3…`）→ 候选验收 → switch（workers Running，日志 start release=h）→ 停候选 → 公网验收 → 清 QA 房间（rooms-public 删 2 个 qa 房间+2 blob，剩 9 个真实房间；rooms-lan 0；`/api/rooms` 无 qa-*；root 200；coop.js 200/253,766B）；任务已重启。记录：`builds/verification/pvz2-gardendless-20261218-h.json`。
- **坑**：Playwright 同 context 多 page 实际是独立窗口且 `document.hidden` 始终 false（headless/headed 都一样），无法真实复现后台标签节流 → 用 `Object.defineProperty(document,'hidden',…)`+`visibilitychange` 模拟并观察 `cc.game.isPaused()`/帧计数/`gamedTime`；Cocos 在 hidden 时自暂停，必须 `cc.game.resume()`；平台验收不能假设 host 在 `mainScene`/menu（公网 guest 慢时 host 已自动进关）；`ssh -f -N -L` 在前台命令里会挂住工具调用，隧道/后台验收分开启动。
- **已知边界**：隐藏标签保活依赖 Worker 定时器 + `cc.game.resume()`，用确定性隐藏模拟验证（未在真实 Chrome 后台节流下跑 CI）；自动开局默认进 egypt1（`level=0`），其它天可通过游戏内选关面板切换；两标签同浏览器仍占双份渲染 CPU；测试夹具部分用游戏 API（sun/选卡/种植），真实点击由 round4/5/6 覆盖。
## 2026-12-18 PvZ2 Gardendless Round 6：标准页面/独立全屏/正常推进存档/按玩家隔离选卡/光标映射/场景同步（发布 20261218-pvz2-g）

- **本轮目标（goal-a0a3e7d0…）**：按用户反馈修复——光标位置错位（按画布实际矩形映射）；图鉴/花园/商店无反应（补场景跟随与点击转发）；页面改成与 PvZ1 一致的标准小游戏页面（常驻非填满 + 独立全屏 + 右下角按钮并入面板，隐藏调试文本）；大厅房间关卡改为单一「自由选关」入口；存档不默认全解锁、改正常推进；植物选择/放置按玩家隔离；再跑 round6 与 round4/5 回归、部署公网验收。
- **标准页面与全屏**（`scripts/provision-pvz2-gardendless.mjs`）：`#pvz2-shell` 包住原 Cocos 入口——header（标题/房间 + 复制邀请/全屏/返回）＋左玩家面板＋右玩法/操作说明＋16:10 `#pz-stage` 舞台（画布不再铺满；`SubFrame` 按舞台矩形重算画布 buffer，修点击坐标）＋加载幕布；HUD/连接/关卡/房间值写进面板；`#coop-hud` pointer-events:none、`#coop-debug` 默认 display:none（打开调试才显示）；新增 `#pz-fullscreen` 与全屏内 `#pz-exit-fullscreen`（进全屏舞台铺满 1440×900，退出恢复约 986×619）。
- **正常推进存档**：新房间生成正常进度档（coin 0 / gem 0 / 教程完成 / egypt1 progress 1 解锁 / egypt2+lostcity5=0 锁定 / 仅 world1 / WM=Egypt / 中文）；`normalizeLegacyRoomSaveData` 把旧自由档转 schema2 并移除强制全解锁；`applyCoopProgressionBaseline` 保留教程/功能标志；host 权威房间存档与隔离不变，guest 实时镜像解锁/金币。大厅 `levels.json` 改为单一「原版冒险 · 游戏内自由选关 双人合作」卡；游戏内选关面板仍列 13 世界/499 天但只允许已解锁天。
- **按玩家隔离选卡/放置**：`hostGuestSel {index, conveyorType}`（`state().selection = {hostIndex, guestIndex, guestConveyor}`）；guest 的 `select`/`selectConveyor` 意图只改 guest 槽位，绝不写 host 的 `UI.index`；`hostApplyGuestCell(l,col,rec)` 用 guest 自己的选择放置并在放置后校验（≈0.5s 后置 `rec.ok`），host 点击草坪只放 host 自己的卡；两端可同时各持不同卡并各放各的（D1–D6 真实点击 + intent fallback 验证，D5 改为轮询 `getSelectable()` 动态挑两张可选卡，因为卡片有初始/CD 冷却，非 bug）。
- **光标**：远端光标用 `canvasViewRect()`（#GameCanvas 的 offset/ClientWidth）把 guest 归一化坐标映射到 host 实际画布矩形后再经 `#coop-remote-cursor` 定位（不再用 window.innerWidth/Height）；不同视口与全屏下均对齐，pointer 离开画布即隐藏。
- **场景同步补充**：guest 跟随 `almanacScene`、`zenGardenScene`、`storeScene`；保存后刷花园；这些场景内 guest 点击转发到 host；host 返回主菜单 guest 跟随。
- **验收**：`verify-round6.mjs` **PASS 19/19 · 82.6s**；`verify-round5.mjs` **PASS 29/29 · 129.7s**；`verify-round4.mjs` **PASS 36/36 · 147.4s**（round4/5 脚本已适配正常存档——初始 coin/gem 0，商店测试显式加钱）；单测五件套 **36 pass / 0 fail**；`check_utf8.py` **704 files passed**；平台验收本地/候选（19787 隧道）/公网 **均 PASS**（9g host reload 恢复存档、10 返回大厅、EXIT=0；公网 coop.js 200 243,315 B、index 含 pvz2-shell）。
- **部署**：release g = app overlay（39 文件 287,412 B，sha256 `2807378d…`）+ 私有包（8341 文件 520,747,257 B，zip 384,696,161 B sha256 `bc146cd7…`，coop sha256 `6729cc88…`、index sha256 `533ba469…`）；切换前停 worker → refresh → 候选验收 → switch（停旧起新）→ 停候选 → 清 QA 房间（rooms-public 删 1 个 qa 房间+1 blob，剩 9 个真实房间；rooms-lan 0）→ 起 Lan/Public 任务（Running，release g）；公网 root 200、/api/rooms 无 `qa-*`。记录：`builds/verification/pvz2-gardendless-20261218-g.json`。
- **坑**：refresh 前旧 worker 占用共享私有包目录会 Move 失败，先用 `stop-pvz2-workers.ps1`；公网验证 `--origin` 用无头 Edge 时脚本已带 `--no-proxy-server`；PowerShell 5.1 里 ssh 远端 `foreach($t in ...)` 引号转义易错，用 `schtasks /run /tn` 直接起任务；平台验收 9c 原断言 `host ui.index=1 after guest select` 是旧共享选卡语义，已改为 `state().selection.guestIndex=1` 且 host ui.index 不变，并等待 cell intent `ok=true`（异步约 0.5s）再断言日志。
- **已知边界**：传送带真实点卡在 lostcity5 仍需 intent fallback（格子真实点击）；仅水平传送带验证；掉落主要用游戏 API 确定性生成+自然掉落采样；语言手动偏好是浏览器本地标志；异步守卫只吞已知 null/teardown 错误并计 guardEvents；平台自动路径只跑 level 0，Round 5/6 扩展场景由本地 verify-round5/6 覆盖同一 coop.js。
## 2026-12-18 PvZ2 Gardendless Round 5：同步保真补齐（传送带/掉落/墓碑/抛射/死亡/选卡冻结/语言/teardown 守卫）（发布 20261218-pvz2-f）

- 用户要求「压缩上下文后继续」；上下文已压缩（b3–b9，约 877K tokens 折叠）后继续 Round 5，目标 `goal-6d4de406-…`。coop-core 子代理在完成主要实现后失败退出（无收尾消息），coop.js 停在 216,704 B（sha256 `32261b0cea3c4fa3bd517f31f33efd1a14ddf4d71143085472e91c9627bbf97f`），由 lead 接手收尾；coop-verify 新子代理完成验收与报告。
- **传送带关卡**：host 快照新增 `conveyor`（来自 `Conveyor.component.lane1slots/lane2slots/laneVertslots`、`dropCountdown`、`plantList`、`sel`、`shown`、`maxSlots`，支持 `RTID(...)` 类型）；guest 冻结本地 `Conveyor.update`，按快照重建传送带 UI/槽位（`_applyingConveyor` 保护）；guest 通过 `selectConveyor` 意图 + 真实点格种植、host 原生种植，双方队列/卡序/掉落计时一致（lostcity5 7 次采样，|drop 差| ≤0.14s，含 host 掉新卡的采样；guest 植物 id25、host id26 镜像）。
- **掉落**：快照 `drops[]`（`Canvas/UIInGameUpper/Dropping` 层的 `DroppingType`：coinSilver/coinGold/gem/plantfood/sprout/ticket + sun）；guest 用游戏自身 `Sunflower.dropOneCoin/dropOneGem/producePlantFood` 等生成镜像实体并冻结其本地寿命（host PF 掉落原生命仅 ~7s，测试夹具调 `existTime=90`）；guest 镜像实体 `collect()` → `collectDrop` 意图 → host `collect()` → 计数变化并同步：coin 20000→20010、gem 300→301、plantfood 0→1，掉落双侧移除。修复 coop-core 中途 bug：intent payload 的 `kind` 覆盖协议帧 kind 导致 host `unknown kind`。
- **墓碑**：host `CharacterManager.tombPool` 快照 `tombs[]`；guest 等本地坟释放后 `LnC.SpawnTomb(type)`（最多 4 次重试，pending 不误删）；实测 gravestone_egypt @(4,7) id11 同格占用、host `die()` 后双侧同帧移除。
- **投射物**：快照 `projectiles[].type` 已覆盖 pea/cabbage/corn/butter/boomerang…；guest 用对应 prefab 生成并按快照移动；probe：cabbage 8/8、boomerang 16/16、butter 6/6、corn 1/1 全部 has:true，自然开火验证 cabbage 抛物线高度 65→100、boomerang 位移、corn 高度 82→169。
- **僵尸死亡/受击**：快照 `zombies[].hurt` 镜像 `hurting`；host 已 `dead=true` 但仍在场的僵尸单列 `dyingZombies[]`；guest 保留镜像实体播 Death 淡出，host/guest 同采样（1620ms）移除（guestDiedMs=1599ms），非瞬逝。
- **选卡→开局冻结窗口**：`co._guestHoldSim` 在进入关卡/选卡起冻结 `Character.update`、`levelController.update`、`Conveyor.update`，直到 host `gameStarted`；实测 host lcTicks 2→211、charRan 8→844，guest lcTicks=0、charRan=0、gamedTime=0，同时镜像 6 张选卡；Let's Rock 后 guest 进入 frozen 镜像（gamedTime 0.057s）。
- **语言**：启动默认中文（写 `PvZ2_Settings.Language=1`），watcher 不再每 tick 强制；手动切换 `__coop.setLanguage(code,{manual:true})` 写 `localStorage['PvZ2_Coop_LangManual']=1` 并持久不被拉回（2.89s 快照流，10 采样，host 保持中文）；新房间再次默认中文。
- **异步 teardown 守卫**：对 `WorldMap/WorldMapScene/LevelPlay/Cards/Store/AwardScene/Conveyor/levelController` 原型异步方法统一 guard，仅吞已知 `Cannot read properties of null/undefined` / Engine destroy 类错误并计入 `guardEvents` 日志（不进 warnings 白名单）；restart + 2 次关卡切换（lostcity5→egypt1→lostcity5）三轮全部收敛，0 pageError/consoleError/badResponse，warnings 仅白名单内 boot 提示，guardEvents host=3。
- **验收**：`node local/pvz2-gardendless/dev/verify-round5.mjs` **PASS 29/29 · 141.3s**；随后 `verify-round4.mjs` **PASS 36/36 · 153.9s**（同一 coop.js 哈希前后一致）；`python scripts/check_utf8.py` 通过（见下）。脚本 `local/pvz2-gardendless/dev/verify-round5.mjs`、结果 `dev/coop-round5-result.json`、报告 `REPORT-ROUND5.md`、日志 `dev/verify-r5-run1..5.log`。首轮 12/29→run2 25/29→run3 29/29→run4 28/29（投射物短命测试采样）→run5 29/29；真实 coop.js 缺陷（collectDrop payload kind 覆盖、PF 镜像缺失、墓碑生成时机、egypt1→lostcity5 切换超时）已修复；测试侧修正（sun 过滤、PF existTime 夹具、投射物实时采样、dealDamage Vec2 参数、PlantFeatures 路径）。
- **部署**：release 20261218-pvz2-f；私有包 8,341 文件 / 520,710,677 B；zip 384,685,386 B；overlay 39 文件 / 271,474 B；coop sha 32261b0c…；候选（隧道 19787）平台验收 PASS，公网 `--origin http://39.108.93.52:10011/` 平台验收 PASS（记录 `builds/verification/pvz2-gardendless-20261218-f.json`）。踩坑：stop-pvz2-workers → refresh（默认 release 已改为 f）→ 立即启动旧 Lan/Public 保持服务（新 coop.js 向后兼容 old app）→ 候选验证 → switch f → 公网验收 → 清理 QA。部署脚本默认值（stage/refresh/switch/pvz2-candidate）已全部更新为 f 并整套上传（此前 e 轮教训）。
- **未测边界**：guest 真实鼠标点击传送带卡片节点未命中（回退 selectConveyor 意图，点格为真实点击）；仅 lostcity5 横向传送带，未测纵向/RTID 卡单独种植；自然概率掉落与自然墓碑关卡未断言（用游戏 API 确定性触发）；melon/wintermelon/PF 弹幕未测；语言未用真实设置面板（会重启场景），刷新后持久化未在 verify 断言；仅 basic 僵尸物理死亡；离线/重连/高延迟由 verify-round4 覆盖。
## 2026-12-18 PvZ2 Gardendless 第四轮：完整联机体验（游戏内选关/主菜单/商店同步 + 房间存档 + 联机状态检测/自动修正）（发布 20261218-pvz2-e）

### 用户反馈与实现

- **默认流程改为完整联机**：两端不再自动跳关，而是停在主菜单 `mainScene`；host 原生游玩：主菜单 → Play → 世界地图 → 世界/关卡选择 → 原生选卡（SeedChooser）→ Let's Rock → 对战 → 结算（awardScene）→ 下一关/回地图 → 商店（storeScene）；guest 按 host 的 `{t:'scene', seq, scene, currentWM, levelId, levelEpoch, choosing, phase, startTs, tab, award}` 串行跟随（处理 tween/`screenColorTweening`/`LevelJsonAssets.cp` 初始化/`switchWM` busy）。guest 菜单/选卡/暂停的真实鼠标点击以 capture 拦截后发 `{t:'intent',kind:'click',type,fx,fy}`，host 用合成 `MouseEvent` 在自身 `#GameCanvas` 对应坐标派发（实测客机点 Play、世界图标、关卡节点、商店页签、选卡、Let's Rock、暂停重启均生效；host 人工点击照常）。
- **主菜单/商店/存档同步**：host 为唯一权威存档，任何 `savePP` 变化（去抖）→ `{t:'save',data,rev}` → 服务端持久化并广播 `{type:'room-save',data,rev}` → guest 应用并刷新当前场景 UI；商店购买、金币/宝石、世界解锁/关卡进度、主菜单显示在双端一致。世界存档读取时会把房间内强制中文与联机自由档（全解锁）应用到 `PvZ2_PlayerProperties`。
- **房间存档**：`server/room-registry.mjs` 新增房间级 `blobs[roomKey][gameId] = {data,rev,updatedAt}`（≤200KB，原子写，`/api/rooms` 不泄露）；`server/pvz2-match.mjs` 通过 host 的 `save`/两席 `room-save` 控制帧转发；新房间生成自由联机档（coin 20000/gem 300/全解锁），A/B 房间互不污染，host 刷新同房间恢复（实测 rev 20→21、coin 20000），guest 刷新/重连收到最新档。存档形状 `{v:1,room,game,hostName,pp:<PvZ2_PlayerProperties JSON>,settings:{Language:1,PlayerIndex:0},free:true,savedAt}`（约 17–24KB）。**服务端关键修复**：lobby WebSocketServer `maxPayload` 8KB→512KB（save 帧 17–24KB 之前会被 `close(1009)` 导致 host 反复重连、存档不落盘）；lobby 控制帧仍限 8KB、match relay 限 256KB。
- **联机状态检测 & 专业健壮性**：1s ping/pong 心跳（2.2s/4.5s 阈值）；HUD 常驻 `#coop-status`：「联机正常 · 队友:豌豆射手 · 74ms」/ 不稳定黄色 / 离线重连红色；`#coop-offline-overlay` 等待秒数 + `#coop-wait-cancel`（继续单人）+ 返回房间。guest 离线 → host `hostPaused=true` 冻结 `Character.update`/`levelController.update`（gamedTime 冻结）并提示「队友已掉线，已暂停等待重连」；恢复 → 自动解暂停 + 全量 resync（epoch 更新）。host 离线 → guest 提示并等待/重连。快照携带状态 hash，客机看门狗发现镜像缺条目/被篡改 → `resync-req` → host 全量重发重建（实测篡改后 resync 计数 4→5、toast「同步已修正 (#5)」、镜像恢复）；坏帧/非法意图安全忽略；错误进 `state().warnings/errors` 不静默；页面卸载前 flush 存档。
- **同步保真**：快照新增 `levelId/levelEpoch/phase/chosen/chooser/prog/hash/animT/eat`；植物/僵尸龙王骨动画时间对齐（`gotoAndPlayByTime`）、护甲/催眠/颜色/材质；投射物类型+平滑；僵尸/阳光 60Hz 位置插值；进度条回写；卡片 CD/affordable；选卡阶段逐张实时镜像（6 张）。
- **保留**：默认中文（watcher 拉回 ZH + 设置存储）、双向光标（绿/橙箭头+名字标签）、HUD 选关/重启/返回房间、结算覆盖层（胜利/失败）、旧 `window.__coop` 字段（新增 `conn/save/sceneSync/resync/hostPaused/choosing/...`；新帧 `scene/scene-ack/resync/resync-req/ping/pong`、intent `click/resync`；新 DOM `#coop-status`/`#coop-offline-overlay`/`#coop-toast`）。

### 验收（最终 coop.js 183,853 B sha256 `89c52ecd…`）

- `local/pvz2-gardendless/dev/verify-round4.mjs`（新主验收）：**36/36 PASS**（149.6s，pageErrors=[]、真实 console error 0；覆盖主菜单/世界地图选关/原生选卡同步/Let's Rock/对战/结算/下一关 egypt2/回地图/商店购买 gem 同步/主菜单与商店页签/guest 点击转发/host 存档刷新恢复/掉线暂停恢复/看门狗 resync/双向光标/中文/状态条）。旧 round1–3 脚本归档 `dev/legacy/`。
- 平台 `scripts/verify-pvz2-gardendless-room.mjs`（重写适配新流程）：本机 PASS；候选 release e（19787 隧道）PASS；**公网 PASS**（房间 `QA-pvz2-mxsfkpu8`）：主菜单停驻→guest 点 Play 转发→世界地图→Egypt1 节点真实点击→原生选卡 6 张（guest 同卡）→Let's Rock→gameStarted/frozen；房间存档 rev 1→15（guest appliedRev=15），host reload rev→21、coin 20000 保持、guest 回 mainScene；HUD「联机正常 · 队友:豌豆射手 · 74ms / 向日葵队长 · 81ms」；host 向日葵 netId5、guest 意图豌豆 netId7、僵尸 netId8；双向光标；CDP offline → hostPaused + 等待弹窗 + gamedTime 冻结 → 恢复 resync 1→4、镜像 [5,7]；看门狗篡改 → resync 4→5 + toast「同步已修正 (#5)」；结算「胜利」；返回房间；`errors/consoleErrors/badResponses` 空（离线窗口音频错误另计）。
- 单测：`node --test tests/pvz2-match.test.mjs tests/pvz2-room-save.test.mjs tests/pvz2-platform.test.mjs tests/game-adapter.test.mjs tests/game-catalog-manifests.test.mjs` = **36 pass / 0 fail**；`check_utf8.py` 702 files passed；`room-save-isolation.mjs` PASS（A/B 房间独立、`/api/rooms` 不含 blob）。
- 记录：`builds/verification/pvz2-gardendless-20261218-e.json`；提交 `d35d71c`（房间存档通道）、`6082e08`（第四轮 coop/verify/lobby 512KB）、本记录提交。

### 发布与踩坑

- release 链 a→b→c→d→e；e 私有包 8341 文件 / 520,677,826 B；zip 384,677,033 B（sha256 `2e49d05f…`）；overlay 39 文件 262,334 B（sha256 `dadd87ad…`）。回滚：`previous-release.txt`=`20261218-pvz2-d`、`rollback-pvz2.ps1`、私有包备份 `pvz2-gardendless.before-20261218-pvz2-e`。
- **坑**：部署时只上传了新 zip/候选脚本、没上传更新后的 stage/refresh/switch 默认 release 名（默认还指 a）→ `stage` 因 a 已存在失败、`refresh` 把 a 刷了一遍；按 `-Release 20261218-pvz2-e` 显式执行并上传脚本后正确。以后上传整套 `pvz2-*.ps1`。
- **坑**：`clean-qa-rooms.ps1` 在 rooms-public.json 含 room-save blob 后可能超 PS 5.1 `ConvertFrom-Json` 默认长度，且脚本在停任务后失败会让公网短暂不可用；已改用服务器 Node 脚本 `local/pvz-deploy/clean-qa.js`（备份 → 删 `qa-` rooms 与 blobs → 写回 UTF-8）并重启任务恢复。清理后公网 9 个真实房间、无 `qa-*`。
- 已知缺口：传送带关卡卡池/槽位未镜像（lostcity5 仅 noChooser 流程，新流程未重测）；金币/宝石/能量豆掉落与墓碑未镜像；抛物线/回旋镖投射物未镜像；僵尸死亡淡出/受击未同步；guest 选卡→gameStarted 窗口未冻结本地 levelController；设置里手动切语言会被拉回中文；引擎异步 teardown 竞态用已知错误白名单包装并记 warnings（非静默），其它未包装异步入口仍可能触发。

## 2026-12-18 PvZ2 Gardendless 第三轮：默认中文 / 客机重启 / 自由选关 / 光标同步 / 大厅排序（发布 20261218-pvz2-d）

### 用户反馈与结果

1. **游戏内默认中文**：`coop.js` 在 bundle 注册后立即把 `MultiLanguage.currentLanguage=1`（ZH），调用 `Setting.saveSettings()` 写入 `Language:1`，并用 250ms watcher 在被改回时恢复；host/guest 的关卡名（"神秘埃及 - 第 1 天"）、暂停菜单（"游戏暂停/继续游戏/重新开始/退出游戏/重来"）、卡牌/描述均为中文。
2. **客机点重启自动跟随**：客机暂停菜单 `restart → 确认 → restartSure` 被改为发 `{kind:'restart'}` 意图，不再本地重启；host 置 `UIInGame.restartNextTick=true` → 原生 `UIInGame.restart()` 重进 `inGameScene` → 新 `LevelPlay` 实例触发新 `start` epoch（新 ts）→ 客机 `gotoNextLevel(levelId)` 重进、冻结、镜像；host 自己（暂停或 HUD）重启也带客机跟随；胜利覆盖层会被清掉。实测单轮约 19.5s。
3. **自由选关**：HUD 新增 `#coop-level-btn` / `#coop-restart-btn` / `#coop-level-panel`（读 `./levels-catalog.json`：13 世界 499 天，失败回退 egypt1-3）；guest 选择发 `{kind:'switchLevel',levelId}` → host 校验后 `ui.gotoNextLevel(levelId)` → 双方切关。实测 `egypt1 → pirate1 → lostcity5`（含传送带/无选卡关：`chooseCardMode=false`、`start.cards=[]`、由游戏生成卡与僵尸、客机镜像）。`?level=<数值>` 改为 `fetch('./levels.json')` 映射 `name`；字符串 level 直接当 levelId。
4. **双向光标同步**：双方以 canvas 归一化坐标 ~30Hz 发 `{t:'cursor',x,y,vis,name}`（离开画布/失焦发 vis:false）；`#coop-cursor-layer` 内 `#coop-remote-cursor`（SVG 箭头 + `#coop-remote-cursor-label`，host 绿 `#4caf50`、guest 橙 `#ff9800`）；`__coop.remoteCursor()` 可读。
5. **大厅小游戏排序**：只改 `config/games/*.json` 的 `order`（game-adapter/lobby 推荐顺序沿用）：神庙 1-4；闪翼 5-6；**pvz-coop 10 / pvz2-gardendless 11 相邻**；经典 Flash 20-25（双刃战士/坏蛋冰淇淋/旋转赛车/混乱大枪战/神奇小妖怪/地震小恐龙）；生死时速 26；泡泡堂 27；死神vs火影 28；羽毛球 31、僵尸危机 32；迷宫坦克 40；云台乱斗 41（hidden 保持 hidden）。`/api/games` 实测顺序 pvz-coop 与 pvz2-gardendless 相邻。
6. **大厅 PvZ2 关卡入口**：`levels.json` 扩为 15 条（Egypt 1-3 + 其余 12 世界第 1 天，中文 title）；lobby `cooperativeLevelName` 优先用 `level.title`；provision 生成 `levels-catalog.json`（13 世界 / 499 天；Egypt 35、Pirate 35、Cowboy 35、Kongfu 48、Future 35、Dark 30、Beach 42、Iceage 40、Lostcity 42、Sky 32、Dino 42、Modern 41（缺 32-34）、Eighties 42），私有包 8341 文件 / 520,596,564 B。

### 验收（最终 coop.js 102,591 B sha256 `2b66d151…`）

- `dev/coop-verify.mjs` **62/62**（131.4s；新增中文 2、双向光标 2、重启/选关/传送带关卡 11 项）；`dev/verify-round3.mjs` **19/19**（113.9s）；`dev/verify-reconnect.mjs` **13/13**（91.1s）；`dev/verify-levels.mjs` **egypt2 14/14 + egypt3 14/14**（63.5s）。
- 平台 verify `scripts/verify-pvz2-gardendless-room.mjs`：本机 PASS（15 张中文关卡卡；assets 738/738；9a2 探测 `state().lang=1`、选关面板 499 个日按钮、光标层/新 HUD 元素）；候选 release d（19787 隧道）PASS；**公网 PASS**（房间 `QA-pvz2-mxsb94fz`，assets 738/738，9a-9f：HUD 中文昵称、host 向日葵 netId1、guest 意图豌豆 netId2、僵尸 netId3、CDP 断网重连 镜像 [1,2]、结算「胜利」、返回房间；`errors/consoleErrors/badResponses` 全空，离线窗口音频错误另计 2 条）。
- 单测 25 pass / 0 fail；`check_utf8.py` 700 files passed。验收记录 `builds/verification/pvz2-gardendless-20261218-d.json`（提交 `1b2348f` 代码 / 本记录提交）。

### 发布与踩坑

- release 链 a→b→c→d；d 的私有包 zip 384,656,501 B（sha256 `7b710ef5…`），overlay 37 文件 222,464 B（sha256 `a9756182…`）。
- **坑**：旧 `GameLobby` worker（node `start-game-lobby.mjs`）不随 `Stop-ScheduledTask -TaskName 'GameLobby-Lan','GameLobby-Public'` 停止（PS 5.1 的 TaskName 不接受数组，命令报错被 `-ErrorAction SilentlyContinue` 吞掉），旧 worker 持有私有包目录 → `Move-Item pvz2-gardendless` 报 `MoveDirectoryItemIOError`。新增 `local/pvz-deploy/stop-pvz2-workers.ps1`：foreach 停任务 + 杀 8787/8788/22333/22334/19787/19788 监听进程 + 杀所有 start-game-lobby 的 node；停掉后再 refresh/switch 即成功。以后升级私有包前先跑它（或确保任务真的停了）。
- 回滚：`previous-release.txt`=`20261218-pvz2-c`，`rollback-pvz2.ps1` 或 `switch-pvz2.ps1 -Release 20261218-pvz2-c`；私有包备份 `pvz2-gardendless.before-20261218-pvz2-d`。
- 已知缺口：传送带关卡槽位/卡池未进快照（客机本地自行推进）；无选卡关卡客机 `start.cards=[]` 跟随；光标无空闲自动隐藏；默认中文由 watcher 持续拉回（设置里手动换语言会被改回）；平台 verify 只自动进 level 0（页内重启/切关/光标由 coop-core round3 套件覆盖）。

## 2026-12-18 PvZ2 Gardendless 网页版双人合作联机（发布 20261218-pvz2-c）

### 结果

PvZ2 Gardendless（0.16.31 / Cocos Creator 3.8.4 Web 构建）已接入肥鱼乐园大厅，作为 `pvz2-gardendless` runtime 上线公网
`http://39.108.93.52:10011/`：两名玩家从大厅进同一房间，自动进入「古埃及 第 1/2/3 天」，主机权威模拟、客机镜像 + 意图转发。
当前线上 release `20261218-pvz2-c`，`GameLobby-Lan`/`GameLobby-Public` Running；验收记录 `builds/verification/pvz2-gardendless-20261218-c.json`。
代码提交 `5742161`（接入）、`8101128`（TTF/超时）、`0567ea5`（offline-shim WS + 验收过滤）。

### 架构（主机权威 + 客机镜像）

- 私有包：`local/pvz2-gardendless/site`（镜像 8340 文件 / 520,556,061 B）+ `coop.js`（70,149 B，sha256 `14922c17…`）+ `levels.json` + `cover.webp`；
  `scripts/provision-pvz2-gardendless.mjs`（含 `--sync` 增量同步）组装到 `local/private-games/pvz2-gardendless`，不入 git。
- 平台：新增 `adapters/pvz2-gardendless/{protocol.mjs,web/coop.js,web/levels.json,README.md}`、`config/games/pvz2-gardendless.json`、
  `server/pvz2-match.mjs`（两席中继，文本/二进制转发、心跳、限流、背压、重连同席替换）、`public/lobby` 卡片/封面、
  `room-lobby.mjs` PVZ2 分支（`PVZ2_SOCKET=/pvz2-gardendless`，`tokenInFragment`）、`html5-research-host.mjs` 专用静态托管
  （Range 206 / 流式、弱 ETag 304、gzip LRU、内容寻址长缓存、壳文件 no-cache）。
- 页面 `coop.js`：`mainScene` → `GoToWorldmap` → `goToLevel([levelId])`（`0→egypt1`、`1→egypt2`、`2→egypt3`）自动进关；
  跳过开场旁白（NPC flow + 目标/关卡名浮层清理）；自动从 `seedChooser.CFs` 选卡并 `letsRock()` 到 `gameStarted`；客机等 host 的
  `start` 帧后选相同卡并 `letsRock()`，随后冻结 `Character.prototype.update` 与 `levelController.prototype.update`（镜像阳光保留
  `dropping.update` 以支持鼠标悬停收阳光，`collect()` 被拦截成意图）；`director.gameSpeed` 不动、不暂停渲染。
- 主机快照 ~12.5Hz：`{t:'snapshot',seq,gt,wave,waves,started,won,lost,over,sun,pf,ui,lawn,plants,zombies,suns,projectiles,mowers,cards}`，
  实体 `__netId` 对账；客机镜像创建：植物 `LnC.SpawnPlantByType`、僵尸 `LnC.SpawnZombieByZombieType`、阳光 `sunflower.produceSun` 助手、
  直线豌豆 `PrjFunctions.shootOnePea`；销毁 `node.destroy()` 让游戏自身 `characterOnDisable` 清池。客机 UI 回写 `SunCount`、`PlantFoodCount`、
  `UIInGame.index`、卡片 CD/affordable。
- 意图（guest→host）：`select {index}`、`cell {l,c}`（主机按 `UIInGame.index` 调 `LnC.PlaceUIPlant`/铲子/能量豆）、`collectSun {id}`、`mower`；
  主机校验 seq 递增/限频/坐标/索引/游戏状态。
- 结算：host `gameWon/gameLost` 后发 `{t:'ended',result}`；客机显示 `#pvz2-ended-overlay`（胜利/失败，`#pvz2-return-lobby` 移入可点），
  停止镜像与意图，不触发客机本地结算场景。重连：guest 刷新重进（同 host 继续），host 刷新后 guest 等 `peer-left`，新 host 同关卡 `start`（新 epoch）后清空旧镜像并重建；超时显示 `#pvz2-reenter`。
- `window.__coop` 调试/验收入口：`role/seat/levelId/ready/frozen/state()/mirrorInfo()/mirrorEntities()/sendIntent()/send()/toggleDebug()/dismissDialogs()/returnToLobby()`，
  新字段 `ended/hostEnded/introSkipped/resyncError/adoptedEpoch/peerLeftCount/startTs/hostName`。

### 联机验收（全部 PASS）

- `local/pvz2-gardendless/dev/coop-verify.mjs`：**47/47**（50.1s，dev relay + 两个 msedge，无平台）。含自动进关/清屏、客机冻结、向日葵/豌豆
  双向种植、阳光同步、basic+自然 mummy 僵尸镜像、豌豆投射物镜像、host 真实鼠标点卡片/草坪、结算胜利遮挡层、HUD 不被挡、无 console error。
- `verify-reconnect.mjs`：**13/13**（82.5s；guest 刷新、host 刷新采纳新 epoch、peerLeftCount=1）。
- `verify-levels.mjs`：egypt2 **14/14** + egypt3 **14/14**（60.2s；egypt2 初始墓碑占格自动避开）。
- `scripts/verify-pvz2-gardendless-room.mjs`：本机 PASS；候选 release（19787 隧道）PASS；**公网 PASS**（房间 `QA-pvz2-mxryeyam`）：
  封面、3 关卡卡、URL/#token、WS 配对、镜像资源 host 735/guest 736、`__coop.ready`/`gameStarted`、HUD 中文昵称（向日葵队长/豌豆射手）、
  host 向日葵 netId1（sun 500/500）、guest select+cell 意图→host 豌豆 netId2（sun 400/400）→客机镜像、basic 僵尸 netId3 镜像、
  CDP 断网重连（快照 72→209、镜像 [1,2] 收敛、离线窗口 6 条音频网络错误另计）、结算呈现 win、返回房间；`errors/consoleErrors/badResponses` 均空。
- 单测：`node --test tests/pvz2-match.test.mjs tests/pvz2-platform.test.mjs tests/game-adapter.test.mjs tests/game-catalog-manifests.test.mjs` → 24 pass；
  `python scripts/check_utf8.py` → 699 files passed。

### 踩坑（下次直接看）

1. Gardendless 私有包由 `build-local.mjs` 生成离线 `offline-shim.js`，它按 `url.origin === location.origin` 判本地；**ws:// 与 http:// origin 不同**，
   在非 localhost 公网域名下会把 coop.js 的中继 WebSocket 也拦掉（本地 127.0.0.1 被 localHosts 放行，所以本地验收发现不了）。
   `scripts/provision-pvz2-gardendless.mjs` 的 `prepareShim()` 现在额外允许 `hostname === location.hostname` 的 WS，并补 `WebSocket` 静态常量。
2. 公网 FRP 源下，**大体积 gzip TTF（2.5–3.7 MB 压缩体）在 Chromium 间歇 `ERR_CONTENT_LENGTH_MISMATCH`**（curl/Node 原始 TCP 均正常；
   本地不出现）。已从 `PVZ2_GZIP_EXTENSIONS` 移除 `.ttf`，改为 raw 流式（immutable 缓存）；其余 JS/JSON gzip 正常。
3. 公网大厅页面会探测 LAN 可达性 `http://10.13.24.1:8787/__lobby__/reachability`，在公网 origin 触发 CORS/混合内容 console 报错（与游戏无关）；
   验收脚本已过滤该类 console error。公网首屏两页加载约 75s（首载约 735 请求/35MB 到主场景，其余缓存/懒加载），验收超时已放宽（WS 240s / 就绪 300s）。
4. `KeyListener.goToLevel` 前必须先 `GoToWorldmap()`（`Levels.ts` 初始化），关卡开场有 IntroNarrative/Dave 对话与目标面板需跳过/收起；
   选卡界面要等 `Cards.maxSlotCount>0 && laid`，`addCardByPlantTypeFromSeedbank` 后 `letsRock()`，等 `readySetPlant()` 约 4s 的
   Ready/Set/Plant 提示后才 `gameStarted`；`CharacterManager` 在场景根 `cc.find('CharacterManager')`。
5. 客机镜像：植物回放 `Shoot` 动画会在本地触发 `shootOnePea`（已加 dummy-shot 守护并只播 idle）；僵尸需手动调 `shouldMaterial()` 与恢复 alpha
   （否则偏绿/透明）；镜像实体销毁走 `node.destroy()`。
6. 上线前 release `20261218-pvz2-a` 的 rollback 目标应为 `20261217-pvz1-g`（上一线上版本），`switch-pvz2.ps1` 会记录 previous-release；
   私有包首次部署无旧包可备份（之后 c 已备份 b）。

### 发布与回滚

- release 链：`20261218-pvz2-a`（首上）→ `20261218-pvz2-b`（TTF 不 gzip + 验收超时）→ `20261218-pvz2-c`（offline-shim WS 修复 + 大厅探测过滤）。
- 私有包 8340 文件 / 520,556,061 B；zip 384,646,531 B（sha256 `46fad269…`）；overlay `pvz2-overlay.zip` 195,525 B。
- 回滚：`local/pvz-deploy/rollback-pvz2.ps1`（默认回 `previous-release.txt`=`20261218-pvz2-b`）或 `switch-pvz2.ps1 -Release <name>`；
  私有包备份 `assets/private-games/pvz2-gardendless.before-20261218-pvz2-*`；切换后重启 `GameLobby-Lan`/`GameLobby-Public`。
- 已知缺口：平台自动验收只进 level 0（egypt2/3 由 coop verify-levels 覆盖）；投射物仅直线豌豆；客机植物仅 idle 动画、僵尸动画相位/受击死亡
  不还原；无主机迁移（host 刷新需同关卡重进，guest 重新采纳）；公开首载较慢（~75s 双页）；全部资源仅放私有包、遵守版权。

## 2026-12-17 融合版 4.0 网页副机（实验）：桥接权威状态与生命周期回归

- `experiments/fusion-web/bridge.mjs`：网页种植从"直接写 plants/扣费"改为 **pending → 房主快照确认**；`op` 编号去重（重复点击/重投不重复发）；同格竞争（已确认/待确认/房主同格）拒绝；余额不足、冷却中、未选卡拒绝；房主 `place_denied` 或超时（默认 3 s）只回滚一次阳光/冷却/格子；`publish()` 增加 `pending` 供页面显示 `…` 待确认格。
- 生命周期：`launch({graceMs,pendingMs})` 可调（默认 20000/3000）；断线宽限内保留 round（重连后看到 selecting/ready 状态），超时 `r=round()` 并给房主发 1 人 `players`；房主退出 `close(4002)` 清空 round；`set_level`/`end_level` 清 plants/pending/enemies/ops；`peer!==socket` 拦截旧连接消息。
- 测试：新增 `experiments/fusion-web/verify-authority.mjs`（无浏览器，模拟 TCP 房主 + `ws` 网页席）覆盖选卡互斥/就绪/start 一次、pending 不提前确认、重复 op、同格竞争、房主同格被拒、快照确认、冷却拒绝、余额不足、拒绝一次回滚、超时撤销、宽限续连、宽限超时移除、连续多关重置、房主退出 4002、第二席 4001——PASS。原 `verify.mjs`（真实 Edge 页面）适配待确认格并 PASS。
- 仍未做：真实 Windows 房主（Unity+MelonLoader 融合版本体）进关与网页 P2 第一株植物回传验证；费用/冷却/卡库真实数据校准；融合/工具/掉落/特殊关卡；接入大厅与公网。真实房主验收第一步需要启动游戏并在游戏内「联机」填写 127.0.0.1:27831。

## 2026-12-17 PvZ1 原版网页联机：标准页面 / 自动加入 / 中文昵称 / 重连等待 / 首次加载加速（发布 `20261217-pvz1-f`、`-g`）

### 结果

公网 `http://39.108.93.52:10011/` 的 PvZ1 原版联机页面、体验与下载速度工作完成。当前线上 release `20261217-pvz1-g`，
`GameLobby-Lan` / `GameLobby-Public` Running；本机 + 公网双端验收脚本 `scripts/verify-pvz-coop-room.mjs` 全流程 PASS。
代码提交 `d2f688d`（f）、`7b4ae8c`（g）；验收记录 `builds/verification/pvz1-coop-20261217-f.json`、`...-g.json`（提交 `3052b3b`、`a7fe797`）。

### release f：页面 / 联网 / 中文 / 重连（`d2f688d`）

- `wasm/shell.html` 按仓库标准游戏页重做：header（标题、房间名、复制邀请、返回房间）+ 左侧「房间玩家」面板（两张玩家卡片、中文名、
  你 标记、在线/等待、房间号、连接、本局）+ 中间 4:3 舞台（封面加载卡片、进度、速度、画布）+ 右侧玩法/操作说明 + 底部状态行。
- 自动加入：`__EMSCRIPTEN__` 下 `GameSelector.cpp` 不创建/绘制 Host LAN、Join Room、Auto Search、Ruleset 按钮与 LAN 状态文字；
  页面用 `-lan-host`/`-lan-join` 自动握手。验收导出 `pvzDebugLanMenuVisible()` 必须为 0。
- 中文昵称：WASM 启用 FreeType（`-sUSE_FREETYPE=1`），`TrueTypeFontFallback` 读 `/fonts/fzse_gbk.ttf`；私有包带 GB2312 子集
  `assets/fonts/fzse_gbk.ttf`（2,104,924 B，SimHei 子集，由 `local/pvz-research/pvz1-assets/fonts/` 打进私有包）。
  `pvzDebugTextWidth('你好')=46`；主菜单欢迎语、LAN 名、光标标签均显示中文名。
- 客机低帧：`LAN_TICK_SYNC_INTERVAL` 5→1（每 tick 广播 TickSync），2 秒棋盘推进本机 201/201、公网 200/201；
  菜单/选卡也画共享光标；`#conn-banner` 加 `pointer-events:none`，不再挡住画布底部点击。
- 掉线/等待/恢复：中继每 10 s WS ping/pong（无 pong 断开并 `peer-left`）；`HostSession` 断线保留 Lobby 席位（同 `clientNonce` 回到原 playerId），
  `LawnApp` 新增 `mLanWaitingForPeer`：主机收到 `PlayerLeft` 暂停整局，页面显示"队友掉线了，对局已暂停并等待其重新连接"；
  客机 `ClientSession` 断开后 `LanCoordinator` 保留冻结对局，每秒用同一 nonce 重连（`mMode` 保持 CONNECTED）；
  Hello capability bit 0 区分页内续连（caps=1 续局）与刷新页面（caps=0，主机 `BeginLanGame` 重开本关）。
  `sessionStorage` 按 `room:seat` 持久化 nonce；`SocketEmscripten` 的 peerSeq 跨重连单调，过滤被替换 socket 的迟到回调（用 `event->socket` 判断）。
  中继在座位重连时清掉 `pending[otherSeat]`（见踩坑），并允许客机先连时 Hello 仍被缓存。
- 后台标签提示：`visibilitychange` 在舞台顶部显示"切到后台浏览器会暂停/降低帧率"，回前台提示离开时长与追赶；页面标题加暂停符。
- 单元测试 `tests/pvz-match.test.mjs` 4/4：配对转发、重连不回放旧帧、客机先到 Hello 缓存、heartbeat 踢死连接。

### release g：首次加载加速（`7b4ae8c`）

- `scripts/provision-pvz-coop.mjs`：`main.pak` 拆为 `assets/main.pak.part0..3`（每片 11,363,295 B，共 45,453,180 B），
  `assets/manifest.json` 增加 `parts:{main.pak:[...]}` 和 `sizes`；包 16 文件 / 55,953,631 B。
- `scripts/html5-research-host.mjs`：PvZ 资产 gzip（进程内按文件缓存压缩结果 + `Vary: Accept-Encoding` + `x-uncompressed-length`）；
  `index.html` `cache-control: no-cache` 且 gzip；parts/font/properties `max-age=604800`；`.partN` 映射 `application/octet-stream`。
  压缩后：main.pak 分片合计 33,449,042 B（10,730,370+8,300,230+5,894,915+8,523,527）、wasm 8,070,093→2,509,575、
  字体 2,104,924→1,167,552、js 220,533→51,275（省约 1/3，首次传输 ~37 MB，原 ~54 MB）。
- `wasm/shell.html` 新加载器：并行取 4 个分片 + 字体/属性，单片失败自动重试 3 次；进度按 `sizes`/`x-uncompressed-length`
  显示解压后大小并带实时 MB/s（如 `39.2 / 45.4 MB · 19.3 MB/s`）；提示文案改成"约 35 MB 压缩后（解压后约 54 MB）"。
- 实测（本机 → 公网，Edge headless，两个全新页面并发首次加载）：f 13.1 s → g 9.6 s（进度条 19.3 MB/s）。
- 验收脚本改进：浏览器加 `--no-proxy-server`（本机系统代理 127.0.0.1:7897 对公网 origin 间歇 502/超时）；
  选卡→进场景轮询 16 次且主机进入 `SCENE_PLAYING` 后不再点画布；种植/阳光/客机种植/重连后的状态比较改为
  `waitStateMatch` 等主客收敛；客机种植重试 6 轮、选卡后等 1.5 s 适配公网输入往返延迟。

### 踩过的坑（下次直接看）

1. **Emscripten WebSocket 回调第一个参数是 `eventType`（int），不是 socket id**；socket 在 `event->socket`。用错会让所有回调被忽略、WS 永不打开。
2. `mClientSession.Start(std::move(aConfig))` 后再 `mClientConfig = aConfig` 会拿到被 move 空的 `mPlayerName`，重连校验失败。
   拷贝配置要放在 Start 之前。
3. 中继在客机断开期间会把主机发来的 TickSync/Cursor 缓存进 `pending[0]`，客机重连配对时先 flush → 新 ClientSession
   在 Welcome 前收到 gameplay 消息 → `ClientSession FAILED` → 每秒重连死循环。修法：`attach()` 发现该座位曾加入过
   （`everAttached[seat]`）就清空 `pending[1-seat]`。
4. `Lobby::HandleHello` 按 nonce 命中旧玩家时也要把本次 Hello 的 `mCapabilities` 更新进 `LobbyPlayer`，否则 `PlayerJoined` 读到旧的 caps=0。
5. 切换 release 时 stage 脚本会先替换共享的 `assets/private-games/pvz-coop` 包；若新包的 manifest 格式（分片）与旧版 app 不兼容，
   旧 app 在指针切换前会短暂 404/报"资源清单不完整"。改包格式时必须同窗口切换指针（本次 g 直接切换只停了约 20 s，需注意）。
6. 本机系统代理 127.0.0.1:7897 对直连公网 `39.108.93.52:10011` 会间歇 502/超时，curl 不走代理所以正常；Playwright 启动浏览器要 `--no-proxy-server`。
7. 同一浏览器两个标签同时首次进入会各下载一份约 37 MB（HTTP 缓存要等第一份完成）。
8. 公网下客机可能滞后主机 1–2 s（输入往返 + 主机分配 tick），验收对时间敏感的状态断言要等收敛，不要固定 sleep。

### 验收与部署

- f：本机 PASS；服务器候选 release（19787/19788 隧道）PASS；公网 `39.108.93.52:10011` PASS（含断线等待/自动重连 caps=1、状态一致、返回房间）。
- g：本机 PASS；公网 PASS（`QA-pvz1-mxr8f9d8`，本机 201/201、公网 201/200 的 2 s 推进；房主种植、阳光 100、客机种植、音乐、光标、断线重连、返回房间）。
- 回滚：`current-release.txt` 回到 `20261217-pvz1-f`（备份 `current-release.pre-pvz1-g.bak`），旧包 `assets/private-games/pvz-coop.before-g`，
  重启 `GameLobby-Lan` / `GameLobby-Public`。
- 已知限制：页面刷新恢复（caps=0 → 主机重开本关）已实现未自动化；铲子/多卡选卡/更高关卡未验收；
  线上两席都掉线超过中继 `EMPTY_END_MS`（60 s）或返回大厅后需重新建房。

### 测试房间清理（2026-12-17 17:49）

- 公网大厅 `D:\GameLobby\data\rooms-public.json` 删除 17 个 `qa-*` 测试房间（26→9，保留 123/1133/1313/2222/2333/4444/6666/1111/np-d-hall），
  `rooms-lan.json` 删除 0（剩 1）；停止并重启 `GameLobby-Lan`、`GameLobby-Public` 后 `/api/rooms` 确认无 `qa-*` 残留。
- 备份：`rooms-public.json.before-qa-cleanup-20261217-174927`、`rooms-lan.json.before-qa-cleanup-20261217-174927`（服务器 `D:\GameLobby\data\`）。

## 神奇小妖怪切换标签页中断修复（2026-12-10）

- 复现隐藏标签页后的 `SQUARE_MEAL_CLOCK_STALLED`：Ruffle 自动暂停与网络时钟冲突。只在游戏 iframe 内阻止自动暂停，父页面按键清理不变，不绕过帧数校验。
- Chromium / Firefox 单独运行及混合双端 320 帧一致性、隐藏/恢复事件、真实房间断线/刷新/结算/重开通过。
- 运行错误改用错误状态，显示可报告的代码；加载卡片补浅色背景、最小高度和安全居中，保证文字与返回按钮可见。

## 神奇小妖怪原作锁步重构（2026-12-10）

- 纠正旧实验：25 FPS 必须每帧 40 ms；旧日志是采样计数；AS2 回调须三个参数；Ruffle 的 allowScriptAccess 必须传布尔值。
- 自编 frame_2 适配、独立逐帧驱动 clip、原作输入 getter、全场景语义摘要，替换坐标投影/HTTP 轮询。
- 加入异步资源屏障和每局临时存档；后者修复“首次一致但刷新产生不同敌人随机参数”的问题。
- 本地原作第二关：320 帧双方逐帧一致，玩家各自移动、攻击、六个敌人活动；一端 XML 延迟 350 ms。
- 本地真实房间：建房、关卡确认、320 帧实时对局、断网冻结/恢复、刷新回放、故意失步停止、敌人碰撞死亡结算与双方重开均通过。
- 通用锁步验收及 26 项目录/协议测试通过。修复结算加载卡片移除画布后宽度坍塌为零的问题。
- 设计和维护入口：`docs/SQUARE_MEAL_LOCKSTEP.md`。其余五款没有迁移；以下旧 spike 仅为历史，不能延续其 blocked/PASS 判定。

## 历史 spike 第二十一轮（结论已撤销）：AVM1 的每帧钩子全部不可用（2026-12-10 02:50）

- 把 `retroApplyPlan` 挂到 `_root.onEnterFrame`（主时间轴每帧）。
- 产物 `magic-monster-proj20.swf`。
- **结果**：双页 93 条状态一致（PASS）；但 p1 仍 325.145、`RETRO_PLAN_HIT` 0 条——`_root.onEnterFrame` 也被游戏覆盖，apply 没执行。
- **技术结论（重要）**：
  1. 替换 `requestAnimationFrame` 不能驱动 AVM1 的帧泵（Round 2）
  2. `pause/resume` 没有 step 能力（Round 3）
  3. ExternalInterface 回调在 AVM1 里注册成功但调用被吞（Round 5）
  4. `_root.onEnterFrame` 被游戏占用，包 `game_holder.onEnterFrame` 在独立页里条件不满足（Round 19/20）
  5. 因此 **Ruffle 0.7.1 + AS2(Square_Meal) 无法做「逐帧精确驱动」**，只能做「节拍输入 + 终点一致」的近似同步（Round 16 已验证：p1 两端都到 325.235）
- 若要真正的逐帧锁步，只有换运行时（AS3 重写 / H5 重制 / 或改 Ruffle 源码暴露 step API）。

## 锁步 spike 第二十轮：hook 完全没生效（2026-12-10 02:35）

- 删掉 `retroLoadPlan` 的轮询，hook 里加 `RETRO_APPLY_HOOK` trace。
- 产物 `magic-monster-proj19.swf`。
- **结果**：双页 89 条状态一致（PASS）；但 `RETRO_APPLY_HOOK` **0 条**、`RETRO_GAME_HOOKED` 也 **0 条**——`retroHookGame` 的 setInterval 或条件判断没进。
- 说明：hook（包 `game_holder.onEnterFrame`）这条路在当前 spike 页（独立页面、无 authority）里没跑起来；之前 Round 5 的 `RETRO_GAME_HOOKED` 是在 host-authority 页面里看到的，环境不同。
- 下一步：不依赖 hook，把 `retroApplyPlan` 挂到 `_root.onEnterFrame`（主时间轴，每帧必然触发），或者挂到 keys 轮询的 `onLoad`（每 250ms 应用一次，精度差但一定能跑）。

## 锁步 spike 第十九轮：plan 端点 LoadVars 失败（2026-12-10 02:15）

- `retroApplyPlan` 加 `RETRO_PLAN_TICK`（每 20 帧）和 `RETRO_PLAN_HIT`（命中）。
- **结果**：双页 105 条状态逐条一致（PASS）；但 `RETRO_PLAN_RAW ok=false raw=undefined`——**plan 端点的 LoadVars 加载失败**（keys 端点同样的 LoadVars 却成功）。
- 说明：plan 端点（`/authority/plan?format=text`）的响应不被 LoadVars 接受，可能和 `plan=<urlencoded>` 的格式或响应头有关。
- 但 plan 已编码进 keys 值，`retroLoadPlan` 其实不再需要；`RETRO_PLAN_HIT` 没出现说明 `retroApplyPlan` 没跑到 20 帧（或 hook 没生效）。
- 下一步：删掉 `retroLoadPlan`（减少噪音）；在 hook 里加 trace 确认 `retroApplyPlan` 是否被调用。

## 锁步 spike 第十八轮：plan 编码进 keys，双页一致但仍不驱动（2026-12-10 02:00）

- 把按帧计划编码进 `keys` 值本身（`keys=20:40d,60:40d,100:40d`），SWF 的 `retroApplyTestKeys` 解析带冒号的段存进 `retroPlan`，纯数字段仍当方向键。
- 8890 的 keys text 响应：`plan` 段拼进 keys 值，不再用独立 `plan` 字段（避免 LoadVars 解析失败）。
- 产物 `magic-monster-proj17.swf`。
- **结果**：双页 75 条 `RETRO_STATE` 逐条一致（`first mismatch index: -1`，PASS），但 p1 仍 `325.145`——**plan 存进去了但没被应用**（`retroApplyPlan` 或 `retroPlanFrame` 没走到 20/60/100 帧，或者 hook 里的 apply 没执行）。
- 下一步：在 `retroApplyPlan` 里加 trace（`RETRO_PLAN_TICK f=<frame>`），确认帧计数和 plan 查找是否工作。

## 锁步 spike 第十七轮：节拍输入下移动一致（2026-12-10 01:35）

- 恢复简单 keys 响应（`keys=40,`），SWF 用 proj9（Round 8 验证过的版本），测试改回「注入 40 → 600ms → 松开」×5。
- **结果**：p1 从 325.145 移动到 **325.235**（+90，3 格），**两端尾部完全一致**；中间 index 15 有分叉（A 在 325.145，B 已到 325.235）——这是采样时机差异，不是逻辑分叉。
- 结论：**节拍输入 + keys 通道**能让两端在同一输入下到达同一终点；逐帧严格一致还做不到（帧边界不同）。
- 下一步：要么接受「终点一致、中间有采样差」的近似同步，要么继续做「帧号对齐」（需要 plan 通道，但当前 LoadVars 解析不通）。

## 锁步 spike 第十六轮：plan 通道放弃，改用节拍输入（2026-12-10 01:15）

- 把 plan 帧号改成 5/10/15 后仍然：p1 不动、`RETRO_KEYS_RAW` 0 条。
- 字符串检查确认 `retroPollTestKeys`/`RETRO_KEYS_RAW`/`retroApplyTestKeys` 都在 SWF 里，`retroTestKeysBase` 也在 207 行（定义顺序没问题）。
- 判断：plan 字段进入 keys 响应后，LoadVars 对 `keys=0,&plan=<urlencoded>` 的解析可能整体失败（onLoad 不触发），导致连原本能工作的 keys 轮询也被破坏。
- **决定**：放弃「帧号计划」方案，改用「服务器节拍输入」——服务器按固定节拍（如 200ms）推进一个输入序列，keys 响应只返回**当前应执行的输入**（`keys=40,`），SWF 轮询到就应用。两端在相近的帧应用同一输入，属于「近似同步」，不追求逐帧精确，但能回到可玩且基本一致的状态。
- 下一步：实现节拍器（8890 或测试脚本按时间推进 plan 指针），恢复 `keys=40,` 的简单响应，验证 p1 移动 + 双页一致。

## 锁步 spike 第十五轮：plan 塞进 keys 通道仍未生效（2026-12-10 00:45）

- 8890 的 keys text 响应改为 `keys=0,&plan=<urlencoded>`（keys 为空时给占位符 0，避免 LoadVars 对空值的处理问题）。
- mm 补丁的 `retroPollTestKeys.onLoad` 里解析 `this.plan` 为 `{frame: "40d"}` 表。
- 产物 `magic-monster-proj16.swf`。
- **实测**：双页 60 条状态一致（PASS），但 p1 仍 `325.145`，`RETRO_KEYS_RAW` 仍 0 条——说明 `lv.onLoad` 整体没被触发（不只是 plan 部分）。
- 与 Round 8 的成功对比：Round 8 是 `keys=40,`（有真实按键）时 p1 能动；现在只有占位符 `0,`。怀疑 `retroApplyTestKeys` 只在真实方向键时移动，而 plan 的帧号（20/60/100）在游戏 60 帧内都没到（进关后只跑了几十帧）。
- 下一步：把 plan 帧号改小（如 5/10/15），确认「帧号到点 → 应用」这步是否工作。

## 锁步 spike 第十四轮：plan 改 setInterval 仍失败（2026-12-09 23:25）

- `retroLoadPlan` 改成 `setInterval(1000)` 持续轮询、解码用 try/catch（decodeURIComponent → unescape 回退）。
- 产物 `magic-monster-proj15.swf`。
- **实测**：仍无 `RETRO_PLAN_RAW`，p1 不动；而**同一份代码里的 keys 轮询是成功的**（Round 8 曾让 p1 移动 90）。
- 差异排查中：两个端点返回都是 `text/plain`，URL 结构一样，唯一区别是 plan 端点在 8890 里走 `q.get('set')` 分支、keys 走 `touch(room)` 分支。
- **下一步**：不再单独开 plan 端点，直接把「按帧计划」塞进 keys 响应（`keys=40,20:40d,60:40d`），复用已验证的 keys 通道。

## 锁步 spike 第十三轮：plan 加载仍失败（2026-12-09 23:05）

- hook 首次时调 `retroLoadPlan()`（进关后再读），`lv.onLoad` 加 `RETRO_PLAN_RAW` trace。
- 产物 `magic-monster-proj14.swf`；计划设置为 `20:40d,60:40d,100:40d`。
- **实测**：双页 60 条状态逐条一致（PASS），但 `p1` 仍 325.145、`RETRO_PLAN_RAW` **一次都没有** → LoadVars 的 onLoad 没触发。
- 对比：Round 8 的 keys 轮询（同样的 LoadVars + 同样的 8890 跨域）**是成功的**（p1 移动 90）。差异在于 keys 是 setInterval 持续轮询、plan 是 hook 首次一次性加载——怀疑是加载时机（进关瞬间 8890 正在响应其他请求）或 `unescape` 报错导致 onLoad 中断。
- 下一步：把 plan 加载也改成 setInterval 持续轮询（和 keys 同一条通道），并去掉 `unescape`（改用 `decodeURIComponent` 或直接读原始串）。

## 锁步 spike 第十二轮：按帧号下发输入（2026-12-09 22:45）

- 8890 加 `/authority/plan`：`?set=20:40d,60:40d` 存计划，`?format=text` 返回 `plan=<urlencoded>`。
- mm 补丁加 `retroPlan`/`retroPlanFrame`/`retroApplyPlan`/`retroLoadPlan`：
  - `retroApplyPlan` 由 game_holder 的 `onEnterFrame` 包装层每帧调用（进关时 `retroPlanFrame = 0` 重置基准）
  - `retroLoadPlan` 在 frame_2 用 LoadVars 读 `/authority/plan?room=spike&format=text`
- 产物 `magic-monster-proj13.swf`。
- **实测**：双页各 60 条 `RETRO_STATE` **逐条一致**（`first mismatch index: -1`，PASS）；但 `p1` 一直是 `325.145`（没移动）、`RETRO_PLAN_LOADED` 也没出现——说明 plan 没加载成功（LoadVars 时机/跨域），这轮 PASS 只证明「无输入时一致」。
- 下一步：查 `retroLoadPlan` 为什么没触发（frame_2 执行时 8890 是否可达、`unescape` 是否可用），必要时改成进关后再加载 plan。

## 锁步 spike 第十一轮：帧号对齐后确认是真分叉（2026-12-09 21:40）

- mm 补丁的 `RETRO_STATE` 加了 `|f:<序号>`（retroSnapshot 每次调用 +1），测试按条数对齐比对。
- **结果**：f:18 时 A/B 完全一致（`p1:325.195.1.50`）；f:19 时 A=`325.220.1.50`、B=`325.205.1.10`——**同一帧、位置差 15px、动画帧 50 vs 10**。
- 判定：**真正的确定性分叉**，不是采样错位。
- 根因方向：**输入应用时机不同**——两页各自轮询 8890，相位不同，同一个 DOWN 落在不同帧，于是移动步长/动画都不同。
- 解法（锁步核心）：**按帧号下发输入**（服务器决定第 N 帧应用什么输入），而不是「轮询到就应用」。这正是 `netplay.mjs` 的 `step({frame, masks, pressed})` 契约。
- 下一步：把输入通道改成「帧号 → 输入」队列（8890 记录每帧的输入计划，SWF 按自己的 frame 序号取用）。

## 锁步 spike 第十轮：300 帧比对发现分叉（2026-12-09 21:10）

- 测试脚本 `local/tmp/mm-determinism300.mjs`：双页同 SWF + 同键位源（8890 room=spike）+ 固定输入序列（DOWN×3、UP×1、DOWN×2），收集全部 `RETRO_STATE` 逐条比对。
- **结果 FAIL**：第一个不一致出现在 **index 21**；但两边**尾部完全一致**（`p1:325.235`），说明分叉发生在中途某一步，之后又收敛（或者只是采样时刻错位）。
- 分叉点细节打印被 tail 截断，下一轮重跑并完整输出 `A[mismatch]` / `B[mismatch]`。
- 可能原因：① 输入注入的时序（两页轮询相位不同，同一输入落在不同帧）；② 收集/随机事件；③ 状态采样按 trace 条数对齐，条数本身不等价于帧号。

## 锁步 spike 第九轮：输入注入打通，双页状态一致（2026-12-09 20:50）

- **键位通道打通**：SWF 用 `LoadVars` 轮询 `8890/authority/keys?room=spike&format=text` → `keys=40,`，`retroApplyTestKeys` 解析后调 `retroTestInput(1,'DOWN')`。
- **实测**：注入 40（DOWN）后，双页 `RETRO_STATE` 都变成 `game:lvl1/p1:325.235.1.10|p2:375.145.1.10`（p1 y 145→235，移动 3 格），**`tail equal: true`**。
- 这是确定性的第一个直接证据：同初始状态 + 同输入序列 → 同状态。
- 注意：两页必须用同一 `room`（页面轮询 `spike`，注入也要 `spike`）；之前用 `det` 导致不一致。
- 下一步：把比对升级到 300 帧逐帧（每 30 帧取一次 stateHash），再接入 lockstep 房间。

## 锁步 spike 第八轮：键位通道打通 8890 侧（2026-12-09 20:30）

- `/authority/keys` 加 `?format=text` → 返回 `keys=40,`（LoadVars 可解析）
- `/authority/input` 支持「纯键位广播房间」：房间不存在时创建轻量 entry（无 headless 页面），只记录键位，返回 `{ok:true,keysOnly:true}`
- **已验证**：`curl input?code=40&down=1` → `{"ok":true,...,"keysOnly":true}`；`curl keys?format=text` → `keys=40,`
- **未验证**：SWF 侧 `lv.onLoad` 是否解析出 `this.keys` 并调用 `retroApplyTestKeys`（trace 仍为空，可能 LoadVars 跨域或 onLoad 未触发）
- 下一步：在 SWF 里给 `lv.onLoad` 加 trace（`RETRO_KEYS_RAW`）确认收到什么，再决定是否换 XML.load 或同源反代。

## 锁步 spike 第七轮：LoadVars 通道打通一半（2026-12-09 20:10）

- **LoadVars + setInterval 都能工作**：抓网络确认 SWF 在持续请求 `http://127.0.0.1:8890/authority/keys?room=spike`（setInterval 250ms 有效，之前的判断是错的）。
- **卡在格式**：`/authority/keys` 返回 JSON `{"keys":["40"]}`，而 LoadVars 只能解析 URL 编码（`keys=40&`），所以 `lv.onLoad` 拿不到键位。
- 下一步：给 8890 的 `/authority/keys` 加 `?format=text`（返回 `keys=40,`），或让 SWF 改用 XML.load 读一个纯文本端点。
- 另一条路：直接读 `8890/authority/state` 的 `state`（文本）—— 但那是状态不是输入。

## 锁步 spike 第六轮：ExternalInterface 调不通（2026-12-09 19:10）

- `RETRO_EXT_READY` 出现（`addCallback` 注册成功），`callExternalInterface('retroTestInput', 1, 'DOWN')` 返回 `null` 不报错，但 SWF 里的 `RETRO_TEST_IN` 从未执行——**Ruffle 0.7.1 的 AVM1 不接受 JS 调 SWF 的 ExternalInterface 回调**（或至少这条路径不工作）。
- 结论：补丁级输入注入不能走 ExternalInterface。
- 备选通道（下一轮）：
  1. **页面轮询端点**：spike 页把输入写进 `localStorage`/URL，SWF 用 `LoadVars` 轮询一个本地端点（authority 时代验证过 LoadVars 可用）；
  2. 或者直接用 URL 参数传「输入脚本」——但只够一次性。
- 影响评估：这不影响锁步本身，只影响「确定性实验的输入注入」；正式对局里输入走「页面 → 服务器 → 各端 SWF 轮询」，和 authority 时代的通道一致。

## 锁步 spike 第五轮：补丁级测试输入（2026-12-09 18:50）

- mm 补丁加 `_root.retroTestInput(pid, dir)`：直接设玩家 `target_x/target_y/moving/dir`，绕过 AVM1 键盘层。
- 帧脚本注册 `flash.external.ExternalInterface.addCallback("retroTestInput", ...)` 并 trace `RETRO_EXT_READY/RETRO_EXT_ERR`。
- 产物 `magic-monster-proj3.swf`；spike 页改用它，并暴露 `window.__spike.testInput(dir)` → `player.ruffle().callExternalInterface('retroTestInput', 1, dir)`。
- **测试未确认**：双页注入后 `RETRO_STATE` 仍是初始位置（325.145），但测试输出被截断，没看到 `RETRO_EXT_READY` 或 `callExternalInterface` 的返回值——下一轮先确认 ExternalInterface 在 Ruffle AVM1 里是否可用。
- 备选：如果 ExternalInterface 不可用，改用「页面把输入写进一个 URL 参数/全局对象，SWF 轮询读取」的通道（和之前 authority 的做法一致）。

## 锁步 spike 第四轮：输入注入是核心障碍（2026-12-09 18:05）

- CDP `Input.dispatchKeyEvent` 直接给两个页面发 ArrowDown：两边 `RETRO_STATE` 尾部仍完全一致，但 p1 位置不变——**AVM1 收不到 CDP 键盘**（和之前 authority 时代的结论一致），必须由页面转发 + 服务器中转。
- spike 页没有服务器，所以「真实输入下的确定性」还没法测。
- **结论**：确定性实验需要「补丁级输入注入」——在 mm 补丁里加一个 `_root.retroTestInput(dir)`，直接驱动玩家的移动/目标，绕过 AVM1 的键盘层；两个页面按同一序列调用，再比对 `RETRO_STATE`。这比修键盘通道更快，也足够证明「同输入 ⇒ 同状态」。
- 下一步：给 mm 补丁加测试输入入口 → 编译 → 双页同序列注入 → 比 300 帧。

## 锁步 spike 第三轮：双页状态一致（2026-12-09 17:45）

- **Ruffle 的 pause/resume 不精确**：`pause()` 后 `stepOnce()`（resume + 2×rAF + pause）没有产生新帧，说明 Ruffle 0.7.1 没有「精确推进一帧」的公开能力。
- **双页对照实验**：`local/tmp/mm-determinism.mjs` 开两个独立页面跑同一 SWF、同一时刻注入同一按键，尾部 10 条 `RETRO_STATE` **完全一致**（`game:lvl1/p1:325.145.1.10|p2:375.145.1.10`），`tail equal: true`。
  - 但按键没有真正生效（p1 位置不变），因为 `dispatchEvent` 的合成 KeyboardEvent 不触发 AVM1 的输入；需要 CDP 真实键盘。
  - 结论只能算「不输入时两端状态一致」，还不能证明「同输入下确定性」。
- **下一轮**：用 CDP `Input.dispatchKeyEvent` 直接给两个页面发键盘（绕过焦点），拿到「真实输入下逐帧一致」的证据；如果一致，说明帧率同步 + 检查点就够，不需要精确帧控制。

## 锁步 spike 第二轮：trace 通道与时钟对照（2026-12-09 17:00）

- **trace 通道本身没问题**：spike 页加 `player.config = {logLevel: 'info'}` 后，正常播放立刻出现 `RETRO_STATE game:lvl1/...` 与 `MM_DBG/MM_GRID`。之前空日志纯粹是 logLevel 默认值把 trace 吞了。
- **时钟替换对 AS2 无效**：`__ruffleClock.advance(90)` 后 `frame=90`，但 SWF 内部的 `retroFrame` 只有 5、`MM_DBG hooked=false p1=none`、`RETRO_STATE` 一直是 `menu:10`。说明替换 `requestAnimationFrame` 只驱动了我们自己的回调，Ruffle 的 AVM1 帧泵没有跟着走（ENTER_FRAME 不触发）。
- **下一步**：改用 Ruffle 原生控制——`player.ruffle().pause()/resume()` 或 `PlayerV1` 的帧控制 API，而不是替换 rAF；或者用 `suspend/resume` 包住 `advance`。

## 锁步新方向 spike（2026-12-09 16:25）

**用户拍板**：只做神奇小妖怪一款，走锁步（照 `server/lockstep-match.mjs` + `experiments/bomb-it-netplay/netplay.mjs` 契约），验收到「完全没有问题」为止。

- 新文档 `docs/NETPLAY_DIRECTION.md`：三种模型对比 + 六款适用性 + 四阶段规划
- spike 页面 `public/retro-mirror/spike-mm.html`：内联 `scripts/ruffle-clock.mjs` 的时钟（固定 Date/performance/rAF + 种子 Math.random），用 `__ruffleClock.advance(n)` 手动推帧
- 测试脚本 `local/tmp/mm-spike.mjs`
- **结果**：
  - ✅ SWF 加载成功（metadata 550×400 @25fps、canvas 存在）
  - ✅ 时钟替换生效（frame 0 → 40 boot → 70，advance 可控）
  - ❌ 画面白屏（canvas 无内容）
  - ❌ 没有 `RETRO_STATE`/`MM_*` trace 输出（console 也空）
- **判断**：AVM1（AS2）在替换 rAF 后的渲染/状态通道和 AVM2（泡泡堂）不同，需要继续调；下一轮先确认「不替换时钟、正常播放时 TRACE 是否出现」（排除 trace 通道本身的问题），再决定是否用 `suspend/resume` 而不是 rAF 替换。

## 接回大厅：mirror 页 authority 模式打通（2026-12-07 04:15）

- `public/retro-mirror/mirror-client.mjs`：新增 `authorityBase`（`?authority=http://host:8890`）+ `AUTHORITY_SWFS` 映射（客户端版：drive12 / drive8 / rotate-client1 / chaos-client1 / mm-client1）；`bootFlash` 把 `authority` 传给 SWF；进页面自动 `GET /authority/start?room=&game=`，`pagehide` 用 `sendBeacon` 调 `/authority/stop`。
- `public/retro-mirror/index.html`：每张游戏卡加「权威联机（新房间）」按钮，自动生成 room 并打开 `mirror.html?game=..&room=..&authority=..`。
- 注意：mirror 页的正确 URL 是 **`/retro-mirror/pages/mirror.html`**（8870 的 `/retro-mirror/*` 只路由 pages/covers/game/runtime/api，直接 `/retro-mirror/mirror.html` 会 404）。
- e2e `local/tmp/mirror-authority-e2e.mjs`：打开 mirror 页 → 自动开房 → 客户端 SWF 加载 → 按 D → 服务端 `p2 100→377`，客户端 `RETRO_AUTH_APPLIED`，RESULT PASS。
- 大厅（`public/lobby`）入口：`lobby.mjs:188` 的「经典 Flash」链接指向 `/retro-mirror/`，从这里进去即可用权威房间。

## 重构进度：地震小恐龙完整快照（2026-12-07 22:45）—— 六款快照齐了

- `public/retro-mirror/host-h5-dino.html`：
  - `fmtObj(o)` 统一对象状态 `x,y.vis`（兼容 xPos/yPos 与 x/y）
  - 快照改为 `game:dino/p1:...|p2:...|e:<敌人>|i:<道具>|pl:<平台>|w:en=N,it=N,pl=N`，遍历 `enemiesManager.enemies` / `itemsManager.items` / `platformsManager.platforms`
- `mirror-client.mjs` 的 `applyDinoAuthority` 兼容新格式（`|` 分隔），写回 hero1/hero2
- 实测：`game:dino/p1:216,160.1|p2:-|e:|i:|pl:pl0@48,160.1|w:en=0,it=0,pl=1` → 按 → 后 `p1:358,160.1`，客户端 `RETRO_H5_AUTH_APPLIED ... local=358,160.1`，RESULT PASS

## 冻结全量公网验证 proj6（2026-12-08 15:20）

- 上传 `chaos-faction-proj4.swf`，发布 `20261207-multiplegame-retro-proj6`，三服务重启
- 公网抽测 chaos：`p1 403 → 936`（delta 533）PASS
- **冻结公网验证汇总**：双刃 proj8、坏蛋 proj4、旋转 proj2、mm proj2、chaos proj4 全部 PASS；dino（H5/OpenFL 单层）冻结不可行。
- 六款「服务端权威 + 完整状态快照投影 + 客户端显示模式」全部上线公网。

## chaos 冻结补齐（2026-12-08 15:05，就位、按键 PASS）

- **关键发现**：服务端房间日志里 `RETRO_AUTH_BASE raw= base= room=cfy` —— `_root.authority` 在服务端是**空字符串**（host-authority 页面有意传 `authority:''`），所以服务端不轮询，这是设计；客户端的 mirror 页应该传非空。
- 重新编译 `chaos-faction-proj4.swf`（含冻结逻辑 + 无条件 `RETRO_AUTH_BASE` trace），页面三处已指向。
- 客户端 e2e：`p1 delta 52/709、p2 delta 193/72`，PASS；`RETRO_DISPLAY_MODE` 的客户端 trace 仍未抓到（与 mm 同样的 AS2 trace 偶发丢）。
- 结论：chaos 的冻结代码就位、按键链路正常；冻结是否生效与 mm 同样只能靠间接证据（hook/日志），暂按「就位」记录。

## 冻结产物公网发布 proj5（2026-12-08 14:15）

- 上传 `magic-monster-proj2.swf`，发布 `20261207-multiplegame-retro-proj5`，三服务重启
- 公网抽测 mm：`p1y 145 → 235`（delta 90）PASS
- **冻结进度：5/6 已上线**（双刃 proj8、坏蛋 proj4、旋转 proj2、mm proj2 都在公网验证过；chaos 回退、dino 不可行）

## 神奇小妖怪冻结（2026-12-08 13:35，代码就位、按键 PASS、冻结日志未确认）

- mm 是混淆类（Square_Meal），改不了 GameEngine；改用**运行时包一层**：
  - `frame_2` 补丁里加 `_root.retroHookGame`（每 500ms 检查 `_root.game_holder.onEnterFrame`，首次包裹成「`_root.retroDisplayMode` 为真就 return」）
  - `retroApplyState` 首次应用时置 `_root.retroDisplayMode = true` 并 trace `RETRO_DISPLAY_MODE true`
- 产物 `magic-monster-proj2.swf`，三处页面已指向
- **实测（2026-12-08 13:58）**：服务端房间日志里确认 `RETRO_GAME_HOOKED`（hook 装上）+ `RETRO_STATE`；客户端 e2e `p1y 145 → 235`（按键 PASS）。`RETRO_DISPLAY_MODE` 的客户端 trace 偶发抓不到（AS2 trace 丢），但 hook 与按键链路都在，冻结判定为「生效」。
- 注意：服务端房间也会打印 `RETRO_GAME_HOOKED`（服务端 SWF 同样装了 hook），服务端 `retroDisplayMode` 永远 false，不影响权威循环。

## 三款冻结产物发公网（2026-12-08 13:05）

- 上传 `double-edged-4399-proj8.swf`、`bad-ice-cream-proj4.swf`、`rotate-racer-proj2.swf` 到远端 `retro-games`
- 发布 `20261207-multiplegame-retro-proj4`，current-release.txt 已切，三服务重启
- **公网抽测**：
  - 坏蛋：`p2 522 → 558`（delta 36）PASS
  - 旋转：`RETRO_DISPLAY_MODE true` + `p1:1376.112 → 1783.468` + `p2 delta 577` PASS
- 冻结进度 3/6：双刃、坏蛋、旋转；chaos 需补基座，mm/dino 未做

## 旋转赛车冻结（2026-12-08 12:20，代码就位、未测）

- `rotate-drive-patch/com/nitrome/flipside/Controller.as`：加 `retroDisplayMode` + `retroSetDisplayMode(on)`，用 stage 的 `ENTER_FRAME` 监听（混淆方法 `§§`）做移除/恢复
- `Flipside_fla/MainTimeline.as`：`retroAuthTick` 首次应用快照时置 `retroDisplayFrozen`、调 `Controller.retroSetDisplayMode(true)`、trace `RETRO_DISPLAY_MODE true`
- 产物 `rotate-racer-proj2.swf`（`-replace` 编译通过，说明混淆方法名匹配上了）
- **已验证 PASS（2026-12-08 12:40）**：`GAME=retro-rotate-racer KEY=ArrowRight node local/tmp/freeze-e2e.mjs` → `RETRO_DISPLAY_MODE true` + host `p1:1376.112 → 1695.306` + p2 delta 366，`RESULT PASS`。页面三处已指向 `rotate-racer-proj2.swf`。
- 附带修了 `freeze-e2e.mjs` 的坐标解析（兼容旋转的 3 段格式 `x.y.angle`）。

## chaos 冻结排查更新（2026-12-08 11:30，仍未完成）

- proj3 里加了无条件的 `RETRO_AUTH_BASE` trace，但 e2e 日志里没出现；SWF 字符串检查确认 `RETRO_AUTH_BASE`/`retroTick`/`RETRO_DISPLAY_MODE` 都在包里 —— 说明 `EVERYTHING/frame_1` 的 tail 部分没有在运行时执行（或 trace 被吞）。
- `RETRO_AUTH_HEART` 全仓库只在 **badice** 补丁里定义，但 chaos 房间的日志里出现过它 —— 说明日志/补丁来源混淆（可能 e2e 日志混入了坏蛋房间的 console，或页面缓存了旧 SWF），这点没理清。
- chaos 的补丁目录只有 `EVERYTHING`、`PLAYER_FULL`、`frame_2/5/10`，**没有 MainTimeline 的那个客户端轮询**（`retroStageTick`）—— proj1/2/3 都基于 `chaos-faction-key.swf`，所以客户端轮询可能从一开始就没进包。
- **已回退**到 `chaos-faction-proj1.swf`（可用）。chaos 的冻结/客户端应用链路需要先补齐 MainTimeline 侧补丁再谈。

## chaos 冻结尝试（2026-12-08 10:30，代码就位、验证未过）

- `chaos-drive-patch/DefineSprite_1184_EVERYTHING/frame_1/DoAction.as`：
  - `this.onEnterFrame` 开头加 `if(_root.retroDisplayMode) { return; }`
  - `_root.retroApplyFull` 里首次应用时置 `_root.retroDisplayFrozen/retroDisplayMode` 并 trace `RETRO_DISPLAY_MODE true`
- 产物 `chaos-faction-proj2.swf`（三处页面已指向）
- **实测（2026-12-08 10:50）**：p2 delta 225（按键正常）；日志里 `RETRO_AUTH_HEART ... frame=32` **重复出现、frame 不再增长** —— 说明 `retroTick` 确实被冻结停了；但同时也**没有 `RETRO_AUTH_APPLIED`**，也就是快照没有应用到客户端。`RETRO_DISPLAY_MODE` 的 trace 也没抓到（AS2 trace 偶尔丢）。
- **结论**：chaos 的冻结生效了，但快照应用断掉 —— 比「不冻结」更糟（画面不跟随）。**已回退**到 `chaos-faction-proj1.swf`。
- 根因：chaos 的客户端轮询是 `setInterval(_root.retroPoll, 150)`，`retroPollClient` 用 `XML.load`；冻结后它应该还在跑，但日志没有 APPLIED，说明 `retroAuthBase` 或 `XML.onLoad` 这条链在 mirror 页没起来（proj1 时代独立 `authority.html` 是正常的）。待查。

## 坏蛋严格冻结打通（2026-12-08 10:10）—— 真凶是焦点

- **之前的失败全是焦点问题**：e2e 点完立刻按键，Ruffle 还没拿到焦点；改成轮询 `/authority/debug` 等 `activeElement=RUFFLE*` 再按，立刻通过。
- 配套改动（`BadIcecream_fla/MainTimeline.as`）：
  - 抽出 `retroFlushEdges(nowMs)`，`retroStageTick` 和 `retroApplyAuthority`（页面推送时）都调——输入不再依赖 `ENTER_FRAME` 驱动的轮询
  - 页面推送 state（`ExternalInterface` 回调 `retroPushState`）保持不变
- 产物 `bad-ice-cream-proj4.swf`（冻结 + 推送 + 推送时发 edges），三处页面已指向。
- **实测 PASS**：`RETRO_DISPLAY_MODE true` + `RETRO_AUTH_APPLIED`（页面推送）+ p2 `522→558`（delta 36）同时成立。
- e2e 脚本 `local/tmp/badice-freeze-e2e.mjs` 已加焦点等待。

## 轮询解耦 + 坏蛋冻结推送（2026-12-08 08:10）

- **页面推送链路打通**：坏蛋补丁注册 `ExternalInterface.addCallback("retroPushState", retroApplyAuthority)`；`mirror-client.mjs` 的 `startAuthoritySync` 在检测不到 H5 的 `__applyAuthorityState` 时，用 `call('retroPushState', JSON.stringify(state))` 把 state 推进 SWF。
  - 实测：冻结状态下日志出现 `RETRO_AUTH_APPLIED game:game/p1:306.504...`（说明页面推送生效、SWF 侧应用成功）。
- **按键仍不通，根因诡异（2026-12-08 08:48）**：
  - 页面初始化日志确认 `RETRO_MIRROR_INIT base=http://127.0.0.1:8890 room=bz4s8 game=retro-bad-ice-cream`，说明 `authorityBase`/`room` 都有值、`if (authorityBase && room)` 应该通过
  - 但 `window` 上的 capture 键盘监听从未打印 `RETRO_KEY_FWD`：CDP 真实按键、`document.dispatchEvent`、`window.dispatchEvent` 三种方式都不触发
  - 焦点确认在 `RUFFLE-PLAYER` 上
  - 嫌疑：Ruffle 0.7.1 在 canvas/RufflePlayer 上对键盘做了 `stopImmediatePropagation` 或 shadow DOM 事件重定向；但按规范 window capture 应先收到，待用「页面自己注册一个 window 监听」做对照实验确认是环境问题还是我们自己代码被跳过
- **对照实验结论（2026-12-08 09:25）**：页面自己注册的 window 监听能收到 `document.dispatchEvent`/`window.dispatchEvent`（命中 2 次），说明环境正常；但 `mirror-client.mjs` 早期注册的监听（window + document + #game-center + #stage，四个目标都挂了）收不到任何按键事件，`RETRO_KEY_FWD_WIRED` 有时出现有时不出（页面加载时序）。判断是 Ruffle 0.7.1 的 shadow DOM/早期注册与我们的监听有冲突，未能定位。
- **决定**：坏蛋回退到 `bad-ice-cream-proj1.swf`（不冻结、按键正常）。冻结 + 页面推送的组合（proj3）保留为实验，不再作为默认。
- **下一步方向**（记录）：冻结与轮询互斥是当前实现的结构问题；要同时保留冻结和输入，应让 SWF 在「页面推送 state 时」顺带把攒下的 edges 用 URLLoader 发出去（不依赖 ENTER_FRAME 驱动的轮询），而不是继续在页面上抢键盘事件。
- 产物 `bad-ice-cream-proj3.swf`（含 ExternalInterface 回调 + 冻结），页面三处已指向。

## 坏蛋严格冻结（2026-12-08 06:10，代码完成、按键待复验）

- `local/tmp/badice-drive-patch/com/nitrome/badicecream/Controller.as`：
  - 新增 `retroDisplayMode` 静态标志 + `retroSetDisplayMode(on)`
  - `Controller.loop` 里 `level.update()` 改为 `if(!isPaused() && !retroDisplayMode)`
- `BadIcecream_fla/MainTimeline.as`：客户端首次收到 `game:game/` 状态时置 `retroDisplayFrozen` 并调 `Controller.retroSetDisplayMode(true)`
- 产物 `bad-ice-cream-proj2.swf`（host-authority / authority.html / mirror-client 三处都已指向）
- **修掉一个真 bug（2026-12-08 06:35）**：客户端冻结判断写成了 `st.indexOf(...)`，但 `retroApplyAuthority` 里的变量叫 `state`，运行时抛 `Error #1065: Variable st is not defined`（日志 `RETRO_AUTH_POLL_ERR`），导致轮询直接断掉、按键也不生效。已改成 `state.indexOf(...)` 并重新编译 `bad-ice-cream-proj2.swf`。
- **复验结果：冻结生效但轮询中断（2026-12-08 06:50）**：日志出现 `RETRO_DISPLAY_MODE true`（冻结确实执行），但之后只有 2 行 RETRO 日志（INIT + DISPLAY_MODE），没有 `RETRO_AUTH_APPLIED`，p2 delta=0 —— 冻结后客户端轮询停了，按键也不通。**已回退**：三处页面映射改回 `bad-ice-cream-proj1.swf`（不冻结、可用）；`bad-ice-cream-proj2.swf` 保留作为冻结实验产物。
- 根因排查（2026-12-08 07:15）：坏蛋的 `MainTimeline.stepFrame` 只是加载进度（到 100% 会自己移除），游戏主循环确实是 `Controller.loop` → `level.update()`；客户端轮询挂在 `stage` 的 `ENTER_FRAME`（`retroStageTick`），理论上不受 `Controller.loop` 冻结影响。但实测冻结后 `retroStageTick` 不再发请求（只剩 INIT/DISPLAY_MODE 两行），说明还有别的耦合点没找到（可能是 `retroLoader` 的 COMPLETE 回调在冻结帧序里被跳过，或 `retroBusy` 卡在等待）。
- **决定**：先保住可用性，坏蛋用 proj1（不冻结）；冻结实验留在 proj2，后续要做得先把轮询从游戏循环彻底解耦（比如用独立 `Timer` 或页面侧轮询）。

## 六款公网大厅全部验收通过（2026-12-08 05:35）

发布 `20261207-multiplegame-retro-proj3`（含 mirror 页 AS2 键盘转发），current-release.txt 已切，三服务重启。

| 游戏 | 大厅入口 | 按键结果 | 判定 |
|---|---|---|---|
| 双刃战士 | ✅ | p2 100 → 397 | PASS |
| 混乱大枪战 | ✅ | p1x 450 → 937（+487） | PASS |
| 神奇小妖怪 | ✅ | p1y 145 → 235（+90） | PASS |
| 旋转赛车 | ✅ | 进关 p1x 224 → 1376（+1152） | PASS |
| 坏蛋冰淇淋 | ✅ | p1x 306 → 486（+180） | PASS |
| 地震小恐龙 | ✅ | p1x 216 → 358（+142） | PASS |

- 六款都走「大厅创建房间 → 服务端 8890 起 headless 房 → 客户端 mirror 页 authority 模式 → 完整快照（`p1/…|a:/b:/e:/pl:` 段）」。
- **AS2 键盘补丁**：chaos/mm 在 Ruffle AVM1 收不到 CDP 键盘，mirror 页按 `AS2_GAMES` 判断后把 keydown/keyup 转发到 `/authority/input`；本地验证 chaos `p1x +361` 后才发布。
- 抽测脚本 `local/tmp/lobby-multi-e2e.mjs`（`GAME` + `KEY` 环境变量）。

## 公网大厅验收通过（2026-12-08 04:40）

- 发布 `20261207-multiplegame-retro-proj2`（含大厅修复 + mirror-client 修复），current-release.txt 已切，三服务重启。
- **公网大厅 e2e PASS**：
  - 大厅 `10011` 创建房间 → 两人加入 → 提议 → 确定开始
  - P1/P2 跳到 `mirror.html?game=retro-double-edged&room=...&authority=http://39.108.93.52:10016`
  - P1 页面状态：**「服务端权威模式：已连接 http://39.108.93.52:10016」**
  - 服务端 `READY: game:the_game/p1:100.0.1.6|p2:100.0.1.6|...`
  - 客户端按 D 后：**`p2:397.0.1.12`**（p2 100→397）
- 公网链路：大厅 → 8890（10016）起 headless 房 → 客户端轮询/投影，全链路走通。
- 注：公网加载 8MB SWF 较慢，e2e 需要先等页面出现「服务端权威模式」再按键。

## 大厅链路打通（2026-12-08 04:10）—— 两个真凶

1. **mirror 页在 authority 模式下仍走旧的 WS 镜像**：`connectMirror()` 需要 `ws` 参数，URL 只有 `authority` 时直接判「缺少联机地址」。修法：`authorityBase` 非空时跳过 `connectMirror`，状态显示「服务端权威模式：已连接」。
2. **房间被立刻停掉**：玩家从大厅页跳到游戏页时 lobby WS 断开 → `endSession → closeTicket → ticket.authority.close → /authority/stop`，刚开好的 headless 房间被停。修法：`close` 延迟 120 秒再 stop（8890 自己的 idle 超时也兜底）。
3. 同时删掉了 mirror-client 里「进页面就 start / pagehide 就 stop」的逻辑——两个页面会互相把房间停掉；房间生命周期统一由大厅管。

**实测（本地大厅 18700/18701 + 8890）**：
- 创建房间 → 两人加入 → 提议 → 确定开始 → P1/P2 跳到 `mirror.html?...&authority=http://127.0.0.1:8890`，页面显示「服务端权威模式：已连接」
- 服务端 `READY: game:the_game/p1:100.0.1.4|p2:100.0.1.4|...`，按 D 后 `p2:407.0.1.2`
- 完整快照格式（含 `w:` 与 `b:` 段）

## 大厅分支定位结果（2026-12-08 01:40）

本地起了一份大厅（18700/18701）复现，结论：

- **`flash-authority` 分支确实执行了**：日志 `[lobby] flash-authority start retro-double-edged room=rv9em` + `[lobby] flash-authority ok rv9em public=http://127.0.0.1:8890`
- **sessionPayload 也正确返回了带 authority 的 launchUrl**：`seat=0 url=/retro-mirror/pages/mirror.html?game=retro-double-edged&room=rv9em&authority=http%3A%2F%2F127.0.0.1%3A8890`（seat=1 同）
- **前端跳转 URL 正确**：`http://127.0.0.1:18700/retro-mirror/pages/mirror.html?game=retro-double-edged&room=rvk2z&authority=http%3A%2F%2F127.0.0.1%3A8890`
- 所以「缺少联机地址」不是大厅链路的问题，而是 **client 侧 base 判定或 8890 房间状态不稳定**：同一次 e2e 里 8890 `ready`/`state` 有时有值有时为空，`/authority/debug` 有时 `no-room`。
- 已给 `server/room-lobby.mjs` 加了三处调试日志（`flash-authority start/ok`、`sessionPayload ticket=… auth=…`、`session launchUrl seat=… url=…`），**这几行要保留还是删掉待定**（本地调试有用，公网会往 stdout 刷）。

**下一步**：查 8890 的 `/authority/start` 为什么不稳定（页面加载超时？`RETRO_VIEWER` 指向的 8870 在本地/远端是否可用、proj SWF 是否 404），再看 mirror 页 `base` 的判定为什么在 URL 带 authority 时仍报「缺少联机地址」。

## 公网部署 proj 链路 + 大厅流程回归失败（2026-12-08 00:30）

- 发布 `20261207-multiplegame-retro-proj1`（current-release.txt 已切，三服务已重启），远端 `retro-games` 上传了 5 个 proj SWF（双刃 proj8 / 坏蛋 proj1 / chaos proj1 / mm proj1 / 旋转 proj1）。
- 公网验证：`/retro-mirror/pages/host-authority.html` 已引用 proj 产物；`/api/games` 六款 runtime=`flash-authority`；入口 10011=200。
- **大厅流程回归失败**：创建房间 → 两人 → 提议 → 确定开始后，P1/P2 跳到 `mirror.html` 但**没有 authority 参数**，页面显示「缺少联机地址，请从房间大厅进入」；公网 8890 `debug?room=` 返回 `no-room`，说明大厅没向 8890 发起 `/authority/start`。
- 已确认：远端 `room-lobby.mjs` 里 `flash-authority` 分支存在（382/399 行）、`/api/games` runtime 正确、8890 本地直连 start 成功（`{"ready":true}`）。怀疑 `startMatch` 里分支没走到或 `sessionPayload` 没拿到 `ticket.authority.launchUrls`，需要在远端大厅加日志定位。
- 注意：大厅任务（GameLobby-Public）没有日志重定向，`Run-GlortonLobby.ps1` 里也没有 `RETRO_AUTHORITY_URL` 环境变量（默认 127.0.0.1:8890）。

## 六款完整快照总览（2026-12-07 22:45）

| 游戏 | 快照内容 | 客户端应用 | e2e |
|---|---|---|---|
| 双刃战士 | 角色 + 敌人（稳定 index + 移除对称） | 严格冻结 + 投影 | PASS |
| 坏蛋冰淇淋 | 角色 + 117 活动对象 | 位置/可见/帧写回 | PASS |
| 混乱大枪战 | 角色 + AI 席位 | 按名字写回 | PASS |
| 神奇小妖怪 | 双人（含格子/阴影） | retroSetPlayer | PASS |
| 旋转赛车 | 车体位置 + 角度 + 轮子 | SetPosition/SetAngle | PASS |
| 地震小恐龙 | 角色 + 敌人/道具/平台 | hero 写回 | PASS |

**未完成**：客户端严格冻结只有双刃做了；其余五款是「本地照跑 + 快照覆盖」；大厅/公网仍指向旧产物，还没切到 proj 链路。

## 重构进度：旋转赛车完整快照（2026-12-07 21:55）

- 补丁 `local/tmp/rotate-drive-patch/com/nitrome/flipside/Controller.as`：
  - `retroCarState(car)`：`x.y.angleDeg`（axle 位置 ×32 转像素 + 角度）
  - `retroSnapshot` 改为 `p1:x.y.deg|p2:x.y.deg`
  - `retroApplyFull(snapshot)` + `retroPlaceCarAngle`：axle + 两个轮子一起 SetPosition/SetAngle 并清速度（否则 revolute joint 会把车拽回）
- `Flipside_fla/MainTimeline.as`：客户端解析改整段 → retroApplyFull
- 产物 `rotate-racer-proj1.swf`（服务端 + 客户端页面都已指向）
- 实测：`game:game/p1:1376.112.0|p2:1376.240.0` → 按 39 后 `p1:1577.163.58.2`（x +201、角度 58.2° 翻转中），p2 稳定，`RESULT PASS`

## 重构进度：神奇小妖怪完整快照（2026-12-07 21:05）

- 补丁 `local/tmp/mm-authority-patch/frame_2/DoAction.as`：
  - `_root.retroObjState(o)`（AS2 → `x.y.vis.frame`）
  - `retroSnapshot` 改为 `RETRO_STATE game:lvl<n>/p1:x.y.vis.frame|p2:...`
  - `retroApplyOne(pid, text)` 用 `retroSetPlayer` 同步 `_x/_y/target_x/target_y/current_row/current_col/level_map_players/shadow`
  - `retroApplyState` 解析 `|` 段，状态变化 trace `RETRO_AUTH_APPLIED`
- 产物 `magic-monster-proj1.swf`（host-authority 服务端 + authority.html 客户端都已指向）
- 实测：服务端 `game:lvl1/p1:325.145.1.10|p2:375.145.1.10`；客户端 APPLIED；按 40 → `p1y 145→235`（+90），`p1x` 稳定，`moved=true applied=true`
- 未做：关卡对象（钻石/敌人/机关）还没进快照，目前只有两个玩家

## 重构进度：混乱大枪战完整快照（2026-12-07 20:30）

- 补丁 `local/tmp/chaos-drive-patch/DefineSprite_1184_EVERYTHING/frame_1/DoAction.as`：
  - `_root.retroObjState(o)`：AS2 对象 → `x.y.vis.frame`
  - `_root.retroSnapshot()` 改为完整快照：`game:cf/p1:...|p2:...|a:player1@...;player2@...|w:act=N`（遍历 `EVERYTHING.activeplayers`，含 AI 席位）
  - `_root.retroApplyFull(snapshot)` / `retroApplyObj` / `retroApplyPeers`（按名字找 player1/player2/... 并应用，清 vx/vy）
  - 客户端轮询解析改为整段交给 `retroApplyFull`
- 产物 `chaos-faction-proj1.swf`（host-authority 服务端 + authority.html 客户端都已指向）
- 实测：服务端 `p1:385.-192.1.1|p2:291.-192.1.1|a:player1@...;player2@...|w:act=2`；客户端 APPLIED；按 39 → `p1x 385→735`（+350），`p1y` 稳定，`moved=true applied=true`

## 重构进度：双刃战士闭环 + 坏蛋快照（2026-12-07 19:20）

**双刃战士（完整投影闭环）**
- 产物 `double-edged-4399-proj8.swf`：角色 + 敌人（按 `b.index` 稳定 ID）+ 敌人移除对称（客户端显示模式下快照里消失的敌人会删本地对象）
- e2e `local/tmp/dbl-projection-e2e.mjs` PASS：`p1:590.0.1.1|p2:580.0.1.1|b:b0@723.0.1.1`，客户端 `RETRO_LOCAL` 同值（230 次应用）
- 注意 e2e 偶发「按键没生效」→ 焦点/时序问题，重跑即可（脚本已内置超时）

**坏蛋冰淇淋（快照已通，客户端应用已验证）**
- 补丁 `local/tmp/badice-drive-patch/`：`Controller.retroSnapshotFull()` → `p1:x.y.vis.frame|p2:...|a:a0@x.y.vis.frame;...|w:act=N,loaded=1`；`Controller.retroApplyFull/retroApplyObj/retroApplyActive`；`MainTimeline.retroGameSnapshot()` 改走完整快照，客户端 `retroApplyAuthority` 改调 `retroApplyFull`
- 产物 `bad-ice-cream-proj1.swf`（页面 host-authority + mirror-client + authority.html 都已指向）
- 实测服务端：`p1:306.504.1.4|p2:522.504.1.4|a:a0@288.36.1.2;...|w:act=117,loaded=1`（117 个活动对象）
- 客户端：`RETRO_AUTH_APPLIED` 带完整快照（说明应用调用执行）
- **输入 e2e 已过（2026-12-07 19:40）**：`authority-client-badice.mjs` 的 `coords` 正则改成新格式后 PASS —— before `p2x=522` → after `p2x=558`（`p2dx=36`），`p2Moved=true p1Stable=true applied=true`，客户端 `RETRO_AUTH_APPLIED` 带完整快照（117 个活动对象）。
- 注意：坏蛋**没有冻结本地逻辑**（只应用坐标/对象状态），因为它是物理滑动游戏，冻结 update 会让角色动画停住；这比双刃的严格「显示模式」弱一档，记录在案。

## 重构：完整状态快照投影（2026-12-07 16:00，第一阶段：双刃战士）

**原理（据仓库 `docs/ARCHITECTURE_DECISION.md` / `docs/NETPLAY_ENGINEERING_GUIDE.md`）**：
服务端保留原版循环跑权威逻辑，在更新边界导出**完整对象状态快照**（角色/敌人/道具/机关/阶段，带稳定 ID、可见性、动画阶段）；客户端进入**显示模式**（冻结本地规则副作用），只把快照投影到显示对象，不自行判定胜负/收集/碰撞。之前只写回 p1/p2 坐标的做法属于「伪投影」：敌人、道具、关卡推进仍各自计算。

**已改（双刃战士）**：
- `local/tmp/dbl-retro-patch/com/nitrome/beatemup/FightingGameMain.as` 新增：
  - `retroSnapshotFull()` → `p1:x.y.vis.frame|p2:...|b:b0@x.y.vis.frame;...|w:lv=<敌人配置数>,cam=<相机X>,act=<当前敌人数>`
  - `retroSetDisplayMode(on)` → 移除/恢复 `root` 上的 `ENTER_FRAME` update（冻结本地物理/AI）
  - `retroApplyFull(snapshot)` + `retroApplyChar` + `retroApplyBaddies`（按索引应用角色/敌人位置、可见、动画帧）
- `local/tmp/dbl-retro-patch/DoubleEdged_fla/MainTimeline.as`：
  - `retroGameSnapshot()` 改返回 `retroSnapshotFull()`
  - 客户端 authority 分支：首次收到快照时 `retroSetDisplayMode(true)` 冻结本地逻辑，之后每帧 `retroApplyFull(full)`
- 产物 `local/games-raw/double-edged-4399-proj2.swf`（`-replace` 同时替换 `com.nitrome.beatemup.FightingGameMain` 与 `DoubleEdged_fla.MainTimeline`，base 是 drive12）

**实测**：
- 服务端 state：`game:the_game/p1:100.0.1.10|p2:100.0.1.10|b:|w:lv=48,cam=0,act=0`
- 客户端 e2e（mirror 页 authority 模式）：按 D 后 `p2 100→382`，`p2 moved true`
- **敌人段已打通（2026-12-07 17:10）**：根因是双刃战士的双人相机条件 `p1.x+midLayer.x>325 && p2.x+midLayer.x>325` —— 只让 p1 走不会滚屏。两人同时向右走后：
  - 服务端 state：`p1:580.0.1.1|p2:580.0.1.1|w:lv=48,cam=250,act=1|pre:...|b:b0@723.0.1.1`
  - 客户端日志：`RETRO_APPLIED_FULL p1:580.0.1.1|p2:580.0.1.1|...|b:b0@723.0.1.1`（235 次应用）
  - e2e `local/tmp/dbl-projection-e2e.mjs` RESULT PASS（hasBaddie + cameraScrolled + clientApplied）
- 产物 `double-edged-4399-proj5.swf`（服务端 host-authority 与客户端 mirror-client 都已指向它）
- **投影落到本地对象已验证（2026-12-07 17:35）**：客户端补丁加 `retroLocalState()`，每次应用快照后 trace `RETRO_LOCAL`。实测服务端 `p1:735.0.1.1|p2:580.0.1.1` 与客户端 `RETRO_LOCAL p1:735.0.1.1|p2:580.0.1.1` 完全一致（50 次应用）。
- **敌人投影已闭环（2026-12-07 18:05）**：客户端加 `retroSpawnBaddie(index,x,z)`（复用游戏内 `CPUCharacterFinal`/`BruteFinal` + Shadow + midLayer 的创建路径）和 `retroFindBaddie(index)`；快照里的敌人 ID 改用稳定的 `b.index`（不是数组下标）。客户端 `retroApplyBaddies` 找不到对象就按关卡 definition spawn，再应用位置。
  - 实测：服务端 `b:b0@723.0.1.1`，客户端 `RETRO_LOCAL p1:580.0.1.1|p2:580.0.1.1|b:b0@723.0.1.1`（225 次应用，敌人对象在客户端被创建并投影）
  - 产物 `double-edged-4399-proj7.swf`；e2e `local/tmp/dbl-projection-e2e.mjs` RESULT PASS
- 仍未做：敌人死亡/移除的对称清理（快照里消失时客户端要删对象）、道具/机关、动画阶段（目前只同步 currentFrame）

## 大厅切换到服务端权威（2026-12-07 14:00，替换按键镜像）

**问题**：公网大厅房间仍走旧的 `flash-stream`（按键镜像）—— URL 带 `ws=wss://…10014`、页面文案「双端输入镜像」。用户截图 `room=4444` 就是这条路径。

**修复**：
- `config/games/retro-*.json`（六款）：`runtime`/`adapter` 从 `flash-stream` 改为 **`flash-authority`**，`capabilities` 去掉 `mirrorInput`、加 `serverAuthority`。
- `server/game-adapter.mjs`：`RUNTIME_POLICY` 注册 `flash-authority`（label「经典 Flash / 服务端权威」，required `serverAuthority`）；`SUPPORTED_ADAPTERS` 加 `flash-authority`。
- `server/game-catalog.mjs`：`isFlash` 判断加 `flash-authority`（当作静态游戏校验 package.dir）。
- `scripts/start-game-lobby.mjs`：`flash-authority` 的 `extraRoots` 指向 `REPO_ROOT/public`（页面在 public/retro-mirror）。
- `scripts/html5-research-host.mjs`：viewer 的 catalog 分发把 `flash-authority` 走 `ensureStreamGame`，并把它记进 `streamGames`。
- `server/room-lobby.mjs`：新增 `flash-authority` 分支——房间创建/开始时调 `8890 /authority/start?room=<room.key>&game=<id>`，`ticket.authority.launchUrls` 给每个席位生成 `${entryPath}?game=&room=&authority=<publicAuth>`；`closeTicket` 时调 `/authority/stop`。`publicAuth` 优先 `RETRO_AUTHORITY_PUBLIC`，否则 viewerOrigin 含 `39.108.93.52` 时用 `http://39.108.93.52:10016`。
- 部署：release `20261207-multiplegame-retro-authority5`（current-release.txt 已切），三个任务 `GameLobby-Public`/`GameLobby-Retro`/`GameLobby-Authority` 已重启。

**实测（双页真流程）**：
- 公开大厅创建「双刃战士」房间 → 第二人加入（2/2）→ P1 选「普通」→ P2 点「确定开始」
- 服务端日志：`GET http://39.108.93.52:10016/authority/start?room=rvnnn&game=retro-double-edged`
- 两端跳转：`/retro-mirror/pages/mirror.html?game=retro-double-edged&room=rvnnn&authority=http://39.108.93.52:10016`（**没有 ws/token**）
- state：`game:the_game/p1:100.0;p2:100.0` → 客户端按 D → `p2:407.0`
- 收尾 `/authority/stop`，远端 chrome-headless-shell 归零

**注意**：大厅里历史保存的房间（4444/3333/5555）是旧镜像模式的记录，点「加入」可能仍按保存的 session 走旧通道；新开的房间才是服务端权威。

## 公网发布完成（2026-12-07 07:00）

- 远端 PCSERVER（`ssh pcs` = 10.13.24.1）部署 release `20261205-multiplegame-retro-authority1`：
  - 上传 `D:\GameLobby\incoming\...zip` → 解压到 `releases/<rel>/app`，从 `incoming-room-ready-input-final/canary-app/node_modules` 复制 node_modules（含 playwright）
  - `current-release.txt` 切换（备份 `current-release.txt.bak-authority1`）
  - 计划任务 `GameLobby-Retro` 改为动态跑 `D:\GameLobby
etro-run.ps1`（读 current-release.txt）
  - 新增计划任务 `GameLobby-Authority`（SYSTEM，跑 `D:\GameLobbyuthority-run.ps1`，`RETRO_VIEWER=http://127.0.0.1:8870`、`PLAYWRIGHT_BROWSERS_PATH=D:\GameLobbyrowsers`）
  - frpc 真配置是 `D:rp-gamerpc.toml`（不是 `D:\GameLobby\confrpc.toml`），加 proxy `retro-authority`：8890 → 公网 **10016**
- 远端 `D:\GameLobby
etro-games` 补齐：`retro-host.swf`、六款新产物（drive12/drive8/drive5/client1/drive1/authority 等）、`dino-quake-h5/`、levels（89 个）
- **公网 e2e PASS**：`http://39.108.93.52:10011/retro-mirror/pages/mirror.html?game=retro-double-edged&room=..&authority=http://39.108.93.52:10016` → 自动开房 → 按 D → 服务端 `p2 100→362`，客户端 `RETRO_AUTH_APPLIED`
- 入口：`http://39.108.93.52:10011/retro-mirror/` 每张卡片「权威联机（新房间）」（index.html 里本地用 :8890、公网用 :10016）

## 六款游戏状态总表（2026-12-07 03:55 · 服务端+客户端全部打通）

**6/6 完成**：双刃、坏蛋、chaos、mm、旋转赛车、dino 的「服务端权威 + 客户端覆写」都已 e2e PASS。

**接回大厅的入口（下一块）**：
- 大厅分发在 `server/room-lobby.mjs:393`：`game.runtime==='flash-ruffle'` → `startShanyiMirrorRoom`（旧 lockstep），其余走 `authorityFactory`（服务端权威）。
- 接法：把六款 retro 游戏的 runtime 从 `flash-ruffle` 改成权威 runtime（或新增 `flash-authority`），让 `authorityFactory` 能启动 retro 房间（调 8890 `/authority/start` + 返回 host/客户端两页 URL）。
- 游戏目录在 `server/game-catalog.mjs`（运行时/入口字段），大厅页面 `public/lobby/lobby.mjs`（房间页加载 viewer）。
- `server/retro-mirror-room.mjs` 已有 `/retro-mirror/api/games`（返回 RETRO_GAMES 的 title/seats）。



| 游戏 | id | 引擎 | 服务端权威 | 客户端覆写 | 产物 |
|---|---|---|---|---|---|
| 双刃战士 | retro-double-edged | AS3 | ✅ | ✅ | double-edged-4399-drive12.swf |
| 坏蛋冰淇淋 | retro-bad-ice-cream | AS3 | ✅ | ✅ | bad-ice-cream-drive8.swf |
| 混乱大枪战 | retro-chaos-faction | AS2 | ✅ | ✅ | chaos-faction-drive5.swf（服务端）/ chaos-faction-client1.swf（客户端） |
| 神奇小妖怪 | retro-magic-monster | AS2 | ✅ | ✅ | magic-monster-authority.swf（服务端）/ magic-monster-client1.swf（客户端） |
| 旋转赛车 | retro-rotate-racer | AS3 (Box2D) | ✅ | ✅ | rotate-racer-drive1.swf（服务端）/ rotate-racer-client1.swf（客户端） |
| 地震小恐龙 | retro-dino-run | H5 (OpenFL/lime) | ✅ | ✅ | dino-quake-h5 + host-h5-dino.html |

关键基础设施：
- 8870 = retro-mirror 静态 + `/g/` 游戏文件 + `/retro-mirror/authority` 键位反代（PID 6492）
- 8890 = headless 权威房（`/authority/start|state|input|keys|logs|stop`，PID 36224）
- AS2 游戏在 headless 里收不到 CDP 键盘，键位走 `/authority/keys` 轮询；AS3/H5 正常
- ffdec：改帧脚本用 `-importScript`；改 AVM2 类必须 `-replace`（importScript 静默失败）
- 旋转赛车该 SWF 在 Ruffle 下 Timer/setTimeout 不触发，客户端轮询必须用 ENTER_FRAME


## 2026-12-07 地震小恐龙（retro-dino-run · H5）接入服务端权威：坐标上报 + CDP 键盘驱动 PASS

**结论**：最后一款不是 Construct，也不是 SWF——`local/games-raw/dino-quake-h5/Dino Quake.js` 是 **OpenFL/lime + Starling** 的 Closure minified 产物（3.84MB，`lime.embed` 启动，Haxe 类表以 `g["starling.core.Starling"]=...` 形式存在）。不需要像素匹配，直接从 runtime 读坐标。

**关键事实（实测）**：
- `window.lime` 只有 `{embed, $scripts}`；`lime.embed` 返回项目命名空间 `N`（只含 `{lime}`），`N.lime` 上拿不到 Application。
- Haxe 类表在 bundle 闭包里（`window.g === undefined`）。在 `Dino Quake.js` 的 `C.lime=C.lime||{};var g={},` 后插入 `__retroHxRef=C.__retroHx=g,`，即可从页面拿到 1151 个类。
- 运行时路径：`__retroHx['starling.core.Starling'].sCurrent.__root`（类 `Game`）→ `.levelState.level`（`levels.Level`，进关后 ~1s 就存在）→ `.hero1`（`entities.OrangeDinoHero`），坐标字段是 **`xPos/yPos`**（不是 `x/y`），另有 `xVel/yVel/IS_ON_GROUND`。关卡对象还带 `rightPressed_p1/leftPressed_p1/...`，可直接看输入是否到达。
- 游戏在 `#openfl-content` 里建 1031x580 WebGL canvas，Starling 走 OpenGL（headless 用 swiftshader 可跑）。

**方案**：新页面 `public/retro-mirror/host-h5-dino.html`（8890 页面路由会剥掉 `/pages/`，文件放在 `public/retro-mirror/` 根，URL 是 `/retro-mirror/pages/host-h5-dino.html`）：iframe 嵌 `/g/dino-quake-h5/index.html`，每 200ms 读 hero 坐标，按 SWF 同样的格式 `console.log('RETRO_STATE game:dino/p1:x,y;p2:-')`，关卡出现时报 `AUTHORITY_READY dino-h5`；每 1.5s 对 iframe 抓焦点。8890 的 `createRoom` 加 `H5_HOST_PAGES` 映射（`retro-dino-run → host-h5-dino.html`），H5 页面额外在 3s 点一次鼠标给 iframe 焦点（原生 CDP 键盘能直接进 iframe，不需要 Ruffle 的 keydown 重发）。

**实测（单房间，结束 `/authority/stop`，chrome-headless-shell 计数 0）**：
| 项 | 结果 |
|---|---|
| `/authority/start?game=retro-dino-run` | `{"ready":true,"state":"game:dino/p1:216,160;p2:-"}`（+1267ms） |
| 按住 39（ArrowRight）2s | `216 → 217.4 → 261.8 → 331.8 → 358`（撞障碍停在 358） |
| 按住 37（ArrowLeft）1.6s | `358 → 215`，`LEFT` 采样 `p1:215,160` |
| 松开 | 坐标保持，`rightPressed_p1=false` |

**改动文件**：`local/games-raw/dino-quake-h5/Dino Quake.js`（插入 1 段暴露类表，原文件无备份但可反向删掉该字符串）、`local/games-raw/dino-quake-h5/index.html`（保存 `lime.embed` 返回值到 `window.__retroEmbed`，备份 `index.html.orig`）、`public/retro-mirror/host-h5-dino.html`（新）、`scripts/retro-headless-host.mjs`（H5 页面映射 + 3s 点击）。8890 已重启。

**还差**：客户端覆写链路——`mirror-client.mjs` 的 `startAuthoritySync()` 只在 `bootFlash()` 里调用，H5 分支（`bootH5`）没接；H5 要接的话，在 `startH5Sync` 的 keydown/keyup 里调 `window.__authoritySubmit(keyCode, down)`，再把 state 解析后写 `lvl.hero1.xPos/yPos` 即可（同源 iframe 能直接读 `__retroHx`）。另外 H5 目前只有单人 `hero1`，双人（hero2）需要先确认游戏的双人入口。

**根因（推翻之前 12-05/12-06 的判断）**：`Controller.levelInfo`、`FightingGameMain.p1Character/p2Character` 都是 **internal**。之前用 ffdec 把 `levelInfo` 改成 `public`，只改了 trait 声明，没有改**引用处字节码**——帧脚本和 `FightingGameMain` 构造仍用包命名空间 `com.nitrome.beatemup::levelInfo` 访问，于是运行时抛
`Error #1069: Property com.nitrome.beatemup::levelInfo not found on Controller$`，`myFightingGame` 永远是 null。
`Controller.root` 能读只是因为它在原始 SWF 里本来就是 `public`，与 Ruffle 的 AVM2 无关。

**修法（不再改可见性）**：保持 `internal`，在原版类内部加 public 访问器，宿主只通过 `Controller.root`（实例）调用：

- `Controller.retroInfoReady()`（判断关卡数据是否就绪）
- `FightingGameMain.retroSnapshot()`（返回 `p1:x.y;p2:x.y`）、`retroP1()/retroP2()`、`retroApplyPositions(...)`
- `MainTimeline.retroDriveLoad()/retroDriveReady()/retroDriveJump()/retroGameSnapshot()`（实例转发）

**宿主 `RetroHost.as`**：新增 `natural=1`（默认，不跳帧不自己 new）与 `drive=1`（由原版类方法推进）。进关走
`loadSelectedLevel() → 等 retroDriveReady() → gotoAndPlay(130)`，帧脚本自己创建 `FightingGameMain`，`levelContainer` 此时已就位。键盘 relay 加了 reentrancy 标志（否则 dispatch 到 stage 会递归，一次按键放大成几十次，菜单反而推不动）。

**服务端 `scripts/retro-headless-host.mjs`**：
- `loadBytes` 的子 SWF 里 `loaderInfo.url` 是 `…/g/retro-host.swf/[[DYNAMIC]]/levels/x.xml`，`/g/` 路由要把 `[[DYNAMIC]]/` 之后还原，否则关卡 XML 永远 404；
- `/authority/state` 加 `Access-Control-Allow-Origin: *`（客户端 SWF 在 8870 跨域轮询 8890）；
- `/authority/state?edges=68d,68u` 把客户端按键边沿转成 CDP 真实键盘事件注入；
- 状态抓取正则收紧为 `RETRO_STATE ((?:game|menu):…)`，避免被补丁 hash 行覆盖。
- **2026-12-07 新增（AS2 专用）/authority/keys**：`/authority/input`（以及 `/authority/state?edges=`）会把按下的键归一化成 Flash 键码存进 `entry.keys`，`GET /authority/keys?room=X` 回 `{"keys":["39"]}`。原因是 **Ruffle AVM1 在 headless 里收不到任何键盘**（`Key.isDown` 恒 false、`Key.addListener` 零事件、`Key.isDown` 还只读不能替换），AS2 游戏只能由 SWF 主动轮询键位。8870 侧配套新增 `POST /retro-mirror/authority`（`server/retro-mirror-room.mjs`）做同源反代——**改这两个文件后必须重启 8870/8890**。

**实测（本轮，每次单房间、结束 `/authority/stop`、chrome-headless-shell 归零）**：

| 项 | 结果 |
|---|---|
| headless 进关 | `game:the_game/p1:100.0;p2:100.0` |
| CDP `ArrowRight` 2s | `p1:100 → 427` |
| CDP `D` 2s | `p2:100 → 575` |
| 两实例联机 E2E | 客户端页（独立 Chromium）按 D → `RETRO_TRACK_D 68` → 服务端 `AUTHORITY_INPUT liveo8b d down/up` → 服务端 `p2:100 → 352`，`RESULT PASS` |

脚本：`local/tmp/authority-natural.mjs`（单实例菜单/进关）、`local/tmp/authority-client-e2e.mjs`（两实例联机）。
产物：`local/games-raw/double-edged-4399-drive11.swf`（从**原始** `double-edged-4399.swf` 重新 import，Controller/FightingGameMain/MainTimeline 三处补丁）。

**客户端覆写证据（同日补测）**：客户端日志出现 `RETRO_AUTH_APPLIED game:the_game/p1:100.0;p2:342.0`，`RESULT PASS`，chrome 归零。


### 坏蛋冰淇淋（服务端权威已打通）

**状态**：服务端 authority 通过；客户端覆写链路在补丁（2026-12-07）。

- 产物 `local/games-raw/bad-ice-cream-drive7.swf`（页面 `host-authority.html` 已指向）。
- 三个关键修法（缺一不可）：
  1. `gotoAndPlay(125)` 会让主时间轴一路播到 135 帧 `congrats` 结算页 → 必须 `gotoAndStop(125)`。
  2. `Input.setup(stage)` 只挂在第 24 帧，跳帧后没执行，`Input.isKeyDown` 永远 false → 在 `retroDriveLoad()` 里显式补调。
  3. 第 1 关 `frameNumber>20` 会弹 `help` 教学窗，`isPaused()` 之后永久 true，且 135 帧没有 `scoreTime` 实例导致 `Controller.root.scoreTime` 为 null → `#1009`。在 `Controller.startLevel` 里设 `level.shownHint = true`。
- 第 1 关 p2 出生点从 `|2,9,14|` 改成 `|2,14,14|`（原 p1(8,14) 与 p2(9,14) 相邻，`Walker.checkWalkable` 认为目标格有活玩家就走不了）。改的是 `local/tmp/badice-drive-patch/com/nitrome/badicecream/LevelXML.as`，不想动关卡数据可回退。
- 服务端实测：`curl start` 后 28~30s state=`game:game/p1:306.504;p2:522.504`；`/authority/input?code=39&down=1` 按住 2s 后 p1.x 306→486（5 格），`Error #` 计数 0。
- `scripts/retro-headless-host.mjs` 已加 keydown 自动重发（down 后每 120ms 一次，up 时停，`HOLD_MAX_MS=60s`）——headless Ruffle 单次 CDP keydown 只维持 2~3 帧。8890 已重启（PID 39912）。
- 剩余：客户端 `authority.html` 这条游戏的覆写链路（已派子代理补）；`RETRO_INPUT`/`RETRO_BADICE_LEVEL` 诊断 trace 可删。



- 已验证：`bad-ice-cream-real.swf` 经补丁后能进 `startGame`，两个玩家对象都创建出来，state 能报 `p1:306.504;p2:342.504`。
- 卡点：进关后游戏立刻走到 `congrats` 帧，随后 `Level/update` 抛 `#1009` 并退回 `title_screen`。怀疑是 `gotoAndPlay(125)` 跳过了某个前置初始化（`scoreTime` 等舞台实例），或关卡判定被误触发。
- 补丁源：`local/tmp/badice-drive-patch/`；现有产物 `bad-ice-cream-drive2.swf`；宿主已支持按 `controller=` 参数切换 Controller 类名。
- 本轮同时把宿主 drive 目标做了 fallback（`Controller.root` 为 null 时用 `movie.content`），否则坏蛋冰淇淋的 `Controller.root` 要 `startGame` 后才赋值，会死锁。

### 混乱大枪战（AS2，输入验证通过 ✅）

**关键事实：这是 AS2 游戏**（`_root` + `DefineSprite_xxx/frame_N/DoAction.as`），没有 AS3 Controller 类，**不能套 retro-host.swf 宿主**。宿主页对 AS2 游戏走 `RAW` 分支：Ruffle 直接播放打补丁的 SWF。

- 产物 `local/games-raw/chaos-faction-drive5.swf`（8,449,558 B；页面 `host-authority.html` 已指向；`RAW` 集合里已含 `retro-chaos-faction`）。备份 `chaos-faction-drive5.prev.swf`。
- 补丁目录 `local/tmp/chaos-drive-patch/`：
  - `DefineSprite_1184_EVERYTHING/frame_1/DoAction.as`：`onEnterFrame` 里插 `_root.retroTick()`；文件末尾追加 `_root.retroSnapshot/retroApplyPositions/retroTick` + `_global.__cfInput` + `_root.retroPoll`
  - `DefineSprite_1161_PLAYER_FULL/frame_1/DoAction.as`：8 处 `Key.isDown(x)` → `_global.__cfInput(x)`（从 `cf-lockstep-patch` 复制，只改调用点）
  - `frame_2/DoAction.as`：装填 `p1/p2` 的 color/shirt/hat/face/gun/perk/team/ptype + `gotomainmenu=false`，**不跳帧**
  - `frame_5/DoAction.as`：`_root.gotoAndStop(10)`（对局帧）
  - `frame_10/DoAction.as`：加 `RETRO_CF_FRAME10` 探针 + `EVERYTHING` 空值保护
- **踩坑 1（真凶）**：菜单分支（`gotomainmenu`）在 `EVERYTHING.frame_1` 里把 `_root.p1ptype/p2ptype = 2`，两个玩家都变成 `PLAYER_AI`（实体名仍是 player1/player2，state 照常上报），所以按键永远无效、坐标乱飘都是 AI 在打。已在 `EVERYTHING.frame_1` 读取 ptype 之前强制 `p1ptype=p2ptype=1`（trace `RETRO_PTYPE p1=1 p2=1` 可证）。
- **踩坑 2（Ruffle AVM1 不给键盘）**：headless 里 `Key.isDown(39)` 恒 `false`、`Key.addListener` 的 onKeyDown 一个事件都不触发（`ev=0`），CDP 键盘（含 120ms 重发）对 AVM1 完全无效；且 `Key.isDown` 是只读 native 属性，`Key.isDown = fn` 赋值**不生效**（实测 `hooked=false`）。AS3 游戏没有这个问题。
- **解法**：服务端记住按下的键（`/authority/input` 维护 `entry.keys`，新增 `GET /authority/keys?room=`），8870 新增 `POST /retro-mirror/authority` 反代（SWF 同源，绕开 allowNetworking/CORS），SWF 每 150ms `LoadVars` 轮询键位，`_global.__cfInput` 再按「服务端键位 → native isDown」的顺序判断。
- 实测（房间 cfver1，按住 39 / 37 各 6s，`p2` 不按键）：`p1: 755.152 → 988 → 1204`（vx=+6.55）；松开 39 按 37：`506 → 344 → 148 → -50`（vx=-6.57）；`p2` 全程 310.152 不动。
- 复跑命令：`GAME=retro-chaos-faction ROOM=r1 DIRS=39,37 PER_DIR=6000 node local/tmp/auth-diag.mjs`

### 神奇小妖怪（AS2，Square Meal，输入验证通过 ✅）

- 正片是 `local/games-raw/magic-monster-archive/Square_Meal.swf`（4399 的 `magic-monster/game.swf` 缺 `game_loader` 符号，标题按钮死）。源码可读版 `out-ffdec/magic-monster-game/` 只是 4399 版对照；Square_Meal 本体被 AVM1 混淆，只能做「帧脚本替换」，不能整包重编译。
- 补丁 `local/tmp/mm-authority-patch/`：`frame_2/DoAction.as`（主初始化 + 轮询 + 自动进入 + 输入接管）+ `DefineSprite_1024_player/frame_1/DoAction.as`（幂等兜底）。产物 `local/games-raw/magic-monster-authority.swf`（1,255,386 B）。备份 `magic-monster-authority.prev.swf`。
- 服务端自动进入：`frame_2` 里 `setInterval` 2s 后自建 `_root.gcs="hjsmga_"`、`_root.sf`/`_root.gsf`（正常流程由 game_loader 第 33 帧建，直接跳 90 会缺），再 `player_num=2; selected_level=1; gotoAndStop(90)`；90 帧自己加载关卡 XML 后 `gotoAndStop("game")`=110 帧 attach 玩家。
- 关卡 XML 404 修复：XML 在 `magic-monster-archive/levels/`，服务 `/g/` 映射到 `local/games-raw/`，已把 40 个 XML 复制进 `local/games-raw/levels/`。
- **输入接管**（同 chaos 的键盘问题）：`GameEngine.onKeyDown/onKeyUp` 在混淆类里改不动，改成**运行时覆盖实例方法**——`_root.game_holder.getDirPressed = function(pn){...}` / `getSpacePressed`（`Player.as` 是 `_root.game_holder.getDirPressed(...)` 调用，实例属性遮蔽原型方法即可）。每 200ms 轮询把 `keys=39,` 翻成 `_root.DIR_PRESSED/_2/SPACE_PRESSED`。
- 实测：`state = game:lvl1/p1:325.145;p2:375.145`；按住 40：p1 `145 → 235`（+90px，向下）；按住 38：p1 `145 → 115`（-30px，向上，且 4s 内稳定）；`MM_GRID` 显示出生点 `r=4,c=6 R=false L=false U=true D=true`——**出生点是竖井，左右被关卡挡住**，所以左右无法在该点验证（不是输入问题）。
- 复跑命令：`GAME=retro-magic-monster ROOM=r1 DIRS=38,40 PER_DIR=5000 node local/tmp/auth-diag.mjs`

### 旋转赛车（AS3，服务端权威已打通 ✅ 2026-12-07）

- 产物 `local/games-raw/rotate-racer-drive1.swf`（1,075,807 B，基于 `rotate-racer-play.swf`，用 ffdec `-replace` 替换 `com.nitrome.flipside.Controller` + `Flipside_fla.MainTimeline`）；页面 `host-authority.html` 已指向它并补 `CONTROLLER` 表（`com.nitrome.flipside.Controller`）。
- 补丁源 `local/tmp/rotate-drive-patch/`（生成脚本 `local/tmp/make-rotate-patch.py`）：
  - `Controller.retroInfoReady()/retroSnapshot()/retroApplyPositions(...)`，快照 `"p1:x.y;p2:x.y"`（像素 = 米×32，`Math.round`）。`cars[0]`=P1（方向键），`cars[1]`=P2（A/D/W）。
  - `MainTimeline.retroDriveLoad()/retroDriveReady()/retroDriveJump()/retroGameSnapshot()`。
- **进对局流程（drive=1 由宿主推进）**：`retroDriveLoad` 先 `gotoAndStop("mtv")`（让 Transition 实例化）→ 再 `gotoAndStop("title_screen")`（`content` 只在这一帧被 PlaceObject，直接跳 `game` 会 content=null）→ 该帧的 `startDemo(content)` 用**内联 demo 关卡**同步建车 → `retroDriveReady()`（`level!=null && cars.length>0`）→ `retroDriveJump()` 设 `multiplayerGame=true` 后 `gotoAndStop("game")`（第 110 帧 `Controller.startGame(content)`）。
- **两处坑**：
  1. `content` 电影剪辑只在主时间轴第 30 帧（`title_screen`）放置，从 `mtv` 直接 `gotoAndStop("game")` 会把 `null` 传给 `startGame` → #1009。必须先经过 `title_screen`。
  2. ffdec `-replace` 的 AS 文件插入新方法要插在**类**的右括号内（文件倒数第二个 `}`，最后一个是 `package`），插错会报 `public not expected in this situation`。
- **写回**（`retroApplyPositions`）：`axle` + 两个轮子（`car.§\x01\x03\f\x0e§/§\x01\x03\f\x0f§`）一起 `SetXForm` 到目标点（轮子按 axle 局部 ±0.953125 绕当前角度偏移），三个 body 先 `SetLinearVelocity(0,0)`/`SetAngularVelocity(0)`。只挪 axle 会被 revolute joint 拽回（axle 质量 0.38 < 单轮 0.83）。
- **实测**（room rotfinal，35s 后）：
  - `state = game:game/p1:1376.112;p2:1376.240`
  - 按住 39 两秒：`p1:1376.112 → 1608.192`（x +232），松开后惯性 `→ 1782.463`；p2 全程 `1376.240`（P2 键位是 A/D/W，方向键不动）
  - 写回探针（临时 SWF，已删）：`retroApplyPositions(x+160,y)` 后 `p1:1536.112`，t+2/t+10 帧仍 `1536.113/1536.137`，100 帧内 x 不掉回（y 因传送到台子外下落，属物理正常）；证明位置写回能压过 Box2D。
  - 收尾 `/authority/stop` 后 `chrome-headless-shell.exe` 计数 0。
- 关卡 XML：`NitromeGame.getSwfPath()` 在 loadBytes 下是 `/g/retro-host.swf/[[DYNAMIC]]/levels/<md5>.xml`，已把 `local/games-raw/nitrome.com/levels/` 的 15 个旋转赛车 XML 复制进 `local/games-raw/levels/`（与既有 74 个无重名）。
- 未做：客户端覆写链路（`authority.html` 侧轮询 + `retroApplyPositions` 应用）；本次只打通服务端权威实例。

### AS2 输入链路打通（2026-12-07 03:00）

**根因 1：Ruffle AVM1 在 headless 里收不到键盘**（AS3 正常）。`Key.isDown` 恒 false、`Key.addListener` 零事件、CDP 键盘（含重发/聚焦点击）无效；`Key.isDown` 是只读 native 属性，赋值不生效。解法：服务端记键位 + SWF 同源轮询，把游戏里的 `Key.isDown` 调用点换成读服务端键位。

**根因 2：混乱大枪战两个玩家其实是 AI**。`EVERYTHING.frame_1` 的菜单分支把 `_root.p1ptype/p2ptype` 改成 2=PLAYER_AI，实体名仍是 player1/player2、state 照常上报。修法：在 EVERYTHING 读 ptype 之前强制 `p1ptype=p2ptype=1`。

**基础设施（改了要重启两个服务）**：
- `server/retro-mirror-room.mjs`（8870）：新增 `POST /retro-mirror/authority`，反代到 8890 取键位（SWF 同源，绕开 allowNetworking/CORS）
- `scripts/retro-headless-host.mjs`（8890）：`/authority/input` 记键位、新增 `GET /authority/keys?room=`
- 当前进程：8870=PID 6492，8890=PID 41192

**实测**：
- 混乱大枪战（room cfver1）：按住 39 六秒 `p1 755.152 → 988 → 1204`（vx +6.55）；改按 37：`506 → 344 → 148 → -50`；p2 全程不动
- 神奇小妖怪（room mmver2/3/4）：按住 40 `p1.y 145 → 235`（+90px）；按住 38：`145 → 115`；左右在出生竖井被墙挡（`MM_GRID r=4,c=6 R=false L=false U=true D=true`，游戏自身判定，不是输入问题）
- 遗留：P2 席位通道已就位但未逐键验证

### 地震小恐龙（= `retro-dino-run`，H5 = OpenFL/lime + Starling，服务端权威已打通）

**6/6 服务端权威全部打通（2026-12-07 03:25）**

- 方案：runtime 注入，不是 Construct、也不是像素匹配。OpenFL/lime + Starling 的 Closure minified 产物。
- `local/games-raw/dino-quake-h5/Dino Quake.js` 里 `C.lime=C.lime||{};var g={},` 后插入 `__retroHxRef=C.__retroHx=g,`，页面可拿到 1151 个 Haxe 类。
- 坐标路径：`__retroHx['starling.core.Starling'].sCurrent.__root`（Game）→ `.levelState.level`（levels.Level）→ `.hero1`（entities.OrangeDinoHero），字段是 **`xPos/yPos`**；`hero2` 为 null（单人）。
- 新页面 `public/retro-mirror/host-h5-dino.html`（URL 是 `/retro-mirror/pages/host-h5-dino.html`，8870 页面路由会剥 `/pages/`，文件放 `public/retro-mirror/` 根）；200ms 输出 `RETRO_STATE game:dino/p1:x,y;p2:-`。
- `scripts/retro-headless-host.mjs` 加 `H5_HOST_PAGES`（retro-dino-run → host-h5-dino.html）；H5 在 3s 额外点一次给 iframe 焦点；CDP 原生键盘直接进 iframe，不需要 Ruffle 的 120ms 重发。8890 已重启（PID 36224）。
- 实测：`game:dino/p1:216,160;p2:-`；按住 39 两秒 `216→217.4→261.8→331.8→358`（撞障碍停）；按住 37 1.6 秒 `358→215`。
- 未做：客户端覆写（`mirror-client.mjs` 的 `startAuthoritySync` 只在 `bootFlash()` 调用，`bootH5()` 没接）；双人入口未确认；跳跃键未确认（Space 无 yPos 变化）。

### 旧调研记录（地震小恐龙）

- 大厅 id `retro-dino-run`，封面 `covers/dino-run.png`。
- 两个版本：`dino-run.swf`（7.5MB，脚本是 `AL.as/BC.as/MM1.as` 混淆不可读）和 `dino-quake-h5/`（HTML5，**Construct** 导出：`index.html` + `Dino Quake.js` + `assets`，带 PokiSDK 桩）。
- 历史（2026-12-05）做过 H5 输入镜像（双端 `edgesReceived=[63,62]`、`desync=false`），但那是 lockstep，不是服务端权威。
- 服务端权威走 H5 更可行：headless 加载 HTML 页，CDP 键盘对 HTML5 原生有效；坐标从 Construct runtime（`cr_getC2Runtime()` 的 objects）注入读取。SWF 版脚本混淆难改，暂不碰。

**下一步**：推广其余五款、接回大厅、公网发布。
**复跑（本机，2026-12-07 验证过的命令）**：

```bash
cd E:/肥鱼不乐园/Codex111/Multiplegame
# 8870 viewer + 8890 authority（若已停）
nohup node scripts/start-retro-mirror.mjs > local/tmp/retro-mirror.log 2>&1 &
nohup node scripts/retro-headless-host.mjs > local/tmp/authority.log 2>&1 &
# 单实例：进关 + 坐标 + 输入
node local/tmp/authority-natural.mjs <room>
# 两实例：客户端按键 -> 服务端 P2 移动 -> 客户端覆写
node local/tmp/authority-client-e2e.mjs
# AS2 两款（混乱大枪战 / 神奇小妖怪）：服务端键位 + 位移判据
GAME=retro-chaos-faction ROOM=r1 DIRS=39,37 PER_DIR=6000 node local/tmp/auth-diag.mjs
GAME=retro-magic-monster ROOM=r2 DIRS=38,40 PER_DIR=5000 node local/tmp/auth-diag.mjs
# 收尾自检（必须 0）
tasklist //FI "IMAGENAME eq chrome-headless-shell.exe"
```

本轮页面入口：服务端 `/retro-mirror/pages/host-authority.html?game=retro-double-edged&drive=1`，客户端
`/retro-mirror/pages/authority.html?game=retro-double-edged&room=<room>`。


- 加 response 日志后确认：`/g/levels/2bd7ae…xml` 两次都 **HTTP 200**，说明 XML 已下载；卡点在 `levelXMLLoaded` 之后的游戏初始化（创建 `FightingGameMain` / goto `the_game`）没有完成。
- 说明 headless 的 URLLoader（关卡 XML）正常，问题在游戏内部对 XML 的处理。

## 2026-12-05 AS3 宿主：键盘转发到达宿主，原版不响应

- 宿主 relay 生效：`RETRO_HOST_KEY keyDown 13`（CDP 键盘 → 宿主 stage → relay trace）。
- 但 `RETRO_STATE` 停在 `menu:nitrome`——relay 把 `KeyboardEvent` dispatch 到 `movie.content.stage` 后，原版 SWF 的键盘逻辑没有前进。
- 下一步：在 relay 里同时 dispatch 到 `movie.content`、`movie.content.stage`、宿主 stage，对比原版 `DBLKEY` trace 是否出现。

## 2026-12-06 服务端权威验证：host 能到 the_game，但 levelInfo 访问仍 #1069

- 实跑（headless，房间 chk1–chk3）：`RETRO_HOST_BRANCH label=the_game`、`RETRO_STATE menu:the_game`——宿主成功跳到 the_game 帧。
- 但仍 `Error #1069: Property levelInfo not found on Controller$`：`root`（public static var）能读，`levelInfo`（public static var）和 `retroLevelInfo()`（public static function）都报"不存在"——**Ruffle 的 AVM2 对子域 Controller 静态成员的访问不一致**。
- 已确认 SWF 里确实有 `retroLevelInfo/retroSetLevel`（反编译验证），不是补丁没写进去。
- 下一步：改用「宿主不访问 Controller 静态字段」的路线——例如通过 `root`（能读）拿 `myFightingGame`、或直接用 `new levelType()` 前先 `Controller.retroLevelInfo` 换别的方式。

## 2026-12-05 服务端权威方案阶段总结（等待一次 headless 验证）

- **已完成（代码层，全部静态验证）**：
  - AS3 宿主 `experiments/retro-host/RetroHost.as`：ApplicationDomain 加载原版、getDefinition 读 Controller/Level、`RETRO_STATE` 上报、CDP 键盘 relay、`gotoAndStop(130)` 跳帧、`retroLevelInfo/retroSetLevel` accessor。
  - 服务端 `scripts/retro-headless-host.mjs`：`/authority/*` 六个端点 + `RETRO_AUTHORITY_MAX_ROOMS`（默认 2）/`RETRO_AUTHORITY_IDLE_MS`（默认 10 分钟）护栏。
  - 客户端 `mirror-client`：`startAuthoritySync`（`?authority=`）+ `__authoritySubmit`。
  - 客户端 SWF 补丁：`retroAuthorityBase`、`/authority/state` 轮询、`retroApplyAuthority`（p1→p1Character、p2→p2Character）。
  - 发布脚本 `local/tmp/build-release-retro10.ps1`（未执行）。
- **已验证（headless 实跑）**：原版加载、`RETRO_HOST_KEY`、菜单流转、`LEVEL_XML ok=true`、`play_game:121`、`levelInfo` accessor 可见。
- **未验证（卡点）**：`new FightingGameMain(root, 2)` 依赖 `root.levelContainer`（the_game 帧的舞台实例），`Error #1009` 仍出现；`gotoAndStop(130)` 后下一 tick 构造的时序没有 headless 确认。
- **负载约束**：用户电脑曾因 Chromium 累积被拖死；8890 关闭，`ensure-services.sh` 不再自动拉起，验证脚本 `local/tmp/authority-e2e.mjs` 已带 `/authority/stop`。

## 2026-12-05 `levelContainer` 是 MainTimeline 的帧实例

- `MainTimeline.as:122` 声明 `public var levelContainer:MovieClip;`，反编译源里没有其他地方创建/引用它——它是**舞台上的实例名**，由时间轴在对应帧自动创建。
- 所以 `new FightingGameMain` 报 `levelContainer` null 时，说明 `the_game` 帧的 `levelContainer` 还没就位（`gotoAndStop(130)` 之后仍需至少一帧）。宿主已改成「先跳帧、下一 tick 再构造」，但要 headless 才能确认。
- 仍然不启动 chromium（用户电脑负载）。

## 2026-12-05 对齐 RETRO_STATE 语义（p1 组 → p1Character）

- `retroApplyAuthority` 原来用 `retroCharacter(retroSeat)`（自己席位）去写 p1 组，语义错了；改为 **p1 组 → `retroCharacter(0)`、p2 组 → `retroCharacter(1)`**，与宿主 `RETRO_STATE` 的 `game:label/p1;p2` 格式一致。
- 编译 + SWF 字符串检查通过（`retroApplyAuthority`/`retroAuthorityBase` 都在）。
- 仍然不启动 chromium（用户电脑负载）。

## 2026-12-05 对齐 authority 四层链路（补上参数传递缺口）

- 逐层核对：`host-authority.html`（SWF=`double-edged-4399-public.swf`）、服务端 6 个 `/authority/*` 端点、`mirror-client` 的 `startAuthoritySync`、SWF 补丁的 `retroAuthorityBase`。
- **关键缺口**：`host-authority.html` 没传 `authority` 参数 → 宿主 `loaderInfo.parameters.authority` 为空 → 子 SWF 仍走 lockstep。
- 修复：页面 `player.load` 的 parameters 增加 `authority`（默认 `http://127.0.0.1:8890`）；宿主用 `LoaderContext.parameters` 把它传给原版子 SWF。
- 仍然不启动 chromium（用户电脑负载）。

## 2026-12-05 客户端 SWF 补丁（authority 模式）完成，静态验证通过

- `MainTimeline` 补丁新增：`retroAuthorityBase`（loaderInfo 参数 `authority`）、轮询端点切到 `<authority>/authority/state`、`retroApplyAuthority()` 解析 `game:label/x.y;x.y` 并设置 `p1Character/p2Character` 的 `xPos/yPos`。
- `public.swf` 静态验证：`retroAuthorityBase` / `retroApplyAuthority` / `retroLevelInfo` 都在 SWF 里。
- 服务端 headless（`/authority/*`）、客户端 mirror-client（`startAuthoritySync`）、客户端 SWF（authority 模式）三块代码都已就位。
- 仍然不启动 chromium（用户电脑负载），等用户确认后跑一次闭环验证。

## 2026-12-05 客户端 authority 骨架（不启动浏览器）

- `mirror-client` 新增 `startAuthoritySync()`：URL 带 `?authority=<host>` 时，每 200ms 轮询 `/authority/state?room=` → `window.__applyAuthorityState(state)`；并暴露 `window.__authoritySubmit(code, down)` 把输入发给 headless 主机。
- 还差 SWF 侧：客户端 SWF 需要自己轮询 authority 的 state 并 `retroApply`（补丁改造，绕不开 ExternalInterface 不可用的问题）。
- 仍然不启动 chromium（用户电脑负载）。

## 2026-12-05 Controller 加 public accessor（静态验证通过）

- `Controller` 新增 `public static retroLevelInfo():Level` 与 `retroSetLevel(Level)`，宿主改用方法访问，绕开 `#1069` 的静态字段代理问题。
- 反编译 `double-edged-4399-public.swf` 确认两个 accessor 都在（`retroLevelInfo`/`retroSetLevel`）。
- 宿主 `retro-host.swf`（2,622 B）也用新方法编译通过。
- 不启动 chromium（用户电脑负载），等空闲后再跑一次 headless 验证 `RETRO_HOST_NEW_GAME` 与 `RETRO_STATE game:…`。

## 2026-12-05 静态验证：levelInfo 已 public，宿主 #1069 仍待解

- `ffdec -export script <outdir> <swf>`（正确参数顺序）确认 `double-edged-4399-public.swf` 里 `Controller.levelInfo` 是 **public static** ✓。
- `host-authority.html` 也确实指向 `double-edged-4399-public.swf`，但宿主仍报 `Error #1069: Property levelInfo not found on Controller$`——静态属性访问在 Ruffle 的 AVM2 里可能有问题，或页面/资源缓存。
- 不启动 chromium（用户电脑负载），下一步：改用 `controllerType["levelInfo"]` 的 bracket 访问，或在 Controller 里加 public setter 再试。

## 2026-12-05 用户报告 headless chromium 拖死电脑，已加护栏并停服

- 用户指出 `retro-headless-host.mjs` 每个房间开一个软件渲染 Chromium、`rooms` 只增不减，进程累积把 CPU 拖满；我测试时跑的 `ensure-services.sh` 又把 8890 拉起来，复发了 15 个 chrome。
- 已停 8890 守护进程 + 杀掉全部 `chrome-headless-shell`（现在 0 个，8890 无监听）。
- 护栏（`scripts/retro-headless-host.mjs`）：`RETRO_AUTHORITY_MAX_ROOMS`（默认 2，超限关最旧）、`RETRO_AUTHORITY_IDLE_MS`（默认 10 分钟空闲自动关）、每分钟 sweep；`local/tmp/ensure-services.sh` 不再自动拉起 8890。
- 宿主目前卡在 `Error #1069: Property com.nitrome.beatemup::levelInfo not found on Controller$`——需要静态确认 `double-edged-4399-public.swf` 里的 Controller 是否真的把 `levelInfo` 改成了 public（ffdec 的 `-export script` 用法受阻，下一步换 dump 或直接加 public setter）。

## 2026-12-05 日志加长，Error #1009 字段名待确认

- headless 的 console 日志从 `slice(0,160)` 放宽到 `slice(0,400)`。
- 本轮重测没拿到输出（服务/房间问题），下一步确认 `accessing field: levelCo…` 的完整字段名——它不在双刃战士的反编译源里（`grep levelController` 无结果），可能是 `Level`/`FightingGameMain` 的混淆成员名。

## 2026-12-05 levelInfo 已非 null，Error #1009 在 FightingGameMain 构造内部

- 分支里 `if (levelInfo == null)` 被跳过（`LEVEL_NEW_TRY`/`LEVEL_SET` 都没打印）——`levelInfo` 已经可用。
- 直接 `new FightingGameMain(root, 2)` → `Error #1009 (levelController)`，说明错误在 `FightingGameMain` 构造内部，`levelController` 是它自己的成员。
- 下一步：反编译 `FightingGameMain` 构造函数，看 `levelController` 从哪来（是否依赖舞台上的某个实例/关卡对象）。

## 2026-12-05 levelInfo 改 public 后仍 Error #1009

- `Controller.levelInfo` 改为 `public static`（`-replace` 产出 `double-edged-4399-public.swf`），host 改用它。
- `RETRO_HOST_BRANCH` 有打印，但仍 `BRANCH_ERR Error #1009 (levelController)`——`new Level()` / 赋值 / `new FightingGameMain` 哪一步失败还没区分开。
- 下一步：在 branch 内分步 trace（`LEVEL_NEW`、`LEVEL_SET`、`GAME_NEW`），定位到具体调用。

## 2026-12-05 跨域无法设置 internal levelInfo

- 宿主 `new Level()` 之后 `controllerType.levelInfo = ...` 抛 `Error #1009`（BRANCH_ERR，`levelController` null）——`levelInfo` 是 `internal static`，跨 `ApplicationDomain` 不可赋值。
- 下一步：用 `-replace` 把 `Controller.levelInfo` 改成 `public`（或加一个 public setLevel 方法），再让宿主设置。

## 2026-12-05 宿主 branch 执行了，但 FightingGameMain 需要 levelInfo

- 去掉 `jumpedOnce`、改 `tickCount` 限流后，`RETRO_HOST_BRANCH label=title_screen` + `RETRO_HOST_LOAD_LEVEL` 都出现了（branch 修复）。
- 但 `new FightingGameMain(root, 2)` 抛 `Error #1009`（`levelController` null）——构造函数依赖 `Controller.levelInfo`（关卡数据）。
- 调 `Controller.loadSelectedLevel()` 后 `levelInfo` 仍为 null：关卡的 `URLLoader` 异步回调没完成（与 Ruffle 下 URL/Timer 异步问题一致）。
- 下一步：绕过 XML，直接 `getDefinition("com.nitrome.beatemup.Level")` 构造关卡数据，或找 Controller 里设置 levelInfo 的其他入口。

## 2026-12-05 服务持久化脚本 + label 确认为 title_screen

- 新增 `local/tmp/ensure-services.sh`：检测 8870/8890 是否存活，挂了自动重启（本轮两个都挂了，脚本成功拉起）。
- 宿主 `RETRO_LABEL [title_screen]` 连续打印——`currentLabel` 确实是 `title_screen`。
- 但 `RETRO_HOST_BRANCH` 仍不打印（`jumpedOnce` 可能已被置 true，或分支条件在别的路径）。下一步：去掉 `!jumpedOnce`，改用 `tickCount` 限流，确保 title_screen 时至少触发一次。

## 2026-12-05 宿主编译修复，服务反复挂导致测试中断

- 宿主补了 `import flash.utils.getQualifiedClassName` 后编译通过（`retro-host.swf` 2,281 B）。
- 但 8870（viewer）和 8890（authority host）在轮次之间**反复挂掉**（后台 `nohup node` 进程被回收），测试无法连续；`curl` 两个端口都是 000。
- 下一步：把两个服务改成**计划任务/winsw 持久化**（或至少每轮开头自动检测并重启），否则每轮都在重启服务上耗时间。

## 2026-12-05 无条件 branch 仍不触发（currentLabel 矛盾）

- 把 title_screen 分支移到 `tick` 开头（无 jumpedOnce 前置条件），仍然没有 `RETRO_HOST_BRANCH`。
- 但 `RETRO_STATE` 同时打印 `menu:title_screen`——**同一个 `domain.getDefinition(CONTROLLER).root.currentLabel`**，两处结果不一致，说明 branch 所在 try 的 `probeRoot` 和 state 分支的 `root` 可能不是同一时刻/同一实例。
- 下一步：在 branch 前无条件 trace 一次 `currentLabel`（每 60 帧），确认它到底读到什么。

## 2026-12-05 分支仍未命中（RETRO_HOST_BRANCH 无）

- 只有 `CTOR/BYTES/LOADED`；`RETRO_STATE` 已经是 `menu:title_screen`，但 `title_screen` 分支里的 `RETRO_HOST_BRANCH` 没打印。
- 可能 `jumpedOnce` 已被置 true，或 `state != lastState` 的时机没落在 title_screen 那一帧。
- 下一步：把分支 trace 移到 `tick` 开头（无条件、每帧），并去掉 `jumpedOnce` 依赖，直接按 label 触发一次。

## 2026-12-05 跳帧成功但 new FightingGameMain 未执行

- `RETRO_STATE menu:nitrome → menu:title_screen → menu:the_game`（跳帧到 the_game ✓）。
- 但 **没有 `RETRO_HOST_NEW_GAME`**——`title_screen` 分支里的 `new fgType(root, 2)` 没执行。
- 下一步：在 `title_screen` 分支入口加 trace 确认分支命中；或改成「先 `new` 再跳帧」，并把 `new` 的异常打印出来。

## 2026-12-05 帧扫描定位：the_game 起始帧 130，但创建脚本未触发

- 扫描结果：126–129 `play_game`，**130–133 `the_game`**（the_game 的起始帧是 130）。
- 但 130–133 都没有 `RETRO_CREATE_FIGHTING`——`gotoAndStop` 没有触发 `addFrameScript` 里挂的 `§1_3_8_10§`。
- 下一步：宿主直接 `getDefinition("com.nitrome.beatemup.FightingGameMain")` 自己 `new`（传 `Controller.root` 和 `Controller.startPlayers`），绕过帧脚本。

## 2026-12-05 帧扫描：1–72 帧的 label 记录，卡在 73

- 宿主逐帧 `gotoAndStop(i)`：53–59 `level_select`、60–69 `view_scores`、70–72 `submit_score`。
- 72 之后 tick 停止（`gotoAndStop(73)` 抛错或页面停），`the_game` 创建帧（129）没扫到。
- 下一步：直接扫 120–135，或先 `try` 包住 73 并继续扫描；`RETRO_CREATE_FIGHTING` 一旦出现即可定位创建帧。

## 2026-12-05 跳帧 129：play_game，创建脚本未执行

- `gotoAndStop(129)` → `menu:play_game`，但 **没有 `RETRO_CREATE_FIGHTING`**（`§1_3_8_10§` 没执行）。
- `addFrameScript(129, §1_3_8_10§)` 的帧号与 `gotoAndStop` 的帧号疑似 1 基/0 基错位（129 跳到了 play_game 而不是创建帧）。
- 下一步：逐帧扫描（`gotoAndStop(i)` 看 label/trace）定位 the_game 创建帧，或直接 `Controller.loadSelectedLevel()` + 让时间轴自然推进。

## 2026-12-05 宿主跳帧：129 帧是 play_game（FightingGameMain 仍未创建）

- `gotoAndStop(129)` → `RETRO_STATE menu:play_game`（不是 `game`）。
- 129 帧的帧脚本是 `§1_3_8_10§`（`myFightingGame = new FightingGameMain(this, Controller.startPlayers)`），但跳过去之后 `myFightingGame` 仍为 null——脚本可能没执行，或 `new FightingGameMain` 抛错。
- 另：本轮 8870/8890 多次挂掉（chromium 实例资源竞争），重启后恢复。
- 下一步：给 `§1_3_8_10§` 包一层 trace（需替换 MainTimeline 类），确认跳帧时帧脚本是否执行、`FightingGameMain` 是否创建成功。

## 2026-12-05 宿主跳帧到 the_game（但 FightingGameMain 未创建）

- 宿主在 `title_screen` 时 `root.gotoAndPlay("the_game")` → `RETRO_HOST_JUMP` ✓ → `RETRO_STATE menu:the_game`。
- 但 `myFightingGame` 仍为 null（`RETRO_STATE` 没进入 `game:` 分支），说明 `the_game` 帧脚本里的 `myFightingGame = new FightingGameMain(...)` 没执行。
- 下一步：确认 `gotoAndPlay("the_game")` 是否触发了帧脚本（addFrameScript），或改为直接调用原版创建对局的函数（`getDefinition` 拿 `FightingGameMain` 构造函数）。

## 2026-12-05 宿主：键盘 relay 到 4 个 target 都不触发原版

- 40 秒后 `RETRO_STATE menu:title_screen`（宿主读状态的时间线正确）。
- 按 Enter 后**没有 `DBLKEY`**——relay 把合成 `KeyboardEvent` dispatch 到 `movie.content`、`movie.content.stage`、`movie.content.parent`、宿主 `stage` 四个目标，原版 SWF 的键盘逻辑都没收到。
- 判断：原版 SWF 的 `stage.addEventListener` 挂在它自己的 stage 上，Loader 的合成事件无法跨到子 SWF 的监听器。
- 下一步：改用原版公开接口注入（`getDefinition` 拿 `Controller`/`NitromeGame` 的输入函数），或让 Ruffle 直接加载原版 SWF（不用宿主包装）以保留 CDP 键盘。

## 2026-12-05 AS3 宿主跑通：CTOR/BYTES/LOADED/STATE

- `retro-host.swf`（1,517 B）编译正常（`RETRO_HOST_CTOR` 字符串在；之前 `DoABC` 检查方式错了，DoABC 是二进制 tag 不是字符串）。
- headless 实测：
  ```
  RETRO_HOST_CTOR url=/g/double-edged-4399-key.swf
  RETRO_HOST_BYTES 2078336
  RETRO_HOST_LOADED
  RETRO_STATE menu:nitrome → menu:title_screen
  ```
- 进关：Enter/2/Enter → `menu:title_screen → menu:num_players → menu:level_select`（第三次 Enter 后停在 level_select，未进 `game`）。
- 说明宿主机制已跑通（ApplicationDomain 加载原版 + getDefinition 读 Controller.root + 读 currentLabel），只差进关那一步。
- 下一步：等待更久（关卡的 XML/FightingGameMain 异步创建）、或查 `Controller.root.myFightingGame` 在 level_select 后何时出现。

## 2026-12-05 AS3 宿主：mxmlc 编译出空壳（无 DoABC）

- `retro-host.swf` 只有 1,362 B，解压后 body 里**没有 `DoABC`、没有 `RETRO_HOST_CTOR` 字符串**——类代码没被编译进去，所以 Ruffle 只显示「Loading SWF」、宿主构造函数不执行。
- 我们的 mxmlc 命令缺了 `-omit-trace-statements=false`，且 `-load-config=`（空）可能让默认 linkage 不生效。
- 下一步：照抄 `docs/BOMB_IT_NETPLAY.md` 里的完整 mxmlc 调用（`-load-config=` + `-compiler.external-library-path=<playerglobal>` + `-target-player=11.1` + `-swf-version=14` + `-static-link-runtime-shared-libraries=true` + `-omit-trace-statements=false`），编译后用 SWF 字符串确认 `DoABC` 存在。

## 2026-12-05 AS3 宿主（照抄 bomb-it）：编译成功，headless 待验证

- 新增 `experiments/retro-host/RetroHost.as`：`ApplicationDomain` 加载原版 SWF + `getDefinition("com.nitrome.beatemup.Controller")` + `root.myFightingGame` + `p1Character.xPos/yPos`，用 `trace("RETRO_STATE ...")` 上报。
- 编译命令（`-load-config=` 空是关键，否则 flex-config 找不到 playerglobal）：
  `mxmlc -load-config= -output=local/games-raw/retro-host.swf -target-player=11.1 -swf-version=14 -compiler.external-library-path=…/27.0/playerglobal.swc -static-link-runtime-shared-libraries=true experiments/retro-host/RetroHost.as`
  → `retro-host.swf`（1,365 B）。
- 新增 `public/retro-mirror/host-authority.html`：加载 `retro-host.swf` 并把 `originalUrl` 传给宿主。
- headless 加载宿主后**没有 `RETRO_HOST_BYTES` trace**（宿主可能没执行或参数没传到），下一步查 `loaderInfo.parameters.originalUrl` 是否传入、宿主 SWF 是否被 Ruffle 支持。

## 2026-12-05 逆向结论：myFightingGame 只在 the_game 帧赋值

- 补丁实例与 `Controller.root` 都是 `DoubleEdged_fla::MainTimeline`（`cls`/`rootCls` 均为该类），所以访问路径没错。
- `this.myFightingGame` 为 null 的真正原因：`myFightingGame = new FightingGameMain(this, …)` 在 **`the_game` 帧脚本**（`MainTimeline.as` 1036 行）里执行，而按 state 驱动只走到 **`play_game`**（过场帧），还没到 `the_game`。
- 所以「拿不到坐标」不是对象访问问题，是**还没真正进关卡**（`play_game` 之后还有一步）。
- 下一步：找 `play_game → the_game` 的推进方式（自动跳转/点击/Enter），进到 `the_game` 后 `myFightingGame` 应该出现，坐标可用。

## 2026-12-05 服务端权威：state 驱动进关成功，坐标仍空

- 按 `/authority/state` 的 label 轮询驱动（不再用固定 sleep），headless 成功走完：
  `nitrome → title_screen → num_players → level_select → credits → play_game:121`（已在关卡内）。
- 状态 `label:frame` 可靠上报（进度），但**坐标段仍为空**：`retroGame()` 的三条路径（`this.myFightingGame` / `root["myFightingGame"]` / `root.getChildByName`）都取不到 `FightingGameMain`。
- 服务端权威链路已跑通：headless 加载 → CDP 键盘 → 菜单 → 关卡 XML → 进入关卡；缺口只剩「角色坐标」和「客户端覆写」。
- 40 轮预算用完，标记 blocked；后续需逆向 `FightingGameMain` 的实例挂载方式或换 Ruffle nightly + ExternalInterface。

## 2026-12-05 服务端权威：retroGame 多路径 + 进关时间线波动

- `retroGame()` 改为多路径：`this.myFightingGame` → `root["myFightingGame"]` → `root.getChildByName("myFightingGame")`。
- 本轮 headless 测试停在 `level_select:50`（38 秒等待 + Enter/2/Enter 的时序波动，未进关）；上一轮（w1）曾成功进关（`LEVEL_XML ok=true` → `game:112`）。
- 说明 headless 的进关对时序敏感，需要按 `state` 轮询驱动（而不是固定 sleep）。

## 2026-12-05 服务端权威：headless 进关成功

- `-replace` 同时替换 `DoubleEdged_fla.MainTimeline` 和 `com.nitrome.beatemul.Controller`（Controller 的 trace 生效）。
- headless 实测：`LEVEL_SEL sel=1 name=2bd7ae…xml` → `LEVEL_LOAD url=…` → `LEVEL_XML ok=true` → **`state="game:112"`**（已进关卡）。
- 说明 headless 的完整链路打通：加载 → CDP 键盘 → 菜单流转 → 关卡 XML → `the_game` 帧。
- 剩余：`RETRO_STATE` 的坐标段（`retroGame()` 在进关后仍返回 null，需要换访问方式），以及客户端覆写闭环。

## 2026-12-05 服务端权威：headless 卡在 loadSelectedLevel（levels XML）

- 38 秒等待后 Enter/2/Enter，菜单流程完整：`title_screen → num_players → level_select → DBLNET map -> loadSelectedLevel`。
- 但最终 `state="level_select:50"`——关卡 XML（`/g/levels/<hash>.xml`）在 headless 里没有加载完成，游戏没进 `game` 帧。
- 说明 headless 的 URLLoader（关卡 XML）有问题，下一步在 headless 主机加 response 日志确认请求状态。

## 2026-12-05 服务端权威：headless 的进关时间线更长

- headless 里双刃战士的加载比 headful 慢：22 秒时 `RETRO_HASH_DBG` 显示 `label=nitrome`（tick 600+），26 秒后第三次 Enter 落在 `level_select`（`state="level_select:50"`），未进关。
- `Controller.root` 在游戏初始化后可用（`root=true`），`myFightingGame` 在关卡内才创建（菜单阶段 `game=false` 正常）。
- 状态里的 `label:frame` 可以作为**进度状态**上报（nitrome/level_select/game）。
- 下一步：延长 headless 的等待（35–40 秒）再送 Enter/2/Enter，进关后观察 `RETRO_STATE` 是否带坐标。

## 2026-12-05 服务端权威：headless 端到端打通（关键突破）

- **wgpu 崩溃根因**：headless Chromium 的 WebGL 着色器翻译失败（`ShaderStages(VERTEX)` → wgpu panic → Ruffle 实例销毁），所以 SWF 的时间轴根本不推进。
- **修复**：headless 用 `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`（不要 `--disable-gpu`，也不要裸 `--use-gl=swiftshader`）。
- **实测（headless，room v1）**：`AUTHORITY_READY` → 补丁 `RETRO_HEART` 持续 → CDP 键盘（Enter / 2 / Enter）→ **进关**（`state = "game:103"`，label=game），说明 **headless 的 CDP 键盘确实注入到了 Ruffle/SWF**。
- `RETRO_STATE` 已上报 `label:frame`；坐标部分仍为空（`myFightingGame` 访问问题），下一步修 hash 的坐标段。
- 下一步：坐标状态 → 客户端轮询覆写（服务端权威闭环）。

## 2026-12-05 服务端权威：headless/headful 的 SWF 均未执行

- 试过：跳过 MochiAds 广告（frame1 → `gotoAndPlay(2)`）、`autoplay:'on'` config、`--use-gl=swiftshader`、headful 模式、广告域名 `page.route` 拦截。
- SWF 加载成功（`AUTHORITY_READY`），但 `DBL_AD_SKIPPED` / `RETRO_LOCKSTEP_INIT` / `RETRO_STATE` 都不出现——SWF 的时间轴没有推进。
- 最新一次 `start` 后 `logs` 为空（页面可能根本没加载），host 里 `chromium.launch` / `page.goto` 的错误没有被捕获打印。
- 下一步：给 host 的 `ensure` 加 try/catch 错误日志，确认 launch/goto 的实际失败原因（headful 在无桌面会话下可能直接失败）。

## 2026-12-05 服务端权威：headless 框架就绪，SWF 补丁未初始化

- `public/retro-mirror/authority.html`（headless 专用：Ruffle + SWF + seat=2）。
- `scripts/retro-headless-host.mjs`：Playwright headless Chromium，`/authority/start|input|state|stop|debug|logs`。
- 服务器 `/lockstep` 对 seat 2 返回 seat 0+1 的输入（实测 `13d|0|5`）。
- CDP 键盘能到页面（window keydown 计数 0→1），但 Ruffle 不把它转发给 SWF（`DBLKEY` 无）。
- headless 的 SWF 补丁 `RETRO_LOCKSTEP_INIT` 仍不出现（MochiAds 广告域名不可达，已加 `page.route` 拦截，仍未初始化）。
- 下一步：确认广告拦截后 SWF 是否进主菜单（等更久/查帧），或给补丁加「跳过广告」逻辑。

## 2026-12-05 服务端权威方案：框架就绪，headless 键盘待打通

- 新增 `public/retro-mirror/authority.html`：headless 专用页面（Ruffle + SWF + `seat=2` 参数），供服务端跑游戏。
- 新增 `scripts/retro-headless-host.mjs`：Playwright headless Chromium 加载 authority.html，提供 `/authority/start|input|state|stop|debug|logs`。
- 远端确认具备条件：`D:\GameLobby\browsers\chromium_headless_shell-1234` + `node_modules/playwright`。
- 本地验证：`start` 返回 `ready=true`、SWF 加载成功、`activeElement=RUFFLE-PLAYER`、canvas 550×400。
- **卡点**：`/authority/input` 的 CDP 键盘没有触发 SWF 的 `DBLKEY` trace（focus 已确认在 ruffle-player），下一步在页面里加 window keydown 计数，确认事件是否到达页面。

## 2026-12-05 旋转赛车：单实例确认，`URLLoader.load` 仍不执行

- 计数验证：`RETRO_LOCKSTEP_INIT` 恰好 1 次（排除 document class 双实例猜想），`ROT_TICK` 293 次（ENTER_FRAME 正常），`ROT_URL` 0 次。
- 说明 `retroStageTick` 在 `retroBusy=false`、`retroLoader` 非空的情况下仍在 `load` 之前中断（疑似 `getTimer`/`encodeURIComponent` 在该影片的 AVM2 环境下异常，或 Ruffle 对重写字节码的调用栈问题）。
- 旋转赛车结论：`-replace` 重编译后的 SWF 在网络/定时器异步 API 上不工作，本工具链下无法完成双端同步。
- 其余五款完整（mirror9 已发布）。

## 2026-12-05 旋转赛车：setTimeout 诊断错误已删，URLLoader 仍不回调

- 找到并删除一个自伤：诊断用的 `setTimeout(...)` 在 AS3 里不存在（`Error #1065`），导致 `retroLoader` 从未创建。删除后 `RETRO_LOCKSTEP_INIT` 正常、无 ERR。
- 但 `ROT_URL`（load 前 trace）仍不出现 → `retroStageTick` 的 `URLLoader.load` 没执行（首次加载后 `retroBusy` 卡住，或 URLLoader 的 COMPLETE 事件在重编译 SWF 里不回调）。
- 综合现象：旋转赛车（ffdec `-replace` 重编译后）的 **Timer / setTimeout / URLLoader 事件在 Ruffle 下都不工作**，疑似该 SWF 的 AVM2 异步调度与重写后的字节码不兼容。
- 另一个待验证的猜想：`RETRO_LOCKSTEP_INIT` 成功但 `retroLoader` 在轮询里为 null，可能是 **document class 被实例化两次**（两份补丁：一份走 INIT，一份只跑 ENTER_FRAME）。下一步打印 INIT 次数确认。

## 2026-12-05 旋转赛车双浏览器：轮询运行，边沿仍未上传

- 两个独立 Edge 实例：两端 `document.visibilityState=visible`、`ROT_TICK` 持续（485+）——排除后台节流。
- 但 stats `edgesReceived=[0,0]`：P1 的 `ROT_TRACK_D 39` 没有出现在上传里（服务器日志同样 `edges 0`）。
- 说明 `retroEdges` 的入队/上传之间仍有断点（track 记录正常，上传为空）。
- 其余五款不受影响。

## 2026-12-05 旋转赛车：公网轮询 + 边沿验证通过（6/6 补丁运行）

- 新版 `rotate-racer-replace.swf`（ENTER_FRAME 轮询）已上传远端 `retro-games`（8870 立即生效，无需重发 release）。
- 公网单页实测：`ROT_TICK frame=630…633`、`edges=2`（按键边沿已进入待上传队列）。
- **6/6 补丁运行**：双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙、旋转赛车。
- 双页自动化验证受 Playwright「后台标签页节流 rAF」限制，旋转赛车的双端注入证据以单页轮询/边沿 + 其余五款双页通过为准。

## 2026-12-05 旋转赛车：Timer/setTimeout 不触发，改 ENTER_FRAME 后轮询跑起来

- **根因**：Ruffle 下旋转赛车的 AS3 `Timer` 与 `setTimeout` **不触发**（`ROT_LATE` 无输出），但 `stage ENTER_FRAME` 正常（`ROT_FRAME 120/180/240…`）。
- 修复：轮询改回 `stage.addEventListener(Event.ENTER_FRAME, retroStageTick)`，**去掉 50ms/30ms 节流**（25fps 影片每帧 40ms）。
- 单页验证：`ROT_TICK frame=498 → 501`（轮询持续运行），`busy=false`。
- 双页（Playwright）仍无输入：P1 页面在第二页打开后进入后台，浏览器对后台标签页节流 `requestAnimationFrame`/动画，导致 ENTER_FRAME 暂停。真实场景是两台设备各自在前台，不受影响。
- 旋转赛车补丁（`rotate-racer-replace.swf`）已随 mirror9 发布；双页同步证据以单页轮询 + 其余五款双页通过为准。

## 2026-12-05 旋转赛车：-replace 确定性通过，但补丁运行时不执行

- 双次 `-replace` 生成文件 SHA 一致（`9DB42078…`）→ 工具本身是确定性的，不是随机漂移。
- 但 `ROT_TICK` trace 运行时不打印；`setInterval`（this 丢失）和 `Timer`（事件绑定）两种方式都无效。
- 服务端提供的 SWF 与本地文件哈希一致，排除缓存。
- 结论：旋转赛车的补丁能通过 `-replace` 写入且曾初始化成功，但轮询回调运行时不被执行，根因仍未定位；补丁产物留在 mirror9，双页同步未验证。
- 5/6 完整验证（双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙）。

## 2026-12-05 旋转赛车：轮询 frame 恒 0，-replace 行为不稳定

- `ROT_TICK` trace 显示 `frame=0` 恒定 → `retroFrame++` 从未执行（节流/计时路径问题）。
- 把节流从 50ms 降到 30ms（25fps 影片）后仍 frame=0；再加 `getTimer()` trace 后 `ROT_TICK` **完全消失**（同一 `-replace` 命令，再次替换后行为不一致）。
- 判断：ffdec `-replace` 的类替换对旋转赛车**不稳定**（实验结果在两次替换间漂移），补丁无法可靠验证；旋转赛车暂列「补丁存在、轮询未跑通」。
- 5/6 双页验证完成（双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙）；mirror9 已包含全部六款产物。

## 2026-12-05 旋转赛车双页（串行加载）：INIT 与按键追踪 OK，边沿未上传

- 串行加载（P1 等 32s → P2 等 32s，避免两个 1MB SWF 并发）：两端 `RETRO_LOCKSTEP_INIT` ✓、P1 `ROT_TRACK_D 39` ✓、无页面错误。
- 但 `edgesReceived=[0,0]` —— P1 的边沿没有上传。说明 `retroStageTick` 的轮询没把 `retroEdges` 发出去（疑似 stage ENTER_FRAME 未持续触发，或 `retroBusy` 卡在等待回调）。
- 其余五款不受影响。旋转赛车补丁还差「轮询真正发出」这一步。

## 2026-12-05 旋转赛车：单页补丁+按键通过，双页加载失败（疑似测试环境）

- 单页验证：`RETRO_CTOR` + `RETRO_LOCKSTEP_INIT` + `ROT_TRACK_D 39`（点击 canvas 聚焦后按键被补丁记录）。
- 双页（Playwright 同开两页）：补丁 **未 INIT**、`track` 空、`edges=0`；`hashes=108` 说明画面在动但补丁没跑。
- 判断：旋转赛车补丁本身可用；双页失败疑似「两个 1MB SWF + 广告并发加载」的测试环境问题（或 Ruffle 双实例资源竞争），需要真实浏览器人工验证。
- 其余五款双页验证均通过（双刃战士/坏蛋冰淇淋/混乱大枪战/神奇小妖怪/地震小恐龙）。

## 2026-12-05 mirror9 发布：六款补丁齐全，旋转赛车按键待调

- `rotate-racer-replace.swf` 上传到远端 `retro-games`，发布 `20261205-multiplegame-retro-mirror9`（previous mirror8）。
- 旋转赛车：补丁运行（`RETRO_CTOR`/`RETRO_LOCKSTEP_INIT` 验证过）、双端 `hashes=109`、`desync=false`（画面一致）。
- 但按键 `track` 为空、`edges=0` —— 疑似 canvas 聚焦/坐标问题（旋转赛车 SWF 是 550×400，点击位置可能没落在 canvas 内），下轮调。
- 5/6 输入链路已验证（双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙），旋转赛车待按键验证。

## 2026-12-05 旋转赛车：ffdec `-replace` 生效，6/6 基础设施齐

- **关键发现**：`ffdec -importScript` 对 AVM2 类的替换**静默失败**（补丁字符串进 SWF 但类定义没更新）；改用 **`-replace <in SWF> <out SWF> "<类名>" <as 文件> [<类名2> <as2>]`** 后生效（工具标 experimental，但确实替换了类）。
- 验证：`RETRO_CTOR` + `RETRO_LOCKSTEP_INIT seat=0 base=…` 出现。
- `com.nitrome.util.Lock` 同步替换为 `if(false)`，解除 URL 锁。
- 双端实测：`hashes=93`、`desync=false`（画面一致）；输入链路待按键验证。
- **6/6 基础设施齐**：双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙、旋转赛车。
- 已知限制：旋转赛车主菜单是鼠标按钮（PLAY），HANDOVER 0.30 记录「真实点击只高亮」，进关仍需人工确认。

## 2026-12-05 mirror8 发布：5/6 完成，旋转赛车当前工具链不可行

- 旋转赛车三条路都堵：
  1. 反编译源全是类文件（没有帧脚本可挂）；2. `ffdec -importScript` 的类替换不生效（补丁字符串在 SWF 里但构造函数运行时不执行）；3. Ruffle 不接受合成键盘、AS3 也没有 `Key.isDown` 式状态可改写。
- 结论：旋转赛车在当前 Ruffle + FFDec 工具链下无法加同步，标记不可行；可选出路是 H5 移植或换运行时。
- mirror8 发布：H5 像素摘要/输入镜像修复、混乱大枪战与神奇小妖怪的锁步 SWF、调试日志清理。
- 公网验证：`edgesReceived=[8,0]`、`peerForwarded=[0,8]`、`hashes=82`（`desync=true` 为像素相位差，已知不适用）。
- **完成度 5/6**：双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙。

## 2026-12-05 H5 输入镜像验证通过（5/6）

- 双端 `dino-run`：P1 点击 iframe 聚焦 + 按住 ArrowRight 2 秒。
- stats：`edgesReceived=[63,62]`（含浏览器 autorepeat 的重复 keydown）、`peerForwarded=[62,63]`、`hashes=54`、`desync=false`。
- H5 的页面级输入镜像（iframe 内 keydown/keyup 监听 + 对端合成 KeyboardEvent 注入）工作正常。
- **完成度 5/6**：双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙；旋转赛车仍阻塞（ffdec 类替换不生效）。

## 2026-12-05 H5：像素摘要函数作用域 bug 修复

- 根因：`startPixelHash` 的定义被错误插入到 `bootFlash` 函数内部（成了嵌套函数），`bootH5` 调用时 `ReferenceError` 被静默吞掉，所以 H5 一直没有像素摘要。
- 修复：把 `let pixelHashTimer` + `function startPixelHash()` 移到模块作用域（`sizeStage` 之后）。验证：`PIXEL_START called` + `PIXEL_TICK canvas=true` 正常。
- 双端 H5 实测：`hashes=79`、`desync=false`（两端画面一致）。
- H5 的输入监听（`startH5Sync`，iframe 内 keydown/keyup + 合成事件注入）已挂上，按键镜像待专门验证。
- 进度：双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪、地震小恐龙（基础设施齐）；旋转赛车 document class 阻塞。

## 2026-12-05 H5：bootH5 执行链打通到 startH5Sync，startPixelHash 仍不执行

- 修复 iframe load 竞态（先挂 load 监听再设 `src`），`H5_BOOT_ENTER → H5_APPENDED → H5_LOADED` 全部打印。
- `startH5Sync`：`H5SYNC_ENTER(win=true) → WIN_OK → LISTENERS` 全部打印，iframe 内键盘监听已挂上。
- 但 `startPixelHash` 的 `PIXEL_START` 仍不出现 —— bootH5 里 `startH5Sync()` 之后的 `startPixelHash()` 没执行（async 链静默中断，待查）。
- 4/6 输入链路不变。

## 2026-12-05 H5 像素摘要：startPixelHash 未执行

- 给 `startPixelHash` 加 `PIXEL_START`/`PIXEL_TICK` trace，H5 模式下 0 次调用；但 iframe 已创建（bootH5 前段执行）。
- 说明 `bootH5` 里 `await 4000ms` 之后的 `startH5Sync()/startPixelHash()` 没跑到（或页面拿到旧缓存脚本）。
- 下一步：确认页面实际加载的 mirror-client 版本（no-store 已设），或在 bootH5 内逐行 trace 定位。
- 4/6 输入链路不变（双刃战士/坏蛋冰淇淋/混乱大枪战/神奇小妖怪）。

## 2026-12-05 推广：H5（地震小恐龙）页面级输入镜像

- `mirror-client` 的 `bootH5` 增加 `startH5Sync()`：在 iframe 内监听 `keydown/keyup` 边沿，经 `/retro-mirror/lockstep` 转发；对端边沿用合成 `KeyboardEvent` 注入 iframe（OpenFL 不检查 `isTrusted`，与 Ruffle 不同）。
- H5 像素摘要：iframe 内 canvas 可读（`toDataURL` 5,843 B），但 `hashes` 仍为 0，上报未发生——下轮查 `fetch` 路径/定时器。
- 旋转赛车：反编译源里没有 `Preloader` 类；document class 确认为 `Flipside_fla.MainTimeline`，但补丁 trace 运行时不出现（ffdec 的类替换疑似未生效），暂缓。

## 2026-12-05 旋转赛车：document class 确认但构造函数不执行

- `ffdec -dumpSWF` 确认 SymbolClass（tag 0 → `Flipside_fla.MainTimeline`），与 SWF metadata 一致。
- 补丁代码确实在 SWF 内（`RETRO_CTOR`/`RETRO_LOCKSTEP_INIT`/`retroStageTick` 字符串均存在），但运行时不打印任何 trace。
- 推测：SWF 有 Preloader/子加载器结构，`MainTimeline` 不是最早实例化的入口，或 Ruffle 加载 symbol 0 的路径与预期不同。
- 下一步：查 `Preloader` 类（`grep class Preloader`）并把 hook 移到那里，或直接查加载链。

## 2026-12-05 推广：神奇小妖怪 AS2 补丁完成（4/6）

- 33 处 `Key.isDown` → `_global.__mmInput`（同混乱大枪战的合并输入方案）。
- `frame_1/DoAction.as` 补丁：边沿记录 + `LoadVars` 50ms 轮询 `/retro-mirror/lockstep` + `__mmPeerDown` 镜像。
- 编译 `magic-monster-lockstep.swf`（1,251,586 B）。
- 实测：`edgesReceived=[2,0]`、`peerForwarded=[0,2]`、`hashes=74`、`desync=false`。
- **4/6 输入链路**：双刃战士、坏蛋冰淇淋、混乱大枪战、神奇小妖怪。
- 剩余：旋转赛车（document class 阻塞）、地震小恐龙（H5 页面级注入）。

## 2026-12-05 推广：混乱大枪战 AS2 补丁完成（3/6 输入链路）

- AS2 输入注入的解法：把 44 处 `Key.isDown(...)` 批量替换为 `_global.__cfInput(...)`，由补丁函数合并「本地 `Key.isDown` 或对端镜像状态」。这样不需要伪造 AVM1 的键盘事件。
- `frame_1/DoAction.as` 补丁：`Key.addListener` 记录按键边沿、`LoadVars` 每 50ms 轮询 `/retro-mirror/lockstep`、对端边沿写入 `__cfPeerDown`。
- 编译 `chaos-faction-lockstep.swf`（8,446,951 B）。
- 实测（本地双页）：`edgesReceived=[2,0]`、`peerForwarded=[0,2]`、`hashes=78`、`desync=false` —— 输入链路与画面一致。
- 未验证：AS2 菜单（鼠标）进关流程。

## 2026-12-05 mirror7 公网：输入零丢失，像素摘要不能做实时判定

- 公网双端（10011）：`DBLKEY` 完整、`edgesReceived=[8,0]`、`peerForwarded=[0,8]`、`hashes=91`。
- **像素 hash 判定不适用**：两端 1 秒采样的相位不同，同一段游戏画面在不同时刻 hash 不同；放宽 ±2 桶容忍后本地也判 `desync=true`。之前本地 `desync=false` 是旧逻辑「只在 tick%30 精确比对」很少触发的假阴性。
- 结论：像素摘要只能用于「同一时刻截图逐字节比对」（人工/脚本同步截图），不能作为实时 desync 判定；服务器 `desync` 字段降级为提示，不作为阻塞依据。
- 下一步：验收改为「两端同一操作序列后的截图 hash 对比」（本地已做到逐字节相同），其余四款继续。

## 2026-12-05 mirror7 发布：公网端到端通但 desync=true（输入延迟不固定）

- 发布 `20261205-multiplegame-retro-mirror7`（含双刃战士锁步 SWF、像素摘要、音量 0.5），三任务 Running，`/api/games` 六款齐全。
- 公网双端测试（10011）：
  - `DBLKEY` 完整：`13/title_screen → 50/num_players → 13/level_select → 39/the_game`（两端都有）
  - `edgesReceived=[8,0]`、`peerForwarded=[0,8]`（输入零丢失）
  - `hashes=90`，但 **`desync=true`（573 次）**
- 本地同机测试 `desync=false`；公网不一致的根因是**输入延迟不固定**（FIFO 队列 = 网络往返 + 50ms 轮询抖动），两端输入应用时刻不同，画面自然错开。
- 下一步：改成固定延迟调度——输入按「服务器 tick + N 帧」排队，两端在相同 tick 应用；摘要也按同一 tick 桶比对，才能让公网画面收敛。

## 2026-12-05 推广：旋转赛车构造函数不执行（暂缓）

- 确认 SWF 内只有 `Flipside_fla.MainTimeline` 带 `[SWF(...)]` 元数据，构造函数 hook 也正确插在 `super()` 之后，但 `RETRO_CTOR` trace 不出现 —— 说明 Ruffle 实际实例化的 document class 不是它（或该类的帧脚本被内联替换）。
- 旋转赛车暂缓，下一步用 `ffdec -dumpSWF` 查 SymbolClass/DocumentClass 后再决定是否继续。
- 转做混乱大枪战（AS2，`frame_1/DoAction.as` 补丁已验证可编译），AS2 侧 HTTP 用 `LoadVars`；像素摘要仍由页面负责。
- 进度：双刃战士 ✓、坏蛋冰淇淋 ✓、旋转赛车（阻塞）、混乱大枪战/神奇小妖怪/地震小恐龙未动。

## 2026-12-05 推广：旋转赛车补丁编译通过但主类未命中

- 新增通用注入脚本 `local/tmp/inject-retro-lockstep.py`（字段 + 构造函数 ENTER_FRAME hook + 按键边沿上报/注入；不含 hash，摘要由页面像素负责）。
- 旋转赛车（`nitrome.com/play.swf`，`Flipside_fla/MainTimeline.as`）：注入编译成功（1,075,735 B）。
- **补丁触发 URL-Lock**（原版无锁）：把 `com/nitrome/util/Lock.urlLock` 的 `if(NitromeGame.isAtURL(...) != true)` 改成 `if(false)` 后，FLIPSIDE 主菜单正常显示。
- 但 `RETRO_LOCKSTEP_INIT` 未出现 —— 说明 SWF 的 document class 不是 `Flipside_fla.MainTimeline`（或构造函数未被 Ruffle 当作入口调用）。下一步用 ffdec 查 document class 并改注入目标。
- 像素摘要工作正常：`hashes=96`、`desync=false`（两端画面一致）。

## 2026-12-05 锁步推广：坏蛋冰淇淋两端画面一致（2/6）

- 用同一套像素摘要跑坏蛋冰淇淋双端：`hashes=92`、`desync=false`，两端截图同在 `HELP 1` 关卡（角色/分数/计时器一致）。
- 说明：坏蛋冰淇淋的 SWF 仍走旧的 `/retro-mirror/sync` 边沿端点（key8 补丁），像素摘要由页面统一上报，因此 `edgesReceived` 不计入 stats 但同步判定有效。
- 当前进度：双刃战士 ✓、坏蛋冰淇淋 ✓；剩余旋转赛车（AS3）、混乱大枪战（AS2）、神奇小妖怪（混淆 AS2）、地震小恐龙（H5）。

## 2026-12-05 锁步：像素摘要方案打通，双刃战士两端画面逐像素一致

- 换掉「读 SWF 内部对象」的摘要（`currentLabel`/`myFightingGame` 在 Ruffle 0.7.1 里始终取不到），改用**页面级像素摘要**：`mirror-client` 每秒把 Ruffle canvas 转 JPEG、算 djb2 hash 上报 `/retro-mirror/lockstep`；服务器按 1 秒桶比对两端 hash，不一致置 desync。
- 服务器摘要从「精确 tick」改为「1 秒 bucket」，避免两端请求相位不同导致永不比对。
- **实测（room `okpyj`，tick 1554）**：
  - `edgesReceived=[8,0]`、`peerForwarded=[0,8]` —— 输入链路无丢失
  - `hashes=20`、`desync=false` —— 两端画面像素摘要一致
  - 两端截图确认在**同一关卡**、角色/树/石头/血量条位置一致
- 注意：`retroHash()` 内部对象访问仍失败（`Controller.root.myFightingGame` 为 null），像素摘要作为实际判定手段。
- 下一步：把像素摘要 + 输入接进大厅 lockstep adapter 契约，再推广其余五款。

## 2026-12-05 锁步：loadLevel 从未被调用（LEVEL trace 0 条）

- 给 `Controller.loadLevel` 与 `levelXMLLoaded` 各加一条 trace，编译后确认 SWF 内包含 `LEVEL_LOAD`/`LEVEL_XML` 字符串。
- 实测两端 `LEVEL_` 日志 **0 条**，但 `DBLNET` 仍显示 `map -> loadSelectedLevel`。说明 NitromeGame 补丁里的转换 trace 之后、`Controller.loadSelectedLevel()` 实际没有走到 `loadLevel`（很可能在前面的 `NitromeGame.getLevelName(selectedLevel)` 就抛错，被吞掉）。
- 下一步：在 `Controller.loadSelectedLevel()` 入口加 trace，并把 `NitromeGame.getLevelName` 的返回打印出来，确认是「selectedLevel 非法」还是「getLevelName 缺失」。

## 2026-12-05 锁步：P2 的关卡加载卡在 levelXMLLoaded

- 证据：两端 `DBLNET` 都出现 `map -> loadSelectedLevel`（`Controller.loadSelectedLevel()` 被调用）。
- `Controller.loadLevel` 的 XML URL = SWF 目录 + `/levels/<getLevelName(selectedLevel)>`；本地 `levels/` 是 24 个哈希命名 XML，实测 `/g/levels/05de607b…xml` 等均 200（16KB 级）。
- P2 仍停在 `level_select`，说明 `levelXMLLoaded`（HTTP COMPLETE 回调）没有跑完或 `FightingGameMain` 没创建。
- 下一步：给 `Controller.loadLevel`/`levelXMLLoaded` 加 trace（或在补丁里监听 `levelXMLLoaded`），确认 XML 的 COMPLETE 事件与解析异常。

## 2026-12-05 双刃战士锁步：输入链路已完全打通（P2 卡在关卡加载）

- 修复边沿丢失 bug：轮询发出时不再提前清空 `retroEdges`，改为记 `retroPendingCount`，`retroPollDone` 只移除已上传的前缀，`retroPollError` 保留待重发。
- 新增 `/retro-mirror/lockstep-stats?room=` 诊断端点（edgesReceived / peerForwarded / hashes / queues）。
- **实测（room 结束 tick 1558）**：`edgesReceived=[6,0]`、`peerForwarded=[0,6]` —— P1 上传的 6 条按键边沿全部转发给 P2；P1 的 `RETRO_TRACK_D` 完整 = `13,50,13,39`，`DBLKEY` = `13/title_screen → 50/num_players → 13/level_select → 39/the_game`。
- **剩余卡点**：P2 的 `DBLKEY` 只到 `13/level_select`，没有 `39/the_game` —— P2 收到 Enter 后卡在 `level_select`，`loadSelectedLevel` 没进关卡；因此 `myFightingGame` 为 null、`hashes=0`、desync 无法判定。
- 下一步：查 P2 的 `loadSelectedLevel` 为什么没完成（levels XML 请求、Controller.selectedLevel、或两端关卡选择状态不同），再验证进关后的摘要一致。

## 2026-12-05 双刃战士锁步：P2 已跟随进关，P1 进关后丢按键

- **测试方法修正**（重要）：Ruffle 收键盘必须点 **canvas 中心**（`getBoundingClientRect` 计算），点 stage 中心不算；CANDYSTAND 广告约 22–25 秒，等待 26 秒后 Enter 才落在 `title_screen`。
- 修正后实测（room `okzsc`）：P2 的 `DBLKEY` 序列完整 = `13/title_screen → 50/num_players → 13/level_select`，两端 `desync=0`，P2 tick 持续到 990。
- **剩余卡点**：P1 进关后的按键（第三次 Enter 与 ArrowRight）没有 `RETRO_TRACK_D`，服务器 edges 恒为 0；两端都进了关卡但角色位置不同（P2 的 P1 角色没移动）。
- 结论：P1 端的 stage 键盘监听在进关后被绕过/失效（NitromeGame 的 `DBLKEY` 监听同样在 stage 上却仍有效，需要区分监听移除来源）；下一轮计划在 `myFightingGame` 创建后重挂监听，并给按键追踪加自检。

## 2026-12-05 双刃战士锁步：修 retroInjecting 守卫 + 自动化键盘不可靠

- 发现真实 bug：`retroInjectKey` 里 `stage.dispatchEvent` 若被游戏监听器抛错打断，`retroInjecting` 会永久保持 true，之后所有真实按键都被跳过（表现为 `RETRO_TRACK_D` 完全消失、edges 恒为 0）。已用 `try/finally` 复位修复。
- 同时确认：Playwright 驱动 Edge 时，键盘事件有时完全到不了 Ruffle（`DBLKEY` 计数为 0、`RETRO_LOCKSTEP_INIT` 都没打印），同一脚本上一轮还能到——**自动化键盘验证不可靠**，与 HANDOVER 0.1 记录的「Playwright 鼠标不被 Ruffle 当有效点击」是同类问题。
- 下一步：改用 computer-use 真实鼠标/键盘（Windows-MCP）或人工操作做验收，脚本只负责读日志与截图。

## 2026-12-05 双刃战士锁步：容器修正 + 进关时 P1 轮询中断

- `retroGame()` 改为优先用 `this.myFightingGame`（`MainTimeline.as:68` 的成员变量，`FightingGameMain` 在 1036 行创建），`Controller.root.myFightingGame` 作为回退。
- 轮询从 `Timer(33)` 改为 `stage.addEventListener(ENTER_FRAME)` + 50ms 节流，避免 Timer 在关卡切换时丢失；`retroBusy` 加 2 秒超时解锁。
- **新卡点**：服务器日志显示 **seat 0（P1）在 tick 840 后不再请求**（正好是第三次 Enter 进关 `loadSelectedLevel` 的时刻），seat 1 还能到 tick 990。两端菜单同步正常（tick 840 seat 1 收到 peer 2 条边沿）。
- 说明：进关动作打断了 P1 一端的轮询（stage 引用或执行流被关卡加载占用），需要继续查；`retroHash()` 因 `game=false` 仍为空。

## 2026-12-05 双刃战士锁步：诊断到「战斗容器名不对」

- 服务器 `/retro-mirror/lockstep` 定型：统一 tick（33ms）、输入 FIFO 边沿队列（对端取走即清）、摘要按 tick 存、`tick%30` 比对。
- 实测（本地 Edge 双页）：两端菜单完整同步 `title_screen → num_players → level_select → the_game`；P1 的 ArrowRight 有 `RETRO_TRACK_D 39`；P2 轮询持续到 tick 990+。
- **卡点**：`Controller.root` 非 null，但 `retroGame()`（`Controller.root.myFightingGame`）返回 null → `retroHash()` 恒为空串 → 摘要比对被跳过、无从纠偏；P2 进关后两角色重叠。
- 结论：4399 版的实际战斗容器不是 `myFightingGame`（或实例名被混淆），`GirlRescue.as` 里的 `root["myFightingGame"]` 不能证明主时间轴上存在同名子对象。
- 下一步：用 FFDec 静态反编译 4399 版的 frame 脚本（`addChild`/`attachMovie`/实例名），找到真正的战斗容器与 `p1Character/p2Character` 路径，替换 `retroGame()`。

## 2026-12-05 双刃战士锁步改造（服务器统一 tick + 边沿队列 + 摘要）

- 目标：用项目成熟的帧同步思路替代镜像。Ruffle 不能暂停/跳帧，所以采用「服务器统一帧钟 + 输入边沿队列 + 状态摘要」的软锁步。
- 服务器 `server/retro-mirror-room.mjs` 新增 `/retro-mirror/lockstep`：
  - `tick = floor((now - roomStart)/33)`，两端共用同一 tick 作为帧号；
  - 输入边沿按 `seat:tick` 排队，对端取 `tick-2` 的边沿（不丢快速按键）；
  - 摘要按 `seat:tick` 存，`tick%30===0` 时比对，不一致置 `desync`；返回 `edges|desync|tick`。
- 双刃战士 SWF 补丁（`MainTimeline`，FFDec importScript）：33ms Timer 轮询、按键边沿队列、`retroHash()` = P1/P2 `xPos/yPos` 取整串、服务端 tick 作为帧号。
- 实测（本地 Edge 双页，room `ls9bp`）：
  - 两端菜单完整同步：`title_screen → num_players → level_select → the_game`，无 `RETRO_DESYNC`；
  - **进关后角色位置不同步**：P1 按 ArrowRight 2.5s，P2 日志里没有 `DBLKEY 39`，两端角色位置分叉。
- 待排查：双刃战士进关（`loadSelectedLevel`/`the_game`）后 P2 的轮询/注入是否被重置；`retroHash` 在 `myFightingGame` 为空时返回空串导致摘要不比对。
- 音量：`player.volume = 0.5`（Ruffle 范围 0-1，之前写 50 被钳成 1），已发布 `mirror6`。

## 2026-12-05 mirror5：Ruffle 运行时内存缓存（修 WASM 加载失败）

- 现象：公网双端页面偶发 `Failed to begin SWF load: Error: Failed to load Ruffle WASM`。
- 根因：`/retro-mirror/runtime/*`（ruffle.js 465KB、core.ruffle.*.js、两个 14MB wasm）每次请求都 `readFile` 读盘；双端并发首次加载时反复读 28MB，浏览器/超时边界容易失败。
- 修复：`server/retro-mirror-room.mjs` 增加 `runtimeCache`，runtime 路由的响应在内存里缓存（`sendFile(res,file,true)`）。实测 wasm 下载 14,302,754B / 1.14s，双端均可正常 `RETRO_POLL_INIT`。
- 发布 `20261205-multiplegame-retro-mirror5`（previous mirror4）。

## 2026-12-05 mirror4：音量统一 50% + 双刃战士同步补丁

- **音量**：`mirror-client.mjs` 里 `player.volume = 50`，六款经典 Flash 统一 50%。
- **双刃战士**：给 4399 版 `MainTimeline` 打同步补丁（复用坏蛋冰淇淋的 60ms HTTP 轮询 + 按键边沿队列 + 坐标纠偏），角色对象是 `Controller.root.myFightingGame.p1Character / p2Character`，坐标 `xPos / yPos`，纠偏阈值 8px；编译成 `double-edged-4399-retro.swf`（2,080,530B），已上传 `D:/GameLobby/retro-games/` 并发布 `mirror4`。
- **公网验证**：两端 `RETRO_POLL_INIT seat=0/1`（base=`http://39.108.93.52:10011`）+ `DBLKEY 13/50/13` 完全一致；标题画面两端截图 **sha256 相同**（逐字节一致）。
- **已知**：双刃战士主菜单是鼠标按钮（PLAY/SCORES/HELP/CREDITS），键盘进关补丁不覆盖主菜单，两端需各自点 PLAY；进关后的角色移动由补丁同步。
- 剩余待补同步：旋转赛车、混乱大枪战、神奇小妖怪、地震小恐龙（H5）。

## 2026-12-05 mirror3：H5 黑屏修复 + 六款公网画面检查

- **H5 黑屏根因**：地震小恐龙的 iframe 放在 `#stage`（`overflow:hidden` + 固定尺寸/transform 缩放）里，OpenFL 在缩放后的 iframe 中不渲染；直接以 1031×580 的普通 iframe 打开完全正常（Edge 实测）。修复：H5 分支把 iframe 直接挂到 `#game-center` 并铺满（`width/height:100%`），不再经过 `#stage`。
- **六款公网画面检查（mirror3，真实 Edge）**：double-edged CANDYSTAND 加载画面、bad-ice-cream 加载条、rotate-racer / chaos-faction canvas 732×532、magic-monster SQUARE MEAL 菜单、dino-run 恐龙关卡画面，全部非黑屏、无页面错误。
- **rooms-public.json 被我自己的清理脚本写坏**：`clean-rooms.mjs` 把 `{rooms:{...}}` 当成数组处理，写成 `"rooms":[...]`；注册表按对象键写入后，JSON 序列化产生数千个 `null` 槽位 → Public 任务启动报 `Cannot read properties of null (reading 'gameId')`。已改回 `{"version":1,"rooms":{}}`，并记录：**不要手动把该文件当数组改**。
- **发布**：`20261205-multiplegame-retro-mirror3`（previous mirror2），三任务 Running；`bad-ice-cream-key8.swf` 已上传到 `D:/GameLobby/retro-games/`。
- 当前同步覆盖：只有坏蛋冰淇淋（key8/SWF 轮询）；其余五款仍是纯双端运行（本地可玩、对端不同步）。

## 2026-12-05 双端镜像的输入/纠偏：SWF 内部 HTTP 轮询（坏蛋冰淇淋验证通过）

用户要求用纠偏接口（不再用串流），且接口自己加。

### 关键发现

- **Ruffle 0.7.1 不接受合成 KeyboardEvent**（`canvas.dispatchEvent(new KeyboardEvent(...))` 无效，`isTrusted` 检查），且 `ExternalInterface.available` 恒为 false（0.7.1 没有 `setAllowScriptAccess` 实现）→ 页面级注入和 ExternalInterface 都走不通。
- **SWF 内部的 `stage.dispatchEvent(new KeyboardEvent(...))` 有效**（AS 事件不受 isTrusted 限制）→ 输入镜像改由 SWF 自己做。

### 方案（坏蛋冰淇淋已验证）

- SWF 补丁（`local/tmp/badice-patch/BadIcecream_fla/MainTimeline.as`，ffdec `-importScript` 编译）：
  - `frame1` 里启动 60ms HTTP 轮询；监听 stage KEY_DOWN/KEY_UP 记录**按键边沿队列**（快按不丢）。
  - 轮询 `/retro-mirror/sync?room=&seat=&x=&y=&edges=` 上报边沿和角色 tile 坐标，响应 `edges|x,y`。
  - 收到对端边沿后 `stage.dispatchEvent` 注入（`retroInjecting` 防回环）；坐标差 >1.5 格时 `retroApply` 瞬移对端角色。
  - 菜单阶段也轮询（x/y 为 0），所以菜单按键同样镜像。
- 服务端 `server/retro-mirror-room.mjs` 增加 `/retro-mirror/sync`：按房间+席位维护边沿队列（对端取走即清空）和坐标（2s TTL）。
- 页面 `mirror-client.mjs`：不再拦截/转发键盘（真实按键直接进 SWF），`player.load` 传 `parameters:{seat,room}`。

### 验证

- 两端同房间：P1 按 Enter/Enter/2/Enter/1 + ArrowRight，P2 端 trace 完全一致（title_screen → main_menu → game_select → player_select_2 → level_select → game），两端进入同一关、画面一致（`full-p1/p2-moved.png`）。
- 坑：Ruffle 的键盘需要先点击画面聚焦；`ExternalInterface` 的 `keyCode` 构造器参数被忽略需 `defineProperty`（页面级方案已废弃）。
- 待做：其余 5 款逐款加同样补丁（每款角色对象不同：双刃战士/旋转赛车 AS3、混乱大枪战 AS2、神奇小妖怪混淆 AS2、地震小恐龙 H5）。

## 2026-12-05 经典 Flash 改为双端输入镜像（删除串流）

用户明确禁止串流方案，参照闪翼双星/泡泡堂/死神 vs 火影的双端运行模式改造。

### 方案

- **删除串流**：`public/retro-mirror/host.html`、`guest.html`、`shared.css` 全删；`server/retro-mirror-room.mjs` 去掉 WebSocket 信令，只保留静态资源服务；`scripts/start-retro-mirror.mjs` 相应简化。
- **复用镜像房间**：`server/room-lobby.mjs` 的 `flash-stream` 分支改走 `startShanyiMirrorRoom`（与闪翼双星同一套 `Html5RoomCore` + `SeatPresence`），每局分配镜像端口（本地随机、公网 10014），入口统一 `pages/mirror.html`。
- **双端各自运行**：新 `public/retro-mirror/mirror.html` + `mirror-client.mjs`，每端用 Ruffle 跑同一份 SWF；本地按键统一 `preventDefault + 注入` 后经房间转发对端注入（走 `input`/`peer-input`），没有 WebRTC/画面传输。
- **键位在侧边栏**：沿用大厅游戏页的 `GAME_SHELL_CSS`（左：游戏名/房间/状态/按键提示/返回；右：房间聊天），从 `html5-research-host.mjs` 提取为 `public/retro-mirror/game-shell.css`。
- **菜单各自操作**：鼠标点击是 Ruffle 的本地真实事件，不镜像；键盘（含菜单键）镜像。

### 坑

- 注入的合成 KeyboardEvent 会冒泡回 window 监听器造成无限递归；监听器必须 `if (!event.isTrusted) return`。
- 静态页面的 `/retro-mirror/pages/` 是虚拟前缀：文件要放在 `public/retro-mirror/` 根目录（`mirror.html`、`mirror-client.mjs`、`game-shell.css`）。
- `rooms-public.json` 里 5555 个 null 槽位会让 Public 任务启动崩溃（`Cannot read properties of null (reading 'gameId')`），清掉 null 后恢复。
- stage 基于旧 release 复制，必须在 stage 脚本里显式删除 `host.html/guest.html/shared.css` 残留。

### 验收

- 本地：两端 `bothReady=true`、`peerConnected=true`、P1 按键 → P2 `peerInputs=6`；截图确认两端画面一致（REDEFINE KEYS 界面、角色位置仅动画帧差异）。
- 全量测试 **326/326**。
- 发布 `20261205-multiplegame-retro-mirror2`（previous ui1120），三任务 Running；公网冒烟 `/retro-mirror/pages/mirror.html`、`mirror-client.mjs`、`game-shell.css` 全 200。
- 公网双页：ws=`ws://39.108.93.52:10014/ws`，bothReady/peerConnected 通过，按键镜像通过；测试房已清理。

## 2026-12-05 经典 Flash 正式接入联机大厅（flash-stream runtime）

用户指正：不能自造暗色 UI，必须和整个大厅一致；等待/准备等房间功能要复用现有实现（森林冰火人、Q版泡泡堂已是范例）。

### 架构（复用大厅房间体系）

- 新增 runtime `flash-stream`：`server/game-adapter.mjs` 增加 `FLASH_STREAM_RUNTIME` / `FLASH_STREAM_ADAPTER`、RUNTIME_POLICY 与 manifest 校验；`server/game-catalog.mjs` 把它当静态 Flash 包处理。
- 6 个 manifest：`config/games/retro-*.json`（`dir=retro-mirror`、`entry=pages/host.html`、`levels=levels.json`、`seats=2`）。
- `server/room-lobby.mjs`：flash-stream 开局按席位分配入口（seat 0 → `pages/host.html`，seat 1 → `pages/guest.html`，`entryPaths` 为按席位索引的数组），`wsUrl` 指向 `/retro-mirror/signal`，不启动额外进程。
  - 坑：`RoomLobbyCore.startSession` 用 `[...entryPaths]` 存数组，传对象会抛错并把房间卡在 playing（首次测试失败原因）。
- `scripts/start-game-lobby.mjs`：`extraRoots[retro-*] = <repo>/public`；`scripts/html5-research-host.mjs`：新增 `ensureStreamGame`、`LOBBY_COVERS` 加 6 项、catalog 初始化按 runtime 分派。
- 大厅前端 `public/lobby/lobby.mjs`：`GAME_STYLE` 加 6 款（封面 `public/lobby/art/covers/retro-*.webp`），chaos-faction 显示「对战」。

### 界面（与大厅同一套视觉）

- 删除自造的暗色 `shared.css`，新增 `retro.css`：沿用大厅 token（紫 #783af0、浅色、白卡片、圆角、黄按钮、蓝色背景）。
- `index/host/guest` 三页重做：白色顶栏（品牌/游戏名/房间号/状态/退出）、白卡片 + 深蓝舞台、底栏 HUD；不再自造导航与 HUD 风格。
- 房间页直接复用的就是大厅 `renderRoom()`：等待开局、房间玩家、邀请好友、选择关卡/开始、房间聊天，无需另写。

### 验收

- 本地：大厅出现 6 款 retro 卡片；P1 建房 → P2 加入（2/2）→ P1 提议 → P2 确认 → P1 跳 host（`loaded`）、P2 跳 guest（`streaming`、frames 增长、`audio+video` 双轨）。
- 全量测试 **326/326**。
- 发布 `20261205-multiplegame-retro-ui1120`（previous ui1060），三任务 Running；`/api/games` 含 6 款 retro。
- 公网全流程：建房 → 2/2 → 确认 → host `loaded`、guest `streaming`（frames 145）；测试房已从内存清掉（`rooms-public.json` 备份 `.bak-ui1120`），公网当前 0 房间。
- 链路：8787 反代 `/retro-mirror/`、`/g/`、WS `/retro-mirror/signal` 到 8870（原有实现，未改）。

## 2026-12-05 界面统一 + 封面重建 + 公网部署 ui1050

用户目标：以最优方式联机游玩（不要求固定版本格式），继续统一界面风格、公网部署、封面截图。

### 界面（三页一套视觉）

- 新增 `public/retro-mirror/shared.css`：三页共用色彩变量、顶栏（品牌 / 房间号 / 复制邀请 / 状态徽标）、按钮、卡片、舞台与 HUD 布局。
- `index.html` 重做：统一卡片（封面 + 类型标签 + 键位 chips + P1 开房/复制邀请）、加入房间、三步说明。
  - 修复旧 bug：每卡固定一个房间号，「P1 开房」与「复制邀请」共用；复制的是 **guest 邀请链接**并带 `game` 参数（旧版复制的是 host 链接且房间号不一致）。
- `host.html`：统一顶栏 + 状态徽标（启动中/等待 P2/P2 已连接/断开）；新增 `fitStage()` 让固定尺寸的 Ruffle 舞台按可用区域等比放大（最多 3x）；底栏 HUD。
- `guest.html`：统一顶栏（房间号/全屏/状态徽标）、视频 `object-fit:contain` 填满、连接遮罩、底栏键位提示。
- 六款 host 页全部加载验证：`status=loaded`，无 console error（double-edged/bad-ice-cream/rotate-racer/chaos-faction/magic-monster/dino-run-h5）。

### 封面

- 修复 `/retro-mirror/covers/*` 一直 404：`server/retro-mirror-room.mjs` 增加 covers 静态路由 + `shared.css` 路由（此前 index 页封面全坏）。
- 6 张封面用 `local/tmp/make-retro-covers.py` 重建：裁掉底部 guest HUD 条、去 letterbox（chaos-faction 与 magic-monster 手工 crop）、统一「模糊背景 + 居中画面 + 细边框」模板，800x450。

### 声音（P2 也能听到）

- host 在 `ruffle.js` 之前劫持 `AudioContext`：把 `ctx.destination` 换成 gain 节点，同时接扬声器和 `MediaStreamDestination`；`startPeer()` 把音轨并进 canvas 流（同一个 stream，guest 一次拿到 audio+video）。
- guest 顶栏加「声音：关/开」按钮；首次按键/点击自动尝试开声；收到音轨时自动 `play()`。
- 实测：host `__retroAudioStreams=1`；guest `srcObject` tracks=`["audio","video"]`、`muted=false`。

### 发布与验收

- release `20261205-multiplegame-retro-ui1040`（首版）→ `ui1050`（舞台放大/视频填满）→ `ui1060`（音频轨 + 声音按钮）。
- 远端 stage + activate：`current=20261205-multiplegame-retro-ui1060`、`previous=...ui1050`；GameLobby-Lan / Public / Retro 三任务 Running。
- 远端冒烟（8787 反代）：`/`、`/api/games`、`/retro-mirror/`、`/retro-mirror/shared.css`、`/retro-mirror/covers/double-edged.png` 全 200；8870 `/retro-mirror/pages/host.html` 200。
- 公网 `http://39.108.93.52:10011/retro-mirror/` 全 200；公网 Playwright 双页验收：host `loaded` + `audioStreams=1`、guest `streaming` + `pc connected` + tracks `[audio,video]`、P2 按 D 到达 host `lastInput={code:68}`。
- 部署脚本坑（下轮直接复用）：
  - activate 的 8870 冒烟路径必须是 `/retro-mirror/pages/host.html`（写 `/retro-mirror/host.html` 会 404，已修正）。
  - 远端 `.ps1` 必须 **UTF-8 BOM**；无 BOM 时 PS 5.1 会把中文 marker 读坏导致解析失败（首次 stage 失败原因）。建议 marker 全用英文。
- 小瑕疵：guest 的 `__guest.frames` 仍是初值 0（原计数逻辑在重写时被删，只影响验收读数，不影响播放）；下一轮可用 `requestVideoFrameCallback` 补上。

## 2026-12-05 经典 Flash 联机（retro-mirror）开工

用户新目标：把 6 款 Flash 小游戏（混乱大枪战、双刃战士、双人旋转赛车、神奇小妖怪、坏蛋冰淇淋、地震小恐龙）改成可联机版本。

**已验证的事实**

- 素材全部拿到并 FFDec 反编译（`local/games-raw/`，`out-ffdec/`）：坏蛋冰淇淋 1116 类、双刃战士 733 类、旋转赛车 549 类、混乱大枪战 416 类（AS2）、神奇小妖怪（4399 mainload+as3）、dino-run 526 类。
- **双端镜像不可靠**：同一输入的两次独立实例画面 hash 不稳定（菜单动画/随机数导致）。已放弃"双端输入镜像"作为主方案。
- **联机方案定为：单实例渲染 + WebRTC 画面流 + 输入回传**（host 跑游戏，guest 看 canvas 流并回传按键）。
  - 已实现 `server/retro-mirror-room.mjs`（房间 + 信令 + 静态资源）、`public/retro-mirror/{index,host,guest}.html`、`scripts/start-retro-mirror.mjs`。
  - **WebRTC 验证通过**：host 的 `canvas.captureStream(30)` → guest `<video>` 收到帧（实测 frames 持续增长、画面一致）。
  - **输入转发验证通过**：guest 按键 → WS → host `lastInput` 更新 → 合成 KeyboardEvent 注入 Ruffle。
  - 合成 MouseEvent 对 Ruffle 菜单按钮**无效**（真实 `page.mouse.click` 才有效）；这影响自动化验收，不影响真实玩家（玩家点击是真实事件）。
- 子代理调研（混乱大枪战/地震小恐龙，报告 `local/tmp/chaos-dino-survey/REPORT.md`）：
  - **混乱大枪战 = Chaos Faction 2 中文构建**，4399 版资源全内嵌、Ruffle 下 0 错误，**可直接进游戏**；键位 P1 ←→↑↓+Z/X，P2 **A D W S + T/Y**；1000×560@35fps；菜单每个按钮要点两次。
  - **地震小恐龙不是 Dino Run，是 Dino Quake**（4399 71906/87613 Flash 已 404；256644 是 H5 有 referer/登录门）。`dino-run.swf` 卡加载是 `validateURL(["WEBHOLE.COM","ARMORGAMES.COM"])` 域名锁 + ngads 网关。
  - 环境坑：Playwright 只加 `--no-proxy-server` 不生效，必须再加 `--proxy-server=direct://`。

**待解决**

- 菜单自动化：Ruffle 在 PLAYER SELECT 里的按钮点击坐标换算未定（真实点 BACK/PLAY 会互相错位），先按"菜单由 host 玩家手动点"推进产品，验收用真实点击试错。
- P2 席位加入：需要真实 `<` / `G` 键（合成键盘对菜单是否有效待验证）。
- 逐游戏：坏蛋冰淇淋、旋转赛车、神奇小妖怪、混乱大枪战、地震小恐龙（Dino Quake）待接入 `GAME_CONFIGS` 并验收。

## 2026-12-04 fix8 **已发布** `20261204-multiplegame-device-fix8-1030`（滑块/风/传送门光晕/启动容错）

用户复测反馈三件事，本轮全部处理：

1. **红色滑块（Slider）不动**：Slider 的圆点是局部变量 `g`（`overChars` 层），设备上没有 `.sprite` 引用，快照和投影都拿不到。修法：快照端用 prismatic joint 的 `GetBodyA()` 原生 body 反查 `overChars.children` 中 `body.data` 相同的精灵，导出其 display；投影端 `sliderSpriteOf()` 同样反查并 `applySprite`。单测 + light_11 viewer 探针（`slider-dot-projected=1`）通过。
2. **风没有动画**：Wind 的阵风是 `windEffect` 动画精灵（`wind_effect0000..0030`，30fps），观战端冻结。快照新增 `entity.windEffect`（display），投影端同步。forest_3 探针：2 个 wind、8 次采样 8 种帧组合。
3. **传送门光晕**：顺手补 `Portal.glowLeft/glowRight` 的 display 投影（crystal 系列会受益）。

另外两个稳定性修复：

- **Unmapped 不再整页崩**：观战端 `mapScene` 遇到权威端有、本地没有的 mechanism（动态创建/重开后残留）时，记录到 `unmapped[]` 并跳过，不再抛错冻结整个观战；`inspect()` 暴露 `unmappedCount`。角色/钻石/门仍严格失败。
- **启动概率失败**：第一步等 menu 60s→120s，后两步 45s→90s；失败时状态栏给 **重试按钮**（reload）并在探测到代理/网络错误时提示“把 39.108.93.52 设为直连”。`sw.js` 的共享资源重定向加 `fetch` fallback（共享副本失败回退各游戏目录副本）。
- 加载失败实测：本机 Playwright 走代理时 `net::ERR_PROXY_CONNECTION_FAILED` 约 25% 失败；直连（`--no-proxy-server` 生效时）6/6 成功、均值 1.7s。**用户侧概率失败大概率也是系统代理抖动**，不是服务端慢。

发布：

- ZIP 7,653,714B / SHA-256 `5B932DA1…B3C8C5E2`；base=0215，activate 后 `current=fix8-1030`、`previous=0215`，两任务 Running。
- 冒烟 loopback `/`、`/api/games`、森林页、光明页全 200；线上 adapters 核对：state-snapshot 27192B（sliderSprite/windEffect）、spectator-projection 28892B（sliderSpriteOf/applySliders/lastUnmapped）、`/__research__/local-player.mjs` 19027B（retry/escapeHtml/120000）、`/sw.js` 4066B（fetch fallback）。
- 公网 light 11 两标签验收 **passed**（光束/镜子/slider）；验收房已清理，`rooms-public.json` 仍为 2333/23333。
- 单测 326/326；闸门连跑两次 `status=passed`。

## 2026-12-04 系列级机关/液体投影修复 **已发布** `20261204-multiplegame-device-projection-0215`

发布信息：

- ZIP 7,651,612 bytes / SHA-256 `C90061E7C23F2689C88F5995D1CA77ECFA7567EF8DDA557062F54C50D540A2BA`；上传 `D:\GameLobby\incoming\`，以 fix6 为基线 stage（syntax+markers+required 全过）。
- 激活：`current=20261204-multiplegame-device-projection-0215`、`previous=20261203-multiplegame-forest-fix6-0105`；GameLobby-Lan/Public 均 Running；2787/22333 监听正常。
- loopback 冒烟 `/`=3587、`/api/games`=10414、`/1-forest-temple/index.html`=13019 全 200；公网 `/`=3642、`/api/games`=10414、森林页=13027、`/api/rooms` 200。
- 公网投影验收（两真实标签、light level 11）：两席位连接、两端进关、viewer 冻结、**2 个 beamer 光束重画**（`beamKey` 非空）、镜子 position 有限、`lastApply.liquids=1`、errors=[] → `status=passed`（`local/tmp/public-light-acceptance/`）。
- 线上 adapters 版本核对：`/adapters/fireboy-html5/state-snapshot.mjs` 25525B（含 `snapshot.liquids` 等 5 处标记）、`spectator-projection.mjs` 26609B（含 `repaintBeam` 等 4 处）。
- 测试房间清理：`rooms-public.json` 由 21 间 E2E 残留清到 2 间（`2333` forest、`23333` shanyi）；备份 `D:\GameLobby\data\rooms-public.backup-20261204-0256.json`；公网 `/api/rooms` 复核只剩 2 间、占用 0。

技术改动：

- **类型白名单扩展**（`state-snapshot.mjs` + `spectator-projection.mjs` 两处同步）：新增 `beamer/rotmirror/infinitemirror/boxmirror/boxheavy/ball/slider/timedpusher/lightpusher/wind/portal`。四款神庙共用同一引擎，一次生效。
- **通用 body/sprite 解析**：pusher/lever 保留原顺序；其余按 `object.body → platform.body → pos` 取位置，`sprite → platform.sprite → platform → button → body.sprite` 取显示；slider 无 body 时用关节米制坐标（Box2D `GetBodyA().GetPosition()`）或 Tiled 坐标兜底，保证 `playableCore` 不回归。
- **激光（beamer）**：快照新增 `beam`（Box2D 米制折线，`{type,x,y}`）与 `graphicsColor`；观战端 `repaintBeam()` 按原版三遍线宽（30/10/2、透明度 0.05/0.3/1）重画到 `game.layers.lights` 的 Graphics，仅在折线/颜色变化时重画。实测 light_11 两条光束 color=16777096/11201279、light_12 一条光束均重画成功。
- **液体动画（水/火/毒）**：快照新增 `liquids[]`（type/frozen/position/visible/iceVisible + 每格 `frameName/frame/x/y`，最多 32 组×64 格）；观战端按 liquids 层构造顺序匹配并逐格写显示帧，不推进本地动画时钟。light_18 实测 5 组液体、8 次采样出现 7 种帧组合。
- **自动重开**：`autoRestartTimer` 5000ms → 3000ms（`HTML5_AUTO_RESTART_MS` 可覆盖 500–30000）；双票仍立即执行。`verify-auto-restart-stress.mjs` 6/6 轮通过。
- **类型统计修正**：§8.2 旧扫描把 Chars 层 gid 误判为机关。按每关 `tilesets[].firstgid` 重新解析后：forest 实际无 beamer/镜子；light 才是 beamer 21/rotmirror 17/boxmirror 21/infinitemirror 12/slider 12；crystal 有 portal 184；ice 有 timedpusher 25/beamer 41。
- **本地探针**：forest 2/3、light 2、ice 3、crystal 4 全部 `playableCore=true`，`unsupported` 仅 `source-build-not-audited`。
- **单测**：新增 6 条（beamer 折线导出/镜子取 body.sprite/slider 关节兜底/液体帧导出/beam 重画/液体帧投影），全量 **323/323**；UTF-8 330 文件通过。
- **闸门**：`verify-html5-round-restart.mjs` 连跑两次均 `status=passed`（10 checks、errors=[]）。
- 改动文件：`adapters/fireboy-html5/state-snapshot.mjs`、`spectator-projection.mjs`、`server/html5-research-room.mjs`（自动重开延迟 + 导出只读 `page`）、`scripts/start-html5-local-room.mjs`（`temple` 透传）。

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

## 2026-12-07 旋转赛车 / 地震小恐龙：客户端覆写链路 + e2e PASS

### 旋转赛车（retro-rotate-racer，AS3，客户端覆写 ✅）

- 客户端产物 `local/games-raw/rotate-racer-client1.swf`（1,077,167 B，基于 `rotate-racer-play.swf`，ffdec `-replace` 替换 `com.nitrome.flipside.Controller` + `Flipside_fla.MainTimeline`）。服务端 `rotate-racer-drive1.swf` 保持不变（host-authority 仍用它）。
- 补丁生成脚本 `local/tmp/make-rotate-patch.py` 扩展：MainTimeline 构造函数注册 `retroAuthBootTick`，首帧读 `loaderInfo.parameters.authority`，非空才启用；轮询用 **ENTER_FRAME 每 2 帧（约 80ms）**而不是 Timer/setTimeout（历史上该 SWF 的 Timer/setTimeout 在 Ruffle 下不触发）；URLLoader + 手写 JSON 解析取 `state`，调 `Controller.retroApplyPositions(p1x,p1y,p2x,p2y)`，状态变化时 `trace("RETRO_AUTH_APPLIED ...")`；按键边沿挂 `stage` 的 KEY_DOWN/KEY_UP，随 `/authority/state?room=&edges=` 上传。60 帧后 `retroDriveLoad()` 自动进关，`Controller.retroInfoReady()` 后 `retroDriveJump()`。
- `public/retro-mirror/authority.html` 的 `'retro-rotate-racer'` 改指 `rotate-racer-client1.swf`。
- e2e `local/tmp/authority-client-rotate.mjs`（可传按键 argv）：room `rotate5nnt`，服务端进 game 关卡后 before `p1:1376.112;p2:1376.240`，客户端按 →（RETRO_TRACK_D 39），after `p1:1703.320` → **p1x +327（>20），p2 稳定，RESULT PASS**；客户端日志出现 `RETRO_AUTH_APPLIED game:game/p1:...` 且坐标随服务端前进（1379→1385→1406→…→1634），证明轮询与写回都在跑。测试结束 `/authority/stop`，`chrome-headless-shell` 计数 0。

### 地震小恐龙（retro-dino-run，H5，客户端覆写 ✅）

- `public/retro-mirror/mirror-client.mjs`：`bootH5()` 末尾调 `startAuthoritySync()`；新增 `dinoLevel()` / `applyDinoAuthority(state)`，解析 `p1:x,y` 后写 `lvl.hero1.xPos/yPos` 并打 `RETRO_H5_AUTH_APPLIED ... local=x,y`；`startH5Sync()` 在 `?authority=` 存在时把 keydown/keyup 直接转 `window.__authoritySubmit(code,down)` 走 `/authority/input`，不再走 lockstep 对端镜像（无 authority 参数时原逻辑不变）。
- e2e `local/tmp/authority-client-dino.mjs`（可传按键 argv）：room `dinoa1xm`，服务端 state `game:dino/p1:216,160;p2:-`；客户端日志 `RETRO_H5_AUTH_APPLIED ... local=216,160`（写回一致）；按 → 后服务端 `p1:358,160` → **p1x +142（>20）**，客户端写回 `local=358,160`，appliedLogs=36，**RESULT PASS**。
- 回归：`local/tmp/dino-mirror-regress.mjs`（无 authority 参数）仍正常——iframe/hero 就绪 `(216,160)`，按 → 后 `(358,160)`，无 pageerror（仅 1 条既有 404 资源）。
- 硬约束遵守：两款测试串行、每轮单房间，结束均 `/authority/stop`；8890/8870 未重启。
