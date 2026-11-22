#!/usr/bin/env python3
"""
Private-use maths glyphs in SABIS e-book fonts: build a verified shape library, then map a new book.

SABIS fonts put maths symbols at private-use code points whose meaning differs from font to font,
so a code alone means nothing. A glyph's *shape* does: once a shape has been identified (by eye,
against the page as published), the same shape in another book's font is the same symbol.

  library  <fonts dir> <verified map.json> <library.json>
      Add every identified glyph of an already verified book to the shape library.
  map      <fonts dir> <library.json> <out map.json> <ebook key>
      Map a new book's private-use glyphs. Only near-identical shapes that the library knows
      unambiguously are mapped; everything else is written as null (shown as ⟨?⟩ in StudyOS and
      kept out of AI retrieval) and listed for identification. Nothing is guessed.

Needs fonttools, freetype-py and numpy (a private virtualenv; no network access).
"""
import base64, glob, json, os, sys
import numpy as np, freetype
from fontTools.ttLib import TTFont

N = 32
MATCH = 0.93    # minimum shape overlap (IoU) to accept a library match
MARGIN = 0.05   # and it must beat the best shape with a *different* meaning by this much


def norm(buf):
    a = np.array(buf, dtype=float)
    ys, xs = np.nonzero(a > 40)
    if len(ys) == 0:
        return None
    a = a[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    h, w = a.shape
    side = max(h, w)
    pad = np.zeros((side, side))
    oy, ox = (side - h) // 2, (side - w) // 2
    pad[oy:oy + h, ox:ox + w] = a
    idx = (np.arange(N) * side / N).astype(int)
    return (pad[np.ix_(idx, idx)] / 255.0).round(2), w / h


def render(face, cp):
    gid = face.get_char_index(cp)
    if not gid:
        return None
    face.set_char_size(96 * 64)
    face.load_glyph(gid, freetype.FT_LOAD_RENDER | freetype.FT_LOAD_NO_HINTING)
    b = face.glyph.bitmap
    if b.width == 0 or b.rows == 0:
        return "blank"
    return norm(np.array(b.buffer, dtype=np.uint8).reshape(b.rows, b.pitch)[:, :b.width])


def pua_glyphs(fonts_dir):
    for path in sorted(glob.glob(os.path.join(fonts_dir, "*.otf"))):
        font = os.path.basename(path)[:-4]
        try:
            cmap = TTFont(path, lazy=True).getBestCmap() or {}
        except Exception:
            yield font, None, "unreadable"
            continue
        pua = [cp for cp in cmap if 0xE000 <= cp <= 0xF8FF]
        if not pua:
            continue
        face = freetype.Face(path)
        for cp in pua:
            yield font, cp, render(face, cp)


def iou(a, b):
    u = np.maximum(a, b).sum()
    return float(np.minimum(a, b).sum() / u) if u else 0.0


def build_library(fonts_dir, verified_path, lib_path):
    verified = json.load(open(verified_path))
    lib = json.load(open(lib_path)) if os.path.exists(lib_path) else {"shapes": []}
    seen = {s["fp"] for s in lib["shapes"]}
    added = 0
    for font, cp, r in pua_glyphs(fonts_dir):
        if cp is None or r is None or r == "blank":
            continue
        ch = verified["map"].get(font, {}).get(hex(cp))
        if not ch:
            continue  # unresolved in the verified book: never enters the library
        img, ar = r
        fp = base64.b64encode((img * 100).astype(np.uint8).tobytes()).decode()
        if fp in seen:
            continue
        seen.add(fp)
        lib["shapes"].append({"fp": fp, "ar": round(ar, 3), "char": ch, "from": verified["ebookKey"]})
        added += 1
    json.dump(lib, open(lib_path, "w"), ensure_ascii=False)
    print(json.dumps({"added": added, "shapes": len(lib["shapes"])}))


def map_book(fonts_dir, lib_path, out_path, key):
    lib = json.load(open(lib_path))["shapes"]
    refs = [(np.frombuffer(base64.b64decode(s["fp"]), dtype=np.uint8).reshape(N, N) / 100.0, s["ar"], s["char"]) for s in lib]
    out, unresolved, stats = {}, {}, {"glyphs": 0, "mapped": 0, "blank": 0, "unresolved": 0, "unreadable_fonts": 0}
    for font, cp, r in pua_glyphs(fonts_dir):
        if cp is None:
            stats["unreadable_fonts"] += 1
            continue
        stats["glyphs"] += 1
        m = out.setdefault(font, {})
        if r == "blank":
            m[hex(cp)] = " "
            stats["blank"] += 1
            continue
        if r is None:
            m[hex(cp)] = None
            stats["unresolved"] += 1
            continue
        img, ar = r
        best = {}
        for rimg, rar, ch in refs:
            s = iou(img, rimg) * (min(ar, rar) / max(ar, rar)) ** 0.5
            best[ch] = max(best.get(ch, 0), s)
        ranked = sorted(best.items(), key=lambda kv: -kv[1])
        c1, s1 = ranked[0] if ranked else (None, 0)
        s2 = ranked[1][1] if len(ranked) > 1 else 0
        if c1 and s1 >= MATCH and s1 - s2 >= MARGIN:
            m[hex(cp)] = c1
            stats["mapped"] += 1
        else:
            m[hex(cp)] = None
            stats["unresolved"] += 1
            unresolved.setdefault(f"{font}:{hex(cp)}", {"nearest": c1, "score": round(s1, 3), "runner_up": round(s2, 3)})
    json.dump({"ebookKey": key, "method": f"shape match against the verified library (IoU ≥ {MATCH}, margin ≥ {MARGIN}); null = unresolved, needs identification", "map": out, "unresolved": unresolved}, open(out_path, "w"), ensure_ascii=False)
    print(json.dumps(stats))


if __name__ == "__main__":
    cmd, *args = sys.argv[1:] or [""]
    if cmd == "library" and len(args) == 3:
        build_library(*args)
    elif cmd == "map" and len(args) == 4:
        map_book(*args)
    else:
        sys.exit(__doc__)
