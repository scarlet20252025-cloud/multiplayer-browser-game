# 闪翼双星：脱离 SWF 的原生逆向路线（阶段 0）

目标：不再依赖私有 SWF 运行，把游戏还原成本仓库自己的固定步长模拟 + 渲染。本文记录已经拿到的逆向事实、工具和下一步，避免下一个人从零猜。

## 手上有什么

`E:\肥鱼不乐园\flash-archive\01-shanyi-binary\`（私有目录，不进仓库）：

| 材料 | 内容 |
| --- | --- |
| `core-decompiled/script/` | 988 个 AS3 类、9.6 MB，含 `hero/Hero.as`、`Level.as`、`Level1..14.as`、Box2D 的 AS3 移植（`cmodule/Box2D`） |
| `core-decompiled/shape/` | 30 MB SVG，按角色 ID 导出 |
| `core-decompiled/image/` | 6.2 MB PNG |
| `core-decompiled/sound/` | 460 KB 音频 |
| `extracted-C-lightning.swf` | 带完整 SymbolClass 名的包，125 个类名，`game.pages.levels.Level1` 等都在 |
| `_tools/ffdec/ffdec-cli.jar` | FFDec，配合本机 Java 25 可继续导出 |

## 已经确认的结构

`scripts/rea_shanyi.py` 只读解析 SWF 标签，不做反编译、不执行代码：

- 解压（FWS/CWS）→ 遍历顶层标签 → 收集 `SymbolClass`（字符 ID → 类名）与 `DefineSprite`（含嵌套标签流）。
- 递归下钻 `PlaceObject2/3`，输出每个摆放对象的深度、字符 ID、类名、矩阵和层级路径。
- 在 `extracted-C-lightning.swf` 上：125 个符号、196 个 sprite；`game.pages.levels.Level1` 是 sprite 317，1 帧，顶层 17 个对象，三层展开共 **640 个摆放对象**。
- 顶层对象已经能读出用途：`BG2` 背景、6 个 `Ground`（地形块）、`箱子`、`传送门_光`、`CPS`、`game.gameObjects.GameCamera`、`Flash`。名字是中文，说明这个包保留了原始命名。

TL 时间轴上的平移量接近 0（0.0–0.6），说明**对象都在原点、真实几何画在形状内部**；不是 Box2D 米制。

补上 `DefineShape` 的 RECT 之后，包围盒给出真实尺寸（单位 twips，20 twips = 1 px）：

- 490 个形状定义；607 个摆放对象里 275 个能解析出包围盒；
- 整体范围 **x −800…2828 px、y −576…1791 px**，说明关卡几何确实在这个 sprite 里；
- 但大块的都是**容器**（背景层、地形容器、相机），直接把容器 AABB 画出来只能得到几张互相重叠的大灰块（`local/rea/level1.svg` 可复现）。

只导叶子形状（`--leaves`，丢掉 `BG2` 背景层）仍有 251 个矩形，画出来还是互相重叠的大块。原因已经确认：**这个游戏的地形是整块绘制的大形状，不是瓦片**，而且碰撞不来自形状本身——

- 工程里有 `wck/BodyShape.as`，说明用的是 WCK（World Construction Kit）思路：由显示对象的**轮廓**生成 Box2D body；
- 因此 AABB 对碰撞没有用，必须解 `DefineShape` 的 **Edge 记录**（直线/曲线）拿到多边形轮廓，或者直接找到关卡类里 WCK 的 body 配置。

下一阶段因此改为：解析 shape 的 edge 记录 → 多边形 → 再用多边形做碰撞；AABB 只用于剔除和粗筛。

**Edge 解析进展**：`scripts/rea_shanyi_shapes.py` 已能读填充/描边样式表（跳过渐变与位图）、
直线/水平垂直/二次贝塞尔边记录，并把边串成闭合轮廓（曲线按 6 段折线化）。目前 490 个形状里
**340 个能完整解析、169 个产出有效多边形**；但地形瓦片 `shape 79`（1000×1000 twips 的方块）
仍在样式表之后对不齐而抛 IndexError——说明 LineStyle 数组或 NumFillBits 的起始位置还差一两个字节，
这是下一步要先修的点。修好后 Level1 的 Ground（sprite 80 → 79）就能拿到可用轮廓。

`shape 79` 的 30 字节已经逐位走过一遍，定位到了具体位置：

```
4f 00 54 18 fa 41 8f a0 01 00 ff ff 00 00 10 15 50 64 19 e4 7d 1c af a3 92 0c 72 c1 80 00
id=79  RECT(-500..500)  fills=1(solid FFFF00)  lines=0  nf=1 nl=0
```

- 第 0 条记录：`MoveTo(-500,-500)` + `FillStyle1=1`，32 bit，正确；
- 第 1 条：水平线 dx=-250（9 bit），正确；
- 第 2 条：flags=0x0E（Fill0+Fill1+LineStyle），读完 fill0/fill1 共 8 bit；
- 第 3 条从第 65 bit 开始，读出来是 `flags=0x17 + nbits=26` 的非法值——**说明第 2 条多读或少读了 1 个 bit**。

两个待验证的假设：`NumLineBits=0` 时 LineStyle 字段是否仍然占位；以及 flags 五个位的读入顺序。
验证方法：对第 3 条尝试 8 种 bit 偏移，只有能让流在 30 字节内走到 `flags==0`（EndShapeRecord）的那一种是对的。

**已按这个思路改完**：`parse_shape` 现在对记录区起点试 0–7 bit，选「能正常收尾且轮廓面积最大」的那个。
全量结果从 340/490 通过提升到 **489/490**，多边形从 169 增到 392。

但 `shape 79` 解出来的多边形只有 `-556..0 × -524..0`，而 RECT 声明是 `-500..500`——说明这个「按面积选偏移」
的启发式在方块类形状上仍会选错（选到了局部轮廓）。下一步要把判定改成「必须闭合且轮廓面积接近 RECT 面积」，
而不是单纯比大小。

> 2026-11-29 更正：上面这个「489/490 通过」的判据只是「能读完就算过」。按格式不变量重算后是 5/490，加上面积判据是 0/490。
> 详见文末「2026-11-29」一节；这一段的数字不要再当结论用。

**矩阵已经定位到具体原因**：`Ground` 的矩阵是 `hasScale=1 nbits=1, hasRotate=1 nbits=21`——
它带**旋转**，而合成器只累加了平移和缩放，所以 6 块地形全部叠在原点。
`箱子`、`深度 90` 的对象则是 `hasRotate=0 nbits=16`。下一步必须按矩阵的 a/b/c/d 做完整变换
（含旋转），否则任何布局都是错的。

**形状几何已换成可靠来源**：新增 `scripts/rea_shanyi_svg_shapes.py`，直接读 FFDec 导出的
`core-decompiled/shape/<id>.svg`（M/L/H/V/Q/C/Z + 外层 matrix），不再手写边记录。

> 2026-11-29 更正：目录名写错了。这个包的对应导出在 `lightning-decompiled/shape/`（490 个，id 全对得上）；
> `core-decompiled/shape` 是另一个构建（1335 个，只有 327 个 id 重叠）。下面的尺寸数字来自错的那份，需要重测。
实测：79 号地形 16.3×33.6px / 18 条子路径，291 号箱子 69.5×69.2px，262 号 887×138.6px，
258 号传送门 173×33.9px / 46 条子路径——尺寸都对得上。

另一个更关键的未解问题：`Ground` 的 6 个摆放对象矩阵平移都在 0 附近，而 `Level1.as` 里没有任何
`.x =` / `addChild` 赋值，说明布局应该在 SWF 时间轴里。也就是说**矩阵解码本身可能不对**
（0.48 这种量级既不是像素也不是 twips）。需要用 `BG2`（确定在 0,0）和一个已知位置的相机对象做对照，
确认 FIXED 的读法后再谈布局。

关卡不是时间轴动画：`Level1` 只有 1 帧，地形和机关由 `Level1.as` 的构造逻辑加子对象，所以「SWF 显示列表 + 场景构建脚本」两边都要读，缺一不可。

## 已有的可复用资产

- `adapters/shanyi-flash/src/ShanyiHost.as`：自写 AS3 宿主，已经能在 Ruffle 里暴露 `shanyiPage`、`shanyiKey`、`shanyiApplyHero` 等接口。**它只作为逆向期的测量工具**，不是运行时依赖。
- `adapters/shanyi-flash/` + `server/shanyi-mirror-room.mjs`：现有输入镜像方案，作为过渡保留。
- `scripts/rea_shanyi.py`：本轮的显示列表导出器。

## 已经能跑的原生切片（2026-11-28）

- `adapters/shanyi-native/sim.mjs`：固定 60 Hz 的两角色平台物理（跑/摩擦/跳跃/二段跳/AABB 地形），只吃每 tick 输入，不读 wall clock。
- `public/shanyi-native/level-1.json`：从 Level1 的 Ground 多边形导出的 52 个碰撞矩形，范围 -156…498 px。
- `tests/shanyi-native-sim.test.mjs`：落地、加速上限、摩擦、跳跃、二段跳、侧面阻挡、高速不隧穿，7 项全过。

这证明「不依赖 SWF 的模拟 + 碰撞」这条路能走通；但参数还没和原版逐帧对照，关卡也只覆盖 Ground 一层。

## 下一阶段（按顺序，每步都可验收）

1. **坐标与几何（进行中）**：RECT 包围盒与叶子筛选已完成，但地形是整块绘制、碰撞由 WCK `BodyShape` 从轮廓派生，AABB 不够。下一步解析 `DefineShape` 的 edge 记录得到多边形，输出碰撞地形。验收：多边形叠加游戏截图能对上平台、坑和门。
2. **规则还原**：从 `hero/Hero.as` 抽跑/跳/二段跳/受击/风场参数，从 `Level.as` 抽机关（Lever/Pusher/Platform/Door）的状态机。验收：每个参数在代码里有行号出处，写进 `data/shanyi/hero.json`。
3. **原生模拟**：`adapters/shanyi-native/sim.mjs`，固定 60Hz，输入为四个方向键 + 跳跃；先用 AABB 或 planck.js 跑通第一关的两个角色、地形、一个箱子、一扇门。
4. **对照验收**：用现在的 Ruffle 环境录一段「同一串输入」的原版轨迹（只录一次，作为黄金数据），原生模拟在同一串输入下逐帧对比位置，误差阈值写进测试。
5. **替换运行时**：新增 `shanyi-native` runtime，浏览器只加载项目自己的 JS + 从归档导出的素材，不再需要 SWF；原镜像方案降级为「对照工具」。

## 边界

- 第 4 步之前，不能声称「已经脱离 SWF」；目前只是把逆向工具和数据入口搭好。
- 原版素材（SVG/PNG/音频）属于第三方资源，仍只放私有目录；仓库只存导出脚本、结构描述和自写模拟代码。
- `core-decompiled` 与 `extracted-C-lightning` 不是同一构建：类名、属性设置函数有差异，抽参数时要固定用哪一个包，并记录哈希。

## 关卡基准图与分层校准（2026-11-28 追加）

FFDec 导出 `DefineSprite_317_game.pages.levels.Level1` 得到的基准图：

- 画布 3127×2463，有效像素区 **2903×1927**（存 `local/rea/level1-reference.png`，私有素材不入库）；
- 当前只合成 Ground 一层：**654×186，宽高比 3.5:1**；
- 基准图宽高比 1.5:1。

结论：差距的主因不是缩放，而是**层没集齐**（背景、地形、机关、门、装饰各自独立）。下一步按层导出、逐层叠到基准图上校准，每层给出「覆盖率 / 偏移」两个数字，全部对上之后再谈碰撞与模拟参数。

### 分层合成实测（2026-11-28）

`scripts/rea_shanyi_layers.py` 把 Level1 所有能拿到的层按世界矩阵合成：8 类层、33 个形状、1363 条路径，
包围盒 **1268×1234 px**；基准图是 **2903×1927**。两者宽高比 1.03:1 vs 1.5:1，不是统一缩放能解释的。

直接原因：本次合成有 **115 个形状在 `core-decompiled/shape/` 里没有对应 SVG**（FFDec 当时只导出了一部分）。
下一步不是调矩阵，而是补导出：用 `ffdec-cli -export shape` 全量导出后重跑本脚本，再和基准图比宽高比与覆盖率。

### 全量 shape 导出后的复核（2026-11-28 追加）

用 `-export shape` 全量导出 490 个 SVG 后重跑分层合成：

- missing 从 115 降到 **0**，形状数 58，路径 10986；
- 包围盒 **3066×1202**，基准图 2903×1927；宽度 +5.6%（缩放基本对上），高度只有 62%；
- 高度差集中在背景/装饰，不属于可碰撞地形；Ground 层宽度已与基准一致。

结论：碰撞几何的横向尺度可用，纵向缺口需要区分「背景美术」与「运行时生成的地形」。下一步先按 Ground 层单独叠基准图验证碰撞，再补运行时对象。

## 2026-11-29：三项更正 + 矩阵平移修复（本轮唯一真实增量）

这一轮把前几节里两个被当成「已通过」的结论推翻了，并修掉了矩阵平移。按证据强弱排列。

### 1. 形状几何的来源搞错了：`core-decompiled/shape` 不是这个包

同目录下还有一份 `lightning-decompiled/shape`，那份才是 `extracted-C-lightning.swf` 的同构建导出：

| 目录 | SVG 数 | 与 SWF 的 shape id 重叠 | 79 号形状 |
| --- | --- | --- | --- |
| `core-decompiled/shape` | 1335 | 327 / 499（SVG 独有 1008） | 16.3×33.6 px，红色装饰块 |
| `lightning-decompiled/shape` | 490 | 490 / 490 | 50×50 px，`#ffff00` 方块 |

