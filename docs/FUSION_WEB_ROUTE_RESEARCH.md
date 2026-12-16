# 融合版 4.0 联机 mod · 网页化路线调研

日期：2026-12-16。输入：`local/fusion-web-DeepSeek-d8a2a04.zip`（即当前 `experiments/fusion-web/` 检查点）与
`E:\Games\植物大战僵尸融合版4.0\` 下的融合版本体、`PvzOnline-4.0` 联机包。

## 结论（先给答案）

1. **不建议路线 A（逆向融合版重做成纯网页）**：没有工程/源码，只有 Windows IL2CPP 产物；内容量、资源转换和联机
   复杂度都远超本项目现有体量，且授权风险高。
2. **纯网页上站走路线 B**：以开源 HTML5 植物大战僵尸（江南游戏开发社系，纯 JS，约 1 万行、186 关）为底座，
   参照融合版联机 mod 的**合作语义**补双人联机。工作重点是联机改造，不是重写游戏。
3. **必须保留融合版 4.0 内容时只能走路线 C**：原生 Windows 房主（融合版 + 联机 mod）＋ 网页副机，即现有
   `experiments/fusion-web/` 原型继续做。房主需要装客户端，网页只有示意界面。

## 本机实物（已核实）

| 项目 | 事实 |
| --- | --- |
| 游戏本体 | `植物大战僵尸融合版4.0雪夜上半`，Windows x64，875 MB。Unity 2022.3.62 IL2CPP；`GameAssembly.dll` 58 MB，`data.unity3d` 548 MB。目录里**没有** Unity 工程、没有 WebGL/WASM 构建；MelonLoader v0.7.0 / net6。 |
| 作者与授权 | 融合版是 B 站 UP 主“蓝飘飘fly”用 Unity 重写的同人策略塔防（非 PvZ1 源码改造）。公开 wiki 声明手机版停更、未授权任何渠道服传播；原版美术素材属 PopCap/EA。 |
| 联机包 | `PvzOnline-4.0`（打包 2026-09-24）：`PvzOnlineMelonMod.dll` 3,381,248 字节；Go 中继服务端二进制（Linux amd64/arm64、Windows）；使用说明、4.0 测试报告、SHA256SUMS。 |
| 联机协议 | TCP，4 字节大端长度 + UTF-8 JSON，`ProtocolVersion = 2`。消息：`hello/welcome/players/set_level/level/ready/start/select(ed)/placed/pl/state/sun/sun_set/sun_delta/zombie_spawn/zombies/zombie_die/win/lose/end_level` 等。主机植物 ID 奇数、副机偶数；共享阳光；选卡有归属与互斥；约 250 ms 一次 `state`（每 8 次全量），约 100 ms 一次 `zombies`；还有天气、工具租约、礼盒/罐子、小松炉、共享出生时序等大量特例。 |
| Mod 复杂度 | 测试报告自述 API 检查 96 个动态规格、169 个静态补丁；反编译客户端约 30,897 行（副本在 `local/pvz-research/PvzOnlineMelonMod.decompiled.cs`，未入库）。报告仍有天气世界差 267 ms/33 ms、洋葱领队 5/17 轮不同等未收敛项。 |
| 现有原型 | `experiments/fusion-web/`：`bridge.mjs` 实现 TCP v2 桥 + WebSocket 网页副机；`index.html` 为文字/红点示意视图；`verify.mjs` 用模拟 TCP 房主 + 真 Edge 通过。**真实 Windows 房主尚未验证**；单房、仅回环、无 TLS，网页只显示格子文字和敌人红点。 |

## 路线对比

| 维度 | A 逆向融合版重做 | B 开源网页版 PvZ + 联机改造 | C 原生融合版房主 + 网页副机 |
| --- | --- | --- | --- |
| 玩法内容 | 可追融合版 4.0 | 原版 PvZ1 体系（魔改版含杂交植物），没有融合版内容 | 100% 融合版 4.0 |
| 双方都无需安装 | 是 | 是 | 否，房主需 Windows 客户端 + MelonLoader |
| 主要工作量 | 逆向 IL2CPP、重写全部植物/僵尸/融合/模式、转资源、重写渲染和同步 | 确定性改造（种子随机、固定帧、去时间依赖）＋ 联机协议/房间接入 | 真机联机验证、网页表现、房间/票据/HTTPS 接入 |
| 结论 | 不现实，不建议 | **推荐**：纯网页上站、体量可控 | 只保留融合版内容时的备选 |

A 被否的关键理由不是“技术不可能”，而是成本与收益不对等：融合版有数百个植物/僵尸/融合组合与法宝、天气、模式；包体 875 MB；
IL2CPP 原生代码反编译后还要在浏览器重建渲染与确定性模拟；而联机 mod 自身仍有未收敛的时序差异，直接照搬协议也不能保证双端一致。

## 原版网页底座的候选（已实际克隆检查）

- **`jiangnangame/New-Plants-vs-Zombies-JavaScript`**：江南游戏开发社 2015–2016 的纯 HTML+CSS+JS 同人版；4 个 JS 文件约 9,488 行，
  186 个关卡；`长江开源协议`（第三版）：仅非营利使用、必须保留协议/制作组名单/免责声明、二次发布需注明作者、
  不得把作品中的一部分单独肢解出来用于其他项目。README 自述 bug 较多并推荐新版 PvZ Travel（后者仓库未公开）。
- **`Azure12355/game-plant-vs-zombies` 与 `studyzy/pvzjs`**：在前者基础上的魔改分支，增加杂交植物、变异僵尸、
  中国馆、小游戏；约 10,200 行 JS，66 MB images、7 MB audio，183–186 个关卡；许可同样沿用长江开源协议。
  检查结论：**没有现成联机代码**；代码为压缩变量名风格；DOM + `setInterval` 任务队列（`oSym.addTask`）；
  `Math.random()` 大量参与逻辑（植物/子弹随机 ID、随机出怪、阳光掉落等），`new Date` 参与逻辑时间；
  因此联机改造需要先做确定性改造。
- 参考资料（未采用）：`Zhuagenborn/Plants-vs.-Zombies-Online-Battle`（原版 PvZ1 DLL 注入双人对战，C++）、
  `adw-wds/pvzhe-mod`（杂交版开源 MOD，Apache-2.0，含联机对战）、`ruslan831/PlantsVsZombies-decompilation`（PvZ1 1.0.0.1051 反编译）。

工作副本已放在 `local/pvz-research/pvzjs/`（`local/` 被 .gitignore 忽略，不入库）。

## 若选 B：第一步要做的改造

1. **本地基线**：在 `local/` 用固定版本网页底座起本地 HTTP 服务，记录入口/文件哈希；Edge 实际打开到选关并能进第 1 关。
2. **确定性改造**：`Math.random` 换成可播种随机；去掉逻辑里的 `new Date`；`oSym.addTask`/`setInterval` 改为固定 tick 驱动；
   去掉 DOM 随机 ID 对逻辑的影响；输入统一为命令（选卡、种植、铲除、收阳光）。
3. **合作规则**（参考 PvzOnline 4.0 的语义，不复制其所有特例）：共享阳光（或按原版分别计）、双方各自选卡且互斥、
   植物归属（主机奇数/副机偶数 ID 或显式 owner）、共享同一战场与波次、双方准备后开局、通关/失败结算与下一关。
4. **接入肥鱼乐园**：`config/games/` manifest、统一房间/席位令牌、准备、20 秒重连、结算再战、加载进度、
   手机窄屏；按 `docs/NEW_GAME_ONBOARDING.md` 的 6 条房间约定与对局三条（输入归属、失焦清理、可重放）。
5. **验证**：双浏览器真实输入、状态校验一致、刷新恢复、断线 20 秒、再战、移动端宽度；再用真实公网入口复验后发布。

## 权限与上线提醒

- 融合版未授权第三方渠道传播；PvZ 原版角色/美术版权属 EA/PopCap；长江协议仅允许非营利使用且要求保留署名与协议。
  肥鱼乐园是公网站点，上线前应明确：不收费、不投放商业广告、页面保留原协议和制作组名单/免责声明，并准备下架预案。
- 若不能接受上述授权风险，退路是自研原创美术/素材的双人合作塔防（参考融合玩法），但那已不是“这个同人版/原版游戏”。

## 下一步

等用户确认路线后开工：**推荐 B**。若用户坚持融合版 4.0 原内容，走 C，先做真机房主联机验证。
