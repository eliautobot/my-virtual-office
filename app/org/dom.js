/* Organization layer: the small pieces every screen is made of (contract section 10).
 *
 * - Words come from text.js by key and are remembered per element (say, sayAttr), so a change of the interface
 *   language repaints them in place. The window opts out of the page-wide translator (data-i18n-skip): what people
 *   and agents wrote is never translated or parsed, it only ever goes in through textContent.
 * - list() keeps a list in step with its data row by row: a row that is still there keeps its element, so focus, a
 *   selection, an open row and the scroll position survive a live update.
 * - drafts: every text box with a draft key gets its text back after an update, a closed window or a reload of the page
 *   (this tab only: sessionStorage), together with the request id it was sent under, so "Try again" never posts twice. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  if (Org.dom) return;
  var said = new WeakMap();      // element -> { '': [key, vars], 'aria-label': [key, vars] }
  var times = new WeakMap();     // <time> -> { ms, style }
  var ids = 0;

  function uid(prefix) { ids += 1; return 'vo-org-' + prefix + '-' + ids; }

  // ---------------------------------------------------------------- words
  /** The text for a key, in the interface language. A value may itself be a [key, values] pair. */
  function t(key, vars) {
    var source = Org.text[key];
    if (source == null) source = key;
    var filled = {};
    Object.keys(vars || {}).forEach(function (k) { filled[k] = Array.isArray(vars[k]) ? t(vars[k][0], vars[k][1]) : vars[k] == null ? '' : vars[k]; });
    if (root.VOI18n) {
      // (Org.textOwn: its translation is kept under "org::" + the text; without one that comes back as it is)
      var own = Org.textOwn.indexOf(key) < 0 ? '' : root.VOI18n.t('org::' + source, filled);
      return own && own.indexOf('org::') !== 0 ? own : root.VOI18n.t(source, filled);
    }
    return source.replace(/\{(\w+)\}/g, function (all, name) { return filled[name] == null ? all : String(filled[name]); });
  }
  /** One of two keys by number (one job, 3 jobs). */
  function count(n, one, many) { return [n === 1 ? one : many, { n: number(n) }]; }
  function language() { return (root.VOI18n && root.VOI18n.language) || 'en'; }
  function number(n) { return Number(n || 0).toLocaleString(language()); }

  function text(node, value) {
    value = value == null ? '' : String(value);
    if (node.textContent !== value) node.textContent = value;
    return node;
  }
  function remember(node, slot, key, vars) {
    var all = said.get(node);
    if (!all) said.set(node, all = {});
    all[slot] = [key, vars];
  }
  function say(node, key, vars) {
    if (Array.isArray(key)) { vars = key[1]; key = key[0]; }
    remember(node, '', key, vars);
    return text(node, t(key, vars));
  }
  function sayAttr(node, name, key, vars) {
    if (Array.isArray(key)) { vars = key[1]; key = key[0]; }
    remember(node, name, key, vars);
    var value = t(key, vars);
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    return node;
  }
  /** Text a person or an agent wrote: shown as it is, never translated. */
  function data(node, value) {
    var all = said.get(node);
    if (all) delete all[''];
    return text(node, value);
  }
  /** Repaints every label and time under a root (a new language, or time passing). */
  function repaint(host) {
    [host].concat(Array.prototype.slice.call(host.querySelectorAll('*'))).forEach(function (node) {
      var all = said.get(node);
      if (all) Object.keys(all).forEach(function (slot) { var p = all[slot]; if (slot) sayAttr(node, slot, p[0], p[1]); else say(node, p[0], p[1]); });
      if (times.has(node)) paintTime(node);
    });
  }

  // ---------------------------------------------------------------- elements
  function el(tag, cls, key, vars) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (key != null) say(node, key, vars);
    return node;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function icon(name, cls) {
    return root.VOIcon ? root.VOIcon.svg(name, cls) : el('span', cls || '');
  }
  function setIcon(host, name) {
    if (host.dataset.icon === name) return;
    host.dataset.icon = name;
    host.replaceChildren(icon(name));
  }
  /** kind: '' | 'primary' | 'danger' | 'ghost'. The click handler may return a promise: the button waits for it. */
  function button(key, name, onClick, kind, vars) {
    var b = el('button', 'vo-btn' + (kind ? ' vo-btn--' + kind : ''));
    b.type = 'button';
    if (name) b.appendChild(icon(name));
    b.appendChild(el('span', '', key, vars));
    if (onClick) b.addEventListener('click', function (ev) { busy(b, onClick(ev)); });
    return b;
  }
  function iconButton(name, key, onClick, vars) {
    var b = el('button', 'vo-btn vo-btn--icon vo-btn--ghost');
    b.type = 'button';
    sayAttr(b, 'aria-label', key, vars);
    sayAttr(b, 'title', key, vars);
    b.appendChild(icon(name));
    if (onClick) b.addEventListener('click', function (ev) { busy(b, onClick(ev)); });
    return b;
  }
  function sayButton(b, key, vars) { return say(b.querySelector('span'), key, vars); }
  /** Keeps a control from a second press while its request is on the way. */
  function busy(control, result) {
    if (!result || typeof result.then !== 'function') return result;
    control.disabled = true;
    control.setAttribute('aria-busy', 'true');
    var hadFocus = document.activeElement === control || document.activeElement === document.body;
    function over() {
      control.disabled = false;
      control.removeAttribute('aria-busy');
      if (hadFocus && control.isConnected && document.activeElement === document.body && control.getClientRects().length) control.focus({ preventScroll: true });
    }
    return result.then(function (v) { over(); return v; }, function (e) { over(); throw e; }).catch(function (e) { Org.failed(e); });
  }
  function empty(name, title, hint, action) {
    var box = el('div', 'vo-empty');
    var mark = el('span', 'vo-empty-icon');
    mark.appendChild(icon(name));
    add(box, mark, el('strong', 'vo-empty-title', title), hint ? el('span', 'vo-empty-text', hint) : null, action);
    if (action) action.classList.add('vo-empty-action');
    return box;
  }

  // ---------------------------------------------------------------- chips and faces
  function chip(look, cls) {
    var c = el('span', 'vo-org-chip' + (cls ? ' ' + cls : '')), mark = el('span', 'vo-org-chip-icon');
    add(c, mark, el('span', 'vo-org-chip-text'));
    return setChip(c, look);
  }
  function setChip(c, look, vars) {
    c.dataset.tone = look.tone;
    setIcon(c.firstChild, look.icon);
    say(c.lastChild, look.text, vars);
    return c;
  }
  // (the first letters of a name when its agent has no emoji)
  function initials(name) {
    return String(name || '?').trim().split(/\s+/).slice(0, 2).map(function (w) { return Array.from(w)[0] || ''; }).join('').toUpperCase() || '?';
  }
  function face(cls) { var f = el('span', 'vo-org-face' + (cls ? ' ' + cls : '')); f.setAttribute('aria-hidden', 'true'); return f; }
  function setFace(f, who) {
    text(f, who.emoji || initials(who.name));
    f.classList.toggle('is-letters', !who.emoji);
    var color = /^#[0-9a-f]{3,8}$/i.test(who.color || '') ? who.color : '';
    if (f.style.getPropertyValue('--vo-org-tint') !== color) { if (color) f.style.setProperty('--vo-org-tint', color); else f.style.removeProperty('--vo-org-tint'); }
    return f;
  }

  /** What an agent runs on, with its mark ("Hermes · Studio"): the office knows it. Nothing for somebody it does not have
   *  (the practice company). after: words that follow it, the branch or the role. */
  function runsOn(node, key, after) {
    var p = root.VOOffice && root.VOOffice.agentProvider ? root.VOOffice.agentProvider(key) : null, sig = p ? p.label + '|' + p.logo : '';
    if (node.__runs !== sig || !node.__after) {
      node.__runs = sig; node.replaceChildren(); node.classList.add('vo-org-runs');
      if (p && p.logo) { var img = el('img', 'vo-provider-logo'); img.src = p.logo; img.alt = ''; img.draggable = false; img.dataset.platform = p.kind; node.appendChild(img); }
      if (p) add(node, data(el('span'), p.label));
      node.__after = el('span', 'vo-org-runs-after'); node.appendChild(node.__after);
    }
    data(node.__after, after || '');
    return node;
  }

  // ---------------------------------------------------------------- times
  var STEPS = [[60, 'second', 1], [3600, 'minute', 60], [86400, 'hour', 3600], [604800, 'day', 86400], [2629800, 'week', 604800], [31557600, 'month', 2629800], [Infinity, 'year', 31557600]];
  function ago(ms) {
    var s = Math.round((ms - Org.now()) / 1000), a = Math.abs(s);
    if (a < 45) return t('justNow');
    for (var i = 1; i < STEPS.length; i++) {
      if (a < STEPS[i][0]) return new Intl.RelativeTimeFormat(language(), { numeric: 'auto' }).format(Math.round(s / STEPS[i][2]) || (s < 0 ? -1 : 1), STEPS[i][1]);
    }
    return '';
  }
  function clock(ms) { return new Date(ms).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }); }
  /** A moment inside a sentence: today only the time. */
  function when(ms) { return new Date(ms).toDateString() === new Date(Org.now()).toDateString() ? hour(ms) : clock(ms); }
  function hour(ms) { return new Date(ms).toLocaleTimeString(language(), { hour: '2-digit', minute: '2-digit' }); }
  function day(ms) { return new Date(ms).toLocaleDateString(language(), { weekday: 'long', day: 'numeric', month: 'long' }); }
  function date(ms) { return new Date(ms).toLocaleDateString(language(), { dateStyle: 'medium' }); }
  function time(cls, ms, style) { var n = el('time', cls); return setTime(n, ms, style); }
  function setTime(node, ms, style) {
    node.hidden = !ms;
    if (!ms) return node;
    times.set(node, { ms: ms, style: style || 'ago' });
    paintTime(node);
    return node;
  }
  function paintTime(node) {
    var v = times.get(node), iso = new Date(v.ms).toISOString();
    if (node.getAttribute('datetime') !== iso) node.setAttribute('datetime', iso);
    var full = clock(v.ms);
    if (node.title !== full) node.title = full;
    text(node, v.style === 'hour' ? hour(v.ms) : v.style === 'full' ? full : ago(v.ms));
  }
  function size(bytes) {
    var units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'], n = Number(bytes) || 0, i = 0;
    while (n >= 1000 && i < units.length - 1) { n /= 1000; i += 1; }
    return new Intl.NumberFormat(language(), { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: n < 10 && i ? 1 : 0 }).format(n);
  }

  // ---------------------------------------------------------------- lists that keep their rows
  /** Brings host's rows in step with items: make(item) builds a row once, paint(row, item, index) updates it. */
  function list(host, items, keyOf, make, paint) {
    var rows = host.__orgRows || (host.__orgRows = new Map()), next = new Map();
    var active = document.activeElement, focused = active && active !== host && host.contains(active) ? active : null;
    var range = focused && typeof focused.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
    items.forEach(function (item) { var k = String(keyOf(item)); if (!next.has(k)) next.set(k, rows.get(k) || make(item)); });
    rows.forEach(function (row, k) { if (!next.has(k)) row.remove(); });
    var at = host.firstChild, i = 0, seen = new Set();
    items.forEach(function (item) {
      var k = String(keyOf(item)), row = next.get(k);
      if (seen.has(k)) return;
      seen.add(k);
      if (row === at) at = at.nextSibling; else host.insertBefore(row, at);
      if (paint) paint(row, item, i);
      i += 1;
    });
    while (at) { var after = at.nextSibling; at.remove(); at = after; }
    host.__orgRows = next;
    if (focused && focused.isConnected && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
      if (range) { try { focused.setSelectionRange(range[0], range[1]); } catch (e) { /* not a text control */ } }
    }
    return host;
  }
  /** Shows one of several children (views, sections) without rebuilding the others. */
  function only(host, node) {
    if (node.parentNode !== host) host.appendChild(node);
    Array.prototype.forEach.call(host.children, function (c) { c.hidden = c !== node; });
  }
  /** Tabs with arrow keys: tabs = [{ id, text, icon }]; onPick(id). */
  function tabs(cls, nameKey, defs, onPick) {
    var bar = el('div', cls), map = {};
    bar.setAttribute('role', 'tablist');
    sayAttr(bar, 'aria-label', nameKey);
    defs.forEach(function (d) {
      var b = el('button', 'vo-org-tab');
      b.type = 'button'; b.id = uid('tab'); b.dataset.tab = d.id;
      b.setAttribute('role', 'tab');
      if (d.icon) b.appendChild(icon(d.icon));
      add(b, el('span', 'vo-org-tab-text', d.text), el('span', 'vo-org-count'));
      b.lastChild.hidden = true;
      b.addEventListener('click', function () { onPick(d.id); });
      map[d.id] = b;
      bar.appendChild(b);
    });
    bar.addEventListener('keydown', function (ev) {
      var shown = defs.filter(function (d) { return !map[d.id].hidden; }), i = shown.findIndex(function (d) { return map[d.id] === document.activeElement; });
      var go = ev.key === 'ArrowRight' ? i + 1 : ev.key === 'ArrowLeft' ? i - 1 : ev.key === 'Home' ? 0 : ev.key === 'End' ? shown.length - 1 : null;
      if (i < 0 || go == null) return;
      ev.preventDefault();
      var d = shown[(go + shown.length) % shown.length];
      map[d.id].focus();
      onPick(d.id);
    });
    return {
      bar: bar, tab: map,
      pick: function (id, panel) {
        var left = map[id].offsetLeft - bar.offsetLeft, right = left + map[id].offsetWidth;
        if (left < bar.scrollLeft) bar.scrollLeft = left; else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
        defs.forEach(function (d) {
          var on = d.id === id, b = map[d.id];
          b.setAttribute('aria-selected', on ? 'true' : 'false');
          b.tabIndex = on ? 0 : -1;
          if (on && panel) { b.setAttribute('aria-controls', panel.id); panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', b.id); }
          else b.removeAttribute('aria-controls');
        });
      },
      badge: function (id, n, key) {
        var c = map[id].lastChild;
        c.hidden = !n;
        if (n) { text(c, n > 99 ? '99+' : number(n)); if (key) sayAttr(c, 'aria-label', key, { n: number(n) }); }
      }
    };
  }

  // ---------------------------------------------------------------- text people wrote
  // Links, ** bold **, inline code and code blocks, built as elements: the text itself is never markup.
  var INLINE = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])|\*\*([^*\n]+)\*\*|\u0060([^\u0060\n]+)\u0060/g;
  function rich(host, value) {
    value = String(value || '');
    if (host.__orgRich === value) return host;
    host.__orgRich = value;
    host.replaceChildren();
    value.split(/\u0060{3}/).forEach(function (part, i, all) {
      if (i % 2 && i < all.length - 1) {
        var pre = el('pre', 'vo-org-code'), code = el('code');
        code.textContent = part.replace(/^[\w+-]*\n/, '').replace(/\n$/, '');
        pre.tabIndex = 0;
        host.appendChild(add(pre, code));
        return;
      }
      if (i % 2) part = '\u0060\u0060\u0060' + part;
      var at = 0, m;
      INLINE.lastIndex = 0;
      while ((m = INLINE.exec(part))) {
        if (m.index > at) host.appendChild(document.createTextNode(part.slice(at, m.index)));
        if (m[1]) {
          var a = el('a', 'vo-org-link');
          a.href = m[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = m[1];
          host.appendChild(a);
        } else { var mark = el(m[2] ? 'strong' : 'code'); mark.textContent = m[2] || m[3]; host.appendChild(mark); }
        at = m.index + m[0].length;
      }
      if (at < part.length) host.appendChild(document.createTextNode(part.slice(at)));
    });
    return host;
  }

  // ---------------------------------------------------------------- drafts
  var DRAFTS = 'vo-org-draft:', memoryOnly = new Map();
  function requestId() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    var bytes = root.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  var drafts = {
    get: function (key) {
      var raw = memoryOnly.get(key);
      if (raw == null) { try { raw = root.sessionStorage.getItem(DRAFTS + key); } catch (e) { raw = null; } }
      if (!raw) return null;
      try { return JSON.parse(raw); } catch (e) { drafts.clear(key); return null; }
    },
    /** Keeps value under key. A changed text gets a new request id; the same text keeps the one it was sent under. */
    set: function (key, value) {
      var old = drafts.get(key), same = old && JSON.stringify(old.value) === JSON.stringify(value);
      if (same) return old;
      var raw = JSON.stringify({ value: value, rid: requestId() });
      memoryOnly.delete(key);
      try { root.sessionStorage.setItem(DRAFTS + key, raw); } catch (e) { memoryOnly.set(key, raw); }   // (a full or blocked storage: kept until the page closes)
      return JSON.parse(raw);
    },
    clear: function (key) {
      memoryOnly.delete(key);
      try { root.sessionStorage.removeItem(DRAFTS + key); } catch (e) { /* nothing was stored there */ }
    },
    clearAll: function (prefix) {
      var found = Array.from(memoryOnly.keys());
      try { for (var i = 0; i < root.sessionStorage.length; i++) { var k = root.sessionStorage.key(i); if (k.indexOf(DRAFTS) === 0) found.push(k.slice(DRAFTS.length)); } } catch (e) { /* no storage */ }
      found.forEach(function (key) { if (key.indexOf(prefix) === 0) drafts.clear(key); });
    }
  };

  // ---------------------------------------------------------------- form parts
  /** A control with its label and hint. A control made of several parts gives { node, input }. */
  function field(labelKey, part, hintKey, vars) {
    var wrap = el('div', 'vo-org-field'), label = el('label', 'vo-org-label', labelKey, vars), control = part.input || part;
    if (!control.id) control.id = uid('field');
    label.htmlFor = control.id;
    add(wrap, label);
    if (hintKey) {
      var hint = el('p', 'vo-org-hint', hintKey);
      hint.id = uid('hint');
      control.setAttribute('aria-describedby', hint.id);
      wrap.appendChild(hint);
    }
    wrap.appendChild(part.node || control);
    return wrap;
  }
  function input(type, max) {
    var n = el('input', 'vo-input');
    n.type = type || 'text';
    n.autocomplete = 'off';
    if (max) n.maxLength = max;
    return n;
  }
  function area(rows, max) {
    var n = el('textarea', 'vo-input vo-org-area');
    n.rows = rows || 3;
    if (max) n.maxLength = max;
    return n;
  }
  /** Grows with its text up to a third of the window; the CSS sets the bounds. */
  function grow(n) {
    n.style.height = 'auto';
    if (n.scrollHeight) n.style.height = n.scrollHeight + 2 + 'px';
  }
  function select(options, value) {
    var s = el('select', 'vo-input');
    options.forEach(function (o) {
      var opt = el('option');
      opt.value = o.id;
      if (o.text) say(opt, o.text, o.vars); else data(opt, o.name);
      s.appendChild(opt);
    });
    if (value != null) s.value = value;
    return s;
  }
  /** Big choices with a sentence each (radio buttons): options = [{ id, text, hint }]. */
  function choices(nameKey, options, value, onPick) {
    var box = el('fieldset', 'vo-org-choices'), name = uid('choice');
    box.appendChild(el('legend', 'vo-org-label', nameKey));
    options.forEach(function (o) {
      var row = el('label', 'vo-org-choice'), radio = el('input');
      radio.type = 'radio'; radio.name = name; radio.value = o.id; radio.checked = o.id === value;
      radio.addEventListener('change', function () { onPick(o.id); });
      var words = el('span', 'vo-org-choice-text');
      add(words, el('strong', '', o.text), o.hint ? el('span', '', o.hint) : null);
      box.appendChild(add(row, radio, words));
    });
    return { node: box, set: function (v) { box.querySelectorAll('input').forEach(function (r) { r.checked = r.value === v; }); } };
  }
  /** A switch with its sentence; name instead of key shows a name as it is. */
  function toggle(key, hint, checked, onChange, name) {
    var row = el('label', 'vo-org-choice vo-org-toggle'), box = el('input');
    box.type = 'checkbox'; box.checked = !!checked;
    box.addEventListener('change', function () { onChange(box.checked, box); });
    var words = el('span', 'vo-org-choice-text');
    add(words, name == null ? el('strong', '', key) : data(el('strong'), name), hint ? el('span', '', hint) : null);
    add(row, box, words);
    row.box = box;
    return row;
  }

  /** Pick a person or a branch by typing (a combobox: arrows, Enter, Escape). options() -> [{ id, name, hint, emoji }];
   *  onPick(id or ''). Shows a page of matches at a time, so hundreds of people stay quick. */
  var PICK_SHOWN = 50;
  function picker(o) {
    var box = el('div', 'vo-org-pick'), inp = input('text'), menu = el('div', 'vo-org-pick-list'), current = o.value || '', shown = [], at = -1;
    menu.id = uid('list'); menu.hidden = true;
    menu.setAttribute('role', 'listbox');
    sayAttr(menu, 'aria-label', o.label);
    inp.setAttribute('role', 'combobox');
    inp.setAttribute('aria-expanded', 'false');
    inp.setAttribute('aria-controls', menu.id);
    inp.setAttribute('aria-autocomplete', 'list');
    if (o.placeholder) sayAttr(inp, 'placeholder', o.placeholder);
    add(box, inp, menu);
    function find(id) { return o.options().find(function (x) { return x.id === id; }); }
    function sync() { var c = current && find(current); inp.value = c ? c.name : ''; }
    function close() { menu.hidden = true; at = -1; inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); }
    function pick(id) { var changed = id !== current; current = id; sync(); close(); if (changed) o.onPick(id); }
    function mark(i) {
      at = i;
      Array.prototype.forEach.call(menu.children, function (c, k) { c.setAttribute('aria-selected', k === i ? 'true' : 'false'); });
      var row = menu.children[i];
      if (row && i >= 0) { inp.setAttribute('aria-activedescendant', row.id); row.scrollIntoView({ block: 'nearest' }); } else inp.removeAttribute('aria-activedescendant');
    }
    function open(all) {
      var q = all ? '' : inp.value.trim().toLocaleLowerCase();
      shown = o.options().filter(function (x) { return !q || (x.name + ' ' + (x.hint || '')).toLocaleLowerCase().indexOf(q) >= 0; }).slice(0, PICK_SHOWN);
      menu.replaceChildren();
      shown.forEach(function (x) {
        var row = el('div', 'vo-org-pick-row');
        row.id = uid('option');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        var name = el('strong'), hint = el('span');
        data(name, x.name); data(hint, x.hint || '');
        add(row, setFace(face('is-small'), x), add(el('span', 'vo-org-pick-text'), name, x.hint ? hint : null));
        row.addEventListener('pointerdown', function (ev) { ev.preventDefault(); });
        row.addEventListener('click', function () { pick(x.id); });
        menu.appendChild(row);
      });
      if (!shown.length) menu.appendChild(el('div', 'vo-org-pick-none', 'pickNone'));
      menu.hidden = false;
      inp.setAttribute('aria-expanded', 'true');
      mark(-1);
      menu.scrollIntoView({ block: 'nearest' });
    }
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('click', function () { if (menu.hidden) open(true); });
    inp.addEventListener('input', function () { open(false); });
    inp.addEventListener('blur', function () { if (!inp.value.trim() && current && !o.required) pick(''); else { sync(); close(); } });
    inp.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (menu.hidden) open(true);
        if (shown.length) mark((at + (ev.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + shown.length) % shown.length);
      } else if (ev.key === 'Enter' && !menu.hidden) {
        ev.preventDefault();
        if (at >= 0) pick(shown[at].id); else if (shown.length === 1) pick(shown[0].id);
      } else if (ev.key === 'Escape' && !menu.hidden) { ev.preventDefault(); ev.stopPropagation(); sync(); close(); }
    });
    sync();
    return { node: box, input: inp, get value() { return current; }, set: function (id) { current = id || ''; if (document.activeElement !== inp) sync(); } };
  }

  Org.dom = {
    uid: uid, t: t, count: count, number: number, text: text, say: say, sayAttr: sayAttr, sayButton: sayButton, data: data, repaint: repaint, el: el, add: add, icon: icon, setIcon: setIcon,
    button: button, iconButton: iconButton, busy: busy, empty: empty, chip: chip, setChip: setChip, face: face, setFace: setFace, runsOn: runsOn, time: time, setTime: setTime, clock: clock, when: when, day: day, date: date, size: size,
    list: list, only: only, tabs: tabs, rich: rich, drafts: drafts, requestId: requestId, field: field, input: input, area: area, grow: grow, select: select, choices: choices, toggle: toggle, picker: picker
  };
})(window);
