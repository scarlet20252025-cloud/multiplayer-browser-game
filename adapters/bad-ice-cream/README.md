# 坏蛋冰淇淋：原作本地输入锁步适配

此目录只有自编宿主、检查器生成器和浏览器桥。关卡、敌人、冰墙、碰撞、计分与美术仍由私有原版 SWF 执行；没有视频串流、HTTP 输入轮询或服务器投影画面。

## 可复现输入与构建

- 原始输入：`local/games-raw/bad-ice-cream-real.swf`。
- 输入 SHA-256：`9964f4cad10d7c891aba158c2cd231d300660d8fafb129704740c68b2f21a81f`。
- 原作舞台：550 × 550，30 Hz；40 个内嵌关卡，双人合作。
- 运行时：锁定的本地 `@ruffle-rs/ruffle` 0.7.1；自编虚拟时钟来自 `scripts/ruffle-clock.mjs`。
- 构建：`node scripts/provision-bad-ice-cream.mjs`。需要本工程私有 FFDec 26.2.1、Flex 4.16.1、playerglobal 27.0、Java、Python 及本地反编译材料。
- 输出仅在 `local/private-games/bad-ice-cream/`。`build.mjs` 选择内容散列命名的宿主和原作文件。不要将原作或生成的完整反编译类加入仓库。

`compiler.omit-trace-statements=false` 必须保留：网页资源屏障依靠宿主 READY trace 判断初始化完成。隔离 iframe 在 Ruffle 创建前安装固定 Date、performance、rAF 和种子随机源；网络资源必须等待响应体完成。SharedObject 使用本次运行的内存存档，避免旧存档改变随机消耗；不会清除用户正常浏览器存储。

## 输入和真实引擎边界

统一输入位：1 左、2 右、4 上、8 下、16 制造/破坏冰墙。宿主转为原作 P1 方向键/Space、P2 WASD/F。网页给每位远程玩家提供相同 WASD/方向键和 Space/J 提示。只在按键状态变化时派发原版 KeyboardEvent；技能短按通过 `pressed` 合并，不凭空调用游戏方法。

宿主跳过本地广告菜单，显式执行原来的 `Input.setup` 后进入原作游戏帧125。遗漏这一步会产生“场景正常而角色不动”的假成功。`gameLoaded`、P2 存在和真实 `Level.frameNumber > 0` 同时满足才报告 READY。初始化目前经过两个原生逻辑帧；测试应比较原生计数增量，不应假设宿主0帧等于引擎0帧。正常每次网络 step 必须使原生计数增加1，否则立即报错，不以宿主计数冒充进度。原生脚本错误也会终止加载/对局。

## 状态摘要和补丁边界

摘要覆盖 Level 公共游戏字段、完整活动/静态对象数组、格子与寻路状态、玩家、冰射线、敌人和移动/传送水果。10 类纯只读检查器补齐私有计时器、方向/射击标记和对象数组；计分使用原作纯 `value` getter读取归一化分数。另记录总分、双方胜场、lastWinner 和输入保持状态。BitmapData/预渲染缓存和声音/UI服务不属于可变游戏逻辑，未递归序列化。循环引用有稳定 ID；深度或节点超限会报错，不能默默截断。

重要构建经验：FFDec 重编译基类会重建 protected namespace，因此必须一起导入完整继承闭包。只重编译 StaticObject/Collectible 等父类会使未重编译的 TeleportingCollectible 在原生第24关调用 `getTile` 时抛出 #1065；当时宿主帧仍增长，真实关卡帧却一直0。这不是原作关卡不支持双人。

原版失败/胜利弹窗的嵌套字体时间轴会在现代运行时出现 #1009。自编补丁仅让终局 `IngamePopup.open` 保存原生结果类型后返回；原作死亡、ended、胜场、分数与结束音效照常产生。结果展示、重开、下一关和返回房间交给共用网页框架，避免本地弹窗按钮绕过双方同步。帮助提示由网页键位栏承接。

## 已验证与边界