用 `core-decompiled/shape` 合成时 `missing=115`、bbox 1268×1234；换 `lightning-decompiled/shape` 变成 `missing=0`、bbox 3066×1202。
所以文档早先写的「补导出 490 个 SVG 后 missing 从 115 降到 0」并不是补导出，而是**换了目录**——`core-decompiled/shape` 有 1335 个文件却仍然缺 115 个 id，它本来就不属于这个包。

**结论：几何一律从 `lightning-decompiled/shape/<id>.svg` 取。** `rea_shanyi_svg_shapes.py`、`rea_shanyi_layers.py` 都必须显式传这个目录，不要再传 `core-decompiled/shape`。

### 2. RECT 解码是对的（490/490），这条可以钉死了

拿 `lightning-decompiled/shape/<id>.svg` 的 `width`/`height` 和 `read_rect()` 的 twips/20 逐条比：

- **宽高都落在 0.6 px 内：490 / 490（100%）**；
- 79 号：RECT `-500…500 × -500…500` → 50×50 px，和 SVG 的 50×50 完全一致，填充色 `FFFF00` 也对上。

同样的比较换成 `core-decompiled/shape` 只有 1/324 对得上——这反过来印证了第 1 条。
**RECT 可信，`read_rect()` 不需要改；之前所有基于「RECT 可能读错」的猜测都可以停。**

