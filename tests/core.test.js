'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Core = require('../core.js');

const specText = fs.readFileSync(path.join(__dirname, '..', 'samples', 'spec.md'), 'utf8');

function reportWith(gateStates) {
  const checks = Core.GATE_IDS.map((id, i) => ({
    gate: id, screen: 'home', locale: 'en', viewport: '390x844', check: 'c',
    state: gateStates[i], measured: { v: 1 }, expected: 'ok',
    fix: gateStates[i] === 'FAIL' ? 'fix it' : null
  }));
  const report = {
    id: 'gh-test-000001', specHash: 'abc123', buildUrl: 'https://example.test/app',
    harnessVersion: Core.HARNESS_VERSION, checks, endedAt: '2026-12-23T00:00:00.000Z'
  };
  report.gates = Core.aggregateGates(checks);
  return report;
}

test('verdict: all PASS gates => PASS, zero not-run', () => {
  const r = reportWith(Array(13).fill('PASS'));
  assert.strictEqual(Core.verdictState(r.gates), 'PASS');
  const v = Core.serializeVerdict(r);
  assert.match(v, /^GATEHOUSE VERDICT\nreport: gh-test-000001\nspec-version: abc123\nbuild: https:\/\/example\.test\/app\nharness: gatehouse-harness\/1\.0\.0\ngates: pass 13 \/ fail 0 \/ not-run 0\nstate: PASS\nfailures:\n- none\nblocking: none\nissued: 2026-12-23T00:00:00\.000Z/);
  assert.match(v, /done may only be claimed by quoting a PASS verdict with zero not-run/);
});

test('verdict: a single NOT-RUN blocks PASS and yields INCOMPLETE', () => {
  const states = Array(13).fill('PASS'); states[4] = 'NOT-RUN';
  const r = reportWith(states);
  assert.strictEqual(Core.verdictState(r.gates), 'INCOMPLETE');
  const v = Core.serializeVerdict(r);
  assert.match(v, /gates: pass 12 \/ fail 0 \/ not-run 1/);
  assert.match(v, /state: INCOMPLETE/);
  assert.match(v, /blocking: G5/);
});

test('verdict: FAIL wins over NOT-RUN, failures list measured vs expected', () => {
  const states = Array(13).fill('PASS'); states[0] = 'FAIL'; states[1] = 'NOT-RUN';
  const r = reportWith(states);
  assert.strictEqual(Core.verdictState(r.gates), 'FAIL');
  const v = Core.serializeVerdict(r);
  assert.match(v, /- G1 home en 390x844 - measured \{"v":1\} vs expected ok/);
  assert.match(v, /blocking: G1,G2/);
});

test('a gate with no checks is NOT-RUN, never a silent pass', () => {
  const gates = Core.aggregateGates([]);
  assert.ok(gates.every(g => g.state === 'NOT-RUN'));
  assert.strictEqual(Core.verdictState(gates), 'INCOMPLETE');
});

test('a check without evidence is forced NOT-RUN', () => {
  const c = Core.normalizeCheck({ gate: 'G1', state: 'PASS', measured: null, expected: 'x' });
  assert.strictEqual(c.state, 'NOT-RUN');
  assert.match(c.reason, /no evidence/);
  const c2 = Core.normalizeCheck({ gate: 'G1', state: 'PASS', measured: {}, expected: 'x' });
  assert.strictEqual(c2.state, 'NOT-RUN');
});

test('spec parser: bundled spec yields ordered screens, controls, locales, viewports, destructive, persistence', () => {
  const plan = Core.parseSpec(specText);
  assert.deepStrictEqual(plan.screens.map(s => s.name), ['home', 'items', 'settings']);
  assert.strictEqual(plan.screens[0].selector, '#screen-home');
  assert.strictEqual(plan.screens[0].nav, '[data-nav="home"]');
  assert.deepStrictEqual(plan.locales, ['en', 'ar']);
  assert.deepStrictEqual(plan.viewports.map(v => v.name), ['390x844', '768x1024', '1440x900']);
  assert.strictEqual(plan.controls.find(c => c.type === 'range').selector, '#budget');
  assert.strictEqual(plan.destructive[0].confirm, '[data-action="confirm-delete"]');
  assert.strictEqual(plan.destructive[0].selector, '[data-action="delete"]');
  assert.strictEqual(plan.persistence.add, '[data-action="add"]');
  assert.strictEqual(plan.persistence.themeToggle, '[data-action="theme"]');
  assert.strictEqual(plan.destructive[0].undo, '[data-action="undo"]');
  assert.deepStrictEqual(plan.persistence.keys, ['gatehouse-sample-state']);
  assert.strictEqual(plan.persistence.firstRunItems, 0);
  assert.strictEqual(plan.images.photo, '[data-photo]');
  assert.strictEqual(plan.emptyState.next, '[data-action="add-empty"]');
  assert.strictEqual(plan.primary.selector, '[data-primary]');
  assert.strictEqual(plan.tokens['--bg'], '#FBF7EE');
  assert.deepStrictEqual(plan.expectedWarnings, []);
});

