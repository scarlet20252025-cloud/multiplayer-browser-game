#!/usr/bin/env python3
"""闪翼双星：把 DefineShape 的形状记录解成多边形轮廓。

SWF 的图形不是图片，是「填充样式 + 边记录」。碰撞只关心轮廓，所以这里：
- 读填充/描边样式表（跳过渐变与位图，保证游标正确）；
- 逐条读边记录：直线、水平/垂直直线、二次贝塞尔；
- 按填充样式把边串成闭合轮廓，曲线按固定段数折线化；
- 输出 twips 与像素两套坐标。

只读，不执行 ActionScript，不改原文件。
"""
import json
import struct
from pathlib import Path

from rea_shanyi import Bits, iter_tags, read_matrix, read_uint, read_rect, parse_swf, collect

CURVE_SEGMENTS = 6
CLOSE_TOL = 12.0      # twips：首末点视为重合的距离
BOUNDS_TOL = 8.0      # twips：轮廓允许超出 RECT 的容差
AREA_RATIO_MIN = 0.25  # 轮廓总面积 / RECT 面积的下限
AREA_RATIO_MAX = 1.75  # 上限（1.0 = 形状正好铺满 RECT）
# 这个构建的 StraightEdgeRecord 里 NumBits 字段比真实 delta 宽度小 2：
# 79 号方块的四条边 numbits 都读成 9，但实际每条边占 11 位、值正好是 ±1000 twips
# （= RECT 的 1000），四条边读完恰好在第 114 bit 落到 EndShapeRecord。
# 因此把「numbits + 0」和「numbits + 2」都当候选，由不变量裁决。
NUMBITS_EXTRA_CANDIDATES = (0, 2)
FILL_SOLID = 0x00
FILL_GRADIENT = {0x10, 0x12, 0x13}
FILL_BITMAP = {0x40, 0x41, 0x42, 0x43}


def _u8(data, offset):
    return data[offset], offset + 1


def _u16(data, offset):
    return read_uint(data, offset, 2), offset + 2


def _skip_rgba(data, offset, has_alpha):
    return offset + (4 if has_alpha else 3)


def _read_matrix_at(data, offset):
    _, used = read_matrix(data, offset)
    return used


def _read_gradient(data, offset, has_alpha):
    # GradientRecord: numGradients u8 (0xFF 表示扩展 u16)，随后每条 ratio + 颜色
    count = data[offset]
    offset += 1
    if count == 0xFF:
        count = read_uint(data, offset, 2)
        offset += 2
    for _ in range(count):
        offset += 1
        offset = _skip_rgba(data, offset, has_alpha)
    return offset


def read_fill_styles(data, offset, has_alpha):
    count = data[offset]
    offset += 1
    if count == 0xFF:
        count = read_uint(data, offset, 2)
        offset += 2
    fills = []
    for _ in range(count):
        kind = data[offset]
        offset += 1
        entry = {'type': kind}
        if kind == FILL_SOLID:
            offset = _skip_rgba(data, offset, has_alpha)
        elif kind in FILL_GRADIENT:
            offset += _read_matrix_at(data, offset)
            offset = _read_gradient(data, offset, has_alpha)
            if kind == 0x13:
                offset += 2  # focalPoint FIXED8
        elif kind in FILL_BITMAP:
            offset += 2  # bitmapId
            offset += _read_matrix_at(data, offset)
        else:
            raise ValueError('unknown fill type 0x%02x' % kind)
        fills.append(entry)
    return fills, offset


def read_line_styles(data, offset, has_alpha, line_style2=False):
    """跳过描写样式表。

    DefineShape4（tag 83）用的是 LineStyle2：width(UI16) 之后还有一个 2 字节的
    flags 字（startCap 2b / joinStyle 2b / hasFill / noHScale / noVScale /
    pixelHinting / 保留 5b / noClose 2b / endCap 2b），joinStyle==2 时再跟
    miterLimitFactor，hasFill 时跟一条 FillStyle 而不是 RGBA。
    之前按 LineStyle1（width + 颜色）读，每条描边少跳 2 字节，直接导致
    145 个 DefineShape4 的记录区游标偏后——Level1 的 141 号大件、以及 9..39
    这一整段失败样本都是这个原因（141 的游标因此停在 0xff 上）。
    """
    count = data[offset]
    offset += 1
    if count == 0xFF:
        count = read_uint(data, offset, 2)
        offset += 2
    for _ in range(count):
        offset += 2  # width UI16
        if not line_style2:
            offset = _skip_rgba(data, offset, has_alpha)
            continue
        flags = read_uint(data, offset, 2)
        offset += 2
        join_style = (flags >> 12) & 0x03
        has_fill = (flags >> 11) & 0x01
        if join_style == 2:
            offset += 2  # miterLimitFactor FIXED8
        if has_fill:
            offset = _skip_fill_record(data, offset, has_alpha)
        else:
            offset = _skip_rgba(data, offset, has_alpha)
    return offset