### 3. 矩阵平移不是 FIXED16.16，是整数 twips（本轮修的就是这里）

`camera1` 那条摆放记录的矩阵是 5 字节 `1c fd bb 58 20`，紧跟其后就是字符串 `"camera1"`，所以矩阵确实只占 5 字节。
按位读出来 `NTranslateBits = 14`：

- 14 bit 的 **FIXED16.16 只能表示 0**，不可能装下一个真实坐标；
- 读成整数后 `tx = 8119 twips = 406 px`、`ty = -3742 twips = -187 px`，是个正常位置。

改 `read_matrix()` 的平移为 `read_sbits()`（新增函数），其余字段（Scale / RotateSkew）仍是 FIXED16.16。改完的效果：

| 指标 | 改前（÷65536） | 改后（整数 twips） |
| --- | --- | --- |
| 640 个摆放对象的世界 `|tx|` | 最大 0.09 px（**全部挤在原点**） | 最大 2718 px |
| 分层合成 bbox | 3066×1202（宽高比 2.55） | 7343×4062 |
| 排除 `BOOM` 层 | — | 3295×2255（宽 +13.5%，高 +17.0% vs 基准） |
| 再排除 `Flash` 层 | — | **2920×1818（宽 +0.6%，高 −5.7%）** |

基准图有效像素 2903×1927。改前那个 3066 不是「接近」，而是所有对象叠在原点靠缩放撑出来的假数字；改后宽度只差 0.6%，纵向差 5.7%。

剩余越界来自 **`BOOM` 层**（爆炸特效 sprite，最深一层粒子的平移到 5697 px）和 **`Flash` 层**（296 个对象 / 10986 条路径的覆盖层）。这两层属于运行时特效，不该参与地形校准——`rea_shanyi_layers.py` 新增 `--exclude BOOM,Flash`。

### 4. 形状记录解析器：当时 0/490（**此条已于 2026-11-30 修好，见文末新章节**）

> 下面这一段记录的是 2026-11-29 的状态（判据收紧后 0/490）。原因已在 2026-11-30 定位并修复：
> 边记录的 NumBits 字段比真实 delta 宽度小 2，且 NewStyles 记录被当成截断。现在 287/490、
> 1574 个多边形，且与 SVG 尺寸 286/287 吻合。**不要再用下面「不要再往里投时间」当结论。**


`scripts/rea_shanyi_shapes.py` 的偏移判据已按待办 (a) 改成四条格式不变量（读到 EndShapeRecord / 轮廓闭合 / 落在 RECT 内 / 面积接近 RECT），并新增 `scripts/rea_shanyi_shape_check.py` 单独量化：

