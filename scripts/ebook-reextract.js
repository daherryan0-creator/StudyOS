/*
 * StudyOS evidence-based e-book text extraction (paste into a StudyOS tab at http://127.0.0.1:5173).
 *
 * Rebuilds each page's text from the page as published (StudyOS's sandboxed original-page view, with
 * the book's own fonts and layout) using the page image as evidence:
 *   - a fraction only where the image has a bar with text above and below → (numerator)/(denominator)
 *   - a root only where the image has a root sign → √(radicand); an index makes the page "uncertain"
 *   - a short bar over a symbol, or a sign drawn inside a line, can't be named safely → page flagged
 * Private-use maths glyphs stay ⟦font:CODE⟧ tokens; StudyOS decodes them with the verified map.
 * Nothing leaves this Mac; only counts are reported.
 *
 * Usage: window.STUDYOS_REEXTRACT = { documentId: 39, save: true }; then run. Progress: window.__studyosReextract.
 * window.__studyosExtractPage(doc, img) is exposed for testing.
 */
(async () => {
  const cfg = window.STUDYOS_REEXTRACT || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function darkMask(img) {
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, W, H).data;
    const dark = new Uint8Array(W * H);
    const ink = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const L = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
      ink[i] = 255 - L;
      dark[i] = L < 165 ? 1 : 0;
    }
    // Hairlines (a root's overbar) drawn at sub-pixel positions spread their ink over two pixel rows,
    // neither dark enough alone: for finding lines, a pixel counts if it and the one below hold enough ink.
    const line = new Uint8Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        line[i] = dark[i] || (y + 1 < H && ink[i] + ink[i + W] >= 110) ? 1 : 0;
      }
    return { dark, line, W, H };
  }
  function rules({ line: dark, W, H }, minLen, maxThick = 4) {
    const out = [];
    // How many dark rows a line spans at column x through row y.
    const thickness = (x, y) => {
      let a = y, b = y;
      while (a > 0 && dark[(a - 1) * W + x] && y - a < 12) a--;
      while (b < H - 1 && dark[(b + 1) * W + x] && b - y < 12) b++;
      return b - a + 1;
    };
    // Images are cropped tightly to their graphics: lines can sit on the first or last pixel row.
    for (let y = 0; y < H; y++) {
      let x = 0;
      while (x < W) {
        if (!dark[y * W + x]) { x++; continue; }
        const x0 = x;
        while (x < W && dark[y * W + x]) x++;
        if (x - x0 < minLen) continue;
        // Thin along most of its length (measured directly, so a parallel line just below — a root
        // sign under a fraction bar — doesn't hide it). Filled shapes are thick.
        const n = Math.min(9, x - x0);
        let thin = 0;
        for (let k = 0; k < n; k++) if (thickness(x0 + Math.floor(((k + 0.5) * (x - x0)) / n), y) <= maxThick) thin++;
        if (thin >= 0.7 * n) out.push({ y, x0, x1: x });
      }
    }
    // One line spans a few pixel rows: keep one entry per line.
    const merged = [];
    for (const r of out.sort((a, b) => a.y - b.y || a.x0 - b.x0))
      if (!merged.some((m) => Math.abs(m.y - r.y) <= maxThick && Math.abs(m.x0 - r.x0) <= 3 && Math.abs(m.x1 - r.x1) <= 3)) merged.push(r);
    return merged;
  }

  function hook({ dark, W, H }, r, span) {
    const xs = [];
    let x = r.x0;
    for (let dy = 1; dy < span * 2 && r.y + dy < H; dy++) {
      let found = -1;
      for (let k = Math.max(0, x - 4); k < Math.min(W, x + 2); k++) if (dark[(r.y + dy) * W + k]) { found = k; break; }
      if (found < 0) break;
      x = found;
      xs.push(x);
    }
    if (xs.length < span) return 0;
    // A root sign's long stroke leans steadily (≈0.2–0.5 px left per px down). Arrow barbs and bond
    // lines are much steeper; in between we can't tell, so the page is flagged instead of guessing.
    // Lean = least-squares slope of the stroke (left per row), robust to where the trace started.
    const body = xs.slice(2);
    const n = body.length, mx = (n - 1) / 2, my = body.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    for (let k = 0; k < n; k++) { num += (k - mx) * (body[k] - my); den += (k - mx) * (k - mx); }
    const lean = den ? -num / den : 0;
    return lean >= 0.15 && lean <= 0.55 ? 1 : lean > 0.55 && lean <= 0.8 ? 0.5 : 0;
  }

  /**
   * The page image holds only drawn graphics (text is in the text layer), so a fraction bar has clean
   * ends. Returns "arrow" (diagonal strokes: arrowhead/barb), "grid" (a vertical line crossing: table)
   * or null (clean: may be a fraction bar).
   */
  function strokedEnds({ dark, W, H }, r, reach) {
    const res = { kind: null, left: null, right: null };
    for (const ex of [r.x0, r.x1 - 1]) {
      const side = ex === r.x0 ? "left" : "right";
      // Follow dark pixels outward from the line's end; strokes from neighbouring symbols aren't connected.
      const seen = new Set(), stack = [], xs = [], ys = [];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) stack.push([ex + dx, r.y + dy]);
      while (stack.length && seen.size < 4000) {
        const [x, y] = stack.pop();
        const key = y * W + x;
        if (x < 0 || y < 0 || x >= W || y >= H || seen.has(key) || !dark[key]) continue;
        if (Math.abs(x - ex) > reach || Math.abs(y - r.y) > reach) continue;
        // Walk through the line's own pixels too (barbs of an arrowhead start a little inside its end),
        // but only pixels clearly off the line's rows count as strokes.
        seen.add(key);
        if (Math.abs(y - r.y) > 2) { xs.push(x); ys.push(y); }
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1], [x + 1, y + 1], [x - 1, y - 1], [x + 1, y - 1], [x - 1, y + 1]);
      }
      if (xs.length < reach * 0.6) continue;
      // A vertical stroke (x barely changes as y does): a table/grid line crossing. A slanted one: an
      // arrowhead or barb.
      const spreadX = Math.max(...xs) - Math.min(...xs), spreadY = Math.max(...ys) - Math.min(...ys);
      res[side] = spreadX > Math.max(2, 0.4 * spreadY) ? "arrow" : "grid";
    }
    res.kind = res.left === "arrow" || res.right === "arrow" ? "arrow" : res.left || res.right ? "grid" : null;
    return res;
  }

  /** Join a small group of items (a numerator, a radicand) into one line, keeping powers and subscripts. */
  function joinGroup(list, H) {
    if (!list.length) return "";
    const big = list.filter((i) => i.h >= 0.8 * H || i.synthetic);
    const base = big.length ? big.map((i) => i.bl).sort((a, b) => a - b)[Math.floor(big.length / 2)] : list[0].bl;
    // Small items far below/above the line sitting under/over a symbol are its limits (lim, Σ, ∫ …):
    // keep them together after that symbol instead of interleaving them by x.
    const under = new Map(), over = new Map(), placed = new Set();
    for (const i of list) {
      if (i.h >= 0.8 * H || i.synthetic) continue;
      const off = i.bl - base;
      const cx = i.x + i.w / 2;
      const host = big.filter((b) => cx >= b.x - 0.3 * H && cx <= b.x + b.w + 0.3 * H).sort((a, b) => Math.abs(a.x + a.w / 2 - cx) - Math.abs(b.x + b.w / 2 - cx))[0];
      if (!host) continue;
      // Over/under a large operator (Σ, ∫): entirely above its top or below its bottom.
      const aroundLarge = host.large && (i.bottom <= host.top + 0.15 * host.h || i.top >= host.bottom - 0.15 * host.h);
      // Otherwise: limits sit ≳0.4 of the text height down (subscripts less); superscripts reach ~0.5 up,
      // so only clearly higher items are upper limits.
      if (!aroundLarge && off > -0.75 * H && off < 0.4 * H) continue;
      const below = aroundLarge ? i.top >= host.bottom - 0.15 * host.h : off > 0;
      const m = below ? under : over;
      if (!m.has(host)) m.set(host, []);
      m.get(host).push(i);
      placed.add(i);
    }
    const join = (xs) => xs.sort((a, b) => a.x - b.x).map((i) => i.t.trim()).join("");
    // Consecutive superscript (or subscript) pieces form one exponent: x^(1/n), not x^(1/)^(n).
    const parts = [];
    for (const i of [...list].filter((i) => !placed.has(i)).sort((a, b) => a.x - b.x)) {
      const kind = i.h < 0.8 * H && !i.synthetic ? (i.bl < base - 0.15 * H ? "sup" : i.bl > base + 0.08 * H ? "sub" : "") : "";
      const last = parts[parts.length - 1];
      if (kind && last && last.kind === kind && !last.limits && i.x - last.end < 0.6 * H) {
        last.t += (i.x - last.end > 0.18 * H ? " " : "") + i.t.trim();
        last.end = i.x + i.w;
        continue;
      }
      const limits = (under.has(i) ? `_(${join(under.get(i))})` : "") + (over.has(i) ? `^(${join(over.get(i))})` : "");
      parts.push({ kind, t: kind ? i.t.trim() : i.t, x: i.x, end: i.x + i.w, limits });
    }
    let s = "", prevEnd = null, prevText = "";
    for (const p of parts) {
      const piece = (p.kind === "sup" ? `^(${p.t})` : p.kind === "sub" ? `_(${p.t})` : p.t) + p.limits;
      const fnBefore = p.x - prevEnd > 0.05 * H && /(^|[^A-Za-z])(ln|log|sin|cos|tan|sec|csc|cot|lim|exp)$/.test(prevText) && /^[A-Za-z(√]/.test(p.t);
      s += (prevEnd !== null && !p.kind && (p.x - prevEnd > 0.18 * H || fnBefore) ? " " : "") + piece;
      prevEnd = p.end;
      prevText = piece;
    }
    return s.replace(/\s+/g, " ").trim();
  }

  // Tall brackets and integrals are stacked pieces (one per text line): join each stack into one symbol.
  const PIECES = {
    "⎛": ["(", "top"], "⎜": ["(", "ext"], "⎝": ["(", "bottom"],
    "⎞": [")", "top"], "⎟": [")", "ext"], "⎠": [")", "bottom"],
    "⎡": ["[", "top"], "⎢": ["[", "ext"], "⎣": ["[", "bottom"],
    "⎤": ["]", "top"], "⎥": ["]", "ext"], "⎦": ["]", "bottom"],
    "⎧": ["{", "top"], "⎨": ["{", "mid"], "⎩": ["{", "bottom"],
    "⎫": ["}", "top"], "⎬": ["}", "mid"], "⎭": ["}", "bottom"],
    "⌠": ["∫", "top"], "⎮": ["∫", "ext"], "⌡": ["∫", "bottom"],
  };
  const FAMILY = { "(": "round", ")": "round", "[": "square", "]": "square", "{": "curly", "}": "curly", "{|}": "curly", "∫": "integral" };
  // Extensions are plain vertical bars (the book uses one bar glyph for round, square and curly
  // brackets): they belong to whichever stack stands in their column. The middle of a curly brace and
  // the end pieces must match the opening piece.
  const sameFamily = (q, p) => (q.part === "ext" ? true : q.part === "mid" ? FAMILY[q.sym] === FAMILY[p.sym] : q.sym === p.sym);
  function joinPieces(items, map, H) {
    const tok = /^\u27E6([^:]+):([0-9A-F]+)\u27E7$/;
    const pieces = [];
    for (const it of items) {
      const m = tok.exec(it.t);
      const ch = m && map?.[m[1]]?.[m[2]];
      const kind = ch && (PIECES[ch] || (ch === "⎪" ? ["{|}", "ext"] : null));
      if (kind) pieces.push({ it, sym: kind[0], part: kind[1] });
    }
    const used = new Set(), out = [];
    for (const p of pieces.filter((p) => p.part === "top").sort((a, b) => a.it.top - b.it.top)) {
      if (used.has(p)) continue;
      const stack = [p];
      let last = p;
      for (;;) {
        const cx = last.it.x + last.it.w / 2;
        const next = pieces
          // Extension pieces are plain vertical bars with no side (the book uses one glyph for ⎜ and ⎟):
          // any of the same family joins the stack in its column. End pieces must match the opening one.
          .filter((q) => !used.has(q) && !stack.includes(q) && sameFamily(q, p) && Math.abs(q.it.x + q.it.w / 2 - cx) < 0.6 * H && q.it.top > last.it.top + 0.5 && q.it.top - last.it.bottom < 0.6 * H)
          .sort((a, b) => a.it.top - b.it.top)[0];
        if (!next) break;
        stack.push(next);
        last = next;
        if (next.part === "bottom") break;
      }
      if (last.part !== "bottom") continue; // incomplete: leave the pieces (the page stays flagged)
      stack.forEach((q) => used.add(q));
      const top = Math.min(...stack.map((q) => q.it.top)), bottom = Math.max(...stack.map((q) => q.it.bottom));
      const x = Math.min(...stack.map((q) => q.it.x)), right = Math.max(...stack.map((q) => q.it.x + q.it.w));
      const cy = (top + bottom) / 2;
      out.push({ t: p.sym, x, w: right - x, h: H, cy, bl: cy + 0.3 * H, top, bottom, synthetic: true, large: p.sym === "∫" });
    }
    const drop = new Set([...used].map((q) => q.it));
    return [...items.filter((i) => !drop.has(i)), ...out];
  }

  function extractPage(doc, img, map) {
    // One item per run of touching characters, measured character by character: the book packs
    // several characters of one font into a span and spreads them with letter-spacing, so a span's
    // box says nothing about where each character sits (e.g. "==" holding both sides of an equation).
    const items = [];
    const spaces = [];
    const range = doc.createRange();
    // Every text node, including text mixed in with child spans (reading only leaf elements loses it).
    const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
    const textNodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.data.trim() && n.parentElement) textNodes.push(n);
    for (const node of textNodes) {
      const el = node.parentElement;
      const cs = doc.defaultView.getComputedStyle(el);
      const font = (cs.fontFamily.split(",")[0] || "").replace(/["']/g, "").replace(/generic$/, "");
      // Each character's box includes the letter-spacing after it; the glyph itself sits at the box's left.
      const box = el.getBoundingClientRect();
      const scale = el.offsetHeight ? box.height / el.offsetHeight : 1;
      const spacing = (parseFloat(cs.letterSpacing) || 0) * scale;
      // The text's baseline (a zero-size marker placed after it): reliable across fonts, unlike box centres.
      const probe = doc.createElement("span");
      probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      node.parentNode.insertBefore(probe, node.nextSibling);
      const bl = probe.getBoundingClientRect().top;
      probe.remove();
      let run = null;
      const flush = () => { if (run) items.push(run); run = null; };
      {
        const str = node.data;
        for (let k = 0; k < str.length; k++) {
          const code = str.codePointAt(k);
          const len = code > 0xffff ? 2 : 1;
          const ch = String.fromCodePoint(code);
          if (/\s/.test(ch)) {
            flush();
            range.setStart(node, k);
            range.setEnd(node, k + len);
            const sr = range.getBoundingClientRect();
            if (sr.width || sr.height) spaces.push({ x: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom });
            k += len - 1;
            continue;
          }
          range.setStart(node, k);
          range.setEnd(node, k + len);
          const r = range.getBoundingClientRect();
          k += len - 1;
          if (!r.width && !r.height) continue;
          const gw = Math.max(r.width - spacing, 0.15 * r.width);
          const t = code >= 0xe000 && code <= 0xf8ff ? `\u27E6${font}:${code.toString(16).toUpperCase()}\u27E7` : ch;
          const pua = code >= 0xe000 && code <= 0xf8ff;
          const touching = !pua && run && !run.pua && r.left - (run.x + run.w) < 0.12 * r.height && r.left >= run.x + run.w - 0.3 * r.height && Math.abs(r.top + r.height / 2 - run.cy) < 0.2 * r.height;
          if (touching) {
            run.t += t;
            run.w = Math.max(run.w, r.left + gw - run.x);
            run.top = Math.min(run.top, r.top);
            run.bottom = Math.max(run.bottom, r.bottom);
          } else {
            flush();
            run = { t, x: r.left, w: gw, h: r.height, cy: r.top + r.height / 2, bl, top: r.top, bottom: r.bottom, pua };
          }
        }
      }
      flush();
    }
    // Join touching runs across spans (a word's letters can sit in different spans: "li" + "m"),
    // only for same-size text on the same baseline so exponents and limits stay apart.
    items.sort((a, b) => a.x - b.x);
    for (let a = 0; a < items.length; a++) {
      const A = items[a];
      if (!A) continue;
      for (let b = a + 1; b < items.length; b++) {
        const B = items[b];
        if (!B) continue;
        const gap = B.x - (A.x + A.w);
        if (gap > 0.1 * A.h) break;
        const sameSize = B.h / A.h > 0.8 && B.h / A.h < 1.25;
        if (!sameSize || Math.abs(B.bl - A.bl) > 0.2 * A.h || gap < -0.15 * A.h) continue;
        // Only letters continuing a word, never across a space or between maths symbols.
        if (!/[A-Za-z]$/.test(A.t) || !/^[A-Za-z]/.test(B.t)) continue;
        if (/(^|[^A-Za-z])(lim|ln|log|sin|cos|tan|sec|csc|cot|exp|max|min)$/.test(A.t)) continue; // "lim" then "ln": two words
        if (spaces.some((sp) => A.cy >= sp.top - 2 && A.cy <= sp.bottom + 2 && sp.right > A.x + 0.5 * A.w && sp.x < B.x + 1)) continue;
        A.t += B.t;
        A.w = Math.max(A.w, B.x + B.w - A.x);
        A.top = Math.min(A.top, B.top);
        A.bottom = Math.max(A.bottom, B.bottom);
        items[b] = null;
      }
    }
    for (let k = items.length - 1; k >= 0; k--) if (!items[k]) items.splice(k, 1);
    {
      const hs0 = items.map((i) => i.h).sort((a, b) => a - b);
      const H0 = hs0[Math.floor(hs0.length / 2)] || 10;
      const joined = joinPieces(items, map, H0);
      items.length = 0;
      items.push(...joined);
    }
    const issues = { overlines: 0, inlineSigns: 0, ambiguousStrokes: 0, suspectStructures: 0 };
    // A rebuilt numerator, denominator or radicand that reads like prose (or runs long) probably swallowed
    // neighbouring text: keep the page flagged rather than trust the structure.
    const MATH_WORDS = /^(sin|cos|tan|sec|csc|cot|ln|log|exp|lim|arcsin|arccos|arctan|sinh|cosh|tanh)$/i;
    const suspect = (str) => (str.match(/[A-Za-z]{4,}/g) || []).filter((w) => !MATH_WORDS.test(w)).length >= 2 || str.length > 60;
    // Root-like strokes with no text beneath (diagram lines, cover art) drop nothing from the text: counted only.
    const stats = { fractions: 0, roots: 0, rootIndexes: 0, rootLikeWithoutText: 0, arrows: 0, drawnSigns: 0 };
    if (!items.length) return { text: "", issues, stats };
    const hs = items.map((i) => i.h).sort((a, b) => a - b);
    const H = hs[Math.floor(hs.length / 2)] || 10;

    // Structural rules from the image, in page coordinates, narrowest first (inner structures first).
    const marks = [];
    if (img && img.naturalWidth) {
      const ir = img.getBoundingClientRect();
      const m = darkMask(img);
      const sx = ir.width / m.W, sy = ir.height / m.H;
      // Minimum length ~0.3 of the text height: a minus sign is about 0.4.
      for (const r of rules(m, Math.max(4, Math.round((0.3 * H) / sx)), Math.max(3, Math.round((0.15 * H) / sy)))) {
        const y = ir.top + r.y * sy, x0 = ir.left + r.x0 * sx, x1 = ir.left + r.x1 * sx;
        if (x1 - x0 > 25 * H) continue;
        const h = hook(m, r, Math.max(6, Math.round((0.5 * H) / sy)));
        marks.push({ y, x0, x1, root: h === 1, rootLike: h === 0.5, ends: null, se: h ? null : strokedEnds(m, r, Math.max(6, Math.round((0.6 * H) / sy))) });
      }
    }
    for (const mk of marks) {
      mk.ends = mk.se ? mk.se.kind : null;
      mk.heads = { left: mk.se?.left === "arrow", right: mk.se?.right === "arrow" };
    }
    // Two arrows stacked close together pointing opposite ways: an equilibrium (⇌).
    for (const a of marks) {
      if (a.ends !== "arrow" || a.pair) continue;
      const b = marks.find((b) => b !== a && !b.pair && b.ends === "arrow" && Math.abs(b.y - a.y) < 0.6 * H && Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0) && (a.heads.right !== b.heads.right || a.heads.left !== b.heads.left));
      if (b) { a.pair = b; b.pair = a; b.pairedAway = true; }
    }
    // A line broken by tick marks or gridlines (a graph axis) shows up as collinear segments: not notation.
    for (const a of marks) a.segmented = marks.some((b) => b !== a && Math.abs(b.y - a.y) <= 2 && Math.min(Math.abs(b.x0 - a.x1), Math.abs(a.x0 - b.x1)) < 0.6 * H);
    marks.sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0));
    let live = items;
    const inside = (i, x0, x1) => i.x + i.w / 2 >= x0 - 0.2 * H && i.x + i.w / 2 <= x1 + 0.2 * H;
    for (const mk of marks) {
      const { y, x0, x1 } = mk;
      if (mk.root) {
        const rad = live.filter((i) => inside(i, x0, x1) && i.cy > y && i.cy < y + 1.5 * H);
        if (!rad.length) { stats.rootLikeWithoutText++; continue; }
        // An index (∛, ⁿ√) is a short letter or number tucked above the hook; anything else nearby
        // (a Σ limit "n=2", an operator) is not part of the root.
        const idx = live.filter((i) => i.h < 0.8 * H && i.x + i.w / 2 < x0 && i.x + i.w / 2 > x0 - 1.4 * H && i.cy > y - 0.4 * H && i.cy < y + 0.6 * H && /^[0-9A-Za-z]{1,3}$/.test(i.t.trim()));
        if (idx.length) stats.rootIndexes++; // written as [n]√(…); checked by hand on sampled pages
        const cy = rad.map((i) => i.cy).sort((a, b) => a - b)[Math.floor(rad.length / 2)];
        const rbl = rad.map((i) => i.bl).sort((a, b) => a - b)[Math.floor(rad.length / 2)];
        const radicand = joinGroup(rad, H);
        if (suspect(radicand)) issues.suspectStructures++;
        const t = `${idx.length ? `[${joinGroup(idx, H)}]` : ""}√(${radicand})`;
        live = live.filter((i) => !rad.includes(i) && !idx.includes(i));
        live.push({ t, x: x0 - 0.6 * H, w: x1 - x0 + 0.6 * H, h: H, cy, top: y, bottom: Math.max(...rad.map((i) => i.bottom)), synthetic: true, bl: rbl });
        stats.roots++;
        continue;
      }
      if (window.__debugMarks) window.__debugMarks.push({ y: Math.round(mk.y), x0: Math.round(mk.x0), x1: Math.round(mk.x1), root: mk.root, rootLike: mk.rootLike, ends: mk.ends, heads: mk.heads, paired: !!mk.pair, away: !!mk.pairedAway, segmented: mk.segmented, H: Math.round(H) });
      if (mk.segmented) continue; // part of an axis or ruled line, never a fraction or bar
      if (mk.rootLike) {
        if (live.some((i) => inside(i, x0, x1) && i.cy > y && i.cy < y + 1.5 * H)) issues.ambiguousStrokes++;
        continue;
      }
      // By character centre: text boxes include the font's ascent/descent, so a numerator's box can reach past the bar.
      // A tall symbol spanning the bar (a joined bracket) encloses the fraction: not part of either side.
      const spans = (i) => i.synthetic && i.top < y - 0.3 * H && i.bottom > y + 0.3 * H;
      const num = live.filter((i) => inside(i, x0, x1) && !spans(i) && i.cy < y - 0.1 * H && i.cy > y - 1.5 * H);
      const den = live.filter((i) => inside(i, x0, x1) && !spans(i) && i.cy > y + 0.1 * H && i.cy < y + 1.5 * H);
      const sameRow = live.filter((i) => i.top < y && i.bottom > y && (Math.abs(i.x + i.w - x0) < H || Math.abs(i.x - x1) < H));
      if (mk.ends === "grid") {
        // A table line, unless it's short with text above and below: then it may be a fraction bar
        // touching a large bracket or integral. Don't guess either way.
        if (x1 - x0 < 4 * H && num.length && den.length) issues.ambiguousStrokes++;
        continue;
      }
      if (mk.ends === "arrow") {
        if (mk.pairedAway) continue; // written once, as part of its pair
        // A drawn arrow: its direction comes from which end has the head; a stacked opposite pair is ⇌.
        // Text just above/below (reaction conditions) is written as its scripts. Arrows with no text
        // nearby belong to diagrams and are left out.
        if (!sameRow.length && !num.length && !den.length) continue;
        const lo = mk.pair ? Math.min(y, mk.pair.y) : y, hi = mk.pair ? Math.max(y, mk.pair.y) : y;
        const X0 = mk.pair ? Math.min(x0, mk.pair.x0) : x0, X1 = mk.pair ? Math.max(x1, mk.pair.x1) : x1;
        const sym = mk.pair ? "⇌" : mk.heads.left && mk.heads.right ? "↔" : mk.heads.left ? "←" : "→";
        const above = live.filter((i) => inside(i, X0, X1) && i.cy < lo - 0.1 * H && i.cy > lo - 1.3 * H);
        const below = live.filter((i) => inside(i, X0, X1) && i.cy > hi + 0.1 * H && i.cy < hi + 1.3 * H);
        live = live.filter((i) => !above.includes(i) && !below.includes(i));
        const mid = (lo + hi) / 2;
        const t = sym + (above.length ? `^(${joinGroup(above, H)})` : "") + (below.length ? `_(${joinGroup(below, H)})` : "");
        const row = sameRow.length ? sameRow : null;
        const rbl = row ? row.map((i) => i.bl).sort((a, b) => a - b)[Math.floor(row.length / 2)] : mid + 0.3 * H;
        live.push({ t, x: X0, w: X1 - X0, h: H, cy: mid, bl: rbl, top: mid - 0.3 * H, bottom: mid + 0.3 * H, synthetic: true });
        stats.arrows++;
        continue;
      }
      if (num.length && den.length) {
        live = live.filter((i) => !num.includes(i) && !den.includes(i));
        const top = joinGroup(num, H), bottom = joinGroup(den, H);
        if (suspect(top) || suspect(bottom)) issues.suspectStructures++;
        // A fraction bar sits on the maths axis, about a third of the text height above the baseline.
        live.push({ t: `(${top})/(${bottom})`, x: x0, w: x1 - x0, h: H, cy: y, bl: y + 0.3 * H, top: y - H / 2, bottom: y + H / 2, synthetic: true });
        stats.fractions++;
      } else if (den.length && !num.length) {
        // A bar over something: an average or conjugate bar when short, a table/box rule when long.
        if (!mk.segmented && x1 - x0 < 3 * H && den.reduce((n, i) => n + i.t.trim().length, 0) <= 4) issues.overlines++;
      } else if (!num.length && !den.length && sameRow.length >= 1) {
        // A plain line inside a line of text, judged by its height in that line: at the baseline a blank
        // to fill in; higher up a minus sign (or a bond such as C−H) when short, a dash when long.
        const tops = sameRow.map((i) => i.top).sort((a, b) => a - b), bots = sameRow.map((i) => i.bottom).sort((a, b) => a - b);
        const top = tops[Math.floor(tops.length / 2)], bottom = bots[Math.floor(bots.length / 2)];
        const rel = (y - top) / Math.max(1, bottom - top);
        const rbl = sameRow.map((i) => i.bl).sort((a, b) => a - b)[Math.floor(sameRow.length / 2)];
        const sym = y > rbl - 0.2 * H || rel > 0.8 ? "____" : x1 - x0 <= 1.2 * H ? "−" : "—";
        const rcy = sameRow.map((i) => i.cy).sort((a, b) => a - b)[Math.floor(sameRow.length / 2)];
        live.push({ t: sym, x: x0, w: x1 - x0, h: H, cy: rcy, bl: rbl, top: rcy - 0.3 * H, bottom: rcy + 0.3 * H, synthetic: true });
        stats.drawnSigns++;
      } else if (num.length && !den.length) {
        // text above only: an underline (emphasis)
      }
    }

    // Lines: group what's left by vertical position; small items become powers/subscripts of their row.
    const rows = [];
    const isLarge = (i) => i.h > 1.3 * H && !i.synthetic;
    const bigItems = live.filter((i) => i.h >= 0.8 * H || i.synthetic);
    for (const i of [...bigItems.filter((i) => !isLarge(i)).sort((a, b) => a.bl - b.bl), ...bigItems.filter(isLarge)]) {
      // Large operators (display Σ, ∫) come from symbol fonts whose baselines are unreliable: match
      // them to a line by their centre instead.
      const large = i.h > 1.3 * H && !i.synthetic;
      const midCy = (r) => { const c = r.items.filter((b) => !b.large).map((b) => b.cy).sort((a, b) => a - b); return c[Math.floor(c.length / 2)]; };
      const row = large
        ? rows.filter((r) => r.items.some((b) => !b.large) && Math.abs(midCy(r) - i.cy) < 0.8 * H).sort((a, b) => Math.abs(midCy(a) - i.cy) - Math.abs(midCy(b) - i.cy))[0]
        : rows.find((r) => Math.abs(r.bl - i.bl) < 0.45 * H);
      if (large) i.large = true;
      if (row) row.items.push(i); else rows.push({ bl: i.bl, items: [i] });
    }
    for (const i of live.filter((i) => i.h < 0.8 * H && !i.synthetic)) {
      let best = null;
      for (const r of rows) if (!best || Math.abs(r.bl - i.bl) < Math.abs(best.bl - i.bl)) best = r;
      // Limits under/over a symbol (lim, Σ, ∫) sit further away: allow it when directly under/over one.
      const cx = i.x + i.w / 2;
      const host = rows
        .filter((r) => r.items.some((b) => (b.h >= 0.8 * H || b.synthetic) && cx >= b.x - 0.2 * H && cx <= b.x + b.w + 0.2 * H && Math.abs(b.cy - i.cy) < 0.6 * H + b.h))
        .sort((a, b) => Math.abs(a.bl - i.bl) - Math.abs(b.bl - i.bl))[0];
      if (best && Math.abs(best.bl - i.bl) < 0.9 * H) best.items.push(i);
      else if (host) host.items.push(i);
      else rows.push({ bl: i.bl, items: [i] });
    }
    rows.sort((a, b) => a.bl - b.bl);
    const text = rows.map((r) => joinGroup(r.items, H)).filter(Boolean).join("\n");
    return { text, issues, stats };
  }
  window.__studyosExtractPage = extractPage;
  window.__studyosLineTools = { darkMask, rules, strokedEnds, hook };
  if (!cfg.documentId) return;

  const state = (window.__studyosReextract = { done: 0, total: 0, errors: [], result: null, finished: false });
  try {
    const all = await (await fetch(`/api/documents/${cfg.documentId}/pages`)).json();
    const glyphs = (await (await fetch(`/api/ebooks/${cfg.documentId}/glyphs`)).json()).map || {};
    const seqs = all.map((p) => p.page).filter((s) => s >= (cfg.from || 1) && s <= (cfg.to || Infinity));
    state.total = seqs.length;
    const out = [];
    for (const seq of seqs) {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:1400px";
      frame.src = `/api/ebooks/${cfg.documentId}/pages/${seq}/view`;
      document.body.appendChild(frame);
      try {
        await new Promise((res, rej) => { frame.onload = res; frame.onerror = rej; setTimeout(() => rej(new Error("timeout")), 20000); });
        const d = frame.contentDocument;
        // Measure only once every font the page uses has loaded (positions depend on glyph widths).
        const families = new Set([...d.querySelectorAll("span")].map((el) => (d.defaultView.getComputedStyle(el).fontFamily.split(",")[0] || "").replace(/["']/g, "").trim()).filter(Boolean));
        await Promise.all([...families].map((f) => d.fonts.load(`16px "${f}"`).catch(() => [])));
        await d.fonts.ready;
        const img = d.querySelector("img");
        if (img && !img.complete) await new Promise((r) => { img.onload = img.onerror = r; });
        await sleep(30); // (no requestAnimationFrame: it pauses in a background tab)
        const declared = new Set([...d.fonts].map((ff) => ff.family.replace(/["']/g, "")));
        const missing = [...families].filter((f) => declared.has(f) && ![...d.fonts].some((ff) => ff.family.replace(/["']/g, "") === f && ff.status === "loaded"));
        if (missing.length) throw new Error(`fonts not loaded: ${missing.slice(0, 3).join(", ")}`);
        const r = extractPage(d, img, glyphs);
        out.push({ seq, text: r.text, issues: r.issues, stats: r.stats });
      } catch (e) {
        state.errors.push(`${seq}: ${e?.message || e}`);
      } finally {
        frame.remove();
      }
      state.done++;
      await sleep(5);
    }
    window.__studyosReextracted = out;
    const sum = (k, g) => out.reduce((n, p) => n + (p[g][k] || 0), 0);
    state.result = {
      pages: out.length,
      fractions: sum("fractions", "stats"),
      roots: sum("roots", "stats"),
      flaggedPages: out.filter((p) => Object.values(p.issues).some((n) => n > 0)).length,
    };
    if (cfg.save) {
      const r = await fetch(`/api/ebooks/${cfg.documentId}/reextract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pages: out.map(({ seq, text, issues }) => ({ seq, text, issues })) }),
      });
      const saved = await r.json();
      state.result.saved = { verified: saved.verified, flagged: saved.flagged?.length };
    }
  } catch (e) {
    state.errors.push(String(e?.message || e));
  } finally {
    state.finished = true;
  }
})();
