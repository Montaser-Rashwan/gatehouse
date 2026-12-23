/* Registers the Gatehouse panel in Chrome DevTools for the inspected page. */
chrome.devtools.panels.create('Gatehouse', '', 'panel.html', function (panel) {
  panel.onShown.addListener(function () { /* panel.html drives itself */ });
});