- `node scripts/verify-bad-ice-cream-determinism.mjs`：双 Chrome 第2关340帧逐帧全语义状态比较，并断言原生计数进度、实际移动和技能动画。
- `node scripts/verify-bad-ice-cream-levels.mjs`：40关逐关启动，各35个原生运动/技能帧，无原生脚本错误，包括已修复的第24关。此项不证明40关全部通关。
- `BADICE_END_BROWSER=mixed node scripts/verify-bad-ice-cream-ending.mjs`：Chrome/Firefox 第4关普通输入造成双方真实死亡，1232网络帧时原生 ended/failed/status2 一致；后续一帧仍一致且没有 #1009。证据在 `local/evidence/badice-ending.json`。
- 真实大厅的混合浏览器、短按、隐藏、断线/刷新重放与失步保护由根验收脚本 `scripts/verify-retro-lockstep-room.mjs --game retro-bad-ice-cream` 单独验证。

尚未通过普通输入自动完成所有关卡，也未据此宣称所有下一关/终局路径全部验收。每次更改原作检查器、时钟、Ruffle 或宿主后，都需要重新验证原生计数和混合浏览器状态，不能只看网页显示加载完成。

原生结果与网页语义：原作双人成功时按生存和分数设置lastWinner及1p_win/2p_win/draw，摘要记录真实胜场与lastWinner。v6网页以合作success共识展示通关，已用普通输入在真实公网完成第一关→第二关→刷新恢复；原作逐人胜者的额外展示和40关完整自然通关仍是独立范围。不能用改ended、改坐标或注入成功标记替代验收。[v6记录](../../builds/verification/retro-campaign-20261210-v6.json)

## 响应优化候选与被否决的性能实验

原作Player.keyUpdate在检查walk前要求turnTimer>=2，空闲无方向时又将它重置为0，因此新按方向本来就会等待两个原生tick。网页旧桥只补偿pressed的技能位16；完整按下/释放都发生在一个网络tick之间的方向键会被丢掉。两项叠加会让玩家把真实控制延迟误认为连接完全失效。

响应候选明确改变这一输入启动规则：`responsive-input.py`只移除四个方向的turnTimer门槛，保留checkWalkable、可视边界、原生walk速度、射击状态与全部碰撞；没有写坐标、移动终点或通关标记。网页桥在没有当前held方向时补偿pressed方向，有held方向时保持原优先级。真实房间QA已证明held/tap在首次输入帧产生原生位移、一次tap仍只走原作一个36px格子，P1朝活着的P2移动仍被原checkWalkable挡住。状态语义与旧的输入延迟版有意不同，不能宣称两者游玩轨迹相同。

选定候选为`local/private-games/bad-ice-cream-responsive-final-v1`：沿用exact `host-bcaf634579e9b760175a.swf`和原有完整序列化，选用输入响应原作`original-58d145f9dfa93ff5bda9.swf`。重建命令：

```powershell
node scripts/provision-bad-ice-cream.mjs --baseline-host --responsive --output local/private-games/bad-ice-cream-responsive-rebuild
```

`--baseline-host`复制稳定目录选定的宿主，`--responsive`启用上述四处转换；所有实验/响应选项强制独立输出目录。`source-build.json`保存输入SHA、所选宿主/原作完整SHA、实际选项和私有补丁目录。此最终组合已再次通过混合浏览器真实房间；40关启动及自然死亡使用下方明确的候选路径参数复验，不可拿某个早期实验的结果代替。

以下实验没有进入该候选，默认关闭：

- **chunks序列化**：第2/24关各360帧state逐字等价、截图PNG完全相同，但同环境Firefox检查点均值约299ms，基线约260ms，反而变慢。已从默认宿主源码撤回。
- **sealed字段缓存而保留原拼接**：Firefox短测约249ms，仅约4%变化，未证明稳定收益，亦未采用。没有留下跨checkpoint对象键缓存；生产宿主只保持原有按类名字符串缓存。
- **不可变地板raster缓存**：`--floor-cache`只缓存第一遍非wall Tile，用原copyPixels/mergeAlpha/整数camera平移；未知或分数坐标fallback原循环。第2/24关各360帧完整state及26次PNG完全相同，但Firefox step约64ms、仅比对应无floor候选约66.5ms小幅变化，Edge该次还更慢，未采用。
- **GPU-blit替换**：此前也未证明改善，保留独立实验选项，禁止据此笼统替换alpha/mask/裁剪语义。

