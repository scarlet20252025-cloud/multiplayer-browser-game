#!/usr/bin/env python3
"""闪翼双星：Level1 的形状覆盖率。

回答一个问题：关卡显示列表里引用到的形状，有多少已经解出可用的多边形轮廓。
这是「几何能不能用来做碰撞」的直接指标，比全量 490 个的通过率更贴近目标。

用法：
    python scripts/rea_shanyi_level_coverage.py --level local/rea/level1-twips.json \
        --shapes local/rea/shapes.json [--check local/rea/shape-check.json]
"""
import argparse
import json


def walk(node, out):
    for child in node.get('children') or []:
        if child.get('targetKind') == 'other' and child.get('characterId'):
            out.append(child['characterId'])
        walk(child, out)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--level', required=True)
    parser.add_argument('--shapes', required=True)
    parser.add_argument('--check', help='rea_shanyi_shape_check.py --json 的输出，用来报告缺失大件尺寸')
    parser.add_argument('--top', type=int, default=10)
    args = parser.parse_args()

    level = json.load(open(args.level, encoding='utf-8'))
    shapes = json.load(open(args.shapes, encoding='utf-8'))
    have = {item['shapeId'] for item in shapes['items']}

    ids = []
    for obj in level['objects']:
        if obj.get('targetKind') == 'other' and obj.get('characterId'):
            ids.append(obj['characterId'])
        walk(obj, ids)

    uniq = sorted(set(ids))
    covered = [i for i in uniq if i in have]
    inst = [i for i in ids if i in have]
    print('引用的不同形状 %d，有轮廓 %d' % (len(uniq), len(covered)))
    print('实例 %d，覆盖 %d' % (len(ids), len(inst)))

    missing = [i for i in uniq if i not in have]
    print('缺失 %d 个: %s' % (len(missing), missing))
    if args.check and missing:
        check = json.load(open(args.check, encoding='utf-8'))
        rects = {r['shapeId']: r['bounds'] for r in check['failures']}
        rows = []
        for i in missing:
            r = rects.get(i)
            if r:
                rows.append((abs(r['width'] * r['height']), i, r))
        rows.sort(reverse=True)
        print('缺失里最大的 %d 个:' % args.top)
        for _, i, r in rows[:args.top]:
            print('  shape %-5d %7.1f x %6.1f px' % (i, r['width'] / 20.0, r['height'] / 20.0))


if __name__ == '__main__':
    main()
