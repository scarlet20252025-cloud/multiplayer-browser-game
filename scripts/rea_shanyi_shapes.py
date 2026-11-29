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


def read_line_styles(data, offset, has_alpha):
    count = data[offset]
    offset += 1
    if count == 0xFF:
        count = read_uint(data, offset, 2)
        offset += 2
    for _ in range(count):
        offset += 2  # width
        offset = _skip_rgba(data, offset, has_alpha)
    return offset


def signed(bits, n):
    value = bits.read(n)
    if n and value & (1 << (n - 1)):
        value -= 1 << n
    return value


def _parse_records(data, base, num_fill_bits, num_line_bits, skip_bits):
    """返回 (轮廓列表, 结束位, 是否读到 EndShapeRecord)。读不动时返回 None。"""
    bits = Bits(data[base:])
    if skip_bits:
        bits.read(skip_bits)
    contours = []
    current = None
    fill0 = fill1 = 0
    pen = (0, 0)
    subpath_start = (0, 0)

    def flush():
        nonlocal current
        if current and len(current['points']) >= 3:
            contours.append(current)
        current = None

    def add_point(point):
        nonlocal current
        if current is None:
            current = {'fill': fill1 or fill0 or 1, 'points': [list(subpath_start)]}
        current['points'].append([point[0], point[1]])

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
                flush()
                return contours, bits.pos, True
            if flags & 0x10:          # NewStyles：本实现不跟进，判为截断
                flush()
                return contours, bits.pos, False
            if flags & 0x01:
                nbits = bits.read(5)
                if nbits == 0 or nbits > 20:
                    return None
                pen = (signed(bits, nbits), signed(bits, nbits))
                flush()
                subpath_start = pen
            if flags & 0x02 and num_fill_bits:
                fill0 = bits.read(num_fill_bits)
            if flags & 0x04 and num_fill_bits:
                fill1 = bits.read(num_fill_bits)
            if flags & 0x08 and num_line_bits:
                bits.read(num_line_bits)
            continue
        straight = bits.read(1)
        num_bits = bits.read(4)
        if num_bits == 0:
            return None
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
    """返回 (轮廓列表, shapeId, bounds, 记录区偏移)。读不到有效轮廓时抛 ValueError。

    样式表之后可能还有几位的填充位（不同导出器不一致），这里对 0..7 bit
    逐个尝试，但选择标准改成三条格式不变量（而不是「谁面积大」）：

    1. 必须真的读到 EndShapeRecord（flags == 0），碰到 NewStyles 不算；
    2. 每条填充轮廓必须闭合（首末点重合）；
    3. 轮廓并集包围盒必须落在 RECT 声明范围内。

    三条都过之后再比「面积比是否接近 1」。三条不满足的候选一律不采纳——
    按面积挑最大的做法会选中局部轮廓（79 号方块就是这样坏的）。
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
    cursor = read_line_styles(data, cursor, has_alpha)
    head = Bits(data[cursor:])
    num_fill_bits = head.read(4)
    num_line_bits = head.read(4)
    base = cursor + 1
    rect_area = abs(bounds['width'] * bounds['height']) or 1
    best = None
    for skip in range(8):
        try:
            result = _parse_records(data, base, num_fill_bits, num_line_bits, skip)
        except Exception:
            continue
        if not result:
            continue
        contours, end_pos, terminated = result
        if not contours or not terminated:
            continue
        xs = [p[0] for c in contours for p in c['points']]
        ys = [p[1] for c in contours for p in c['points']]
        if (min(xs) < bounds['xMin'] - BOUNDS_TOL or max(xs) > bounds['xMax'] + BOUNDS_TOL
                or min(ys) < bounds['yMin'] - BOUNDS_TOL or max(ys) > bounds['yMax'] + BOUNDS_TOL):
            continue
        if not all(_closed(c['points']) for c in contours):
            continue
        area = sum(polygon_area(c['points']) for c in contours)
        ratio = area / rect_area
        if not (AREA_RATIO_MIN <= ratio <= AREA_RATIO_MAX):
            continue
        error = abs(ratio - 1.0)
        if best is None or error < best[0]:
            best = (error, contours, skip)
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
    for code, body, _ in iter_tags(swf['tags']):
        if code not in (2, 22, 32, 83):
            continue
        try:
            contours, shape_id, bounds, _ = parse_shape(body, 0, code)
        except Exception as exc:
            continue
        shapes[shape_id] = {'contours': len(contours), 'bounds': bounds}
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
                'areaTwips': round(area, 1),
                'pointsTwips': [[round(x, 1), round(y, 1)] for x, y in pts],
                'boundsTwips': {'xMin': min(xs), 'xMax': max(xs),
                                'yMin': min(ys), 'yMax': max(ys)},
            })
        if args.limit and len(polygons) >= args.limit:
            break

    report = {
        'swf': str(Path(args.swf).name),
        'shapesParsed': len(shapes),
        'polygons': len(polygons),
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