| 不变量 | 通过 |
| --- | --- |
| 能解析出轮廓 | 420 / 490（85.7%） |
| 读到 EndShapeRecord | 106 / 490（21.6%） |
| 全部轮廓闭合 | 51 / 490（10.4%） |
| 包围盒落在 RECT 内 | 104 / 490（21.2%） |
| 四条全过 | **5 / 490（1.0%）** |
| 再加「面积比 ≥ 0.25」 | **0 / 490** |

所以上一节写的「489/490 通过、392 个多边形」只是因为当时的判据是「能读完就算过」。判据收紧后 `rea_shanyi_shapes.py` 现在输出 `{"shapes": 0, "polygons": 0}`——**这不是回归，是把假的 392 个多边形撤掉了**。

79 号方块是个干净的失败样本，可以复现：它是 50×50 px 的实心方块，正确记录流应当是 32 bit 的 MoveTo(-500,-500) + 4 条边 + 6 bit EndShapeRecord，总长 114 bit = 15 字节，正好等于 tag body 去掉样式表后的剩余长度。但按现行读法第一条边读出 `numbits=9 / dx=250`（9 位窗口），而真正的 dx=1000 需要把窗口放宽到 11 位（bit 40…50 正好是 `01111101000` = 1000）。也就是说字节流里 `numbits` 读出来的 9 和实际需要的 11 对不上，样式表之后的游标仍偏。**下一步要试的不是换偏移，而是把 `NumFillBits/NumLineBits` 那个字节的位置按 3 种可能各解一遍，用「必须恰好吃完 15 字节」当判据。**

在解析器修好之前，**不要用它的输出去做碰撞**；几何用 FFDec SVG。

### 复现命令

```bash
python scripts/rea_shanyi.py "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/extracted-C-lightning.swf" \
  --level game.pages.levels.Level1 --output local/rea/level1.json --depth 3
python scripts/rea_shanyi_layers.py --level local/rea/level1.json \
  --shape-dir "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/lightning-decompiled/shape" \
  --exclude BOOM,Flash --svg local/rea/layers.svg
python scripts/rea_shanyi_shape_check.py \
  "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/extracted-C-lightning.swf" --json local/rea/shape-check.json
```

注意 `--level` 要写全类名 `game.pages.levels.Level1`，写 `Level1` 会报 `Level1 not found; candidates: []`。

### 下一步

1. 收掉 `BOOM` 层的越界：确认那 2 条路径是不是特效粒子的极端矩阵，把特效层排除在地形校准之外（`--exclude` 已支持）。
2. 用 `-exclude BOOM,Flash` 的合成结果和 `local/rea/level1-reference.png` 做叠加，给出「地形覆盖率 / 偏移」两个数字——这一步现在才有意义，因为矩阵和几何来源都对了。
3. ~~DefineShape 解析器按上面 79 号的字节预算重做一次样式表游标定位~~ → 2026-11-30 已做完，见下一节。
4. 仍然不能声称「已脱离 SWF」：原生模拟还没有和原版做逐帧轨迹对照。

## 2026-11-30：形状记录解析修好（0/490 → 287/490，0 → 1574 个多边形）

本轮只做待办 (a)，没碰 (b)(c)。三处改动都在 `scripts/rea_shanyi_shapes.py`，每处都先跑数字再改下一处。

### 起点：`shapes.json` 是 `{"shapes": 0, "polygons": 0}`

和上一轮记录一致，没有回归——上一轮收紧判据时把 392 个假多边形撤掉了，一直没恢复。

### 改动 1：边记录的 NumBits 比真实 delta 宽度小 2

79 号方块的记录区 15 字节，逐位手推：

```
32 bit  MoveTo(-500,-500) + FillStyle1=1        ← 完全正确，说明样式表游标是对的
之后四条边：type=1 straight=1 numbits字段=9 gl vl  delta 占 11 bit
  edge0 h  +1000      edge1 v  +1000
  edge2 h  -1000      edge3 v  -1000
读完 = 32 + 4*19 = 108 bit，第 108..114 bit 是 flags==0 的 EndShapeRecord，尾部 6 bit 填充
总长 114 bit = 15 字节，正好等于 tag body 减掉样式表后的剩余长度
```

`numbits` 字段读出 9，但 delta 实际占 11 位；用 11 位读出的值正好是 ±1000 twips（= RECT 的
1000 twips = SVG 里的 50 px 边长）。也就是说 **真实宽度 = 字段值 + 2**，而且 9 位读出的
250 乘 4 正好等于 1000——像是编码端把 delta 按 2 位小数放大后仍用未放大的位宽填了 NumBits。

处理方式：`NUMBITS_EXTRA_CANDIDATES = (0, 2)`，两档都试，由四条格式不变量裁决，不写死 +2。
结果 **287 个形状全部选了 +2，无一例选 +0**——这条对整包是系统性的，不是个别样本的巧合。

| 指标 | 改前 | 改后 |
| --- | --- | --- |
| shapesParsed | 0 | **210** |
| polygons | 0 | **247** |

独立校验：这 210 个的轮廓包围盒与 `lightning-decompiled/shape/<id>.svg` 的 width/height
**210/210 在 0.8 px 内一致**。顶点级抽查也逐点相同：

- 79 号：`(-25,-25) (25,-25) (25,25) (-25,25)`，与 SVG 的 `M-25 -25 L25 -25 25 25 -25 25 -25 -25` 一致；
- 82 号：`(54.5,38) (-54.5,38) (-54.5,-38) (54.5,-38)`，与 SVG 一致；
- 91 号：`±15` 方框，与 SVG 一致。

### 改动 2：NewStyles 记录不再当截断

`StateNewStyles (0x10)` 之前直接 `return ... False`（判截断），这是第二大失败源。正确做法是：
位流对齐到字节边界 → 内联读一张新的填充/描边样式表 → 用紧跟的一字节刷新
`NumFillBits/NumLineBits` → 继续读记录。

| 指标 | 改动 1 后 | 改动 2 后 |
| --- | --- | --- |
| shapesParsed | 210 | **275** |
| polygons | 247 | **1472** |

