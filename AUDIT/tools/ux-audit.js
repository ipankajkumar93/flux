// Phase 5 UX probe (2026-12-16): paste into a page (or Runtime.evaluate) after a screen loads. Returns JSON:
// hs (horizontal overflow px), small44/small24 (controls under 44/24 px), unlabeled controls, lowc (text under WCAG AA contrast). Examples capped at 4 each.
(() => {
  const W = innerWidth, out = { hs: 0, hsEls: [], small44: 0, small24: 0, smallEx: [], unlabeled: 0, unlEx: [], lowc: 0, lowEx: [] };
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const desc = (el) => (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).filter(c=>!c.startsWith('svelte-')).slice(0, 2).join('.') : '') + ' "' + (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 30) + '"');
  if (document.documentElement.scrollWidth > W + 1) out.hs = document.documentElement.scrollWidth - W;
  const scrollerAnc = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  for (const el of document.querySelectorAll('body *')) { if (!vis(el)) continue; const r = el.getBoundingClientRect(); if (r.right > W + 1 && !scrollerAnc(el) && out.hsEls.length < 4 && el.children.length === 0) out.hsEls.push(desc(el) + '@' + Math.round(r.right)); }
  const ctrls = document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=switch], summary');
  for (const el of ctrls) {
    if (!vis(el)) continue;
    let tgt = el;
    if (el.matches('input[type=checkbox], input[type=radio]')) { const l = el.closest('label'); if (l) tgt = l; }
    const r = tgt.getBoundingClientRect();
    const inText = el.tagName === 'A' && getComputedStyle(el).display === 'inline';
    if (!inText && (r.width < 44 || r.height < 44)) { out.small44++; if (r.width < 24 || r.height < 24) { out.small24++; if (out.smallEx.length < 4) out.smallEx.push(desc(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); } }
    const name = (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title') || '').trim()
      || (el.labels && [...el.labels].map((l) => l.textContent).join('').trim())
      || (['BUTTON', 'A', 'SUMMARY'].includes(el.tagName) || el.getAttribute('role') ? el.textContent.trim() : '')
      || (el.closest('label') ? el.closest('label').textContent.trim() : '') || (el.getAttribute('placeholder') || '').trim();
    if (!name) { out.unlabeled++; if (out.unlEx.length < 4) out.unlEx.push(desc(el) + (el.id ? '#' + el.id : '')); }
  }
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const bgOf = (el) => { let acc = null; for (let p = el; p; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.backgroundImage !== 'none') return null; const c = parse(cs.backgroundColor); if (c && c[3] > 0) { if (c[3] >= 0.99) return acc ? [acc[0]*acc[3]+c[0]*(1-acc[3]), acc[1]*acc[3]+c[1]*(1-acc[3]), acc[2]*acc[3]+c[2]*(1-acc[3])] : c; acc = acc || c; } } return [255, 255, 255]; };
  const seen = new Set();
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (tw.nextNode()) { const n = tw.currentNode; if (!/[A-Za-z0-9]/.test(n.textContent)) continue; const el = n.parentElement; if (!el || seen.has(el) || !vis(el)) continue; seen.add(el);
    const cs = getComputedStyle(el); if (el.closest('[disabled], [aria-disabled=true], .disabled')) continue; let fg = parse(cs.color); const bg = bgOf(el); if (!fg || !bg) continue;
    let op = 1; for (let p = el; p; p = p.parentElement) op *= Number(getComputedStyle(p).opacity);
    const a = fg[3] * op; fg = [fg[0]*a+bg[0]*(1-a), fg[1]*a+bg[1]*(1-a), fg[2]*a+bg[2]*(1-a)];
    const L1 = lum(fg), L2 = lum(bg), cr = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700, large = px >= 24 || (bold && px >= 18.66);
    if (cr < (large ? 3 : 4.5)) { out.lowc++; if (out.lowEx.length < 4) out.lowEx.push(desc(el) + ' ' + cr.toFixed(2)); } }
  return JSON.stringify(out);
})()
