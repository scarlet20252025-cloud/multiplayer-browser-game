# 羽毛球慢动作复盘与发布验收

2026-12-15。上一轮只验证了提交有没有被采到，漏了每秒游戏实际走了多少步。[旧调度记录](badminton-pace.md)中 16 秒仅采到约 681 或 630 次提交，60 Hz 的目标是 960 步。

## 定位和取舍

- 去掉 Firefox 接收队列对刷新回调的等待。每个网络帧立即按顺序执行和确认，只在外层刷新时复制最新画布。独立记录显示提交号和对应的逻辑帧号。保留软件画布、复制失败回退和重连回放。
- 只改这一处仍不够。每 4 秒分段看收包，局域网 P1 从 52 降到 37.25 Hz，公网从 53 降到 35.75 Hz。检查最慢端的每步耗时，发现长回合的后半程明显更慢。
- 只调整垃圾回收或停止离场对象的时间轴，未得到可靠收益。事件采样一直只有一个舞台监听器，仍会调用大量动画跳帧。最终只在羽毛球专用播放器中过滤已离场影片剪辑的 gotoAndStop。逻辑时钟、按键、计分、原作文件及其他游戏的播放器保持原样。
- 这项优化会改变离场对象的行为。依赖离场执行脚本、预设帧和重挂状态的作品有风险。可复用的是用同种子同输入做长回合逐帧比较的方法。每款游戏单独验证。[编译、复验和适用范围](../../adapters/external-swf/badminton-build.md)

## 双端实操

Windows 安装版 Firefox 两个独立无头进程，静音，先分别移动，再同时移动、跳跃、挥拍。每轮连续采样 16 秒。用外层单调时钟计算首末显示对应的逻辑帧差除以实际间隔。短窗口边界及帧到达抖动会产生小幅偏差。本次容差取目标的 ±5%，另外检查实际画面和按键。

| 入口与版本 | P1 / P2 逻辑 Hz | 内容变化间隔 P95 毫秒 | 同帧可比且一致 |
|---|---|---|---|
| [局域网仅显示解耦](badminton-speed-lan.json) | 43.95 / 43.61 | 47 / 47 | 342 |
| [公网仅显示解耦](badminton-speed-wan.json) | 44.37 / 44.17 | 48 / 48 | 379 |
| [本机最终版](badminton-speed-clip.json) | 59.71 / 59.53 | 39 / 39 | 917 |
| [局域网最终版](badminton-speed-clip-lan.json) | 59.93 / 59.88 | 36 / 35 | 934 |
| [公网最终版](badminton-speed-clip-wan.json) | 60.13 / 60.02 | 32 / 32 | 923 |

局域网首次按键到位移 P1 / P2 为 52 / 71 毫秒，公网 64 / 81 毫秒。公网最长画面变化间隔 75 毫秒。采样反映最终画布，包含自动化调度，未测物理屏幕扫描。只覆盖本机经两个网络入口的测试，硬件和网络差异会影响结果。

[固定输入 1200 帧](badminton-speed-comparison.json)的初始与后续绘制摘要全部匹配，前 300 帧、全程、末 300 帧平均执行耗时分别由 10.16、16.11、22.53 降至 4.90、6.60、8.28 毫秒。该序列没有触发结算。另跑[混合浏览器](badminton-speed-mixed.json)与[结算再战](badminton-speed-settlement.json)，验证 320 帧、切页、短按、断线恢复、刷新回放、校验异常拦截、第 1230 帧结算、再战与返回。绘制摘要无法覆盖所有内部状态。

## 复核与回退

```sh
node scripts/check-netplay-visual.mjs builds/verification/badminton-speed-clip-lan.json builds/verification/badminton-speed-clip-wan.json
node --test tests/lockstep*.test.mjs tests/external-game.test.mjs tests/netplay-visual.test.mjs
```

[入口脚本与播放器摘要](badminton-speed-release.json)均已对照。切换静态资源无需重启，已打开的页面要重新进入。回退可恢复前版 ruffle.js 并保留同目录旧 WASM。适配层独立回退时将 client.mjs、netplay.mjs、runtime.mjs 成组恢复至 30474de，注意该版本有慢放问题。