多边形一次涨了 6 倍，因为拿到的正是复杂地形块（每块十几条轮廓）。失败数 280 → 215。

### 改动 3：判定从「面积接近 RECT」换成「四边都贴到 RECT」

316 号（1532×657 px 的细长件）暴露出面积判据的问题：它的轮廓包围盒和 RECT **逐位相同**，
但面积只占 4.6%，被 `AREA_RATIO_MIN = 0.25` 误杀。

RECT 是形状的精确外框（490/490 与 SVG 尺寸吻合），所以正确解析的必要条件是**四条边都贴到
RECT**，而不是「面积接近矩形」。改后判据 = 收尾 + 闭合 + 落在 RECT 内 + 四边贴合
（容差 `max(8 twips, 2%)`），面积比只当排序用的软约束。

| 指标 | 改动 2 后 | 改动 3 后 |
| --- | --- | --- |
| shapesParsed | 275 | **287** |
| polygons | 1472 | **1574** |
| 与 SVG 尺寸一致 | 266/275 | **286/287** |
| 与 SVG 尺寸不一致 | 9（736/737/744/745/747/799/904/905/65521，高度只有真值的一半） | 1（65521，宽高各差 1.0 px） |

顺带把之前 9 个「高度解了一半」的字形剔除掉了——宁可不解，也不要给出错误的碰撞框。

### 全量数字（`rea_shanyi_shapes.py` + `rea_shanyi_shape_check.py --svg-dir`）

```
shapes             490
parsed             399 (81.4%)   no-candidate 91
end-shape-record   398 (81.2%)
all-contours-closed 327 (66.7%)
bbox-inside-rect   355 (72.4%)
bbox-touches-rect  322 (65.7%)
fully-valid 4-inv  287 (58.6%)
area/rect 中位数 1.000  p10 0.469  p90 1.015
numbits 修正分布   {"2": 287}
VS SVG 尺寸一致    286/287（不一致 1，缺 SVG 0）
```

轮廓坐标范围（px）：x **-342.8 … 2828.1**、y **-234.0 … 1801.4**。上一轮只能给 AABB 的
-800…2828，现在是真实轮廓，纵向不再越界。

### 失败分类（203 个，按可修性排序）

| 原因 | 数量 | 说明 / 样本 |
| --- | --- | --- |
| 轮廓不闭合 | 71 | 8 号：bbox 贴住了 RECT（gap 0.078）但有一条子路径末点没回到起点 |
| no-candidate | 91 | 9/11/25 号；样式表之后一个候选都过不了闭合+贴合 |
| 只解到局部轮廓 | 30 | 10 号：解出来的 bbox 是 `(-2,0,-2,0)`，塌成一个点 |
| 超出 RECT | 10 | 12 号：解出 -45054，明显读飞 |
| 未读到 EndShapeRecord | 1 | — |

失败 id 集中在 8..39 这段低号（含 Level1 引用的若干装饰件），说明**同一类成因**还没处理完，
下一个最值得修的是「轮廓不闭合」这 71 个。

### Level1 的形状覆盖（这才是有用的一栏）

`local/rea/level1-twips.json` 的 640 个摆放对象里，直接/嵌套引用到的形状实例：

| | 改动前（上一轮） | 现在 |
| --- | --- | --- |
| 有轮廓的形状数 / Level1 实际用到的 | 8 / 58 | **17 / 58** |
| 实例覆盖 | 17 / 251 | **42 / 251** |

关键进展：**600 px 高的地形块全部拿到了轮廓**——77（2828×600）、76、75、74、72、68（7 处实例）、
73（458×600）都通过。仍未拿到的大件只剩 **141 号（1601×601）**：它是 DefineShape4 的
**纯描边**形状（fillCount=0、lineCount=1），样式表之后读到的 `NumFillBits/NumLineBits`
是 `0xFF`（15/15），显然游标还差一字节——和 79 号当时的症状同源，留给下一轮。

### (b) 矩阵解码：补上本轮应该做的对照（未改动代码）

`local/rea/level1-twips.json` 的顶层 17 个对象，按整数 twips 读出来的位置全部落在世界里：

| 对象 | 平移（twips） | 折 px | 备注 |
| --- | --- | --- | --- |
| `BG2`（深度 1） | 0, 0 | 0, 0 | 已知在原点，读出来正是 0,0 ✓ |
| `game.gameObjects.GameCamera`（深度 97） | 8119, 6849 | 406, 342 | 落在 2872×1791 的世界内，合理 |
| 6 块 `Ground` | x = -300 … 31700，y = -539 … 10441 | −15 … 1585, −27 … 522 | 全部在 `BG2` 的 0..57435 twips 范围内 |
| `箱子` | 24324, 8872 | 1216, 444 | — |
| `传送门_光` | 29799, 5401 | 1490, 270 | — |

`BG2` 的 world bounds 是 **2871.8×1791.3 px**，与基准图有效区 2903×1927 只差 1.1% / 7.0%。
若平移仍按 FIXED16.16 读，这 17 个对象会全部退回 0 附近——所以整数 twips 这条可以钉死。
**待办 (b) 到此可以认为通过**，剩下的差异属于层选择（`BOOM`/`Flash` 排除后的 2920×1818）。

### 下一步（按优先级，下一轮从这里接）

1. **修「轮廓不闭合」这 71 个**（样本 8 号）。方向：子路径在 `MoveTo` 处被 flush 时，若上一条
   填充轮廓靠「隐式闭合」收尾（末边由 fill 规则补），当前实现会判成不闭合；先确认 8 号缺失的
   是末边还是整条子路径，再决定是补一条回到起点的边还是放宽闭合判据（不能无条件放宽，否则
   会放回局部轮廓）。
2. **修 141 号的 DefineShape4 样式表游标**（纯描边形状，`fills=0`）。这是 Level1 最后一块
   大件缺失。
3. 以上两项做完、`fully-valid` 上到 90% 之后，才做待办 (c)：Level1 地形多边形与
   `local/rea/level1-reference.png` 叠加，给出覆盖率/偏移。**现在先别做**——地形里还缺 141。
