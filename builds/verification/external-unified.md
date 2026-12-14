# 原版双人联机验收补录

当前统一构建为 local/external-release-vtjW2Y。使用 node scripts/stage-external-swf.mjs local/ruffle-src/web/packages/selfhosted/dist --release 生成新目录。以 external-unified-live.json 为准，双入口各核对羽毛球 10 项和僵尸危机 13 项，含原版 SWF、播放器和联机模块。清单只覆盖运行文件。原版与播放器未放进 Git。

用 node scripts/verify-retro-lockstep-room.mjs --direct --game badminton-two --private-root local/external-release-vtjW2Y --origin http://39.108.93.52:10011 检查双端、断线、刷新和异常保护。加 --settlement 测试结算重开，换成 boxhead-two 测试合作，再加 --duel 测试对抗。测试脚本在测试浏览器内静音，正式音量不变。测试机 Firefox 步进有时超过 100 毫秒，结果不能证明流畅度。

- unified-badminton-room.json 和 unified-badminton-two-score.json 记录双端刷新、结算和重开。按键按墙钟触发，结算帧可随执行速度变化。
- unified-boxhead-two-score.json 记录合作双端在第 2350 帧结束、重开和返回。这一项是无人操作自然结束，独立输入另见 boxhead-two-movement-20261214.json。
- 对抗见 boxhead-arena2-room-public-20261214.json 和 boxhead-arena2-settlement-public-20261214.json。重开额外核对初始地图。

## 其余版本的限制

[发行方系列说明](https://www.crazymonkeygames.com/series/Boxhead-Series.php)明确列出 2Play Rooms 的双人合作与对抗。运行 node scripts/audit-boxhead-controls.mjs 可用本地原件按已记录哈希复查 8 个版本。结果见 boxhead-control-inventory.json。只扫描可见标识符，遗漏压缩内容或混淆名称的可能性存在。More Rooms 的 CWorld_Init_Player2 名称不能证明有第二套可操作角色。其他七款均未验证独立 P2，不开放共控替代入口。
