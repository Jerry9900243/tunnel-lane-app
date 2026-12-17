#!/usr/bin/env python3
"""
全台道路限速資料（開放街圖 OpenStreetMap，© OpenStreetMap 貢獻者，ODbL 授權）

輸入：台灣的 .osm.pbf（Geofabrik taiwan-latest.osm.pbf）
輸出：
  <out>/index.json        版本、格子大小、有資料的格子清單
  <out>/<y>_<x>.json      每 0.1 度一格：有標限速的道路（格式跟 App 的 speedlimit.js 一樣）
  <out>/cameras.json      固定測速照相（highway=speed_camera）：位置、限速、拍攝方向
標準輸出：涵蓋率報告（Markdown，給 GitHub 工作摘要）

用法：python build_limits.py taiwan-latest.osm.pbf public/limits
"""
import json
import math
import os
import re
import sys
from collections import defaultdict

import osmium

CELL = 0.1
ROAD = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street']
LINKS = {f'{c}_link' for c in ('motorway', 'trunk', 'primary', 'secondary', 'tertiary')}
NAME = {'motorway': '國道（motorway）', 'trunk': '快速道路／省道（trunk）', 'primary': '主要道路（primary）', 'secondary': '次要道路（secondary）',
        'tertiary': '一般道路（tertiary）', 'unclassified': '其他道路（unclassified）', 'residential': '巷弄（residential）', 'living_street': '生活街道'}


def parse_limit(v):
    if not v:
        return None
    m = re.match(r'^\s*(\d{2,3})\s*(mph)?', str(v), re.I)
    if not m:
        return None
    n = int(m.group(1))
    if m.group(2):
        n = round(n * 1.609)
    return n if 10 <= n <= 130 else None


CARDINAL = {'N': 0, 'NNE': 22, 'NE': 45, 'ENE': 67, 'E': 90, 'ESE': 112, 'SE': 135, 'SSE': 157, 'S': 180, 'SSW': 202, 'SW': 225, 'WSW': 247, 'W': 270, 'WNW': 292, 'NW': 315, 'NNW': 337}


def parse_dir(v):
    if not v:
        return None
    v = str(v).strip().upper()
    if v in CARDINAL:
        return CARDINAL[v]
    try:
        return round(float(v)) % 360
    except ValueError:
        return None


def dist_m(a, b):
    kx = 111320 * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((a[0] - b[0]) * 110570, (a[1] - b[1]) * kx)


def simplify(pts, tol=3.0):
    """Douglas-Peucker（公尺）：直線段的中間點拿掉，檔案小很多"""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        a, b = pts[i], pts[j]
        kx = 111320 * math.cos(math.radians(a[0]))
        ax, ay, bx, by = a[1] * kx, a[0] * 110570, b[1] * kx, b[0] * 110570
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        best, bi = -1, -1
        for k in range(i + 1, j):
            px, py = pts[k][1] * kx, pts[k][0] * 110570
            t = 0 if not l2 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / l2))
            d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
            if d > best:
                best, bi = d, k
        if best > tol:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.ways = []
        self.total = defaultdict(float)   # 各類道路總長（公里）
        self.tagged = defaultdict(float)  # 有標限速的長度
        self.count = defaultdict(int)
        self.count_tagged = defaultdict(int)
        self.cameras = []

    def node(self, n):
        # 固定測速照相：位置、限速（maxspeed）、拍攝方向（direction：角度或 N/NE…）
        if n.tags.get('highway') != 'speed_camera' or not n.location.valid():
            return
        rec = {'lat': round(n.location.lat, 6), 'lon': round(n.location.lon, 6)}
        lim = parse_limit(n.tags.get('maxspeed'))
        if lim:
            rec['lim'] = lim
        d = parse_dir(n.tags.get('direction') or n.tags.get('camera:direction'))
        if d is not None:
            rec['d'] = d
        self.cameras.append(rec)

    def way(self, w):
        hw = w.tags.get('highway')
        if hw not in ROAD and hw not in LINKS:
            return
        try:
            pts = [(n.lat, n.lon) for n in w.nodes if n.location.valid()]
        except osmium.InvalidLocationError:
            return
        if len(pts) < 2:
            return
        length = sum(dist_m(pts[i], pts[i + 1]) for i in range(len(pts) - 1)) / 1000
        cls = hw.replace('_link', '')
        self.total[cls] += length
        self.count[cls] += 1
        t = w.tags
        lim = parse_limit(t.get('maxspeed'))
        lf = parse_limit(t.get('maxspeed:forward'))
        lb = parse_limit(t.get('maxspeed:backward'))
        if not (lim or lf or lb):
            return
        self.tagged[cls] += length
        self.count_tagged[cls] += 1
        layer = t.get('layer', '0')
        rec = {
            'id': w.id, 'lim': lim or max(x for x in (lf, lb) if x), 'hw': hw,
            'ow': t.get('oneway') in ('yes', '1') or hw == 'motorway',
            'mr': t.get('motorroad') == 'yes',
            'br': t.get('bridge') in ('yes', 'viaduct') or (layer.lstrip('-').isdigit() and int(layer) > 0),
            'g': [[round(a, 6), round(b, 6)] for a, b in simplify(pts)],
        }
        if lf:
            rec['lf'] = lf
        if lb:
            rec['lb'] = lb
        self.ways.append(rec)


