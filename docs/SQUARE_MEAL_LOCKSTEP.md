# 神奇小妖怪：原作 AVM1 锁步联机

更新：2026-12-11。适用对象仅为 `retro-magic-monster` / Square Meal。本文记录原作锁步和v3基线；后续v5输入响应修复见 [响应记录](RETRO_RESPONSIVENESS_FIX.md)，v6共用下一关与窗口适配见 [闯关设计](RETRO_CAMPAIGN_FLOW.md)。原v3标签仍保持不变，本作自然成功→下一关的游玩验收未从冰淇淋结果外推。

## 当前方案

每个玩家的浏览器运行完整原作 SWF；服务器统一分配种子、收集输入、广播连续帧，并核对摘要。没有视频串流、坐标投影或每房间 Chromium 服务端。游戏保留原作 550×400 的宽高比和 25 FPS 逻辑频率，音量默认为 50%。页面独立渲染，键位统一为 WASD / 方向键移动、空格 / J 吞吐攻击。

房间复用平台的建房、密码、席位、关卡提议和确认流程。游戏包提供原作 50 关入口；目前进行了实战验证的是前两关，不能把关卡入口可用解释为已通关验收全部 50 关。

## 源码与修改入口

| 文件 | 职责 |
| --- | --- |
| `adapters/square-meal/frame_2/DoAction.as` | 唯一 SWF 注入点；启动、输入、游戏状态、结束事件 |
| `adapters/square-meal/web/netplay.mjs` | 平台 `createGame` 接口、隔离 iframe、键位和摘要 |
| `adapters/square-meal/web/runtime.mjs` | Ruffle 初始化、资源屏障、存档隔离、逐帧推进 |
| `scripts/ruffle-clock.mjs` | 可控的 Date / performance / rAF 和 JS 随机源 |
| `scripts/provision-square-meal.mjs` | 从本机私有原作构建游戏包，复制固定版 Ruffle |
| `config/games/retro-magic-monster.json` | `browser-lockstep`、`frame-lockstep`、25 Hz |
| `server/lockstep-match.mjs` | 通用输入、校验、超前限制、断线、回放和重开协议 |
| `public/lockstep/client.mjs` | 通用连接、加载、恢复和结果界面 |

原始 SWF、关卡 XML、解包内容和构建产物放在 `local/`，不提交到 Git。仓库保存自行编写的适配代码、构建方法和验收脚本。私有构建目录默认是 `local/private-games/square-meal`。

## 必须保留的实现约束

1. **先安装时钟，再加载 Ruffle。** 只在游戏 iframe 内覆盖时钟；大厅、WebSocket、加载界面使用真实时间。一个网络帧推进一次 40 ms rAF。不要以 pause/resume、真实睡眠或 25 ms 步长模拟 25 FPS。
2. **正确使用 AS2 接口。** Ruffle 的 JS `allowScriptAccess` 参数是布尔值 `true`；本构建的 `allowNetworking` 使用 `all`。AS2 注册回调是 `(name, instance, method)` 三个参数。注册后必须检查实际返回值，不能凭 trace 字样宣称指令送达。
3. **资源等待不能推进游戏时间。** 启动时每推进一步，让网络 futures 结算；XML 响应体到齐后再推进下一步。实验中人为增加 350 ms XML 延迟，双方仍在第 4 个启动 tick 达到相同的第零帧。
4. **临时存档也是确定性的一部分。** 原作 SaveFunctions 根据已有 SharedObject 走不同分支并消耗随机数。只固定种子和 Date 不够：首次两端一致，刷新却会产生不同敌人参数。每个 iframe 使用独立内存 Storage，不清空真实浏览器存档；恢复时从同样的空存档重新启动。
5. **输入不改玩家坐标。** 在原作 GameEngine 的 `getDirPressed` / `getSpacePressed` 边界读取服务器给出的掩码，保留原作移动、碰撞、吞吐及敌人逻辑。攻击还要合并 `pressed`，避免同一网络帧内按下又松开的短按丢失。
6. **帧数不能来自采样次数。** 独立动态 MovieClip 的 `onEnterFrame` 统计实际 Flash 帧；另计主循环调用数。状态读取本身不得写位置、方向、目标、随机数或帧号。
7. **校验整个相关世界。** 排序序列化玩家、敌人、方块、位置、动画帧、可见性、原始数值/布尔字段、计时器，以及 tile / player / mover / tile-name 网格、关卡、分数、暂停和结束状态。JS 生成 FNV-1a 摘要。校验的是导出的语义状态，不是截图；该摘要不是对虚拟机所有内部状态的完整证明。
8. **固定运行时和资源版本。** 构建复制 npm 锁定的 Ruffle 0.7.1；游戏文件名包含构建哈希。带内容哈希的运行时、SWF 和 XML可长期缓存，适配模块保持可更新，避免误用其它游戏的 nightly 版本。
9. **禁用隔离游戏页的可见性自动暂停。** Ruffle 默认监听 `visibilitychange` 并暂停隐藏的标签页。网络帧继续到来时，这会触发 `SQUARE_MEAL_CLOCK_STALLED`。在加载 Ruffle 之前，仅在电影 iframe 内捕获并阻止该事件交给 Ruffle；父页面仍照常清空按键和处理连接。不得通过忽略帧数校验解决。旧版注入隐藏事件可稳定失败，修复版需在第 120 帧隐藏、第 200 帧恢复后继续通过 320 帧逐帧比较。