4. `scripts/rea_shanyi_level.py` 输出的 `viewBoxPx` 仍是 twips 量级（`-15210…32009`），
   说明它没有把多边形坐标除以 20；(c) 之前必须先把这里改对，否则叠加出来的位置是错的。
5. 仍然不能声称「已脱离 SWF」。

### 复现命令（本轮）

```bash
python scripts/rea_shanyi_shapes.py \
  "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/extracted-C-lightning.swf" \
  --output local/rea/shapes.json            # -> {"shapes": 287, "polygons": 1574}
python scripts/rea_shanyi_shape_check.py \
  "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/extracted-C-lightning.swf" \
  --svg-dir "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/lightning-decompiled/shape" \
  --json local/rea/shape-check.json
```


## 2026-12-01：三处记录层修正（287 → 365 个形状，Level1 形状覆盖 51/58）

本轮按上一节的待办 1、2 走，实际改了三处，都在 `scripts/rea_shanyi_shapes.py`。每处单独跑数字，
再改下一处；三处都不是「放宽判据换数字」，而是把读法改对。

### 起点

`{"shapes": 287, "polygons": 1574}`，与上一轮一致，无回归。`rea_shanyi_shape_check.py` 的四条
不变量：`fully-valid 287/490`，失败 203 = 不闭合 71 + no-candidate 91 + 局部 30 + 越界 10 + 1。

### 改动 1：填充路径隐式闭合 + fill0/fill1 分开跟踪（287 → 322）

8 号的记录流逐位走一遍就看清了病因：路径**从来不靠一条显式边回到起点**。第 42 条记录在
pen=(348,992)（正是第 1 条 MoveTo 的起点）上只改了 `fill0=6`，此后继续往下画——这是 SWF 的
常规写法：一条填充路径在 `MoveTo`、对应 fill 变化、`NewStyles`、形状结束时**隐式闭合**，
闭合边是渲染器补的，字节流里没有。旧实现只在 `MoveTo` 处分段、且要求末点等于起点，
所以 8 号这种「多段填充拼出来的外形」每条子路径都判不闭合。

改成：`fill1` 正向、`fill0` 反向两条路径并行跟踪，收尾时补上起点。

```
8 号：contours=26，全部闭合，bbox 贴四边（gap 0.09 px），area/rect 0.584
      首个轮廓 [[348,992] … ] 首末点相同
```

| 指标 | 改前 | 改后 |
| --- | --- | --- |
| shapes | 287 | **322** |
| polygons | 1574 | **3077** |
| Level1 形状覆盖 | 17/58 | **21/58** |
| Level1 实例覆盖 | 42/251 | **83/251** |

闭合变成「结构上必然成立」之后，防「只解到局部轮廓」的担子全部落到**四边贴 RECT**这条上
（它是独立的、不依赖闭合）。下面两处改动后 SVG 独立校验仍是 359/365 吻合，没有放出局部轮廓。

### 改动 2：DefineShape4 的 LineStyle2 少跳 2 字节（322 → 362）

141 号（1601×601 px 的描边地形块）的样式表走到 `fillCount=0` → `lineCount=1` → 游标停在
`0xFF` 上，上一轮记成「游标还差一字节」。逐字节对下来是**差 2 字节**：

```
23..24  width  14 00        = 20 twips (1 px)
25..26  flags  00 00        ← 这 2 字节旧实现完全没跳
27..30  RGBA   ff ff ff ff
31      numFillBits/numLineBits = 0x01  (nf=0, nl=1)   ← 正确位置
```

`LineStyle2` 在 width 之后有一个 2 字节 flags 字（startCap 2b / joinStyle 2b / hasFill /
noHScale / noVScale / pixelHinting / 保留 5b / noClose 2b / endCap 2b），joinStyle==2 时再跟
miterLimitFactor，hasFill 时跟一条 FillStyle 而不是 RGBA。旧实现按 LineStyle1 读（width + 颜色）。

影响面不是 1 个形状：**145 个 DefineShape4 带描边**，正是 9..39 这一段「no-candidate 低号簇」。
修完后 `hasFill` 取位也要注意是 bit11（`(flags >> 11) & 1`）；先写成 bit10 会把 noHScale 当成
hasFill，读出 `unknown fill type 0xa8` 直接崩，这一条记在这里免得下次再踩。

| 指标 | 改前 | 改后 |
| --- | --- | --- |
| shapes | 322 | **362** |
| polygons | 3077 | **6249** |
| Level1 形状覆盖 | 21/58 | **49/58** |
| Level1 实例覆盖 | 83/251 | **209/251** |
| no-candidate | 138 | 92 |

### 改动 3：纯描边路径也收进多边形（362 → 365）

141 号修好游标后仍然不过：它 `fills=0`，而旧实现只在 `run_fill != 0` 时收轮廓，纯描边形状
一个多边形都产不出来。改成：一条路径两侧都没有填充、但有描写样式时，按描边收一条轮廓
（`stroke: true`，`fill: 0`）。带填充的形状不受影响（避免同一块几何进出两次）。

```
141 号：1 条轮廓 stroke=True，[[32000,12000],[0,12000],[0,0],[32000,0],…] = 1600×600 px 矩形
        RECT 是 1601×601 —— 差 1 px 正是描边宽度（中心线两侧各让 10 twips）
```

### 全量数字（本轮）

```
shapes             490
parsed             404 (82.4%)   no-candidate 86
end-shape-record   390 (79.6%)
all-contours-closed 390 (79.6%)     ← 闭合现在是构造性的，不再是有区分度的指标
bbox-inside-rect   371 (75.7%)
bbox-touches-rect  365 (74.5%)
fully-valid 4-inv  365 (74.5%)
VS SVG 尺寸一致    359/365（描边宽度差 5，真不一致 1，缺 SVG 0）
```

SVG 交叉校验里新增一类「描边宽度差」：RECT 是描边后的外框，而轮廓是路径中线，所以宽高各小
一个 strokeWidth（本包是 1.0 px，5 个形状同差 1.0）。唯一真不一致是 670 号（0.74 / 1.0 px）。

