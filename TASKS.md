# 闪翼双星原生还原：任务清单

目标：不依赖私有 SWF，用本仓库自己的模拟 + 渲染还原《闪翼双星》，并接入联机大厅。

| # | 任务 | 依赖 | 验收标准 | 状态 |
|---|---|---|---|---|
| 1 | SWF 结构导出（类表 / 显示列表 / 矩阵） | — | 489/490 形状可解析 | 完成 |
| 2 | 形状几何（FFDec SVG → 多边形） | 1 | 全量 490 SVG，尺寸与原包一致 | 完成 |
| 3 | 关卡碰撞几何（多边形 → 扫描线条带） | 2 | 生成 rects，覆盖 Ground | 完成 |
| 4 | 原生固定步长模拟（跑/跳/二段跳/碰撞） | 3 | 单元测试 + 关卡集成测试通过 | 完成 |
| 5 | 任务/进度/阻塞三件套 | — | 三个 md 存在且随改动更新 | 完成 |
| 6 | Hero 参数与原版逐帧对照 | 4 | 同一串输入下位置误差 < 阈值 | Level1 固定帧右移、单跳、初始平地制动、跳后落地制动及 FireMan 碰撞前空中松键制动已拟合；IceMan 拾取 `RedFlashWing` 后的二段跳已在真实运行时验证（下落中 `vy` 由 `+1.2` 翻成 `-0.8`）。着地碰撞瞬间、fasting、第二枚冰翼后的飞行、其它碰撞分支仍待拟合 | 部分完成 |
| 7 | 箱子推动与门交互 | 3 | 箱子可推（已完成）、门按条件开（阻塞） | 箱子推动已完成。Level1→Level2 转场已实测通过（两 Hero body 进 `GotoArea#__id21_` → `haveHeros=true` → `delayTime` 归零 → `Level2`）。**该版本无门实例**：`swf_setprop.py` 提取 14 关共 266 条具名实例，无任何 `fireDoor`/`iceDoor`；`FireDoor`/`IceDoor` 只作类型引用、无 `new`，通关走 `GotoArea` 链到 `AllPassPage` | 完成（改判：无门可开） |
| 8 | 渲染层（原生 canvas 客户端） | 2,4 | 浏览器里能画出关卡和两个角色 | 完成（基础版） | 完成 |
| 9 | 运行时接入（`shanyi-native` adapter + 大厅） | 8 | 大厅能建房进入，双人同屏 | 完成（E2E 通过） | 完成 |
| 10 | 黄金轨迹回归 | 6 | 脚本化回放，逐帧比对 | Level1 右移、单跳、初始平地制动、跳后制动及 FireMan 碰撞前空中松键制动 fixture 已生成并通过；完整物理仍未验证 | 部分完成 |
| 11 | 公开发布与线上验收 | 1-10 | 版本化 release 可回滚，公网目录、静态资源、WebSocket 和健康检查通过 | 连续两轮真实死亡/双席位重开已通过：`scripts/verify-html5-round-restart.mjs` 报告 `local/tmp/forest-round-restart-two-rounds/native-round-restart-report.json`，第二轮 viewer canvas 可绘制；修复 spectator `KeyR` 拦截与研究房 700ms 自动重开投票竞争 | 部分完成（可信测试环境） |

## 2026-12-01 大厅视觉补齐（本地完成）

- 从 `E:\Downloads\standalone(1).html` 接入正确的女孩替换素材、左下旗帜角色、右下宝箱和入口黄色选中勾，增加人物 idle 浮动；真实房间/API流程未改。
- host 白名单和 `tests/html5-host.test.mjs` 覆盖三张 PNG，同源非法资源仍拒绝。
- 本地真实浏览器：1440×1000、390×844 两种 viewport；三张图加载正常、选中勾可见、无横向溢出。`verify-multiplayer-lobby.mjs` 双席建房到游戏/回大厅 E2E 通过。
- 已发布 `20261201-multiplegame-lobby-visual-0335`；回滚 `20261130-multiplegame-ruffle-wasm-fix-1245`。包 7,555,303 bytes，SHA-256 `CF23BF678575C6A6E95FCEDFF4793B9EA6191C8FED6859D9D9560FF71EAA7AA8`；LAN/Public 任务 Running，SSH loopback viewer/API/三张 PNG smoke 通过。公网单次探测返回 502，未重复探测，不能宣称公网可达。

- `scripts/verify-shanyi-dual.mjs`：退出码 0；两个 Ruffle 均到达 `MainPage`，座位 0 的开始点击镜像后两端均到达 `IntroPage`，浏览器错误为空。
- `scripts/verify-shanyi-sync.mjs`：退出码 0；两端到达 `Level1`，输入隔离、FireMan/IceMan 移动纠偏、暂停/恢复镜像和浏览器错误检查通过。
- `local/tmp/public-shanyi-dual-report.json`：真实公网双席位从入口进入 `MainPage`、`IntroPage`、`Level1`，P1 D 使 FireMan x=65→82.6；Ruffle/WASM/SWF 同源响应 200，报告保留 WASM ERR_ABORTED 诊断项。Level1 门列表与 115 项子对象已采样，不外推到其它关卡。
- `scripts/verify-tank-trouble.mjs`：退出码 0；本轮覆盖双端渲染/迷宫、刷新、第三席重入、自杀与敌杀计分、加特林、激光反射、续局和六席布局。

- M1（已完成）：几何与模拟骨架可跑通，测试绿。
- M2：Hero 参数对照 + 箱子门交互。
- M3：原生渲染 + 联机接入。
- M4：黄金轨迹回归，替换镜像方案。
