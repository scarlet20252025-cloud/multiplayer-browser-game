# PC 游戏网页化技术路线评估（2026-12-16）

用户调研来的 5 条路线：WebAssembly（WASM）、静态重编译、引擎重构、浏览器模拟器、按需资源加载；以及
Retro-Port / Cricket07 browser / RangePlay / rich4-renew-app / DiabloWeb / CheerpX / WebVM 等项目。
本文只记录已核实的事实、对本平台（肥鱼乐园）与手上 PvZ 项目的适用性，以及下一步建议。

## 1. 已核实的事实

### Retro-Port（https://github.com/Dhaiwat10/retro-port）
- Claude Code skill；x86 机器码**静态重编译**成 C，再编译为 WebAssembly；重实现游戏用到的 Windows API
  （Direct3D 8 → WebGPU、DirectSound、DirectInput）；游戏自身代码原样运行。
- 联机：游戏以确定性模式运行（虚拟时钟 + 固定线程调度），双方只交换手柄/输入，实现 online 1v1。
- 适用范围（README 原文要点）：
  - **合适**：1999–2008 年、32 位、无拷贝保护的 Direct3D 8 游戏（或无 3D）。
  - **困难**：Direct3D 9、DirectDraw 或 OpenGL（必须先大幅扩展图形层）。
  - **停止**：有拷贝保护/加壳（SecuROM、SafeDisc、StarForce、Steam DRM…）或 **64 位**。
- 工具链要求 macOS（Apple silicon/Intel）+ Homebrew + Xcode CLT；其他系统可以构建 Web 版，但原生调试构建仅 macOS。
- 法律：只用于自己拥有的游戏副本；不提供加壳/DRM 绕过；移植产物包含游戏本体，需私有保存、只放在密码保护下给拥有
  游戏的人用。仓库本身 MIT，不含游戏文件。
- 已用它做过 EA Sports Cricket 07、Rugby 06。

### RangePlay（https://github.com/VetTV-Studios/Vet-rangeplay）
- “边下载边玩”：把引擎编译为 WASM 在浏览器跑，数据通过 HTTP Range 请求按块从 CDN 拉取；IO worker + OPFS 持久缓存；
  启动资源集合（boot set）减少小文件请求；跨源隔离 + SharedArrayBuffer + AudioWorklet + WebGPU。
- README 公布的测得数据：Freedoom 27.5 MB 在作者模拟网络下，首次画面从 85 s 降到 2.9 s；LibreQuake 210 MB 按关卡加载。
  （作者数据，未独立复测。）
- 关键前提：`cross-origin isolated` 页面（COOP/COEP）、OPFS、Service Worker、SharedArrayBuffer —— 都需要**安全上下文
  （HTTPS 或 localhost）**。当前公网入口 `http://39.108.93.52:10011` 是普通 HTTP，本节能力不可用，只能走普通 HTTP 缓存 +
  自己的 manifest/按需加载。这与用户指出的 HTTPS 问题是同一件事。
- 适用对象：引擎已能编译到 WASM、资源以文件/归档方式读取的游戏；对现有 JS 网页游戏只能借鉴“manifest + 按需加载 + 缓存”
  这一层，无法直接用它的 C/WASM 管线。

### 其他
- rich4-renew-app（https://github.com/iam567/rich4-renew-app）：Vite + TypeScript 的《大富翁4》重制/改造，GPL-3.0-or-later，
  原作者说明原游戏素材/重绘素材不在该许可内。用户实测其网页版：首开至主菜单 4.11 MB，进派对模式再 0.61 MB，刷新约 3.3 KB。
- DiabloWeb（https://github.com/d07RiV/diabloweb）：兼容引擎 + WASM，引擎与游戏数据分离，玩家自带原始数据文件。
- CheerpX / WebVM：在 WASM 里跑 x86 虚拟机；面向 Linux/x86 用户态，不能直接跑 Windows x64 + Direct3D 11 的 Unity IL2CPP
  游戏；模拟层还带来性能与同步成本，不适合作为实时联机的首选。

## 2. 对 PvZ 三条候选的意义

| | 融合版 4.0（Unity IL2CPP，Windows x64） | 原版 PvZ1（32 位 x86 Windows，2009） | 开源纯 JS 网页底座（pvzjs 等） |
|---|---|---|---|
| 静态重编译（Retro-Port） | **Stop**：64 位 Unity/IL2CPP + D3D11，不在 x86→C 工具链范围；没有 Unity 工程 | 可能 Go/Hard：需要先确认 D3D 版本（D3D8 还是 D3D9/DirectDraw）、是否加壳、32 位；即使 Go 仍需大量逐游戏适配 | 不适用（本身就是 JS） |
| WASM / Emscripten（引擎重构） | 没有源码/工程；把整个 Unity 重写成 WASM 不现实 | 有 C++ 反编译项目 `ruslan831/PlantsVsZombies-decompilation`（1.0.0.1051），但 SexyAppFramework/Win32/D3D/音频输入的平台层要重写；可做时间盒 spike | 不适用 |
| 浏览器模拟器（CheerpX/WebVM） | 不可行（x64 Windows + D3D11 + 实时联机） | 不推荐（性能/同步成本） | 不适用 |
| 引擎重构（改写/重写） | 工程量巨大且失去联机 mod 细节 | 用原 C++ 源码重写平台层，保真度最高 | **当前已做**：约 1 万行 JS、66 MB 图片、7 MB 音频、186 关；只能复刻玩法与联机语义，不含融合版内容 |
| 按需资源加载 | 不适用（不移植） | 适用：manifest + 分块 + 缓存；HTTPS 后可用 RangePlay 的 OPFS/SW 方案 | 适用：当前 66 MB 图片可按关卡/图鉴分包懒加载；HTTP 阶段只能做 manifest + HTTP 缓存 |

