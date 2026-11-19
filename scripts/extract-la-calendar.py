"""Read the StreetsLA yearly sweeping calendar straight from its cell colors.

The PDF is a picture, so this is the independent check on our schedule rules:
every weekday cell is green (1st & 3rd week), yellow (2nd & 4th), blue (5th,
non-posted) or black (City Holiday). The output becomes the test fixture
tests/fixtures/la-<year>-calendar.json, and its black cells are next year's
holiday list to confirm by eye.

Usage (rasterize first; on macOS: qlmanage -t -s 3200 -o <dir> Sweeping2026.pdf):
    uv run --with pillow python -I scripts/extract-la-calendar.py Sweeping2026.pdf.png 2026 > tests/fixtures/la-2026-calendar.json
"""

import calendar
import json
import sys
from collections import Counter

from PIL import Image

SCALE = 4  # analyze at 1/4 resolution; cells are ~100x50 px at 3200 px wide


def classify(rgb):
    r, g, b = rgb
    if r < 70 and g < 70 and b < 70:
        return "holiday"
    if r < 60 and g > 100 and b < 110:
        return "1&3"
    if r > 170 and g > 140 and b < 80:
        return "2&4"
    if b > 160 and r < 120 and g < 150:
        return "blue"  # non-posted cells and month header bars
    if 230 <= r <= 250 and abs(r - g) < 6 and abs(r - b) < 6:
        return "weekend"
    return None


def components(img):
    w, h = img.size
    px = img.load()
    cls = [[classify(px[x, y]) for x in range(w)] for y in range(h)]
    seen = [[False] * w for _ in range(h)]
    out = []
    for y in range(h):
        for x in range(w):
            if cls[y][x] is None or seen[y][x]:
                continue
            stack, pts = [(x, y)], []
            seen[y][x] = True
            while stack:
                cx, cy = stack.pop()
                pts.append((cx, cy))
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < w and 0 <= ny < h and not seen[ny][nx] and cls[ny][nx] is not None:
                        seen[ny][nx] = True
                        stack.append((nx, ny))
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            kind = Counter(cls[p[1]][p[0]] for p in pts).most_common(1)[0][0]
            out.append({"x0": min(xs), "x1": max(xs), "y0": min(ys), "y1": max(ys), "n": len(pts), "kind": kind})
    return out


def main(path, year):
    full = Image.open(path).convert("RGB")
    img = full.resize((full.width // SCALE, full.height // SCALE), Image.NEAREST)
    comps = components(img)
    headers = sorted(
        (c for c in comps if c["kind"] == "blue" and (c["x1"] - c["x0"]) > 120 and (c["y1"] - c["y0"]) < 15),
        key=lambda c: (round(c["y0"] / 40), c["x0"]),
    )
    if len(headers) != 12:
        sys.exit(f"expected 12 month headers, found {len(headers)}")
    cells = [c for c in comps if 15 <= (c["x1"] - c["x0"]) <= 30 and 7 <= (c["y1"] - c["y0"]) <= 15]
    result = {}
    for month, hdr in enumerate(headers, start=1):
        width = hdr["x1"] - hdr["x0"]
        block = [
            c for c in cells
            if hdr["x0"] - 3 <= c["x0"] and c["x1"] <= hdr["x1"] + 3 and hdr["y1"] < c["y0"] < hdr["y1"] + 110
        ]
        block.sort(key=lambda c: (round(c["y0"] / 6), c["x0"]))
        ndays = calendar.monthrange(year, month)[1]
        if len(block) != ndays:
            sys.exit(f"month {month}: found {len(block)} cells, expected {ndays}")
        for day, c in enumerate(block, start=1):
            col = int(((c["x0"] + c["x1"]) / 2 - hdr["x0"]) / (width / 7))
            weekday_sun0 = (calendar.weekday(year, month, day) + 1) % 7
            if col != weekday_sun0:
                sys.exit(f"{year}-{month:02}-{day:02}: cell in column {col}, expected {weekday_sun0}")
            kind = "nonposted" if c["kind"] == "blue" else c["kind"]
            result[f"{year}-{month:02}-{day:02}"] = kind
    json.dump({"source": "StreetsLA Street Sweeping %d Biweekly Schedule (PDF), read from cell colors" % year, "days": result}, sys.stdout, indent=1)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]))