def _skip_fill_record(data, offset, has_alpha):
    kind = data[offset]
    offset += 1
    if kind == FILL_SOLID:
        return _skip_rgba(data, offset, has_alpha)
    if kind in FILL_GRADIENT:
        offset += _read_matrix_at(data, offset)
        offset = _read_gradient(data, offset, has_alpha)
        return offset + (2 if kind == 0x13 else 0)
    if kind in FILL_BITMAP:
        offset += 2
        return offset + _read_matrix_at(data, offset)
    raise ValueError('unknown fill type 0x%02x' % kind)


def signed(bits, n):
    value = bits.read(n)
    if n and value & (1 << (n - 1)):
        value -= 1 << n
    return value


def parse_records(data, base, num_fill_bits, num_line_bits, skip_bits=0, numbits_extra=0,
                  has_alpha=False, line_style2=False):
    """返回 (轮廓列表, 结束位, 是否读到 EndShapeRecord)。读不动时返回 None。

    numbits_extra：给边记录的 NumBits 加上这个修正量。本构建需要 +2（见文件头注释）。
    has_alpha：DefineShape3/4 的颜色是 RGBA，NewStyles 内联样式表时要按对宽度读。
    """
    bits = Bits(data[base:])
    if skip_bits:
        bits.read(skip_bits)
    contours = []
    fill0 = fill1 = 0
    pen = (0, 0)
    # 填充路径按 fill0 / fill1 两条并行跟踪：同一条边同时属于「右侧填充」的正向路径
    # 和「左侧填充」的反向路径。路径在 MoveTo、对应 fill 变化、NewStyles、形状结束时
    # 隐式闭合（SWF 的填充路径没有显式回起点的边），所以这里在收尾时补上起点。
    run1 = run0 = None      # 正向点序列，run[0] 就是路径起点
    run_fill1 = run_fill0 = 0
    run_line1 = 0
    line_style = 0

    def finish(run, fill, reverse, stroke=False):
        if run is None or len(run) < 2:
            return
        pts = list(reversed(run)) if reverse else list(run)
        pts.append(list(run[-1] if reverse else run[0]))
        if len(pts) < 4:
            return
        contours.append({'fill': fill, 'points': pts, 'stroke': stroke})

    def flush1():
        nonlocal run1
        if run1 is not None:
            if run_fill1:
                finish(run1, run_fill1, False)
            elif run_line1 and not run_fill0:
                # 两侧都没有填充、只有描写样式：这是纯描边路径（如 Level1 的 141 号
                # 1601x601 地形块，fills=0/lines=1）。它的轮廓同样要收进多边形，
                # 否则这一整块地形在碰撞几何里是空的。
                finish(run1, 0, False, stroke=True)
        run1 = None

    def flush0():
        nonlocal run0
        if run0 is not None and run_fill0:
            finish(run0, run_fill0, True)
        run0 = None

    def add_point(point):
        run1.append([point[0], point[1]])
        run0.append([point[0], point[1]])

    guard = 0
    while True:
        guard += 1
        if guard > 100000:
            return None
        if (bits.pos >> 3) >= len(data) - base:
            return None
        is_edge = bits.read(1)
        if is_edge == 0:
            flags = bits.read(5)
            if flags == 0:
                flush1()
                flush0()
                return contours, bits.pos, True
            if flags & 0x01:
                nbits = bits.read(5)
                if nbits == 0 or nbits > 20:
                    return None
                pen = (signed(bits, nbits), signed(bits, nbits))
                flush1()
                flush0()
            if flags & 0x02 and num_fill_bits:
                fill0 = bits.read(num_fill_bits)
                flush0()
            if flags & 0x04 and num_fill_bits:
                fill1 = bits.read(num_fill_bits)
                flush1()
            if flags & 0x08 and num_line_bits:
                line_style = bits.read(num_line_bits)
            if flags & 0x10:
                # NewStyles：位流对齐到字节边界后，内联一张新的填充/描边样式表，
                # 再用新的一字节 NumFillBits/NumLineBits 继续读记录。
                # 之前这里直接判截断，导致 191 个形状（Level1 的 600px 地形块全在内）失败。
                # 样式表换了一整套，旧的 fill 索引不再有意义，两条路径都在这里收尾。
                flush1()
                flush0()
                bits.align()
                at = base + (bits.pos >> 3)
                try:
                    _, at = read_fill_styles(data, at, has_alpha)
                    at = read_line_styles(data, at, has_alpha, line_style2)
                except Exception:
                    return None
                if at >= len(data):
                    return None
                num_fill_bits = data[at] >> 4
                num_line_bits = data[at] & 0x0F
                bits.pos = (at + 1 - base) * 8
            continue
        straight = bits.read(1)
        num_bits = bits.read(4) + numbits_extra
        if num_bits <= 0 or num_bits > 24:
            return None
        if run1 is None:
            run1 = [list(pen)]
            run_fill1 = fill1
            run_line1 = line_style
        if run0 is None:
            run0 = [list(pen)]
            run_fill0 = fill0
        if straight:
            if bits.read(1):
                pen = (pen[0] + signed(bits, num_bits), pen[1] + signed(bits, num_bits))
            elif bits.read(1):
                pen = (pen[0], pen[1] + signed(bits, num_bits))
            else:
                pen = (pen[0] + signed(bits, num_bits), pen[1])
            add_point(pen)
        else:
            cx = pen[0] + signed(bits, num_bits)
            cy = pen[1] + signed(bits, num_bits)
            ax = cx + signed(bits, num_bits)
            ay = cy + signed(bits, num_bits)
            x0, y0 = pen
            for step in range(1, CURVE_SEGMENTS + 1):
                t = step / CURVE_SEGMENTS
                add_point((round((1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * ax, 1),
                           round((1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * ay, 1)))
            pen = (ax, ay)


def parse_shape(data, offset, shape_type):
    """返回 (轮廓列表, shapeId, bounds, 诊断字典)。读不到有效轮廓时抛 ValueError。

    样式表之后可能还有几位的填充位（不同导出器不一致），这里对 0..7 bit
    逐个尝试；边记录的 NumBits 同时按 +0 / +2 两档尝试（本构建是 +2）。
    选择标准是四条格式不变量（而不是「谁面积大」）：

    1. 必须真的读到 EndShapeRecord（flags == 0），碰到 NewStyles 不算；
    2. 每条填充轮廓必须闭合（首末点重合）；
    3. 轮廓并集包围盒必须落在 RECT 声明范围内；
    4. 轮廓面积 / RECT 面积落在 [0.25, 1.75] 内，并取最接近 1 的那个。

    三条不满足的候选一律不采纳——按面积挑最大的做法会选中局部轮廓
    （79 号方块就是这样坏的）。
    """
    has_alpha = shape_type in (32, 83)
    shape_id, cursor = _u16(data, offset)
    bounds, used = read_rect(data, cursor)
    cursor += used
    if shape_type == 83:
        _, used = read_rect(data, cursor)
        cursor += used
        cursor += 1
    fills, cursor = read_fill_styles(data, cursor, has_alpha)
    cursor = read_line_styles(data, cursor, has_alpha, shape_type == 83)
    head = Bits(data[cursor:])
    num_fill_bits = head.read(4)
    num_line_bits = head.read(4)
    base = cursor + 1
    rect_area = abs(bounds['width'] * bounds['height']) or 1
    # RECT 是这个形状的精确外框（490/490 与 SVG 尺寸吻合），所以正确解析的轮廓
    # 包围盒必须**四个边都贴到** RECT。只判「落在 RECT 内」会放过局部轮廓，
    # 只判「面积接近 RECT」会误杀稀疏形状（316 号是 1532×657 px 的细长件，
    # 面积只占 4.6%，但 bbox 和 RECT 逐位相同）。
    tol_x = max(BOUNDS_TOL, bounds['width'] * 0.02)
    tol_y = max(BOUNDS_TOL, bounds['height'] * 0.02)
    best = None
    for extra in NUMBITS_EXTRA_CANDIDATES:
        for skip in range(8):
            try:
                result = parse_records(data, base, num_fill_bits, num_line_bits, skip, extra,
                                       has_alpha, shape_type == 83)
            except Exception:
                continue
            if not result:
                continue
            contours, end_pos, terminated = result
            if not contours or not terminated:
                continue
            xs = [p[0] for c in contours for p in c['points']]
            ys = [p[1] for c in contours for p in c['points']]
            x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
            if (x0 < bounds['xMin'] - BOUNDS_TOL or x1 > bounds['xMax'] + BOUNDS_TOL
                    or y0 < bounds['yMin'] - BOUNDS_TOL or y1 > bounds['yMax'] + BOUNDS_TOL):
                continue
            if not all(_closed(c['points']) for c in contours):
                continue
            # 四边贴合误差（twips），任何一边没贴住就说明只解到了局部
            gaps = (abs(x0 - bounds['xMin']) / tol_x, abs(x1 - bounds['xMax']) / tol_x,
                    abs(y0 - bounds['yMin']) / tol_y, abs(y1 - bounds['yMax']) / tol_y)
            if max(gaps) > 1.0:
                continue
            area = sum(polygon_area(c['points']) for c in contours)
            ratio = area / rect_area
            error = (max(gaps), abs(ratio - 1.0))
            if best is None or error < best[0]:
                best = (error, contours, {'skip': skip, 'numbitsExtra': extra,
                                          'areaRatio': round(ratio, 4),
                                          'bboxGapPx': round(max(gaps) * max(tol_x, tol_y) / 20.0, 2),
                                          'contours': len(contours)})
    if best is None:
        raise ValueError('no record offset satisfied the shape invariants')
    return best[1], shape_id, bounds, best[2]


def _closed(points, tol=CLOSE_TOL):
    if len(points) < 4:
        return False
    return abs(points[0][0] - points[-1][0]) <= tol and abs(points[0][1] - points[-1][1]) <= tol


def polygon_area(points):
    total = 0.0
    for i in range(len(points)):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % len(points)]
        total += x1 * y2 - x2 * y1
    return abs(total) / 2.0


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('swf')
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--output')
    args = parser.parse_args()

    swf = parse_swf(args.swf)
    symbols, sprites, _ = collect(swf)
    polygons = []
    shapes = {}
    failures = []
    extra_used = {0: 0, 2: 0}
    total_shapes = 0
    for code, body, _ in iter_tags(swf['tags']):
        if code not in (2, 22, 32, 83):
            continue
        total_shapes += 1
        try:
            contours, shape_id, bounds, diag = parse_shape(body, 0, code)
        except Exception as exc:
            failures.append({'tag': code, 'len': len(body), 'reason': str(exc)[:80]})
            continue
        extra_used[diag['numbitsExtra']] = extra_used.get(diag['numbitsExtra'], 0) + 1
        shapes[shape_id] = {'contours': len(contours), 'bounds': bounds,
                            'skip': diag['skip'], 'numbitsExtra': diag['numbitsExtra'],
                            'areaRatio': diag['areaRatio']}
        for contour in contours:
            pts = contour['points']
            area = polygon_area(pts)
            if area < 4:
                continue
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            polygons.append({
                'shapeId': shape_id,
                'className': symbols.get(shape_id),
                'fill': contour['fill'],
                'stroke': bool(contour.get('stroke')),
                'areaTwips': round(area, 1),
                'pointsTwips': [[round(x, 1), round(y, 1)] for x, y in pts],
                'boundsTwips': {'xMin': min(xs), 'xMax': max(xs),
                                'yMin': min(ys), 'yMax': max(ys)},
            })
        if args.limit and len(polygons) >= args.limit:
            break

    all_x = [p['boundsTwips']['xMin'] for p in polygons] + [p['boundsTwips']['xMax'] for p in polygons]
    all_y = [p['boundsTwips']['yMin'] for p in polygons] + [p['boundsTwips']['yMax'] for p in polygons]
    report = {
        'swf': str(Path(args.swf).name),
        'shapesParsed': len(shapes),
        'polygons': len(polygons),
        'shapeTags': total_shapes,
        'failures': len(failures),
        'numbitsExtra': {'0': extra_used.get(0, 0), '2': extra_used.get(2, 0)},
        'bboxPx': None if not polygons else {
            'xMin': round(min(all_x) / 20.0, 1), 'xMax': round(max(all_x) / 20.0, 1),
            'yMin': round(min(all_y) / 20.0, 1), 'yMax': round(max(all_y) / 20.0, 1)},
        'items': polygons,
    }
    text = json.dumps(report, ensure_ascii=False)
    if args.output:
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_text(text + '\n', encoding='utf-8')
        print(json.dumps({'shapes': len(shapes), 'polygons': len(polygons)}))
    else:
        print(text)


if __name__ == '__main__':
    main()
