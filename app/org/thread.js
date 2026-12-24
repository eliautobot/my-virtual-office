/* Organization layer: one conversation, wherever it is shown (a branch's chat, a job, the inbox).
 *
 * Messages are added to the list, never redrawn: a reader's place, a selection and the text being typed stay. New ones
 * keep the view at the bottom only when it was there; otherwise a button says there is something new. What is being
 * typed is a draft of this conversation (dom.js drafts). A message appears when the office has recorded it. */
(function (root) {
  'use strict';
  var Org = root.VOOrg = root.VOOrg || {};
  var M = Org.model, D = Org.dom, el = D.el, add = D.add;
  var PAGE = 40, NEAR_PX = 60, GROUP_MS = 5 * 60000, SUGGEST = 8;

  /** opts: { hint: key of the line under the box, placeholder: key }. Returns { node, open(target), hint(text), change(c), close() }.
   *  target: { thread } or { to } with an address the office knows ('agent:<key>', 'branch:<id>', a job id): the first
   *  message makes the conversation. { to, begin(rid) }: it goes into a new one, which begin makes and names. */
  Org.thread = function (app, opts) {
    var node = el('section', 'vo-org-thread'), head = el('div', 'vo-org-thread-note'), scroll = el('div', 'vo-org-messages'), rows = el('ol', 'vo-org-message-list');
    var older = D.button('threadOlder', 'chevup', function () { return more(); }, 'ghost'), fresh = D.button('threadNew', 'chev', function () { bottom(true); }, 'primary');
    var none = D.empty('chat', 'threadEmpty', opts && opts.empty), state = el('p', 'vo-org-loading', 'loading');
    var target = null, info = null, messages = new Map(), hasMore = false, load = null, first = true, reply = null;
    sayTitle();
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'log');
    older.classList.add('vo-org-older'); fresh.classList.add('vo-org-fresh');
    older.hidden = fresh.hidden = none.hidden = true;
    head.hidden = true;
    add(scroll, older, state, none, rows);
    var box = composer();
    add(node, head, scroll, fresh, box.node);
    scroll.addEventListener('scroll', function () { if (atBottom()) fresh.hidden = true; }, { passive: true });

    function sayTitle() { D.sayAttr(scroll, 'aria-label', 'threadMessages'); }
    function atBottom() { return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < NEAR_PX; }
    function bottom(smooth) {
      fresh.hidden = true;
      scroll.scrollTo({ top: scroll.scrollHeight, behavior: smooth && !Org.calm() ? 'smooth' : 'auto' });
    }

    // ---------------------------------------------------------------- reading
    function url(before) { return 'threads/' + encodeURIComponent(target.thread) + '?limit=' + PAGE + (before ? '&before=' + encodeURIComponent(before) : ''); }
    function open(next) {
      var same = target && target.thread === next.thread && target.to === next.to;
      if (same && load) { load.run(); return; }
      close();
      target = next; messages = new Map(); hasMore = false; info = null; first = true; reply = null;
      none.hidden = true; state.hidden = !next.thread; older.hidden = true;
      scroll.setAttribute('aria-busy', String(!!next.thread));   // (what was said before is not read out as news)
      D.say(state, 'loading');
      paint();
      box.open();
      if (next.thread) start();
      else none.hidden = false;
    }
    function start() {
      load = app.client.loader(function () { return app.client.get(url()); }, function (d) {
        state.hidden = true;
        info = d.thread ? M.normalize.thread(d.thread) : info;
        take(d.messages);
        if (first) hasMore = d.next != null;
        after(first);
        if (first) requestAnimationFrame(function () { scroll.setAttribute('aria-busy', 'false'); });
        first = false;
      }, function (e) { state.hidden = messages.size > 0; D.data(state, app.words(e)); });
      load.run();
    }
    function close() { if (load) load.stop(); load = null; }
    function take(list) { (list || []).map(M.normalize.message).forEach(function (m) { messages.set(m.id, m); }); }
    function sorted() { return Array.from(messages.values()).sort(function (a, b) { return a.seq - b.seq; }); }
    function more() {
      var oldest = sorted()[0];
      if (!oldest || !target.thread) return null;
      var id = target.thread, from = scroll.scrollHeight - scroll.scrollTop;
      return app.client.get(url(oldest.seq)).then(function (d) {
        if (!target || target.thread !== id) return;
        take(d.messages);
        hasMore = d.next != null;
        paint();
        scroll.scrollTop = scroll.scrollHeight - from;   // (the same message stays under the reader's eyes)
      });
    }
    /** New rows are in: down to them for a reader who was at the end, else say so. */
    function after(jump) {
      var stick = jump || atBottom(), before = rows.lastElementChild;
      paint();
      if (stick) bottom(); else if (rows.lastElementChild !== before) fresh.hidden = false;
    }

    // ---------------------------------------------------------------- the rows
    function paint() {
      var items = [], day = '', last = null;
      sorted().forEach(function (m) {
        var d = new Date(m.at).toDateString();
        if (d !== day) { items.push({ id: 'day:' + d, day: m.at }); day = d; last = null; }
        items.push({ id: m.id, m: m, joined: !!last && last.kind === m.kind && last.author === m.author && m.at - last.at < GROUP_MS && !m.replyTo });
        last = m;
      });
      D.list(rows, items, function (i) { return i.id; }, make, fill);
      older.hidden = !hasMore;
      none.hidden = messages.size > 0 || !state.hidden;
      var stopped = info && info.paused;
      head.hidden = !stopped;
      if (stopped) D.say(head, 'threadPaused');
    }
    function make(item) {
      if (item.day) { var sep = el('li', 'vo-org-day'), t = el('time'); return add(sep, t); }
      var li = el('li', 'vo-org-message'), face = D.face(), main = el('div', 'vo-org-message-main'), top = el('div', 'vo-org-message-top');
      var answer = D.iconButton('undo', 'threadReply', function () { box.reply(messages.get(li.dataset.id)); });
      answer.classList.add('vo-org-reply');
      li.dataset.id = item.id;
      add(top, el('strong'), el('span', 'vo-org-meta'), D.time('vo-org-meta'), answer);
      add(main, top, el('p', 'vo-org-quote'), el('div', 'vo-org-text'), el('div', 'vo-org-sent'));
      return add(li, face, main);
    }
    function fill(li, item) {
      if (item.day) { D.setTime(li.firstChild, item.day, 'hour'); D.data(li.firstChild, D.day(item.day)); return; }
      var m = item.m, who = app.author(m.kind, m.author), main = li.lastChild, top = main.firstChild;
      li.classList.toggle('is-joined', item.joined);
      li.dataset.kind = m.kind;
      D.setFace(li.firstChild, who);
      app.putName(top.children[0], m.kind, m.author);
      var team = m.kind === 'agent' && who.branch ? app.branchName(who.branch) : '';
      D.data(top.children[1], team);
      D.setTime(top.children[2], m.at, 'hour');
      top.children[3].hidden = m.kind === 'system' || !app.can();
      var quote = main.children[1], origin = m.replyTo ? messages.get(m.replyTo) : null;
      quote.hidden = !m.replyTo;
      if (origin) D.data(quote, origin.text.slice(0, 200) || (origin.meta.files || []).map(function (f) { return f.name; }).join(', ')); else if (m.replyTo) D.say(quote, 'threadReplyOld');
      main.children[2].hidden = !m.text;
      D.rich(main.children[2], m.text);
      sent(main.children[3], m);
    }
    /** What went with a message of a group chat: pictures, players, everything else by name (the office's Library keeps them). */
    function sent(node, m) {
      var files = (Array.isArray(m.meta.files) ? m.meta.files : []).map(function (f) { return { name: String(f.name || ''), mime: String(f.mime || ''), size: f.size, src: '/api/chat/attachments/file?id=' + encodeURIComponent(f.id) }; })
        .concat((Array.isArray(m.meta.media) ? m.meta.media : []).filter(function (f) { return /^\/api\/providers\/media\?/.test(f.src); }).map(function (f) { return { name: String(f.name || ''), mime: f.kind + '/', size: f.size, src: f.src }; }));
      var key = files.map(function (f) { return f.src; }).join(' ');
      node.hidden = !files.length;
      if (node.dataset.sent === key) return;
      node.dataset.sent = key;
      node.replaceChildren();
      files.forEach(function (f) {
        var kind = (/^(image|video|audio)\//.exec(f.mime) || [])[1], show = kind && !(kind === 'image' && (f.size > 8388608 || /svg/.test(f.mime)));
        var item = el(show && kind !== 'image' ? 'figure' : 'a', 'vo-org-sent-' + (show ? kind : 'file')), media = show ? el(kind === 'image' ? 'img' : kind) : null;
        if (item.tagName === 'A') { item.href = f.src; item.target = '_blank'; item.rel = 'noopener'; item.title = f.name; }
        if (media) { media.src = f.src; if (kind === 'image') { media.alt = f.name; media.loading = 'lazy'; } else { media.controls = true; media.preload = 'none'; } add(item, media); }
        if (!show || kind !== 'image') { var label = el(show ? 'figcaption' : 'span'); D.data(label, f.name); add(item, label); }
        add(node, item);
      });
    }

    // ---------------------------------------------------------------- writing
    function composer() {
      var form = el('form', 'vo-org-composer'), quoted = el('div', 'vo-org-replying'), quotedText = el('span'), text = D.area(1, 12000), send = D.button('send', 'paper', null, 'primary');
      var line = el('p', 'vo-org-hint', opts && opts.hint), alert = el('p', 'vo-org-error'), menu = el('div', 'vo-org-pick-list vo-org-mentions'), locked = el('p', 'vo-org-hint', 'readOnly');
      var chosen = new Map(), options = [], at = -1, told = el('p', 'vo-org-hint vo-org-told');
      send.type = 'submit';
      alert.setAttribute('role', 'alert');
      menu.id = D.uid('mentions'); menu.hidden = quoted.hidden = locked.hidden = true;
      menu.setAttribute('role', 'listbox');
      D.sayAttr(menu, 'aria-label', 'threadMention');
      D.sayAttr(text, 'aria-label', (opts && opts.placeholder) || 'threadWrite');
      D.sayAttr(text, 'placeholder', (opts && opts.placeholder) || 'threadWrite');
      text.setAttribute('aria-autocomplete', 'list');
      text.setAttribute('aria-controls', menu.id);
      if (!(opts && opts.hint)) line.hidden = true;
      add(quoted, el('span', 'vo-org-meta', 'threadReplying'), quotedText, D.iconButton('close', 'threadReplyStop', function () { setReply(null); }));
      add(form, quoted, menu, add(el('div', 'vo-org-composer-row'), text, send), alert, told, line, locked);
      told.setAttribute('role', 'status'); told.hidden = true;

      function key() { return app.draft('thread:' + (target.thread || target.to)); }
      function keep() { if (!target) return null; return text.value.trim() ? D.drafts.set(key(), { text: text.value, reply: reply ? reply.id : '', mentions: Array.from(chosen.keys()) }) : (D.drafts.clear(key()), null); }
      function setReply(m) {
        reply = m || null;
        quoted.hidden = !reply;
        if (reply) { D.data(quotedText, reply.text.slice(0, 160) || ((reply.meta || {}).files || []).map(function (f) { return f.name; }).join(', ')); text.focus(); }
        keep();
      }
      function openDraft() {
        var saved = D.drafts.get(key());
        chosen = new Map(((saved && saved.value.mentions) || []).map(function (k) { return [k, app.person(k).name]; }));
        text.value = saved ? saved.value.text : '';
        reply = null; quoted.hidden = true; D.text(alert, '');
        if (saved && saved.value.reply) { reply = { id: saved.value.reply }; quoted.hidden = false; D.say(quotedText, 'threadReplyOld'); }
        told.hidden = true;
        access(); closeMenu(); D.grow(text);
      }
      function access() {
        var can = app.can();
        text.disabled = send.disabled = !can;
        locked.hidden = can;
      }
      function submit() {
        var body = { text: text.value.trim() }, sent = target;
        if (!body.text || send.disabled) return;
        var saved = keep(), mentions = Array.from(chosen.entries()).filter(function (c) { return body.text.indexOf('@' + c[1]) >= 0; }).map(function (c) { return c[0]; });
        if (mentions.length) body.mentions = mentions;
        if (reply) body.reply_to = reply.id;
        D.text(alert, '');
        send.setAttribute('aria-busy', 'true'); send.disabled = true;
        text.readOnly = true;
        Promise.resolve(sent.thread || !sent.begin ? sent.thread : sent.begin(saved.rid + '-s')).then(function (id) {
          if (id) body.thread = id; else body.to = sent.to;
          return app.client.post('messages', body, { rid: saved.rid });
        }).then(function (d) {
          D.drafts.clear(app.draft('thread:' + (sent.thread || sent.to)));
          if (target !== sent) return;
          text.value = ''; chosen.clear(); setReplyQuiet(); D.grow(text);
          var m = M.normalize.message(d.message);
          if (!target.thread) { target = { thread: m.thread }; start(); if (opts && opts.onThread) opts.onThread(m.thread); }
          messages.set(m.id, m); state.hidden = true; paint(); bottom();
          tell(m);
        }, function (e) { if (target === sent) D.data(alert, app.words(e)); }).then(function () {
          send.removeAttribute('aria-busy');
          text.readOnly = false;
          access();
          if (target === sent && (document.activeElement === document.body || document.activeElement === send)) text.focus({ preventScroll: true });
        });
      }
      /** Who is told about the message now, and who is not and why (ordinary talk wakes nobody: then nothing is said). */
      function tell(m) {
        // (who is in no group chat is said when it was meant, or when nobody else hears it)
        var missed = m.notWoken.filter(function (n) { return n.why !== 'self' && (n.why !== 'one_chat' || !m.woke.length || m.mentions.indexOf(n.agent) >= 0); });
        told.hidden = !m.woke.length && !missed.length;
        if (!told.hidden) line.hidden = true;
        if (missed.length) D.say(told, 'notTold_' + ({ not_invited: 1, gone: 1, cannot_see: 1, practice: 1, one_chat: 1 }[missed[0].why] ? missed[0].why : 'other'), { name: app.person(missed[0].agent).name });
        else if (m.woke.length) D.say(told, m.woke.length === 1 ? 'toldOne' : 'toldMany', { name: app.person(m.woke[0]).name, n: D.number(m.woke.length) });
      }
      function setReplyQuiet() { reply = null; quoted.hidden = true; }
      form.addEventListener('submit', function (ev) { ev.preventDefault(); submit(); });
      text.addEventListener('input', function () { D.grow(text); keep(); suggest(); });
      text.addEventListener('blur', function () { setTimeout(function () { if (!menu.contains(document.activeElement)) closeMenu(); }, 0); });
      text.addEventListener('keydown', function (ev) {
        if (!menu.hidden) {
          if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); mark((at + (ev.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length); return; }
          if ((ev.key === 'Enter' || ev.key === 'Tab') && options[at]) { ev.preventDefault(); insert(options[at]); return; }
          if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeMenu(); return; }
        }
        // (a touch keyboard's Enter is a new line: there the button sends)
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !root.matchMedia('(pointer: coarse)').matches) { ev.preventDefault(); submit(); }
      });

      // @name: whoever is picked is told about the message
      function query() { var m = /(?:^|\s)@([^@\n]{0,40})$/.exec(text.value.slice(0, text.selectionStart)); return m ? m[1].toLocaleLowerCase() : null; }
      function suggest() {
        var q = query();
        if (q == null) { closeMenu(); return; }
        var near = info && info.branch;
        options = app.client.members().filter(function (m) { return m.invited && m.name.toLocaleLowerCase().indexOf(q) === 0; })
          .sort(function (a, b) { return (b.branch === near) - (a.branch === near) || a.name.localeCompare(b.name); }).slice(0, SUGGEST);
        if (!options.length || (options.length === 1 && options[0].name.toLocaleLowerCase() === q)) { closeMenu(); return; }
        menu.replaceChildren();
        options.forEach(function (m) {
          var row = el('div', 'vo-org-pick-row'), words = el('span', 'vo-org-pick-text'), name = el('strong'), hint = el('span');
          row.id = D.uid('mention'); row.setAttribute('role', 'option');
          D.data(name, m.name); D.data(hint, app.branchName(m.branch));
          row.addEventListener('pointerdown', function (ev) { ev.preventDefault(); insert(m); });
          menu.appendChild(add(row, D.setFace(D.face('is-small'), app.person(m.key)), add(words, name, hint)));
        });
        menu.hidden = false;
        text.setAttribute('aria-expanded', 'true');
        mark(0);
      }
      function mark(i) {
        at = i;
        Array.prototype.forEach.call(menu.children, function (c, k) { c.setAttribute('aria-selected', k === i ? 'true' : 'false'); });
        text.setAttribute('aria-activedescendant', menu.children[i].id);
        menu.children[i].scrollIntoView({ block: 'nearest' });
      }
      function closeMenu() { menu.hidden = true; at = -1; text.removeAttribute('aria-expanded'); text.removeAttribute('aria-activedescendant'); }
      function insert(m) {
        var caret = text.selectionStart, start = text.value.slice(0, caret).lastIndexOf('@');
        text.setRangeText('@' + m.name + ' ', start, caret, 'end');
        chosen.set(m.key, m.name);
        closeMenu(); keep(); D.grow(text); text.focus();
      }
      return { node: form, open: openDraft, access: access, reply: setReply, text: text, line: line };
    }

    return {
      node: node, open: open, close: function () { close(); target = null; },
      /** What could not be read, in place of the conversation. */
      trouble: function (e) { state.hidden = false; none.hidden = true; D.data(state, app.words(e)); }, focus: function () { box.text.focus(); },
      /** The line under the box: who hears what is written here. */
      hint: function (key, vars) { box.line.hidden = !key; if (key) D.say(box.line, key, vars); },
      change: function (c) {
        if (!target) return;
        if (c.type === 'access') { box.access(); paint(); return; }
        if (c.type === 'directory') { paint(); return; }
        if (c.type !== 'org.message' || !target.thread || c.threadId !== target.thread) return;
        if (c.message && c.message.id && c.message.text) { messages.set(c.message.id, c.message); after(false); } else if (load) load.soon();
      }
    };
  };
})(window);
