# 接手开发与维护

2026-12-15 补充。新适配器和性能回归先读[视觉验收手册](NETPLAY_VISUAL_QA.md)，按[当前证据索引](NETPLAY_DIRECTION.md)找到最近一次有效基线。

更新于2026-12-11。此前本文件围绕2026-11-17森林冰火人的三项待办，已不再代表整个工程的现状；这些历史研究的事实保留在相应HTML5报告和Git历史中。

## 先读这些

1. [当前方向与证据](NETPLAY_DIRECTION.md)：当前各适配器的路线，哪些是已验证运行包、哪些仍为研究。
2. [工程总结](NETPLAY_ENGINEERING_GUIDE.md)：房间、输入、准备、恢复、性能分层与发布。
3. [网站维护](WEBSITE_DESIGN_WORKFLOW.md)：大厅、房间、对局壳、素材和键位/表情功能入口。
4. [经典原作操作指南](RETRO_LOCKSTEP_OPERATIONS.md)：当前锁步实际启动、构建和部署方式。
5. [冻结构建](../builds/README.md)：精确文件清单、完整包及回退；[v6经典原作验收](../builds/verification/retro-campaign-20261210-v6.json)、[v7生死时速与BVN40%](../builds/verification/great-race-20261211-v7.json)。

## 判断当前进展

读取源码、manifest与对应构建记录，不把某个旧会话的“全部完成”当成事实。运行环境还需读取服务器的 `current-release.txt` 和Scheduled Task实际Actions。仓库存在旧运行时枚举或脚本，只说明保留兼容/回归材料，不表示它仍是推荐部署路线。

当前经典原作主线是完整本地模拟与输入锁步；不是服务器Chromium投影。森林等HTML5神庙仍使用各自原权威适配器；Glorton、BVN、迷宫坦克另有已核实的引擎/协议路线。不能把同一方案强套所有游戏，也不能因一次原包失败就宣布某一VM或全部原作不可行。

## 修改前确认

- 精确游戏版本、片内标题、原始文件SHA、引擎/运行时、原始逻辑步长。
- 当前房间和席位的稳定身份；显示名、房间名、代码和凭据的职责。
- 原生输入、主循环、结果、完整状态或已有局域网协议的边界。
- 依赖与素材的实际加载路径，是否命中已有缓存；错误发生在下载、初始化、握手还是模拟。
- 影响范围和验证计划；不破坏旧确认包，不在活动对局中切换协议。

新游戏流程见 [接入蓝图](NEW_GAME_ONBOARDING.md)。需要原生客户端的游戏先核实原生联网协议，不能仅因大厅是网页就默认改成Flash锁步或串流。

## 森林HTML5历史研究的有效入口

- [源码与运行链](HTML5_ROUTE_FINDINGS.md)、[手感/输入延迟](HTML5_FEEL_AND_LATENCY.md)。
- [重开与原生生命周期](HTML5_NATIVE_LIFECYCLE.md)、[2026-12-04维护记录](../HANDOVER.md)。
- [按钮/推箱子证据](HTML5_BOX_PUSH.md)、[Tiled GID解释器](TILED_GID_INSPECTOR.md)。

它们各自的SHA、关卡、测试范围仍有效，但“当前主线只有森林”“全部Flash路线已证伪”“死亡重开未实现”等当年的阶段语句不再是全工程待办。
