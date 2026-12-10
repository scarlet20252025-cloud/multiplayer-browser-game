# 双人旋转赛车 / Flipside：原作本地锁步

使用私有原作 SWF 完整运行车辆、Box2D 物理、机关、圈数、名次、分屏和美术。网络传输统一输入与状态校验，禁止将服务器串流或低分辨率投影作为此路线的实现。

## 构建入口

- 原作：`local/games-raw/rotate-racer-play.swf`。
- SHA-256：`b4dc718ca08dced6c284fe44ac6ed903f306c8793775144f24cc86aa9b4556e8`。
- 原生尺寸550 × 400、25 Hz；15个XML赛道；原作原生双人分屏。
- `node scripts/provision-rotate-racer.mjs` 使用本地 FFDec 26.2.1、Flex4.16.1/playerglobal27.0、Java/Python和锁定 Ruffle0.7.1构建。
- 产物在 `local/private-games/rotate-racer/`，不应加入仓库。`build.mjs` 选择内容散列文件名；赛道文件名为 MD5(`trailblazing` + 1-based关卡号) + `.xml`。

必须用 Loader.load 加载具有真实URL的原作。用 loadBytes 会破坏原作 `NitromeGame.getSwfPath()` 相对路径，导致XML加载失败。所有15份本地XML复制到原作旁的 `levels/`；资源屏障等待完整响应体。宿主进入游戏帧110，启用原作 multiplayerGame，保留120帧原生起跑倒数。

原作 Mochi 预载广告会迟到调用 root.play；直接跳入游戏但不清理它，会在第94帧左右重新进入演示模式、原生计数归零。宿主在完成加载后卸载原有预载层并停止主时间轴。验收必须断言真实 Controller.frameNumber 随宿主每帧递增，不能仅比较宿主帧。

## 输入与状态

统一位1/2为左右驾驶，4为翻转重力，映射原作 P1 左/右/上，P2 A/D/W。网页每个远程玩家均使用 A/D、W或空格/J。原作 KeyboardEvent 为唯一玩法输入。结果来自双方 finished 与原生rank，winner为0或1。

状态使用迭代BFS，保留游戏格子、机关、圈数/门、汽车状态与完整活动物理图，包括 body transform/sweep、速度、力、质量、标志与睡眠，关节状态，活动 contacts/manifold 与暖启动冲量，broadphase活动bounds/proxies/pairs和分配free链。17类纯只读检查器补充私有机关和ActiveObject持有的body/joint数组；ForceBlock.disabledTime/lastFrameStatic、Button.buttonDown、归一化总分和保持输入也参与摘要。

inline向量/矩阵/bound/filter/pair/Tile的全部值字段、数组相邻重复编码，用于减少重复类名和对象标签。它们没有依赖对象身份的游戏行为。8192槽pair pool的连续free链使用起止slot和首个next编码，所有链边均可恢复，活动pair仍逐槽保存；没有为减小摘要而删除分配顺序。另按对象缓存类名、引用命中提前返回，仅动态Object进行动态属性枚举，sealed对象使用缓存的字段顺序。

未使用的预分配pool scratch不参与摘要，但free链顺序、活动槽和相关分配头仍保留。原作绘图缓存和服务不作为游戏状态。Box2D Contact的public `m_manifold`包含真实normal/tangent impulse；private oldManifold在每次Evaluate开头由它覆盖，属于临时副本。实测检查点包含非零暖启动冲量。任何预算超限或原生时钟停滞必须报错，禁止静默截断或用宿主帧掩盖。

## 视图和重放优化

`optimize-view.py` 只生成私有Viewport补丁。默认将同帧全部装饰flare先读取同一份pre-flare遮挡底图，再按原顺序绘制原版光晕位图；原RGB阈值、遮挡强度与矩阵均保留。重叠装饰flare不再反过来影响后续flare的遮挡采样，这是明确的纯视图调整，汽车、物理、名次和轨迹更新不变。

共享框架可传 `step({replay:true})`。宿主只跳过Viewport paint，保留原生5个物理子步、所有输入、真实帧计数、轨迹更新和全部检查点；追赶目标帧恢复绘制。不能在普通实时对局中借此减少逻辑帧。原作正常视图与优化视图、正常执行与跳画重放分别经过340原生帧、18份完整语义检查点严格相等，证据为 `rotate-view-ab.json`、`rotate-replay-ab.json`。终帧截图已检查，原霓虹双人分屏、美术与光轨保留。