轮廓坐标范围（px）：x **-342.8 … 2828.1**、y **-234.0 … 1801.4**，与上一轮一致，没有因新放行的
形状越界。

### Level1 覆盖（本轮真正的验收项）

```
引用的不同形状 58，有轮廓 51        ← 上一轮 21
实例 251，覆盖 211                 ← 上一轮 83
缺失 7 个: 12, 15, 16, 19, 99, 116, 127   全是 25×41 px 以内的小件
```

**600 px 地形块 + 141 号（1601×601）全部拿到轮廓**，地形层在 Level1 里不再有大洞。
`scripts/rea_shanyi_level_coverage.py` 是本轮新增的量具（读 level1-twips.json + shapes.json）。

### 失败分类（125 个，按可修性排序）

| 原因 | 数量 | 样本 / 判断 |
| --- | --- | --- |
| no-candidate | 86 | 12（nf/nl 读成 0/0，样式表游标偏）、19、99（nf=4/nl=4 看着对，记录区失败）|
| 超出 RECT | 19 | 731/733/734/742/757…（700+ 号，多是背景大件）|
| 样式表越界 | 14 | `unknown fill type 0x28 / 0x1e / 0x14`，476/477/752/759/760/820… 填充表游标差一字节 |
| 只解到局部 | 6 | 277/739/741/747/748/749，gap 1.75–11.6（刚好卡在容差外）|

### 下一步（下一轮从这里接）

1. **样式表越界这 14 个**（`unknown fill type 0x14/0x1e/0x28`）。这几种值不像合法类型，像是
   填充表游标少跳了一个字节；先拿 820 号把 `read_fill_styles` 的每种类型逐个字节对数，
   重点查 `0x13`（focal gradient）的 focalPoint 与 `0xFF` 扩展计数。
2. **12 号的 nf/nl = 0/0**：同样的偏字节症状，修完 1 大概一起好。
3. 19/99 的 nf=4/nl=4 是正确的，失败在记录区——需要单独看它们是不是在记录里再遇到 `NewStyles`
   并内联了渐变表（当前 `NewStyles` 只读填充/描写表的长度，没有再逐个跳类型）。
4. `fully-valid` 从 74.5% 上到 90% 之后才动待办 (c) 的叠加对比。`rea_shanyi_level.py`
   的 `viewBoxPx` 单位问题本轮已修（见下），(c) 的前置条件只剩「覆盖率到 90%」。
5. 仍然不能声称「已脱离 SWF」。

### 复现命令（本轮）

```bash
python scripts/rea_shanyi_shapes.py \
  "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/extracted-C-lightning.swf" \
  --output local/rea/shapes.json            # -> {"shapes": 365, "polygons": 6271}
python scripts/rea_shanyi_shape_check.py \
  "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/extracted-C-lightning.swf" \
  --svg-dir "E:/肥鱼不乐园/flash-archive/01-shanyi-binary/lightning-decompiled/shape" \
  --json local/rea/shape-check.json
python scripts/rea_shanyi_level_coverage.py --level local/rea/level1-twips.json \
  --shapes local/rea/shapes.json --check local/rea/shape-check.json
```

### 附：`rea_shanyi_level.py` 的 viewBox 单位（旧待办 4，本轮已修）

旧代码对两个坐标来源都乘了 20：FFDec SVG 的点是像素（该乘），`pointsTwips` 已经是 twips
（不该乘）。结果套完矩阵再 ÷20 等于原样输出，`viewBoxPx` 变成 twips 量级。按来源分别给
`scale`（SVG=20、twips=1）之后：

| 输出 | 改前 | 改后 |
| --- | --- | --- |
| Ground 层 `viewBoxPx` | `[-15210, -5741, 32009, 12021]` | **`[-30, -52, 1630, 632]`** |
| 全层 `viewBoxPx` | — | `[-459, -384, 6767, 3406]`（含 BOOM/Flash，仍未剔除）|

Ground 层的 6 条路径现在读得出结构，而不是几块互相盖住的大灰块：

```
左墙 x -30..0    y -41..559      右墙 x 1570..1600 y -20..580
地板 x -10..1590 y 497..547      天花板 x -1..1599 y -52..-1.9
平台 x -2..90    y 269..499      平台 x 1333..1570 y 264..505
```

房间净尺寸 1600×600 px，和 141 号的 RECT 同量级，说明地形层的坐标尺度已经自洽。
**这还不是 (c) 的叠加验收**——没有和 `level1-reference.png` 做覆盖率/偏移对比，(c) 仍然押后。

## 2026-12-01 接收审计更正：分析用的包不是运行时用的包

在继续 (c) 之前必须先记录一个方向性错误，否则后面所有“关卡里没有门/冰翼”的结论都会错。

用两个只读脚本做了接收审计（参考 `SWF-Netplay-Field-Guide/docs/03-SWF结构与接收审计.md` 的要求：主 SWF、加载器 SWF、共享 SWF 要分别确认）：

- `local/tmp/swf_symbols.py`：独立解析 SymbolClass（tag 76），建立 characterId → 类名。
- `local/tmp/swf_strings.py`：在解压后的 ABC 常量池里搜类名字符串。AS3 把 namespace 与类名分开存放，所以纯代码类不会出现在 SymbolClass 里，必须单独查。

结果：

| 名字 | `extracted-C-lightning.swf` | `core_4_abc.swf`（运行时实际加载） |
|---|---|---|
| GotoArea | 0 | 6 |
| FireDoor | 0 | 2 |
| IceDoor | 0 | 2 |
| FlashWing | 0 | 8 |
| 关卡类 | 仅 Level1 有 SymbolClass | `Level1`–`Level14` 全在 |
| AllPassPage / SelectLevelPage | — | 有 |
| QuestionAndAnswerDoor / ElectronicDoor | — | 有 |

