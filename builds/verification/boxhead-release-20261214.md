# 僵尸危机3双人版验收

2026-12-14 将版本 20261214-boxhead-a 切换到局域网和公网。上一版为 20261211-great-race-room-v8-final。复制上一版应用后仅更新 public/lobby/lobby.mjs、新增 config/games/boxhead-two.json 和独立资源包。两个大厅切换前检查在线人数和进行中的对局。切换后检查两个入口的目录和运行脚本。

## 构建

执行 `node scripts/stage-external-swf.mjs local/ruffle-comparison/node_modules/@ruffle-rs/ruffle --release`。需要本地原版文件和对应的播放器。发布目录全新生成，文件校验见 external-candidate-20261214.json。仅发布 boxhead-two 部分，Ruffle 0.7.1。羽毛球没有随本次上线。

公网 http://39.108.93.52:10011 和局域网 http://10.13.24.1:8787 分别读取 /boxhead-two/ 下的 SWF，SHA-256 均为 34ff145d96891ddea20278700c8b1fb6fd6273ca0e71b73d8bdf0df183fdbece。来源见 flash-candidates-20261214.json。双端各自执行原文件，通过大厅交换按键与校验信息。

## 验收边界

- 本地以 --duel --settlement 运行 scripts/verify-retro-lockstep-room.mjs，记录见 boxhead-duel-settlement-20261214.json。单帧领先只用于精确投递测试输入。双方通过 WebSocket 发出各自输入，结算来自游戏画面，未注入胜负。Player 2 的计数到 10 后原版显示 Player 1 Wins。重开后检查第 60 帧并返回房间。尚无 P2 获胜的完整回放。
- 公网以 --duel 运行同一脚本，使用正常的 3 帧领先，见 boxhead-duel-public-20261214.json。Edge 与 Firefox 在同一台测试机访问公网。通过 320 帧同步和断线重放，最后一次主动制造校验不一致验证安全退出。该测试不覆盖整局对战胜负。Firefox 单帧耗时超过 20 毫秒预算。
- 测试脚本使用带密码的独立房间。脚本返回房间后关闭浏览器，空房由大厅的定时机制回收。日志中的 return 不代表已删除房间。
- 公网合作模式使用 --settlement，双端无操作自然结束，第 2350 帧结算哈希 b8aba1d1，双方投票重开后第 60 帧哈希 5ce86834，均成功返回房间。见 boxhead-coop-public-20261214.json。

## Firefox 标签页黑屏保护

原始故障未在自动测试中自然复现。仅热更新 boxhead-two/netplay.mjs，SHA-256 为 453edd2652fe8b9af0b51716a52120c08ba1b60dd0683bfc0de99ded79ffb868。此前发布清单保留用于回滚。Firefox 在父页面显示由本机播放器绘制的第二层画布，重新激活标签页和调整尺寸时刷新。没有网络传输图像或改动锁步时钟。

使用 --tabs --origin http://39.108.93.52:10011 验证。同一 Firefox 上下文的两个页面交替激活，测试将 iframe 透明度设为零模拟合成层不可见，直接检查页面截图。四次结果见 boxhead-firefox-tabs-public-20261214.json。该测试不覆盖底层 WebGL 上下文丢失。

## 公网复验与系列入口核查

20261214-badminton-a 上再次运行 Firefox 双标签测试。隐藏原始 iframe 后，按 P2、P1 顺序交替激活三轮。前两次舞台为 1004×752，后四次为 764×574。两个座位各自最后两次同尺寸截图的 SHA-256 均有变化。结果见 boxhead-tabs-recheck-20261214.json。截图变化只证明采样时画面有更新。

运行 node scripts/audit-boxhead-menus.mjs 可在隔离环境重查八个原文件。脚本校验文件摘要，禁止外联，将截图和最多四条错误样本留在 local/boxhead-audit。仓库只保存摘要、点击坐标及错误样本数，见 boxhead-menu-audit-20261214.json。菜单动画使截图摘要随采样时间而变化。

- 2Play Rooms 明确列出合作和对抗，合作页有两个独立角色位。
- Halloween、The Rooms、More Rooms 的说明页各只展示一组控制。
- The Zombie Wars 进入经典或防守选图，三款 Nightmare 进入战场选择。当前路径未发现第二玩家入口，不能以地图数量或多个可选角色推断支持多人。未将这些入口作为双人游戏发布。

## 公网对抗结算补验

运行 `node scripts/verify-retro-lockstep-room.mjs --game boxhead-two --private-root local/external-stage --origin http://39.108.93.52:10011 --duel --settlement`。现行脚本不再要求本地单帧服务器。首次尝试在第 5630 帧结算，但开局三个输入不匹配，按失败记录。正式用例保留线上三帧缓冲，将录制输入的前三帧明确替换为中立，后续仅在输入变化边界延后客户端确认，逐帧比对各自席位回包。不修改服务端、游戏判定或胜负消息。