def main():
    src, out = sys.argv[1], sys.argv[2]
    h = H()
    h.apply_file(src, locations=True, idx='flex_mem')
    cells = defaultdict(list)
    for w in h.ways:
        lats = [p[0] for p in w['g']]
        lons = [p[1] for p in w['g']]
        for y in range(math.floor(min(lats) / CELL), math.floor(max(lats) / CELL) + 1):
            for x in range(math.floor(min(lons) / CELL), math.floor(max(lons) / CELL) + 1):
                cells[f'{y}_{x}'].append(w)
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.endswith('.json'):
            os.remove(os.path.join(out, f))
    size = 0
    for k, ws in cells.items():
        data = json.dumps(ws, ensure_ascii=False, separators=(',', ':'))
        size += len(data)
        with open(os.path.join(out, f'{k}.json'), 'w') as fh:
            fh.write(data)
    stamp = os.environ.get('OSM_DATE', '')
    with open(os.path.join(out, 'cameras.json'), 'w') as fh:
        json.dump({'date': stamp, 'source': '© OpenStreetMap 貢獻者（ODbL）', 'cameras': h.cameras}, fh, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(out, 'index.json'), 'w') as fh:
        json.dump({'v': 1, 'date': stamp, 'cell': CELL, 'cells': sorted(c for c in cells), 'ways': len(h.ways),
                   'source': '© OpenStreetMap 貢獻者（ODbL）'}, fh, ensure_ascii=False)

    # ── 涵蓋率報告 ──
    print('## 開放街圖台灣道路限速涵蓋率\n')
    print(f'資料日期：{stamp or "（未知）"}　有限速的道路：{len(h.ways):,} 條　格子：{len(cells)} 個　檔案總大小：{size / 1e6:.1f} MB\n')
    print(f'固定測速照相：{len(h.cameras):,} 支（有標限速 {sum(1 for c in h.cameras if "lim" in c):,}、有標方向 {sum(1 for c in h.cameras if "d" in c):,}）\n')
    print('| 道路種類 | 有標限速的長度 | 總長度 | 涵蓋率（長度） | 條數（有／全部） |')
    print('|---|---:|---:|---:|---:|')
    for c in ROAD:
        tot = h.total.get(c, 0)
        if not tot:
            continue
        print(f'| {NAME[c]} | {h.tagged[c]:,.0f} km | {tot:,.0f} km | {h.tagged[c] / tot * 100:.0f}% | {h.count_tagged[c]:,} / {h.count[c]:,} |')


if __name__ == '__main__':
    main()
