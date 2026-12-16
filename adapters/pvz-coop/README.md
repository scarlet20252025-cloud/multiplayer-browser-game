# pvz-coop：植物大战僵尸网页合作（原版素材 + 主机权威快照）

本适配器把江南游戏“植物大战僵尸 JavaScript 开源版本”的 studyzy 分支（纯 JS + DOM，含改版植物/关卡，约 1 万行 JS、
66 MB 图片、7 MB 音频；长江开源协议，仅非营利）接入肥鱼乐园统一大厅。它**不是**原作 Flash/WASM 移植，也不含融合版
（Unity）内容；是路线 B 的可运行实现：在网页重制底座上复刻融合版联机 mod 的合作语义。

## 架构

- `runtime: pvz-coop`，固定 2 席。0 号席进入 `host.html`，在浏览器里运行原版游戏作为唯一权威模拟；1 号席进入
  `guest.html`，不跑游戏循环，只渲染主机结构化的 10 Hz 快照并发送操作意图。
- 房间/准备流程走大厅既有协议：提议关卡 → 对方确认 → 大厅发席位票据（token 在 URL fragment）→ 两页各自连接
  同源 `/pvz-coop?token=...` WebSocket。`server/pvz-match.mjs` 只做两席之间的有界 JSON 转发 + 限速（120/60 秒），
  校验不了游戏内事实（主机浏览器是唯一权威）。
- 这与 `docs/NETPLAY_DIRECTION.md` 的“单实例权威 + 结构化状态显示”路线同源，而不是 SWF 帧锁步；适合朋友合作，
  不适合竞技排名（主机可作弊，客户端也无法独立验证）。

## 文件

| 路径 | 作用 |
| --- | --- |
| `protocol.mjs` | `PVZ_RUNTIME`/`PVZ_SOCKET` 常量 |
| `web/index.html` | 按 `seat` 分派到 host/guest 页面 |
| `web/guest.html`、`web/netplay/guest.js`、`guest.css` | 队友页：快照渲染 + 选卡/准备/种植/铲除/收阳光/光标/悬停 |
| `web/netplay/host.js` | 注入到原版游戏页的桥：快照、校验队友意图、席位 UI、光标/悬停幽灵 |
| `web/levels.json` | 大厅可选关卡（3/8/9/12/13/14/16/18，均无开场 Dave 阻塞教学、可手动选卡） |
| `../../scripts/provision-pvz-coop.mjs` | 组装私有包到 `local/private-games/pvz-coop`（不入库） |

## 通信协议（JSON，同源 WebSocket）

- 服务端 → 两席：`welcome`（seat/names/level）、`presence`（host/guest 在线与昵称）、`ended`、`pong`。
- 房主 → 队友：`state`（阶段、关卡、阳光、卡池/双方选卡/准备、双方卡组与冷却、植物/僵尸/太阳/割草机/子弹、波次、网格坐标、
  背景）、`cursor`（c/r/seq）、`hover`（植物/行列/可否种）、`notice`。
- 队友 → 房主：`select`（植物 EName）、`ready`、`plant`（植物/行/列）、`shovel`（行/列）、`sun`（id）、`cursor`、`hover`。
- 选卡互斥：房主选中的卡队友不能选（反之亦然）；双方各自最多 10 张、各自冷却（队友卡组在主机侧按原版 `coolTime`
  记 `readyAt`；初始冷却沿用 `BeginCool`：30 s→20 s，其它非 7.5 s→35 s）。
- 光标共享：列+行坐标、变号才发、50 ms 节流、1 s 心跳、3 s 超时（与融合版 mod `PeerCursor` 语义一致）；悬停幽灵对应
  mod 的 `hover` 消息（对方持卡悬停的植物预览，绿=可种，红=不可种）。
- 队友刷新页面用同一 URL fragment token 重连并立即恢复快照与席位；房主刷新会重开本关（主机是权威，没有服务器状态可恢复）。
- 队友点「返回大厅」或房主点「返回大厅」发送 `leave`，两席收到 `ended`，大厅 session 结束。两席都断开 60 s 后 match 也结束。

## 已知缺口

- 子弹镜像依赖 DOM `BulletEle` 可见性，原型验证里出现过未观测到的情况，未做专项测试；僵尸不区分啃食/掉头等状态；无音频同步。
- 房主刷新 = 从本关开头重来；没有“下一关”投票/重开投票 UI（大厅 `restartVote`/`returnVote` 能力已声明但游戏内暂未实现）。
- 大厅关卡卡片显示 `1-3/2-2` 等标签；实际用到的 `levels.json` 标题供大厅扩展使用。
- 游戏素材授权（EA/PopCap 角色美术 + 江南开源协议非商业）不允许未经确认的公开分发；部署前需由项目 owner 决定访问范围。

## 构建与验证

```powershell
node scripts/provision-pvz-coop.mjs            # 源 local/pvz-coop/game -> local/private-games/pvz-coop
node scripts/verify-pvz-coop-room.mjs          # 真浏览器双端走统一大厅（默认端口 19623/19624）
node experiments/pvz-coop/verify.mjs --shots   # 原型级独立服务器测试（17 项）
```

`verify-pvz-coop-room.mjs` 覆盖：大厅建房/加入 → 选关确认 → host.html/guest.html → 关卡 12 加载与选卡互斥 → 准备门槛 →
双向悬停幽灵 → 队友/房主各自种植并镜像 → 共享阳光收集 → 双向光标 → 铲除 → 队友刷新恢复 → 返回大厅结束对局。
