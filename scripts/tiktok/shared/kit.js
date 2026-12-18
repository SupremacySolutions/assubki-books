// Shared helpers for deterministic scenes: everything is a pure function of t.
window.K = (() => {
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const prog = (t, a, d) => clamp((t - a) / d);
  const lerp = (a, b, x) => a + (b - a) * x;
  const eOut = (x) => 1 - Math.pow(1 - x, 3);
  const eIn = (x) => x * x * x;
  const eInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const eBack = (x) => { const c1 = 1.7, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
  /** 0 before a, rises over fi, holds, falls over fo ending at b. */
  const life = (t, a, b, fi = 0.4, fo = 0.35) => (t < a || t > b ? 0 : Math.min(eOut(prog(t, a, fi)), 1 - eIn(prog(t, b - fo, fo))));
  function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, html, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; if (parent) parent.append(e); return e; };
  const fmt = (n) => (Number.isInteger(n) ? `£${n}` : `£${n.toFixed(2)}`);

  function set(e, o, tf = '') { e.style.opacity = o; e.style.visibility = o > 0.002 ? 'visible' : 'hidden'; e.style.transform = tf; }

  /** Wrap each word in .w so it can be revealed one by one. */
  function words(e) {
    const walk = (node) => [...node.childNodes].forEach((n) => {
      if (n.nodeType === 3) {
        const frag = document.createDocumentFragment();
        n.textContent.split(/(\s+)/).forEach((w) => { if (!w) return; if (/^\s+$/.test(w)) frag.append(w); else el('span', 'w', null, frag).textContent = w; });
        n.replaceWith(frag);
      } else if (n.nodeType === 1 && n.tagName !== 'BR') walk(n);
    });
    walk(e); return [...e.querySelectorAll('.w')];
  }
  /** Word-by-word rise. `from` < 0 means the words are already in at t = 0 (no empty first frame). */
  function rise(ws, t, a, stagger = 0.06, dur = 0.45) {
    ws.forEach((s, i) => { const p = eOut(prog(t, a + i * stagger, dur)); s.style.opacity = p; s.style.transform = `translateY(${(1 - p) * 40}px)`; s.style.filter = p < 1 ? `blur(${(1 - p) * 8}px)` : ''; });
  }

  /** Average colour of an image, darkened for a spine. */
  async function spineColour(src) {
    const img = new Image(); img.src = src; await img.decode();
    const c = document.createElement('canvas'); c.width = 24; c.height = 36; const g = c.getContext('2d'); g.drawImage(img, 0, 0, 24, 36);
    const d = g.getImageData(0, 0, 24, 36).data; let r = 0, gg = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { const l = d[i] + d[i + 1] + d[i + 2]; if (l > 690) continue; r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
    const k = 0.62 / Math.max(1, n);
    return `rgb(${Math.round(r * k)},${Math.round(gg * k)},${Math.round(b * k)})`;
  }

  /** Build a row of n spines. Returns the spine elements. */
  function spines(parent, n, colour, w = 40, h = 300, numbered = true) {
    const row = el('div', 'spines', null, parent);
    return { row, list: Array.from({ length: n }, (_, i) => { const s = el('div', 'spine', numbered ? `<span>${i + 1}</span>` : '', row); s.style.cssText = `width:${w}px;height:${h}px;--c:${colour};font-size:${Math.round(w * 0.5)}px`; return s; }) };
  }
  /** Spines drop in one after another starting at a, each taking `each` seconds. Returns how many have landed. */
  function dropSpines(list, t, a, each = 0.06, dur = 0.38) {
    let landed = 0;
    list.forEach((s, i) => {
      const p = prog(t, a + i * each, dur); const k = eBack(p);
      s.style.opacity = clamp(p * 4); s.style.transform = `translateY(${(1 - k) * -260}px) rotate(${(1 - clamp(k)) * -14}deg)`;
      if (p >= 0.6) landed++;
    });
    return landed;
  }

  /** Deterministic drifting stars on a canvas. */
  function sky(canvas, seed = 7, n = 140) {
    const g = canvas.getContext('2d'); canvas.width = 1080; canvas.height = 1920; const r = rng(seed);
    const st = Array.from({ length: n }, () => [r() * 1080, r() * 1920, 0.6 + r() * 2.2, r() * 6.28, 0.3 + r() * 0.7]);
    return (t) => {
      g.clearRect(0, 0, 1080, 1920);
      for (const [x, y, s, ph, sp] of st) {
        const yy = ((y - t * 22 * sp) % 1920 + 1920) % 1920;
        g.globalAlpha = 0.25 + 0.45 * (0.5 + 0.5 * Math.sin(t * 1.7 * sp + ph));
        g.fillStyle = '#dfe8ff'; g.beginPath(); g.arc(x + Math.sin(t * 0.3 + ph) * 6, yy, s, 0, 6.283); g.fill();
      }
      g.globalAlpha = 1;
    };
  }

  const LOGO = '<svg viewBox="0 0 200 200" width="100%" height="100%"><path fill="#c3ccde" d="M100 73Q87.59 59.88 100 43Q112.41 59.88 100 73ZM119.09 80.91Q119.6 62.85 140.31 59.69Q137.15 80.4 119.09 80.91ZM127 100Q140.12 87.59 157 100Q140.12 112.41 127 100ZM119.09 119.09Q137.15 119.6 140.31 140.31Q119.6 137.15 119.09 119.09ZM100 127Q112.41 140.12 100 157Q87.59 140.12 100 127ZM80.91 119.09Q80.4 137.15 59.69 140.31Q62.85 119.6 80.91 119.09ZM73 100Q59.88 112.41 43 100Q59.88 87.59 73 100ZM80.91 80.91Q62.85 80.4 59.69 59.69Q80.4 62.85 80.91 80.91ZM113.78 66.74Q109.45 45.82 128.32 31.63Q131.63 55 113.78 66.74ZM133.26 86.22Q145 68.37 168.37 71.68Q154.18 90.55 133.26 86.22ZM133.26 113.78Q154.18 109.45 168.37 128.32Q145 131.63 133.26 113.78ZM113.78 133.26Q131.63 145 128.32 168.37Q109.45 154.18 113.78 133.26ZM86.22 133.26Q90.55 154.18 71.68 168.37Q68.37 145 86.22 133.26ZM66.74 113.78Q55 131.63 31.63 128.32Q45.82 109.45 66.74 113.78ZM66.74 86.22Q45.82 90.55 31.63 71.68Q55 68.37 66.74 86.22ZM86.22 66.74Q68.37 55 71.68 31.63Q90.55 45.82 86.22 66.74Z"/><path fill="#eef2fa" d="M100 76L104.21 89.84L116.97 83.03L110.16 95.79L124 100L110.16 104.21L116.97 116.97L104.21 110.16L100 124L95.79 110.16L83.03 116.97L89.84 104.21L76 100L89.84 95.79L83.03 83.03L95.79 89.84Z"/></svg>';

  async function fontsReady() {
    for (const f of ['600 40px Spectral', '400 40px Spectral', '400 40px Naskh', '600 40px Naskh', '400 40px Plex', '500 40px Plex', '600 40px Plex']) await document.fonts.load(f, 'Aaā ابت');
    await document.fonts.ready;
  }

  return { clamp, prog, lerp, eOut, eIn, eInOut, eBack, life, rng, $, el, fmt, set, words, rise, spineColour, spines, dropSpines, sky, LOGO, fontsReady };
})();
