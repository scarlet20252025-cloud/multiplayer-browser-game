# Gun Mayhem Redux 中文版原作锁步（legacy chaos-faction）

适配的是用户当前已选中的 **Gun Mayhem Redux · 中文版（嗨皮猿汉化组 V1.01）**。历史输入定位符 `local/games-raw/chaos-faction-cn-15.swf` 命名错误，不能用它推断为 Chaos Faction 2 或 1.5 版。保留 `retro-chaos-faction`、`chaos-faction/` 与已有接口名称，只为兼容已建房间及链接，不替换用户当前原版。当前资源具备原生四人本地控制分支，桥接目前配置两名为真人、其余关闭。

## 片内身份及来源

原文件 SHA256 为 `31275ce455be728d4d1e97c7a9ad8423c18593aa7bb376a5def8a72fd0956dfa`，大小 8,447,138 字节。可复现的片内文本提取：

```powershell
java -jar local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar -export text local/tmp/chaos-version-text local/games-raw/chaos-faction-cn-15.swf
```

导出 262 个文本标签。证据均在本地私有目录，不提交原作资源：

| 文件（相对 local/tmp/chaos-version-text） | 片内文字/含义 |
| --- | --- |
| `6.txt` | `Gun Mayhem Redux`，原作身份的直接证据 |
| `657.txt`、`658.txt` | Kevin Gu 编程/设计，Anda Chitescu 地图美术 |
| `659.txt` | Armor Games 赞助标记 |
| `369.txt`、`370.txt` | 嗨皮猿汉化组，汉化版本号 V1.01 |

