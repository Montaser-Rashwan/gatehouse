(function () {
  'use strict';
  const Core = window.GatehouseCore;
  const $ = id => document.getElementById(id);
  const STORE_KEY = 'gatehouse.runs.v1';
  let runs = [];
  try { runs = JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); } catch (e) { runs = []; }
  let current = runs[0] || null;
  let pendingPlan = null;

  function saveRuns() {
    const trimmed = runs.slice(0, 6);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(trimmed)); }
    catch (e) {
      // quota: keep runs without embedded screenshots
      const slim = trimmed.map(r => Object.assign({}, r, {
        checks: (r.checks || []).map(c => Object.assign({}, c, { screenshotData: null })) }));
      try { localStorage.setItem(STORE_KEY, JSON.stringify(slim)); } catch (e2) {}
    }
  }
  function status(msg) { $('status').textContent = msg; }
  function esc(s) { return window.GatehouseRender.esc(s); }

  function renderRunList() {
    const el = $('run-list');
    if (!runs.length) { el.innerHTML = '<p class="muted">No runs yet.</p>'; return; }
    el.innerHTML = runs.map((r, i) =>
      '<button type="button" class="run-item" data-run="' + i + '">' +
      window.GatehouseRender.chip(r.verdictState) + ' <b>' + esc(r.runName) + '</b>' +
      (r.acknowledged ? ' <span class="muted">acknowledged</span>' : '') +
      '<div class="meta mono">' + esc(r.id) + '<br>' + esc(r.buildUrl) + '<br>' + esc(r.startedAt) + '</div></button>'
    ).join('');
    el.querySelectorAll('[data-run]').forEach(b => b.addEventListener('click', () => {
      current = runs[Number(b.getAttribute('data-run'))];
      renderCurrent();
    }));
  }
  function renderCurrent() {
    renderRunList();
    if (!current) return;
    $('report').innerHTML = window.GatehouseRender.reportHtml(current);
    $('verdict').textContent = current.verdict;
    $('spec-version').textContent = current.specHash;
    $('copy-verdict').disabled = false;
    $('export-json').disabled = false;
    $('export-html').disabled = false;
    const canAck = current.verdictState === 'PASS' &&
      current.gates.every(g => g.state === 'PASS') && !current.acknowledged;
    $('acknowledge').disabled = !canAck;
    $('ack-note').textContent = current.acknowledged
      ? 'Acknowledged. The verdict above is the record.'
      : canAck
        ? 'PASS with zero not-run gates. This run may be acknowledged.'
        : 'Acknowledgement blocked: verdict is ' + current.verdictState +
          '. A run can be acknowledged only on PASS with zero not-run gates.';
  }
  function renderPlan(plan, specHash) {
    const li = items => '<ul class="plan-list">' + items.map(i => '<li class="mono">' + esc(i) + '</li>').join('') + '</ul>';
    $('plan').innerHTML = '<div class="card">' +
      '<p>Spec-version (SHA-256): <span class="mono measured">' + esc(specHash) + '</span></p>' +
      '<b>Screens, in execution order</b>' + li(plan.screens.map(s => s.name + '  ' + s.selector + '  nav=' + (s.nav || 'none'))) +
      '<b>Controls</b>' + li(plan.controls.map(c => c.name + '  ' + c.selector + '  type=' + c.type + '  screen=' + (c.screen || '-'))) +
      '<b>Locales</b>' + li([plan.locales.join(' / ')]) +
      '<b>Viewports</b>' + li(plan.viewports.map(v => v.name)) +
      '<b>Destructive actions</b>' + li(plan.destructive.map(d =>
        d.name + '  ' + d.selector + '  confirm=' + (d.confirm || 'MISSING') + '  undo=' + (d.undo || 'MISSING'))) +
      '<b>Persistence</b>' + li(['keys: ' + plan.persistence.keys.join(', '),
        'first-run: ' + (plan.persistence.firstRun || 'MISSING'),
        'first-run items: ' + plan.persistence.firstRunItems,
        'theme toggle: ' + (plan.persistence.themeToggle || 'MISSING')]) +
      '<b>Design tokens</b>' + li(Object.entries(plan.tokens).map(([k, v]) => k + ': ' + v)) +
      '<p class="muted">Gates G1–G13 execute in order, twice, and the two executions are diffed. ' +
      'A differing check is FLAKY and counts as NOT-RUN. Unreachable screens and unexecutable ' +
      'criteria are NOT-RUN with the reason recorded — never skipped, never passed.</p></div>';
  }

  async function parseCurrentSpec() {
    const specText = $('spec-text').value;
    if (!specText.trim()) { status('Paste a spec or load a .md file first.'); return null; }
    const plan = Core.parseSpec(specText);
    const pair = $('locale-pair').value.split(/[/,\s]+/).filter(Boolean);
    if (pair.length >= 2) plan.locales = pair.slice(0, 2);
    const specHash = await Core.hashSpec(specText);
    pendingPlan = { plan, specText, specHash };
    renderPlan(plan, specHash);
    $('spec-version').textContent = specHash;
    $('confirm-run').disabled = false;
    status('Plan parsed. Confirm it once to execute every gate in order.');
    return pendingPlan;
  }

  async function execute(buildUrl, runName) {
    if (!pendingPlan) await parseCurrentSpec();
    if (!pendingPlan) return;
    if (!buildUrl) { status('Enter a build URL first.'); return; }
    $('confirm-run').disabled = true;
    $('run-broken').disabled = true; $('run-clean').disabled = true;
    status('Running gates against ' + buildUrl + ' …');
    try {
      const report = await window.GatehouseRunner.runGatehouse({
        buildUrl, runName, specText: pendingPlan.specText,
        specHash: pendingPlan.specHash, plan: pendingPlan.plan, frame: $('target')
      }, msg => status(msg));
      runs.unshift(report);
      current = report;
      saveRuns();
      renderCurrent();
      const counts = report.gates.reduce((a, g) => { a[g.state]++; return a; },
        { PASS: 0, FAIL: 0, 'NOT-RUN': 0 });
      status('Done: ' + report.verdictState + ' — gates pass ' + counts.PASS +
        ' / fail ' + counts.FAIL + ' / not-run ' + counts['NOT-RUN'] + '. Report ' + report.id);
    } catch (e) {
      status('Run failed to execute: ' + e.message);
    } finally {
      $('confirm-run').disabled = false;
      $('run-broken').disabled = false; $('run-clean').disabled = false;
    }
  }

  async function runSample(kind) {
    status('Loading bundled spec for sample-' + kind + ' …');
    const specRes = await fetch('samples/spec.md');
    if (!specRes.ok) { status('Cannot load samples/spec.md (HTTP ' + specRes.status + '). Serve Gatehouse over HTTP.'); return; }
    $('spec-text').value = await specRes.text();
    const buildUrl = new URL('samples/sample-' + kind + '.html', location.href).href;
    $('build-url').value = buildUrl;
    $('run-name').value = 'sample-' + kind;
    $('locale-pair').value = 'en / ar';
    await parseCurrentSpec();
    await execute(buildUrl, 'sample-' + kind);
  }

  $('parse-plan').addEventListener('click', parseCurrentSpec);
  $('confirm-run').addEventListener('click', () =>
    execute($('build-url').value.trim(), $('run-name').value.trim() || 'Untitled run'));
  $('run-broken').addEventListener('click', () => runSample('broken'));
  $('run-clean').addEventListener('click', () => runSample('clean'));
  $('spec-file').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    $('spec-text').value = await file.text();
    status('Loaded spec file ' + file.name + '. Parse the plan to confirm it.');
  });
  $('copy-verdict').addEventListener('click', async () => {
    if (!current) return;
    try { await navigator.clipboard.writeText(current.verdict); status('Verdict copied.'); }
    catch (e) { status('Copy failed: ' + e.message); }
  });
  function download(name, content, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $('export-json').addEventListener('click', () => {
    if (current) download(current.id + '.json', JSON.stringify(current, null, 2), 'application/json');
  });
  $('export-html').addEventListener('click', () => {
    if (!current) return;
    const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<title>Gatehouse report ' + esc(current.id) + '</title><style>' +
      'body{font:14px/1.5 system-ui,sans-serif;background:#12110F;color:#EDE7DA;margin:24px}' +
      'pre{white-space:pre-wrap}img{max-width:100%}table{border-collapse:collapse}' +
      'td,th{border-bottom:1px solid #2E2A24;padding:6px;text-align:left;vertical-align:top}</style></head><body>' +
      '<h1>Gatehouse report — worst first</h1><pre>' + esc(current.verdict) + '</pre>' +
      window.GatehouseRender.reportHtml(current) + '</body></html>';
    download(current.id + '.html', html, 'text/html');
  });
  $('acknowledge').addEventListener('click', () => {
    if (!current || current.verdictState !== 'PASS') return;
    current.acknowledged = true;
    saveRuns(); renderCurrent();
    status('Run acknowledged on a PASS verdict with zero not-run gates.');
  });

  renderCurrent();
  // Deep links used by screenshots/automation: ?sample=broken|clean
  const sample = new URLSearchParams(location.search).get('sample');
  if (sample === 'broken' || sample === 'clean') runSample(sample);
})();
