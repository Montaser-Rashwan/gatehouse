/* Gatehouse harness: injected into the target build before its own scripts run.
   Served as an external same-origin file so the Gatehouse page CSP
   (script-src 'self', no 'unsafe-inline') does not block instrumentation
   inside the srcdoc iframe, which inherits the parent document CSP.
   Locale arrives via data-locale on this script tag. */
(function () {
  'use strict';
  window.__GH_LOG = [];
  var tag = document.currentScript;
  var locale = tag && tag.getAttribute('data-locale');
  if (locale) window.__GH_LOCALE = locale;
  var seed = 123456789;
  Math.random = function () {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  ['error', 'warn'].forEach(function (level) {
    var orig = console[level].bind(console);
    console[level] = function () {
      try {
        window.__GH_LOG.push({ kind: 'console', level: level,
          message: Array.prototype.map.call(arguments, function (a) {
            return String(a && a.message || a);
          }).join(' ') });
      } catch (e) {}
      orig.apply(null, arguments);
    };
  });
  window.addEventListener('error', function (e) {
    if (e.target && e.target !== window && (e.target.src || e.target.href)) {
      window.__GH_LOG.push({ kind: 'network', level: 'error',
        message: 'resource failed: ' + (e.target.src || e.target.href) });
    } else if (e.message) {
      window.__GH_LOG.push({ kind: 'exception', level: 'error', message: String(e.message) });
    }
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    window.__GH_LOG.push({ kind: 'rejection', level: 'error',
      message: String(e.reason && e.reason.message || e.reason) });
  });
  if (window.fetch) {
    var of = window.fetch;
    window.fetch = function () {
      var args = arguments;
      return of.apply(this, args).then(function (r) {
        if (!r.ok) window.__GH_LOG.push({ kind: 'network', level: 'error',
          message: 'fetch ' + r.status + ' ' + String(args[0]) });
        return r;
      }, function (err) {
        window.__GH_LOG.push({ kind: 'network', level: 'error',
          message: 'fetch failed ' + String(args[0]) });
        throw err;
      });
    };
  }
})();