test('spec hash: SHA-256 hex, stable, changes with the spec', async () => {
  const h1 = await Core.hashSpec(specText);
  const h2 = await Core.hashSpec(specText);
  const h3 = await Core.hashSpec(specText + '\n');
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.strictEqual(h1, h2);
  assert.notStrictEqual(h1, h3);
  const empty = await Core.hashSpec('');
  assert.strictEqual(empty, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('contrast: black on white is 21, identical colors are 1, alpha composites', () => {
  const black = Core.parseColor('#000000'), white = Core.parseColor('#ffffff');
  assert.ok(Math.abs(Core.contrastRatio(black, white) - 21) < 0.01);
  assert.ok(Math.abs(Core.contrastRatio(white, white) - 1) < 0.001);
  // 50% black over white == mid grey; ratio must be between 1 and 21 and match composite
  const half = Core.parseColor('rgba(0, 0, 0, 0.5)');
  const composited = Core.compositeOver(half, white);
  assert.strictEqual(Math.round(composited.r), 128);
  const ratio = Core.contrastRatio(half, white);
  assert.ok(ratio > 3.9 && ratio < 4.1, 'expected ~3.98, got ' + ratio);
  // the broken sample card: #777 on #8a8a8a must fail even the large-text threshold
  const broken = Core.contrastRatio(Core.parseColor('#777777'), Core.parseColor('#8a8a8a'));
  assert.ok(broken < 3, 'broken card ratio ' + broken);
  // clean sample primary: white on #7A4A1F must pass body threshold
  const clean = Core.contrastRatio(white, Core.parseColor('#7A4A1F'));
  assert.ok(clean >= 4.5, 'clean primary ratio ' + clean);
});

test('contrast thresholds: 4.5 body, 3 large (>=24px or >=18.66px bold)', () => {
  assert.strictEqual(Core.contrastThreshold(16, '400'), 4.5);
  assert.strictEqual(Core.contrastThreshold(23.9, '400'), 4.5);
  assert.strictEqual(Core.contrastThreshold(24, '400'), 3);
  assert.strictEqual(Core.contrastThreshold(19, '700'), 3);
  assert.strictEqual(Core.contrastThreshold(19, '400'), 4.5);
});

test('numeric scan: catches every forbidden token and empty unit, ignores clean text', () => {
  const dirty = 'Budget: NaN null undefined Infinity [object Object] EGP';
  const tokens = Core.scanNumericText(dirty).map(h => h.token);
  for (const t of ['NaN', 'null', 'undefined', 'Infinity', '[object Object]'])
    assert.ok(tokens.includes(t), 'missing ' + t + ' in ' + tokens.join(','));
  assert.deepStrictEqual(Core.scanNumericText('Budget: 400 EGP. Saved 3 times.'), []);
  assert.deepStrictEqual(Core.scanNumericText('الميزانية: 400 جنيه'), []);
  // words containing the token as a substring are not hits
  assert.deepStrictEqual(Core.scanNumericText('Nullable types and undefinedness'), []);
});

test('storage scan: null/NaN numeric fields fail, healthy state passes', () => {
  assert.ok(Core.scanStorageValue('{"budget":null,"total":"NaN"}').length >= 2);
  assert.deepStrictEqual(Core.scanStorageValue('{"budget":400,"items":[1,2],"name":""}'), []);
  assert.deepStrictEqual(Core.scanStorageValue(null), []);
  assert.ok(Core.scanStorageValue('{invalid NaN').length >= 1);
});

test('placeholder scan: lorem/TODO/TBD/FIXME/placeholder/sample/coming soon/repeated phrase', () => {
  const dirty = 'Lorem ipsum. TODO x. TBD. FIXME. placeholder sample coming soon. ' +
    'buy more things today buy more things today buy more things today';
  const tokens = Core.scanPlaceholders(dirty).map(h => h.token);
  for (const t of ['lorem', 'TODO', 'TBD', 'FIXME', 'placeholder', 'sample', 'coming-soon', 'repeated-phrase'])
    assert.ok(tokens.includes(t), 'missing ' + t + ' in ' + tokens.join(','));
  assert.deepStrictEqual(Core.scanPlaceholders('Plan your week. Add item. Save plan.'), []);
});

test('diffRuns: differing states are flaky, identical runs are not', () => {
  const a = [{ gate: 'G1', screen: 'home', locale: 'en', viewport: '390x844', check: 'x', state: 'PASS' }];
  const b = [{ gate: 'G1', screen: 'home', locale: 'en', viewport: '390x844', check: 'x', state: 'FAIL' }];
  assert.strictEqual(Core.diffRuns(a, b).length, 1);
  assert.strictEqual(Core.diffRuns(a, a).length, 0);
});

test('report id shape', () => {
  assert.match(Core.makeReportId(new Date('2026-12-23T10:00:00Z'), 0.5), /^gh-20261223100000-[0-9a-f]{6}$/);
});
