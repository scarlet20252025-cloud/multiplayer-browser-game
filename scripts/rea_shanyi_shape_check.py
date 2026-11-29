#!/usr/bin/env python3
"""闪翼双星：用 SWF 自身的格式不变量校验 DefineShape 的解析结果。

不依赖任何外部导出的 SVG（跨构建按 ID 取几何不可靠），只用 SWF 规范里
必然成立的三条约束给解析结果打分：

1. 必须读到 EndShapeRecord（flags == 0）才算正常收尾；
2. 每条填充轮廓必须闭合（末点回到起点）；
3. 所有轮廓的并集包围盒必须落在 RECT 声明范围内（允许 8 twips 容差）。

输出通过率与失败样本，供 docs/SHANYI_NATIVE_REA.md 记录。

用法：
    python scripts/rea_shanyi_shape_check.py <swf> [--samples 10] [--json out.json]
"""
import argparse
import json
from pathlib import Path

from rea_shanyi import Bits, iter_tags, parse_swf, read_rect
import rea_shanyi_shapes as S

TOL = 8.0          # twips，RECT 与轮廓的容差
CLOSE_TOL = 12.0   # twips，判断轮廓首末点重合
MIN_AREA = 1.0


def parse_candidate(data, base, num_fill_bits, num_line_bits, skip_bits):
    """解析一个候选偏移，额外返回「是否真的读到 EndShapeRecord」。"""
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
            if flags & 0x10:          # NewStyles：本实现不收尾，判为截断
                flush()
                return contours, bits.pos, False
            if flags & 0x01:
                nbits = bits.read(5)
                if nbits == 0 or nbits > 20:
                    return None
                pen = (S.signed(bits, nbits), S.signed(bits, nbits))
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
                pen = (pen[0] + S.signed(bits, num_bits), pen[1] + S.signed(bits, num_bits))
            elif bits.read(1):
                pen = (pen[0], pen[1] + S.signed(bits, num_bits))
            else:
                pen = (pen[0] + S.signed(bits, num_bits), pen[1])
            add_point(pen)
        else:
            cx = pen[0] + S.signed(bits, num_bits)
            cy = pen[1] + S.signed(bits, num_bits)
            ax = cx + S.signed(bits, num_bits)
            ay = cy + S.signed(bits, num_bits)
            x0, y0 = pen
            for step in range(1, S.CURVE_SEGMENTS + 1):
                t = step / S.CURVE_SEGMENTS
                add_point((round((1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * ax, 1),
                           round((1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * ay, 1)))
            pen = (ax, ay)


def is_closed(points):
    if len(points) < 4:
        return False
    return (abs(points[0][0] - points[-1][0]) <= CLOSE_TOL
            and abs(points[0][1] - points[-1][1]) <= CLOSE_TOL)


def evaluate(contours, bounds):
    xs, ys = [], []
    for c in contours:
        for p in c['points']:
            xs.append(p[0])
            ys.append(p[1])
    if not xs:
        return None
    bbox = (min(xs), max(xs), min(ys), max(ys))
    inside = (bbox[0] >= bounds['xMin'] - TOL and bbox[1] <= bounds['xMax'] + TOL
              and bbox[2] >= bounds['yMin'] - TOL and bbox[3] <= bounds['yMax'] + TOL)
    closed = all(is_closed(c['points']) for c in contours)
    area = sum(S.polygon_area(c['points']) for c in contours)
    rect_area = abs(bounds['width'] * bounds['height']) or 1
    return {'bbox': bbox, 'inside': inside, 'closed': closed,
            'area': area, 'areaRatio': area / rect_area}


def analyse(body, shape_type):
    """对一个 DefineShape 体做全偏移枚举，按不变量选出最佳解析。"""
    has_alpha = shape_type in (32, 83)
    shape_id, cursor = S._u16(body, 0)
    bounds, used = read_rect(body, cursor)
    if used > len(body):
        return {'shapeId': shape_id, 'bounds': bounds, 'ok': False, 'reason': 'rect-overrun'}
    cursor += used
    try:
        if shape_type == 83:
            _, used = read_rect(body, cursor)
            cursor += used
            cursor += 1
        fills, cursor = S.read_fill_styles(body, cursor, has_alpha)
        cursor = S.read_line_styles(body, cursor, has_alpha)
    except IndexError:
        return {'shapeId': shape_id, 'bounds': bounds, 'ok': False, 'reason': 'style-overrun'}
    head = Bits(body[cursor:])
    num_fill_bits = head.read(4)
    num_line_bits = head.read(4)
    base = cursor + 1

    candidates = []
    for skip in range(8):
        try:
            result = parse_candidate(body, base, num_fill_bits, num_line_bits, skip)
        except Exception:
            continue
        if not result:
            continue
        contours, end_pos, terminated = result
        if not contours:
            continue
        info = evaluate(contours, bounds)
        if info is None:
            continue
        info.update({'skip': skip, 'contours': contours, 'terminated': terminated,
                     'endPos': end_pos})
        candidates.append(info)

    if not candidates:
        return {'shapeId': shape_id, 'bounds': bounds, 'ok': False, 'reason': 'no-candidate'}

    def score(c):
        # 硬约束优先：正常收尾 > 闭合 > 落在 RECT 内；软约束：面积比接近 1。
        return (c['terminated'], c['closed'], c['inside'],
                -abs(c['areaRatio'] - 1.0))

    candidates.sort(key=score, reverse=True)
    best = candidates[0]
    return {'shapeId': shape_id, 'bounds': bounds, 'ok': best['terminated'] and best['closed'] and best['inside'],
            'terminated': best['terminated'], 'closed': best['closed'], 'inside': best['inside'],
            'skip': best['skip'], 'areaRatio': round(best['areaRatio'], 4),
            'contours': len(best['contours']), 'bbox': best['bbox'],
            'reason': 'ok' if best['terminated'] and best['closed'] and best['inside'] else 'violated'}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('swf')
    parser.add_argument('--samples', type=int, default=8)
    parser.add_argument('--json')
    args = parser.parse_args()

    swf = parse_swf(args.swf)
    rows = []
    for code, body, _ in iter_tags(swf['tags']):
        if code not in (2, 22, 32, 83):
            continue
        rows.append(analyse(body, code))

    total = len(rows)
    no_cand = [r for r in rows if r.get('reason') == 'no-candidate']
    ok = [r for r in rows if r.get('ok')]
    term = [r for r in rows if r.get('terminated')]
    closed = [r for r in rows if r.get('closed')]
    inside = [r for r in rows if r.get('inside')]
    ratios = [r['areaRatio'] for r in ok]

    def pct(n):
        return "%.1f%%" % (100.0 * n / total) if total else "n/a"

    print("shapes            %d" % total)
    print("parsed            %d (%s)   no-candidate %d" % (total - len(no_cand), pct(total - len(no_cand)), len(no_cand)))
    print("end-shape-record  %d (%s)" % (len(term), pct(len(term))))
    print("all-contours-closed %d (%s)" % (len(closed), pct(len(closed))))
    print("bbox-inside-rect  %d (%s)" % (len(inside), pct(len(inside))))
    print("fully-valid 3-inv %d (%s)" % (len(ok), pct(len(ok))))
    if ratios:
        ratios.sort()
        print("area/rect 中位数 %.3f  p10 %.3f  p90 %.3f" % (
            ratios[len(ratios) // 2], ratios[len(ratios) // 10], ratios[len(ratios) * 9 // 10]))

    bad = [r for r in rows if not r.get('ok')]
    print("\n失败样本（前 %d）:" % args.samples)
    for r in bad[:args.samples]:
        print("  shape %-6s reason=%-12s term=%s closed=%s inside=%s skip=%s bbox=%s rect=(%s,%s,%s,%s)" % (
            r['shapeId'], r.get('reason'), r.get('terminated'), r.get('closed'), r.get('inside'),
            r.get('skip'), r.get('bbox'),
            r['bounds']['xMin'], r['bounds']['xMax'], r['bounds']['yMin'], r['bounds']['yMax']))

    if args.json:
        payload = {'swf': Path(args.swf).name, 'shapes': total,
                   'terminated': len(term), 'closed': len(closed), 'inside': len(inside),
                   'valid': len(ok), 'noCandidate': len(no_cand),
                   'failures': [{k: v for k, v in r.items() if k != 'contours'} for r in bad]}
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding='utf-8')


if __name__ == '__main__':
    main()