复测证据是`local/evidence/badice-profile-*-perf-baseline-headed.json`、`*-perf-statecache-v3-headed.json`、`*-perf-floorcache-v2-headed.json`、`*-perf-sealed-v4-headed.json`及`bad-ice-cream-*-ab.json`。浏览器串行、有窗口，Edge实际Ruffle上下文确认RTX4050/D3D11；Firefox的GPU名称有隐私泛化，不应外推硬件身份。计时有负载/GC噪声，这些数据用于否决无稳定收益的改动，不是保证所有机器30FPS。

## 归档基线性能与未采用的 GPU-blit 实验

本节归档基线为bcaf宿主 / e0d0原作检查包，响应候选选项与58d145原作见上一节。完整功能锁步通过不等于所有浏览器都能持续30Hz。只读 profiler：`node scripts/profile-bad-ice-cream-readonly.mjs`；设置 `PROFILE_HEADED=1` 可用有界面浏览器，`PROFILE_CHROMIUM_CHANNEL=msedge` 使用独立临时 profile 的系统 Edge。基线包未被 profiler 修改。

第一关120帧短测：无头 Chromium 使用 SwiftShader，每帧约35ms；有界面 Edge Chromium158实际 RTX4050 D3D11 上每帧约18.26ms、每30帧 checkpoint26.03ms，具备30Hz平均预算但仍有单帧尖峰。Firefox153有界面仍约65.13ms/帧、checkpoint245.75ms，不应标注性能达标。证据与硬件判定细节见 `local/evidence/badice-profile-findings.md`。这里没有证明全部40关、全部机器均流畅。

**以下实验明确未采用、默认关闭，禁止直接作为优化成功上线：**

```powershell
node scripts/provision-bad-ice-cream.mjs --output local/private-games/bad-ice-cream-gpublit --gpu-blit
$env:BADICE_PROFILE_PACKAGE='local/private-games/bad-ice-cream-gpublit'
$env:BADICE_PROFILE_TAG='gpublit'
$env:BADICE_PROFILE_BROWSER='firefox'
$env:BADICE_PROFILE_FRAMES='60'
node scripts/profile-bad-ice-cream-readonly.mjs
```

`optimize-view.py` 仅将 Renderable 两处完整 source.rect、mergeAlpha=true、无alpha mask、非透明目标的 copyPixels 转为整数目的坐标的 normal draw；原顺序、原美术、部分alpha阴影、动画与游戏逻辑不改。实验单独输出，复用稳定版完全相同的 bcaf 宿主及网页运行时；实验原作 SHA256 `3a0e4f18c1d740536a11154d9af4fb8d618d6d575113ab591183437d8ac0a6a3`。这不是任意 copyPixels 的通用等价替换，GPU舍入、低alpha像素仍需独立画面验收。

结果：Firefox60帧时 readPixels/getBufferSubData 降为0，但 advance73.97ms、step74.22ms，比稳定包前60帧约59.8ms更慢；checkpoint236.5ms的序列化开销也没有解决。增加大量GPU绘制提交抵消了读回收益。实验因此不进入默认构建，也没有继续扩大AB/通关验收；功能和视觉等价均未认证。数据见 `local/evidence/badice-profile-firefox-gpublit.json`。

构建器每次使用新建的 `local/tmp/badice-stable-build-*/scripts` 或 `badice-gpublit-build-*/scripts` 导入树，并把实际路径记录在私有 source-build.json。不会复用旧的检查器/实验 Renderable；实验参数要求独立输出目录，避免污染下一次正常构建。完整反编译源和产物始终留在 local，不提交。

## 最终响应候选的独立验收入口

