# Double Edged 原作锁步适配

使用 4399 原作 `double-edged-4399.swf`，AVM2 / AS3，550×400，30 FPS。原始 SWF、反编译完整源码、关卡 XML、生成补丁源码及游戏构建均只放 `local/`。仓库中的 `.as.inc` 是自行编写的注入内容；`scripts/provision-double-edged.mjs` 从私有原作导出源码后应用这些小型变换，不提交原作完整源码。

```powershell
node scripts/provision-double-edged.mjs
node scripts/verify-double-edged-determinism.mjs
$env:DOUBLE_EDGED_BROWSER='mixed'
node scripts/verify-double-edged-determinism.mjs
```

可传 `--input`、`--output`、`--ffdec`。原作旁须有 `levels/`，需包含 `md5('squibbidee'+关卡号)+'.xml'` 的 12 个文件。`--source` 可显式使用一个已完整导出的源码树；缺省则从指定 SWF 自动导出并按输入 SHA 缓存到私有临时目录。产物默认 `local/private-games/double-edged/`，其中 `build.mjs` 指定当前内容哈希 SWF，`provenance.json` 记录输入和输出哈希。不要以旧的 `drive` / `proj` 产物替代此输入。

## 边界

- 初始化：调用原作 `NitromeGame.init` 的参数 `doubleedged / squibbidee / 12`，再进入第 20 帧让原作初始化 Controller 和音效。只跳过开场广告、菜单预加载；不重新实现游戏物理或战斗。
- 进关：`Controller.selectedLevel`、`startPlayers=2`、原作 `loadSelectedLevel()`。XML 到齐后在第 130 帧让原作自己的帧脚本创建 `FightingGameMain`。若未先初始化 NitromeGame，关卡地址会错误变成 `md5('null1')`，不能用改名 XML 掩盖。
- 输入：在原作 Stage 派发 `KeyboardEvent` 边沿，让原来的 `Key.customDown`、攻击、跳跃及碰撞处理运行。P1 方向键+逗号/句号，P2 WASD+G/H；平台统一 WASD/方向键、J 攻击、K 跳跃。L 是同时按攻击+跳跃的原作满能量必杀快捷键，并非另造第三种攻击。
- 时间：只在隔离 iframe 中用 30 Hz 时钟推进 rAF，资源等待不推进时间。禁止 Ruffle 因标签页隐藏而自动暂停；父页仍负责清理松键、断线和席位。
- 状态：MainTimeline 实际 `ENTER_FRAME` 数与 `FightingGameMain.update` 真实调用数分开统计。源内追加的只读字段访问器覆盖各个 beatemup 类的封闭字段（含混淆名），不会把 `internal` 直接改 `public` 而破坏原字节码的命名空间。摘要包括游戏模型、玩家、CPU、武器/投射物、场景物体、波次/分数和相关静态状态；对象循环以稳定引用编号表示，超过深度/数量上限会失败，不静默漏掉整个分支。
- 结束：保留原作关卡结果流程，以 `Controller.gameOver` 或原作 `selectedLevel` 递增表示结果，再留约一秒尾段。平台可投票重开；v6接入共用success/failure与下一关协议，服务端共识/目录后继/重连有协议回归，但本作的自然成功→下一关仍需普通输入另行证明。

## 验证注意

独立脚本在 360 个真实帧逐帧比较两端完整语义字符串，并断言主循环真实推进、两位角色位移、实际跳跃、玩家攻击计数变化、敌人出现和移动。第 120 帧模拟隐藏，第 200 帧恢复。`ATTACK=1` 并不是玩家普通攻击时必然使用的 `mode`：攻击实际通过 `attackMove/attackFrame` 和上身时间轴执行，不能以 `mode===1` 作为唯一验证条件。

单帧 `pressed` 也覆盖攻击、跳跃和组合必杀位（16 / 32 / 64）；第 41 帧只传 `pressed` 的跳跃已在 Chrome / Firefox 双端逐帧测试中验证。冻结构建 `8fbf6e23a99d79276ad6` 的第 1 关 360 帧通过了这项检查。

原作遭遇敌人时会暂停战斗播放对白。对白逐字显示完成后，需要攻击键确认才恢复；文本尚未显示完就短按不会关闭。这种状态不能误判为锁步停滞：真实 `update` 仍推进，而人物按原作对白逻辑静止。`scripts/verify-double-edged-ending.mjs` 仅使用普通移动和攻击输入尝试通过敌人攻击进入原生失败结算，不修改生命、通关字段或结果；该流程单独记录验收结果。

冻结构建的原生失败结算另行通过：运行 `node scripts/verify-double-edged-ending.mjs`，普通移动、攻击关闭对白，随后站立让原作敌人攻击。第 2760 帧已观察到 P1 生命归零，敌人自动改攻 P2；第 5532 帧双方生命均为零，原生结果转为失败，桥返回 `outcome=2 / wait=30` 和“挑战结束”。原作战斗循环停在 5503 帧，根时钟继续完成尾段，这是原生停战结算的预期行为。证据只放 `local/evidence/double-edged-ending.json` 和同名 PNG，不伪造生命或结果。

默认验证第 1 关。12 关资源存在不代表已完成 12 关通关验收；死亡结算和房间重开已有独立验收；角色复活、Boss、自然合作通关与本作的实际下一关仍需继续跑真实输入流程。状态摘要对 `root` 本身记录显示姿态和时间轴帧，但未显式序列化其 `speechBubble` 子对象的逐字进度，严格对白摘要覆盖仍可追加。没有串流、坐标投影、服务端 Chromium 或 HTTP 输入轮询。
