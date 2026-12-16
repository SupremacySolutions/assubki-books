// Receipt scene shared by nahw-receipt and seerah-receipt. The page sets window.SCENE:
//   { kicker, head(n) -> html headline, slip: header printed on the receipt, question: closing html }
// and data.js sets window.BOOKS (cheapest first). Optional per book: line (short receipt text), native, tag.
(async () => {
  const { prog, lerp, eOut, eIn, eInOut, eBack, clamp, $, el, fmt, set, words, rise, sky, LOGO } = K;
  const S = window.SCENE, B = window.BOOKS;                              // cheapest first, so the total climbs
  const N = B.length;
  const cum = B.reduce((a, b) => (a.push((a.at(-1) || 0) + b.price), a), []);
  const TOTAL = cum.at(-1);
  const money = (n) => `£${n.toFixed(2)}`;
  const world = $('world');
  const drawSky = sky($('sky'), 41);

  // ---------- timeline ----------
  const HOOK_END = 2.4;
  const PER = 1.9;                                     // one book each: slide in, price stamp, receipt line
  const LIST0 = HOOK_END, LIST1 = LIST0 + N * PER;
  const PAY = [LIST1, LIST1 + 3.0];                    // the total
  const GRID = [PAY[1] - 0.2, PAY[1] + 3.8];
  const END = [GRID[1] - 0.2, GRID[1] + 2.9];
  window.DURATION = +END[1].toFixed(2);

  // ---------- hook: headline + fan of the six covers at frame 0 ----------
  const kick = el('div', 'layer kicker', S.kicker, world); kick.style.top = '160px';
  const head = el('div', 'layer display', S.head(N), world); head.id = 'head';
  const hw = words(head);
  const fan = B.map((b) => { const c = el('div', 'cover fan', null, world); c.style.backgroundImage = `url(/${b.cover})`; return c; });

  function hookAt(t) {
    const on = t < HOOK_END + 0.5;
    head.style.display = on ? '' : 'none';
    const out = eInOut(prog(t, HOOK_END - 0.45, 0.5));
    set(kick, 1 - eOut(prog(t, PAY[0] - 0.3, 0.3)) + eOut(prog(t, GRID[0], 0.3)));
    if (on) {
      set(head, 1 - eOut(prog(t, HOOK_END - 0.55, 0.4)), `translateY(${-30 * eOut(prog(t, HOOK_END - 0.55, 0.4))}px) scale(${lerp(1.05, 1, eOut(prog(t, 0, 0.6)))})`);
      rise(hw, t, -0.9, 0.05, 0.45);                    // already readable at frame 0
    }
    fan.forEach((c, i) => {
      if (t >= HOOK_END + 0.05) { c.style.display = 'none'; return; }
      c.style.display = '';
      const spread = eOut(prog(t, -0.3, 1.3));
      const k = i - (N - 1) / 2;
      const ang = k * lerp(3, 8, spread), x = k * lerp(40, 118, spread), y = Math.abs(k) * lerp(6, 22, spread);
      // fan sweeps out to the left; the first book becomes the card
      const lx = 415 + x, ly = 505 + y;
      c.style.zIndex = i === 0 ? 20 : N - i;
      const tx = i === 0 ? lerp(lx, 415, out) : lerp(lx, lx - 1100, eIn(prog(t, HOOK_END - 0.5 + i * 0.03, 0.45)));
      const ty = i === 0 ? lerp(ly, 225 + 462 - 350, out) : ly;
      c.style.left = tx + 'px'; c.style.top = ty + 'px';
      c.style.transformOrigin = '50% 100%';
      c.style.transform = `rotate(${lerp(ang, 0, i === 0 ? out : 0)}deg) scale(${i === 0 ? lerp(1, 1.32, out) : 1}) translateY(${Math.sin(t * 2 + i) * 6}px)`;
    });
  }

  // ---------- one book at a time, adding up on the receipt ----------
  const card = el('div', null, '<div class="cover"></div><div id="stamp"></div>', world); card.id = 'card';
  const face = card.firstChild, stamp = card.lastChild;
  const ghost = el('div', 'cover', null, world); ghost.style.cssText += 'width:330px;height:462px;left:375px;top:225px';
  const title = el('div', 'layer display', '', world); title.id = 'title';
  const native = el('div', 'layer ar', '', world); native.id = 'native';
  const by = el('div', 'layer', '', world); by.id = 'by';

  const rc = el('div', null, `<div class="hd">${S.slip}</div>${B.map((b) => `<div class="ln"><span>${b.line || b.title}</span><span class="dots"></span><b>${money(b.price)}</b></div>`).join('')}<div class="tot"><span>TOTAL</span><span></span></div>`, world);
  rc.id = 'receipt';
  const lines = [...rc.querySelectorAll('.ln')], totEl = rc.querySelector('.tot span:last-child');

  const itemAt = (t) => Math.min(N - 1, Math.floor((t - LIST0) / PER));

  function listAt(t) {
    const on = t >= LIST0 - 0.01 && t < PAY[0] + 0.6;
    [card, ghost, title, native, by].forEach((e) => (e.style.display = on ? '' : 'none'));
    if (!on) return;
    const i = Math.max(0, itemAt(t)), a = LIST0 + i * PER, b = B[i];
    const leave = eInOut(prog(t, PAY[0] - 0.1, 0.5));  // last card pushes out when the total arrives
    // push: the new cover slides in from the right while the previous one leaves to the left
    const p = i === 0 ? 1 : eInOut(prog(t, a, 0.5));
    face.style.backgroundImage = `url(/${b.cover})`;
    const bob = Math.sin(t * 1.8) * 8;
    card.style.transform = `translateX(${(1 - p) * 760 - leave * 900}px) translateY(${bob}px) rotate(${(1 - p) * 10 + Math.sin(t * 1.1) * 1.2}deg)`;
    if (i > 0 && p < 1) {
      ghost.style.display = ''; ghost.style.backgroundImage = `url(/${B[i - 1].cover})`;
      ghost.style.transform = `translateX(${-p * 900}px) translateY(${bob}px) rotate(${-p * 10}deg)`;
    } else ghost.style.display = 'none';
    // price stamp slams onto the cover once it has landed
    const s = prog(t, a + (i === 0 ? 0.1 : 0.4), 0.45);
    stamp.textContent = fmt(b.price);
    stamp.style.opacity = clamp(s * 5);
    stamp.style.transform = `scale(${lerp(1.8, 1, clamp(eBack(s), 0, 1.2))}) rotate(${lerp(-30, -8, eOut(s))}deg)`;
    // details push with the card
    title.textContent = b.title; native.textContent = b.native || ''; by.textContent = b.tag; by.style.top = b.native ? '' : '800px';   // no Arabic title: tag moves up
    [title, native, by].forEach((e, k) => {
      const d = i === 0 ? eOut(prog(t, a + 0.05 + k * 0.08, 0.4)) : eOut(prog(t, a + 0.15 + k * 0.08, 0.4));
      set(e, d * (1 - leave), `translateX(${(1 - d) * 200 - leave * 900}px)`);
    });
  }

  function receiptAt(t) {
    const on = t < GRID[0] + 0.6;   // the empty slip is there from frame 0: "TOTAL £?" sets up the payoff
    rc.style.display = on ? '' : 'none'; if (!on) return;
    const up = eOut(prog(t, -0.6, 0.7));
    const down = eIn(prog(t, GRID[0], 0.55));
    rc.style.transform = `translateY(${(1 - up) * 700 + down * 900}px) rotate(${-0.8 + Math.sin(t * 0.9) * 0.4}deg)`;
    rc.style.opacity = up;
    let paid = 0;
    lines.forEach((ln, k) => {
      const at = LIST0 + k * PER + (k === 0 ? 0.25 : 0.55);   // line prints just after the stamp
      const pr = prog(t, at, 0.35);
      ln.style.clipPath = `inset(0 ${(1 - eOut(pr)) * 100}% 0 0)`;
      ln.style.color = t < at + 0.6 && pr > 0 ? '#a5741a' : '';
      // total counts up over 0.4 s after each line
      paid += B[k].price * eOut(prog(t, at + 0.1, 0.4));
    });
    totEl.textContent = t < LIST0 + 0.35 ? '£ ?' : money(Math.round(paid * 100) / 100);
    const pulse = Math.max(...lines.map((_, k) => { const at = LIST0 + k * PER + (k === 0 ? 0.25 : 0.55) + 0.1; return t > at && t < at + 0.5 ? Math.sin(((t - at) / 0.5) * Math.PI) : 0; }));
    const fin = t > PAY[0] ? Math.sin(clamp((t - PAY[0] - 0.15) / 0.5) * Math.PI) : 0;
    totEl.style.display = 'inline-block';
    totEl.style.transform = `scale(${1 + pulse * 0.12 + fin * 0.25})`;
  }

  // ---------- payoff: the total, big ----------
  const pay = el('div', 'layer', null, world); pay.style.cssText += 'top:0;height:960px';
  const bigK = el('div', 'layer kicker', `All ${N} books`, pay); bigK.id = 'big-k';
  const big = el('div', 'layer', fmt(TOTAL), pay); big.id = 'big';
  const bigS = el('div', 'layer display', `That's ${fmt(Math.round((TOTAL / N) * 100) / 100)} a book`, pay); bigS.id = 'big-s';
  const bigA = el('div', 'layer', 'Prices from assubkibooks.co.uk', pay); bigA.id = 'big-a';
  function payAt(t) {
    const [a, b] = PAY; const on = t > a && t < b + 0.1; pay.style.display = on ? '' : 'none'; if (!on) return;
    const o = 1 - eIn(prog(t, b - 0.3, 0.3));
    set(bigK, eOut(prog(t, a + 0.1, 0.3)) * o);
    const s = prog(t, a + 0.25, 0.5);
    set(big, clamp(s * 4) * o, `scale(${lerp(1.6, 1, clamp(eBack(s), 0, 1.2)) + Math.sin(t * 3) * 0.01})`);
    const s2 = eOut(prog(t, a + 0.75, 0.45)); set(bigS, s2 * o, `translateY(${(1 - s2) * 30}px)`);
    set(bigA, eOut(prog(t, a + 1.1, 0.45)) * o);
  }

  // ---------- all six + the question ----------
  const grid = el('div', 'layer', null, world); grid.style.cssText += 'top:0;height:1920px';
  const tiles = B.map((b, i) => {
    const c = el('div', 'cover tile', null, grid); c.style.backgroundImage = `url(/${b.cover})`;
    c.style.left = `${110 + (i % 3) * 300}px`; c.style.top = `${250 + Math.floor(i / 3) * 400}px`; return c;
  });
  const q = el('div', 'layer display q', S.question, grid); const qw = words(q);
  const qs = el('div', 'layer q-sub', 'Tell us in the comments<span class="chev"></span>', grid);
  function gridAt(t) {
    const [a, b] = GRID; const on = t > a && t < b; grid.style.display = on ? '' : 'none'; if (!on) return;
    grid.style.opacity = 1 - eIn(prog(t, b - 0.4, 0.4));
    kick.innerHTML = S.kicker;
    tiles.forEach((c, i) => {
      const p = eBack(prog(t, a + 0.1 + i * 0.1, 0.5));
      c.style.opacity = clamp(prog(t, a + 0.1 + i * 0.1, 0.15));
      c.style.transform = `translateY(${(1 - clamp(p)) * -120 + Math.sin(t * 2 + i) * 6}px) rotate(${(1 - clamp(p)) * (i % 2 ? 8 : -8)}deg) scale(${lerp(0.7, 1, clamp(p, 0, 1.1))})`;
    });
    const qa = a + 0.8; set(q, t > qa ? 1 : 0); rise(qw, t, qa, 0.07, 0.45);
    const sa = qa + 0.9; const sp = eOut(prog(t, sa, 0.4));
    set(qs, sp, `translateY(${(1 - sp) * 30 + (t > sa ? Math.sin((t - sa) * 6) * 6 : 0)}px)`);
  }

  // ---------- end card ----------
  const en = el('div', 'layer', null, world); en.style.cssText += 'top:0;height:1920px';
  const logo = el('div', null, LOGO, en); logo.id = 'end-logo';
  const et = el('div', 'layer display', 'As-Subkī Books', en); et.style.cssText += 'top:820px;font-size:100px';
  const ea = el('div', 'layer ar', 'مكتبة السبكي', en); ea.style.cssText += 'top:950px;font-size:66px;color:var(--silver)';
  const eu = el('div', 'layer', '<span class="pill" style="background:#eef2fa;color:#0e2a55;font-weight:600">assubkibooks.co.uk</span>', en); eu.style.top = '1090px';
  const eg = el('div', 'layer', 'Posted across the UK · collect in Leicester', en); eg.style.cssText += 'top:1220px;font-size:38px;color:var(--silver)';
  function endAt(t) {
    const [a] = END; const on = t >= a; en.style.display = on ? '' : 'none'; if (!on) return;
    set(kick, 1 - eOut(prog(t, a, 0.3)));
    const l = eOut(prog(t, a, 0.9)); logo.style.opacity = clamp(prog(t, a, 0.3));
    logo.style.transform = `rotate(${(1 - l) * -140 + (t - a) * 6}deg) scale(${lerp(0.3, 1, eBack(prog(t, a, 0.8)))})`;
    const e1 = eOut(prog(t, a + 0.3, 0.5)); set(et, e1, `translateY(${(1 - e1) * 40}px)`);
    const e2 = eOut(prog(t, a + 0.45, 0.5)); set(ea, e2, `translateY(${(1 - e2) * 40}px)`);
    const e3 = eBack(prog(t, a + 0.7, 0.5)); set(eu, clamp(e3), `scale(${Math.max(0.01, e3)})`);
    set(eg, eOut(prog(t, a + 1.0, 0.5)));
  }

  window.seek = (t) => { drawSky(t); hookAt(t); listAt(t); receiptAt(t); payAt(t); gridAt(t); endAt(t); };
  await K.fontsReady();
  window.seek(0);
  window.ready = true;
})();
