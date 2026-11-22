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
    for (let i = 0; i < W * H; i++) dark[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2] < 110 ? 1 : 0;
    return { dark, W, H };
  }
  function rules({ dark, W, H }, minLen) {
    const out = [];
    for (let y = 4; y < H - 4; y++) {
      let x = 0;
      while (x < W) {
        if (!dark[y * W + x]) { x++; continue; }
        const x0 = x;
        while (x < W && dark[y * W + x]) x++;
        if (x - x0 < minLen) continue;
        let above = 0, below = 0;
        for (let k = x0; k < x; k++) { above += dark[(y - 4) * W + k]; below += dark[(y + 4) * W + k]; }
        if (above / (x - x0) < 0.3 && below / (x - x0) < 0.3) out.push({ y, x0, x1: x });
      }
    }
    const merged = [];
    for (const r of out.sort((a, b) => a.y - b.y || a.x0 - b.x0))
      if (!merged.some((m) => Math.abs(m.y - r.y) <= 3 && Math.abs(m.x0 - r.x0) <= 3)) merged.push(r);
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
    const body = xs.slice(2);
    const lean = (body[0] - body[body.length - 1]) / Math.max(1, body.length - 1);
    return lean >= 0.15 && lean <= 0.55 ? 1 : lean > 0.55 && lean <= 0.8 ? 0.5 : 0;
  }

  /**
   * The page image holds only drawn graphics (text is in the text layer), so a fraction bar has clean
   * ends. Returns "arrow" (diagonal strokes: arrowhead/barb), "grid" (a vertical line crossing: table)
   * or null (clean: may be a fraction bar).
   */
  function strokedEnds({ dark, W, H }, r, reach) {
    let kind = null;
    for (const [xa, xb] of [[r.x0 - 2, r.x0 + reach], [r.x1 - reach, r.x1 + 2]]) {
      const xs = [];
      for (let y = r.y - reach; y <= r.y + reach; y++) {
        if (Math.abs(y - r.y) <= 2 || y < 0 || y >= H) continue;
        for (let x = Math.max(0, xa); x < Math.min(W, xb); x++) if (dark[y * W + x]) xs.push(x);
      }
      if (xs.length < reach) continue;
      // Strokes in one column: a table/grid line crossing. Spread across columns: an arrowhead or barb.
      if (Math.max(...xs) - Math.min(...xs) > 3) return "arrow";
      kind = "grid";
    }
    return kind;
  }

  /** Join a small group of items (a numerator, a radicand) into one line, keeping powers and subscripts. */
  function joinGroup(list, H) {
    if (!list.length) return "";
    const big = list.filter((i) => i.h >= 0.8 * H);
    const base = big.length ? big.map((i) => i.cy).sort((a, b) => a - b)[Math.floor(big.length / 2)] : list[0].cy;
    let s = "", prevEnd = null;
    for (const i of [...list].sort((a, b) => a.x - b.x)) {
      const kind = i.h < 0.8 * H && !i.synthetic ? (i.cy < base - 0.12 * H ? "sup" : i.cy > base + 0.12 * H ? "sub" : "") : "";
      const piece = kind === "sup" ? `^(${i.t.trim()})` : kind === "sub" ? `_(${i.t.trim()})` : i.t;
      s += (prevEnd !== null && i.x - prevEnd > 0.18 * H && !kind ? " " : "") + piece;
      prevEnd = i.x + i.w;
    }
    return s.replace(/\s+/g, " ").trim();
  }

  function extractPage(doc, img) {
    const items = [];
    for (const el of doc.querySelectorAll("span, div")) {
      if ([...el.childNodes].some((n) => n.nodeType === 1 && n.textContent.trim())) continue;
      const t = el.textContent;
      if (!t || !t.trim()) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const font = (doc.defaultView.getComputedStyle(el).fontFamily.split(",")[0] || "").replace(/["']/g, "").replace(/generic$/, "");
      const tt = t.replace(/[-]/g, (c) => `⟦${font}:${c.codePointAt(0).toString(16).toUpperCase()}⟧`);
      items.push({ t: tt, x: r.left, w: r.width, h: r.height, cy: r.top + r.height / 2, top: r.top, bottom: r.bottom });
    }
    const issues = { overlines: 0, inlineSigns: 0, rootIndexes: 0, ambiguousStrokes: 0, suspectStructures: 0 };
    // A rebuilt numerator, denominator or radicand that reads like prose (or runs long) probably swallowed
    // neighbouring text: keep the page flagged rather than trust the structure.
    const MATH_WORDS = /^(sin|cos|tan|sec|csc|cot|ln|log|exp|lim|arcsin|arccos|arctan|sinh|cosh|tanh)$/i;
    const suspect = (str) => (str.match(/[A-Za-z]{4,}/g) || []).filter((w) => !MATH_WORDS.test(w)).length >= 2 || str.length > 60;
    // Root-like strokes with no text beneath (diagram lines, cover art) drop nothing from the text: counted only.
    const stats = { fractions: 0, roots: 0, rootLikeWithoutText: 0 };
    if (!items.length) return { text: "", issues, stats };
    const hs = items.map((i) => i.h).sort((a, b) => a - b);
    const H = hs[Math.floor(hs.length / 2)] || 10;

    // Structural rules from the image, in page coordinates, narrowest first (inner structures first).
    const marks = [];
    if (img && img.naturalWidth) {
      const ir = img.getBoundingClientRect();
      const m = darkMask(img);
      const sx = ir.width / m.W, sy = ir.height / m.H;
      for (const r of rules(m, Math.max(6, Math.round((0.6 * H) / sx)))) {
        const y = ir.top + r.y * sy, x0 = ir.left + r.x0 * sx, x1 = ir.left + r.x1 * sx;
        if (x1 - x0 > 25 * H) continue;
        const h = hook(m, r, Math.max(6, Math.round((0.5 * H) / sy)));
        marks.push({ y, x0, x1, root: h === 1, rootLike: h === 0.5, ends: h ? null : strokedEnds(m, r, Math.max(4, Math.round((0.4 * H) / sy))) });
      }
    }
    marks.sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0));
    let live = items;
    const inside = (i, x0, x1) => i.x + i.w / 2 >= x0 - 0.2 * H && i.x + i.w / 2 <= x1 + 0.2 * H;
    for (const mk of marks) {
      const { y, x0, x1 } = mk;
      if (mk.root) {
        const rad = live.filter((i) => inside(i, x0, x1) && i.cy > y && i.cy < y + 1.5 * H);
        if (!rad.length) { stats.rootLikeWithoutText++; continue; }
        const idx = live.filter((i) => i.h < 0.8 * H && i.x + i.w <= x0 + 0.1 * H && i.x + i.w > x0 - 1.4 * H && i.cy > y - 0.4 * H && i.cy < y + 0.9 * H);
        if (idx.length) issues.rootIndexes++;
        const cy = rad.map((i) => i.cy).sort((a, b) => a - b)[Math.floor(rad.length / 2)];
        const radicand = joinGroup(rad, H);
        if (suspect(radicand)) issues.suspectStructures++;
        const t = `${idx.length ? `[${joinGroup(idx, H)}]` : ""}√(${radicand})`;
        live = live.filter((i) => !rad.includes(i) && !idx.includes(i));
        live.push({ t, x: x0 - 0.6 * H, w: x1 - x0 + 0.6 * H, h: H, cy, top: y, bottom: Math.max(...rad.map((i) => i.bottom)), synthetic: true });
        stats.roots++;
        continue;
      }
      if (mk.rootLike) {
        if (live.some((i) => inside(i, x0, x1) && i.cy > y && i.cy < y + 1.5 * H)) issues.ambiguousStrokes++;
        continue;
      }
      const num = live.filter((i) => inside(i, x0, x1) && i.cy < y && i.cy > y - 1.5 * H && i.bottom <= y + 0.3 * H);
      const den = live.filter((i) => inside(i, x0, x1) && i.cy > y && i.cy < y + 1.5 * H && i.top >= y - 0.3 * H);
      const sameRow = live.filter((i) => i.top < y && i.bottom > y && (Math.abs(i.x + i.w - x0) < H || Math.abs(i.x - x1) < H));
      if (mk.ends === "grid") continue; // a table line: nothing missing from the text
      if (mk.ends === "arrow") {
        // A drawn arrow, not a fraction: with text beside or around it, a sign is missing from the text.
        if (sameRow.length >= 1 || (num.length && den.length)) issues.inlineSigns++;
        continue;
      }
      if (num.length && den.length) {
        live = live.filter((i) => !num.includes(i) && !den.includes(i));
        const top = joinGroup(num, H), bottom = joinGroup(den, H);
        if (suspect(top) || suspect(bottom)) issues.suspectStructures++;
        live.push({ t: `(${top})/(${bottom})`, x: x0, w: x1 - x0, h: H, cy: y, top: y - H / 2, bottom: y + H / 2, synthetic: true });
        stats.fractions++;
      } else if (den.length && !num.length) {
        // A bar over something: an average or conjugate bar when short, a table/box rule when long.
        if (x1 - x0 < 3 * H && den.reduce((n, i) => n + i.t.trim().length, 0) <= 4) issues.overlines++;
      } else if (!num.length && !den.length && sameRow.length >= 2) {
        issues.inlineSigns++; // a minus sign or dash drawn in the image, inside a line of text
      } else if (num.length && !den.length) {
        // text above only: an underline (emphasis)
      }
    }

    // Lines: group what's left by vertical position; small items become powers/subscripts of their row.
    const rows = [];
    for (const i of live.filter((i) => i.h >= 0.8 * H || i.synthetic).sort((a, b) => a.cy - b.cy)) {
      const row = rows.find((r) => Math.abs(r.cy - i.cy) < 0.45 * H);
      if (row) row.items.push(i); else rows.push({ cy: i.cy, items: [i] });
    }
    for (const i of live.filter((i) => i.h < 0.8 * H && !i.synthetic)) {
      let best = null;
      for (const r of rows) if (!best || Math.abs(r.cy - i.cy) < Math.abs(best.cy - i.cy)) best = r;
      if (best && Math.abs(best.cy - i.cy) < 0.9 * H) best.items.push(i); else rows.push({ cy: i.cy, items: [i] });
    }
    rows.sort((a, b) => a.cy - b.cy);
    const text = rows.map((r) => joinGroup(r.items, H)).filter(Boolean).join("\n");
    return { text, issues, stats };
  }
  window.__studyosExtractPage = extractPage;
  if (!cfg.documentId) return;

  const state = (window.__studyosReextract = { done: 0, total: 0, errors: [], result: null, finished: false });
  try {
    const all = await (await fetch(`/api/documents/${cfg.documentId}/pages`)).json();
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
        const r = extractPage(d, img);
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
