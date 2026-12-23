/* Gatehouse runner: drives a target build in an iframe and executes gates G1-G13 for real.
   Honesty model:
   - Same-origin / CORS-readable builds are fetched, instrumented (console/network hooks,
     seeded RNG, injected locale) and loaded via srcdoc so the DOM can be driven.
   - If the build cannot be fetched and the iframe DOM cannot be read (cross-origin),
     every gate is NOT-RUN with the attach failure as the reason. Nothing is inferred.
   - Input is dispatched as PointerEvent/KeyboardEvent/wheel/tap at real coordinates plus
     the browser editing command for text insertion. The runner never assigns .value to a
     control under test; app-side programmatic assignment without a preceding input event
     is detected and fails G2.
   - Screenshots are rendered from the live DOM (computed styles inlined into an SVG
     foreignObject image; canvas export of foreignObject is tainted in Chrome). The browser cannot write files, so the evidence
     carries a logical screenshot path plus the embedded image data in the report. */
(function () {
  'use strict';
  const Core = window.GatehouseCore;
  const RTL = ['ar', 'he', 'fa', 'ur'];
  const wait = ms => new Promise(r => setTimeout(r, ms));

  function harnessScript(locale, injectLocale) {
    return '<script>(function(){' +
      'window.__GH_LOG=[];' +
      (injectLocale && locale ? 'window.__GH_LOCALE=' + JSON.stringify(locale) + ';' : '') +
      'var seed=123456789;Math.random=function(){seed=(seed*1103515245+12345)%2147483648;return seed/2147483648;};' +
      '["error","warn"].forEach(function(level){var orig=console[level].bind(console);' +
      'console[level]=function(){try{window.__GH_LOG.push({kind:"console",level:level,' +
      'message:Array.prototype.map.call(arguments,function(a){return String(a&&a.message||a);}).join(" ")});}catch(e){}orig.apply(null,arguments);};});' +
      'window.addEventListener("error",function(e){' +
      'if(e.target&&e.target!==window&&(e.target.src||e.target.href)){' +
      'window.__GH_LOG.push({kind:"network",level:"error",message:"resource failed: "+(e.target.src||e.target.href)});}' +
      'else if(e.message){window.__GH_LOG.push({kind:"exception",level:"error",message:String(e.message)});}},true);' +
      'window.addEventListener("unhandledrejection",function(e){' +
      'window.__GH_LOG.push({kind:"rejection",level:"error",message:String(e.reason&&e.reason.message||e.reason)});});' +
      'if(window.fetch){var of=window.fetch;window.fetch=function(){var args=arguments;' +
      'return of.apply(this,args).then(function(r){if(!r.ok)window.__GH_LOG.push({kind:"network",level:"error",' +
      'message:"fetch "+r.status+" "+String(args[0])});return r;},function(err){' +
      'window.__GH_LOG.push({kind:"network",level:"error",message:"fetch failed "+String(args[0])});throw err;});};}' +
      '})();<\/script>';
  }

  async function runGatehouse(opts, onProgress) {
    const plan = opts.plan;
    const startedAt = new Date();
    const report = {
      id: Core.makeReportId(startedAt),
      runName: opts.runName || 'Untitled run',
      buildUrl: opts.buildUrl,
      specHash: opts.specHash,
      specText: opts.specText,
      plan: { screens: plan.screens, controls: plan.controls, locales: plan.locales,
        viewports: plan.viewports, destructive: plan.destructive, persistence: plan.persistence,
        images: plan.images, emptyState: plan.emptyState, primary: plan.primary, tokens: plan.tokens },
      harnessVersion: Core.HARNESS_VERSION,
      viewportSet: plan.viewports.map(v => v.name),
      localePair: plan.locales.slice(),
      userAgent: navigator.userAgent,
      startedAt: startedAt.toISOString(),
      determinism: {
        viewports: plan.viewports, devicePixelRatio: window.devicePixelRatio,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
        seed: 123456789, inputModel: 'dispatched PointerEvent/KeyboardEvent/wheel/tap at element coordinates; text via browser insertText editing command; runner never assigns control values',
        executions: 2
      },
      checks: [], gates: [], verdict: '', acknowledged: false
    };
    const frame = opts.frame;
    let targetHtml = null, attachError = null, mode = null;
    try {
      const res = await fetch(opts.buildUrl, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('fetch build returned HTTP ' + res.status);
      targetHtml = await res.text();
      mode = 'srcdoc (fetched build, instrumented, same-origin DOM driving)';
    } catch (e) {
      attachError = 'cannot fetch/read build DOM: ' + e.message;
    }
    report.attachMode = mode || 'failed';
    if (!targetHtml) {
      // Last honest attempt: direct iframe load, then try to read its DOM.
      const doc = await loadDirect(frame, opts.buildUrl);
      if (!doc) {
        report.checks = Core.GATE_IDS.map(id => Core.normalizeCheck({
          gate: id, screen: '-', locale: plan.locales.join('/'), viewport: '-',
          check: 'attach', state: 'NOT-RUN',
          measured: { attachError, buildUrl: opts.buildUrl },
          expected: 'readable target DOM (same-origin, CORS-readable, or DevTools panel)',
          reason: attachError + '; cross-origin builds cannot be driven from a standalone page. Use the DevTools extension panel on the inspected page.',
          console: [], network: []
        }));
        return finish(report);
      }
      mode = 'direct iframe (DOM readable)';
      report.attachMode = mode;
    }

    const ctx = { frame, plan, targetHtml, buildUrl: opts.buildUrl, onProgress: onProgress || function () {} };
    const first = await executeOnce(ctx, 1);
    const second = await executeOnce(ctx, 2);
    const flaky = Core.diffRuns(first, second);
    report.flaky = flaky;
    const flakyKeys = new Set(flaky.map(f => f.key));
    report.checks = first.map(c => {
      const key = [c.gate, c.screen, c.locale, c.viewport, c.check].join('|');
      if (!flakyKeys.has(key)) return Core.normalizeCheck(c);
      const f = flaky.find(x => x.key === key);
      return Core.normalizeCheck(Object.assign({}, c, {
        state: 'NOT-RUN',
        measured: { flaky: true, firstExecution: f.first, secondExecution: f.second, originalMeasured: c.measured },
        reason: 'FLAKY: state differed between the two deterministic executions; counts as NOT-RUN'
      }));
    });
    return finish(report);
  }

  function finish(report) {
    report.endedAt = new Date().toISOString();
    report.gates = Core.aggregateGates(report.checks);
    report.verdictState = Core.verdictState(report.gates);
    report.verdict = Core.serializeVerdict(report);
    return report;
  }

  function loadDirect(frame, url) {
    return new Promise(resolve => {
      const to = setTimeout(() => resolve(null), 6000);
      frame.onload = () => {
        clearTimeout(to);
        try { resolve(frame.contentDocument && frame.contentDocument.body ? frame.contentDocument : null); }
        catch (e) { resolve(null); }
      };
      frame.src = url;
    });
  }

  async function executeOnce(ctx, runIndex) {
    const { frame, plan } = ctx;
    const checks = [];
    const desktop = plan.viewports[plan.viewports.length - 1];
    const phone = plan.viewports[0];
    const add = (gate, screen, locale, viewport, check, state, measured, expected, fix, extra) => {
      checks.push(Object.assign({ gate, screen, locale, viewport, check, state, measured, expected,
        fix: fix || null, screenshot: null, console: [], network: [] }, extra || {}));
    };
    const progress = msg => ctx.onProgress('execution ' + runIndex + '/2: ' + msg);

    /* ---------- target loading ---------- */
    function clearStorage() {
      const cleared = [];
      for (const k of plan.persistence.keys) { try { localStorage.removeItem(k); cleared.push(k); } catch (e) {} }
      try { sessionStorage.clear(); } catch (e) {}
      document.cookie.split(';').forEach(c => {
        const name = c.split('=')[0].trim();
        if (name) document.cookie = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
      });
      return cleared;
    }
    async function load(locale, viewport, o) {
      o = o || {};
      if (o.clear) clearStorage();
      if (o.seedInvalid !== undefined) {
        for (const k of plan.persistence.keys) { try { localStorage.setItem(k, o.seedInvalid); } catch (e) {} }
      }
      frame.style.width = viewport.width + 'px';
      frame.style.height = viewport.height + 'px';
      frame.width = viewport.width; frame.height = viewport.height;
      let html = ctx.targetHtml;
      const inject = harnessScript(locale, o.injectLocale !== false);
      const base = '<base href="' + ctx.buildUrl.replace(/"/g, '&quot;') + '">';
      if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, m => m + base + inject);
      else html = base + inject + html;
      await new Promise(resolve => {
        const to = setTimeout(resolve, 6000);
        frame.onload = () => { clearTimeout(to); resolve(); };
        frame.removeAttribute('src');
        frame.srcdoc = html;
      });
      await wait(90);
      const win = frame.contentWindow, doc = frame.contentDocument;
      return { win, doc };
    }
    const visible = el => {
      if (!el) return false;
      const cs = el.ownerDocument.defaultView.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const q = (doc, sel) => { try { return sel ? doc.querySelector(sel) : null; } catch (e) { return null; } };
    const qa = (doc, sel) => { try { return sel ? Array.from(doc.querySelectorAll(sel)) : []; } catch (e) { return []; } };

    /* ---------- real input dispatch ---------- */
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
      const nav = q(doc, screen.nav);
      const path = screen.nav ? 'tap ' + screen.nav : 'no nav selector in spec';
      if (nav) await tap(win, nav);
      const el = q(doc, screen.selector);
      return { el, nav, path, shown: visible(el) };
    }
    const logOf = win => (win.__GH_LOG || []).slice();
    const storageOf = () => {
      const out = {};
      for (const k of plan.persistence.keys) { try { out[k] = localStorage.getItem(k); } catch (e) { out[k] = null; } }
      return out;
    };

    /* ---------- screenshot from live DOM ---------- */
    async function screenshot(win, doc, viewport, label) {
      // DOM-render screenshot: live DOM cloned, computed styles inlined, serialized as an
      // SVG foreignObject image. (Drawing foreignObject to canvas taints it in Chrome, so
      // the SVG itself is the screenshot artifact; it renders in any <img>.)
      try {
        const clone = doc.documentElement.cloneNode(true);
        const origEls = [doc.documentElement].concat(Array.from(doc.documentElement.querySelectorAll('*')));
        const cloneEls = [clone].concat(Array.from(clone.querySelectorAll('*')));
        if (origEls.length > 2500) return { path: null, dataUrl: null, error: 'DOM too large to render (' + origEls.length + ' elements)' };
        const PROPS = ['display','position','top','left','right','bottom','width','height','min-width','min-height',
          'max-width','margin-top','margin-right','margin-bottom','margin-left',
          'padding-top','padding-right','padding-bottom','padding-left','color','background-color',
          'font-family','font-size','font-weight','line-height','text-align','direction',
          'border-top','border-right','border-bottom','border-left','border-radius',
          'flex-direction','flex-wrap','justify-content','align-items','gap','overflow','overflow-x','overflow-y',
          'visibility','opacity','box-sizing','object-fit','white-space','list-style-type','z-index','vertical-align'];
        origEls.forEach((el, i) => {
          const c = cloneEls[i]; if (!c) return;
          try {
            const cs = win.getComputedStyle(el);
            c.style.cssText = PROPS.map(prop => prop + ':' + cs.getPropertyValue(prop)).join(';');
          } catch (e) {}
          if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') c.setAttribute('value', el.value || '');
          if (c.tagName === 'IMG') {
            const src = c.getAttribute('src') || '';
            if (/^https?:\/\//i.test(src) && !src.startsWith(location.origin)) {
              c.removeAttribute('src'); c.setAttribute('alt', (c.getAttribute('alt') || '') + ' [cross-origin image omitted from DOM-render screenshot]');
            }
          }
        });
        clone.querySelectorAll('script,iframe,link').forEach(n => n.remove());
        clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        const w = viewport.width, h = viewport.height;
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
          '<rect width="100%" height="100%" fill="#ffffff"/>' +
          '<foreignObject width="100%" height="100%">' + new XMLSerializer().serializeToString(clone) +
          '</foreignObject></svg>';
        return { path: 'screenshots/' + label + '.svg',
          dataUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
          note: 'DOM-render screenshot (computed styles inlined into SVG foreignObject); logical export path, image embedded in report' };
      } catch (e) {
        return { path: null, dataUrl: null, error: String(e && e.message || e) };
      }
    }

    /* ---------- per-screen scans ---------- */
    function renderedText(doc) {
      const parts = [doc.title || '', doc.body ? doc.body.innerText : ''];
      qa(doc, 'input,textarea').forEach(el => { if (visible(el)) parts.push(String(el.value || '')); });
      qa(doc, '[aria-label],[title]').forEach(el => {
        if (visible(el)) parts.push(el.getAttribute('aria-label') || '', el.getAttribute('title') || '');
      });
      return parts.join('\n');
    }
    function contrastScan(win, doc) {
      const failures = []; let checked = 0;
      const els = Array.from(doc.body.querySelectorAll('*'));
      for (const el of els) {
        if (!visible(el)) continue;
        const directText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
        if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
        const textLike = el.tagName === 'TEXTAREA' ||
          (el.tagName === 'INPUT' && ['text','search','email','tel','url','password','number',''].includes(el.type || 'text'));
        const isInput = textLike && String(el.value || '').trim();
        if (!directText && !isInput) continue;
        const cs = win.getComputedStyle(el);
        const fg = Core.parseColor(cs.color);
        if (!fg) continue;
        // effective background: composite ancestor backgrounds over white
        const chain = [];
        let node = el;
        while (node && node !== doc.documentElement) { chain.unshift(node); node = node.parentElement; }
        let bg = { r: 255, g: 255, b: 255, a: 1 };
        for (const n of chain) {
          const c = Core.parseColor(win.getComputedStyle(n).backgroundColor);
          if (c && c.a > 0) bg = Core.compositeOver(c, bg);
        }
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
      return { checked, failures };
    }
    function imageScan(win, doc) {
      const imgs = qa(doc, 'img').filter(visible);
      return imgs.map(img => {
        const src = img.getAttribute('src') || '';
        const r = img.getBoundingClientRect();
        const origin = /^data:|^blob:/.test(src) ? 'local-data'
          : src.startsWith(location.origin) || !/^https?:\/\//i.test(src) ? 'same-origin' : 'cross-origin-hotlink';
        let flat = null, variance = null;
        try {
          const c = document.createElement('canvas'); c.width = 32; c.height = 32;
          const g = c.getContext('2d'); g.drawImage(img, 0, 0, 32, 32);
          const d = g.getImageData(0, 0, 32, 32).data;
          const means = [0, 0, 0];
          for (let i = 0; i < d.length; i += 4) { means[0] += d[i]; means[1] += d[i+1]; means[2] += d[i+2]; }
          means.forEach((m, i) => means[i] = m / (d.length / 4));
          let v = 0;
          for (let i = 0; i < d.length; i += 4) v += Math.pow(d[i]-means[0],2) + Math.pow(d[i+1]-means[1],2) + Math.pow(d[i+2]-means[2],2);
          variance = Math.round(v / (d.length / 4));
          flat = variance < 25;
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
          rendered: Math.round(r.width) + 'x' + Math.round(r.height), variance, photoRequired, reasons };
      });
    }

    /* ================= Phase A: per locale, screens, scans, responsive ================= */
    const i18nByLocale = {};
    for (const locale of plan.locales) {
      progress('screens and scans, locale ' + locale);
      let { win, doc } = await load(locale, desktop, { clear: true });
      if (!doc || !doc.body) {
        for (const id of Core.GATE_IDS) add(id, '-', locale, desktop.name, 'attach', 'NOT-RUN',
          { error: 'target DOM unreadable after load' }, 'readable DOM', null,
          { reason: 'cannot attach/read DOM in locale ' + locale });
        continue;
      }
      // G1 order
      const domOrder = plan.screens.map(s => {
        const el = q(doc, s.selector);
        return { name: s.name, present: !!el, index: el ? Array.from(doc.querySelectorAll('section,[id^="screen-"]')).indexOf(el) : -1 };
      });
      const presentOrder = domOrder.filter(s => s.present).sort((a, b) => a.index - b.index).map(s => s.name);
      const expectedOrder = plan.screens.map(s => s.name);
      const orderOk = JSON.stringify(presentOrder) === JSON.stringify(expectedOrder);
      add('G1', '-', locale, desktop.name, 'screen-order', orderOk ? 'PASS' : 'FAIL',
        { domOrder: presentOrder, missing: domOrder.filter(s => !s.present).map(s => s.name) },
        'screens present in spec order: ' + expectedOrder.join(' > '),
        'Render every spec screen in spec order; add the missing screen(s) and fix DOM/nav order.');
      // G11 lang/dir for this locale
      const lang = doc.documentElement.lang, dir = doc.documentElement.dir;
      const expectedDir = RTL.includes(locale) ? 'rtl' : 'ltr';
      add('G11', '-', locale, desktop.name, 'lang-dir',
        (lang === locale && dir === expectedDir) ? 'PASS' : 'FAIL',
        { lang, dir }, 'lang=' + locale + ' dir=' + expectedDir,
        'Set <html lang> and dir for the active locale on every locale switch and on load.');
      i18nByLocale[locale] = {};
      qa(doc, '[data-i18n]').forEach(el => { i18nByLocale[locale][el.getAttribute('data-i18n')] = el.textContent.trim(); });

      let logCursor = 0;
      for (const screen of plan.screens) {
        const navResult = await gotoScreen(win, doc, screen);
        const shot = navResult.shown ? await screenshot(win, doc, desktop, 'G1-' + screen.name + '-' + locale) : { path: null, dataUrl: null, error: 'screen not shown' };
        if (!navResult.el || !navResult.nav) {
          add('G1', screen.name, locale, desktop.name, 'reachability', 'NOT-RUN',
            { navPathTried: navResult.path, screenPresent: !!navResult.el, navPresent: !!navResult.nav },
            'screen reachable via its nav control, screenshot captured', null,
            { reason: 'unreachable screen; nav path tried: ' + navResult.path });
        } else {
          add('G1', screen.name, locale, desktop.name, 'reachability+screenshot',
            (navResult.shown && shot.dataUrl) ? 'PASS' : 'FAIL',
            { shown: navResult.shown, screenshot: shot.path, screenshotError: shot.error || null },
            'screen visible after tapping its nav control, screenshot captured',
            'Make the nav control show the screen and keep the screen renderable for capture.',
            { screenshot: shot.path, screenshotData: shot.dataUrl, screenshotNote: shot.note || null });
        }
        if (!navResult.shown) {
          for (const g of ['G3', 'G5', 'G6', 'G13']) {
            add(g, screen.name, locale, desktop.name, 'screen-scan', 'NOT-RUN',
              { navPathTried: navResult.path }, 'screen shown so it can be scanned', null,
              { reason: 'screen unreachable; scan cannot execute' });
          }
          continue;
        }
        // G3 numeric sanity
        const text = renderedText(doc);
        const numericHits = Core.scanNumericText(text);
        const storage = storageOf();
        const storageHits = Object.entries(storage).flatMap(([k, v]) =>
          Core.scanStorageValue(v).map(h => Object.assign({ key: k }, h)));
        add('G3', screen.name, locale, desktop.name, 'numeric-scan',
          (numericHits.length === 0 && storageHits.length === 0) ? 'PASS' : 'FAIL',
          { textHits: numericHits.slice(0, 8), storageHits, storage },
          'no NaN/null/undefined/Infinity/[object Object]/empty-unit in rendered text, inputs, aria, title; no null/NaN numeric storage fields',
          'Validate numeric state before rendering and before writing storage; render a real number with its unit.');
        // G5 contrast
        const contrast = contrastScan(win, doc);
        add('G5', screen.name, locale, desktop.name, 'contrast',
          contrast.checked === 0 ? 'NOT-RUN' : (contrast.failures.length ? 'FAIL' : 'PASS'),
          contrast, 'ratio >= 4.5 for body text <24px, >= 3 for large text, from computed styles with alpha compositing',
          'Darken the text or lighten the background (or the reverse) until every measured ratio meets its threshold.',
          contrast.checked === 0 ? { reason: 'no rendered text found to measure' } : {});
        // G6 console/network for this screen
        await wait(120);
        const entries = logOf(win).slice(logCursor); logCursor = logOf(win).length;
        const errors = entries.filter(e => e.level === 'error');
        const warnings = entries.filter(e => e.level === 'warn' &&
          !plan.expectedWarnings.some(w => e.message.includes(w)));
        add('G6', screen.name, locale, desktop.name, 'console-network',
          (errors.length || warnings.length) ? 'FAIL' : 'PASS',
          { errors, unexpectedWarnings: warnings, expectedWarnings: plan.expectedWarnings },
          'zero console errors, exceptions, rejections, failed network; zero warnings unless the spec lists them as expected',
          'Fix the throwing/failing code path and remove the warning; do not suppress the console.',
          { console: entries, network: entries.filter(e => e.kind === 'network') });
        // G7 images
        const images = imageScan(win, doc);
        if (images.length) {
          const bad = images.filter(i => i.reasons.length);
          add('G7', screen.name, locale, desktop.name, 'images', bad.length ? 'FAIL' : 'PASS',
            { images }, 'same-origin/local images, natural size > 0, request ok, real rendered area, no flat placeholder where a photo is required',
            'Serve the image locally, fix the broken source, and use a real photo instead of a flat placeholder.');
        }
        // G13 placeholders
        const phHits = Core.scanPlaceholders(doc.body.innerText || '');
        add('G13', screen.name, locale, desktop.name, 'placeholder-scan', phHits.length ? 'FAIL' : 'PASS',
          { hits: phHits }, 'no lorem/TODO/TBD/FIXME/placeholder/sample/coming soon/repeated phrase in rendered text',
          'Replace placeholder copy with final copy before the build is judged.');
      }

      /* G10 responsive */
      for (const viewport of plan.viewports) {
        progress('responsive ' + viewport.name + ' locale ' + locale);
        frame.style.width = viewport.width + 'px'; frame.style.height = viewport.height + 'px';
        frame.width = viewport.width; frame.height = viewport.height;
        await wait(90);
        const failures = [];
        const metrics = {};
        for (const screen of plan.screens) {
          const r = await gotoScreen(win, doc, screen);
          if (!r.shown) { failures.push(screen.name + ': screen not shown at ' + viewport.name); continue; }
          const overflowX = doc.documentElement.scrollWidth - win.innerWidth;
          if (overflowX > 1) failures.push(screen.name + ': horizontal overflow ' + overflowX + 'px');
          qa(doc, '.chip,[class*="chip"]').filter(visible).forEach(chip => {
            const cr = chip.getBoundingClientRect();
            const pr = chip.parentElement.getBoundingClientRect();
            const parentOverflow = win.getComputedStyle(chip.parentElement).overflowX;
            if (cr.right > win.innerWidth + 1 || cr.left < -1 ||
                (parentOverflow === 'hidden' && (cr.right > pr.right + 1 || cr.left < pr.left - 1)))
              failures.push(screen.name + ': chip clipped at edge "' + chip.textContent.trim() + '" rect right=' + Math.round(cr.right) + ' viewport=' + win.innerWidth);
          });
          qa(doc, 'button,a,input,select,textarea,[role="button"]').filter(visible).forEach(el => {
            const er = el.getBoundingClientRect();
            if (er.width < 44 || er.height < 44)
              failures.push(screen.name + ': tap target <44px ' + (el.getAttribute('data-nav') || el.getAttribute('data-action') || el.id || el.tagName) +
                ' ' + Math.round(er.width) + 'x' + Math.round(er.height));
          });
          const fixed = qa(doc, 'body *').filter(el => visible(el) && win.getComputedStyle(el).position === 'fixed');
          for (let i = 0; i < fixed.length; i++) for (let j = i + 1; j < fixed.length; j++) {
            const a = fixed[i].getBoundingClientRect(), b = fixed[j].getBoundingClientRect();
            const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
                            Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
            if (overlap > 0 && !fixed[i].contains(fixed[j]) && !fixed[j].contains(fixed[i]))
              failures.push(screen.name + ': overlapping fixed bars, overlap area ' + Math.round(overlap) + 'px2');
          }
          if (plan.primary && plan.primary.screen === screen.name) {
            const p = q(doc, plan.primary.selector);
            if (!p || !visible(p)) failures.push(screen.name + ': primary action missing/not visible');
            else {
              const pr = p.getBoundingClientRect();
              metrics.primaryTop = Math.round(pr.top); metrics.viewportHeight = win.innerHeight;
              const hint = q(doc, '[data-scroll-hint]');
              if (pr.top >= win.innerHeight && !visible(hint))
                failures.push(screen.name + ': primary action below fold (top=' + Math.round(pr.top) + ' viewport height=' + win.innerHeight + ') with no scroll affordance');
            }
          }
          qa(doc, 'input[type="range"]').filter(visible).forEach(el => {
            const sel = win.getComputedStyle(el).userSelect;
            const label = doc.querySelector('label[for="' + el.id + '"]');
            const labelSel = label ? win.getComputedStyle(label).userSelect : null;
            if (sel !== 'none' || (labelSel && labelSel !== 'none'))
              failures.push(screen.name + ': text selection enabled on drag control/label (user-select=' + sel + '/' + labelSel + ')');
          });
          metrics[screen.name + 'OverflowX'] = overflowX;
        }
        add('G10', '-', locale, viewport.name, 'responsive', failures.length ? 'FAIL' : 'PASS',
          { failures: failures.slice(0, 14), metrics },
          'no horizontal overflow, no clipped chip, primary action reachable, tap targets >=44px, no overlapping fixed bars, no text selection on drag',
          'Fix layout at this viewport: wrap chips, raise tap targets to 44px, move the primary action into reach or add a scroll affordance, un-stack fixed bars, set user-select:none on drag controls.');
      }
    }

    /* G11 string comparison */
    {
      const [primary, secondary] = plan.locales;
      const a = i18nByLocale[primary] || {}, b = i18nByLocale[secondary] || {};
      const keys = Object.keys(a).filter(k => k in b);
      const identical = keys.filter(k => a[k] && a[k] === b[k]);
      const leftoverInSecondary = keys.filter(k => RTL.includes(secondary) && Core.scriptOf(b[k]).latin >= 4);
      const leftoverInPrimary = keys.filter(k => !RTL.includes(primary) && Core.scriptOf(a[k]).arabic >= 2);
      if (!keys.length) {
        add('G11', '-', plan.locales.join('/'), desktop.name, 'string-comparison', 'NOT-RUN',
          { keysCompared: 0 }, 'comparable localized strings in both locales', null,
          { reason: 'no [data-i18n] strings found in both locales; translation coverage cannot be measured' });
      } else {
        const bad = identical.length || leftoverInSecondary.length || leftoverInPrimary.length;
        add('G11', '-', plan.locales.join('/'), desktop.name, 'string-comparison', bad ? 'FAIL' : 'PASS',
          { keysCompared: keys.length, identical: identical.map(k => ({ key: k, value: a[k] })),
            leftoverPrimaryScriptInSecondary: leftoverInSecondary.map(k => ({ key: k, value: b[k] })),
            leftoverSecondaryScriptInPrimary: leftoverInPrimary.map(k => ({ key: k, value: a[k] })) },
          'no identical strings across locales except brand/language names; no leftover primary script in the secondary locale',
          'Translate every identical/leftover string; brand and language names are the only allowed identical strings.');
      }
    }

    /* ================= G2 real input ================= */
    for (const locale of plan.locales) {
      progress('real input, locale ' + locale);
      const { win, doc } = await load(locale, phone, { clear: true });
      const range = plan.controls.find(c => c.type === 'range');
      const textCtl = plan.controls.find(c => c.type === 'text');
      const tapCtl = plan.controls.find(c => c.type === 'tap');
      const scrollCtl = plan.controls.find(c => c.type === 'scroll');
      const screenOf = name => plan.screens.find(s => s.name === name) || plan.screens[0];
      // programmatic-assignment detector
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

      if (range) {
        await gotoScreen(win, doc, screenOf(range.screen));
        const el = q(doc, range.selector);
        if (!el) add('G2', range.screen, locale, phone.name, 'slider-drag', 'NOT-RUN',
          { selector: range.selector }, 'range control present', null, { reason: 'range control not found' });
        else {
          const min = parseFloat(el.min || 0), max = parseFloat(el.max || 100);
          const rtl = doc.documentElement.dir === 'rtl';
          const before = parseFloat(el.value);
          // Drag toward the maximum end: right in LTR, left in RTL.
          await drag(win, el, rtl ? 0.8 : 0.2, rtl ? 0.2 : 0.8, 'touch');
          const afterTouch = parseFloat(el.value);
          await drag(win, el, rtl ? 0.2 : 0.8, rtl ? 0.65 : 0.35, 'mouse');
          const afterMouse = parseFloat(el.value);
          const span = max - min;
          const moved = Math.abs(afterTouch - before) >= span * 0.15 && afterTouch > before;
          add('G2', range.screen, locale, phone.name, 'slider-drag', moved ? 'PASS' : 'FAIL',
            { before, afterTouchDragTowardMax: afterTouch, afterMouseDragBack: afterMouse, min, max, direction: rtl ? 'rtl' : 'ltr',
              inputModel: 'PointerEvent pointerdown/move/up with clientX/clientY, pointerType touch then mouse' },
            'value moves toward the dragged position (at least 15% of range) from real dispatched pointer input',
            'Handle pointerdown/pointermove on the slider and update the value from the pointer position; do not ignore drag input.');
        }
      }
      if (textCtl) {
        await gotoScreen(win, doc, screenOf(textCtl.screen));
        const el = q(doc, textCtl.selector);
        if (!el) add('G2', textCtl.screen, locale, phone.name, 'keystrokes', 'NOT-RUN',
          { selector: textCtl.selector }, 'text control present', null, { reason: 'text control not found' });
        else {
          const before = el.value;
          const inserted = await typeText(win, el, 'Gate');
          const afterType = el.value;
          el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
          const deleted = win.document.execCommand('delete');
          await wait(40);
          const ok = afterType.includes('Gate') && el.value.length === afterType.length - 1;
          add('G2', textCtl.screen, locale, phone.name, 'keystrokes', ok ? 'PASS' : 'FAIL',
            { before, afterTyping: afterType, afterBackspace: el.value, insertTextResults: inserted, deleteResult: deleted,
              inputModel: 'KeyboardEvent keydown/keyup per character + browser insertText/delete editing commands; no value assignment' },
            'typed characters appear in the field and Backspace removes one',
            'Let the field accept real keyboard editing; do not block keydown or make the field read-only.');
        }
      }
      if (tapCtl) {
        await gotoScreen(win, doc, screenOf(tapCtl.screen));
        const el = q(doc, tapCtl.selector);
        if (!el) add('G2', tapCtl.screen, locale, phone.name, 'tap', 'NOT-RUN',
          { selector: tapCtl.selector }, 'tap control present', null, { reason: 'tap control not found' });
        else {
          const beforeText = doc.body.innerText;
          const beforeStorage = JSON.stringify(storageOf());
          await tap(win, el);
          const changed = doc.body.innerText !== beforeText || JSON.stringify(storageOf()) !== beforeStorage;
          add('G2', tapCtl.screen, locale, phone.name, 'tap', changed ? 'PASS' : 'FAIL',
            { domOrStorageChanged: changed, inputModel: 'PointerEvent touch down/up + click at element centre coordinates' },
            'tapping the primary control produces a visible DOM or storage change',
            'Wire the primary control to a real action with visible feedback.');
        }
      }
      if (scrollCtl) {
        await gotoScreen(win, doc, screenOf(scrollCtl.screen));
        const el = q(doc, scrollCtl.selector);
        if (!el) add('G2', scrollCtl.screen, locale, phone.name, 'scroll', 'NOT-RUN',
          { selector: scrollCtl.selector }, 'scroll region present', null, { reason: 'scroll region not found' });
        else {
          const before = el.scrollTop;
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 240,
            clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
          await wait(80);
          const after = el.scrollTop;
          add('G2', scrollCtl.screen, locale, phone.name, 'scroll', after > before ? 'PASS' : 'FAIL',
            { scrollTopBefore: before, scrollTopAfterWheel: after, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
              inputModel: 'WheelEvent deltaY=240 at element centre' },
            'scroll region scrolls in response to wheel input',
            'Make the region genuinely scrollable (overflow + content taller than the box) and do not swallow wheel input.');
        }
      }
      await wait(950); // observe timer-driven programmatic assignment with no input
      const rogue = assignments.filter(a => a.msSinceInput > 200);
      add('G2', '-', locale, phone.name, 'no-programmatic-assignment', rogue.length ? 'FAIL' : 'PASS',
        { rogueAssignments: rogue.slice(0, 6), totalAssignmentsObserved: assignments.length },
        'no control value assigned programmatically without a preceding real input event',
        'Remove timer/script value assignment; values must change because the user dragged or typed.');
    }

    /* ================= G4 persistence ================= */
    {
      progress('persistence');
      const locale = plan.locales[0];
      let { win, doc } = await load(locale, desktop, { clear: true });
      const home = plan.screens[0];
      const itemsScreen = plan.screens.find(s => s.name === (plan.emptyState && plan.emptyState.screen)) || plan.screens[1] || home;
      const settingsScreen = plan.screens[plan.screens.length - 1];
      await gotoScreen(win, doc, home);
      const nameEl = q(doc, (plan.controls.find(c => c.type === 'text') || {}).selector);
      const rangeEl = q(doc, (plan.controls.find(c => c.type === 'range') || {}).selector);
      if (nameEl) await typeText(win, nameEl, 'Persisted');
      if (rangeEl) await drag(win, rangeEl, 0.2, 0.6, 'mouse');
      const budgetBefore = rangeEl ? parseFloat(rangeEl.value) : null;
      await gotoScreen(win, doc, itemsScreen);
      const addBtn = q(doc, plan.persistence.add);
      if (addBtn) await tap(win, addBtn);
      const itemsBefore = qa(doc, plan.persistence.item).length;
      await gotoScreen(win, doc, settingsScreen);
      const themeBtn = q(doc, plan.persistence.themeToggle);
      const bgBefore = win.getComputedStyle(doc.body).backgroundColor;
      if (themeBtn) await tap(win, themeBtn);
      const bgAfterToggle = win.getComputedStyle(doc.body).backgroundColor;
      const secondary = plan.locales[1];
      const localeBtn = q(doc, '[data-locale="' + secondary + '"]');
      if (localeBtn) await tap(win, localeBtn);
      const langBeforeReload = doc.documentElement.lang;
      // reload without locale injection: stored locale/theme/name/budget/items must return
      ({ win, doc } = await load(null, desktop, { injectLocale: false }));
      await gotoScreen(win, doc, home);
      const nameAfter = q(doc, (plan.controls.find(c => c.type === 'text') || {}).selector);
      const rangeAfter = q(doc, (plan.controls.find(c => c.type === 'range') || {}).selector);
      const budgetAfter = rangeAfter ? parseFloat(rangeAfter.value) : null;
      await gotoScreen(win, doc, itemsScreen);
      const itemsAfter = qa(doc, plan.persistence.item).length;
      const persisted = nameAfter && nameAfter.value.includes('Persisted') &&
        budgetBefore !== null && budgetAfter !== null && Math.abs(budgetAfter - budgetBefore) <= 20 &&
        itemsAfter >= itemsBefore && itemsBefore > 0;
      add('G4', '-', locale, desktop.name, 'persistence-reload', persisted ? 'PASS' : 'FAIL',
        { nameAfterReload: nameAfter ? nameAfter.value : null, budgetBefore, budgetAfter, itemsBefore, itemsAfter, storage: storageOf() },
        'name, budget and items survive reload from storage',
        'Persist user state to storage on change and restore it on load; never store null/NaN for numeric fields.');
      const localePersisted = doc.documentElement.lang === secondary && langBeforeReload === secondary;
      add('G4', '-', plan.locales.join('/'), desktop.name, 'persistence-locale', localePersisted ? 'PASS' : 'FAIL',
        { langAfterToggle: langBeforeReload, langAfterReload: doc.documentElement.lang, dirAfterReload: doc.documentElement.dir },
        'chosen locale (' + secondary + ') survives reload',
        'Persist the locale choice and apply lang/dir from storage on load.');
      const themePersisted = bgAfterToggle !== bgBefore &&
        win.getComputedStyle(doc.body).backgroundColor === bgAfterToggle;
      add('G4', '-', locale, desktop.name, 'persistence-theme', themePersisted ? 'PASS' : 'FAIL',
        { backgroundBefore: bgBefore, backgroundAfterToggle: bgAfterToggle,
          backgroundAfterReload: win.getComputedStyle(doc.body).backgroundColor },
        'theme toggle changes the rendered background and the choice survives reload',
        'Implement a real theme toggle and persist it.');
      // contrast in the toggled theme, home screen
      await gotoScreen(win, doc, home);
      const darkContrast = contrastScan(win, doc);
      add('G5', home.name, doc.documentElement.lang, desktop.name, 'contrast-toggled-theme',
        darkContrast.failures.length ? 'FAIL' : 'PASS', darkContrast,
        'contrast thresholds also hold in the toggled theme',
        'Adjust toggled-theme colors until every measured ratio meets its threshold.');
      // invalid storage recovery, two seeds
      for (const seed of ['{invalid-json', '{"budget":null,"total":"NaN","items":"broken"}']) {
        const loadedBad = await load(locale, desktop, { seedInvalid: seed });
        const d2 = loadedBad.doc, w2 = loadedBad.win;
        const navOk = plan.screens.some(s => visible(q(d2, s.nav)));
        const textBad = Core.scanNumericText(d2.body ? d2.body.innerText : '');
        let interactive = false;
        const firstNav = q(d2, plan.screens[0].nav);
        if (firstNav) { await tap(w2, firstNav); interactive = visible(q(d2, plan.screens[0].selector)); }
        const recovered = navOk && interactive && textBad.length === 0;
        add('G4', '-', locale, desktop.name, 'invalid-storage-recovery:' + seed.slice(0, 18),
          recovered ? 'PASS' : 'FAIL',
          { seed, navVisible: navOk, interactiveAfterRecovery: interactive, numericTokensAfterRecovery: textBad,
            console: logOf(w2).filter(e => e.level === 'error') },
          'app recovers to a usable state from invalid stored data, with no NaN/null rendered',
          'Wrap storage parsing in validation: on invalid data fall back to defaults instead of crashing.');
      }
    }

    /* ================= G9 destructive + G8 empty ================= */
    for (const locale of plan.locales) {
      progress('destructive and empty state, locale ' + locale);
      const { win, doc } = await load(locale, desktop, { clear: true });
      const d = plan.destructive[0];
      const screen = plan.screens.find(s => s.name === (d && d.screen)) || plan.screens[1] || plan.screens[0];
      await gotoScreen(win, doc, screen);
      const itemSel = plan.persistence.item;
      const addBtn = q(doc, plan.persistence.add);
      let guard = 0;
      while (qa(doc, itemSel).length < 2 && addBtn && guard++ < 4) await tap(win, addBtn);
      const itemsNow = () => qa(doc, itemSel).map(el => ({
        id: el.getAttribute('data-item-id'), text: el.innerText.trim() }));
      const before = itemsNow();
      if (!d || !before.length) {
        add('G9', screen.name, locale, desktop.name, 'destructive-flow', 'NOT-RUN',
          { destructiveSpec: d || null, items: before }, 'destructive control and at least one item', null,
          { reason: 'no destructive action in spec or no item could be created via own controls' });
      } else {
        const target = before[0];
        const delBtn = q(doc, d.selector);
        if (!delBtn) {
          add('G9', screen.name, locale, desktop.name, 'delete-entry', 'FAIL',
            { selector: d.selector, items: before }, 'delete entry point present on an item',
            'Add a reachable delete control on each item.');
        } else {
          await tap(win, delBtn);
          const confirmBtn = q(doc, d.confirm);
          const confirmShown = visible(confirmBtn);
          const goneAfterFirstTap = !itemsNow().some(i => i.id === target.id && i.text === target.text);
          add('G9', screen.name, locale, desktop.name, 'confirm-required',
            (confirmShown && !goneAfterFirstTap) ? 'PASS' : 'FAIL',
            { confirmVisible: confirmShown, itemRemovedBeforeConfirm: goneAfterFirstTap, target },
            'tapping delete asks for confirmation and removes nothing yet',
            'Show a confirmation step before removing; never delete on the first tap.');
          if (confirmShown) {
            const cancelBtn = q(doc, d.cancel);
            if (cancelBtn) await tap(win, cancelBtn);
            const stillThere = itemsNow().some(i => i.id === target.id);
            add('G9', screen.name, locale, desktop.name, 'cancel-keeps-item', stillThere ? 'PASS' : 'FAIL',
              { itemPresentAfterCancel: stillThere, target },
              'cancel removes nothing', 'Cancel must close the confirmation and keep the item.');
            await tap(win, q(doc, d.selector));
            await tap(win, q(doc, d.confirm));
            const gone = !itemsNow().some(i => i.id === target.id);
            add('G9', screen.name, locale, desktop.name, 'confirm-removes', gone ? 'PASS' : 'FAIL',
              { itemPresentAfterConfirm: !gone, target },
              'confirm removes the item', 'Confirm must remove exactly the chosen item.');
            const undoBtn = q(doc, d.undo);
            if (!visible(undoBtn)) {
              add('G9', screen.name, locale, desktop.name, 'undo-restores', 'FAIL',
                { undoVisible: false, target }, 'undo offered after deletion, restoring the original item',
                'Offer undo after deletion and restore the original item in its original position.');
            } else {
              await tap(win, undoBtn);
              const restored = itemsNow();
              const ok = restored.length && restored[0].id === target.id && restored[0].text === target.text;
              add('G9', screen.name, locale, desktop.name, 'undo-restores', ok ? 'PASS' : 'FAIL',
                { restoredFirst: restored[0] || null, original: target },
                'undo restores the original item (same id/text, original position)',
                'Undo must restore the exact deleted item, not a copy with a new identity.');
            }
          } else {
            add('G9', screen.name, locale, desktop.name, 'cancel-keeps-item', 'FAIL',
              { confirmVisible: false }, 'cancel control present in the confirmation step',
              'Add confirm and cancel controls to the destructive flow.');
            add('G9', screen.name, locale, desktop.name, 'undo-restores', 'FAIL',
              { undoVisible: visible(q(doc, d.undo)) }, 'undo offered after deletion',
              'Offer undo after deletion and restore the original item.');
          }
        }
      }
      // G8: drive empty via own controls
      guard = 0;
      while (qa(doc, itemSel).length > 0 && guard++ < 12) {
        const del = q(doc, d ? d.selector : '[data-action="delete"]');
        if (!del) break;
        await tap(win, del);
        const conf = q(doc, d ? d.confirm : null);
        if (visible(conf)) await tap(win, conf);
      }
      const remaining = qa(doc, itemSel).length;
      const emptyEl = plan.emptyState ? q(doc, plan.emptyState.selector) : null;
      const emptyShown = visible(emptyEl);
      const emptyCopy = emptyEl ? emptyEl.innerText.trim() : '';
      const nextBtn = plan.emptyState ? q(doc, plan.emptyState.next) : null;
      const nextShown = visible(nextBtn);
      add('G8', screen.name, locale, desktop.name, 'empty-state',
        (remaining === 0 && emptyShown && emptyCopy.length >= 8 && nextShown) ? 'PASS' : 'FAIL',
        { itemsRemaining: remaining, emptyVisible: emptyShown, emptyCopy: emptyCopy.slice(0, 120), nextActionVisible: nextShown },
        'after deleting every item via own controls, an empty state with explanatory copy and a next action is shown',
        'Render an empty state with copy and a next action when the list reaches zero items.');
      if (nextShown) {
        await tap(win, nextBtn);
        const after = qa(doc, itemSel).length;
        add('G8', screen.name, locale, desktop.name, 'empty-next-action', after > 0 ? 'PASS' : 'FAIL',
          { itemsAfterNextAction: after }, 'the empty-state next action creates an item',
          'Wire the empty-state next action to the real add flow.');
      } else {
        add('G8', screen.name, locale, desktop.name, 'empty-next-action', 'FAIL',
          { nextActionVisible: false }, 'empty-state next action present and working',
          'Add a working next action to the empty state.');
      }
    }

    /* ================= G12 first run ================= */
    for (const locale of plan.locales) {
      progress('first run, locale ' + locale);
      const { win, doc } = await load(locale, desktop, { clear: true });
      const firstRunEl = q(doc, plan.persistence.firstRun);
      const firstRunShown = visible(firstRunEl);
      const itemsScreen = plan.screens.find(s => s.name === (plan.emptyState && plan.emptyState.screen)) || plan.screens[1];
      if (itemsScreen) await gotoScreen(win, doc, itemsScreen);
      const itemCount = qa(doc, plan.persistence.item).length;
      const nameEl = q(doc, (plan.controls.find(c => c.type === 'text') || {}).selector);
      // name field lives on home; read its value regardless of visible screen
      const nameValue = nameEl ? nameEl.value : null;
      const seededText = /seeded|demo user|demo account/i.test(doc.body.innerText || '');
      const expectedItems = plan.persistence.firstRunItems;
      const ok = firstRunShown && (expectedItems === null || itemCount === expectedItems) &&
        (nameValue === '' || nameValue === null) && !seededText;
      add('G12', '-', locale, desktop.name, 'first-run', ok ? 'PASS' : 'FAIL',
        { firstRunVisible: firstRunShown, itemCount, expectedItems, nameValue, seededTextPresent: seededText,
          clearedKeys: plan.persistence.keys },
        'after clearing storage/cookies the spec first-run state shows, with no seeded items or pre-filled identity',
        'Start truly empty on first run: no seeded demo data, show the first-run state from the spec.');
    }

    /* G7 completeness: if no image check ever ran, it is NOT-RUN, never a silent pass */
    if (!checks.some(c => c.gate === 'G7')) {
      add('G7', '-', plan.locales.join('/'), desktop.name, 'images', 'NOT-RUN',
        { imagesFound: 0 }, 'at least one rendered image to measure', null,
        { reason: 'no visible images on any screen; image gate cannot execute' });
    }
    return checks;
  }

  window.GatehouseRunner = { runGatehouse };
})();
