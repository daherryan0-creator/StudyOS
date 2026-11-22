/*
 * StudyOS e-book image-notation audit (paste into a StudyOS tab at http://127.0.0.1:5173).
 *
 * Some notation exists only in a page's background image: root signs, bars over symbols, drawn minus
 * signs, fraction bars. The extracted text can't contain it, so a page could look clean while missing
 * a √. This loads each page as published (StudyOS's own sandboxed view), finds thin horizontal rules in
 * the image, relates each to the text around it, and saves counts per page to StudyOS, which keeps
 * affected pages out of AI answers. Everything stays on this Mac; nothing is printed but counts.
 *
 * Usage: window.STUDYOS_AUDIT = { documentId: 38 }; then run. Progress: window.__studyosAudit.
 */
(async () => {
  const { documentId, from = 1, to = Infinity } = window.STUDYOS_AUDIT || {};
  const state = (window.__studyosAudit = { done: 0, total: 0, errors: [], result: null, finished: false });
  const api = "/api";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Thin horizontal dark runs in an image → [{y, x0, x1}] in image pixels. */
  function rules(dark, W, H, minLen) {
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
  /** A stroke leaning steadily down-left from the rule's left end: a root sign. */
  function hook(dark, W, H, r, span) {
    const xs = [];
    let x = r.x0;
    for (let dy = 1; dy < span * 2 && r.y + dy < H; dy++) {
      let found = -1;
      for (let k = Math.max(0, x - 4); k < Math.min(W, x + 2); k++) if (dark[(r.y + dy) * W + k]) { found = k; break; }
      if (found < 0) break;
      x = found;
      xs.push(x);
    }
    if (xs.length < span) return false;
    const body = xs.slice(2);
    return body[0] - body[body.length - 1] >= 0.2 * (body.length - 1);
  }

  async function auditPage(seq) {
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:1400px";
    frame.src = `${api}/ebooks/${documentId}/pages/${seq}/view`;
    document.body.appendChild(frame);
    try {
      await new Promise((res, rej) => { frame.onload = res; frame.onerror = rej; setTimeout(() => rej(new Error("timeout")), 20000); });
      const d = frame.contentDocument;
      await d.fonts?.ready;
      const img = d.querySelector("img");
      const zero = { radicals: 0, overlines: 0, inlineRules: 0, fractionBars: 0 };
      if (!img) return zero;
      if (!img.complete) await new Promise((r) => { img.onload = img.onerror = r; });
      if (!img.naturalWidth) return zero;
      const texts = [];
      for (const el of d.querySelectorAll("span, div")) {
        if ([...el.childNodes].some((n) => n.nodeType === 1 && n.textContent.trim())) continue;
        if (!el.textContent.trim()) continue;
        const b = el.getBoundingClientRect();
        if (b.width && b.height) texts.push(b);
      }
      const ir = img.getBoundingClientRect();
      const W = img.naturalWidth, H = img.naturalHeight;
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, W, H).data;
      const dark = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) dark[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2] < 110 ? 1 : 0;
      const sx = ir.width / W, sy = ir.height / H;
      const hs = texts.map((t) => t.height).sort((a, b) => a - b);
      const th = hs[Math.floor(hs.length / 2)] || 10; // text height (page px)
      const minLen = Math.max(6, Math.round((0.6 * th) / sx));
      const out = { ...zero };
      for (const r of rules(dark, W, H, minLen)) {
        const y = ir.top + r.y * sy, x0 = ir.left + r.x0 * sx, x1 = ir.left + r.x1 * sx;
        if (x1 - x0 > 25 * th) continue; // page-wide rules: layout, not notation
        const overlapX = (t) => Math.min(t.right, x1) - Math.max(t.left, x0) > 0.2 * Math.min(t.width, x1 - x0);
        const near = texts.filter((t) => overlapX(t) && Math.abs((t.top + t.bottom) / 2 - y) < 1.6 * th);
        const sameRow = texts.filter((t) => t.top < y && t.bottom > y && (Math.abs(t.right - x0) < th || Math.abs(t.left - x1) < th));
        if (!near.length && !sameRow.length) continue; // diagram, table or decoration
        if (hook(dark, W, H, r, Math.max(6, Math.round((0.5 * th) / sy)))) { out.radicals++; continue; }
        const above = near.some((t) => t.bottom <= y + 0.25 * th && t.bottom > y - 1.2 * th);
        const below = near.some((t) => t.top >= y - 0.25 * th && t.top < y + 1.2 * th);
        if (above && below) out.fractionBars++;
        else if (below) out.overlines++;
        else if (!above && sameRow.length >= 2) out.inlineRules++;
        // text above only: an underline (emphasis), not notation
      }
      return out;
    } finally {
      frame.remove();
    }
  }

  try {
    const pages = (await (await fetch(`${api}/documents/${documentId}/pages`)).json()).map((p) => p.page).filter((s) => s >= from && s <= to);
    state.total = pages.length;
    const results = {};
    for (const seq of pages) {
      try {
        results[String(seq)] = await auditPage(seq);
      } catch (e) {
        state.errors.push(`${seq}: ${e?.message || e}`);
      }
      state.done++;
      await sleep(10);
    }
    const r = await fetch(`${api}/ebooks/${documentId}/audit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pages: results }) });
    const saved = await r.json();
    const totals = Object.values(results).reduce((a, x) => { for (const k in x) a[k] = (a[k] || 0) + (x[k] ? 1 : 0); return a; }, {});
    state.result = { pagesWith: totals, flagged: saved.flagged?.length ?? saved };
  } catch (e) {
    state.errors.push(String(e?.message || e));
  } finally {
    state.finished = true;
  }
})();
