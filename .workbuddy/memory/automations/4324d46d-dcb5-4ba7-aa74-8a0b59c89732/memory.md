# 自动化记忆：闪翼双星原生还原

## 2026-11-29 11:45 首次记录

- 本轮增量：修掉 SWF MATRIX 平移解码（FIXED16.16 → 整数 twips），并推翻两个旧结论。
- 关键事实（后续运行请直接复用，不必重新验证）：
  - 几何必须读 `E:/肥鱼不乐园/flash-archive/01-shanyi-binary/lightning-decompiled/shape/`（490 个，id 全对）。
    `core-decompiled/shape` 是另一个构建（1335 个，只有 327 个 id 重叠），不要用。
  - `read_rect()` 正确：与同构建 SVG 宽高 490/490 吻合（0.6 px 内）。
  - MATRIX 平移是 SB[n] 整数 twips；scale/rotate 才是 FIXED16.16。
  - `rea_shanyi.py` 的 `--level` 要写全类名 `game.pages.levels.Level1`。
- 提交：89b7a00（已推送 work/flash-netplay-lab）。
- 注意：`_publish-20261128` 这个克隆有别的会话在并发提交，提交前先 `git status` 看清，只 add 自己的文件；
  push 前先 `pull --rebase`（11-30 又撞了一次非快进）。

## 2026-11-30 10:20

- 本轮增量：形状记录解析器从 0/490 修到 287/490（多边形 0 → 1574），并确认待办 (b) 矩阵已通过。
- 三处改动（都在 `scripts/rea_shanyi_shapes.py`，各自单独复验）：
  1. 边记录真实宽度 = NumBits 字段 + 2（候选集 {0,2}，287 个全选 +2）。这是 0/490 的根因。
  2. StateNewStyles 不再判截断：对齐字节 → 内联读样式表 → 刷新 NumFillBits/NumLineBits。
  3. 判据「面积接近 RECT」→「bbox 四边贴到 RECT」（容差 max(8 twips, 2%)），修掉稀疏形状被误杀。
- 验证口径（下次沿用）：`rea_shanyi_shape_check.py --svg-dir .../lightning-decompiled/shape`
  同时给出 4 条不变量与「轮廓 bbox vs SVG width/height」两个数；本轮 286/287 在 0.8 px 内。
- 现状：fully-valid 287/490（58.6%）；失败 203 = 轮廓不闭合 71 + no-candidate 91 + 局部 30 + 越界 10 + 1。
- Level1：形状覆盖 17/58、实例 42/251；600px 地形块全拿到，只剩 141（纯描边 DefineShape4，样式表游标还差一字节）。
- 提交：e120a1e（已推送）。文档 `docs/SHANYI_NATIVE_REA.md` 已加 2026-11-30 节。
- 下次第一件事：修「轮廓不闭合」71 个（干净样本：8 号，bbox gap 0.078 但有一条子路径末点没回起点）。
  先判断是缺末边还是整个子路径丢了，再决定补边还是调闭合判据；不要无条件放宽闭合，会放回局部轮廓。
- 仍禁止声称「已脱离 SWF」；待办 (c) 叠加对比必须等 141 也修好、且 `rea_shanyi_level.py` 的
  viewBoxPx 除以 20 之后再动。

## 2026-12-01 10:40

- 本轮增量：形状解析 287/490 → **365/490（74.5%）**，多边形 1574 → 6271；Level1 形状覆盖 17/58 → **51/58**、实例 42/251 → **211/251**。
- 三处改动（都在 `scripts/rea_shanyi_shapes.py`，每处单独复验）：
  1. 填充路径**隐式闭合** + fill0/fill1 双路径跟踪。SWF 填充路径不画回起点的边，在 MoveTo/fill 变化/NewStyles/结束时闭合。
     287→322。闭合从此是构造性的，防「局部轮廓」只靠四边贴 RECT（独立判据，SVG 校验没退化）。
  2. **DefineShape4 的 LineStyle2** 在 width 后有 2 字节 flags 字（旧实现按 LineStyle1 读，少跳 2 字节）。
     影响 145 个带描边形状，就是 9..39 那段 no-candidate 簇；141 的 0xFF 也由此而来。322→362。
     坑：hasFillFlag 是 bit 11（`flags>>11`），写成 bit10 会读成 `unknown fill type 0xa8` 直接崩。
  3. 纯描边路径（fills=0）按 stroke 收轮廓。362→365，141 的 1600×600 地形块终于有了。
- SVG 交叉校验 359/365 精确吻合 + 5 个「差 1.0 px = 描边宽度」（RECT 含描边、轮廓是中线）+ 1 个真不一致（670）。
- `rea_shanyi_level.py` 双重缩放修好：Ground viewBox `[-15210,-5741,32009,12021]` → `[-30,-52,1630,632]`。
  地形 6 条路径能读出结构（左右墙/地板/天花板/两块平台），房间净尺寸 1600×600。
- 新增工具 `scripts/rea_shanyi_level_coverage.py`（量 Level1 覆盖，别再手算）。
- 提交：7d3a80b（三处记录层修正）、4890a41（level 缩放），已推送 work/flash-netplay-lab。
- 剩余失败 125：no-candidate 86、超出 RECT 19、样式表越界 14（`unknown fill type 0x14/0x1e/0x28`）、局部 6。
- 下次第一件事：拿 820 号把 `read_fill_styles` 每种类型逐字节对数（重点 0x13 focal 与 0xFF 扩展计数），
  修 `unknown fill type` 那 14 个；12 号 nf/nl 读成 0/0 是同源症状。19/99 的 nf/nl 正确，失败在记录区
  （怀疑记录内 NewStyles 内联的渐变表没逐个跳类型）。
- 90% 之前仍不做 (c) 叠加；仍禁止声称「已脱离 SWF」。
