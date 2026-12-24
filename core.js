/* Gatehouse core: pure logic shared by browser UI, DevTools panel, report reader and Node tests.
   Hard rules encoded here:
   - gate/check states are PASS | FAIL | NOT-RUN only
   - NOT-RUN is never counted as pass
   - any FAIL => verdict FAIL; else any NOT-RUN => INCOMPLETE; PASS only with zero fail and zero not-run
   - no evidence => NOT-RUN (enforced in normalizeCheck) */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.GatehouseCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const HARNESS_VERSION = 'gatehouse-harness/1.0.0';
  const GATE_IDS = ['G1','G2','G3','G4','G5','G6','G7','G8','G9','G10','G11','G12','G13'];
  const GATE_NAMES = {
    G1:'Reachability, screen order, screenshot per screen/locale',
    G2:'Real input only (pointer/touch drag, keystrokes, taps, scroll)',
    G3:'Numeric sanity (NaN/null/undefined/Infinity/[object Object]/empty unit, storage)',
    G4:'Persistence across reload/locale/theme + invalid-storage recovery',
    G5:'Contrast from rendered computed styles (alpha compositing)',
    G6:'Console errors/warnings/exceptions/rejections/failed network',
    G7:'Images same-origin/local, loaded, real area, not flat placeholder where photo required',
    G8:'Empty states driven empty via own controls, copy + next action',
    G9:'Destructive confirm / cancel-no-remove / confirm-gone / undo-restored-original',
    G10:'Responsive 390x844, 768x1024, 1440x900 (overflow/clipping/fold/tap targets/fixed bars/selection)',
    G11:'Locale/direction both locales, no leftover primary script, no identical strings',
    G12:'First run after clear: spec first-run state, no seeded leak',
    G13:'Placeholder scan (lorem/TODO/TBD/FIXME/placeholder/sample/coming soon/repeated phrase)'
  };
  const DEFAULT_VIEWPORTS = [
    { name:'390x844', width:390, height:844 },
    { name:'768x1024', width:768, height:1024 },
    { name:'1440x900', width:1440, height:900 }
  ];

  /* ---------- spec parsing ----------
     Spec format (Markdown). Sections are ## headings; entries are "- key: value" or "- name: selector key=value".
     Example:
       ## Screens
       - home: #screen-home nav=[data-nav="home"]
       ## Controls
       - budget: #budget type=range screen=home
       ## Locales
       - primary: en
       - secondary: ar
       ## Destructive
       - delete: [data-action="delete"] screen=items confirm=[data-action="confirm-delete"] cancel=[data-action="cancel-delete"] undo=[data-action="undo"]
       ## Persistence
       - keys: my-state
       - first-run: [data-first-run]
       - first-run-items: 0
       - item: [data-item]
       - add: [data-action="add"]
       - theme-toggle: [data-action="theme"]
       ## Images
       - photo: [data-photo]
       ## Empty state
       - empty: [data-empty] screen=items next=[data-action="add"]
       ## Primary action
       - primary: [data-primary] screen=home
       ## Design tokens
       - --bg: #ffffff
       ## Expected console warnings
       - none
  */
  function parseAttrs(rest) {
    // Tokenize on spaces that are outside [] and quotes, so a selector such as
    // [data-action="delete"] stays in the head and only key=value pairs become attrs.
    const tokens = [];
    let cur = '', depth = 0, quote = null;
    for (const ch of String(rest)) {
      if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === '[') depth++;
      if (ch === ']') depth = Math.max(0, depth - 1);
      if (/\s/.test(ch) && depth === 0) { if (cur) tokens.push(cur); cur = ''; continue; }
      cur += ch;
    }
    if (cur) tokens.push(cur);
    const attrs = {}; const headParts = [];
    for (const tok of tokens) {
      const m = tok.match(/^([a-zA-Z-]+)=(.+)$/);
      if (m && !tok.startsWith('[')) attrs[m[1]] = m[2].replace(/^["']|["']$/g, '');
      else headParts.push(tok);
    }
    return { head: headParts.join(' '), attrs };
  }
  function parseSpec(text) {
    const plan = {
      screens: [], controls: [], locales: [], viewports: DEFAULT_VIEWPORTS.slice(),
      destructive: [], persistence: { keys: [], firstRun: null, firstRunItems: null, item: null, add: null, themeToggle: null },
      images: { photo: null }, emptyState: null, primary: null, tokens: {},
      localeSetup: {}, localeToggles: {}, back: null, session: [],
      expectedWarnings: [], raw: String(text || '')
    };
    let section = '';
    for (const rawLine of String(text || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      const h = line.match(/^#{1,3}\s+(.+)$/);
      if (h) { section = h[1].trim().toLowerCase(); continue; }
      if (!line.startsWith('-')) continue;
      const body = line.slice(1).trim();
      const colon = body.indexOf(':');
      if (colon < 0) continue;
      const key = body.slice(0, colon).trim();
      const rest = body.slice(colon + 1).trim();
      const { head, attrs } = parseAttrs(rest);
      if (section.startsWith('screen')) {
        plan.screens.push({ name: key, selector: head, nav: attrs.nav || null });
      } else if (section.startsWith('control')) {
        plan.controls.push({ name: key, selector: head, type: attrs.type || 'tap', screen: attrs.screen || null });
      } else if (section.startsWith('locale')) {
        if (key === 'primary' || key === 'secondary') plan.locales.push(rest.split(/\s+/)[0]);
        else if (key === 'pair') plan.locales = rest.split(/[/,\s]+/).filter(Boolean);
        // A build that switches language through its own control instead of a forced
        // locale: "setup-ar: <tap> > <tap>" is the tap path to that control, and
        // "toggle-ar: <selector>" names the control itself.
        else if (key.startsWith('setup-')) plan.localeSetup[key.slice(6)] = head.split('>').map(x => x.trim()).filter(Boolean);
        else if (key.startsWith('toggle-')) plan.localeToggles[key.slice(7)] = head;
      } else if (section.startsWith('viewport')) {
        const m = rest.match(/(\d+)x(\d+)/);
        if (m) {
          if (!plan._vpCustom) { plan.viewports = []; plan._vpCustom = true; }
          plan.viewports.push({ name: m[1] + 'x' + m[2], width: +m[1], height: +m[2] });
        }
      } else if (section.startsWith('destructive')) {
        plan.destructive.push({ name: key, selector: head, screen: attrs.screen || null,
          confirm: attrs.confirm || null, cancel: attrs.cancel || null, undo: attrs.undo || null });
      } else if (section.startsWith('persistence')) {
        if (key === 'keys') plan.persistence.keys = rest.split(/[,\s]+/).filter(Boolean);
        else if (key === 'first-run') plan.persistence.firstRun = head;
        else if (key === 'first-run-items') plan.persistence.firstRunItems = parseInt(rest, 10);
        else if (key === 'item') plan.persistence.item = head;
        else if (key === 'add') plan.persistence.add = head;
        else if (key === 'theme-toggle') plan.persistence.themeToggle = head;
        else if (key === 'name') plan.persistence.name = head;
      } else if (section.startsWith('image')) {
        if (key === 'photo') plan.images.photo = head;
      } else if (section.startsWith('empty')) {
        if (key === 'empty') plan.emptyState = { selector: head, screen: attrs.screen || null, next: attrs.next || null };
      } else if (section.startsWith('session')) {
        // "- name: <selector> text=<value> tap=1" — a step of the build's own sign-in.
        // Values may reference environment variables as $NAME; the CLI substitutes them
        // before the plan reaches the page, so credentials never live in the spec.
        if (attrs.tap) plan.session.push({ action: 'tap', selector: head });
        else if (attrs.key) plan.session.push({ action: 'key', selector: head, key: attrs.key });
        else if (attrs.text !== undefined) plan.session.push({ action: 'type', selector: head, value: attrs.text });
      } else if (section.startsWith('nav')) {
        if (key === 'back') plan.back = head;
      } else if (section.startsWith('primary')) {
        if (key === 'primary') plan.primary = { selector: head, screen: attrs.screen || null };
      } else if (section.startsWith('design') || section.startsWith('token')) {
        plan.tokens[key] = rest;
      } else if (section.startsWith('expected console') || section.startsWith('console')) {
        if (rest && rest.toLowerCase() !== 'none') plan.expectedWarnings.push(rest);
      }
    }
    delete plan._vpCustom;
    if (!plan.locales.length) plan.locales = ['en', 'ar'];
    plan.locales = plan.locales.slice(0, 2);
    return plan;
  }

  async function hashSpec(text) {
    const data = new TextEncoder().encode(String(text || ''));
    const subtle = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto.subtle : null;
    if (!subtle) throw new Error('crypto.subtle unavailable; cannot hash spec');
    const buf = await subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------- contrast ---------- */
  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim().toLowerCase();
    if (str === 'transparent') return { r:0, g:0, b:0, a:0 };
    let m = str.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      let hex = m[1];
      if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
      if (hex.length === 6) hex += 'ff';
      if (hex.length === 8) return { r:parseInt(hex.slice(0,2),16), g:parseInt(hex.slice(2,4),16),
        b:parseInt(hex.slice(4,6),16), a:parseInt(hex.slice(6,8),16)/255 };
      return null;
    }
    m = str.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const parts = m[1].split(/[,\/]/).map(s => s.trim());
      const chan = v => v.endsWith('%') ? Math.round(parseFloat(v) * 2.55) : parseFloat(v);
      return { r:chan(parts[0]), g:chan(parts[1]), b:chan(parts[2]),
               a: parts[3] === undefined ? 1 : (parts[3].endsWith('%') ? parseFloat(parts[3])/100 : parseFloat(parts[3])) };
    }
    return null;
  }
  function compositeOver(fg, bg) { // fg alpha-composited over bg (bg assumed opaque after compositing chain)
    const a = fg.a === undefined ? 1 : fg.a;
    return { r: fg.r*a + bg.r*(1-a), g: fg.g*a + bg.g*(1-a), b: fg.b*a + bg.b*(1-a), a: 1 };
  }
  function luminance(c) {
    const f = v => { v /= 255; return v <= 0.03928 ? v/12.92 : Math.pow((v + 0.055)/1.055, 2.4); };
    return 0.2126*f(c.r) + 0.7152*f(c.g) + 0.0722*f(c.b);
  }
  function contrastRatio(fg, bg) {
    const effBg = bg.a < 1 ? compositeOver(bg, {r:255,g:255,b:255,a:1}) : bg;
    const effFg = fg.a < 1 ? compositeOver(fg, effBg) : fg;
    const l1 = luminance(effFg), l2 = luminance(effBg);
    const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }
  function contrastThreshold(fontSizePx, fontWeight) {
    const bold = (typeof fontWeight === 'number' ? fontWeight >= 700 : /bold|[7-9]00/.test(String(fontWeight)));
    const large = fontSizePx >= 24 || (fontSizePx >= 18.66 && bold);
    return large ? 3 : 4.5;
  }

  /* ---------- scans ---------- */
  const NUMERIC_TOKENS = ['NaN', 'null', 'undefined', 'Infinity', '[object Object]'];
  function scanNumericText(text) {
    const hits = [];
    const s = String(text == null ? '' : text);
    for (const tok of NUMERIC_TOKENS) {
      const re = tok === '[object Object]' ? /\[object Object\]/g
        : new RegExp('(^|[^A-Za-z0-9_$])' + tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9_$]|$)', 'g');
      let m; while ((m = re.exec(s)) !== null) hits.push({ token: tok, index: m.index, context: s.slice(Math.max(0,m.index-24), m.index+tok.length+24) });
    }
    // empty unit: a bare currency/unit symbol with no number, e.g. "$ " or " EGP" alone or ": %"
    const unitRe = /(^|[\s:])(\$|€|£|%|EGP|USD|kg|km|px)(?=$|[\s.,;:)\]])/g;
    let um; while ((um = unitRe.exec(s)) !== null) {
      const before = s.slice(Math.max(0, um.index - 12), um.index + um[1].length);
      if (!/\d/.test(before)) hits.push({ token: 'empty-unit:' + um[2], index: um.index, context: s.slice(Math.max(0,um.index-24), um.index+24) });
    }
    return hits;
  }
  function scanStorageValue(raw) {
    // Returns hits for numeric fields stored as null / "NaN" / NaN-ish strings.
    const hits = [];
    if (raw == null) return hits;
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) {
      if (/\bNaN\b|\bnull\b|\bundefined\b|\bInfinity\b/.test(String(raw)))
        hits.push({ token: 'storage-unparseable-numeric', context: String(raw).slice(0, 120) });
      return hits;
    }
    (function walk(v, path) {
      if (v === null) {
        // null is a FAIL only for keys that look numeric by name
        if (/(amount|budget|price|total|count|value|qty|quantity|sum|cost|balance|score|rate|percent)/i.test(path))
          hits.push({ token: 'storage-null-numeric', path, context: path + '=null' });
      } else if (typeof v === 'string' && /^(NaN|undefined|Infinity|-Infinity)$/.test(v.trim())) {
        hits.push({ token: 'storage-' + v.trim(), path, context: path + '=' + v });
      } else if (typeof v === 'number' && !isFinite(v)) {
        hits.push({ token: 'storage-non-finite', path, context: path + '=' + v });
      } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, path + '[' + i + ']'));
      else if (v && typeof v === 'object') Object.keys(v).forEach(k => walk(v[k], path ? path + '.' + k : k));
    })(parsed, '');
    return hits;
  }
  const PLACEHOLDER_PATTERNS = [
    { id:'lorem', re:/lorem\s+ipsum/i }, { id:'TODO', re:/\bTODO\b/ }, { id:'TBD', re:/\bTBD\b/ },
    { id:'FIXME', re:/\bFIXME\b/ }, { id:'placeholder', re:/\bplaceholder\b/i },
    { id:'sample', re:/\bsample\b/i }, { id:'coming-soon', re:/coming\s+soon/i }
  ];
  function scanPlaceholders(text) {
    const s = String(text == null ? '' : text);
    const hits = [];
    for (const p of PLACEHOLDER_PATTERNS) {
      const m = s.match(p.re);
      if (m) hits.push({ token: p.id, context: s.slice(Math.max(0, m.index - 24), m.index + m[0].length + 24) });
    }
    // repeated phrase: same 4+ word phrase occurring 3+ times
    // Single letters and bare numbers are formatting, not copy: Arabic currency such as
    // "ر.س." breaks into one-letter tokens and a price list would otherwise look like a
    // repeated phrase. Only real words count toward repetition.
    const words = s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
      .filter(w => w.length > 1 && !/^[0-9\u0660-\u0669\u06f0-\u06f9\u066b\u066c.,]+$/.test(w))
      .filter(w => !/^(usd|eur|gbp|sar|aed|egp|kwd|qar|omr|bhd|jod|mad|tnd|dzd|lyd|iqd|try|inr|jpy|cny)$/i.test(w));
    const counts = {};
    for (let i = 0; i + 4 <= words.length; i++) {
      const phrase = words.slice(i, i + 4).join(' ');
      counts[phrase] = (counts[phrase] || 0) + 1;
    }
    for (const phrase of Object.keys(counts)) {
      if (counts[phrase] >= 3) hits.push({ token: 'repeated-phrase', context: '"' + phrase + '" x' + counts[phrase] });
    }
    return hits;
  }
  function scriptOf(text) {
    const s = String(text || '');
    return { arabic: (s.match(/[\u0600-\u06FF]/g) || []).length,
             latin: (s.match(/[A-Za-z]/g) || []).length };
  }

  /* ---------- checks, gates, verdict ---------- */
  function normalizeCheck(c) {
    const out = Object.assign({}, c);
    if (!['PASS','FAIL','NOT-RUN'].includes(out.state)) out.state = 'NOT-RUN';
    const hasEvidence = out.measured !== undefined && out.measured !== null &&
      !(typeof out.measured === 'object' && Object.keys(out.measured).length === 0);
    if (!hasEvidence && out.state !== 'NOT-RUN') {
      out.state = 'NOT-RUN';
      out.reason = (out.reason ? out.reason + '; ' : '') + 'no evidence recorded, forced NOT-RUN';
    }
    if (out.state === 'FAIL' && !out.fix) out.fix = 'Fix the measured value to meet the expected value, then re-run.';
    return out;
  }
  function aggregateGates(checks) {
    return GATE_IDS.map(id => {
      const mine = checks.filter(c => c.gate === id);
      let state;
      if (!mine.length) state = 'NOT-RUN';
      else if (mine.some(c => c.state === 'FAIL')) state = 'FAIL';
      else if (mine.some(c => c.state === 'NOT-RUN')) state = 'NOT-RUN';
      else state = 'PASS';
      return { id, name: GATE_NAMES[id], state,
        pass: mine.filter(c => c.state === 'PASS').length,
        fail: mine.filter(c => c.state === 'FAIL').length,
        notRun: mine.filter(c => c.state === 'NOT-RUN').length };
    });
  }
  function verdictState(gates) {
    if (gates.some(g => g.state === 'FAIL')) return 'FAIL';
    if (gates.some(g => g.state === 'NOT-RUN')) return 'INCOMPLETE';
    return 'PASS';
  }
  function serializeVerdict(report) {
    const gates = report.gates;
    const counts = {
      pass: gates.filter(g => g.state === 'PASS').length,
      fail: gates.filter(g => g.state === 'FAIL').length,
      notRun: gates.filter(g => g.state === 'NOT-RUN').length
    };
    const state = verdictState(gates);
    const failures = report.checks.filter(c => c.state === 'FAIL');
    const blocking = gates.filter(g => g.state !== 'PASS').map(g => g.id);
    const lines = [
      'GATEHOUSE VERDICT',
      'report: ' + report.id,
      'spec-version: ' + report.specHash,
      'build: ' + report.buildUrl,
      'harness: ' + report.harnessVersion,
      'gates: pass ' + counts.pass + ' / fail ' + counts.fail + ' / not-run ' + counts.notRun,
      'state: ' + state,
      'failures:'
    ];
    if (failures.length) {
      for (const f of failures) {
        lines.push('- ' + f.gate + ' ' + (f.screen || '-') + ' ' + (f.locale || '-') + ' ' +
          (f.viewport || '-') + ' - measured ' + JSON.stringify(f.measured) + ' vs expected ' + f.expected);
      }
    } else lines.push('- none');
    lines.push('blocking: ' + (blocking.length ? blocking.join(',') : 'none'));
    lines.push('issued: ' + report.endedAt);
    lines.push('Rule: done may only be claimed by quoting a PASS verdict with zero not-run gates. ' +
      'NOT-RUN is never a pass; any NOT-RUN gate makes the verdict INCOMPLETE (or FAIL when a gate also failed).');
    return lines.join('\n');
  }
  function diffRuns(a, b) {
    // Returns signatures whose state differs between the two executions (flaky).
    const key = c => [c.gate, c.screen, c.locale, c.viewport, c.check].join('|');
    const mapB = new Map(b.map(c => [key(c), c.state]));
    const flaky = [];
    for (const c of a) {
      if (mapB.has(key(c)) && mapB.get(key(c)) !== c.state)
        flaky.push({ key: key(c), first: c.state, second: mapB.get(key(c)) });
    }
    return flaky;
  }
  function makeReportId(now, rand) {
    const t = (now || new Date()).toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const r = Math.floor((rand === undefined ? Math.random() : rand) * 0xffffff).toString(16).padStart(6, '0');
    return 'gh-' + t + '-' + r;
  }

  return { HARNESS_VERSION, GATE_IDS, GATE_NAMES, DEFAULT_VIEWPORTS, parseSpec, hashSpec,
    parseColor, compositeOver, luminance, contrastRatio, contrastThreshold,
    scanNumericText, scanStorageValue, scanPlaceholders, scriptOf,
    normalizeCheck, aggregateGates, verdictState, serializeVerdict, diffRuns, makeReportId };
});
