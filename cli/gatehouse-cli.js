#!/usr/bin/env node
/* Gatehouse command-line runner.

   Drives a real Chrome over the DevTools protocol, so a build on any origin can be
   judged with no extension and no same-origin requirement. The thirteen gates are the
   ones in gates.js, shared with the standalone app: this file owns navigation, viewport
   emulation, storage clearing and pixel screenshots, and nothing about how a gate is
   measured. Verdict rules are core.js's, unchanged: PASS / FAIL / NOT-RUN, NOT-RUN is
   never a pass, any NOT-RUN makes the verdict INCOMPLETE.

   No npm installs: node's built-in WebSocket talks to Chrome, and Chrome is launched
   with a remote-debugging port.

   Usage:
     node cli/gatehouse-cli.js --url https://example.com --spec cli/specs/nasaq.spec.md \
       --viewports 390x844,1440x900 --locales ar,en --out out/nasaq
*/
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Core = require('../core.js');

const ROOT = path.join(__dirname, '..');

/* ---------------- args ---------------- */
function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    a[key] = val;
  }
  return a;
}
const args = parseArgs(process.argv.slice(2));
if (!args.url || !args.spec) {
  console.error('usage: gatehouse-cli --url <build url> --spec <spec.md> [--out dir] [--viewports 390x844,1440x900] [--locales ar,en] [--executions 2] [--settle 400] [--chrome google-chrome]');
  process.exit(2);
}
const BUILD_URL = args.url;
const SPEC_PATH = path.resolve(args.spec);
const OUT_DIR = path.resolve(args.out || path.join(ROOT, 'out', 'run-' + Date.now()));
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
const EXECUTIONS = Number(args.executions || 2);
const SETTLE_MS = Number(args.settle || 400);
// CHROME_PATH lets a CI image point at its own binary (GitHub's runner ships
// google-chrome-stable, not google-chrome).
const CHROME = args.chrome || process.env.CHROME_PATH || 'google-chrome';
const PHASE_TIMEOUT_MS = Number(args['phase-timeout'] || 150000);

/* ---------------- CDP plumbing ---------------- */
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.addEventListener('message', ev => {
      let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.method + ' ' + msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) { for (const h of this.handlers) h(msg); }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) { this.handlers.push(fn); return () => { this.handlers = this.handlers.filter(h => h !== fn); }; }
  waitFor(method, sessionId, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => { off(); reject(new Error('timeout waiting for ' + method)); }, timeoutMs);
      const off = this.on(m => { if (m.method === method && (!sessionId || m.sessionId === sessionId)) { clearTimeout(to); off(); resolve(m.params); } });
    });
  }
}

async function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gatehouse-'));
  const chromeArgs = ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--user-data-dir=' + dir, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
    '--disable-sync', '--metrics-recording-only', '--mute-audio', '--hide-crash-restore-bubble',
    '--force-device-scale-factor=1', '--window-size=1440,900', 'about:blank'];
  const child = spawn(CHROME, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const to = setTimeout(() => reject(new Error('chrome did not expose a DevTools endpoint in 25s\n' + buf.slice(-1500))), 25000);
    const onData = d => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(to); child.stderr.off('data', onData); resolve(m[1]); }
    };
    child.stderr.on('data', onData);
    child.on('exit', code => reject(new Error('chrome exited with ' + code + '\n' + buf.slice(-1500))));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  return { child, cdp: new CDP(ws), profile: dir };
}

