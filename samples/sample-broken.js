(function () {
  'use strict';
  console.error('Broken planner boot error: budget module failed');
  console.warn('Broken planner warning: deprecated layout path');
  var KEY = 'gatehouse-sample-state';
  var raw = localStorage.getItem(KEY);
  var state;
  if (raw === null) {
    // Seeded leak: a fresh visitor inherits demo data.
    state = { name:'Demo User', budget:null, total:'NaN',
              items:['Seeded demo account','Seeded demo order'], nextId:3 };
    localStorage.setItem(KEY, JSON.stringify(state));
  } else {
    state = JSON.parse(raw); // no recovery: invalid storage crashes the app
    if (!Array.isArray(state.items)) state.items = [];
  }
  // Writes numeric garbage to storage on every load.
  state.budget = null; state.total = 'NaN';
  localStorage.setItem(KEY, JSON.stringify(state));

  function renderItems() {
    var list = document.getElementById('item-list');
    list.innerHTML = '';
    state.items.forEach(function (label, i) {
      var li = document.createElement('li');
      li.setAttribute('data-item', ''); li.setAttribute('data-item-id', String(i + 1));
      var span = document.createElement('span'); span.textContent = label;
      var btn = document.createElement('button');
      btn.type = 'button'; btn.setAttribute('data-action', 'delete');
      btn.setAttribute('data-delete-id', String(i + 1)); btn.textContent = 'Delete';
      li.appendChild(span); li.appendChild(btn); list.appendChild(li);
    });
  }
  function show(screen) {
    document.querySelectorAll('section').forEach(function (s) {
      s.classList.toggle('active', s.id === 'screen-' + screen);
    });
  }
  document.addEventListener('click', function (e) {
    var nav = e.target.closest('[data-nav]');
    if (nav) { show(nav.getAttribute('data-nav')); return; }
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    if (action === 'add') { state.items.push('Item ' + (state.nextId++)); renderItems(); }
    if (action === 'delete') {
      // No confirmation, no undo.
      var id = Number(btn.getAttribute('data-delete-id'));
      state.items.splice(id - 1, 1); renderItems();
    }
    if (action === 'theme') { /* does nothing, persists nothing */ }
  });
  var slider = document.getElementById('budget');
  // Ignores real drag input entirely.
  slider.addEventListener('pointerdown', function (e) { e.preventDefault(); });
  slider.addEventListener('pointermove', function (e) { e.preventDefault(); });
  slider.addEventListener('touchstart', function (e) { e.preventDefault(); }, { passive:false });
  // Programmatic value assignment on a timer instead of responding to the user.
  var flip = false;
  setInterval(function () { flip = !flip; slider.value = flip ? '700' : '200'; }, 700);
  renderItems(); show('home');
})();