`node scripts/provision-rotate-racer.mjs --gpu-blit --output local/private-games/rotate-racer-gpublit` 是独立实验选项，默认关闭；实验必须使用不同于稳定包的输出目录，否则在编译前报错。每次构建使用独立mkdtemp补丁目录，避免旧补丁污染。用GPU draw替换copyPixels未改善Firefox短测性能，并可能有不透明目标alpha合成差异，因此未进入默认构建。Canvas/WebGL后端虽然可选择，却缺少必需的BitmapData.draw，实际无法启动，不可作为性能修复。

## 验收与当前性能限制

`node scripts/verify-rotate-racer-determinism.mjs` 对功能基线已验证双Chrome340帧逐帧全状态一致，含原生起跑倒数后双方实际驾驶、翻转和接触；原生帧严格为宿主+1。脚本还断言摘要含真实私有ActiveObject、速度、力、睡眠、manifold与关节字段，避免只比较位置。当前优化包的对照验收使用 `ROTATE_BASELINE_ORIGINAL=original-48affdc3791e637f6a5c.swf` 和 `ROTATE_TEST_REPLAY=1` 两种模式，各跑340实际帧并每20帧比较完整状态。

功能基线的根真实房间混合Chrome/Firefox通过320帧、隐藏/恢复和短断线，但全页刷新重放曾超过60秒恢复窗口。冻结新包 `host-431b8a125b2e4f366024.swf` / `original-99b20a0d89d08b54e9aa.swf` 加入纯视图重放加速后，根真实房间再次通过320帧、隐藏/恢复、断线恢复、整页刷新重放和主动失步保护。最新协议证据为 `local/evidence/retro-rotate-racer-room-checks.json`。功能成功仍不等于所有浏览器满足实时帧预算。

已确认瓶颈不是网络输入：功能基线Firefox原生step约90–110ms、完整状态回调约0.77–1.37s；优化后短测step仍约83ms、摘要约555ms，尚未达到25Hz实时预算。原作位图绘制在屏幕混合draw/getPixel/copyPixels间频繁GPU回读，另有状态遍历成本。重放加速只改善追帧，不能据此宣称Firefox实时25FPS。计时受软件GPU、浏览器和负载影响，应另做实际GPU headed验收；不能通过丢掉活动solver状态、减少原生物理子步或减少一致性保护来伪造性能。性能证据在 `local/evidence/rotate-racer-profile-*` 和根真实room失败证据。

实际GPU的有窗口验收另行完成：Edge158，Ruffle真实WebGL2上下文为RTX4050/D3D11，180原生帧（包括倒数后的60帧驾驶/翻转）平均advance21.69ms，移动段step25.04ms，检查点84.43ms。平均可落在25Hz的40ms预算内，存在个别尖峰；这项不能外推到Firefox。命令为 `PROFILE_BROWSER=chromium PROFILE_FRAMES=180 PROFILE_HEADED=1 PROFILE_CHROMIUM_CHANNEL=msedge node scripts/profile-rotate-racer-readonly.mjs`，Windows请使用对应环境变量语法。证据 `local/evidence/rotate-racer-profile-chromium-headed.json` 包含实际上下文、版本、GPU与每帧采样。

尚未完成15赛道的全部比赛终局或自动下一关验收。需要持续更新根mixed真实room的最终结果，明确区分“状态一致”“本地画面运行”“在实时预算内可恢复”。

真实公网的新构建已通过上述房间协议回归，汇总见 `builds/verification/retro-20261210-v4.json`。自然完成另运行 `node scripts/verify-rotate-racer-ending.mjs`：仅读取第1赛道指令区和完整语义快照，由测试端发送普通左右键；第2778宿主帧两车完成原作三圈（lap4、rank1/2、winner0）。已保存 `builds/verification/flipside-track1-natural-inputs.json` 的89段输入和56个检查点，供未来回归复用。测试没有改AI、位置、圈数、finished或rank，使用已做语义AB的中间重放跳画。单本地实例完成并不代表真实房间的终局/重开已测试；探针另有两条URL未保存的HTTP404，没有将它们当作“0errors”。
