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
