/* Gatehouse runner (standalone app): drives a target build in an iframe and runs the
   shared gate phases from gates.js. Navigation, viewport and screenshots are this
   driver's job; measurement lives in gates.js so the CLI driver runs the same gates.

   Same-origin / CORS-readable builds only: the build is fetched, instrumented and
   loaded via srcdoc so its DOM can be read. A build that cannot be fetched and whose
   iframe DOM cannot be read leaves every gate NOT-RUN with the attach failure as the
   reason. Cross-origin pages are what the command-line runner (cli/gatehouse-cli.js)
   drives, in a real Chrome over the DevTools protocol. */
(function () {
  'use strict';
  const Core = window.GatehouseCore;
  const Gates = window.GatehouseGates;
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // The harness is an external same-origin file, never an inline script:
  // the srcdoc iframe inherits this page's CSP (script-src 'self'), so an
  // inline harness would be blocked and locale/console instrumentation lost.
  const HARNESS_URL = new URL('harness.js', window.location.href).href;
  function harnessScript(locale, injectLocale) {
    const loc = injectLocale && locale
      ? ' data-locale="' + String(locale).replace(/"/g, '&quot;') + '"' : '';
    return '<script src="' + HARNESS_URL.replace(/"/g, '&quot;') + '"' + loc + '><\/script>';
  }

  function createFrameEnv(ctx) {
    const { frame, plan, targetHtml, buildUrl } = ctx;
    let win = null, doc = null;
    const env = {
      plan, locale: plan.locales[0], settleMs: 90, injectLocale: true, applyLocaleSetup: true,
      win: () => win || frame.contentWindow,
      doc: () => doc || frame.contentDocument,
      origin: () => location.origin,
      async setViewport(vp) {
        frame.style.width = vp.width + 'px'; frame.style.height = vp.height + 'px';
        frame.width = vp.width; frame.height = vp.height;
      },
      async load(o) {
        o = o || {};
        const viewport = o.viewport || plan.viewports[plan.viewports.length - 1];
        if (o.clear) {
          const cleared = [];
          for (const k of plan.persistence.keys) { try { frame.contentWindow.localStorage.removeItem(k); cleared.push(k); } catch (e) {} }
          try { frame.contentWindow.sessionStorage.clear(); } catch (e) {}
        }
        if (o.seedInvalid !== undefined) {
          for (const k of plan.persistence.keys) { try { frame.contentWindow.localStorage.setItem(k, o.seedInvalid); } catch (e) {} }
        }
        await env.setViewport(viewport);
        let html = targetHtml;
        const inject = harnessScript(o.locale, o.injectLocale !== false);
        const base = '<base href="' + buildUrl.replace(/"/g, '&quot;') + '">';
        if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, m => m + base + inject);
        else html = base + inject + html;
        await new Promise(resolve => {
          const to = setTimeout(resolve, 6000);
          frame.onload = () => { clearTimeout(to); resolve(); };
          frame.removeAttribute('src');
          frame.srcdoc = html;
        });
        await wait(90);
        win = frame.contentWindow; doc = frame.contentDocument;
        return { win, doc };
      },
      storageOf() {
        const out = {};
        for (const k of plan.persistence.keys) { try { out[k] = frame.contentWindow.localStorage.getItem(k); } catch (e) { out[k] = null; } }
        return out;
      },
      log() { try { return (frame.contentWindow.__GH_LOG || []).slice(); } catch (e) { return []; } },
      async capture(label) {
        // DOM-render screenshot: live DOM cloned, computed styles inlined, serialized as an
        // SVG foreignObject image. (Drawing foreignObject to canvas taints it in Chrome, so
        // the SVG itself is the screenshot artifact; it renders in any <img>.)
        try {
          const d = env.doc(), w = env.win();
          const clone = d.documentElement.cloneNode(true);
          const origEls = [d.documentElement].concat(Array.from(d.documentElement.querySelectorAll('*')));
          const cloneEls = [clone].concat(Array.from(clone.querySelectorAll('*')));
          if (origEls.length > 2500) return { path: null, dataUrl: null, error: 'DOM too large to render (' + origEls.length + ' elements)' };
          const PROPS = ['display', 'position', 'top', 'left', 'right', 'bottom', 'width', 'height', 'min-width', 'min-height',
            'max-width', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
            'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'color', 'background-color',
            'font-family', 'font-size', 'font-weight', 'line-height', 'text-align', 'direction',
            'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
            'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap', 'overflow', 'overflow-x', 'overflow-y',
            'visibility', 'opacity', 'box-sizing', 'object-fit', 'white-space', 'list-style-type', 'z-index', 'vertical-align'];
          origEls.forEach((el, i) => {
            const c = cloneEls[i]; if (!c) return;
            try {
              const cs = w.getComputedStyle(el);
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
          const vp = plan.viewports[0];
          const vw = w.innerWidth || vp.width, vh = w.innerHeight || vp.height;
          const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + vw + '" height="' + vh + '">' +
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
    };
    return env;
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
      driver: 'iframe (standalone app)',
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
      const doc = await loadDirect(frame, opts.buildUrl);
      if (!doc) {
        report.checks = Core.GATE_IDS.map(id => Core.normalizeCheck({
          gate: id, screen: '-', locale: plan.locales.join('/'), viewport: '-',
          check: 'attach', state: 'NOT-RUN',
          measured: { attachError, buildUrl: opts.buildUrl },
          expected: 'readable target DOM (same-origin, CORS-readable, or the command-line runner / DevTools panel)',
          reason: attachError + '; cross-origin builds cannot be driven from a standalone page. Use the command-line runner (cli/gatehouse-cli.js) or the DevTools extension panel.',
          console: [], network: []
        }));
        return finish(report);
      }
      mode = 'direct iframe (DOM readable)';
      report.attachMode = mode;
    }

    const env = createFrameEnv({ frame, plan, targetHtml, buildUrl: opts.buildUrl });
    const progress = msg => (onProgress || function () {})(msg);
    const first = await executeOnce(env, plan, 1, progress);
    const second = await executeOnce(env, plan, 2, progress);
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

  async function executeOnce(env, plan, runIndex, progress) {
    const checks = [];
    let store = {};
    for (const { phase, locale } of Gates.phaseList(plan)) {
      env.locale = locale;
      env.injectLocale = phase.load ? phase.load.injectLocale !== false : env.injectLocale;
      env.applyLocaleSetup = phase.load ? phase.load.applyLocaleSetup !== false : true;
      if (phase.load) {
        progress('execution ' + runIndex + '/2: ' + phase.id + (locale ? ' (' + locale + ')' : '') + ' — loading');
        await env.load({ locale, clear: phase.load.clear, seedInvalid: phase.load.seedInvalid,
          injectLocale: phase.load.injectLocale, viewport: plan.viewports[phase.load.viewport === 'phone' ? 0 : plan.viewports.length - 1] });
      } else {
        progress('execution ' + runIndex + '/2: ' + phase.id);
      }
      Gates.setEnv(env);
      const res = await Gates.runPhase(phase.id, store);
      checks.push(...(res.checks || []));
      store = res.store || store;
    }
    return checks;
  }

  window.GatehouseRunner = { runGatehouse };
})();
