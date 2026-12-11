# 当前联机方向与证据索引

更新于2026-12-11。维护时以这个索引、实际源码和精确构建记录为入口。新任务的在线版本还须读取服务器指针，历史release名称不是实时状态。

## 各路线的边界

| 路线 | 当前案例 | 事实与约束 |
| --- | --- | --- |
| 原作完整本地模拟、服务器排序输入、完整状态检查 | Square Meal、Bad Ice Cream、Double Edged、Flipside、Gun Mayhem Redux；通用框架另用于泡泡堂7 | 逐款验证原始步长、初始化、私有状态、结果和重放。不能只镜像按键或回写坐标假装一致 |
| 原生引擎/既有联机框架接入 | BVN3.3、Glorton | 复用固定引擎和协议，网页本地绘制；保留原有状态与房间契约，不把它们称为原Flash源码 |
| 单实例HTML5权威与结构化状态显示 | 森林/光明/冰雪/水晶神庙 | 仅用于各自已审计原版，完整对象/机关覆盖和生命周期需按关验证 |
| 本仓库规则的服务端模拟 | 迷宫坦克 | 命中、道具、得分和回合统一裁决，客户端插值绘制 |
| 输入镜像历史实验 | 闪翼双星 | 明确实验范围，不能成为新游戏状态不可读时的默认正式兜底 |
| 原生LAN语义的网页移植 | 生死时速 | VB6/DirectPlay4原作发送字符游标与速度；网页沿进度同步结构实现新WebSocket服务器权威协议，用原版素材本地绘制。本机/公网混合端完整追捕与逃脱已验，局域网操作流程通过，不承诺与原EXE互通 |
| 尚未取证的原生局域网游戏 | 后续新接入任务 | 先查原生客户端、协议、发现/连接与实际可玩基线，再决定网关、原生入口或网页移植；已有LAN支持不能凭空当作WebSocket协议 |

用户游戏对局不采用画面串流；BVN只读观战是已有独立观看链路，不能与玩家模拟方案混淆。

## 当前v8统一准备房间

`20261211-great-race-room-v8-final` 将生死时速的角色、个人工具、文章和准备移到统一大厅房间。双方准备与双方资源就绪是两道独立屏障；共享选择与个人选择使用不同版本。回房再战保留设置/胜场并增加准备代际。一次真实公网原图502促成了最多四次重试、四并行下载及加载中结束清理，不把错误忽略成通过。[设计](GREAT_RACE_ROOM_FLOW.md) · [实际范围和精确构建](../builds/verification/great-race-room-20261211-v8-final.json)

## v7原版路线基线与实际验收

已发布release为 `20261211-great-race-v7`，运行源提交 `5b210fb`。新增《生死时速》原版素材网页移植；原生exe是VB6代码，使用DirectPlay4进度/速度消息，不是Flash，也不是浏览器帧锁步。网页的逐字验证、位移、准备/结果与重连由新服务器裁决；Windows原版客户端不在此WebSocket协议的互通承诺中。

本机混合浏览器已覆盖统一房名/私有席位、原版资源与文章、角色/工具、P1准备后刷新且不被P2操作重置、实际输入追捕与逃脱、双方再战、20秒断线恢复/到期及返回房间。公网Edge/Firefox又以真实输入完成同样流程，包括全文2090字符逃脱；LAN另验实际房间、抓捕、准备和恢复。详细范围见 [v7去敏记录](../builds/verification/great-race-20261211-v7.json)。[适配器与原生规则](../adapters/great-race/README.md) · [原生静态证据](../builds/verification/great-race-native-20261211.json)

BVN启用音量40%已在实际公网双端单独通过：默认/静音为0，开启为0.4，再关闭为0，同时原版一护/鸣人实战发生真实伤害。BVNworker与资源包的实际运行路径独立核对，不能从应用release指针推断。[BVN去敏记录](../builds/verification/bvn-volume40-20261211.json)

## 最新已验证经典构建

`20261210-retro-campaign-v6`，源提交 `f98ab69`，去敏验收 `33e9f70`。冰淇淋第1关普通输入通关→双方下一关→原生第2关→刷新恢复及检查点一致已在真实公网混合浏览器验证。优化包40关启动通过，不代表40关自然通关。小妖怪、双刃已接入共用下一关协议，但各自自然成功路径仍单独取证。Firefox绘制改善不等于已达到30FPS。

[迁移状态](RETRO_LOCKSTEP_MIGRATION.md) · [维护/发布](RETRO_LOCKSTEP_OPERATIONS.md) · [闯关与适配](RETRO_CAMPAIGN_FLOW.md) · [性能证据](RETRO_LOCKSTEP_PERFORMANCE.md) · [运行时升级探针](RUFFLE_UPGRADE_PROBE_20261210.md) · [精确构建/恢复](../builds/README.md)

## 已清理的错误经验

撤销“AVM1不能精确推进”“复杂物理一律不能锁步”“0.7.1永远是唯一可用版本”“菜单/角色移动或串流到达等于完整联机”“地震小恐龙旧H5已证明正确多人版”等结论。替代依据见 [原作交接纠正表](../HANDOVER-RETRO.md#已撤销的结论)。旧源码/工具按兼容和研究范围保留，旧错误文字不再作为活跃操作指南。

## 按任务继续

- 游戏接入：[接入蓝图](NEW_GAME_ONBOARDING.md)、[适配器契约](GAME_ADAPTER_CONTRACT.md)。
- 房间、准备、重连与UI：[工程总结](NETPLAY_ENGINEERING_GUIDE.md)、[网站设计流程](WEBSITE_DESIGN_WORKFLOW.md)。
- BVN：[帧同步与侧车](BVN_LOCKSTEP.md)；Glorton：[引擎/网页接入](GLORTON_MULTIPLAYER_RESEARCH.md)；生死时速：[原生语义/网页移植](../adapters/great-race/README.md)。
- 原创探针：[历史架构决策](ARCHITECTURE_DECISION.md)、[探针说明](../experiments/as3-probe/README.md)。这些不是当前原作部署器。