候选保持原生30Hz与原walk速度，且全部序列化字段仍由exact bcaf宿主读取；没有采用性能收益未证实的快照/地板/GPU改动。使用实际QA helper约定的环境变量选择独立包，不覆盖归档基线：

```powershell
$env:BADICE_LEVEL_PACK='local/private-games/bad-ice-cream-responsive-final-v1'
node scripts/verify-bad-ice-cream-levels.mjs
$env:BADICE_END_PACK='local/private-games/bad-ice-cream-responsive-final-v1'
$env:BADICE_END_BROWSER='mixed'
node scripts/verify-bad-ice-cream-ending.mjs
```

真实房间的即时held/tap及活人碰撞证据为`local/evidence/input-latency-badice-badice-responsive-taps.json`；宿主bcaf、原作58d145的最终完整房间验收由发布验收流程运行，并与40关/自然死亡结果一起保存，避免将基线结果误当成候选结果。

## v6采用的有限动画树栅格缓存（2026-12-10 后续）

用户仍报告 Firefox 卡顿后，新增 `--sprite-cache` 独立候选。它保留原有 CPU `copyPixels` 快路径，只缓存原来慢分支中的纯时间轴矢量画面。缓存键包括完整子树帧号、变换、颜色和可见性；每个新画面只做一次矢量绘制，随后按原混合方式拷贝。未知节点、位图/文字、滤镜、遮罩、特殊混合、非整数位置等回退原绘制；缓存像素预算8MiB。原生更新、时间轴脚本、随机数、输入、碰撞、销毁与完整状态摘要均不跳过。

```powershell
node scripts/provision-bad-ice-cream.mjs --baseline-host --responsive --sprite-cache --output local/private-games/bad-ice-cream-sprites-v6b
```

所选候选使用 exact `host-bcaf634579e9b760175a.swf`，原作 `original-022e0f7c899708c3ddaf.swf`（完整SHA `022e0f7c899708c3ddaf72e0f7bef2451fb8b2c0dcd79b4b580043d74227c975`）。这是 null-safe sprite-cache 单独启用，不能拿此前floor-cache/gpu-blit组合或第一次失败的6afa版本代替。冻结副本在 `local/private-games/bad-ice-cream-sprites-022e0f7c899708c3ddaf`，逐文件清单在 `local/evidence/badice-sprites-022e-package-manifest.json`。

同一台当前有额外浏览器负载的机器，串行 Firefox153有界面120帧测量：基线复测 advance 中位135ms / 均值142.14ms，sprite候选中位72ms / 均值77.06ms；GPU读回1104次→251次。检查点仍约400ms，且两款测试都没达到30FPS；这只证明指定关卡、样本和设备的相对改善，不是完全消除卡顿或所有机器的帧率保证。550px实际游戏显示面上的证据：`badice-profile-firefox-v6-baseline-repeat-headed.json`、`badice-profile-firefox-v6-sprites-b-headed.json`。

动态graphics审计、回退范围、未采用的组合/序列化实验见 [MODLOG](MODLOG.md)。原生第2关0–360帧完整状态与PNG逐检查点完全相同；第24关已发现透明叠加产生至多1/255的RGB舍入差异，因此进一步比较使用显式 `BADICE_CANDIDATE_PIXEL_TOLERANCE=1`，保持语义状态逐字一致和不变的最终alpha，不把容差比较说成PNG字节完全一致。默认比较仍为0容差，任何2/255差异必须失败。

`verify-bad-ice-cream-candidate.mjs` 现在允许 `BADICE_BASELINE` 指向相同响应规则的冻结基线，`BADICE_CANDIDATE_BROWSER=firefox` 切换独立Firefox图像验证。`profile-bad-ice-cream-readonly.mjs` 支持 `BADICE_PROFILE_VIEW_WIDTH=642` 等实际适配尺寸，仍不改写产物或游戏逻辑。022e冻结包已通过40关启动及35帧实际操作；v6真实公网混合浏览器还通过第一关普通输入成功、下一关和刷新。完整条件、文件身份与边界以 [v6验证清单](../../builds/verification/retro-campaign-20261210-v6.json) 为准；不把40关启动说成40关通关。
