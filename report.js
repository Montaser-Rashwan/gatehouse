(function () {
  'use strict';
  var current = null;
  function show(report) {
    if (!report || !Array.isArray(report.checks)) throw new Error('not a Gatehouse report (missing checks array)');
    report.gates = report.gates || window.GatehouseCore.aggregateGates(report.checks);
    report.verdictState = report.verdictState || window.GatehouseCore.verdictState(report.gates);
    report.verdict = report.verdict || window.GatehouseCore.serializeVerdict(report);
    current = report;
    document.getElementById('report').innerHTML = window.GatehouseRender.reportHtml(report);
    document.getElementById('verdict').textContent = report.verdict;
    document.getElementById('spec-version').textContent = report.specHash || '—';
    document.getElementById('copy-verdict').disabled = false;
    document.getElementById('status').textContent =
      'Loaded ' + report.id + ': ' + report.verdictState + '.';
  }
  document.getElementById('load-report').addEventListener('click', function () {
    try { show(JSON.parse(document.getElementById('report-text').value)); }
    catch (e) { document.getElementById('status').textContent = 'Cannot load report: ' + e.message; }
  });
  document.getElementById('report-file').addEventListener('change', async function (e) {
    var file = e.target.files[0]; if (!file) return;
    try { show(JSON.parse(await file.text())); }
    catch (err) { document.getElementById('status').textContent = 'Cannot load report: ' + err.message; }
  });
  document.getElementById('copy-verdict').addEventListener('click', async function () {
    if (current) await navigator.clipboard.writeText(current.verdict);
  });
})();
