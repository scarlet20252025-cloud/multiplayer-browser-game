# 生死时速：原版素材与原生联机语义的网页移植

本适配器针对金山打字游戏 2010 的《生死时速》，不是同名赛车，也不使用其他作者重新绘制的打字游戏素材。完整原程序、资源 DLL 和反汇编只保存在忽略的 `local/`；Git 保存自编分析器、资源提取器、规则移植、协议和验收。

## 路线依据

原 `TypeGame.exe` 是 x86 VB6 **原生代码**，只有 MSVBVM60 导入，并非 SWF 或 VB6 P-code。捆绑的 `dx7vb.dll` 类型库与实际调用点证明其使用 DirectPlay4。原生对局会发送角色/工具配置、文章、开始/结束控制，以及消息6的 `Int32 字符游标 + Single 速度`。

因此本移植使用专门的打字进度协议，保留角色、文章、工具、双方准备和进度同步的结构。浏览器通过同源 WebSocket 提交逐字输入，由服务器检查当前文章并计算移动；本机立即显示输入反馈，地图/动画由各浏览器独立绘制。没有串流，不把 Windows DirectPlay、浏览器帧锁步和 WebSocket 互相冒称。

这里**没有**验证原版 Windows DirectPlay 两机抓包或网页端与原版客户端二进制互通。网页运行的是自编规则移植，不是在 Ruffle/Wine 中执行原 EXE。

## 经过静态核对的规则

`research-great-race-native.py` 读取固定版本并定位 VB6 本地函数。证据输出为本地 `great-race-native-analysis.json`，可以重复运行。

- 严格匹配下一个英文字符；错误字符不前进。
- 正确字符在当前速度未超过工具基准时，加 `Single 0.4`。判断发生在加速前，允许最后一次增量超过基准，不能直接 clamp。
- 原生每次更新在速度大于 `Single 0.2` 时减 `Single 0.025`，否则归零。自行车基准1.3、汽车2.0；超过基准一半使用工具动画。
- 十段闭合路线，各段长度乘32，总长1728。方向向量是 `(-2,-1),(-2,+1),(+2,-1),(+2,+1)`，小偷初始领先128。
- 警察追过小偷后的有向差小于24才抓捕；24–160的相应状态触发反向。不能用无方向的绝对距离代替，也不能在小偷仍领先128时就抓捕。
- 小偷完成文章逃脱；警察输入完文章会循环同一篇，不自动失败。没有“跑完一圈就赢”的规则。

原生空闲循环只在 `timeGetTime()-last >18ms` 时更新，没有固定时钟追帧。网页固定20ms/50Hz，是明确的调度适配。网页沿连续路线用标量插值绘制；原作逐段舍弃越界余量的细小拐角位置差、原始 Windows 调度及完整段序条件没有被宣称逐帧二进制相同。

## 资源版本与构建

原安装包下载入口：`https://wdl1.cache.wps.cn/dzt/game/dzt_great_race.exe`，请求使用官方站点 `https://www.51dzt.com/` Referer。安装包 SHA256：`c3d30b72cae59e116bdada7b5cf1d813039a4480b02c54763ba708e4d1a2d430`。只解包，不运行其中安装器、`spssvc.exe` 或更新器，也不注册 DirectX DLL。

固定输入：

| 文件 | SHA256 |
| --- | --- |
| TypeGame.exe | `09c842e82b1d9ab580f0e40095adfe8aba6e350c922526c339b466b531b8a479` |
| game/GameRes.dll | `4d07ac608faef9e2ccdaaed62f5c0cf2d30606e9f32e7818ec82a363bf328e56` |
| game/GameSnd.dll | `162a4fb96e844d2a233056c81616a2f3faa6ff3120018d3409ce3c267d4d6fd7` |

```powershell
python scripts/research-great-race-native.py --help
python scripts/provision-great-race.py --source local/great-race/original --output local/private-games/great-race-NEW
```

提取器只读 PE Bitmap/WAVE 资源，校验上述完整 SHA，产生58张原版图片、13段原版音效和50篇原版英文文章。角色使用原版四方向动画表，自行车和汽车也来自原图。黑色透明键按原图索引转换，地图和胜负画面不套用透明键。资源以内容散列命名永久缓存，选择器和文章元数据重新验证。封面裁自原版菜单图，没有生图。

运行包同时复制 `web/` 和共享 `protocol.mjs`/`rules.mjs`。修改源文件后必须重新复制/构建并保存逐文件清单，不能只改 Git 而遗漏实际服务的私有包。

## 房间、准备与恢复

统一大厅固定两个席位、一个房间名和密码；进入准备后选择文章、警察/小偷和个人工具。共享规则改变会增加 revision，双方重新确认；个人工具只取消自己的准备。另一位玩家按准备不会重置第一位的准备。

输入携带 round/revision/seq，服务器只承认当前位置的正确字符，拒绝坐标/速度伪造，重复序号幂等，限制大段突发输入。准备、逐字确认和移动快照分别处理，不能把网络往返时间累加成一串旧输入。20秒断线窗口冻结模拟，刷新使用同一私有席位恢复权威游标、速度和设置；替换旧连接不会让旧 close 回调踢掉新连接。双方同意再战才重置新一局，胜场与选择保留。

## 验收入口

- `node --test tests/great-race-match.test.mjs tests/great-race-platform.test.mjs`：规则、准备独立性、角色/文章版本、逐字校验、伪造/重复/限速、原生加减速/路线、追捕/逃脱、20秒冻结/恢复和双方重开。
- `scripts/verify-great-race.mjs`：真实大厅与浏览器输入、原版图片、双端准备、实际追捕/逃脱、恢复、重开和窗口排版。实际结论以当次 `builds/verification` 记录为准，不能用服务启动或隐藏入口代替可玩验收。

已发布 `20261211-great-race-v7`，运行源 `5b210fb`。公网Edge/Firefox实际输入完成抓捕和整篇2090字符逃脱，局域网房间/操作另验；[去敏验收](../../builds/verification/great-race-20261211-v7.json) 与 [82文件清单](../../builds/manifests/great-race-20261211-v7.json) 分别记录范围与身份。全套Node回归355项通过。

后续v8把上述选择与准备移入统一房间，采用全局/个人双版本及自动资源就绪屏障；[v8流程说明](../../docs/GREAT_RACE_ROOM_FLOW.md)。v7包仍保留原始已验证流程供恢复，不能用v8源码覆盖其清单。