公网冷启动还须处理传输体积：内容哈希 WASM 使用可协商的 gzip，缓存已压缩的结果并设置 `Vary: Accept-Encoding`。本次固定文件从 14,302,754 字节降至 5,057,071 字节；浏览器解压后仍是完全相同的 WASM。`x-uncompressed-length` 让解码后的读取进度有正确总量，避免压缩传输长度与解码字节数混算。

回调 API 可交叉检查 [Ruffle JS 配置文档](https://ruffle.rs/js-docs/master/interfaces/Config.BaseLoadOptions.html) 和 [AVM1 ExternalInterface 实现](https://github.com/ruffle-rs/ruffle/blob/master/core/src/avm1/globals/external_interface.rs)。在线 master 文档只用于解释，实际兼容性以仓库锁定版本的实测为准。

## 断线、重建与结算

- 使用现有 20 秒断线宽限；暂停期间不推进任一端的游戏。
- 原页面短时掉线保留引擎；刷新则用原种子、原关卡重新初始化，从第零帧重放保留的输入，并核对历史摘要。
- 复用通用的 12,000 帧历史窗口及最长 60 秒追帧宽限。超出恢复窗口会明确结束，不通过位置覆盖伪装恢复。
- 初始摘要或检查点不一致，双方进入失步提示并停止继续模拟。
- 合作通关依据原作 `level_complete` / 角色庆祝状态；失败依据两位角色死亡。保留约一秒动画尾段，再上报一致的结果。服务端确认后显示合作结果、双方投票重开和返回房间。
- 结算时必须先读取合作结果名称再销毁引擎。通用加载卡片需有明确宽度，不能依赖已被移除的画布撑宽。

## 可复现的验证

```powershell
npm ci
node scripts/provision-square-meal.mjs --input <私有原作Square_Meal.swf> --ffdec <ffdec-cli.jar>
node scripts/verify-square-meal-determinism.mjs
node scripts/verify-square-meal-room.mjs
$env:SQUARE_MEAL_BROWSER='mixed' # Chromium 与 Firefox 混合；也可单独填 firefox
node scripts/verify-square-meal-determinism.mjs
node scripts/verify-square-meal-room.mjs
node scripts/verify-lockstep.mjs
node --test tests/game-adapter.test.mjs tests/game-catalog.test.mjs tests/game-catalog-manifests.test.mjs tests/lockstep-match.test.mjs
```

原作输入文件旁边须有完整 `levels/` 目录。构建使用 FFDec 导入作者自己编写的 frame_2 补丁，不尝试重新编译被混淆的整套游戏源码。

确定性脚本要求 **320 个真实 Flash 帧**逐帧一致、主循环持续推进，并分别证明 P1 移动、P2 移动、敌人活动和攻击发生。第二端 XML 故意延迟。房间脚本使用真实游戏包，覆盖建房/加入、关卡确认、320 帧实时输入、掉线冻结与恢复、刷新回放、故意失步保护，以及用正常移动撞击敌人后的死亡结算与投票重开。故意失步仅由测试网络拦截修改摘要，生产构建没有该开关。

测试支持 `SQUARE_MEAL_ORIGIN`，可对预发布/正式入口执行相同房间流程。证据存放 `local/evidence/square-meal-*.json` 和截图；不把含席位票据的网络记录提交到 Git。

## 本次部署记录

- 主机：`pcs` / `10.13.24.1`，目录 `D:\GameLobby`。
- 正式 release：`20261210-square-meal-visibility-v3`；上一版本 `20261210-square-meal-lockstep-v2` 可回滚。
- 局域网：`http://10.13.24.1:8787/`；公网：`http://39.108.93.52:10011/`。
- 在切换前检查两个大厅没有在线对局；只重启大厅任务。原作资源保存在私有 assets 目录，未纳入 Git。
- 预发布服务器和正式公网均运行了真实双浏览器房间验收，涵盖上文整条流程；26 项目录/协议测试、通用锁步验收、UTF-8 检查通过。
- 本次公网 502 的现场原因：`GameLobby-Frp` 已停止，另一个 frpc 进程未包含网站映射。启动网站自己的任务后恢复；没有重启那个承载其它游戏服务的 frpc。短时连通测试通过不等于已完成长期可用性压力验证。

## 撤销的旧结论

- “AVM1 无法逐帧驱动”“Ruffle 不支持 ExternalInterface”均不是当前实验的事实。
- `RETRO_STATE` 旧轮询日志里的 `f` 是采样计数。无输入的几十条相同日志、只比较两端终点、用直接改 `target_x/y` 代替原作输入，都不算 300 帧实战一致性证明。
- 只用玩家坐标做快照会漏掉敌人、碰撞网格、计时器和结束条件，不能称为完整联机。
- 本次只迁移神奇小妖怪。其它五款旧服务不因此自动拥有确定性，也不随本次删除或改协议。