Edge 与 Firefox 均在第 5630 帧显示 P1 获胜，采样哈希 8151a86a。双方投票重开，第 60 帧均为 1033a6c5，均返回房间。见 boxhead-duel-settlement-public-20261214.json。此用例验证结算与重开，不用于估算真人输入延迟。

## More Rooms 分工合作实验

使用 `node scripts/stage-external-swf.mjs local/ruffle-src/web/packages/selfhosted/dist --shared` 构建本机试验包。当前仅 BOXY 地图，P1 移动，P2 操作同一个角色。首页与键位提示须保留“共控一个角色”。用 `node scripts/probe-external-stage.mjs boxhead-more --isolate --frames=45` 比较无操作、P1 移动、P2 操作。首次画面差异分别出现在第 1、3 帧。

本机验证使用 `node scripts/verify-retro-lockstep-room.mjs --game boxhead-more --private-root local/external-stage --port 19618`，附加 --settlement 可单测自然结束和重开。跨浏览器断线、重连、刷新重演与主动制造不同步均通过。Firefox 无头环境单步平均 24.8 ms，超过 20 ms 预算。本轮未在公网开放该实验入口。

## 20261214-more-a 与 Firefox 显示补丁

使用 --shared --release 构建 More Rooms，部署到两个大厅。八张地图分别运行 probe-external-stage.mjs boxhead-more --mixed --frames=32 --map=N，N 从 0 到 7，均通过。公网第 8 张地图验证重连与刷新，第一张地图验证结算重开。两人共控一个角色。首发后更新三个游戏的 netplay.mjs，公网复核 SHA256 为 6d3aceeb6475e2d2627f53a11f1347535e3810ccf27b07a85da2df7287c603c3。原文件和服务器同步协议未改。

用户在实际 Firefox 中再次遇到黑屏，先前模拟 iframe 不可见的测试不足以排除 GPU 合成问题。新版在播放器文档内复制到 CPU 画布，再由父页面显示本地 JPEG Blob。最多一帧编码解码任务，回收旧 URL，不经网络。兼容路径可能增加处理时间，JPEG 有损。另在双标签移动时复现第 330 帧失同步，播放器失去焦点会忽略按键。隔离播放器逻辑焦点，保留大厅真实失焦处理。

公网 --tabs 测试强制隐藏原始 iframe，检查第二显示层、窗口切换与缩放，最后两次加入移动按键并比较同尺寸截图。两款各六次通过。测试使用 Playwright Firefox，不能代替用户本机 Firefox 显卡环境。对应报告为 *-public-v2-20261214.json。More Rooms 重连测试在显示补丁之前，结算测试在补丁之后。

## 20261214-classic-a 密室和万圣节

使用 `node scripts/stage-external-swf.mjs local/ruffle-src/web/packages/selfhosted/dist --classic --shared --release` 构建。两个入口均为双人分工共控单一角色。P1 移动，P2 操作。密室投票选择五张地图，40 Hz 网络时钟，每次推进 25 ms。万圣节为 45 Hz。使用 `node scripts/check-external-release.mjs 构建目录 报告路径 游戏ID` 对照局域网和公网目录与每款 13 个运行文件。密室使用 L5Ulsa 初始版本，万圣节后续单独更新 runtime.mjs。参见 boxhead-classic-release、boxhead-halloween-warm-release 和 boxhead-halloween-fade-release 三份摘要。

`node scripts/verify-retro-lockstep-room.mjs --direct --game boxhead-rooms --private-root 构建目录 --origin http://39.108.93.52:10011` 默认测双端输入、断线、刷新回放和不同步保护，附加 --settlement 测自然结束与双方重开。--direct 仅调整测试浏览器代理选项，首次密室验证遇到代理连接失败，直连复测通过。密室第 1725 帧结算。万圣节初版第 7100 帧结算。公网大厅自动检测局域网时部分浏览器会拦截跨网段请求，独立于公网游戏资源。

万圣节开场第 95 帧固定长耗时，空闲、取消操作和将操作改到第 65 帧均可复现。改为双方就绪前多预跑 96 帧，消耗约 2.13 秒原版倒计时，加载仍有该耗时。公网 Firefox 抽样最长步进从 7768 ms 降为 70 ms。初次预热后双端在第 6960 帧同时触发全黑检查，属于结算前淡黑。仅此游戏允许一个全黑检查点，仍提交实际哈希，首次和持续全黑仍报错。该过场与 Firefox 长期合成黑屏应分别排查。
万圣节最终公网双端在第 7000 帧结算，摘要 205e07d2。重开第 60 帧摘要 23a816b5，均返回房间。断线重连测试在淡黑修正前运行。
