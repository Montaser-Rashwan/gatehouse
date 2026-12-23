/* Shared report rendering: main app, standalone report reader, DevTools panel. */
(function () {
  'use strict';
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
  }
  const ORDER = { FAIL: 0, 'NOT-RUN': 1, PASS: 2 };
  function chip(state) { return '<span class="chip ' + esc(state) + '">' + esc(state) + '</span>'; }

  function reportHtml(report) {
    const gates = report.gates || window.GatehouseCore.aggregateGates(report.checks || []);
    const checks = (report.checks || []).slice().sort((a, b) =>
      (ORDER[a.state] - ORDER[b.state]) || a.gate.localeCompare(b.gate));
    let h = '';
    h += '<div class="card"><dl class="kv">' +
      '<dt>Report</dt><dd class="mono">' + esc(report.id) + '</dd>' +
      '<dt>Run</dt><dd>' + esc(report.runName || '') + '</dd>' +
      '<dt>Build</dt><dd class="mono">' + esc(report.buildUrl) + '</dd>' +
      '<dt>Spec-version</dt><dd class="mono">' + esc(report.specHash) + '</dd>' +
      '<dt>Harness</dt><dd class="mono">' + esc(report.harnessVersion) + '</dd>' +
      '<dt>Started</dt><dd class="mono">' + esc(report.startedAt) + '</dd>' +
      '<dt>Ended</dt><dd class="mono">' + esc(report.endedAt) + '</dd>' +
      '<dt>Viewports</dt><dd class="mono">' + esc((report.viewportSet || []).join(', ')) + '</dd>' +
      '<dt>Locales</dt><dd class="mono">' + esc((report.localePair || []).join(' / ')) + '</dd>' +
      '<dt>Browser UA</dt><dd class="mono">' + esc(report.userAgent) + '</dd>' +
      '<dt>Attach</dt><dd>' + esc(report.attachMode || '') + '</dd>' +
      '<dt>Verdict</dt><dd>' + chip(report.verdictState || '') + '</dd></dl></div>';

    h += '<h2>Gates</h2><div class="gate-grid">' + gates.map(g =>
      '<div class="gate-card">' + chip(g.state) + ' <b>' + esc(g.id) + '</b> ' +
      '<span class="measured muted">pass ' + g.pass + ' / fail ' + g.fail + ' / not-run ' + g.notRun + '</span>' +
      '<div class="name">' + esc(g.name) + '</div></div>').join('') + '</div>';

    h += '<h2>Checks, worst first</h2><table class="checks"><thead><tr>' +
      '<th>State</th><th>Gate</th><th>Screen / locale / viewport</th><th>Check: measured vs expected</th></tr></thead><tbody>';
    for (const c of checks) {
      h += '<tr><td>' + chip(c.state) + '</td><td class="mono">' + esc(c.gate) + '</td>' +
        '<td>' + esc(c.screen || '-') + '<br><span class="muted measured">' + esc(c.locale || '-') +
        ' · ' + esc(c.viewport || '-') + '</span></td><td>' +
        '<b>' + esc(c.check) + '</b>' +
        (c.reason ? '<div class="muted">' + esc(c.reason) + '</div>' : '') +
        '<div class="measured">measured: ' + esc(JSON.stringify(c.measured)) + '</div>' +
        '<div class="muted">expected: ' + esc(c.expected) + '</div>' +
        (c.state === 'FAIL' && c.fix ? '<div class="fix"><b>Required fix:</b> ' + esc(c.fix) + '</div>' : '') +
        '<details class="evidence"><summary>Evidence</summary>' +
        '<pre>' + esc(JSON.stringify({ gate: c.gate, screen: c.screen, locale: c.locale, viewport: c.viewport,
          state: c.state, check: c.check, measured: c.measured, expected: c.expected,
          screenshot: c.screenshot || null, console: c.console || [], network: c.network || [] }, null, 2)) + '</pre>' +
        (c.screenshotData ? '<img alt="Screenshot evidence for ' + esc(c.gate + ' ' + c.screen + ' ' + c.locale) +
          '" src="' + c.screenshotData + '"><div class="muted measured">' + esc(c.screenshot || '') +
          (c.screenshotNote ? ' — ' + esc(c.screenshotNote) : '') + '</div>' : '') +
        '</details></td></tr>';
    }
    h += '</tbody></table>';
    return h;
  }
  window.GatehouseRender = { reportHtml, esc, chip };
})();