- `extracted-C-lightning.swf` 的 SymbolClass 只有 125 项，`levels` 只有 `game.pages.levels.Level1` 与 `Level1_BeginningScriptClass`。它是**资源与部分绑定**的包。
- `core_4_abc.swf` 只有 1 个 SymbolClass 项（`      fw`），是加载器壳；但它的 ABC 里含**完整逻辑类**，包括 14 个关卡类与门/冰翼类。
- 所以：形状与关卡几何解析继续用 `extracted-C-lightning.swf` 是对的（它带完整 shape 与 SymbolClass 绑定）；**但只要涉及“游戏里有没有门/冰翼/后续关卡”，必须以 `core_4_abc.swf` 为准**。

### 由此得到的真实运行事实（双席位 Ruffle 实测）

- `Level1` 的 `GotoArea#__id21_` 触发链有效：两名 Hero body 进入后 `gotoBody=true`、`haveHeros=true`，`delayTime` 从 `50` 递减，归零后约 `1.5–1.8s` 页面切成 `Level2`（`scripts/verify-shanyi-mirror.mjs` 的 `goto-teleport` 模式，报告 `local/tmp/shanyi-launcher/artifacts/level1-goto-teleport.json`）。
- `Level2` 运行时对象清单直接给出冰翼：`baowu::RedFlashWing#instance9182 local=955,209.5 type=ice visible=true disabled=false`；该关出口 `GotoArea#__id55_ local=13.55,271.35 gotoPageName=Level3`。
- 镜像模式下每个页面只拥有自己那一席的控制权：P1 页移动 FireMan、P2 页移动 IceMan，另一名角色由镜像跟进；直接改本页对方角色会被下一帧覆盖。

### 对原生还原的直接影响

1. 原生模拟的关卡数据必须按“完整核心包”重建，不能只看带 SymbolClass 的那个包；否则会缺门、冰翼和 Level2+。
2. 冰翼现在有确切关卡与坐标（Level2, local 955,209.5），`Hero.as:484-520` 的能力条件可以据此做行为对照，而不是继续在 Level1 盲试。
3. Level1 的正常按键路线仍受几何限制（上方约 9px 狭缝 < Hero body 约 23px）；原生实现可以按 `level1-twips.json` 的解析几何直接判定可达性，不必依赖 Ruffle 里试走。

### 待办（更新后的顺序）

1. 用完整核心包重建 Level2 及之后的关卡几何（`rea_shanyi_level.py --level game.pages.levels.Level2`），确认冰翼所在平台与可达路径。
2. ~~验证 IceMan 拾取冰翼后的二段跳~~ —— **已完成（2026-12-01）**：IceMan 在 Level2 移到 `(975,218)` 拾取 `RedFlashWing` 后对象从清单消失；两次 `ArrowUp` 时下落中 `vy` 由 `+1.2` 翻成 `-0.8`（`t=840ms`），二段跳真实生效。剩余：第二枚冰翼后的 `girlCanFly` 飞行。
3. ~~定位 `FireDoor` / `IceDoor` 的实际关卡实例~~ —— **已收敛（2026-12-01）**：`local/tmp/swf_setprop.py` 提取 `core_4_abc.swf` 的 `266` 条 `__setProp_` 记录覆盖 `Level1`–`Level14`，无任何 `fireDoor`/`iceDoor` 实例名；两类只作类型引用且无 `new`。该版本通关走 `GotoArea` 链，不存在开门交互。
4. (c) 的叠加对比仍按原门槛执行：形状覆盖率到 90% 之后再做，不提前。

### 附：Level2 运行时对象清单（首 40 条中与玩法相关的部分）

```
35: baowu::RedFlashWing#instance9241  xy=955,209.5   bounds=955,206.85,40,23.05   visible=true
36: jiguan::GotoArea#__id55_          xy=13.55,271.35 bounds=13.55,271.3,262,78   → Level3
39..53: Blue/RedDiamond 若干，x 从 847.6 到 2288.2
```

`shanyiDoors` 在 `Level2` 返回 `none`，与静态审计一致。

## 2026-12-01 Level1 走位可达性（线 B）：静态树不含阻挡物，sim 必须运行时补入

报告 `local/tmp/level1-walkability.md`。对原生还原的三条硬约束：

1. **ba2 / MapBox / Ladder / GotoArea / 梯子顶站立面(y231.8) 都是运行时动态创建**，不在 `level1-twips.json`。静态树在 x766..786、y92..257 扫描线无 solid；纯走位带静态开放。因此原生 sim 的 solids 不能只从静态树导出，必须运行时枚举补入这些对象（宽度待补测）。
2. **`bound1`(cid141) 是 (0,0)-(1600,600) 完整实心矩形**，但运行时英雄可移动 → 它是不可见边界/遮罩，**绝不能写进 solids**，否则整关填实。`#316` 越出关卡顶为装饰层排除。7 个缺失形状 [12,15,16,19,99,116,127] 全属 flash1 皮肤小件，非地形。
3. **`worldTwips` 对旋转/缩放对象不可靠**：右墙 `__id2_` 静态 worldTwips 给 y255..305（错），worldMatrix 变换 pointsTwips 给 (1570,-20)-(1600,580)（吻合）。一律以 worldMatrix 为准。

走位结论：正常单跳不可达 GotoArea。跳跃通道被 ba2+MapBox 封死（跳顶 body 与 ba2 重叠）；上方 y<92 无可站平台（需升程>139.8 ≫ 跳高 62.4）；右侧底部走廊 x1151 被箱子挡、右台阶升程 66–86px 均>62.4、x1042..1328 在 y179..257 为 286px 空带不连通。需二段跳(≥68.75px)或冰翼飞行，Level1 英雄皆无。旧“9px 狭缝”修正为 ba2 底与 MapBox 顶重叠 7.25px。

sim solids 建议：静态 36 多边形（Ground×6 + #315 28 矩形 + 箱子 + #262，右台阶逐矩形）+ 运行时 ba2/MapBox/站立面；Ladder 作可攀爬区、GotoArea 作触发器；排除 bound1/#316/BG2/CPS/传送门/camera/flash/boom。
