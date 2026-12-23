(function () {
  'use strict';
  var KEY = 'gatehouse-sample-state';
  var STR = {
    en: { navHome:'Home', navItems:'Items', navSettings:'Settings', homeTitle:'Plan your week',
      firstRun:'Welcome. This is your first visit, so your list starts empty and nothing is pre-filled.',
      budgetLabel:'Weekly budget', nameLabel:'Your name', chip1:'Groceries', chip2:'Transport', chip3:'Family',
      save:'Save plan', scroll1:'Monday: review the list with your family and agree on the three most important purchases.',
      scroll2:'Tuesday: compare prices at two shops before buying anything expensive.',
      scroll3:'Wednesday: set aside the transport money for the rest of the week.',
      scroll4:'Thursday: check what is left and move any spare amount into savings.',
      scroll5:'Friday: rest, then write next week plan together in the evening.',
      itemsTitle:'Your items', itemsHint:'Add the things you need, then remove them when they are done.',
      add:'Add item', confirmQ:'Delete this item for good?', confirmYes:'Yes, delete', confirmNo:'Keep it',
      deleted:'Item deleted.', undo:'Undo', emptyCopy:'Nothing here yet. Your list is empty.',
      emptyNext:'Add your first item', settingsTitle:'Settings',
      settingsHint:'Language and theme are saved on this device and restored when you return.',
      theme:'Switch theme', item:'Item', del:'Delete', budget:'Budget', unit:'EGP',
      saved:'Plan saved. Total saves:', themeNow:'Theme is now', light:'light', dark:'dark', alt:'Sunrise over green hills' },
    ar: { navHome:'الرئيسية', navItems:'العناصر', navSettings:'الإعدادات', homeTitle:'خطط لأسبوعك',
      firstRun:'مرحبًا بك. هذه زيارتك الأولى، لذا تبدأ قائمتك فارغة ولا يوجد شيء مُعبأ مسبقًا.',
      budgetLabel:'الميزانية الأسبوعية', nameLabel:'اسمك', chip1:'البقالة', chip2:'المواصلات', chip3:'العائلة',
      save:'احفظ الخطة', scroll1:'الاثنين: راجع القائمة مع عائلتك واتفقوا على أهم ثلاث مشتريات.',
      scroll2:'الثلاثاء: قارن الأسعار في متجرين قبل شراء أي شيء غالٍ.',
      scroll3:'الأربعاء: خصص مال المواصلات لبقية الأسبوع.',
      scroll4:'الخميس: تحقق مما تبقى وانقل أي مبلغ فائض إلى الادخار.',
      scroll5:'الجمعة: استرح، ثم اكتب خطة الأسبوع القادم معًا في المساء.',
      itemsTitle:'عناصرك', itemsHint:'أضف الأشياء التي تحتاجها، ثم احذفها عندما تنتهي منها.',
      add:'أضف عنصرًا', confirmQ:'هل تحذف هذا العنصر نهائيًا؟', confirmYes:'نعم، احذف', confirmNo:'احتفظ به',
      deleted:'تم حذف العنصر.', undo:'تراجع', emptyCopy:'لا يوجد شيء هنا بعد. قائمتك فارغة.',
      emptyNext:'أضف أول عنصر', settingsTitle:'الإعدادات',
      settingsHint:'تُحفظ اللغة والمظهر على هذا الجهاز ويُستعادان عند عودتك.',
      theme:'بدّل المظهر', item:'عنصر', del:'حذف', budget:'الميزانية', unit:'جنيه',
      saved:'تم حفظ الخطة. إجمالي مرات الحفظ:', themeNow:'المظهر الآن', light:'فاتح', dark:'داكن', alt:'شروق الشمس فوق تلال خضراء' }
  };
  function defaults() { return { name:'', budget:400, items:[], nextId:1, locale:'en', theme:'light', saves:0 }; }
  function load() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { raw = null; }
    if (raw === null) return { state: defaults(), firstRun: true };
    try {
      var p = JSON.parse(raw), d = defaults();
      if (!p || typeof p !== 'object') return { state: d, firstRun: true };
      if (typeof p.name === 'string') d.name = p.name;
      if (typeof p.budget === 'number' && isFinite(p.budget)) d.budget = Math.min(1000, Math.max(0, p.budget));
      if (Array.isArray(p.items)) d.items = p.items.filter(function (n) { return typeof n === 'number' && isFinite(n); });
      if (typeof p.nextId === 'number' && isFinite(p.nextId)) d.nextId = p.nextId;
      if (p.locale === 'ar' || p.locale === 'en') d.locale = p.locale;
      if (p.theme === 'dark' || p.theme === 'light') d.theme = p.theme;
      if (typeof p.saves === 'number' && isFinite(p.saves)) d.saves = p.saves;
      return { state: d, firstRun: false };
    } catch (e) { return { state: defaults(), firstRun: true }; }
  }
  var loaded = load();
  var state = loaded.state;
  var injected = window.__GH_LOCALE || new URLSearchParams(location.search).get('locale');
  if (injected === 'ar' || injected === 'en') state.locale = injected;
  var pendingDelete = null, lastDeleted = null;

  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  function t(k) { return STR[state.locale][k]; }
  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  function render() {
    document.documentElement.lang = state.locale;
    document.documentElement.dir = state.locale === 'ar' ? 'rtl' : 'ltr';
    document.body.classList.toggle('dark', state.theme === 'dark');
    $all('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    $('[data-first-run]').hidden = !loaded.firstRun;
    $('[data-photo]').alt = t('alt');
    var slider = $('#budget');
    if (document.activeElement !== slider) slider.value = String(state.budget);
    slider.setAttribute('aria-label', t('budgetLabel'));
    $('#budget-out').textContent = t('budget') + ': ' + state.budget + ' ' + t('unit');
    var name = $('#name');
    if (document.activeElement !== name) name.value = state.name;
    $('#saved-out').textContent = state.saves > 0 ? (t('saved') + ' ' + state.saves) : '';
    $('#settings-out').textContent = t('themeNow') + ' ' + t(state.theme) + '.';
    var list = $('#item-list');
    list.innerHTML = '';
    state.items.forEach(function (id) {
      var li = document.createElement('li');
      li.setAttribute('data-item', ''); li.setAttribute('data-item-id', String(id));
      var span = document.createElement('span'); span.textContent = t('item') + ' ' + id;
      var btn = document.createElement('button');
      btn.type = 'button'; btn.setAttribute('data-action', 'delete');
      btn.setAttribute('data-delete-id', String(id)); btn.textContent = t('del');
      li.appendChild(span); li.appendChild(btn); list.appendChild(li);
    });
    $('[data-empty]').hidden = state.items.length !== 0;
  }
  function show(screen) {
    $all('section').forEach(function (s) { s.classList.toggle('active', s.id === 'screen-' + screen); });
    $all('[data-nav]').forEach(function (b) {
      if (b.getAttribute('data-nav') === screen) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }
  document.addEventListener('click', function (e) {
    var nav = e.target.closest('[data-nav]');
    if (nav) { show(nav.getAttribute('data-nav')); return; }
    var loc = e.target.closest('[data-locale]');
    if (loc) { state.locale = loc.getAttribute('data-locale'); save(); render(); return; }
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    if (action === 'add' || action === 'add-empty') {
      state.items.push(state.nextId++); loaded.firstRun = false; save(); render();
    } else if (action === 'delete') {
      pendingDelete = Number(btn.getAttribute('data-delete-id'));
      $('[data-confirm-bar]').classList.add('show');
    } else if (action === 'cancel-delete') {
      pendingDelete = null; $('[data-confirm-bar]').classList.remove('show');
    } else if (action === 'confirm-delete') {
      var idx = state.items.indexOf(pendingDelete);
      if (idx >= 0) { lastDeleted = { id: pendingDelete, index: idx }; state.items.splice(idx, 1); }
      pendingDelete = null; $('[data-confirm-bar]').classList.remove('show');
      $('[data-undo-bar]').classList.add('show'); save(); render();
    } else if (action === 'undo') {
      if (lastDeleted) { state.items.splice(Math.min(lastDeleted.index, state.items.length), 0, lastDeleted.id); lastDeleted = null; }
      $('[data-undo-bar]').classList.remove('show'); save(); render();
    } else if (action === 'theme') {
      state.theme = state.theme === 'dark' ? 'light' : 'dark'; save(); render();
    } else if (action === 'save') {
      state.saves++; loaded.firstRun = false; save(); render();
    }
  });
  var slider = $('#budget');
  function sliderFromEvent(e) {
    var r = slider.getBoundingClientRect();
    var ratio = (e.clientX - r.left) / r.width;
    if (document.documentElement.dir === 'rtl') ratio = 1 - ratio;
    ratio = Math.min(1, Math.max(0, ratio));
    var v = Math.round((ratio * 1000) / 10) * 10;
    slider.value = String(v); state.budget = v; loaded.firstRun = false; save(); render();
  }
  var dragging = false;
  slider.addEventListener('pointerdown', function (e) {
    dragging = true;
    try { slider.setPointerCapture(e.pointerId); } catch (err) {}
    sliderFromEvent(e);
  });
  slider.addEventListener('pointermove', function (e) { if (dragging) sliderFromEvent(e); });
  slider.addEventListener('pointerup', function () { dragging = false; });
  slider.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { state.budget = Math.min(1000, state.budget + 10); save(); render(); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { state.budget = Math.max(0, state.budget - 10); save(); render(); }
  });
  $('#name').addEventListener('input', function (e) { state.name = e.target.value; loaded.firstRun = false; save(); });
  var box = $('[data-scroll]');
  box.addEventListener('wheel', function (e) { e.preventDefault(); box.scrollTop += e.deltaY; }, { passive: false });
  render(); show('home');
})();
