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

## 当前上线标准与回退记录

局域网和公网均已切回 20261214-badminton-a，保留 Firefox 显示补丁。More Rooms、The Rooms、Halloween 的共控包已经撤下，Zombie Wars 共控试验没有上线。旧共控报告仅能证明曾运行分工控制，不能作为双人联机证据。不要恢复这些入口。

从双人开局固定种子分别运行无操作、仅 P1 移动、仅 P2 移动，要求可见变化落在不同角色区域。使用 node scripts/probe-external-stage.mjs 游戏ID --root=构建目录 --movement --isolate --frames=20。两个独立角色是准入条件，单一角色的两套输入不符合。当前版本用公网 netplay.mjs、runtime.mjs 和对应原文件在本地重放，见两份 movement-20261214.json。此项与跨浏览器联机、重连、结算报告配合使用。

## 第二张对抗地图与重连修订

前文第 5630 帧的结果只对应历史版本。首张对抗地图能推进逻辑、产生胜负，但实测看不到双方角色。当前对抗模式进入原版第二张地图，合作模式保留原入口。房间 levelId 为 1 表示对抗模式，不等于原作地图编号。原版文件不变。

先运行无输入、仅 P1、仅 P2 三次。对比开局前 20 帧固定左镜头，确认两组变化分别落在两个角色区域，排除镜头平移产生的假阳性。见 boxhead-two-duel-movement-20261214.json。

原版记忆上次地图，重复按一次下一张可能令两个客户端一起进入错误场景。仅在 Boxhead 的独立 iframe 内让播放器走内存存储，保留用户原存档。启动、菜单、实战及重放都逐帧执行。尝试合并启动时钟后原回放未能在预期帧结算，已撤回。重开检查同时比较原局与新局的初始画面。

断开后 20 秒内须重新连回。全部接入后，50 Hz 房间有 120 秒重载及追帧窗口，其他房间初始 60 秒。余量不足 30 秒、所有人在线且通过新的重放检查点时才续期，总计上限 180 秒。状态不同仍终止。公网刷新、恢复与主动失同步检查见 boxhead-arena2-room-public-20261214.json。测试机曾出现 Firefox 无可用 WebAssembly 编译器，重启测试实例后通过。步进耗时含自动化开销，不是网络 RTT。

部署基线 20261214-badminton-a。另更新 app/server/lockstep-match.mjs 和 boxhead-two 下的 runtime.mjs、netplay.mjs。双入口摘要见 boxhead-arena2-release-20261214.json。测试浏览器和测试页面静音，正式音量不变。
最终公网对抗回放第 6600 帧 P1 胜，双方采样 8151a86a，双方投票重开后仍为同一地图，见 boxhead-arena2-settlement-public-20261214.json。服务端 lockstep-match.mjs 的 SHA256 为 AD0A81B8FB69B1B14E763081EDEFBBA7B67415EAEBC7C593914401BB96F61143。