[Armor Games 原作页](https://armorgames.com/play/17621/gun-mayhem)确认同名作品、KevinGu、2014-12-16 发布、原生最多四人；[Not Doppler 发行页](https://www.notdoppler.com/gunmayhemredux.php)也列明 Kevin Gu / Anda Chitescu。对应[4399 中文游戏页](https://www.4399.com/flash/151915_1.htm)名为“混乱大枪战新版中文版”。旧私有调查 `local/tmp/chaos-dino-survey/REPORT.md` 曾记录 `https://www.4399.com/flash/151915.htm` 及 `/upload_swf/ftp51/gamehwq/20250624/15.swf`；该调查对作品系列的判断错误，不能沿用。精确 HTTP 下载日志未找回，因此上述服务器路径只作为既有调查的来源线索，不宣称它已与此哈希重新完成下载核验。

## 构建与测试

```powershell
node scripts/provision-chaos-faction.mjs
node scripts/verify-chaos-faction-determinism.mjs
$env:CHAOS_BROWSER='mixed'
$env:CHAOS_FINISH='1'
node scripts/verify-chaos-faction-determinism.mjs
node scripts/verify-chaos-faction-room.mjs
```

私有输出：`local/private-games/chaos-faction`，含当前游戏哈希文件、固定 Ruffle 0.7.1、10 个竞技场入口、`source-build.json`。完整原作和反编译代码不写入仓库。

## 工具和精确构建

| 工具 | 本次使用版本 / 位置 |
| --- | --- |
| Node.js | v24.21.0 |
| Java | Oracle Java 25.0.4 LTS，build 25.0.4+7-LTS-189 |
| JPEXS FFDec | 26.2.1，`local/bvn-candidates/ffdec-26.2.1/ffdec-cli.jar`，用于 AS2 编译和文本核对 |
| Ruffle | npm `@ruffle-rs/ruffle` 0.7.1，`package-lock.json` 固定版本 |
| Playwright | 1.62.1 |
| Chromium | Chrome Headless Shell 151.0.7922.34，Playwright build 1234 |
| Firefox | 153.0，Playwright build 1538 |

FFDec JAR SHA256：`23c1e70ff2b08388e35de10afd97a2875386cbfdc2ef99c8176d40b4f8a3ada9`。

Ruffle `ruffle.js` SHA256：`26036a94567088dfb3de88a759e8ed10a4cea07b29500af36f345eef42420098`；`172de42e6619eac8f371.wasm`：`1ed33b9b71a6b01b9aafafed660be343ffeb2d246c5d79e6425a32bf93e38207`；`878d548199cddef07035.wasm`：`af9b6a13a8f5e8d305bc3ce28a4edf3f6242df1183e8576ad4ca086e9f21eaea`。AS3/Flex 编译器未参与此 AS2 构建。

已测游戏产物 `game-d2b528af2ca470c055c5.swf`，完整 SHA256 为 `d2b528af2ca470c055c5aad8395d28130bb7e434100593f5756d0992010c9f81`。当前 `build.mjs` 指向的文件才是活动构建；输出目录可能保留旧哈希文件，不代表全部仍在使用。

原作元数据：SWF v9、1000×560、35 FPS。`createGame` 使用通用锁步接口，要求 `tickRate:35`、`playerCount:2`、`levelId:0..9`。控制为 A/D 左右、W 跳跃、S 下穿、J 主攻击、K 副攻击。胜负使用原作剩余生命、`activeplayers` 和 `winner`，映射为 P1、P2 或平局。

## 实现边界

- frame_5 原来只有 `stop()`。FFDec 仅把自编脚本编译到该空动作，构建器提取编译结果，再作为新的 DoAction 追加到**原作 frame_2**。其它原字节码不重新编译，不提交整份 PLAYER_FULL/EVERYTHING 源码。
- AS2 的 Key.isDown 内建属性先用 `ASSetPropFlags` 清除只读标志，再接入按网络帧更新的虚拟键表。每次输入回调会核验读取结果，不直接移动玩家。
- 每局从空临时 Storage 开始、时钟先于 Ruffle 初始化，iframe 屏蔽可见性自动暂停。使用 35 Hz 步长，并加 0.00001 ms 的确定性余量，避免浮点时间落在帧边界下方；这不是增加游戏逻辑频率。
- 独立帧驱动在玩家被移除后继续计数。快照不得在 P1 死亡时误报 loading；应等待原作胜负判定。
- 语义快照包含引擎、玩家/武器/动画、计分数组、所有主层对象及 4000..4990 动态深度。按深度再次收集是为了覆盖被原作重命名成同名 CRATE 的补给箱。

## 已测事实

Chromium 双端与 Chromium/Firefox 混合双端连续 360 个真实帧一致；实际左右移动分别超过 50px、弹药消耗、投射物和补给箱出现；第 120 帧隐藏、第 200 帧恢复后仍一致。混合双端又连续运行到第 749 帧，正常移动耗尽原作生命，双方同时得到平局。

真实大厅 Chromium 双端测试也已通过：建房/加入、关卡提议确认、320 个实时帧、隐藏/恢复、断线冻结与续接、刷新后的原种子重放、故意失步停止，以及 P1 正常移动耗尽生命后 P2 获胜、可见结算及双方投票重开。

结算兼容复核沿用上述实测证据：独立 `__netplayDriver` 只在首次双方角色就绪时建立帧起点，之后不再依赖角色存在；`netplayState` 也只要求引擎已 hook，双方角色移除后仍返回快照。`netplayStatus` 检查原作 winner，或 activeplayers 为空且 wintimer≥30 时给出平局。已实际覆盖单方淘汰后的 P2 胜利，以及混合浏览器双方移除后的第 749 帧平局，没有以继续等待角色重建的方式卡帧。未为此复核重新扩张测试范围。

这些结果不等于全部 10 个竞技场与全部武器都已完成实战验收。大厅测试输出另见 `local/evidence/chaos-faction-room-checks.json`。早期隔离验收使用仅含此游戏的临时manifest；后续v4已完成正式大厅/真实公网混合浏览器集成，记录见 [v4验收](../../builds/verification/retro-20261210-v4.json)。不能把原临时环境的措辞继续当成当前未集成阻塞。
