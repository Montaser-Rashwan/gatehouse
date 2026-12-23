/* Gatehouse DevTools panel.
   Executes what can honestly execute against the inspected page via
   chrome.devtools.inspectedWindow.eval, and records NOT-RUN with a reason for the rest.
   It never invents a result: no screenshot, no second viewport/locale, no reload or
   destructive flow is claimed from the panel. */
(function () {
  'use strict';
  const Core = window.GatehouseCore;
  const $ = id => document.getElementById(id);
  const networkFailures = [];
  let current = null;

  if (window.chrome && chrome.devtools && chrome.devtools.network) {
    chrome.devtools.network.onRequestFinished.addListener(function (req) {
      const status = req.response && req.response.status;
      if (status >= 400) networkFailures.push({ url: req.request.url, status });
    });
  }

  /* Runs inside the inspected page. Must stay self-contained. */
  function probeInPage(plan) {
    function q(s) { try { return s ? document.querySelector(s) : null; } catch (e) { return null; } }
    function qa(s) { try { return s ? Array.from(document.querySelectorAll(s)) : []; } catch (e) { return []; } }
    function visible(el) {
      if (!el) return false;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    }
    const textParts = [document.title || '', document.body ? document.body.innerText : ''];
    qa('input,textarea').forEach(el => { if (visible(el)) textParts.push(String(el.value || '')); });
    qa('[aria-label],[title]').forEach(el => {
      if (visible(el)) textParts.push(el.getAttribute('aria-label') || '', el.getAttribute('title') || '');
    });
    const contrast = [];
    Array.from(document.body.querySelectorAll('*')).forEach(el => {
      if (!visible(el)) return;
      const direct = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
      if (!direct) return;
      const cs = getComputedStyle(el);
      const chain = []; let node = el;
      while (node && node !== document.documentElement) { chain.unshift(getComputedStyle(node).backgroundColor); node = node.parentElement; }
      contrast.push({ text: (el.innerText || '').trim().slice(0, 60), color: cs.color,
        backgroundChain: chain, fontSize: parseFloat(cs.fontSize) || 16, fontWeight: cs.fontWeight });
    });
    const storage = {};
    (plan.persistence.keys || []).forEach(k => { try { storage[k] = localStorage.getItem(k); } catch (e) { storage[k] = null; } });
    const i18n = {};
    qa('[data-i18n]').forEach(el => { i18n[el.getAttribute('data-i18n')] = el.textContent.trim(); });
    const primary = plan.primary ? q(plan.primary.selector) : null;
    const primaryRect = primary ? primary.getBoundingClientRect() : null;
    return {
      url: location.href, userAgent: navigator.userAgent,
      lang: document.documentElement.lang, dir: document.documentElement.dir,
      viewport: { width: innerWidth, height: innerHeight },
      screens: plan.screens.map(s => ({ name: s.name, present: !!q(s.selector), navPresent: !!q(s.nav), shown: visible(q(s.selector)) })),
      text: textParts.join('\n').slice(0, 60000),
      bodyText: (document.body ? document.body.innerText : '').slice(0, 60000),
      contrast: contrast.slice(0, 400),
      images: qa('img').filter(visible).map(img => {
        const r = img.getBoundingClientRect();
        return { src: (img.getAttribute('src') || '').slice(0, 120), absoluteSrc: img.src,
          natural: img.naturalWidth + 'x' + img.naturalHeight, naturalWidth: img.naturalWidth,
          rendered: Math.round(r.width) + 'x' + Math.round(r.height),
          photoRequired: plan.images.photo ? img.matches(plan.images.photo) : false };
      }),
      overflowX: document.documentElement.scrollWidth - innerWidth,
      smallTargets: qa('button,a,input,select,textarea,[role="button"]').filter(visible)
        .map(el => { const r = el.getBoundingClientRect();
          return { id: el.id || el.getAttribute('data-action') || el.tagName,
            width: Math.round(r.width), height: Math.round(r.height) }; })
        .filter(t => t.width < 44 || t.height < 44),
      primary: primary ? { top: Math.round(primaryRect.top), visible: visible(primary) } : null,
      storage, i18n
    };
  }

  /* Real dispatched input inside the inspected page. Self-contained. */
  function inputInPage(plan) {
    return new Promise(resolve => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      function q(s) { try { return s ? document.querySelector(s) : null; } catch (e) { return null; } }
      function pointer(el, type, x, y, pointerType) {
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true,
          clientX: x, clientY: y, pointerId: 7, pointerType: pointerType || 'mouse', isPrimary: true,
          buttons: type === 'pointerup' ? 0 : 1 }));
      }
      (async function () {
        const out = {};
        const range = plan.controls.find(c => c.type === 'range');
        if (range && q(range.selector)) {
          const el = q(range.selector), r = el.getBoundingClientRect();
          const before = parseFloat(el.value);
          const y = r.top + r.height / 2, x0 = r.left + r.width * 0.2, x1 = r.left + r.width * 0.8;
          pointer(el, 'pointerdown', x0, y, 'touch');
          for (let i = 1; i <= 8; i++) { pointer(el, 'pointermove', x0 + (x1 - x0) * i / 8, y, 'touch'); await wait(12); }
          pointer(el, 'pointerup', x1, y, 'touch');
          await wait(60);
          out.slider = { before, after: parseFloat(el.value), min: parseFloat(el.min || 0), max: parseFloat(el.max || 100) };
        }
        const textCtl = plan.controls.find(c => c.type === 'text');
        if (textCtl && q(textCtl.selector)) {
          const el = q(textCtl.selector);
          const before = el.value;
          el.focus();
          for (const ch of 'Gate') {
            el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
            document.execCommand('insertText', false, ch);
            el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
            await wait(10);
          }
          out.text = { before, after: el.value };
        }
        const scrollCtl = plan.controls.find(c => c.type === 'scroll');
        if (scrollCtl && q(scrollCtl.selector)) {
          const el = q(scrollCtl.selector), r = el.getBoundingClientRect();
          const before = el.scrollTop;
          el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 240,
            clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
          await wait(80);
          out.scroll = { before, after: el.scrollTop };
        }
        resolve(out);
      })().catch(e => resolve({ error: String(e && e.message || e) }));
    });
  }

  function evalInPage(fn, plan) {
    return new Promise(resolve => {
      const code = '(' + fn.toString() + ')(' + JSON.stringify(plan) + ')';
      chrome.devtools.inspectedWindow.eval(code, function (result, exceptionInfo) {
        if (exceptionInfo && (exceptionInfo.isException || exceptionInfo.isError)) {
          resolve({ __error: exceptionInfo.value || exceptionInfo.description || 'eval failed' });
        } else resolve(result);
      });
    });
  }

  async function runPanel() {
    const specText = $('spec-text').value;
    if (!specText.trim()) { $('status').textContent = 'Paste the spec first.'; return; }
    const plan = Core.parseSpec(specText);
    const specHash = await Core.hashSpec(specText);
    $('spec-version').textContent = specHash;
    const startedAt = new Date();
    const checks = [];
    const add = (gate, screen, locale, viewport, check, state, measured, expected, fix, extra) =>
      checks.push(Object.assign({ gate, screen, locale, viewport, check, state, measured, expected,
        fix: fix || null, screenshot: null, console: [], network: [] }, extra || {}));

    if (!(window.chrome && chrome.devtools && chrome.devtools.inspectedWindow)) {
      for (const id of Core.GATE_IDS) add(id, '-', plan.locales.join('/'), '-', 'attach', 'NOT-RUN',
        { error: 'chrome.devtools.inspectedWindow unavailable' },
        'panel opened inside Chrome DevTools on the inspected page', null,
        { reason: 'panel is not running inside DevTools; load extension/ unpacked and open the Gatehouse panel' });
      return finish({ plan, specText, specHash, startedAt, checks, buildUrl: 'inspected-page (unavailable)', userAgent: navigator.userAgent });
    }

    $('status').textContent = 'Probing inspected page …';
    const probe = await evalInPage(probeInPage, plan);
    if (!probe || probe.__error) {
      for (const id of Core.GATE_IDS) add(id, '-', plan.locales.join('/'), '-', 'attach', 'NOT-RUN',
        { error: probe && probe.__error }, 'readable inspected DOM via inspectedWindow.eval', null,
        { reason: 'cannot attach/read inspected DOM: ' + (probe && probe.__error) });
      return finish({ plan, specText, specHash, startedAt, checks, buildUrl: 'inspected-page', userAgent: navigator.userAgent });
    }
    const vp = probe.viewport.width + 'x' + probe.viewport.height;
    const locale = probe.lang || plan.locales[0];

    // G1: presence measured; screenshot cannot be captured by the panel -> NOT-RUN check
    const missing = probe.screens.filter(s => !s.present || !s.navPresent);
    add('G1', '-', locale, vp, 'screen-presence', missing.length ? 'FAIL' : 'PASS',
      { screens: probe.screens }, 'every spec screen and nav control present in the inspected DOM',
      'Add the missing screen/nav control to the build.');
    add('G1', '-', locale, vp, 'screenshot-per-screen-locale', 'NOT-RUN',
      { captured: 0 }, 'screenshot per screen/locale', null,
      { reason: 'DevTools panel without debugger permission cannot capture inspected-page pixels; screenshot gate cannot execute here' });

    // G2 via dispatched input in the page
    const input = await evalInPage(inputInPage, plan);
    if (!input || input.__error || input.error) {
      add('G2', '-', locale, vp, 'real-input', 'NOT-RUN', { error: (input && (input.__error || input.error)) || 'no result' },
        'dispatched pointer/keyboard/wheel input measured in the inspected page', null,
        { reason: 'input dispatch could not execute in the inspected page' });
    } else {
      if (input.slider) {
        const s = input.slider;
        const moved = s.after > s.before && Math.abs(s.after - s.before) >= (s.max - s.min) * 0.15;
        add('G2', '-', locale, vp, 'slider-drag', moved ? 'PASS' : 'FAIL', s,
          'slider value moves toward the dragged position from dispatched PointerEvents',
          'Handle pointerdown/pointermove on the slider; do not ignore drag input.');
      }
      if (input.text) add('G2', '-', locale, vp, 'keystrokes',
        input.text.after.includes('Gate') ? 'PASS' : 'FAIL', input.text,
        'typed characters appear in the field', 'Let the field accept real keyboard editing.');
      if (input.scroll) add('G2', '-', locale, vp, 'scroll',
        input.scroll.after > input.scroll.before ? 'PASS' : 'FAIL', input.scroll,
        'scroll region scrolls on wheel input', 'Make the region genuinely scrollable.');
      if (!input.slider && !input.text && !input.scroll)
        add('G2', '-', locale, vp, 'real-input', 'NOT-RUN', { controlsFound: 0 },
          'at least one spec control present', null, { reason: 'no spec controls found on the inspected page' });
    }

    // G3 / G13 scans on measured text + storage
    const numericHits = Core.scanNumericText(probe.text);
    const storageHits = Object.entries(probe.storage).flatMap(([k, v]) =>
      Core.scanStorageValue(v).map(h => Object.assign({ key: k }, h)));
    add('G3', '-', locale, vp, 'numeric-scan',
      (numericHits.length || storageHits.length) ? 'FAIL' : 'PASS',
      { textHits: numericHits.slice(0, 8), storageHits, storage: probe.storage },
      'no NaN/null/undefined/Infinity/[object Object]/empty-unit rendered or in numeric storage',
      'Validate numeric state before rendering and before writing storage.');
    const phHits = Core.scanPlaceholders(probe.bodyText);
    add('G13', '-', locale, vp, 'placeholder-scan', phHits.length ? 'FAIL' : 'PASS',
      { hits: phHits }, 'no lorem/TODO/TBD/FIXME/placeholder/sample/coming soon/repeated phrase',
      'Replace placeholder copy with final copy.');

    // G5 contrast from computed styles returned by the probe
    const failures = [];
    for (const entry of probe.contrast) {
      const fg = Core.parseColor(entry.color);
      if (!fg) continue;
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      for (const layer of entry.backgroundChain) {
        const c = Core.parseColor(layer);
        if (c && c.a > 0) bg = Core.compositeOver(c, bg);
      }
      const ratio = Core.contrastRatio(fg, bg);
      const threshold = Core.contrastThreshold(entry.fontSize, entry.fontWeight);
      if (ratio < threshold && failures.length < 12)
        failures.push({ text: entry.text, color: entry.color, ratio: Math.round(ratio * 100) / 100, threshold });
    }
    add('G5', '-', locale, vp, 'contrast',
      probe.contrast.length === 0 ? 'NOT-RUN' : (failures.length ? 'FAIL' : 'PASS'),
      { checked: probe.contrast.length, failures },
      'ratio >= 4.5 body <24px, >= 3 large, computed styles with alpha compositing',
      'Adjust text/background colors until every measured ratio meets its threshold.',
      probe.contrast.length === 0 ? { reason: 'no rendered text measured' } : {});

    // G6: network failures observed by the panel; console history is not available
    if (networkFailures.length) {
      add('G6', '-', locale, vp, 'failed-network', 'FAIL', { failures: networkFailures.slice() },
        'zero failed network requests', 'Fix the failing requests.',
        { network: networkFailures.slice() });
    } else {
      add('G6', '-', locale, vp, 'console-network', 'NOT-RUN',
        { networkFailuresObserved: 0 }, 'zero console errors/warnings/exceptions/rejections/failed network', null,
        { reason: 'panel cannot read past console history; only network failures since the panel opened are observable, and none were seen' });
    }

    // G7 images
    if (!probe.images.length) {
      add('G7', '-', locale, vp, 'images', 'NOT-RUN', { imagesFound: 0 },
        'at least one rendered image', null, { reason: 'no visible images on the inspected page' });
    } else {
      const origin = new URL(probe.url).origin;
      const bad = probe.images.map(img => {
        const reasons = [];
        if (/^https?:\/\//i.test(img.absoluteSrc) && !img.absoluteSrc.startsWith(origin)) reasons.push('hotlinked cross-origin image');
        if (!(img.naturalWidth > 0)) reasons.push('natural size is zero (broken image)');
        return Object.assign({}, img, { reasons });
      }).filter(i => i.reasons.length);
      add('G7', '-', locale, vp, 'images', bad.length ? 'FAIL' : 'PASS',
        { images: probe.images, bad }, 'same-origin/local images with natural size > 0 and real rendered area',
        'Serve images locally and fix broken sources.');
    }

    // G10 at the current viewport only
    const g10fail = [];
    if (probe.overflowX > 1) g10fail.push('horizontal overflow ' + probe.overflowX + 'px');
    probe.smallTargets.forEach(t => g10fail.push('tap target <44px ' + t.id + ' ' + t.width + 'x' + t.height));
    if (probe.primary && probe.primary.top >= probe.viewport.height)
      g10fail.push('primary action below fold (top=' + probe.primary.top + ' viewport height=' + probe.viewport.height + ')');
    add('G10', '-', locale, vp, 'responsive-current-viewport', g10fail.length ? 'FAIL' : 'PASS',
      { failures: g10fail.slice(0, 14), overflowX: probe.overflowX },
      'no overflow, tap targets >=44px, primary action reachable at the current viewport',
      'Fix layout at this viewport.');
    add('G10', '-', locale, plan.viewports.map(v => v.name).join(','), 'responsive-viewport-set', 'NOT-RUN',
      { currentViewport: vp }, 'all spec viewports measured', null,
      { reason: 'panel measures only the current inspected viewport; resize the page or run the standalone harness for the full set' });

    // G11 current locale; second locale not driven from the panel
    const expectedDir = ['ar', 'he', 'fa', 'ur'].includes(locale) ? 'rtl' : 'ltr';
    add('G11', '-', locale, vp, 'lang-dir',
      (probe.lang === locale && probe.dir === expectedDir) ? 'PASS' : 'FAIL',
      { lang: probe.lang, dir: probe.dir }, 'lang=' + locale + ' dir=' + expectedDir,
      'Set html lang/dir for the active locale.');
    add('G11', '-', plan.locales.join('/'), vp, 'second-locale', 'NOT-RUN',
      { currentLocale: locale }, 'both locales measured and compared', null,
      { reason: 'panel does not switch the inspected page locale; run the standalone harness for the locale pair' });

    // Gates the panel must not fake
    const notRunReasons = {
      G4: 'persistence needs reload/locale/theme sequences and invalid-storage seeding; not executed against the inspected page from the panel',
      G8: 'driving the list empty mutates user data; not executed from the panel',
      G9: 'destructive confirm/cancel/undo mutates user data; not executed from the panel',
      G12: 'first-run needs storage/cookie clearing; not executed against the inspected page from the panel'
    };
    for (const [gate, reason] of Object.entries(notRunReasons)) {
      add(gate, '-', locale, vp, 'panel-scope', 'NOT-RUN', { executed: false },
        'gate executed with measured evidence', null, { reason });
    }

    finish({ plan, specText, specHash, startedAt, checks,
      buildUrl: probe.url, userAgent: probe.userAgent });
  }

  function finish(o) {
    const report = {
      id: Core.makeReportId(o.startedAt), runName: 'DevTools panel run',
      buildUrl: o.buildUrl, specHash: o.specHash, specText: o.specText,
      harnessVersion: Core.HARNESS_VERSION,
      viewportSet: o.plan.viewports.map(v => v.name), localePair: o.plan.locales.slice(),
      userAgent: o.userAgent, startedAt: o.startedAt.toISOString(),
      endedAt: new Date().toISOString(), attachMode: 'chrome.devtools.inspectedWindow.eval',
      checks: o.checks.map(c => Core.normalizeCheck(c)), acknowledged: false
    };
    report.gates = Core.aggregateGates(report.checks);
    report.verdictState = Core.verdictState(report.gates);
    report.verdict = Core.serializeVerdict(report);
    current = report;
    $('report').innerHTML = window.GatehouseRender.reportHtml(report);
    $('verdict').textContent = report.verdict;
    $('copy-verdict').disabled = false;
    $('status').textContent = 'Panel run done: ' + report.verdictState + '.';
  }

  $('run-panel').addEventListener('click', runPanel);
  $('copy-verdict').addEventListener('click', async () => {
    if (current) await navigator.clipboard.writeText(current.verdict);
  });
})();