/* ---------------- page-side code, injected before any page script ---------------- */
function injectedSource(plan, locale, opts) {
  const harness = fs.readFileSync(path.join(ROOT, 'harness.js'), 'utf8');
  const core = fs.readFileSync(path.join(ROOT, 'core.js'), 'utf8');
  const gates = fs.readFileSync(path.join(ROOT, 'gates.js'), 'utf8');
  const envInit = `
window.__GH_HOST_BRIDGE__ = true;
// The build reads the locale the driver was asked for. The app's iframe driver
// passes it on the harness tag; here it has to be set before the page's scripts run.
// Only while the origin has no storage: a locale the page itself saved must win on
// reload, or the persistence gate measures the driver instead of the build.
try { if (!window.localStorage.length) window.__GH_LOCALE = ${JSON.stringify(locale)}; } catch (e) {}
window.__ghPending = {};
window.__ghSeq = 0;
window.__ghResolve = function (id, json) {
  var p = window.__ghPending[id];
  if (p) { delete window.__ghPending[id]; var v; try { v = JSON.parse(json); } catch (e) { v = { ok: false, error: 'bad host reply' }; } p(v); }
};
// NOTE: the transport is the DevTools binding window.__ghHost; this helper must not
// share its name or it would shadow the binding and call itself.
function __ghHostCall(method, arg) {
  return new Promise(function (resolve) {
    var id = ++window.__ghSeq;
    var done = false;
    window.__ghPending[id] = function (json) { done = true; resolve(json); };
    setTimeout(function () {
      if (!done && window.__ghPending[id]) { delete window.__ghPending[id]; resolve({ ok: false, error: 'host bridge timeout for ' + method }); }
    }, 20000);
    window.__ghHost(String(JSON.stringify({ id: id, method: method, arg: arg })));
  });
}
window.GatehousePageEnv = {
  plan: ${JSON.stringify(plan)},
  locale: ${JSON.stringify(locale)},
  settleMs: ${SETTLE_MS},
  injectLocale: ${opts.injectLocale !== false},
  applyLocaleSetup: ${opts.applyLocaleSetup !== false},
  win: function () { return window; },
  doc: function () { return document; },
  origin: function () { return location.origin; },
  setViewport: function (vp) { return __ghHostCall('setViewport', vp); },
  capture: function (label) { return __ghHostCall('capture', { label: label }); },
  storageOf: function () {
    var out = {};
    (window.GatehousePageEnv.plan.persistence.keys || []).forEach(function (k) {
      try { out[k] = localStorage.getItem(k); } catch (e) { out[k] = null; }
    });
    return out;
  },
  storageKeys: function () { try { return Object.keys(localStorage); } catch (e) { return []; } },
  log: function () { return (window.__GH_LOG || []).slice(); }
};
window.GatehouseGates.setEnv(window.GatehousePageEnv);
`;
  return [harness, ';', core, ';', gates, ';', envInit].join('\n');
}

/* ---------------- one load of the target ---------------- */
async function loadTarget(session, opts) {
  const { cdp, plan, locale } = opts;
  const origin = new URL(BUILD_URL).origin;
  if (opts.clear) {
    // Leave the app first: a client-rendered build can flush its state on unload, so
    // clearing while it is still loaded lets it write the state straight back.
    await cdp.send('Page.navigate', { url: 'about:blank' }, session).catch(() => {});
    await new Promise(r => setTimeout(r, 150));
    // storageTypes takes a comma list of the documented values; 'session_storage' is not
    // one of them and an unknown value makes the whole call fail.
    await cdp.send('Storage.clearDataForOrigin',
      { origin, storageTypes: 'local_storage,cookies,service_workers,cache_storage' }, session).catch(e => {
        process.stderr.write('warning: clearDataForOrigin failed: ' + e.message + '\n');
      });
    opts.reload = false;
  }
  // A fresh document script per load: locale and flags are baked in.
  if (opts.scriptId) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: opts.scriptId }, session).catch(() => {});
  const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument',
    { source: injectedSource(plan, locale, opts) }, session);
  opts.scriptId = identifier;
  await cdp.send('Runtime.addBinding', { name: '__ghHost' }, session).catch(() => {});

  const vp = opts.viewport;
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.width < 600 }, session);
  const loaded = cdp.waitFor('Page.loadEventFired', session, 45000);
  if (opts.reload) await cdp.send('Page.reload', { ignoreCache: false }, session);
  else await cdp.send('Page.navigate', { url: BUILD_URL }, session);
  await loaded.catch(() => {});
  await new Promise(r => setTimeout(r, SETTLE_MS));
  return identifier;
}

