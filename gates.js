/* Gatehouse gates: the thirteen gates, shared by the standalone app (iframe driver)
   and the command-line runner (Chrome DevTools driver). One implementation, two drivers.

   A driver owns navigation and viewport; this module owns measurement. Every phase
   starts right after a load, so a driver that loses its JavaScript context on reload
   (a real page) can still run the whole plan.

   Honesty rules are unchanged: gate states are PASS | FAIL | NOT-RUN, NOT-RUN is never
   a pass, a run with any NOT-RUN is INCOMPLETE, and a check with no evidence is forced
   to NOT-RUN by Core.normalizeCheck. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.GatehouseGates = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';
  const Core = root.GatehouseCore || (typeof require === 'function' ? require('./core.js') : null);
  const RTL = ['ar', 'he', 'fa', 'ur'];
  const wait = ms => new Promise(r => setTimeout(r, ms));

  /* ---------------- helpers bound to a driver env ---------------- */
  function makeHelpers(env) {
    const plan = env.plan;
    const q = (doc, sel) => { try { return sel ? doc.querySelector(sel) : null; } catch (e) { return null; } };
    const qa = (doc, sel) => { try { return sel ? Array.from(doc.querySelectorAll(sel)) : []; } catch (e) { return []; } };
    const visible = el => {
      if (!el || !el.ownerDocument) return false;
      const win = el.ownerDocument.defaultView || env.win();
      const cs = win.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    function pointer(win, el, type, x, y, pointerType) {
      el.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, composed: true,
        clientX: x, clientY: y, pointerId: 7, pointerType: pointerType || 'mouse', isPrimary: true,
        buttons: type === 'pointerup' ? 0 : 1 }));
    }
    async function tap(win, el) {
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      await wait(20);
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      pointer(win, el, 'pointerdown', x, y, 'touch');
      pointer(win, el, 'pointerup', x, y, 'touch');
      el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      await wait(60);
      return true;
    }
    async function drag(win, el, fromRatio, toRatio, pointerType) {
      const r = el.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const x0 = r.left + r.width * fromRatio, x1 = r.left + r.width * toRatio;
      pointer(win, el, 'pointerdown', x0, y, pointerType);
      for (let i = 1; i <= 8; i++) {
        pointer(win, el, 'pointermove', x0 + (x1 - x0) * i / 8, y, pointerType);
        await wait(12);
      }
      pointer(win, el, 'pointerup', x1, y, pointerType);
      await wait(60);
    }
    async function typeText(win, el, text) {
      el.focus();
      const results = [];
      for (const ch of text) {
        el.dispatchEvent(new win.KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
        results.push(win.document.execCommand('insertText', false, ch));
        el.dispatchEvent(new win.KeyboardEvent('keyup', { key: ch, bubbles: true }));
        await wait(10);
      }
      await wait(40);
      return results;
    }
    async function gotoScreen(win, doc, screen) {
      if (!screen) return { el: null, nav: null, path: 'no screen declared in spec', shown: false };
      const steps = screen.nav ? String(screen.nav).split('>').map(x => x.trim()).filter(Boolean) : [];
      let nav = null;
      let path = steps.length ? steps.map(x => 'tap ' + x).join(' then ') : 'no nav selector: screen is judged where it is';
      if (steps.length) {
        const tapped = [];
        for (const sel of steps) {
          const el = q(doc, sel);
          if (!el) { tapped.push('missing: ' + sel); break; }
          await tap(win, el);
          tapped.push(sel);
          nav = el;
          await wait(120);
        }
        if (tapped.length !== steps.length) path += ' (stopped at ' + tapped[tapped.length - 1] + ')';
      }
      let el = q(doc, screen.selector);
      if (steps.length && !visible(el) && plan.back) {
        // The path may start from the app's main state while the app is on a pushed
        // screen; step back once with the spec's own back control and retry the path.
        const back = q(doc, plan.back);
        if (back && visible(back)) {
          await tap(win, back);
          await wait(250);
          for (const sel of steps) {
            const step = q(doc, sel);
            if (!step) break;
            await tap(win, step);
            await wait(150);
          }
          path += ' (retried after ' + plan.back + ')';
          el = q(doc, screen.selector);
        }
      }
      // A screen with no nav path is the page itself: it is judged where it is, so a
      // visible element counts as reached rather than as an unreachable screen.
      if (!steps.length && visible(el)) nav = el;
      return { el, nav, path, shown: visible(el) };
    }
    // A control's numeric value: a real input value, or the ARIA value of a custom
    // slider (role=slider with aria-valuenow). null when the control exposes neither,
    // which the caller must report as NOT-RUN rather than measure as zero.
    function controlValue(el) {
      if (!el) return null;
      const v = el.value !== undefined && el.value !== null && String(el.value).trim() !== '' ? Number(el.value) : NaN;
      if (Number.isFinite(v)) return v;
      const raw = el.getAttribute('aria-valuenow');
      if (raw !== null && String(raw).trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
      return null;
    }
    function controlRange(el) {
      const min = el.getAttribute('aria-valuemin') !== null ? Number(el.getAttribute('aria-valuemin')) : Number(el.min);
      const max = el.getAttribute('aria-valuemax') !== null ? Number(el.getAttribute('aria-valuemax')) : Number(el.max);
      return { min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 100 };
    }
    function renderedText(doc) {
      const parts = [doc.title || '', doc.body ? doc.body.innerText : ''];
      qa(doc, 'input,textarea').forEach(el => { if (visible(el)) parts.push(String(el.value || '')); });
      qa(doc, '[aria-label],[title]').forEach(el => {
        if (visible(el)) parts.push(el.getAttribute('aria-label') || '', el.getAttribute('title') || '');
      });
      return parts.join('\n');
    }
    function contrastScan(win, doc) {
      const failures = []; let checked = 0, skipped = 0;
      const els = Array.from(doc.body.querySelectorAll('*'));
      // Text drawn over a photo has no computed background to measure: the backdrop is
      // pixels. Those elements are skipped and counted, never guessed at.
      const imageRects = qa(doc, 'img').filter(visible).map(img => img.getBoundingClientRect());
      for (const el of els) {
        if (!visible(el)) continue;
        const directText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
        if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
        const textLike = el.tagName === 'TEXTAREA' ||
          (el.tagName === 'INPUT' && ['text', 'search', 'email', 'tel', 'url', 'password', 'number', ''].includes(el.type || 'text'));
        const isInput = textLike && String(el.value || '').trim();
        if (!directText && !isInput) continue;
        const own = el.getBoundingClientRect();
        const cx = own.left + own.width / 2, cy = own.top + own.height / 2;
        if (imageRects.some(r => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom)) { skipped += 1; continue; }
        const cs = win.getComputedStyle(el);
        const fg = Core.parseColor(cs.color);
        if (!fg) continue;
        const chain = [];
        let node = el;
        while (node && node !== doc.documentElement) { chain.unshift(node); node = node.parentElement; }
        let bg = { r: 255, g: 255, b: 255, a: 1 };
        let imageBackdrop = false;
        for (const n of chain) {
          const cs2 = win.getComputedStyle(n);
          const c = Core.parseColor(cs2.backgroundColor);
          if (c && c.a > 0) bg = Core.compositeOver(c, bg);
          else if (cs2.backgroundImage && cs2.backgroundImage !== 'none') imageBackdrop = true;
        }
        if (imageBackdrop) { skipped += 1; continue; }
        const ratio = Core.contrastRatio(fg, bg);
        const fontSize = parseFloat(cs.fontSize) || 16;
        const threshold = Core.contrastThreshold(fontSize, cs.fontWeight);
        checked++;
        if (ratio < threshold && failures.length < 12) {
          failures.push({ text: (el.innerText || el.value || '').trim().slice(0, 60),
            color: cs.color, background: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',
            ratio: Math.round(ratio * 100) / 100, threshold, fontSizePx: fontSize });
        }
      }
      return { checked, failures, skippedImageBackdrop: skipped };
    }
    function imageScan(win, doc) {
      const imgs = qa(doc, 'img').filter(visible);
      const origin0 = env.origin();
      return imgs.map(img => {
        const src = img.getAttribute('src') || '';
        const r = img.getBoundingClientRect();
        const origin = /^data:|^blob:/.test(src) ? 'local-data'
          : src.startsWith(origin0) || !/^https?:\/\//i.test(src) ? 'same-origin' : 'cross-origin-hotlink';
        let flat = null, variance = null, sample = 'unavailable';
        try {
          const c = doc.createElement('canvas'); c.width = 32; c.height = 32;
          const g = c.getContext('2d'); g.drawImage(img, 0, 0, 32, 32);
          const d = g.getImageData(0, 0, 32, 32).data;
          const means = [0, 0, 0];
          let opaque = 0;
          for (let i = 0; i < d.length; i += 4) {
            means[0] += d[i]; means[1] += d[i + 1]; means[2] += d[i + 2];
            if (d[i + 3] > 0) opaque++;
          }
          means.forEach((m, i) => means[i] = m / (d.length / 4));
          let v = 0;
          for (let i = 0; i < d.length; i += 4) v += Math.pow(d[i] - means[0], 2) + Math.pow(d[i + 1] - means[1], 2) + Math.pow(d[i + 2] - means[2], 2);
          // Nothing was drawn (all pixels transparent): the sample is unavailable, so the
          // image is neither called flat nor passed on this check.
          if (opaque === 0) { variance = null; flat = null; sample = 'empty (nothing drawn)'; }
          else { variance = Math.round(v / (d.length / 4)); flat = variance < 25; sample = 'ok'; }
        } catch (e) { flat = null; }
        const perf = (win.performance.getEntriesByName ? win.performance.getEntriesByName(img.src) : [])[0];
        const photoRequired = plan.images.photo ? img.matches(plan.images.photo) : false;
        const reasons = [];
        if (origin === 'cross-origin-hotlink') reasons.push('hotlinked cross-origin image');
        if (!(img.naturalWidth > 0 && img.naturalHeight > 0)) reasons.push('natural size is zero (broken image)');
        if (!(r.width >= 8 && r.height >= 8)) reasons.push('rendered area too small: ' + Math.round(r.width) + 'x' + Math.round(r.height));
        if (perf && perf.responseStatus && perf.responseStatus >= 400) reasons.push('request HTTP ' + perf.responseStatus);
        if (photoRequired && flat === true) reasons.push('flat placeholder where a photo is required (pixel variance ' + variance + ')');
        return { src: src.slice(0, 90), origin, natural: img.naturalWidth + 'x' + img.naturalHeight,
          rendered: Math.round(r.width) + 'x' + Math.round(r.height), variance, sample, photoRequired, reasons };
      });
    }
    // Screens in real DOM order, measured by document position (works for any build,
    // not only ones that wrap screens in <section>).
    function domScreenOrder(doc, screens) {
      const found = screens.map(s => ({ name: s.name, el: q(doc, s.selector) })).filter(x => x.el);
      found.sort((a, b) => {
        const rel = a.el.compareDocumentPosition(b.el);
        if (rel & 4 /* FOLLOWING */) return -1;
        if (rel & 2 /* PRECEDING */) return 1;
        return 0;
      });
      return { present: found.map(f => f.name), missing: screens.filter(s => !q(doc, s.selector)).map(s => s.name) };
    }
    // enter(): the driver has already loaded the target. Settle, then put the build into
    // the requested locale through its own control when the spec declares one.
    async function enter() {
      const win = env.win(), doc = env.doc();
      await wait(env.settleMs || 90);
      // A client-rendered build paints after load. Wait for content (bounded) instead of
      // judging an empty body: nothing is inferred, the wait is only for the paint.
      const deadline = Date.now() + (env.settleMax || 4000);
      while (Date.now() < deadline) {
        const body = doc && doc.body;
        if (body && (body.innerText || '').trim().length > 20) break;
        await wait(100);
      }
      // The build's own sign-in, so an authenticated journey can be judged. Every step
      // is a real tap or a real typing command on the app's own controls; a step whose
      // control is missing is recorded as such and the phase continues.
      let session = null;
      if ((plan.session || []).length && env.applySession !== false) {
        const applied = [];
        for (const step of plan.session) {
          const el = q(doc, step.selector);
          if (!el || !visible(el)) { applied.push('not-found: ' + step.action + ' ' + step.selector); continue; }
          if (step.action === 'type') { await typeText(win, el, step.value); applied.push('type ' + step.selector); }
          else if (step.action === 'key') {
            el.focus();
            for (const t of ['keydown', 'keypress', 'keyup']) {
              el.dispatchEvent(new win.KeyboardEvent(t, { key: step.key, code: step.key, bubbles: true, cancelable: true }));
            }
            applied.push('key ' + step.key + ' ' + step.selector);
          }
          else { await tap(win, el); applied.push('tap ' + step.selector); }
          await wait(400);
        }
        await wait(800);
        session = { steps: plan.session.length, applied, path: doc.location ? doc.location.pathname : null };
      }
      let localeSetup = null;
      const steps = env.locale && plan.localeSetup ? plan.localeSetup[env.locale] : null;
      if (steps && steps.length && env.applyLocaleSetup !== false) {
        const applied = [];
        for (const sel of steps) {
          const el = q(doc, sel);
          if (el && visible(el)) { await tap(win, el); await wait(250); applied.push(sel); }
          else applied.push('not-found: ' + sel);
        }
        localeSetup = { steps, applied, lang: doc.documentElement.lang, dir: doc.documentElement.dir };
      }
      return { win, doc, localeSetup, session };
    }
    async function waitForVisible(sel, ms) {
      const t0 = Date.now();
      let el = null;
      do {
        el = q(env.doc(), sel);
        if (visible(el)) return el;
        await wait(100);
      } while (Date.now() - t0 < (ms || 1200));
      return el;
    }
    return { env, plan, q, qa, visible, pointer, tap, drag, typeText, gotoScreen, controlValue, controlRange, waitForVisible,
      renderedText, contrastScan, imageScan, domScreenOrder, enter, wait,
      capture: label => env.capture(label), setViewport: vp => env.setViewport(vp),
      storageOf: () => env.storageOf(), storageKeys: () => (env.storageKeys ? env.storageKeys() : Object.keys({})),
      log: () => env.log() };
  }

  /* ---------------- phases ----------------
     Each phase: { id, locale: 'primary'|'secondary'|null, load: {...}, run(helpers, store) }
     load options: clear, seedInvalid, injectLocale, applyLocaleSetup, viewport: 'desktop'|'phone' */
  const PHASES = [];
  const NO_SCREEN_GATES = {
    scans: ['G1', 'G3', 'G5', 'G6', 'G7', 'G10', 'G11', 'G13'],
    input: ['G2'],
    'persist-actions': ['G4'],
    'persist-reload': ['G4'],
    'invalid-storage-0': ['G4'],
    'invalid-storage-1': ['G4'],
    destructive: ['G8', 'G9'],
    'first-run': ['G12']
  };
  function noScreens(checks, phaseId, locale, viewport) {
    const add = (gate, screen, loc, vp, check, state, measured, expected, fix, extra) => {
      checks.push(Object.assign({ gate, screen, loc, vp, check, state, measured, expected,
        fix: fix || null, screenshot: null, console: [], network: [] }, extra || {}));
    };
    for (const gate of NO_SCREEN_GATES[phaseId] || []) {
      add(gate, '-', locale, viewport, 'screen-declared', 'NOT-RUN',
        { screens: 0 }, 'at least one screen declared in the spec', null,
        { reason: 'the spec declares no ## Screens, so nothing can be driven or measured for this gate' });
    }
    return { checks, store: {} };
  }
  const add = (checks) => (gate, screen, locale, viewport, check, state, measured, expected, fix, extra) => {
    checks.push(Object.assign({ gate, screen, locale, viewport, check, state, measured, expected,
      fix: fix || null, screenshot: null, console: [], network: [] }, extra || {}));
  };

  PHASES.push({
    id: 'scans', locale: 'each', load: { clear: true, viewport: 'desktop' },
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const locale = h.env.locale;
      const desktop = plan.viewports[plan.viewports.length - 1];
      const entered = await h.enter();
      const win = entered.win, doc = entered.doc;
      if (!doc || !doc.body) {
        for (const id of Core.GATE_IDS) check(id, '-', locale, desktop.name, 'attach', 'NOT-RUN',
          { error: 'target DOM unreadable after load' }, 'readable DOM', null,
          { reason: 'cannot attach/read DOM in locale ' + locale });
        return { checks, store };
      }
      // G1 order, measured by document position
      const order = h.domScreenOrder(doc, plan.screens);
      const expectedOrder = plan.screens.map(s => s.name);
      const orderOk = JSON.stringify(order.present) === JSON.stringify(expectedOrder.filter(n => !order.missing.includes(n)));
      if (order.present.length < 2) {
        check('G1', '-', locale, desktop.name, 'screen-order', 'NOT-RUN',
          { domOrder: order.present, missing: order.missing, screensInDom: order.present.length },
          'two or more spec screens in the DOM at once, so their order can be measured', null,
          { reason: 'only ' + order.present.length + ' spec screen(s) in the DOM at once (single-screen app); DOM order cannot be measured, and it is not inferred' });
      } else {
        check('G1', '-', locale, desktop.name, 'screen-order', orderOk ? 'PASS' : 'FAIL',
          { domOrder: order.present, missing: order.missing },
          'screens present in spec order: ' + expectedOrder.join(' > '),
          'Render every spec screen in spec order; add the missing screen(s) and fix DOM/nav order.');
      }
      // G11 lang/dir for this locale
      const lang = doc.documentElement.lang, dir = doc.documentElement.dir;
      const expectedDir = RTL.includes(locale) ? 'rtl' : 'ltr';
      check('G11', '-', locale, desktop.name, 'lang-dir',
        (lang === locale && dir === expectedDir) ? 'PASS' : 'FAIL',
        { lang, dir, localeSetup: entered.localeSetup || null }, 'lang=' + locale + ' dir=' + expectedDir,
        'Set <html lang> and dir for the active locale on every locale switch and on load.');
      store.i18n = store.i18n || {};
      store.i18n[locale] = {};
      h.qa(doc, '[data-i18n]').forEach(el => { store.i18n[locale][el.getAttribute('data-i18n')] = el.textContent.trim(); });

      let logCursor = 0;
      for (const screen of plan.screens) {
        const navResult = await h.gotoScreen(win, doc, screen);
        const shot = navResult.shown ? await h.capture('G1-' + screen.name + '-' + locale + '-' + desktop.name) : { path: null, dataUrl: null, error: 'screen not shown' };
        if (!navResult.el || !navResult.nav) {
          check('G1', screen.name, locale, desktop.name, 'reachability', 'NOT-RUN',
            { navPathTried: navResult.path, screenPresent: !!navResult.el, navPresent: !!navResult.nav },
            'screen reachable via its nav control, screenshot captured', null,
            { reason: 'unreachable screen; nav path tried: ' + navResult.path });
        } else {
          check('G1', screen.name, locale, desktop.name, 'reachability+screenshot',
            (navResult.shown && (shot.dataUrl || shot.path)) ? 'PASS' : 'FAIL',
            { shown: navResult.shown, screenshot: shot.path, screenshotError: shot.error || null },
            'screen visible after tapping its nav control, screenshot captured',
            'Make the nav control show the screen and keep the screen renderable for capture.',
            { screenshot: shot.path, screenshotData: shot.dataUrl, screenshotNote: shot.note || null });
        }
        if (!navResult.shown) {
          for (const g of ['G3', 'G5', 'G6', 'G13']) {
            check(g, screen.name, locale, desktop.name, 'screen-scan', 'NOT-RUN',
              { navPathTried: navResult.path }, 'screen shown so it can be scanned', null,
              { reason: 'screen unreachable; scan cannot execute' });
          }
          continue;
        }
        const text = h.renderedText(doc);
        const numericHits = Core.scanNumericText(text);
        const storage = h.storageOf();
        const storageHits = Object.entries(storage).flatMap(([k, v]) =>
          Core.scanStorageValue(v).map(hit => Object.assign({ key: k }, hit)));
        check('G3', screen.name, locale, desktop.name, 'numeric-scan',
          (numericHits.length === 0 && storageHits.length === 0) ? 'PASS' : 'FAIL',
          { textHits: numericHits.slice(0, 8), storageHits, storage },
          'no NaN/null/undefined/Infinity/[object Object]/empty-unit in rendered text, inputs, aria, title; no null/NaN numeric storage fields',
          'Validate numeric state before rendering and before writing storage; render a real number with its unit.');
        const contrast = h.contrastScan(win, doc);
        check('G5', screen.name, locale, desktop.name, 'contrast',
          contrast.checked === 0 ? 'NOT-RUN' : (contrast.failures.length ? 'FAIL' : 'PASS'),
          contrast, 'ratio >= 4.5 for body text <24px, >= 3 for large text, from computed styles with alpha compositing',
          'Darken the text or lighten the background (or the reverse) until every measured ratio meets its threshold.',
          contrast.checked === 0 ? { reason: 'no rendered text found to measure' } : {});
        await h.wait(120);
        const entries = h.log().slice(logCursor); logCursor = h.log().length;
        const errors = entries.filter(e => e.level === 'error');
        const warnings = entries.filter(e => e.level === 'warn' &&
          !plan.expectedWarnings.some(w => e.message.includes(w)));
        check('G6', screen.name, locale, desktop.name, 'console-network',
          (errors.length || warnings.length) ? 'FAIL' : 'PASS',
          { errors, unexpectedWarnings: warnings, expectedWarnings: plan.expectedWarnings },
          'zero console errors, exceptions, rejections, failed network; zero warnings unless the spec lists them as expected',
          'Fix the throwing/failing code path and remove the warning; do not suppress the console.',
          { console: entries, network: entries.filter(e => e.kind === 'network') });
        const images = h.imageScan(win, doc);
        if (images.length) {
          const bad = images.filter(i => i.reasons.length);
          check('G7', screen.name, locale, desktop.name, 'images', bad.length ? 'FAIL' : 'PASS',
            { images }, 'same-origin/local images, natural size > 0, request ok, real rendered area, no flat placeholder where a photo is required',
            'Serve the image locally, fix the broken source, and use a real photo instead of a flat placeholder.');
          store.anyG7 = true;
        }
        const phHits = Core.scanPlaceholders(doc.body.innerText || '');
        check('G13', screen.name, locale, desktop.name, 'placeholder-scan', phHits.length ? 'FAIL' : 'PASS',
          { hits: phHits }, 'no lorem/TODO/TBD/FIXME/placeholder/sample/coming soon/repeated phrase in rendered text',
          'Replace placeholder copy with final copy before the build is judged.');
      }

      /* G10 responsive */
      for (const viewport of plan.viewports) {
        await h.setViewport(viewport);
        await h.wait(90);
        const failures = [];
        const metrics = {};
        for (const screen of plan.screens) {
          const r = await h.gotoScreen(win, doc, screen);
          if (!r.shown) { failures.push(screen.name + ': screen not shown at ' + viewport.name); continue; }
          const overflowX = doc.documentElement.scrollWidth - win.innerWidth;
          if (overflowX > 1) failures.push(screen.name + ': horizontal overflow ' + overflowX + 'px');
          h.qa(doc, '.chip,[class*="chip"]').filter(h.visible).forEach(chip => {
            const cr = chip.getBoundingClientRect();
            const pr = chip.parentElement.getBoundingClientRect();
            const parentOverflow = win.getComputedStyle(chip.parentElement).overflowX;
            if (cr.right > win.innerWidth + 1 || cr.left < -1 ||
                (parentOverflow === 'hidden' && (cr.right > pr.right + 1 || cr.left < pr.left - 1)))
              failures.push(screen.name + ': chip clipped at edge "' + chip.textContent.trim() + '" rect right=' + Math.round(cr.right) + ' viewport=' + win.innerWidth);
          });
          h.qa(doc, 'button,a,input,select,textarea,[role="button"]').filter(h.visible).forEach(el => {
            const er = el.getBoundingClientRect();
            if (er.width < 44 || er.height < 44)
              failures.push(screen.name + ': tap target <44px ' + (el.getAttribute('data-nav') || el.getAttribute('data-action') || el.getAttribute('aria-label') || el.id || el.tagName) +
                ' ' + Math.round(er.width) + 'x' + Math.round(er.height));
          });
          const fixed = h.qa(doc, 'body *').filter(el => h.visible(el) && win.getComputedStyle(el).position === 'fixed');
          for (let i = 0; i < fixed.length; i++) for (let j = i + 1; j < fixed.length; j++) {
            const a = fixed[i].getBoundingClientRect(), b = fixed[j].getBoundingClientRect();
            const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
                            Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            if (overlap > 0 && !fixed[i].contains(fixed[j]) && !fixed[j].contains(fixed[i]))
              failures.push(screen.name + ': overlapping fixed bars, overlap area ' + Math.round(overlap) + 'px2');
          }
          if (plan.primary && plan.primary.screen === screen.name) {
            const p = h.q(doc, plan.primary.selector);
            if (!p || !h.visible(p)) failures.push(screen.name + ': primary action missing/not visible');
            else {
              const pr = p.getBoundingClientRect();
              metrics.primaryTop = Math.round(pr.top); metrics.viewportHeight = win.innerHeight;
              const hint = h.q(doc, '[data-scroll-hint]');
              if (pr.top >= win.innerHeight && !h.visible(hint))
                failures.push(screen.name + ': primary action below fold (top=' + Math.round(pr.top) + ' viewport height=' + win.innerHeight + ') with no scroll affordance');
            }
          }
          h.qa(doc, 'input[type="range"]').filter(h.visible).forEach(el => {
            const sel = win.getComputedStyle(el).userSelect;
            const label = doc.querySelector('label[for="' + el.id + '"]');
            const labelSel = label ? win.getComputedStyle(label).userSelect : null;
            if (sel !== 'none' || (labelSel && labelSel !== 'none'))
              failures.push(screen.name + ': text selection enabled on drag control/label (user-select=' + sel + '/' + labelSel + ')');
          });
          metrics[screen.name + 'OverflowX'] = overflowX;
        }
        check('G10', '-', locale, viewport.name, 'responsive', failures.length ? 'FAIL' : 'PASS',
          { failures: failures.slice(0, 14), metrics },
          'no horizontal overflow, no clipped chip, primary action reachable, tap targets >=44px, no overlapping fixed bars, no text selection on drag',
          'Fix layout at this viewport: wrap chips, raise tap targets to 44px, move the primary action into reach or add a scroll affordance, un-stack fixed bars, set user-select:none on drag controls.');
      }
      return { checks, store };
    }
  });

  PHASES.push({
    id: 'strings', locale: null, load: null,
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const desktop = plan.viewports[plan.viewports.length - 1];
      const [primary, secondary] = plan.locales;
      const a = (store.i18n || {})[primary] || {}, b = (store.i18n || {})[secondary] || {};
      const keys = Object.keys(a).filter(k => k in b);
      const identical = keys.filter(k => a[k] && a[k] === b[k]);
      const leftoverInSecondary = keys.filter(k => RTL.includes(secondary) && Core.scriptOf(b[k]).latin >= 4);
      const leftoverInPrimary = keys.filter(k => !RTL.includes(primary) && Core.scriptOf(a[k]).arabic >= 2);
      if (!keys.length) {
        check('G11', '-', plan.locales.join('/'), desktop.name, 'string-comparison', 'NOT-RUN',
          { keysCompared: 0 }, 'comparable localized strings in both locales', null,
          { reason: 'no [data-i18n] strings found in both locales; translation coverage cannot be measured' });
      } else {
        const bad = identical.length || leftoverInSecondary.length || leftoverInPrimary.length;
        check('G11', '-', plan.locales.join('/'), desktop.name, 'string-comparison', bad ? 'FAIL' : 'PASS',
          { keysCompared: keys.length, identical: identical.map(k => ({ key: k, value: a[k] })),
            leftoverPrimaryScriptInSecondary: leftoverInSecondary.map(k => ({ key: k, value: b[k] })),
            leftoverSecondaryScriptInPrimary: leftoverInPrimary.map(k => ({ key: k, value: a[k] })) },
          'no identical strings across locales except brand/language names; no leftover primary script in the secondary locale',
          'Translate every identical/leftover string; brand and language names are the only allowed identical strings.');
      }
      return { checks, store };
    }
  });

  PHASES.push({
    id: 'input', locale: 'each', load: { clear: true, viewport: 'phone' },
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const locale = h.env.locale;
      const phone = plan.viewports[0];
      const entered = await h.enter();
      const win = entered.win, doc = entered.doc;
      const range = plan.controls.find(c => c.type === 'range');
      const textCtl = plan.controls.find(c => c.type === 'text');
      const tapCtl = plan.controls.find(c => c.type === 'tap');
      const scrollCtl = plan.controls.find(c => c.type === 'scroll');
      const screenOf = name => plan.screens.find(s => s.name === name) || plan.screens[0];
      const assignments = [];
      let lastInputAt = 0;
      ['pointerdown', 'pointermove', 'keydown', 'touchstart'].forEach(t =>
        doc.addEventListener(t, () => { lastInputAt = Date.now(); }, true));
      try {
        const proto = win.HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        Object.defineProperty(proto, 'value', {
          get: desc.get,
          set: function (v) {
            assignments.push({ id: this.id || this.getAttribute('data-action') || 'input', value: String(v),
              msSinceInput: Date.now() - lastInputAt });
            return desc.set.call(this, v);
          },
          configurable: true
        });
      } catch (e) { /* detector unavailable; drag response still measured */ }

      if (!range && !textCtl && !tapCtl && !scrollCtl) {
        check('G2', '-', locale, phone.name, 'controls-declared', 'NOT-RUN',
          { controls: plan.controls },
          'at least one control declared in the spec to drive with real input', null,
          { reason: 'the spec declares no controls, so real-input response cannot be measured' });
      }
      if (range) {
        await h.gotoScreen(win, doc, screenOf(range.screen));
        const el = h.q(doc, range.selector);
        const before = h.controlValue(el);
        if (!el) check('G2', range.screen, locale, phone.name, 'slider-drag', 'NOT-RUN',
          { selector: range.selector }, 'range control present', null, { reason: 'range control not found' });
        else if (before === null) check('G2', range.screen, locale, phone.name, 'slider-drag', 'NOT-RUN',
          { selector: range.selector, valueProperty: el.value === undefined ? 'absent' : el.value, ariaValueNow: el.getAttribute('aria-valuenow') },
          'range control exposing a numeric value (input.value or aria-valuenow)', null,
          { reason: 'control exposes no numeric value to measure: not an <input> with a value and no aria-valuenow, so a drag result cannot be measured' });
        else {
          const { min, max } = h.controlRange(el);
          const rtl = doc.documentElement.dir === 'rtl';
          await h.drag(win, el, rtl ? 0.8 : 0.2, rtl ? 0.2 : 0.8, 'touch');
          const afterTouch = h.controlValue(el);
          await h.drag(win, el, rtl ? 0.2 : 0.8, rtl ? 0.65 : 0.35, 'mouse');
          const afterMouse = h.controlValue(el);
          const span = max - min;
          const moved = afterTouch !== null && Math.abs(afterTouch - before) >= span * 0.15 && afterTouch > before;
          check('G2', range.screen, locale, phone.name, 'slider-drag', moved ? 'PASS' : 'FAIL',
            { before, afterTouchDragTowardMax: afterTouch, afterMouseDragBack: afterMouse, min, max, direction: rtl ? 'rtl' : 'ltr',
              valueSource: el.value !== undefined && String(el.value) !== '' ? 'input.value' : 'aria-valuenow',
              inputModel: 'PointerEvent pointerdown/move/up with clientX/clientY, pointerType touch then mouse' },
            'value moves toward the dragged position (at least 15% of range) from real dispatched pointer input',
            'Handle pointerdown/pointermove on the slider and update the value from the pointer position; do not ignore drag input.');
        }
      }
      if (textCtl) {
        await h.gotoScreen(win, doc, screenOf(textCtl.screen));
        const el = h.q(doc, textCtl.selector);
        if (!el) check('G2', textCtl.screen, locale, phone.name, 'keystrokes', 'NOT-RUN',
          { selector: textCtl.selector }, 'text control present', null, { reason: 'text control not found' });
        else {
          const before = el.value;
          const inserted = await h.typeText(win, el, 'Gate');
          const afterType = el.value;
          el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
          const deleted = win.document.execCommand('delete');
          await h.wait(40);
          const ok = afterType.includes('Gate') && el.value.length === afterType.length - 1;
          check('G2', textCtl.screen, locale, phone.name, 'keystrokes', ok ? 'PASS' : 'FAIL',
            { before, afterTyping: afterType, afterBackspace: el.value, insertTextResults: inserted, deleteResult: deleted,
              inputModel: 'KeyboardEvent keydown/keyup per character + browser insertText/delete editing commands; no value assignment' },
            'typed characters appear in the field and Backspace removes one',
            'Let the field accept real keyboard editing; do not block keydown or make the field read-only.');
        }
      }
      if (tapCtl) {
        await h.gotoScreen(win, doc, screenOf(tapCtl.screen));
        const el = h.q(doc, tapCtl.selector);
        if (!el) check('G2', tapCtl.screen, locale, phone.name, 'tap', 'NOT-RUN',
          { selector: tapCtl.selector }, 'tap control present', null, { reason: 'tap control not found' });
        else {
          const beforeText = doc.body.innerText;
          const beforeStorage = JSON.stringify(h.storageOf());
          await h.tap(win, el);
          await h.wait(150);
          const changed = doc.body.innerText !== beforeText || JSON.stringify(h.storageOf()) !== beforeStorage;
          check('G2', tapCtl.screen, locale, phone.name, 'tap', changed ? 'PASS' : 'FAIL',
            { domOrStorageChanged: changed, inputModel: 'PointerEvent touch down/up + click at element centre coordinates' },
            'tapping the primary control produces a visible DOM or storage change',
            'Wire the primary control to a real action with visible feedback.');
        }
      }
      if (scrollCtl) {
        await h.gotoScreen(win, doc, screenOf(scrollCtl.screen));
        const el = h.q(doc, scrollCtl.selector);
        if (!el) check('G2', scrollCtl.screen, locale, phone.name, 'scroll', 'NOT-RUN',
          { selector: scrollCtl.selector }, 'scroll region present', null, { reason: 'scroll region not found' });
        else {
          const before = el.scrollTop;
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 240,
            clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
          await h.wait(80);
          const after = el.scrollTop;
          check('G2', scrollCtl.screen, locale, phone.name, 'scroll', after > before ? 'PASS' : 'FAIL',
            { scrollTopBefore: before, scrollTopAfterWheel: after, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
              inputModel: 'WheelEvent deltaY=240 at element centre' },
            'scroll region scrolls in response to wheel input',
            'Make the region genuinely scrollable (overflow + content taller than the box) and do not swallow wheel input.');
        }
      }
      await h.wait(950);
      const rogue = assignments.filter(a => a.msSinceInput > 200);
      check('G2', '-', locale, phone.name, 'no-programmatic-assignment', rogue.length ? 'FAIL' : 'PASS',
        { rogueAssignments: rogue.slice(0, 6), totalAssignmentsObserved: assignments.length },
        'no control value assigned programmatically without a preceding real input event',
        'Remove timer/script value assignment; values must change because the user dragged or typed.');
      return { checks, store };
    }
  });

  PHASES.push({
    id: 'persist-actions', locale: 'primary', load: { clear: true, viewport: 'desktop' },
    run: async function (h, store) {
      const { plan } = h;
      const locale = plan.locales[0];
      const desktop = plan.viewports[plan.viewports.length - 1];
      const entered = await h.enter();
      const win = entered.win, doc = entered.doc;
      const home = plan.screens[0];
      const itemsScreen = plan.screens.find(s => s.name === (plan.emptyState && plan.emptyState.screen)) || plan.screens[1] || home;
      const settingsScreen = plan.screens[plan.screens.length - 1];
      const st = { locale, desktop: desktop.name, secondary: plan.locales[1] };
      await h.gotoScreen(win, doc, home);
      const nameEl = plan.persistence.name ? h.q(doc, plan.persistence.name) : null;
      const rangeEl = h.q(doc, (plan.controls.find(c => c.type === 'range') || {}).selector);
      if (nameEl) await h.typeText(win, nameEl, 'Persisted');
      if (rangeEl) await h.drag(win, rangeEl, 0.2, 0.6, 'mouse');
      st.budgetBefore = h.controlValue(rangeEl);
      const itemsNav = await h.gotoScreen(win, doc, itemsScreen);
      st.itemsScreenShown = itemsNav.shown;
      const addBtn = h.q(doc, plan.persistence.add);
      if (addBtn) await h.tap(win, addBtn);
      await h.wait(200);
      st.itemsBefore = h.qa(doc, plan.persistence.item).length;
      await h.gotoScreen(win, doc, settingsScreen);
      const themeBtn = h.q(doc, plan.persistence.themeToggle);
      st.bgBefore = win.getComputedStyle(doc.body).backgroundColor;
      if (themeBtn) await h.tap(win, themeBtn);
      await h.wait(200);
      st.bgAfterToggle = win.getComputedStyle(doc.body).backgroundColor;
      const secondary = plan.locales[1];
      const localeBtn = h.q(doc, '[data-locale="' + secondary + '"]') || h.q(doc, (plan.localeToggles || {})[secondary]);
      st.localeControl = localeBtn ? (localeBtn.getAttribute('data-locale') || localeBtn.getAttribute('aria-label') || 'selector') : null;
      if (localeBtn) await h.tap(win, localeBtn);
      await h.wait(200);
      st.langBeforeReload = doc.documentElement.lang;
      store.persist = st;
      return { checks: [], store };
    }
  });

  PHASES.push({
    id: 'persist-reload', locale: 'primary', load: { injectLocale: false, viewport: 'desktop' },
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const st = store.persist || {};
      const locale = plan.locales[0];
      const desktop = plan.viewports[plan.viewports.length - 1];
      const entered = await h.enter();
      const win = entered.win, doc = entered.doc;
      const home = plan.screens[0];
      const itemsScreen = plan.screens.find(s => s.name === (plan.emptyState && plan.emptyState.screen)) || plan.screens[1] || home;
      await h.gotoScreen(win, doc, home);
      const nameAfter = plan.persistence.name ? h.q(doc, plan.persistence.name) : null;
      const rangeAfter = h.q(doc, (plan.controls.find(c => c.type === 'range') || {}).selector);
      const budgetAfter = h.controlValue(rangeAfter);
      await h.gotoScreen(win, doc, itemsScreen);
      const itemsAfter = h.qa(doc, plan.persistence.item).length;
      // Only the state the spec declares is measured: a build with no text field or
      // slider is not failed for their absence, and a build with no declared state at
      // all is NOT-RUN rather than a free pass.
      const facets = [];
      const rangeCtl = plan.controls.find(c => c.type === 'range');
      const nameCtl = plan.persistence.name ? { selector: plan.persistence.name } : null;
      if (nameCtl) facets.push({ facet: 'name', expected: 'typed text survives reload', before: 'Persisted',
        after: nameAfter ? nameAfter.value : null, ok: !!(nameAfter && String(nameAfter.value).includes('Persisted')) });
      if (rangeCtl && h.controlValue(rangeAfter) !== null) facets.push({ facet: 'budget', expected: 'numeric value survives reload within 20',
        before: st.budgetBefore, after: budgetAfter,
        ok: st.budgetBefore !== null && st.budgetBefore !== undefined && budgetAfter !== null && Math.abs(budgetAfter - st.budgetBefore) <= 20 });
      if (plan.persistence.item && st.itemsScreenShown) facets.push({ facet: 'items', expected: 'declared items survive reload, none lost',
        before: st.itemsBefore, after: itemsAfter, ok: itemsAfter >= st.itemsBefore && st.itemsBefore > 0 });
      if (!facets.length) {
        check('G4', '-', locale, desktop.name, 'persistence-reload', 'NOT-RUN',
          { declaredFacets: 0, storage: h.storageOf() },
          'a text control, range control or item list declared in the spec', null,
          { reason: 'the spec declares no persisted state (no text control, no range control, no item selector), so persistence cannot be measured' });
      } else {
        check('G4', '-', locale, desktop.name, 'persistence-reload', facets.every(f => f.ok) ? 'PASS' : 'FAIL',
          { facets, storage: h.storageOf() },
          'every declared piece of state (' + facets.map(f => f.facet).join(', ') + ') survives reload from storage',
          'Persist user state to storage on change and restore it on load; never store null/NaN for numeric fields.');
      }
      const localePersisted = doc.documentElement.lang === st.secondary && st.langBeforeReload === st.secondary;
      const hasLocaleControl = !!st.localeControl;
      if (!hasLocaleControl) {
        check('G4', '-', plan.locales.join('/'), desktop.name, 'persistence-locale', 'NOT-RUN',
          { langAfterReload: doc.documentElement.lang, dirAfterReload: doc.documentElement.dir },
          'a locale control declared in the spec ([data-locale] or toggle-<locale>)', null,
          { reason: 'the build exposes no locale control the spec declares, so locale persistence cannot be measured' });
      } else {
        check('G4', '-', plan.locales.join('/'), desktop.name, 'persistence-locale', localePersisted ? 'PASS' : 'FAIL',
          { langAfterToggle: st.langBeforeReload, langAfterReload: doc.documentElement.lang, dirAfterReload: doc.documentElement.dir },
          'chosen locale (' + st.secondary + ') survives reload',
          'Persist the locale choice and apply lang/dir from storage on load.');
      }
      const themePersisted = st.bgAfterToggle !== st.bgBefore &&
        win.getComputedStyle(doc.body).backgroundColor === st.bgAfterToggle;
      if (!plan.persistence.themeToggle) {
        check('G4', '-', locale, desktop.name, 'persistence-theme', 'NOT-RUN',
          { backgroundBefore: st.bgBefore, backgroundAfterReload: win.getComputedStyle(doc.body).backgroundColor },
          'a theme toggle declared in the spec', null,
          { reason: 'the spec declares no theme toggle, so theme persistence cannot be measured' });
      } else {
        check('G4', '-', locale, desktop.name, 'persistence-theme', themePersisted ? 'PASS' : 'FAIL',
          { backgroundBefore: st.bgBefore, backgroundAfterToggle: st.bgAfterToggle,
            backgroundAfterReload: win.getComputedStyle(doc.body).backgroundColor },
          'theme toggle changes the rendered background and the choice survives reload',
          'Implement a real theme toggle and persist it.');
      }
      await h.gotoScreen(win, doc, home);
      const darkContrast = h.contrastScan(win, doc);
      check('G5', home.name, doc.documentElement.lang, desktop.name, 'contrast-toggled-theme',
        darkContrast.failures.length ? 'FAIL' : 'PASS', darkContrast,
        'contrast thresholds also hold in the toggled theme',
        'Adjust toggled-theme colors until every measured ratio meets its threshold.');
      return { checks, store };
    }
  });

  ['{invalid-json', '{"budget":null,"total":"NaN","items":"broken"}'].forEach((seed, i) => {
    PHASES.push({
      id: 'invalid-storage-' + i, locale: 'primary', load: { clear: true, seedInvalid: seed, viewport: 'desktop' },
      run: async function (h, store) {
        const { plan } = h;
        const checks = []; const check = add(checks);
        const locale = plan.locales[0];
        const desktop = plan.viewports[plan.viewports.length - 1];
        const entered = await h.enter();
        const win = entered.win, doc = entered.doc;
        const navDeclared = plan.screens.some(s => s.nav);
        const navOk = navDeclared ? plan.screens.some(s => h.visible(h.q(doc, s.nav))) : true;
        const textBad = Core.scanNumericText(doc.body ? doc.body.innerText : '');
        let interactive = false;
        const firstNav = plan.screens[0] && plan.screens[0].nav ? h.q(doc, plan.screens[0].nav) : null;
        if (firstNav) { await h.tap(win, firstNav); interactive = h.visible(h.q(doc, plan.screens[0].selector)); }
        else interactive = h.visible(h.q(doc, plan.screens[0] ? plan.screens[0].selector : null));
        const recovered = navOk && interactive && textBad.length === 0;
        check('G4', '-', locale, desktop.name, 'invalid-storage-recovery:' + seed.slice(0, 18),
          recovered ? 'PASS' : 'FAIL',
          { seed, navDeclared, navVisible: navOk, interactiveAfterRecovery: interactive, numericTokensAfterRecovery: textBad,
            console: h.log().filter(e => e.level === 'error') },
          'app recovers to a usable state from invalid stored data, with no NaN/null rendered',
          'Wrap storage parsing in validation: on invalid data fall back to defaults instead of crashing.');
        return { checks, store };
      }
    });
  });

  PHASES.push({
    id: 'destructive', locale: 'each', load: { clear: true, viewport: 'desktop' },
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const locale = h.env.locale;
      const desktop = plan.viewports[plan.viewports.length - 1];
      const entered = await h.enter();
      const win = entered.win, doc = entered.doc;
      const d = plan.destructive[0];
      const screen = plan.screens.find(s => s.name === (d && d.screen)) || plan.screens[1] || plan.screens[0];
      const reached = await h.gotoScreen(win, doc, screen);
      if (!reached.shown) {
        check('G9', screen.name, locale, desktop.name, 'destructive-flow', 'NOT-RUN',
          { navPathTried: reached.path }, 'destructive screen shown so its flow can be driven', null,
          { reason: 'destructive screen not reachable: ' + reached.path });
        check('G8', screen.name, locale, desktop.name, 'empty-state', 'NOT-RUN',
          { navPathTried: reached.path }, 'item list screen shown so it can be driven empty', null,
          { reason: 'item list screen not reachable: ' + reached.path });
        return { checks, store };
      }
      const itemSel = plan.persistence.item;
      const addBtn = h.q(doc, plan.persistence.add);
      let guard = 0;
      while (h.qa(doc, itemSel).length < 2 && addBtn && guard++ < 4) await h.tap(win, addBtn);
      const itemsNow = () => h.qa(doc, itemSel).map(el => ({
        id: el.getAttribute('data-item-id'), text: el.innerText.trim() }));
      const before = itemsNow();
      if (!d || !before.length) {
        check('G9', screen.name, locale, desktop.name, 'destructive-flow', 'NOT-RUN',
          { destructiveSpec: d || null, items: before }, 'destructive control and at least one item', null,
          { reason: d
            ? 'the destructive screen "' + screen.name + '" shows none of the declared items (' + itemSel + '); this gate drives a list and its delete control on one screen, so a build whose items live on another screen cannot be judged here'
            : 'no destructive action declared in the spec' });
      } else {
        const target = before[0];
        const delBtn = h.q(doc, d.selector);
        if (!delBtn) {
          check('G9', screen.name, locale, desktop.name, 'delete-entry', 'FAIL',
            { selector: d.selector, items: before }, 'delete entry point present on an item',
            'Add a reachable delete control on each item.');
        } else {
          await h.tap(win, delBtn);
          const confirmBtn = d.confirm ? await h.waitForVisible(d.confirm, 1200) : null;
          const confirmShown = h.visible(confirmBtn);
          const goneAfterFirstTap = !itemsNow().some(i => i.id === target.id && i.text === target.text);
          check('G9', screen.name, locale, desktop.name, 'confirm-required',
            (confirmShown && !goneAfterFirstTap) ? 'PASS' : 'FAIL',
            { confirmVisible: confirmShown, itemRemovedBeforeConfirm: goneAfterFirstTap, target },
            'tapping delete asks for confirmation and removes nothing yet',
            'Show a confirmation step before removing; never delete on the first tap.');
          if (confirmShown) {
            const cancelBtn = h.q(doc, d.cancel);
            if (cancelBtn) await h.tap(win, cancelBtn);
            const stillThere = itemsNow().some(i => i.id === target.id);
            check('G9', screen.name, locale, desktop.name, 'cancel-keeps-item', stillThere ? 'PASS' : 'FAIL',
              { itemPresentAfterCancel: stillThere, target },
              'cancel removes nothing', 'Cancel must close the confirmation and keep the item.');
            await h.tap(win, h.q(doc, d.selector));
            await h.tap(win, h.q(doc, d.confirm));
            const gone = !itemsNow().some(i => i.id === target.id);
            check('G9', screen.name, locale, desktop.name, 'confirm-removes', gone ? 'PASS' : 'FAIL',
              { itemPresentAfterConfirm: !gone, target },
              'confirm removes the item', 'Confirm must remove exactly the chosen item.');
            const undoBtn = d.undo ? await h.waitForVisible(d.undo, 1500) : null;
            if (!h.visible(undoBtn)) {
              check('G9', screen.name, locale, desktop.name, 'undo-restores', 'FAIL',
                { undoVisible: false, target }, 'undo offered after deletion, restoring the original item',
                'Offer undo after deletion and restore the original item in its original position.');
            } else {
              await h.tap(win, undoBtn);
              const restored = itemsNow();
              const ok = restored.length && restored[0].id === target.id && restored[0].text === target.text;
              check('G9', screen.name, locale, desktop.name, 'undo-restores', ok ? 'PASS' : 'FAIL',
                { restoredFirst: restored[0] || null, original: target },
                'undo restores the original item (same id/text, original position)',
                'Undo must restore the exact deleted item, not a copy with a new identity.');
            }
          } else {
            check('G9', screen.name, locale, desktop.name, 'cancel-keeps-item', 'FAIL',
              { confirmVisible: false }, 'cancel control present in the confirmation step',
              'Add confirm and cancel controls to the destructive flow.');
            check('G9', screen.name, locale, desktop.name, 'undo-restores', 'FAIL',
              { undoVisible: h.visible(h.q(doc, d.undo)) }, 'undo offered after deletion',
              'Offer undo after deletion and restore the original item.');
          }
        }
      }
      // G8: drive empty via own controls
      guard = 0;
      while (h.qa(doc, itemSel).length > 0 && guard++ < 12) {
        const del = h.q(doc, d ? d.selector : '[data-action="delete"]');
        if (!del) break;
        await h.tap(win, del);
        const conf = h.q(doc, d ? d.confirm : null);
        if (h.visible(conf)) await h.tap(win, conf);
      }
      const remaining = h.qa(doc, itemSel).length;
      if (!plan.emptyState) {
        check('G8', screen.name, locale, desktop.name, 'empty-state', 'NOT-RUN',
          { itemsRemaining: remaining, declared: false },
          'an empty state declared in the spec', null,
          { reason: 'the spec declares no empty state, so the empty-list presentation cannot be judged' });
        return { checks, store };
      }
      const emptyEl = h.q(doc, plan.emptyState.selector);
      const emptyShown = h.visible(emptyEl);
      const emptyCopy = emptyEl ? emptyEl.innerText.trim() : '';
      const nextBtn = h.q(doc, plan.emptyState.next);
      const nextShown = h.visible(nextBtn);
      check('G8', screen.name, locale, desktop.name, 'empty-state',
        (remaining === 0 && emptyShown && emptyCopy.length >= 8 && nextShown) ? 'PASS' : 'FAIL',
        { itemsRemaining: remaining, emptyVisible: emptyShown, emptyCopy: emptyCopy.slice(0, 120), nextActionVisible: nextShown },
        'after deleting every item via own controls, an empty state with explanatory copy and a next action is shown',
        'Render an empty state with copy and a next action when the list reaches zero items.');
      if (nextShown) {
        await h.tap(win, nextBtn);
        const after = h.qa(doc, itemSel).length;
        check('G8', screen.name, locale, desktop.name, 'empty-next-action', after > 0 ? 'PASS' : 'FAIL',
          { itemsAfterNextAction: after }, 'the empty-state next action creates an item',
          'Wire the empty-state next action to the real add flow.');
      } else {
        check('G8', screen.name, locale, desktop.name, 'empty-next-action', 'FAIL',
          { nextActionVisible: false }, 'empty-state next action present and working',
          'Add a working next action to the empty state.');
      }
      return { checks, store };
    }
  });

  PHASES.push({
    id: 'first-run', locale: 'each', load: { clear: true, viewport: 'desktop', applyLocaleSetup: false },
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const locale = h.env.locale;
      const desktop = plan.viewports[plan.viewports.length - 1];
      const entered = await h.enter();
      const win = entered.win, doc = entered.doc;
      if (!plan.persistence.firstRun) {
        check('G12', '-', locale, desktop.name, 'first-run', 'NOT-RUN',
          { declared: false, storageKeys: h.storageKeys() }, 'a first-run state declared in the spec', null,
          { reason: 'the spec declares no first-run element, so the first-run state cannot be judged (an authenticated journey has none)' });
        return { checks, store };
      }
      const firstRunEl = h.q(doc, plan.persistence.firstRun);
      const firstRunShown = h.visible(firstRunEl);
      const itemsScreen = plan.screens.find(s => s.name === (plan.emptyState && plan.emptyState.screen)) || plan.screens[1];
      const itemsReached = itemsScreen ? (await h.gotoScreen(win, doc, itemsScreen)).shown : false;
      const itemCount = itemsReached ? h.qa(doc, plan.persistence.item).length : null;
      const nameEl = h.q(doc, (plan.controls.find(c => c.type === 'text') || {}).selector);
      const nameValue = nameEl ? nameEl.value : null;
      const seededText = /seeded|demo user|demo account/i.test(doc.body.innerText || '');
      const expectedItems = plan.persistence.firstRunItems;
      const ok = firstRunShown &&
        (expectedItems === null || !itemsReached || itemCount === expectedItems) &&
        (nameValue === '' || nameValue === null) && !seededText;
      check('G12', '-', locale, desktop.name, 'first-run', ok ? 'PASS' : 'FAIL',
        { firstRunVisible: firstRunShown, itemCount, expectedItems, itemsScreenReached: itemsReached, nameValue, seededTextPresent: seededText,
          clearedKeys: plan.persistence.keys, storageKeysAfterClear: h.storageKeys() },
        'after clearing storage/cookies the spec first-run state shows, with no seeded items or pre-filled identity',
        'Start truly empty on first run: no seeded demo data, show the first-run state from the spec.');
      return { checks, store };
    }
  });

  PHASES.push({
    id: 'completeness', locale: null, load: null,
    run: async function (h, store) {
      const { plan } = h;
      const checks = []; const check = add(checks);
      const desktop = plan.viewports[plan.viewports.length - 1];
      if (!store.anyG7) {
        check('G7', '-', plan.locales.join('/'), desktop.name, 'images', 'NOT-RUN',
          { imagesFound: 0 }, 'at least one rendered image to measure', null,
          { reason: 'no visible images on any screen; image gate cannot execute' });
      }
      return { checks, store };
    }
  });

  /* ---------------- entry points ---------------- */
  let currentEnv = null;
  function setEnv(env) { currentEnv = env; }
  function phaseList(plan) {
    const out = [];
    for (const p of PHASES) {
      if (p.locale === 'each') for (const loc of plan.locales) out.push({ phase: p, locale: loc });
      else if (p.locale === 'primary') out.push({ phase: p, locale: plan.locales[0] });
      else out.push({ phase: p, locale: null });
    }
    return out;
  }
  async function runPhase(id, store) {
    const phase = PHASES.find(p => p.id === id);
    if (!phase) throw new Error('unknown phase ' + id);
    if (!currentEnv) throw new Error('no driver env set');
    const plan = currentEnv.plan;
    if (phase.load && !(plan.screens || []).length) {
      const checks = [];
      const vp = plan.viewports[plan.viewports.length - 1];
      const out = noScreens(checks, id, currentEnv.locale || (plan.locales || []).join('/'), vp ? vp.name : '-');
      out.store = store || {};
      return out;
    }
    return phase.run(makeHelpers(currentEnv), store || {});
  }
  return { PHASES, phaseList, setEnv, runPhase, makeHelpers, RTL, helpers: { makeHelpers } };
});