**结论**：新调研的五条路线不会改变融合版 4.0 的判断——它不符合静态重编译的 64 位门槛，也没有 WASM/WebGL 工程；
要 100% 保留融合版内容，现实路径仍是“原生房主 + 网页副机”（`experiments/fusion-web` 原型）。
而“原版 PvZ1”是这些 PC 移植技术真正可能命中的对象：C++ 反编译源码 + 32 位 x86 原生版，可以先做时间盒可行性 spike
（Retro-Port survey / 反编译工程构建 / 平台层评估），而不是直接承诺。

## 3. 当前已完成的联机原型（B 路线）

`experiments/pvz-coop/`（自编代码，可入库；私有游戏文件在 `local/pvz-coop/game/`，不入库）：
- 主机（Edge 游戏页）运行原始 JS 游戏作为权威模拟；注入 `host.js`，每 100 ms 发送结构化快照。
- 网页队友（`guest.html`/`guest.js`）不跑游戏循环，只加载 `Cfunction/CPlants/CZombie` 的类与素材元数据，按快照渲染；
  发送意图：选卡、准备、种植、铲除、收阳光、光标位置、持卡悬停（含是否可种）。
- 复刻融合版联机 mod 的关键细节：共享阳光、双方选卡互斥、各自卡组与冷却、植物归属快照、双方光标标签
  （`c`/`r` + 序号 + 心跳，3 秒超时）、持卡悬停幽灵预览（可种/不可种颜色）、铲子、铲除、阳光、僵尸/割草机/子弹镜像。
- `verify.mjs` 使用真实 Edge 两端 + 真实 WebSocket：已通过 17 项流程（连接、关卡 12 选卡互斥、准备门槛、主机+队友种植、
  共享阳光、双向光标、双向悬停幽灵、收阳光、僵尸镜像、铲除、队友刷新恢复、通关覆盖层、375px 布局）。
- 仍未做：接入大厅 runtime/manifest/房间、20 秒席位票据、公网部署、宿主刷新后的对局恢复、资源按需加载、子弹镜像测试
  （本轮未观察到，需单独查 Peashooter 的 BulletEle 定时器）。

## 4. 建议的下一步（按优先级）

1. **产品线（短期、确定收益）**：把 `pvz-coop` 按仓库房间/席位/加载约定接入肥鱼乐园，作为“原版 PvZ 网页联机版”上线；
   同时给 pvzjs 资源做 manifest + 分包懒加载 + 缓存头，记录首屏网络量。无需等 HTTPS 仍可做 manifest/按需加载。
2. **R&D 线（时间盒，不承诺）**：调研 PvZ1 原版 WASM 可行性：
   - 运行 Retro-Port 的 survey 逻辑（32 位/是否加壳/D3D 版本）判断 Go/Hard/Stop；
   - 评估 `PlantsVsZombies-decompilation` 在本机能否构建（MSVC），以及把 SexyAppFramework 平台层替换为 SDL2/WebGPU 的
     边界案例；
   - 若通过第一关，再做一个“菜单+第 1 关在浏览器运行”的最小 spike 与输入锁步确定性测试。失败就停止，不投入生产。
3. **平台层**：形成“runtime 适配层（HTML5/SWF/WASM/模拟器）+ 资源按需加载层 + 联机协议层（确定性输入锁步 / 主机权威快照 /
   服务端权威）+ 既有房间层”的分层；联机协议层里把光标/悬停/准备等作为通用 overlay 消息。
4. **基础设施（本次不改服务器）**：HTTPS + 跨源隔离（COOP/COEP）是 OPFS/Service Worker/SharedArrayBuffer/WASM 多线程的
   门槛；后续迁移域名/证书时一并规划。保留现在的 HTTP 入口可用性。

## 5. 风险与边界

- 版权/授权：融合版未授权第三方渠道传播；PvZ 角色/美术属于 EA/PopCap；Retro-Port 明确要求只在自有副本、密码保护、非公开
  分发的前提下使用；rich4-renew-app 的 GPL 不包含原素材。公网公开上站需先解决授权，或改用自有素材。
- Retro-Port 工具链原生调试仅 macOS；本机是 Windows，Web 构建可行但调试路径受限。
- 联机一致性：静态重编译/锁步路线要求确定性（虚拟时钟、固定线程调度）；当前 JS 原型采用主机权威快照，天然避免双端分叉，
  但不适合竞技；两条路线不要混用同一份“权威”假设。