/* ---------------- screenshots and viewport changes requested from the page ---------------- */
function hostHandler(session, cdp, state) {
  return async msg => {
    if (msg.method !== 'Runtime.bindingCalled' || msg.params.name !== '__ghHost') return;
    let req; try { req = JSON.parse(msg.params.payload); } catch (e) { return; }
    let result = { ok: false };
    try {
      if (req.method === 'capture') {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, session);
        const label = String((req.arg && req.arg.label) || 'shot').replace(/[^\w.-]+/g, '_');
        const file = path.join(SHOT_DIR, label + '.png');
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        state.shots.push(file);
        result = { path: path.relative(OUT_DIR, file), dataUrl: null,
          note: 'compositor screenshot (Page.captureScreenshot) written to ' + path.relative(OUT_DIR, file) };
      } else if (req.method === 'setViewport') {
        const vp = req.arg;
        await cdp.send('Emulation.setDeviceMetricsOverride',
          { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.width < 600 }, session);
        result = { ok: true, width: vp.width, height: vp.height };
      }
    } catch (e) { result = { ok: false, error: String(e && e.message || e) }; }
    await cdp.send('Runtime.evaluate',
      { expression: 'window.__ghResolve(' + req.id + ',' + JSON.stringify(JSON.stringify(result)) + ')' }, session).catch(() => {});
  };
}

// A single-page build can navigate while a phase is running (a tap on a link changes the
// route). The evaluate that was in flight is dropped with the old document, so the phase
// is retried once on the new document instead of failing the run.
const NAVIGATION_ERRORS = /navigated or closed|Execution context was destroyed|Cannot find context|Inspected target/i;

async function runPhase(cdp, session, phaseId, store, ctx) {
  const expression = 'window.GatehouseGates.runPhase(' + JSON.stringify(phaseId) + ',' + JSON.stringify(store) + ')';
  const attempt = () => Promise.race([
    evaluate(cdp, session, expression),
    new Promise((_, rej) => setTimeout(() => rej(new Error('phase ' + phaseId + ' timed out after ' + PHASE_TIMEOUT_MS + 'ms')), PHASE_TIMEOUT_MS))
  ]);
  try {
    return await attempt();
  } catch (e) {
    if (!NAVIGATION_ERRORS.test(String(e && e.message))) throw e;
    ctx.onNavigated();
    process.stderr.write('  note: the page navigated during ' + phaseId + '; waiting for the new document and retrying the phase once\n');
    const loaded = cdp.waitFor('Page.loadEventFired', session, 45000).catch(() => {});
    await loaded;
    await new Promise(r => setTimeout(r, Math.max(SETTLE_MS, 800)));
    await cdp.send('Runtime.addBinding', { name: '__ghHost' }, session).catch(() => {});
    const ready = await evaluate(cdp, session, 'typeof window.GatehouseGates === "object"').catch(() => false);
    if (!ready) throw new Error('phase ' + phaseId + ' could not be retried: the gate code is not in the new document');
    return await attempt();
  }
}

async function evaluate(cdp, session, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session);
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error('page exception: ' + (d.exception && (d.exception.description || d.exception.value) || d.text));
  }
  return r.result.value;
}

