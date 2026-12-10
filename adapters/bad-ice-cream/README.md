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

待自然胜利验收的UI边界：原作双人成功时会按生存和分数设置lastWinner及1p_win/2p_win/draw，现有摘要已记录真实胜场与lastWinner；网页目前仍将成功概括为通关、winner为空。后续应在普通输入完成关卡后接入逐人胜者展示，并验证双方重开/下一关，不能用改ended、改坐标或注入通关标记替代验收。

## 性能边界与未采用的 GPU-blit 实验

稳定默认仍是 bcaf 宿主 / e0d0 原作检查包。完整功能锁步通过不等于所有浏览器都能持续30Hz。只读 profiler：`node scripts/profile-bad-ice-cream-readonly.mjs`；设置 `PROFILE_HEADED=1` 可用有界面浏览器，`PROFILE_CHROMIUM_CHANNEL=msedge` 使用独立临时 profile 的系统 Edge。稳定包未被 profiler 修改。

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
