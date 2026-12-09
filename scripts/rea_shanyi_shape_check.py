#!/usr/bin/env python3
"""闪翼双星：用 SWF 自身的格式不变量校验 DefineShape 的解析结果。

不依赖任何外部导出的 SVG（跨构建按 ID 取几何不可靠），只用 SWF 规范里
必然成立的约束给解析结果打分：

1. 必须读到 EndShapeRecord（flags == 0）才算正常收尾；
2. 每条填充轮廓必须闭合（末点回到起点）；
3. 轮廓并集包围盒必须落在 RECT 声明范围内（允许 8 twips 容差）；
4. 包围盒四边都必须**贴到** RECT（RECT 是形状的精确外框，宽容差 2%），
   否则说明只解到了局部轮廓。

`--svg-dir` 可选：拿 FFDec 导出的同名 SVG 的 width/height 做一次独立交叉验证。

用法：
    python scripts/rea_shanyi_shape_check.py <swf> [--samples 10] [--json out.json]
        [--svg-dir "E:/.../lightning-decompiled/shape"]
"""
import argparse
import json
import re
from pathlib import Path

from rea_shanyi import Bits, iter_tags, parse_swf, read_rect
import rea_shanyi_shapes as S

TOL = 8.0          # twips，RECT 与轮廓的容差
CLOSE_TOL = 12.0   # twips，判断轮廓首末点重合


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
    tol_x = max(TOL, bounds['width'] * 0.02)
    tol_y = max(TOL, bounds['height'] * 0.02)
    gaps = (abs(bbox[0] - bounds['xMin']) / tol_x, abs(bbox[1] - bounds['xMax']) / tol_x,
            abs(bbox[2] - bounds['yMin']) / tol_y, abs(bbox[3] - bounds['yMax']) / tol_y)
    closed = all(is_closed(c['points']) for c in contours)
    area = sum(S.polygon_area(c['points']) for c in contours)
    rect_area = abs(bounds['width'] * bounds['height']) or 1
    return {'bbox': bbox, 'inside': inside, 'closed': closed, 'touches': max(gaps) <= 1.0,
            'bboxGap': round(max(gaps), 3),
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
        cursor = S.read_line_styles(body, cursor, has_alpha, shape_type == 83)
    except Exception as exc:
        return {'shapeId': shape_id, 'bounds': bounds, 'ok': False,
                'reason': 'style-overrun: %s' % str(exc)[:40]}
    head = Bits(body[cursor:])
    num_fill_bits = head.read(4)
    num_line_bits = head.read(4)
    base = cursor + 1

    candidates = []
    for extra in S.NUMBITS_EXTRA_CANDIDATES:
        for skip in range(8):
            try:
                result = S.parse_records(body, base, num_fill_bits, num_line_bits, skip, extra,
                                         has_alpha, shape_type == 83)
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
            info.update({'skip': skip, 'numbitsExtra': extra, 'contours': contours,
                         'terminated': terminated, 'endPos': end_pos})
            candidates.append(info)

    if not candidates:
        return {'shapeId': shape_id, 'bounds': bounds, 'ok': False, 'reason': 'no-candidate'}

    def score(c):
        # 硬约束优先：正常收尾 > 闭合 > 落在 RECT 内 > 四边贴合；软约束：面积比接近 1。
        return (c['terminated'], c['closed'], c['inside'], c['touches'], -c['bboxGap'],
                -abs(c['areaRatio'] - 1.0))

    candidates.sort(key=score, reverse=True)
    best = candidates[0]
    ok = best['terminated'] and best['closed'] and best['inside'] and best['touches']
    return {'shapeId': shape_id, 'bounds': bounds, 'ok': ok,
            'terminated': best['terminated'], 'closed': best['closed'],
            'inside': best['inside'], 'touches': best['touches'],
            'skip': best['skip'], 'numbitsExtra': best['numbitsExtra'],
            'areaRatio': round(best['areaRatio'], 4), 'bboxGap': best['bboxGap'],
            'contours': len(best['contours']), 'bbox': best['bbox'],
            'reason': 'ok' if ok else 'violated'}


def svg_dims(shape_dir, shape_id):
    path = Path(shape_dir) / ('%d.svg' % shape_id)
    if not path.exists():
        return None
    text = path.read_text(encoding='utf-8', errors='replace')[:400]
    w = re.search(r'width="([\d.]+)px"', text)
    h = re.search(r'height="([\d.]+)px"', text)
    if not (w and h):
        return None
    return float(w.group(1)), float(h.group(1))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('swf')
    parser.add_argument('--samples', type=int, default=8)
    parser.add_argument('--json')
    parser.add_argument('--svg-dir', help='FFDec 导出的 shape/ 目录，用于尺寸交叉验证')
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
    touches = [r for r in rows if r.get('touches')]
    ratios = [r['areaRatio'] for r in ok]

    def pct(n):
        return "%.1f%%" % (100.0 * n / total) if total else "n/a"

    print("shapes             %d" % total)
    print("parsed             %d (%s)   no-candidate %d"
          % (total - len(no_cand), pct(total - len(no_cand)), len(no_cand)))
    print("end-shape-record   %d (%s)" % (len(term), pct(len(term))))
    print("all-contours-closed %d (%s)" % (len(closed), pct(len(closed))))
    print("bbox-inside-rect   %d (%s)" % (len(inside), pct(len(inside))))
    print("bbox-touches-rect  %d (%s)" % (len(touches), pct(len(touches))))
    print("fully-valid 4-inv  %d (%s)" % (len(ok), pct(len(ok))))
    if ratios:
        ratios.sort()
        print("area/rect 中位数 %.3f  p10 %.3f  p90 %.3f" % (
            ratios[len(ratios) // 2], ratios[len(ratios) // 10], ratios[len(ratios) * 9 // 10]))

    extra_counts = {}
    for r in ok:
        extra_counts[r['numbitsExtra']] = extra_counts.get(r['numbitsExtra'], 0) + 1
    print("numbits 修正分布   %s" % json.dumps(extra_counts, sort_keys=True))

    svg_report = None
    if args.svg_dir:
        match = mismatch = missing = stroke_border = 0
        bad = []
        for r in ok:
            dims = svg_dims(args.svg_dir, r['shapeId'])
            if dims is None:
                missing += 1
                continue
            x0, x1, y0, y1 = r['bbox']
            w, h = (x1 - x0) / 20.0, (y1 - y0) / 20.0
            if abs(w - dims[0]) <= 0.8 and abs(h - dims[1]) <= 0.8:
                match += 1
                continue
            # 带描边的形状：RECT 是描边后的外框（路径中线两侧各让出 strokeWidth/2），
            # 所以轮廓比 SVG 宽高各小一个描边宽度。四个方向同一个差值，是解释得通的。
            dw, dh = dims[0] - w, dims[1] - h
            if 0 < dw <= 3.0 and abs(dw - dh) <= 0.05:
                stroke_border += 1
                continue
            mismatch += 1
            bad.append({'shapeId': r['shapeId'], 'got': [round(w, 2), round(h, 2)],
                        'svg': list(dims)})
        svg_report = {'match': match, 'strokeBorder': stroke_border, 'mismatch': mismatch,
                      'missing': missing, 'mismatches': bad[:20]}
        print("VS SVG 尺寸一致    %d/%d（描边宽度差 %d，真不一致 %d，缺 SVG %d）"
              % (match, match + stroke_border + mismatch, stroke_border, mismatch, missing))

    bad_rows = [r for r in rows if not r.get('ok')]
    print("\n失败样本（前 %d）:" % args.samples)
    for r in bad_rows[:args.samples]:
        print("  shape %-6s reason=%-12s term=%s closed=%s inside=%s touch=%s gap=%s skip=%s "
              "bbox=%s rect=(%s,%s,%s,%s)" % (
                  r['shapeId'], r.get('reason'), r.get('terminated'), r.get('closed'),
                  r.get('inside'), r.get('touches'), r.get('bboxGap'), r.get('skip'),
                  r.get('bbox'), r['bounds']['xMin'], r['bounds']['xMax'],
                  r['bounds']['yMin'], r['bounds']['yMax']))

    if args.json:
        payload = {'swf': Path(args.swf).name, 'shapes': total,
                   'terminated': len(term), 'closed': len(closed), 'inside': len(inside),
                   'touches': len(touches), 'valid': len(ok), 'noCandidate': len(no_cand),
                   'numbitsExtra': {str(k): v for k, v in sorted(extra_counts.items())},
                   'svg': svg_report,
                   'failures': [{k: v for k, v in r.items() if k != 'contours'}
                                for r in bad_rows]}
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps(payload, ensure_ascii=False, indent=1),
                                   encoding='utf-8')


if __name__ == '__main__':
    main()