/* ---------------- the run ---------------- */
async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const specText = fs.readFileSync(SPEC_PATH, 'utf8');
  const plan = Core.parseSpec(specText);
  if (args.viewports) plan.viewports = args.viewports.split(/[,\s]+/).filter(Boolean).map(v => {
    const m = v.match(/(\d+)x(\d+)/); return { name: m[1] + 'x' + m[2], width: +m[1], height: +m[2] };
  });
  if (args.locales) plan.locales = args.locales.split(/[,\s]+/).filter(Boolean).slice(0, 2);
  const specHash = await Core.hashSpec(specText);
  // Session values may be $NAME references: substitute from the environment so a
  // committed spec never carries a credential. A missing variable is an error, not a
  // silently empty field.
  const missingEnv = [];
  for (const step of plan.session || []) {
    if (step.value === undefined) continue;
    step.value = String(step.value).replace(/\$([A-Z0-9_]+)/g, (m, name) => {
      if (process.env[name] === undefined) { missingEnv.push(name); return ''; }
      return process.env[name];
    });
  }
  if (missingEnv.length) {
    console.error('missing environment variable(s) for the session steps: ' + missingEnv.join(', '));
    process.exit(2);
  }

  const { child, cdp, profile } = await launchChrome();
  const state = { shots: [] };
  let report;
  try {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    const off = cdp.on(hostHandler(sessionId, cdp, state));

    const startedAt = new Date();
    const reportObj = {
      id: Core.makeReportId(startedAt),
      runName: args.name || path.basename(SPEC_PATH, '.md'),
      buildUrl: BUILD_URL,
      specHash,
      specText,
      plan: { screens: plan.screens, controls: plan.controls, locales: plan.locales,
        viewports: plan.viewports, destructive: plan.destructive, persistence: plan.persistence,
        images: plan.images, emptyState: plan.emptyState, primary: plan.primary, tokens: plan.tokens,
        localeSetup: plan.localeSetup, localeToggles: plan.localeToggles },
      harnessVersion: Core.HARNESS_VERSION,
      driver: 'cdp (real Chrome, page-driven)',
      attachMode: 'page (DevTools protocol: the build\'s own DOM, styles, storage and console)',
      viewportSet: plan.viewports.map(v => v.name),
      localePair: plan.locales.slice(),
      userAgent: null,
      startedAt: startedAt.toISOString(),
      determinism: {
        viewports: plan.viewports, devicePixelRatio: 1, timezone: 'system (recorded by the page)',
        seed: 123456789,
        inputModel: 'dispatched PointerEvent/KeyboardEvent/wheel/tap at element coordinates; text via browser insertText editing command; runner never assigns control values',
        executions: EXECUTIONS, settleMs: SETTLE_MS
      },
      checks: [], gates: [], verdict: '', acknowledged: false
    };

    const runs = [];
    for (let exec = 1; exec <= EXECUTIONS; exec++) {
      const checks = [];
      const navigations = [];
      let store = {};
      let scriptId = null;
      let firstLoad = true;
      let phases = require('../gates.js').phaseList(plan);
      if (args.only) phases = phases.filter(x => args.only.split(',').includes(x.phase.id));
      for (const { phase, locale } of phases) {
        const load = phase.load;
        let vp = plan.viewports[plan.viewports.length - 1];
        if (load) {
          if (load.viewport === 'phone') vp = plan.viewports[0];
          if (load.seedInvalid !== undefined) {
            // The seeded load needs the origin to exist first: load clean, seed, reload.
            if (firstLoad) {
              scriptId = await loadTarget(sessionId, { cdp, plan, locale, clear: true, viewport: vp, scriptId, reload: false, injectLocale: load.injectLocale, applyLocaleSetup: load.applyLocaleSetup });
              firstLoad = false;
            } else {
              scriptId = await loadTarget(sessionId, { cdp, plan, locale, clear: true, viewport: vp, scriptId, reload: true, injectLocale: load.injectLocale, applyLocaleSetup: load.applyLocaleSetup });
            }
            for (const k of plan.persistence.keys) {
              await evaluate(cdp, sessionId, 'localStorage.setItem(' + JSON.stringify(k) + ',' + JSON.stringify(load.seedInvalid) + ')');
            }
            scriptId = await loadTarget(sessionId, { cdp, plan, locale, clear: false, viewport: vp, scriptId, reload: true, injectLocale: load.injectLocale, applyLocaleSetup: load.applyLocaleSetup });
          } else {
            scriptId = await loadTarget(sessionId, { cdp, plan, locale, clear: !!load.clear, viewport: vp,
              scriptId, reload: !firstLoad && load.injectLocale !== false,
              injectLocale: load.injectLocale, applyLocaleSetup: load.applyLocaleSetup });
            firstLoad = false;
          }
        }
        if (args.debug) {
          const keys = await evaluate(cdp, sessionId, 'Object.keys(localStorage)').catch(e => 'n/a');
          const body = await evaluate(cdp, sessionId, '(document.body.innerText||"").slice(0,60)').catch(e => 'n/a');
          process.stderr.write('  debug storage=' + JSON.stringify(keys) + ' text=' + JSON.stringify(body) + '\n');
        }
        process.stderr.write('execution ' + exec + '/' + EXECUTIONS + ': ' + phase.id + (locale ? ' (' + locale + ')' : '') + '\n');
        const res = await runPhase(cdp, sessionId, phase.id, store, {
          plan, locale, onNavigated: () => { navigations.push(phase.id); }
        });
        if (!res) throw new Error('phase ' + phase.id + ' returned nothing');
        checks.push(...(res.checks || []));
        store = res.store || store;
      }
      runs.push(checks);
      reportObj.navigations = (reportObj.navigations || []).concat(navigations);
    }
    off();

    const flaky = Core.diffRuns(runs[0], runs[1] || []);
    reportObj.flaky = flaky;
    const flakyKeys = new Set(flaky.map(f => f.key));
    reportObj.checks = runs[0].map(c => {
      const key = [c.gate, c.screen, c.locale, c.viewport, c.check].join('|');
      if (!flakyKeys.has(key)) return Core.normalizeCheck(c);
      const f = flaky.find(x => x.key === key);
      return Core.normalizeCheck(Object.assign({}, c, {
        state: 'NOT-RUN',
        measured: { flaky: true, firstExecution: f.first, secondExecution: f.second, originalMeasured: c.measured },
        reason: 'FLAKY: state differed between the two deterministic executions; counts as NOT-RUN'
      }));
    });
    reportObj.endedAt = new Date().toISOString();
    reportObj.gates = Core.aggregateGates(reportObj.checks);
    reportObj.verdictState = Core.verdictState(reportObj.gates);
    reportObj.verdict = Core.serializeVerdict(reportObj);
    try {
      reportObj.userAgent = await evaluate(cdp, sessionId, 'navigator.userAgent');
      reportObj.timezone = await evaluate(cdp, sessionId, 'Intl.DateTimeFormat().resolvedOptions().timeZone');
    } catch (e) {}
    report = reportObj;
  } finally {
    try { child.kill('SIGKILL'); } catch (e) {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  }

  fs.writeFileSync(path.join(OUT_DIR, report.id + '.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, report.id + '.verdict.txt'), report.verdict + '\n');
  const lines = [report.verdict, '', 'GATES'];
  for (const g of report.gates) {
    lines.push('- ' + g.id + ' ' + g.state + ' (pass ' + g.pass + ' / fail ' + g.fail + ' / not-run ' + g.notRun + ') ' + g.name);
  }
  const notRun = report.checks.filter(c => c.state === 'NOT-RUN');
  if (notRun.length) {
    lines.push('', 'NOT-RUN WITH REASON');
    for (const c of notRun) lines.push('- ' + c.gate + ' ' + (c.screen || '-') + ' ' + (c.locale || '-') + ' ' + (c.viewport || '-') + ' ' + c.check + ': ' + (c.reason || 'no reason recorded'));
  }
  const out = lines.join('\n');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.txt'), out + '\n');
  console.log(out);
  console.error('\nreport: ' + path.join(OUT_DIR, report.id + '.json'));
  console.error('screenshots: ' + state.shots.length + ' in ' + SHOT_DIR);
}

main().catch(e => { console.error('gatehouse-cli failed: ' + (e && e.stack || e)); process.exit(1); });
