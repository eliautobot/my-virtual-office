// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Branches: the window that makes and edits a branch, and the Branches card of the dashboard.
//
// Both show for every agent what it runs on and where it belongs now: two agents may share a name, and an agent is in one
// branch only, so choosing it here takes it out of another one. The window says so on the row before anything is saved, and
// nothing is saved (nor is a new branch made) until the person says so.
// The office's data stays in game.js: window.officeBranches lists branches and people and takes the changes.
(function (root) {
    'use strict';
    var ROOM_EMOJI = '💬', EMOJI = ['🏢', '🏠', '💼', '🛠️', '💻', '🎨', '📣', '📚', '🧪', '📦', '📞', '🌱', '💰', '🚚'];
    var COLORS = ['#427bff', '#00a3c4', '#2e9e5b', '#8a9a1f', '#d99a00', '#e8641b', '#d6336c', '#9c4fd6', '#6b7a99', '#8d6e55'];
    var CLOSED = 'vo-branch-card-closed', GROUPS = [['branch', 'Branch'], ['provider', 'Provider'], ['name', 'Name']], GROUP_KEY = 'vo-branch-window-group';
    var office = function () { return root.officeBranches; };
    /** A text in the interface language (vo-i18n.js): always a whole sentence with its {values}. */
    function t(text, values) { var v = values || {}; return root.VOI18n ? root.VOI18n.t(text, v) : text.replace(/\{(\w+)\}/g, function (all, k) { return k in v ? v[k] : all; }); }
    /** One of two texts by number: count(3, '{n} agent', '{n} agents'). */
    function count(n, one, many) { return t(n === 1 ? one : many, { n: n }); }
    function language() { return root.VOI18n ? root.VOI18n.language : 'en'; }
    function agentsOf(n) { return n ? count(n, '{n} agent', '{n} agents') : t('Nobody yet'); }
    var compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
    var fold = function (v) { return String(v || '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase(); };

    function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
    function add(node) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) node.appendChild(arguments[i]); return node; }
    function icon(name) {
        var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        s.setAttribute('class', 'vo-icon'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); use.setAttribute('href', '#i-' + name);
        return add(s, use);
    }
    function button(text, cls, run, ico) { var b = el('button', 'vo-btn ' + (cls || 'vo-btn--secondary')); b.type = 'button'; if (ico) b.appendChild(icon(ico)); if (text) b.appendChild(el('span', '', text)); b.addEventListener('click', run); return b; }
    function iconButton(name, label, run) { var b = button('', 'vo-btn--icon vo-btn--ghost', run, name); b.setAttribute('aria-label', label); b.title = label; return b; }
    function say(node, text) { if (node.textContent !== text) node.textContent = text; }
    /** Keeps children of parent in step with items: a row stays the same element while its item is there. */
    function sync(parent, items, key, make, fill) {
        var old = new Map(), at = parent.firstChild;
        Array.from(parent.children).forEach(function (n) { old.set(n.__key, n); });
        items.forEach(function (item) {
            var k = key(item), n = old.get(k);
            if (n) old.delete(k); else { n = make(item); n.__key = k; }
            fill(n, item);
            if (n === at) at = at.nextSibling; else parent.insertBefore(n, at);
        });
        old.forEach(function (n) { n.remove(); });
    }
    /** "Hermes", with its mark: a picture from our own files only (voPL.providerLogo), never from a name. */
    function provider(p) {
        var n = el('span', 'vo-bw-provider');
        if (p.logo) { var img = el('img', 'vo-provider-logo'); img.src = p.logo; img.alt = ''; img.draggable = false; img.dataset.platform = p.kind; n.appendChild(img); }
        return add(n, el('span', '', p.label));
    }
    /** A role worth reading: not the "Hermes agent" every agent of a provider has until somebody gives it one. */
    function roleOf(p) { var r = String(p.role || '').trim(); return /\bagent$/i.test(r) && fold(r).indexOf(fold(p.provider.kind).split('-')[0]) >= 0 ? '' : r; }
    function dot(color) { var d = el('span', 'vo-bw-dot'); if (color) d.style.background = color; else d.classList.add('is-none'); return d; }

    // ---------------------------------------------------------------- the window
    var openNow = null;
    /** Makes a branch (no id) or changes one. */
    function open(id) { return dialog(id, null); }
    /** The same window for a group chat: any agents together, whatever branch they are in. room: { group (null: a new one), others (names that
     *  are taken), unable ({ key: true } of agents that can be in no group chat), save(values), words(error) }. Resolves the group, or null when nothing was saved. */
    function room(o) { return new Promise(function (done) { if (!dialog(null, o, done)) done(null); }); }
    /** inline: { carry, again(carry) } makes no window but the same as a part of a page (panel below); it returns { node, changed, carry, stop }. */
    function dialog(id, room, done, inline) {
        if (openNow && !inline) { openNow.focus(); return false; }
        var O = office(), list = O.list(), branch = id ? list.find(function (b) { return b.id === id; }) : null, was = room ? room.group : branch;
        if (id && !branch) return false;
        var used = list.map(function (b) { return O.colorOf(b).toLowerCase(); }), people = O.people(), before = document.activeElement;
        var start = room && was ? { name: was.name, emoji: was.emoji || '', color: was.color } : branch ? { name: branch.name || '', emoji: branch.emoji || '', color: O.colorOf(branch) }
            : { name: '', emoji: room ? ROOM_EMOJI : EMOJI[0], color: COLORS.find(function (c) { return used.indexOf(c) < 0; }) || COLORS[0] };
        var now = Object.assign({}, start), first = new Set(room ? was ? was.members.map(function (m) { return m.agent; }) : [] : people.filter(function (p) { return branch && p.branch === id; }).map(function (p) { return p.key; })), picked = new Set(first);
        var nameOf = function (b) { var hit = list.find(function (x) { return x.id === b; }); return hit ? hit.name : ''; };
        if (inline && inline.carry) {         // (what the person changed so far, on what the office has now)
            Object.assign(now, inline.carry.look);
            inline.carry.joined.forEach(function (k) { if (people.some(function (p) { return p.key === k; })) picked.add(k); });
            inline.carry.left.forEach(function (k) { picked.delete(k); });
        }
        var ids = inline ? 'vo-bp' : 'vo-bw', by = 'branch', query = inline && inline.carry ? inline.carry.query : '', asking = false, made = null, rows = new Map();
        try { by = GROUPS.some(function (g) { return g[0] === localStorage.getItem(GROUP_KEY); }) ? localStorage.getItem(GROUP_KEY) : by; } catch (e) { /* private mode */ }

        var win = el('div', 'vo-dialog vo-window vo-window--md vo-bw'), head = el('div', 'vo-window-head'), titles = el('div', 'vo-window-titles'), title = el('h2', 'vo-window-title', t(room ? was ? 'Edit group chat' : 'New group chat' : branch ? 'Edit branch' : 'New branch'));
        if (inline) win.className = 'vo-bw vo-bp';
        else { win.id = 'vo-branch-window'; title.id = 'vo-bw-title'; win.setAttribute('role', 'dialog'); win.setAttribute('aria-modal', 'true'); win.setAttribute('aria-labelledby', title.id); }
        var headIcon = icon(was ? 'edit' : 'plus'); headIcon.classList.add('vo-window-icon');
        add(head, headIcon, add(titles, title), iconButton('close', t('Close'), leave));

        // ---- how it looks
        function known(e) { return EMOJI.indexOf(e) >= 0 && !(room && e === EMOJI[0]) || (!!room && e === ROOM_EMOJI); }
        var look = el('section', 'vo-bw-look'), sign = el('div', 'vo-bw-sign'), signEmoji = el('span', 'vo-bw-sign-emoji'), signName = el('strong'), signCount = el('span', 'vo-bw-sign-count');
        add(sign, signEmoji, add(el('span', 'vo-bw-sign-words'), signName, signCount));
        sign.setAttribute('aria-hidden', 'true'); signName.setAttribute('data-i18n-skip', '');
        var name = el('input', 'vo-input'), wrong = el('p', 'vo-bw-wrong'), nameField = el('label', 'vo-field');
        name.type = 'text'; name.maxLength = 40; name.value = now.name; name.autocomplete = 'off'; name.placeholder = t(room ? 'For example: Holiday plans' : 'For example: Support'); name.id = ids + '-name';
        wrong.id = ids + '-wrong'; wrong.setAttribute('role', 'alert'); name.setAttribute('aria-describedby', wrong.id);
        name.addEventListener('input', function () { now.name = name.value; say(wrong, ''); name.removeAttribute('aria-invalid'); paint(); });
        add(nameField, el('span', 'vo-field-label', t(room ? 'Group name' : 'Branch name')), name);

        var emoji = el('input', 'vo-input vo-bw-emoji-own'), emojis = el('div', 'vo-bw-emojis');
        emoji.type = 'text'; emoji.maxLength = 8; emoji.value = known(now.emoji) ? '' : now.emoji; emoji.placeholder = '…'; emoji.setAttribute('aria-label', t('Another emoji')); emoji.title = t('Another emoji');
        emoji.addEventListener('input', function () { now.emoji = emoji.value.trim(); paint(); });
        emojis.setAttribute('role', 'group'); emojis.setAttribute('aria-label', t('Emoji'));
        (room ? [ROOM_EMOJI].concat(EMOJI.slice(1)) : EMOJI).forEach(function (e) { var b = el('button', 'vo-bw-emoji', e); b.type = 'button'; b.addEventListener('click', function () { now.emoji = e; emoji.value = ''; paint(); }); emojis.appendChild(b); });
        emojis.appendChild(emoji);

        var colors = el('div', 'vo-bw-colors'), color = el('input', 'vo-bw-color-own');
        color.type = 'color'; color.value = now.color; color.setAttribute('aria-label', t('Another colour')); color.title = t('Another colour');
        color.addEventListener('input', function () { now.color = color.value; paint(); });
        colors.setAttribute('role', 'group'); colors.setAttribute('aria-label', t('Colour'));
        COLORS.forEach(function (c, i) { var b = el('button', 'vo-bw-color'); b.type = 'button'; b.style.background = c; b.dataset.color = c; b.setAttribute('aria-label', t('Colour {n}', { n: i + 1 })); b.appendChild(icon('check')); b.addEventListener('click', function () { now.color = color.value = c; paint(); }); colors.appendChild(b); });
        colors.appendChild(color);
        add(look, sign, nameField, wrong, add(el('div', 'vo-field'), el('span', 'vo-field-label', t('Emoji')), emojis), add(el('div', 'vo-field'), el('span', 'vo-field-label', t('Colour')), colors));
        if (branch && !inline && root.VOOrg && root.VOOrg.openBranch) look.appendChild(button(t('Purpose, lead and rules'), 'vo-btn--ghost vo-bw-rules', function () { leave().then(function (gone) { if (gone) root.VOOrg.openBranch(id); }); }, 'office'));

        // ---- who works there
        var who = el('section', 'vo-bw-who'), whoHead = el('div', 'vo-bw-who-head'), howMany = el('span', 'vo-bw-count'), find = el('input', 'vo-input'), seg = el('div', 'vo-seg vo-bw-seg'), box = el('div', 'vo-bw-people'), none = el('p', 'vo-bw-none', t('No matching agents.'));
        find.type = 'search'; find.placeholder = t('Find by name, provider or branch'); find.setAttribute('aria-label', t('Find by name, provider or branch')); find.autocomplete = 'off';
        find.addEventListener('input', function () { query = find.value; fillPeople(); });
        seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', t('Group by'));
        GROUPS.forEach(function (g) { var b = el('button', '', t(g[1])); b.type = 'button'; b.dataset.by = g[0]; b.addEventListener('click', function () { by = g[0]; try { localStorage.setItem(GROUP_KEY, by); } catch (e) { /* private mode */ } fillPeople(); }); seg.appendChild(b); });
        box.setAttribute('role', 'group'); box.setAttribute('aria-label', t(room ? 'Who is in it' : 'Who works here')); box.tabIndex = -1;
        add(who, add(whoHead, el('h3', '', t(room ? 'Who is in it' : 'Who works here')), howMany), add(el('div', 'vo-bw-tools'), find, add(el('div', 'vo-bw-by'), el('span', 'vo-bw-by-label', t('Group by')), seg)), box, none);

        var faces = typeof IntersectionObserver === 'function' ? new IntersectionObserver(function (seen) {
            seen.forEach(function (s) { if (s.isIntersecting) { faces.unobserve(s.target); face(s.target); } });
        }, { root: box, rootMargin: '120px' }) : null;
        function face(host) { if (root.VOAgentHub && host.__agent) root.VOAgentHub.portrait(host, host.__agent, 'card', 72); }
        people.forEach(function (p) {
            var row = el('label', 'vo-bw-row'), tick = el('input'), portrait = el('span', 'vo-bw-face', p.emoji || '🤖'), words = el('span', 'vo-bw-words'), top = el('strong', '', p.name), line = el('span', 'vo-bw-line'), place = el('span', 'vo-bw-place'), role = roleOf(p);
            top.setAttribute('data-i18n-skip', '');
            tick.type = 'checkbox'; tick.value = p.key;
            tick.addEventListener('change', function () { if (tick.checked) picked.add(p.key); else picked.delete(p.key); fillRow(p); paint(); });
            portrait.__agent = p.agent;
            add(line, provider(p.provider), role ? el('span', 'vo-bw-role', role) : null, p.offline ? el('span', 'vo-bw-off', t('offline')) : null);
            add(row, tick, portrait, add(words, top, line), place);
            rows.set(p.key, { row: row, tick: tick, place: place });
            if (faces) faces.observe(portrait);
        });
        /** Where the agent is, or what saving would do to it. */
        function fillRow(p) {
            var r = rows.get(p.key), on = picked.has(p.key), was = first.has(p.key), from = p.branch !== O.none ? list.find(function (b) { return b.id === p.branch; }) : null;
            var apart = !!(room && room.unable && room.unable[p.key]);
            r.tick.checked = on;
            r.tick.disabled = apart && !on;             // (one that is in it from before can be taken out)
            r.row.classList.toggle('is-apart', apart);
            r.row.classList.toggle('is-on', on);
            r.place.className = 'vo-bw-place' + (on && !was ? from ? ' is-move' : ' is-join' : !on && was ? ' is-leave' : '');
            r.place.replaceChildren();
            if (apart) { add(r.place, el('span', '', t('Keeps one single chat'))); r.place.title = t('Its provider gives it one single chat, so it cannot be in a group chat. Talk to it in its own chat.'); }
            else if (!on && was) add(r.place, icon('minus'), el('span', '', t(room ? 'Leaves this group' : 'Leaves this branch')));
            else if (room && on) { r.place.className = 'vo-bw-place' + (was ? '' : ' is-join'); add(r.place, icon(was ? 'check' : 'plus'), el('span', '', t(was ? 'In this group' : 'Joins'))); }
            else if (on && !was && from) add(r.place, icon('swap'), el('span', '', t('Moves from {branch}', { branch: from.name })));
            else if (on && !was) add(r.place, icon('plus'), el('span', '', t('Joins')));
            else if (from) { var chip = el('span', '', from.name); if (from.id !== id) add(r.place, dot(O.colorOf(from)), chip); else add(r.place, icon('check'), el('span', '', t('Works here'))); }
            else add(r.place, dot(''), el('span', '', t('No branch yet')));
        }
        function groups() {
            var words = fold(query).split(/\s+/).filter(Boolean), out = new Map();
            people.forEach(function (p) {
                var place = nameOf(p.branch), text = fold([p.name, p.provider.label, p.role, place || t('No branch yet')].join(' '));
                if (!words.every(function (w) { return text.indexOf(w) >= 0; })) return;
                // (by where it was when the window opened: a row never jumps away under the pointer)
                var mine = first.has(p.key), key = by === 'provider' ? p.provider.kind + '|' + p.provider.label : by === 'name' ? '' : mine ? ' here' : place ? p.branch : ' none';
                if (!out.has(key)) out.set(key, { key: key, people: [], label: by === 'provider' ? p.provider.label : by === 'name' ? '' : mine ? t(room ? 'In this group' : 'In this branch') : place || t('No branch yet'),
                    order: by === 'branch' ? mine ? 0 : place ? 2 : 1 : 0, provider: by === 'provider' ? p.provider : null, color: by === 'branch' && place ? O.colorOf(list.find(function (b) { return b.id === p.branch; })) : '' });
                out.get(key).people.push(p);
            });
            var all = Array.from(out.values()).sort(function (a, b) { return a.order - b.order || compare(a.label, b.label); });
            all.forEach(function (g) { g.people.sort(function (a, b) { return compare(a.name, b.name) || compare(a.provider.label, b.provider.label); }); });
            return all;
        }
        function fillPeople() {
            var all = groups(), at = document.activeElement;
            box.replaceChildren();
            all.forEach(function (g) {
                var part = el('section', 'vo-bw-group');
                if (g.label) {
                    var h = el('h4', 'vo-bw-group-head');
                    add(h, g.provider ? provider(g.provider) : add(el('span', 'vo-bw-group-name'), dot(g.color), el('span', '', g.label)), el('span', 'vo-bw-group-count', String(g.people.length)));
                    part.appendChild(h);
                }
                g.people.forEach(function (p) { part.appendChild(rows.get(p.key).row); });
                box.appendChild(part);
            });
            none.hidden = !!all.length; box.hidden = !all.length;
            Array.from(seg.children).forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.by === by)); });
            if (at && at !== document.activeElement && at.isConnected) at.focus({ preventScroll: true });
        }

        // ---- what will happen, and doing it
        var foot = el('div', 'vo-window-foot vo-bw-foot'), sum = el('p', 'vo-bw-sum'), save = button(t(was ? 'Save' : room ? 'Create group chat' : 'Create branch'), 'vo-btn--primary', store);
        var undo = button(t(inline ? 'Discard' : 'Cancel'), 'vo-btn--secondary', inline ? function () { inline.again(null); } : leave);
        sum.setAttribute('aria-live', 'polite');
        add(foot, branch ? button(t('Delete branch'), 'vo-btn--ghost vo-bw-delete', function () { asking = true; remove(id).then(function (gone) { asking = false; if (gone && !inline) close(); }); }, 'trash') : null, sum, undo, save);
        function changed() {
            return ['name', 'emoji', 'color'].some(function (k) { return now[k].trim().toLowerCase() !== start[k].toLowerCase() || (k === 'name' && now[k].trim() !== start[k]); }) || picked.size !== first.size || Array.from(picked).some(function (k) { return !first.has(k); });
        }
        function paint() {
            var joins = 0, moves = 0, leaves = 0, bits = [];
            people.forEach(function (p) { var on = picked.has(p.key), was = first.has(p.key); if (on && !was) { if (!room && nameOf(p.branch)) moves++; else joins++; } else if (!on && was) leaves++; });
            if (joins) bits.push(count(joins, '{n} joins', '{n} join'));
            if (moves) bits.push(count(moves, '{n} moves here from another branch', '{n} move here from other branches'));
            if (leaves) bits.push(count(leaves, '{n} leaves', '{n} leave'));
            say(sum, bits.join(', '));
            sum.classList.toggle('is-move', moves > 0);
            var many = agentsOf(picked.size);
            say(howMany, many); say(signCount, many);
            say(signName, now.name.trim() || t(room ? 'New group chat' : 'New branch')); say(signEmoji, now.emoji || (room ? ROOM_EMOJI : EMOJI[0]));
            sign.style.setProperty('--vo-bw-color', now.color);
            emojis.querySelectorAll('.vo-bw-emoji').forEach(function (b) { b.setAttribute('aria-pressed', String(b.textContent === now.emoji)); });
            emoji.classList.toggle('is-on', !!emoji.value && !known(now.emoji));
            var own = true;
            colors.querySelectorAll('.vo-bw-color').forEach(function (b) { var on = b.dataset.color === now.color.toLowerCase(); own = own && !on; b.setAttribute('aria-pressed', String(on)); });
            color.classList.toggle('is-on', own);
            save.disabled = was ? !changed() : false;
            if (inline) undo.hidden = save.disabled;
        }
        function refuse(text, at) { say(wrong, text); if (at === name) name.setAttribute('aria-invalid', 'true'); (at || name).focus(); }
        function store() {
            var value = now.name.trim(), twin = room ? room.others.some(function (n) { return fold(n) === fold(value); }) : list.some(function (b) { return b.id !== id && fold(b.name) === fold(value); });
            if (!value || twin) {
                refuse(t(room ? value ? 'You have a group with this name already.' : 'Give the group a name.' : value ? 'There is a branch with this name already.' : 'Give the branch a name.'), name);
                return;
            }
            if (room) {
                if (!picked.size) { refuse(t('Choose at least one agent.'), find); return; }
                save.disabled = true; say(wrong, '');
                room.save({ name: value, emoji: now.emoji || ROOM_EMOJI, color: now.color, members: Array.from(picked) }).then(function (g) { made = g; close(); }, function (e) { save.disabled = false; refuse(room.words(e)); });
                return;
            }
            // (only what was changed here: somebody who came or went meanwhile stays where they are now)
            var many = picked.size, stay = O.people().filter(function (p) { return branch && p.branch === id ? picked.has(p.key) || !first.has(p.key) : picked.has(p.key) && !first.has(p.key); }).map(function (p) { return p.key; });
            if (!inline) close();
            var saving = Promise.resolve(O.save(id, { name: value, emoji: now.emoji || EMOJI[0], color: now.color, people: stay }));
            if (inline) inline.again(null);
            saving.then(function (ok) {
                if (ok === false) root._voNotify(t('The branch is not saved on the server yet. The office tries again by itself.'), 'warning');
                else root._voNotify(branch ? t('Saved: {name}', { name: value }) : t('New branch: {name}', { name: value }) + (many ? ' (' + agentsOf(many) + ')' : ''), 'success');
            });
        }
        function close() {
            document.removeEventListener('keydown', keys, true);
            if (faces) faces.disconnect();
            win.remove(); openNow = null;
            if (done) done(made);
            if (before && before.isConnected) before.focus({ preventScroll: true });
        }
        /** Closes; asks first when something would be lost. Whether it closed. */
        function leave() {
            if (!changed()) { close(); return Promise.resolve(true); }
            if (asking) return Promise.resolve(false);
            asking = true;
            return root._voConfirm({ title: t(was ? 'Discard your changes?' : room ? 'Discard this group chat?' : 'Discard this branch?'), body: t('Nothing was saved yet.'), okLabel: t('Discard'), danger: true }).then(function (yes) { asking = false; if (yes) close(); return yes; });
        }
        function keys(ev) {
            if (asking || !win.isConnected) return;       // (a question stands on top: the keys are its own)
            if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (query && document.activeElement === find) { find.value = query = ''; fillPeople(); } else leave(); return; }
            if (ev.key === 'Enter' && ev.target === name) { ev.preventDefault(); if (!save.disabled) store(); return; }
            if (ev.key !== 'Tab') return;
            var stops = Array.from(win.querySelectorAll('button, input, select, a[href]')).filter(function (n) { return !n.disabled && n.getClientRects().length; }), a = stops[0], z = stops[stops.length - 1];
            if (!win.contains(document.activeElement)) { ev.preventDefault(); a.focus(); }
            else if (ev.shiftKey && document.activeElement === a) { ev.preventDefault(); z.focus(); }
            else if (!ev.shiftKey && document.activeElement === z) { ev.preventDefault(); a.focus(); }
        }
        find.value = query;
        people.forEach(fillRow); fillPeople(); paint();
        if (inline) {
            win.addEventListener('keydown', function (ev) {
                if (ev.key === 'Enter' && ev.target === name) { ev.preventDefault(); if (!save.disabled) store(); }
                else if (ev.key === 'Escape' && ev.target === find && query) { ev.preventDefault(); ev.stopPropagation(); find.value = query = ''; fillPeople(); }
            });
            return {
                node: add(win, add(el('div', 'vo-bw-body'), look, who), foot), changed: changed, name: name, find: find,
                carry: function () {
                    var mine = {};
                    ['name', 'emoji', 'color'].forEach(function (k) { if (now[k] !== start[k]) mine[k] = now[k]; });
                    return { look: mine, query: query, joined: Array.from(picked).filter(function (k) { return !first.has(k); }), left: Array.from(first).filter(function (k) { return !picked.has(k); }) };
                },
                stop: function () { if (faces) faces.disconnect(); }
            };
        }
        document.body.appendChild(add(win, head, add(el('div', 'vo-window-body vo-bw-body'), look, who), foot));
        document.addEventListener('keydown', keys, true);
        openNow = { focus: function () { win.querySelector('.vo-window-head button').focus(); } };
        // (a phone's keyboard would cover half of an existing branch before anybody wants to rename it)
        if (!was || !root.matchMedia('(pointer: coarse)').matches) { name.focus(); if (was) name.select(); }
        return true;
    }
    /** A branch to change, as a part of a page: { node, dirty(), fresh() }. What was changed and not saved stays, whatever else is
     *  opened in between and whatever happens in the office meanwhile, until it is saved or discarded. */
    function panel(id) {
        var node = el('div', 'vo-bp-host'), it = null, seen = '';
        function sign() { var O = office(); return JSON.stringify([language(), O.list().map(function (b) { return [b.id, b.name, b.emoji, O.colorOf(b)]; }), O.people().map(function (p) { return [p.key, p.name, p.branch, p.role, p.provider.label]; })]); }
        function draw(carry) {
            var at = document.activeElement, field = it && at === it.name ? 'name' : it && at === it.find ? 'find' : '', from = field && at.selectionStart, to = field && at.selectionEnd, y = it ? it.node.querySelector('.vo-bw-people').scrollTop : 0;
            if (it) it.stop();
            it = dialog(id, null, null, { carry: carry, again: draw }) || null;
            seen = sign();
            node.replaceChildren();
            if (!it) return;
            node.appendChild(it.node);
            it.node.querySelector('.vo-bw-people').scrollTop = y;
            if (field) { it[field].focus({ preventScroll: true }); it[field].setSelectionRange(from, to); }
        }
        return { node: node, dirty: function () { return !!it && it.changed(); }, fresh: function () { if (!it || sign() !== seen) draw(it ? it.carry() : null); } };
    }
    /** The Company window, when this office has one and this person may use it. */
    function company() {
        var org = root.VOOrg, c = org && org.open && org.openBranch && org.client ? org.client('office') : null;
        return c && c.state.status !== 'missing' && c.state.status !== 'unavailable' ? c : null;
    }
    /** Change a branch: on its page in the Company window, or in a window of its own where there is none (or it is not known yet: the page
     *  has only just opened). */
    function edit(id) {
        var c = company();
        if (openNow || !c || c.state.status !== 'ready' || !c.state.canManage) return open(id);
        root.VOOrg.openBranch(id, 'edit');
        return true;
    }
    function remove(id) {
        var O = office(), branch = O.list().find(function (b) { return b.id === id; });
        if (!branch) return Promise.resolve(false);
        var n = O.people().filter(function (p) { return p.branch === id; }).length;
        return root._voConfirm({ title: t('Delete branch "{name}"?', { name: branch.name }), body: (!n ? t('Nobody works there.') : count(n, 'Its agent stays in the office, without a branch.', 'Its {n} agents stay in the office, without a branch.')) + ' ' + t('Its group chats are deleted for good.'), okLabel: t('Delete branch'), danger: true }).then(function (yes) {
            if (yes) Promise.resolve(O.remove(id)).then(function (ok) { if (ok !== false) forgetChats(id, 4); });
            return yes;
        });
    }

    /** The conversations of a branch that no longer exists. The server looks at the layout once a second: it is asked again until it
     *  has seen that the branch is gone. */
    function forgetChats(id, tries) {
        var c = root.VOOrg && root.VOOrg.client ? root.VOOrg.client('office') : null;
        if (!c || c.state.status !== 'ready') return;
        setTimeout(function () {
            c.post('groups/' + encodeURIComponent('branch:' + id) + '/delete', {}, { rid: false }).catch(function (e) { if (e.code === 'is_branch' && tries > 1) forgetChats(id, tries - 1); });
        }, 1300);
    }

    // ---------------------------------------------------------------- the card in the dashboard
    var closed = new Set(), drawn = '';
    try { closed = new Set(JSON.parse(localStorage.getItem(CLOSED) || '[]')); } catch (e) { /* nothing kept */ }
    /** byBranch: { branch id: [{ agent, displayState }] }, from game.js once a second; drawn again only when it differs. */
    function card(host, byBranch) {
        var doors = document.getElementById('vo-bc-company');
        if (doors && doors.hidden === !!company()) doors.hidden = !company();
        var O = office(), known = new Map(O.people().map(function (p) { return [p.id, p]; })), list = O.list();
        var parts = list.map(function (b) { return { id: b.id, name: b.name, emoji: b.emoji || '🏢', color: O.colorOf(b) }; }).concat([{ id: O.none, name: t('No branch yet'), emoji: '', color: '' }]);
        parts.forEach(function (part) {
            part.people = (byBranch[part.id] || []).filter(function (e) { return known.has(e.agent.id); }).map(function (e) { var p = known.get(e.agent.id); return { key: p.key, id: p.id, name: p.name, emoji: p.emoji, provider: p.provider, state: p.offline ? 'offline' : e.displayState }; })
                .sort(function (a, b) { return compare(a.name, b.name) || compare(a.provider.label, b.provider.label); });
            part.working = part.people.filter(function (p) { return p.state === 'working'; }).length;
        });
        parts = parts.filter(function (p) { return p.id !== O.none || p.people.length; });
        var sig = JSON.stringify([language(), parts, Array.from(closed)]);
        if (sig === drawn && host.childElementCount) return;
        if (host.querySelector('select:focus')) return;        // (somebody is choosing: not under their hand)
        drawn = sig;
        var places = list.map(function (b) { return [b.id, (b.emoji ? b.emoji + ' ' : '') + b.name]; });
        sync(host, parts, function (p) { return language() + p.id; }, function (part) {
            var node = el('section', 'vo-bc'), top = el('div', 'vo-bc-head'), toggle = el('button', 'vo-bc-toggle'), rows = el('ul', 'vo-bc-list'), empty = el('p', 'vo-bc-empty'), name = el('strong');
            if (part.id !== O.none) name.setAttribute('data-i18n-skip', '');
            rows.id = 'vo-bc-' + part.id; toggle.type = 'button'; toggle.setAttribute('aria-controls', rows.id);
            add(toggle, icon('chev'), el('span', 'vo-bc-tile'), add(el('span', 'vo-bc-words'), name, el('span', 'vo-bc-sub')));
            toggle.addEventListener('click', function () { if (closed.has(part.id)) closed.delete(part.id); else closed.add(part.id); try { localStorage.setItem(CLOSED, JSON.stringify(Array.from(closed))); } catch (e) { /* not kept */ } card(host, byBranch); });
            add(top, toggle, part.id === O.none ? null : iconButton('edit', t('Edit branch'), function () { edit(part.id); }));
            var choose = el('button', 'vo-link', t('Choose agents')); choose.type = 'button'; choose.addEventListener('click', function () { edit(part.id); });
            add(empty, el('span', '', t('Nobody works here yet.')), choose);
            return add(node, top, rows, empty);
        }, function (node, part) {
            var shut = closed.has(part.id), toggle = node.firstChild.firstChild, words = toggle.lastChild, n = part.people.length, rows = node.children[1];
            node.classList.toggle('is-none', part.id === O.none); node.dataset.branchId = part.id;
            if (part.color) node.style.setProperty('--vo-bw-color', part.color); else node.style.removeProperty('--vo-bw-color');
            toggle.setAttribute('aria-expanded', String(!shut));
            if (part.emoji) say(toggle.children[1], part.emoji); else if (!toggle.children[1].firstChild) toggle.children[1].appendChild(icon('branch'));
            say(words.firstChild, part.name);
            say(words.lastChild, agentsOf(n) + (part.working ? ', ' + t('{n} working', { n: part.working }) : ''));
            rows.hidden = shut || !n; node.children[2].hidden = shut || !!n;
            sync(rows, part.people, function (p) { return language() + p.key; }, function (p) {
                var li = el('li', 'vo-bc-row'), b = el('button', 'vo-bc-person'), who = el('strong'), move = el('span', 'vo-bc-move'), pick = el('select');
                who.setAttribute('data-i18n-skip', ''); b.type = 'button';
                b.addEventListener('click', function () { root.VOOffice.openAgent(p.id); });
                add(b, el('span', 'vo-bc-dot'), el('span', 'vo-bc-emoji'), add(el('span', 'vo-bc-words'), who, el('span', 'vo-bc-line')), el('span', 'vo-bc-state'));
                pick.addEventListener('change', function () {
                    var to = pick.value, label = pick.selectedOptions[0].textContent; pick.blur(); drawn = '';
                    Promise.resolve(office().move(p.key, to)).then(function (ok) { root._voNotify(ok === false ? t('The change is not saved on the server yet. The office tries again by itself.') : p.name + ': ' + label, ok === false ? 'warning' : 'success'); });
                });
                return add(li, b, add(move, el('span', 'vo-bc-move-text', t('Choose')), icon('swap'), icon('chev'), pick));
            }, function (li, p) {
                var b = li.firstChild, pick = li.lastChild.lastChild, label = p.provider.label;
                b.children[0].dataset.state = p.state; say(b.children[1], p.emoji || '🤖'); say(b.children[2].firstChild, p.name); say(b.children[3], t(p.state)); b.title = p.name + ' · ' + label + ' · ' + t(p.state);
                if (b.__from !== label + p.provider.logo) { b.__from = label + p.provider.logo; b.children[2].lastChild.replaceChildren(provider(p.provider)); }
                pick.setAttribute('aria-label', t('Branch of {name}', { name: p.name })); pick.title = t(part.id === O.none ? 'Put into a branch' : 'Move to another branch');
                li.classList.toggle('is-loose', part.id === O.none);
                var want = JSON.stringify([language(), places]);
                if (pick.__places !== want) {
                    pick.__places = want; pick.replaceChildren();
                    [[O.none, t('No branch')]].concat(places).forEach(function (o) { var opt = el('option', '', o[1]); opt.value = o[0]; pick.appendChild(opt); });
                }
                pick.value = part.id;
            });
        });
    }

    root.VOBranches = { open: open, edit: edit, panel: panel, room: room, remove: remove, card: card };
})(window);
