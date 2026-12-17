# 融合版 4.0 雪夜上半 · Web 副机实验

## 本地运行

在仓库根目录运行 `node experiments/fusion-web/bridge.mjs`，需要 Node 22+ 和项目的 ws 依赖。终端打印本次的网页邀请地址。不要同时开原包服务端，两者会占用同一个端口。只在测试存档和普通五行草地尝试。

1. 在电脑游戏主页「联机」填写 127.0.0.1，端口 27831，自选房名与昵称。此服务只接一台本机房主，每次进程只支持一间房。
2. 浏览器打开启动时带 # 的完整地址。网页算第二个席位。房主看到队友后点击「开始联机」，再进入关卡。
3. 网页可点选基础卡或不带卡观战，双方准备后开局。网页先点卡再点空格。操作后必须看房主画面和后续快照，网页先显示的结果只是预期。
4. 网页断线保留 20 秒，原链接刷新恢复。超时通知房主队友已离开。关闭终端或 Ctrl+C 停止。重启后需重新获取邀请地址。

默认只监听回环。可信内网试验时，在 PowerShell 进程设置 `$env:FUSION_BIND` 为本机实际内网 IPv4 再运行。只有网页端口改变监听地址。邀请链接相当于副机操作权，勿公开转发。本实验无 TLS、无正式身份系统，勿挂公网。原生服务、网站大厅及游戏存档均不需要修改。

## 对照证据

- 本机 UnityPlayer.dll 版本 2022.3.62.11538587，GameAssembly.dll 和 il2cpp_data 为 Windows IL2CPP 构建。data.unity3d 单文件 573968873 字节。目录没有可重新导出的 Unity 工程、WebAssembly 或 WebGL 构建。Windows MelonLoader 插件依赖原生 Unity 和 Il2CppInterop。
- Mods 中已安装的 DLL 与发行包及清单 SHA256 一致，前缀 0662c41b030e7f10。原包 Go 服务端前缀 e0889dfd730b4d8b。未将安装文件、反编译输出或资源放进仓库。测试报告中提及的源码路径在本机不存在。
- 阅读客户端 ReadLoop / Send / Handle 确认消息为 4 字节大端长度 + UTF-8 JSON，长度 1–65536，字段 t 和 p。hello 版本 2，welcome 携带 you、host、players、phase、sun。用 players 更新座位。set_level 后回 level，双方 ready 后 start。OnSelected 使用累计 count 和 by 确定卡片归属。
- OnPlaced 对对方操作仅同步阳光等状态。植物实体还需要 pl.c。NextPlantId 房主奇数、副机偶数。PlantRecord 前六项是实体编号、列、行、类型、生命、等级。ApplyPlantRecord 在副机新增记录不指定血量覆盖时使用游戏默认生命。state 约 250 ms 一次，每八次一次全量，pl 负责增删改。zombie_spawn 给行和位置，zombies 约 100 ms 一次，横坐标以百分之一世界单位传输。原模组还有随机种子、专用事件、工具租约、共享生成配对等逻辑。
- 该桥仅实现部分协议。网页只发送选卡、准备和基础种植意图。仅四张基础卡，编号来自 Il2Cpp.PlantType。费用、冷却、敌人横坐标映射为试验参数。卡库解锁、融合组合、工具、掉落、特殊地形、复杂模式、异常退款、网络争用和原版美术均未验收。模拟服务不能代替正式原包服务端。

## 验证边界

`node experiments/fusion-web/verify.mjs --shots` 使用临时端口、模拟房主 TCP 和静音 Edge 实操。验证分片与粘包、拒绝第三席、选卡互斥、准备门槛、按格发送 placed 和 pl、断线刷新、全量清除残影、窄屏宽度及结算回房。截图存入 local。首次测试发现连续选卡和准备间隔小于 30 ms 会被丢弃，已改为按秒限制消息数。

仍需用真实 Windows 客户端确认进关、种植后回传相同偶数 ID、阳光只扣一次、敌人位置标定和再开局。原包服务端启动尝试被自动审批拦截，未验证原包服务端。当需要双端纯浏览器时，应取得可构建工程和相应资源后将游戏逻辑移植至 Web，并单独替换原生补丁接口。


## 2026-12-17 桥接权威状态与生命周期回归（模拟宿主）

在未接入真实 Unity 房主前，先把 bridge 的服务器侧语义做扎实，避免"网页先显示、房主没接受"的状态不一致：

- **待确认/已确认分离**：网页点种植后只创建 `pending` 操作（`opId='2p'+偶数id`，带 cost/prevUntil），`plants` 只接受房主
  `state`/`pl` 快照里的植物记录；收到 `placed`/`pl` 是发给房主的期望，网页是否确认由后续快照（按数字 id 或同格同卡）决定。
  `publish()` 把 `pending[{id,card,x,y,cost}]` 发给页面，页面用 `…` 显示待确认格并禁用该格。
- **拒绝/超时只回滚一次**：`place_denied`（按 opId）或超过 `pendingMs`（默认 3000 ms，测试用 400）未确认时，从 `pending` 删除后
  再加回 cost 与旧冷却（同卡仍有其他 pending/已确认新冷却则不动）；重复拒绝不会二次退款。
- **去重与竞争**：网页消息带 `op`（浏览器 `w<seq>`），`ops` 集合（512 上限）忽略重复；同格已确认或待确认拒绝；
  房主 `place` 与网页待确认同格时回 `place_denied{reason:'occupied'}`；余额不足、冷却中、未选的卡都拒绝并提示。
- **生命周期**：`launch({graceMs,pendingMs})` 可调；断线宽限内保留房间与选卡/准备状态（重连后 `publish` 当前 round）；
  宽限超时 `r=round()` 并给房主发 1 人 `players`；房主断开时清空 round、通知网页并 `close(4002)`；`set_level`/`end_level`
  重置 round（清 plants/pending/enemies/ops）；旧 peer 的消息被 `peer!==socket` 拦掉；席位被占 `close(4001)`。
- **回归**：`verify-authority.mjs`（无浏览器，模拟 TCP 房主 + `ws` 网页席）覆盖选卡互斥/准备/start 一次、pending 不提前进
  `plants`、重复 op 不多发、同格竞争、房主同格被拒、快照确认、冷却拒绝、余额不足、拒绝一次回滚不重复、超时撤销、
  断线宽限续连、宽限超时移除（宿主收到 1 人 players）、连续多关重置、房主退出 4002、第二席 4001 —— 全过；
  `verify.mjs`（真实 Edge 页面）也通过，并改为先断言待确认格再发确认快照。
- **未覆盖/仍待**：真实 Windows 房主（Unity+MelonLoader）进关、网页种下第一株出现在房主画面并由全量快照确认；费用/冷却/
  卡库映射用真实数据校准；融合/工具/掉落/特殊关卡；原包 Go 服务端兼容性（桥不转发给 Go 服务端）。
