# Square Meal / Bad Ice Cream 输入延迟只读测量

工具：`scripts/verify-retro-input-latency.mjs`，headed Edge Chromium158，同一时间仅一对页面。真实建房/加入/选关，未修改共用协议、稳定包、游戏状态或碰撞。公网旧设置与本地临时 manifest `package.maxFrameLead=3` 分别测量。

复现：

```powershell
node scripts/verify-retro-input-latency.mjs --origin http://39.108.93.52:10011/ --tag public-recheck
node scripts/verify-retro-input-latency.mjs --lead 3 --tag local-lead3
```

## 方法边界

`public-v4` 是升级前保存的历史证据；当前公网已是v5，重新测试不能再覆盖旧tag。正式v5公网结果见 [响应修复记录](RETRO_RESPONSIVENESS_FIX.md)。

- 每局先120帧无位移探针基线，仅计时 step/stateHash 和 WebSocket/CDP事件。此段不每帧读取179KB快照，因此帧率/step/checkpoint没有额外inspect污染。
- 实际按键为正常 DOM keydown/keyup，发送输入仍经过正式 client/服务器/原作桥。记录按键、input发送、首个含 mask或pressed的网络帧、首次原生坐标变化。
- 仅在位移探针的前三个输入帧读取完整语义状态；每次读取耗时单列。首次位移发生在第三输入帧，因此前两次inspect额外扰动约 Square15–20ms、BadIce65–80ms。下文“按键到位移”是带探针上界，不能伪称没有观察成本。
- 对B额外施加每帧50ms busy-wait 是可控慢peer QA负载；不进入生产。位移/输入记录真实推进，无假坐标或直接调用走路方法。
- CDP WebSocket与JS message回调都受主线程调度影响。CDP/JS差分仅作为相对最小偏移的额外排队下界，不能当作操作系统收包时间；arrivalAheadOfLastAck总是1也不能否定回调队列外的积压。

## 无额外位置读取的基线

| 测量 | Square 公网旧版 | BadIce 公网旧版 | Square 本地lead3 | BadIce 本地lead3 |
| --- | ---: | ---: | ---: | ---: |
| 原生step均值 | 5.1ms | 27.5ms | 4.2–4.4ms | 27.4–27.7ms |
| step p95 | 7.5–7.9ms | 33.2–34.0ms | 6.6–6.8ms | 33.0–33.3ms |
| 最大step | 10.8ms | 54.6ms | 9.3ms | 55.7ms |
| checkpoint均值 | 9.0–10.1ms | 44.2–44.8ms | 7.5–7.8ms | 33.4–34.2ms |
| 接收帧间隔p95 | 52ms | 50ms | 46.5ms | 48–52ms |
| 短窗口观察帧率 | 24.9 | 30.9 | 25.1 | 29.7 |

两个浏览器页面同时GPU绘制的BadIce成本高于此前单页面18ms，这是不同负载场景，不应把其中一项覆盖另一项。短窗口30.9FPS是已有帧追赶/时序抖动的结果，不代表游戏逻辑频率变成31Hz。

## 普通方向输入及积压

Square公网普通 held 的按键到首输入帧约56–60ms，首个坐标变化约143–146ms。BadIce分别约130–209ms、300–376ms（后者额外含约70ms观察成本）。两作原生坐标都在首输入帧之后第2个网络帧改变。

慢peer B自身结果：

| 项目 | 公网旧版 | 本地lead3 |
| --- | ---: | ---: |
| Square key→首输入帧 | 554–556ms | 164–169ms |
| Square key→原生位移（带探针） | 686–687ms | 295–309ms |
| BadIce key→首输入帧 | 771–869ms | 237–303ms |
| BadIce key→原生位移（带探针） | 1032–1149ms | 498–563ms |

这不是同路由A/B，公网与本地RTT不同，不能把全部毫秒差单归lead。但帧记录提供了直接的积压证据：

- Square 公网B三次keydown的本地帧→首含输入帧：255→265、335→345、413→423，**每次10帧**；本地lead3：237→240、263→266、289→292，**每次3帧**。
- BadIce 公网同样三次都是10帧；本地为4、3、3帧（网络采样相位还可多一帧）。
- 快端A看到同一慢端输入明显更早，而慢端自己的坐标响应滞后，表明这不是单纯服务器网络RTT。

## 快速方向短按

公网及本地lead3旧桥的每个同tick keydown/keyup，服务器pressed确实包含方向位，双方原生坐标却全部没有变化。两作旧 runtime 都是 `mask | (pressed & 16)`，只保留技能短按位，丢弃方向短按。

修复转发之后还需要解决原作本来的起步门槛：

- Square Meal 原 `Player.main` 首次改变方向只设置dir/turning；下一帧turn_count达到max_turn_count1，仅清除turning；第三帧再执行getTarget/doMove。`GameEngine.getDirPressed` 也会在对应Key.isDown=false时清空方向。一帧补偿若仅改变朝向，不能宣称实现了短按移动。
- BadIce 原 `Player.keyUpdate` 在turnTimer>=2时才walk，保持方向每帧++turnTimer；完全无方向时重置0。因此一次idle起步需三个方向帧，不论朝向是否相同。

后续候选应在保留原作getTarget/checkWalkable碰撞的前提下单独验收真实坐标变化，不能只看网络按键日志。候选完整混合状态/终局QA由根流程执行。

原始文件：`input-latency-square-public-v4.json`、`input-latency-badice-public-v4.json`、`input-latency-square-local-lead3.json`、`input-latency-badice-local-lead3.json`，含双端完整事件、步进、哈希、位移证据、CDP消息时间和误差说明。

## 随后独立响应候选：真实房间短按与碰撞

脚本增加 `--private-root` 指向独立候选根目录、`--package-dir` 只在临时manifest选择独立包、`--tap-only` 跳过慢peer负载。测试不覆盖稳定包。

```powershell
node scripts/verify-retro-input-latency.mjs --game retro-magic-monster --private-root local/responsive-candidate/private-games --lead 3 --tap-only --tag square-responsive-taps
node scripts/verify-retro-input-latency.mjs --game retro-bad-ice-cream --package-dir bad-ice-cream-responsive-v1 --lead 3 --tap-only --tag badice-responsive-taps
```

Square由根作者调整idle转向起步、保留原getTarget/doMove碰撞。双端两次held、两次同tick方向tap都在首输入帧就产生原生位移（32/51/70/89帧）；两个tap各30px一格。按键→位移约14–27ms（本地），旧版同路由约121–128ms，且tap完全不动。由于首次输入帧就观察到位移，后续同步inspect不再反向影响这一首次响应时间。

坏蛋由AS3作者交付 `bad-ice-cream-responsive-v1`（host-edf8bd982c3c5cafa54f / original-58d145f9dfa93ff5bda9），仅调整方向起步门槛与方向pressed补偿。真实房间先做正常P1右键朝活P2行走：双方坐标均不变，碰撞assert通过。之后上下held与两个同ticktap全部首输入帧即位移；tap各36px一格。按键→位移约66–98ms。本轮baseline只有16样本且双页面GPU/冷启动状态不同，不能把它当成候选性能优化结论；完整mixed/40关/终局验收须由根与作者另做。

候选原始文件：`input-latency-square-square-responsive-taps.json`、`input-latency-badice-badice-responsive-taps.json`。它们是自然键盘→正式网络→原生移动的证据，没有直接设置角色坐标或调用走路方法。测试完成后全部自有窗口/服务已关闭。
