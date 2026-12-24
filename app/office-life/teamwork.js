// Office life: teamwork, the organization layer seen in the office (docs/dev/ORGANIZATION-CONTRACT.md 9).
//
// Every thing drawn here is one recorded event (work.*, branch.health, huddle.*; office_life/events.py). Nothing is
// guessed, nothing is decoration, and without the organization layer no event comes and nothing is drawn.
//
// - Job folder in the branch's colour: flies desk to desk (the office's own folder flight), or an idle sender walks it
//   over (the director's 'handoff'). It lies on the receiver's desk until it is answered: a green stamp (accepted), a
//   question sign, or a red cross and the flight back (declined).
// - Waiting: an hourglass on the desk and a string of beads to the coworker, or to the branch's board or sign.
// - Review: a clipboard with a magnifier on the reviewer's desk; an idle reviewer walks over for a desk-check.
// - Done: a tray with the finished folders; the result flies back to the coworker who asked. Blocked: a traffic cone.
// - Huddle: a ring on the floor where the people of a cross-branch job meet; idle ones walk there for a moment.
// - Branch health: the floor round the branch's desks glows (busy, stuck, needs you; calm leaves it plain) and its sign
//   gets a plate with the same mark. The Branch Board furniture (game.js drawBranchBoard) reads its numbers here.
// Waits, blocked and reviewed jobs, health and huddles are in the server's snapshot, so a page opened later shows them.
//
// - Replay: the job window's player (app/org/replay.js) tells each recorded step as a 'vo:org-replay' event on window. The
//   step is shown on top of what stands, every thing with a round "again" badge and with words that say so, and nothing
//   of the live state is touched: the layer goes away when the replay stops, ends, or news come for the same people.
//
// Who may see it: Office life's stream reaches whoever sees the office, the organization layer may ask for more (with an
// office passcode, a signed-in page). So before the first thing is drawn the page asks GET /api/org/state once, and draws
// nothing while the answer is "sign in", "not available" or none; it asks again by itself until the state is complete.
//
// Classic 2D is drawn here (sprites, the floor glow). In 3D stack/models/models-org.js builds the same things as models
// from scene(). Clicking any of it opens the job or the branch: window.VOOrg.openJob(id) / openBranch(id).
// Calm mode / reduced motion: nothing walks, flies or pulses; things appear where they belong.
(function (root) {
    'use strict';
    var life = root.VOLife;
    if (!life) return;

    var FOLDERS_PER_DESK = 8, TRAY_MAX = 9;
    var SEAL_MS = 600;                    // the stamp comes down and lifts again
    var SEAL_STAY_MS = 9000;              // a stamped folder lies there this long
    var RETURN_AFTER_MS = 1500;           // a declined folder shows its cross, then flies back
    var FOLDER_MAX_MS = 30 * 60000;       // an unanswered folder leaves the desk (the job is still in the list)
    var TRAY_MS = 10 * 60000;
    var FADE_MS = 300;
    var FLIGHT_WAIT_MS = 6000, FLIGHT_QUEUE = 12, FLIGHT_TRY_MS = 300;
    var FLIGHT_MAX_MS = 8000;             // flights go by the office's steps, and a slow computer makes few: then it lands anyway
    var GIVE_MS = 1000, TAKE_MS = 700, CHECK_MS = 4500, HUDDLE_STAY_MS = 20000, WALK_MAX_MS = 45000;
    var LINKS_MAX = 10, BEADS_MAX = 24, BEAD_GAP = 15, RINGS_MAX = 8;
    var PULSE_MS = 2600;                  // one light runs along a string of beads
    var LAYOUT_CHECK_MS = 500, BOARD_MS = 2000, HOVER_MS = 6000, GAP_MS = 30000, ASK_AGAIN_MS = 30000;
    var REPLAY = { tint: '#7e57c2', pace: 0.022, flyMs: 1500, poseMs: 700, endMs: 6000, idleMs: 10 * 60000 };   // (a flight of about 0.8 s: steps are 0.2 - 2.6 s apart)
    var GLOW = { rx: 96, ry: 74, cell: 2, pixel: 0.34, soft: 0.42 };

    life.addText({
        jobPlain: 'a job', jobNumber: 'job #{n}',
        jobFolderNew: 'New work for {name}: {job}', jobFolderOk: '{name} accepted {job}', jobFolderNo: '{name} declined {job}',
        jobFolderAsk: '{name} has a question about {job}', jobFolderDone: 'Finished: {job}',
        jobWaitAgent: '{name} waits for {other}: {job}', jobWaitBranch: '{name} waits for {other}: {job}',
        jobWaitHuman: '{name} waits for a person: {job}', jobWaitApproval: '{name} waits for an OK: {job}',
        jobWaitTime: '{name} waits until a set time: {job}', jobWaitOther: '{name} waits: {job}',
        jobReview: '{name} reviews {job} by {other}', jobReviewHuman: '{job} by {name} waits for a person to review it',
        jobDone: '{name} finished {job}', jobBlocked: '{name} is blocked: {job}', jobHuddle: 'Huddle on {job}: {names}',
        jobMore: '{text} (+{n} more)',
        healthCalm: 'calm', healthBusy: 'busy', healthStuck: 'stuck', healthNeeds: 'needs a person',
        boardLine: '{name}: {parts}', boardOpen: '{n} open', boardWaiting: '{n} waiting', boardBlocked: '{n} blocked',
        boardNeeds: '{n} for a person', boardDone: '{n} done in 24 h', boardNothing: 'no news yet',
        jobWorking: '{name} works on {job}', jobFailed: '{job} failed', jobCancelled: '{job} was cancelled',
        jobReplay: 'Replay: {text}', jobReplayStep: 'Replay {n}/{total}: {text}', holdReplay: 'acting out a replay',
        holdReview: 'checking a job', holdHuddle: 'in a huddle'
    });
    var HEALTH_TEXT = { calm: 'healthCalm', busy: 'healthBusy', stuck: 'healthStuck', needs: 'healthNeeds' };
    var WAIT_TEXT = { agent: 'jobWaitAgent', branch: 'jobWaitBranch', human: 'jobWaitHuman', approval: 'jobWaitApproval', time: 'jobWaitTime' };
    var FOLDER_TEXT = { fresh: 'jobFolderNew', ok: 'jobFolderOk', no: 'jobFolderNo', ask: 'jobFolderAsk', done: 'jobFolderDone' };

    // ---- what the events say ----
    var waits = {}, blocked = {}, reviews = {}, huddles = {}; // job -> event (one job stands in one of the first three)
    var health = {};      // branch -> event
    var folders = {};     // agent -> [{job, number, branch, from, state, at, sealAt, until, backAt, to}], newest first
    var trays = {};       // agent -> {jobs: [event], until, at}
    var flights = [];     // folders waiting for a free flight: {from, to, folder, at}
    var gate = { open: false, asking: false, askedAt: 0 }; // may this page see the organization layer?
    var play = null;      // the replay shown now: {job, people, things, link, air, text, actor, until ...}
    var held = '';        // the job whose replay gave way to live news: shown again when the person moves it by hand
    // ---- what is drawn: worked out when something changes, never per frame ----
    var V = { desks: [], byAgent: Object.create(null), links: [], rings: [], plates: [], areas: [], version: 0 };
    var stale = true, any = false;
    var layoutSeen = -1, layoutAt = 0, turnSeen = 0, nextEnd = 0, flightAt = 0, busyUntil = 0;
    var boardSig = '', boardAt = 0;
    var ground = { canvas: null, key: '', seen: -1, look: '', w: 0, h: 0, version: 0 };
    var hit = null, hitAt = 0;
    var gapSince = 0, wasLive = false;
    var viewBox = { x0: 0, y0: 0, x1: 0, y1: 0 };

    function H() { return life.host(); }
    function D() { return life.director(); }
    function SP() { return life.sprites(); }
    function on() { return gate.open && life.isOn('teamwork'); }
    function now() { return Date.now(); }
    function still() { return life.atDesk(); }
    function hidden() { return typeof document !== 'undefined' && !!document.hidden; }
    function editing() { var h = H(); return !!(h && h.editMode && h.editMode()); }
    function solid() { var S = root.VOStack; return !!(S && typeof S.on === 'function' && S.on()); }
    function agentOf(key) { var h = H(); return key && h && h.agent ? h.agent(key) : null; }
    function nameOf(key) { var a = agentOf(key); return life.clip((a && a.name) || key, 24); }
    function branchOf(id) { var h = H(); return id && h && h.branch ? h.branch(id) : null; }
    function tintOf(id) { var b = branchOf(id); return b ? b.tint : '#90a4ae'; }
    function jobText(e) { return e && e.number ? life.t('jobNumber', { n: e.number }) : life.t('jobPlain'); }
    function changed() { stale = true; var h = H(); if (h && h.markDirty) h.markDirty(); }
    function values(o) { return Object.keys(o).map(function (k) { return o[k]; }); }

    // ---- may this page see it? ----
    function known() { for (var i = 0, all = [waits, blocked, reviews, huddles, health, folders, trays]; i < all.length; i++) for (var k in all[i]) return true; return false; }
    // Asked when there is something to show, never before (an office without the layer makes no request); a page that may
    // see it is asked again when the state is read again (a passcode may have been set meanwhile).
    function ask(told) {
        if (gate.asking || typeof fetch !== 'function' || !life.isOn('teamwork') || !(told || known())) return;
        gate.asking = true; gate.askedAt = now();
        fetch('/api/org/state', { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (res) {
            return res.ok ? res.json() : res.status === 404 ? {} : null;   // (404: no organization layer here)
        }).then(function (data) {
            gate.asking = false;
            if (data) letIn(data.ok === true && data.available !== false && data.sign_in !== true);
        }).catch(function () { gate.asking = false; });                 // (the office is not reachable: as it was, asked again later)
    }
    function letIn(open) {
        if (gate.open === open) return;
        gate.open = open;
        if (!open) {
            var d = D(), waiting = flights;
            if (d) d.cancelFeature('teamwork', 'closed');
            flights = []; hit = null; endReplay();
            waiting.forEach(function (p) { putFolder(p.to, p.folder); });
        }
        wasOn = on();
        boardAt = 0;                                                     // the boards and the glow at once
        changed();
        view();
        refreshStill(now());
    }

    // ================= sprites (Classic 2D) =================
    function shade(hex, f) {
        var n = parseInt(String(hex).slice(1), 16), c = function (v) { return ('0' + Math.max(0, Math.min(255, Math.round(v * f))).toString(16)).slice(-2); };
        return '#' + c(n >> 16) + c((n >> 8) & 255) + c(n & 255);
    }
    var SEAL = { ok: ['#2e7d32', ['.....', '....#', '#..#.', '.##..', '.....']], no: ['#c62828', ['#...#', '.#.#.', '..#..', '.#.#.', '#...#']] };
    function glyph(g, name, x, y, color) {
        var rows = root.ORG_GLYPHS && root.ORG_GLYPHS[name];
        if (rows) SP().bitmap(g, rows, { '#': color }, x, y);
    }
    function seal(g, kind, x, y) {
        var s = SEAL[kind];
        if (!s) return;
        SP().bitmap(g, ['..###..', '.#####.', '#######', '#######', '#######', '.#####.', '..###..'], { '#': s[0] }, x, y);
        SP().bitmap(g, s[1], { '#': '#ffffff' }, x + 1, y + 1);
    }
    // A folder lying on a desk (or in flight): the tab, a white label, paper past its edge, the stamp it got.
    function paintFolder(g, o) {
        var S = SP();
        S.bitmap(g, ['.DDDDD..........', 'DDDDDDDDDDDDDDD.', 'DTTTTTTTTTTTTTDW', 'DTTTTTTTTTTTTTDW', 'DTWWWWWWWTTTTTDW', 'DTWKKKKWWTTTTTDW', 'DTWWWWWWWTTTTTDW',
            'DTWKKKWWWTTTTTDW', 'DTWWWWWWWTTTTTDW', 'DTTTTTTTTTTTTTDW', 'DDDDDDDDDDDDDDDW', '.WWWWWWWWWWWWWWW', '.EEEEEEEEEEEEEE.'],
            { D: shade(o.tint, 0.72), T: o.tint, W: '#fafafa', K: '#90a4ae', E: shade(o.tint, 0.55) });
        seal(g, o.seal, 8, 3);
    }
    function register() {
        var S = SP();
        if (!S || S.has('jobFolder')) return;
        S.register('jobFolder', { w: 16, h: 13, variant: function (o) { return o.tint + (o.seal || ''); }, paint: paintFolder });
        S.register('jobStamp', { w: 9, h: 12, paint: function (g) {
            S.bitmap(g, ['..BBBBB..', '.BHBBBBB.', '.BBBBBBB.', '..BBBBB..', '...BBB...', '...BBB...', '..BBBBB..', 'MMMMMMMMM', 'MHHHHHHHM', 'MMMMMMMMM', 'GGGGGGGGG', '.GGGGGGG.'],
                { B: '#6d4c41', H: '#a1887f', M: '#455a64', G: '#2e7d32' });
        } });
        S.register('jobAsk', { w: 13, h: 16, paint: function (g) {
            S.bitmap(g, ['.OOOOOOOOOOO.', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', 'OYYYYYYYYYYYO', '.OOOOOOOOOOO.',
                '.....OO......', '.....SS......', '.....SS......', '...SSSSSS....', '..SSSSSSSS...'], { O: '#3e2723', Y: '#ffc107', S: '#6d4c41' });
            glyph(g, 'ask', 3, 2, '#3e2723');
        } });
        S.register('jobWait', { w: 11, h: 15, paint: function (g) {
            S.bitmap(g, ['BBBBBBBBBBB', 'HHHHHHHHHHB', '.BGGGGGGGB.', '.BGSSSSSGB.', '.B.GSSSG.B.', '.B..GSG..B.', '.B..GSG..B.', '.B..GSG..B.', '.B.GGSGG.B.', '.BGGGSGGGB.', '.BGGSSSGGB.', '.BGSSSSSGB.', '.BGSSSSSGB.', 'HHHHHHHHHHB', 'BBBBBBBBBBB'],
                { B: '#5d4037', H: '#a1887f', G: '#cfe8f5', S: '#ffb300' });
        } });
        S.register('jobCone', { w: 13, h: 15, paint: function (g) {
            S.bitmap(g, ['.....OO......', '.....OO......', '....HOOD.....', '....HOOD.....', '....WWWW.....', '...WWWWWW....', '...HOOOOD....', '...HOOOOD....', '..WWWWWWWW...', '..WWWWWWWW...', '..HOOOOOOD...', '.HOOOOOOOOD..', 'KKKKKKKKKKKK.', 'LKKKKKKKKKKK.', 'KKKKKKKKKKKK.'],
                { O: '#f4641e', H: '#ff8a50', D: '#c94a10', W: '#fafafa', K: '#37474f', L: '#546e7a' });
        } });
        S.register('jobReview', { w: 18, h: 15, variant: function (o) { return o.tint; }, paint: function (g, o) {
            S.bitmap(g, ['....MMMMM.........', 'BBBBMMMMMBBBB.....', 'BWWWWWWWWWWWB.....', 'BTTTTTTTTTTTB.....', 'BWWWWWWWWWWWB.....', 'BWKKKKKKKWWWB.....', 'BWWWWWWWWWWWB.....', 'BWKKKKKWWWWWB.....', 'BWWWWWWWWWWWB.....', 'BWKKKKKKWWWWB.....', 'BWWWWWWWWWWWB.....', 'BBBBBBBBBBBBB.....'],
                { B: '#795548', W: '#fafafa', K: '#90a4ae', M: '#78909c', T: o.tint });
            S.bitmap(g, ['..RRRR..', '.RGGGGR.', 'RGHGGGGR', 'RGGGGGGR', 'RGGGGGGR', '.RGGGGR.', '..RRRRHH', '.....HHH', '......HH'], { R: '#263238', G: '#b3e5fc', H: '#6d4c41' }, 8, 5);
        } });
        S.register('jobTray', { w: 19, h: 17, variant: function (o) { return o.n + o.tint; }, paint: function (g, o) {
            var n = Math.max(1, Math.min(3, o.n)), y = 9 - n * 2;
            g.fillStyle = '#607d8b'; g.fillRect(0, 6, 16, 10);
            g.fillStyle = '#455a64'; g.fillRect(1, 7, 14, 8);
            for (var i = 0; i < n; i++) {
                g.fillStyle = shade(o.tint, 0.7); g.fillRect(2, 11 - i * 2, 12, 3);
                g.fillStyle = '#fafafa'; g.fillRect(2, 10 - i * 2, 12, 1);
                g.fillStyle = o.tint; g.fillRect(2, 11 - i * 2, 12, 1);
            }
            g.fillStyle = o.tint; g.fillRect(2, y, 12, 4);
            g.fillStyle = '#ffffff'; g.fillRect(4, y + 1, 6, 1);
            g.fillStyle = '#90a4ae'; g.fillRect(0, 13, 16, 1); g.fillRect(0, 6, 1, 10); g.fillRect(15, 6, 1, 10);
            g.fillStyle = '#78909c'; g.fillRect(0, 14, 16, 3);
            g.fillStyle = '#37474f'; g.fillRect(0, 16, 16, 1);
            seal(g, 'ok', 12, 0);
            g.fillStyle = '#37474f'; g.fillRect(15, 7, 1, 7);
        } });
        S.register('jobBead', { w: 6, h: 6, variant: function (o) { return o.tint; }, paint: function (g, o) {
            S.bitmap(g, ['.KKKK.', 'KHTTTK', 'KTTTTK', 'KTTTTK', 'KTTTDK', '.KKKK.'], { K: '#4e3a06', T: o.tint, H: '#ffffff', D: shade(o.tint, 0.8) });
        } });
        S.register('jobArrow', { w: 11, h: 8, variant: function (o) { return o.tint; }, paint: function (g, o) {
            S.bitmap(g, ['KKKKKKKKKKK', 'KHHHHHHHHTK', 'KTTTTTTTTTK', '.KTTTTTTTK.', '..KTTTTTK..', '...KTTTK...', '....KTK....', '.....K.....'], { K: '#4e3a06', T: o.tint, H: '#fff3c4' });
        } });
        S.register('jobPlate', { w: 13, h: 13, variant: function (o) { return o.level; }, paint: function (g, o) {
            var L = root.ORG_HEALTH && root.ORG_HEALTH[o.level];
            if (!L) return;
            g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(1, 1, 12, 12);
            g.fillStyle = L.color; g.fillRect(1, 0, 10, 12); g.fillRect(0, 1, 12, 10);
            g.fillStyle = '#ffffff'; g.fillRect(2, 1, 8, 10); g.fillRect(1, 2, 10, 8);
            glyph(g, L.glyph, 2.5, 2.5, L.color);
        } });
    }
    // "Again": the badge on everything a replay shows.
    function badge(ctx, x, y) {
        var S = SP();
        if (!S.has('jobAgain')) S.register('jobAgain', { w: 11, h: 11, paint: function (g) {
            S.bitmap(g, ['...WWWWW...', '.WWTTTTTWW.', '.WTTTTTTTW.', 'WTTTTTTTTTW', 'WTTTTTTTTTW', 'WTTTTTTTTTW', 'WTTTTTTTTTW', 'WTTTTTTTTTW', '.WTTTTTTTW.', '.WWTTTTTWW.', '...WWWWW...'], { W: '#ffffff', T: REPLAY.tint });
            glyph(g, 'replay', 1.5, 2, '#ffffff');
        } });
        S.draw(ctx, 'jobAgain', x, y, null);
    }
    // The ring of a huddle, one drawing per size (few sizes: two people to twelve).
    function ringSprite(r) {
        var name = 'jobRing' + r, S = SP();
        if (S.has(name)) return name;
        var size = r * 2 + 6, c = size / 2;
        S.register(name, { w: size, h: size, variant: function (o) { return o.tint; }, paint: function (g, o) {
            var n = Math.round(r * 0.3) * 2, dark = shade(o.tint, 0.72);
            for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) {      // a dashed band on whole pixels, the floor in it tinted
                var dx = x + 0.5 - c, dy = y + 0.5 - c, rho = Math.sqrt(dx * dx + dy * dy);
                if (rho > r) continue;
                if (rho > r - 3) {
                    if ((Math.atan2(dy, dx) / (Math.PI * 2) + 1) * n % 2 > 1.3) continue;
                    g.fillStyle = rho > r - 1 ? dark : o.tint; g.fillRect(x, y, 1, 1);
                } else if ((x + y) % 2 === 0) { g.globalAlpha = 0.16; g.fillStyle = o.tint; g.fillRect(x, y, 1, 1); g.globalAlpha = 1; }
            }
            g.fillStyle = dark; g.fillRect(c - 8, c - 8, 16, 17); g.fillRect(c - 9, c - 7, 18, 15);
            g.fillStyle = o.tint; g.fillRect(c - 8, c - 7, 16, 14);
            glyph(g, 'people', Math.round(c - 5.5), Math.round(c - 5), '#ffffff');
        } });
        return name;
    }

    // ================= the events =================
    function leave(job) { delete waits[job]; delete blocked[job]; delete reviews[job]; }
    function takeFolder(key, job) {
        var list = folders[key];
        for (var i = 0; list && i < list.length; i++) if (list[i].job === job) {
            var f = list.splice(i, 1)[0];
            if (!list.length) delete folders[key];
            return f;
        }
        return null;
    }
    function folderOn(key, job) { return (folders[key] || []).filter(function (f) { return f.job === job; })[0] || null; }
    function putFolder(key, f) {
        if (!agentOf(key)) return;
        takeFolder(key, f.job);
        f.at = now();
        if (!f.until) f.until = f.at + (f.state === 'fresh' || f.state === 'ask' ? FOLDER_MAX_MS : SEAL_STAY_MS);
        var list = folders[key] || (folders[key] = []);
        list.unshift(f);
        if (list.length > FOLDERS_PER_DESK) list.length = FOLDERS_PER_DESK;
        changed();
    }
    function folderOf(ev, state) { return { job: ev.job, number: ev.number || 0, branch: ev.branch || '', from: '', state: state, at: 0, sealAt: 0, until: 0, backAt: 0, to: '' }; }
    // A short pose of somebody sitting quietly at the desk (the director decides; real work is never disturbed).
    function pose(key, kind, name, ms, item) {
        var a = agentOf(key), d = D();
        if (!on() || !a || !d || d.current(key) || !a.isSitting || a.idleAction || a.meetingId || a._gatheringId) return;
        d.request(key, { kind: kind, feature: 'teamwork', priority: 25, moves: false, maxMs: ms + 1500, staleMs: 1000,
            start: function (ctl) { ctl.pose(name); if (item) ctl.carry(item); },
            update: function (ctl) { if (ctl.elapsed() >= ms) ctl.done(kind); } });
    }
    function idle(key) {
        var a = agentOf(key), d = D();
        if (!on() || !a || !d || d.current(key) || a.meetingId || still() || hidden()) return false;
        var st = String(a._statusState || a.state || 'idle');
        return st !== 'working' && st !== 'finishing' && st !== 'offline';
    }
    // A floor spot beside somebody's place.
    function beside(key, side) {
        var a = agentOf(key), h = H();
        if (!a || !h.nearestWalkable) return null;
        var d = a.isSitting && (a.desk || a._autoDesk) || a;
        return h.nearestWalkable(d.x + side * 34, d.y + 10, 2) || h.nearestWalkable(d.x - side * 34, d.y + 10, 2);
    }

    // The folder goes from one desk to the other and lies there: walked over by an idle sender, else flown; at once
    // when nothing may move (Calm, reduced motion, a tab in the background) or nobody sent it (a person asked).
    function send(from, to, f) {
        var a = agentOf(from), b = agentOf(to);
        if (!b) return;
        if (!a || a === b || !life.isOn('handoffs') || still() || hidden() || !(on() || gate.asking)) { putFolder(to, f); return; }
        if (!on()) { queue(from, to, f); return; }           // (the page is asking whether it may show it: a moment)
        if (idle(from) && D().request(from, walkOver(from, to, f)) === 'started') return;
        fly(from, to, f);
    }
    function fly(from, to, f) {
        if (!launch(from, to, f)) queue(from, to, f);
    }
    function queue(from, to, f) {
        if (flights.length >= FLIGHT_QUEUE) { var old = flights.shift(); putFolder(old.to, old.folder); }
        flights.push({ from: from, to: to, folder: f, at: now() });
    }
    function launch(from, to, f) {
        var h = H();
        if (!h.plane || !agentOf(from) || !agentOf(to)) return false;
        return h.plane(from, to, 'folder', { job: { id: f.job, number: f.number, look: folderLook(f), folder: f, to: to, by: now() + FLIGHT_MAX_MS }, onCatch: function () { putFolder(to, f); } });
    }
    function landLate(t) {
        for (var i = 0, list = H().planes(); i < list.length; i++) {
            var p = list[i], done = p.onCatch;
            if (!p.job || p.caught || !p.job.by || t < p.job.by) continue;
            p.caught = true; p.catchTimer = 0; p.onCatch = null;
            if (done) done();
        }
    }
    function flushFlights(t) {
        if (!flights.length || t - flightAt < FLIGHT_TRY_MS) return;
        flightAt = t;
        flights = flights.filter(function (p) {
            if (still() || t - p.at > FLIGHT_WAIT_MS || !agentOf(p.from)) { putFolder(p.to, p.folder); return false; }
            return !launch(p.from, p.to, p.folder);
        });
    }
    function walkOver(from, to, f) {
        return { kind: 'handoff', feature: 'teamwork', moves: true, forWork: false, label: life.t('holdHandoff'), maxMs: WALK_MAX_MS + 5000,
            data: { given: false, until: 0, folder: f },
            start: function (ctl) {
                var a = ctl.agent(), b = agentOf(to), spot = b && beside(to, a.x < b.x ? -1 : 1);
                if (!spot) { ctl.done('nowhere'); return; }
                ctl.carry(carried(f));
                ctl.walk(spot.x, spot.y, function (res) {
                    if (!ctl.active()) return;
                    if (!res || !res.ok) { ctl.done('blocked'); return; }
                    var r = agentOf(to), me = ctl.agent();
                    if (r && me) ctl.face(r.x >= me.x ? 1 : -1);
                    ctl.pose('give');
                    if (root.VOSound && root.VOSound.cue) root.VOSound.cue('envelope', me);
                    ctl.data.given = true;
                    ctl.data.until = now() + GIVE_MS;
                    pose(to, 'take', 'take', TAKE_MS);
                });
            },
            update: function (ctl) {
                if (!ctl.data.until || now() < ctl.data.until) return;
                ctl.carry(null); putFolder(to, f); ctl.data.until = 0; ctl.done('handed');
            },
            end: function (ctl) {
                // cut short (real work, a meeting, Calm): the folder still gets there
                if (ctl.data.given) { if (ctl.data.until) putFolder(to, f); }
                else if (still() || hidden()) putFolder(to, f);
                else fly(from, to, f);
            } };
    }
    // What a walking sender holds: the job's own folder (a sprite per look; in 3D the figure's folder prop, which
    // models-org.js covers with the branch's colour).
    function carried(f) {
        if (solid()) return 'folder';
        var S = SP(), look = folderLook(f), name = 'jobFolder' + look.tint + (look.seal || '');
        register();
        if (S && !S.has(name)) S.register(name, { w: 16, h: 13, paint: function (g) { paintFolder(g, look); } });
        return name;
    }
    function folderLook(f) { return { tint: tintOf(f.branch), seal: f.state === 'ok' || f.state === 'done' ? 'ok' : f.state === 'no' ? 'no' : '' }; }

    function answer(ev, state) {
        var f = takeFolder(ev.agent, ev.job) || folderOf(ev, state);
        f.state = state; f.until = 0;
        f.sealAt = state === 'ask' ? 0 : now();
        if (ev.to) f.from = ev.to;
        if (state === 'no' && f.from && agentOf(f.from)) f.backAt = now() + RETURN_AFTER_MS;
        putFolder(ev.agent, f);
        if (state === 'ask') pose(ev.agent, 'ask', 'headscratch', 1800);
        else if (on() && !still()) { busyUntil = now() + SEAL_MS + 100; pose(ev.agent, 'stamp', state === 'ok' ? 'take' : 'give', TAKE_MS); }
    }
    function onEvent(ev) {
        if (play && meets(ev)) { held = play.job; endReplay(); }
        if (!gate.open && (!gate.askedAt || now() - gate.askedAt > ASK_AGAIN_MS)) ask(true);
        take(ev);
    }
    function take(ev) {
        var type = ev.type;
        if (type === 'branch.health') { health[ev.branch] = ev; changed(); return; }
        if (type === 'huddle.start') { huddles[ev.job] = ev; changed(); if (!ev._stale) gather(ev); return; }
        if (type === 'huddle.end') { endHuddle(ev.job); return; }
        if (type.indexOf('work.') !== 0 || !ev.job) return;
        switch (type) {
            case 'work.request': case 'work.handoff':
                if (type === 'work.request') leave(ev.job);
                if (ev.agent) takeFolder(ev.agent, ev.job);
                if (ev.to) { var f = folderOf(ev, 'fresh'); f.from = ev.agent || ''; send(ev.agent, ev.to, f); }
                break;
            case 'work.accept': leave(ev.job); answer(ev, 'ok'); break;
            case 'work.decline': leave(ev.job); endHuddle(ev.job); answer(ev, 'no'); break;
            case 'work.question': answer(ev, 'ask'); break;
            case 'work.wait': leave(ev.job); settle(ev); waits[ev.job] = ev; break;
            case 'work.wait.end': leave(ev.job); break;
            case 'work.blocked': leave(ev.job); settle(ev); blocked[ev.job] = ev; break;
            case 'work.review': leave(ev.job); settle(ev); reviews[ev.job] = ev; if (!ev._stale) deskCheck(ev); break;
            case 'work.done': leave(ev.job); endHuddle(ev.job); finish(ev); break;
        }
        changed();
    }
    // The job moved on: its folder is not waiting for an answer on the owner's desk any more.
    function settle(ev) { var f = folderOn(ev.agent, ev.job); if (f && !f.sealAt) takeFolder(ev.agent, ev.job); }
    function finish(ev) {
        takeFolder(ev.agent, ev.job);
        var tr = trays[ev.agent] || (trays[ev.agent] = { jobs: [], until: 0, at: now() });
        tr.jobs = tr.jobs.filter(function (j) { return j.job !== ev.job; });
        tr.jobs.unshift(ev);
        if (tr.jobs.length > TRAY_MAX) tr.jobs.length = TRAY_MAX;
        tr.until = now() + TRAY_MS;
        if (ev.to && !ev._stale) { var f = folderOf(ev, 'done'); f.from = ev.agent; send(ev.agent, ev.to, f); }
    }

    // ---- a review: an idle reviewer walks over and looks at the work beside its owner ----
    function deskCheck(ev) {
        var d = D();
        if (!ev.to || !d || !idle(ev.to)) return;
        d.request(ev.to, { kind: 'review', feature: 'teamwork', priority: 45, moves: true, forWork: false, label: life.t('holdReview'), maxMs: WALK_MAX_MS + CHECK_MS,
            data: { job: ev.job, until: 0 },
            start: function (ctl) {
                var a = ctl.agent(), o = agentOf(ev.agent), spot = o && beside(ev.agent, a.x < o.x ? -1 : 1);
                if (!spot) { ctl.done('nowhere'); return; }
                ctl.walk(spot.x, spot.y, function (res) {
                    if (!ctl.active()) return;
                    if (!res || !res.ok) { ctl.done('blocked'); return; }
                    var o2 = agentOf(ev.agent), me = ctl.agent();
                    if (o2 && me) ctl.face(o2.x >= me.x ? 1 : -1);
                    ctl.pose('clipboard');
                    ctl.data.until = now() + CHECK_MS;
                });
            },
            update: function (ctl) { if (!reviews[ev.job] || (ctl.data.until && now() >= ctl.data.until)) ctl.done('checked'); } });
    }

    // ---- a huddle ----
    function members(e) { return (e.agents || []).filter(agentOf); }
    function ringOf(e) {
        var v = null;
        view().rings.forEach(function (r) { if (r.job === e.job) v = r; });
        return v;
    }
    function gather(e) {
        var d = D(), ring = ringOf(e), keys = members(e);
        if (!d || !ring) return;
        keys.forEach(function (key, i) {
            if (!idle(key)) return;
            var a = i / keys.length * Math.PI * 2 - Math.PI / 2, x = Math.round(ring.x + Math.cos(a) * (ring.r - 3)), y = Math.round(ring.y + Math.sin(a) * (ring.r - 3));
            d.request(key, { kind: 'huddle', feature: 'teamwork', priority: 45, moves: true, forWork: false, label: life.t('holdHuddle'), maxMs: WALK_MAX_MS + HUDDLE_STAY_MS,
                data: { until: 0 },
                start: function (ctl) {
                    ctl.walk(x, y, function (res) {
                        if (!ctl.active()) return;
                        if (!res || !res.ok) { ctl.done('blocked'); return; }
                        ctl.face(ring.x >= x ? 1 : -1);
                        if (i === 0) ctl.pose('clipboard');
                        ctl.data.until = now() + HUDDLE_STAY_MS;
                    });
                },
                update: function (ctl) { if (!huddles[e.job] || (ctl.data.until && now() >= ctl.data.until)) ctl.done('over'); } });
        });
    }
    function endHuddle(job) { if (huddles[job]) { delete huddles[job]; changed(); } }

    // ================= a replay =================
    // What stood after this step, from the job as it was then and the step itself: the same however the step was reached.
    function stage(d) {
        var s = d.after, ev = d.event || {}, type = ev.type || '', things = [], link = null;
        var e = function (more) { return Object.assign({ job: d.job, number: d.number || 0, branch: s.branch || '', agent: s.owner || '' }, more); };
        var put = function (slot, key, kind, what, look) { if (key) things.push({ slot: slot, key: key, kind: kind, e: what, look: look || null }); };
        var folder = function (key, state, more) { var f = e(Object.assign({ state: state }, more)); put('work', key, 'folder', f, folderLook(f)); };
        if (type === 'work.handoff' && ev.to) folder(ev.to, 'fresh');             // (offered: it lies with the one who is asked)
        else if (s.state === 'requested') folder(s.owner, 'fresh');
        else if (s.state === 'declined') folder(s.owner || ev.agent, 'no');
        else if (s.state === 'review') { var to = s.reviewer || ''; put('work', to || s.owner, 'review', e({ to: to }), { tint: tintOf(s.branch) }); }
        else if (s.state === 'done') put('work', s.owner, 'tray', e(), { tint: tintOf(s.branch), n: 1 });
        else if (s.state && s.state !== 'failed' && s.state !== 'cancelled') folder(s.owner, type === 'work.question' && ev.agent === s.owner ? 'ask' : 'ok');
        if (s.state === 'waiting') { link = e({ on: s.waiting && s.waiting.on || '', onKind: s.waiting && s.waiting.kind || '' }); put('mark', s.owner, 'wait', link); }
        if (s.state === 'blocked') put('mark', s.owner, 'cone', e());
        if (type === 'work.question') put('mark', ev.agent, 'ask', e({ state: 'ask', agent: ev.agent }));
        if (type === 'work.decline' && ev.agent && ev.agent !== s.owner && s.state !== 'declined') folder(ev.agent, 'no');
        if (type === 'work.done' && ev.to && ev.to !== s.owner) folder(ev.to, 'done', { from: ev.agent });
        return { things: things, link: link };
    }
    function stepText(d) {
        var s = d.after, ev = d.event || {}, e = { number: d.number, agent: ev.agent || s.owner, on: ev.on, onKind: ev.onKind };
        var say = function (key, who) { return life.t(key, { name: nameOf(who), other: nameOf(s.owner), job: jobText(e) }); };
        switch (ev.type) {
            case 'work.request': case 'work.handoff': if (ev.to) return say('jobFolderNew', ev.to); break;
            case 'work.accept': return say('jobFolderOk', ev.agent);
            case 'work.decline': return say('jobFolderNo', ev.agent);
            case 'work.question': return say('jobFolderAsk', ev.agent);
        }
        if (s.state === 'waiting') return waitText({ number: d.number, agent: s.owner, on: s.waiting && s.waiting.on, onKind: s.waiting && s.waiting.kind });
        if (s.state === 'review') return s.reviewer ? say('jobReview', s.reviewer) : say('jobReviewHuman', s.owner);
        var key = { requested: 'jobFolderNew', declined: 'jobFolderNo', done: 'jobDone', blocked: 'jobBlocked', accepted: 'jobWorking', working: 'jobWorking' }[s.state];
        if (key && s.owner) return say(key, s.owner);
        return s.state === 'failed' ? say('jobFailed') : s.state === 'cancelled' ? say('jobCancelled') : jobText(e);
    }
    function peopleOf(ev) { return [ev.agent, ev.to, ev.onKind === 'agent' ? ev.on : ''].concat(ev.agents || []).filter(Boolean); }
    // Live news for the job or for somebody who takes part in what is replayed.
    function meets(ev) { return ev.type !== 'branch.health' && (ev.job === play.job || peopleOf(ev).some(function (k) { return play.people[k]; })); }
    function dropAir() {
        if (!play || !play.air) return;
        var id = play.air;
        play.air = null;
        H().planes().forEach(function (p) { if (p.job && p.job.replay === id) { p.onCatch = null; p.caught = true; p.catchTimer = 0; } });   // (gone with the next step of the office)
    }
    function endReplay() {
        if (!play) return;
        dropAir();
        play = null;                                         // (a pose of it ends by itself: replayPose)
        changed();
    }
    // Somebody sits quietly and has nothing real to do: a gesture, for as long as this step is shown.
    function replayPose(key, name) {
        var a = agentOf(key), d = D(), mine = play;
        if (!on() || !a || !d || still() || hidden() || d.current(key) || !a.isSitting || a.idleAction || a.meetingId || a._gatheringId) return;
        if (/^(working|finishing|offline)$/.test(String(a._statusState || a.state || 'idle'))) return;
        d.request(key, { kind: 'replay', feature: 'teamwork', priority: 5, moves: false, label: life.t('holdReplay'), maxMs: REPLAY.poseMs + 1500, staleMs: 200,
            start: function (ctl) { ctl.pose(name); },
            update: function (ctl) { if (play !== mine || ctl.elapsed() >= REPLAY.poseMs) ctl.done('replay'); } });
    }
    // One step acted out: the folder flies, the stamp comes down, the people make a gesture. Then everything stands as 'stage' says.
    function act(ev, t) {
        var type = ev.type, find = function (key) { return play.things.filter(function (o) { return o.key === key && o.kind === 'folder'; })[0]; };
        if ((type === 'work.request' || type === 'work.handoff' || type === 'work.done') && ev.agent && ev.to) {
            var o = find(ev.to), id = {}, mine = play;
            if (o && H().plane && H().plane(ev.agent, ev.to, 'folder', { pace: REPLAY.pace, job: { id: play.job, number: o.e.number, look: Object.assign({}, o.look), folder: o.e, to: ev.to, replay: id, by: t + REPLAY.flyMs },
                onCatch: function () { if (play === mine && mine.air === id) { mine.air = null; o.flying = false; o.at = now(); changed(); } } })) { play.air = id; o.flying = true; }
            replayPose(ev.agent, 'give');
        } else if (type === 'work.accept' || type === 'work.decline') {
            var f = find(ev.agent);
            if (f) { f.sealAt = t; busyUntil = t + SEAL_MS + 100; }
            replayPose(ev.agent, type === 'work.accept' ? 'take' : 'give');
        } else if (type === 'work.question') replayPose(ev.agent, 'headscratch');
        else if (type === 'work.review') replayPose(ev.to, 'clipboard');
    }
    function onReplay(e) {
        var d = e && e.detail, t = now();
        if (!d || !d.job) return;
        if (d.phase === 'stop') { held = ''; endReplay(); return; }
        if (d.practice) return;                              // (the practice company never shows in the office: contract 9)
        if (!gate.open && (d.phase === 'start' || t - gate.askedAt > ASK_AGAIN_MS)) ask(true);
        if (d.phase === 'start') { held = ''; endReplay(); return; }
        if (d.phase !== 'step' || !d.after || (held === d.job && !d.jump)) return;
        held = '';
        var people = play && play.job === d.job ? play.people : {};
        dropAir();
        var s = stage(d), ev = d.event || null, last = d.index >= d.total - 1;
        [d.after.owner, d.after.reviewer].concat(ev ? peopleOf(ev) : [], s.link && s.link.onKind === 'agent' ? [s.link.on] : []).forEach(function (k) { if (k) people[k] = true; });
        play = { job: d.job, people: people, things: s.things, link: s.link, air: null, until: t + (last ? REPLAY.endMs : REPLAY.idleMs),
            text: life.t('jobReplayStep', { n: d.index + 1, total: d.total, text: stepText(d) }),
            actor: [ev && ev.agent, ev && ev.to, d.after.reviewer, d.after.owner].filter(agentOf)[0] || '' };
        if (!d.jump && ev && on() && !still() && !hidden()) { play.things.forEach(function (o) { o.at = t; }); act(ev, t); }
        changed();
    }
    if (root.addEventListener) root.addEventListener('vo:org-replay', onReplay);

    // ---- the snapshot ----
    function table(list) {
        var out = {};
        (Array.isArray(list) ? list : []).forEach(function (e) { if (e && e.job) out[e.job] = e; });
        return out;
    }
    function syncState(snap) {
        var open = (snap && snap.open) || {};
        waits = table(open.waits); blocked = table(open.blocked); reviews = table(open.reviews); huddles = table(open.huddles);
        health = {};
        Object.keys(open.health || {}).forEach(function (id) { health[id] = open.health[id]; });
        changed();
        ask();
    }
    // Events older than 30 s are not replayed to a page (life.js), so after a gap in the stream what stands is read again.
    function readAgain() {
        if (typeof fetch !== 'function') return;
        fetch('/api/office-life/state', { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (res) {
            return res.ok ? res.json() : null;
        }).then(function (data) { if (data && data.ok === true) syncState(data); }).catch(function (e) {
            if (root.console) root.console.warn('Office life: teamwork could not read the state again', e);
        });
    }
    if (root.addEventListener) root.addEventListener('vo:life-live', function (e) {
        var live = !!(e.detail && e.detail.live), t = now();
        if (!live && wasLive) gapSince = t;
        else if (live && !wasLive && gapSince && t - gapSince > GAP_MS) readAgain();
        if (live) gapSince = 0;
        wasLive = live;
    });

    // ================= what is where =================
    // Everything standing, worked out into places. Runs when an event, the roster or the layout changed.
    function view() {
        if (!stale) return V;
        stale = false;
        var h = H();
        V.desks = []; V.byAgent = Object.create(null); V.links = []; V.rings = []; V.plates = []; V.areas = [];
        V.version++;
        nextEnd = 0;
        turnSeen = turnNow();
        if (!h || !on()) { any = false; return V; }
        register();
        var work = {}, mark = {};
        var add = function (into, key, e) { if (agentOf(key)) (into[key] || (into[key] = [])).push(e); };
        var ends = function (t) { if (t && (!nextEnd || t < nextEnd)) nextEnd = t; };
        // a replayed job stands as it was then, not as it is: its live things wait behind it
        var then = play ? play.job : '', live = function (e) { return e.job !== then; }, waiting = values(waits).filter(live).reverse();
        if (play) {
            play.things.forEach(function (o) { if (!o.flying) add(o.slot === 'work' ? work : mark, o.key, { kind: o.kind, e: o.e, look: o.look ? Object.assign({}, o.look) : null, at: o.at || 0, sealAt: o.sealAt || 0, replay: true }); });
            ends(play.until);
        }
        values(reviews).filter(live).reverse().forEach(function (e) { add(work, e.to || e.agent, { kind: 'review', e: e, look: { tint: tintOf(e.branch) } }); });
        values(blocked).filter(live).reverse().forEach(function (e) { add(mark, e.agent, { kind: 'cone', e: e }); });
        Object.keys(folders).forEach(function (key) {
            folders[key].forEach(function (f) {
                if (!live(f)) { ends(f.backAt || f.until); return; }
                add(work, key, { kind: 'folder', e: f, look: folderLook(f), at: f.at, sealAt: f.sealAt, until: f.until });
                if (f.state === 'ask') add(mark, key, { kind: 'ask', e: f, at: f.at });
                ends(f.backAt || f.until);
            });
        });
        Object.keys(trays).forEach(function (key) {
            var tr = trays[key], jobs = tr.jobs.filter(live);
            if (jobs.length) add(work, key, { kind: 'tray', e: jobs[0], more: jobs.length - 1, look: { tint: tintOf(jobs[0].branch), n: Math.min(3, jobs.length) }, at: tr.at, until: tr.until });
            ends(tr.until);
        });
        waiting.forEach(function (e) { add(mark, e.agent, { kind: 'wait', e: e }); });
        Object.keys(work).concat(Object.keys(mark).filter(function (k) { return !work[k]; })).forEach(function (key) {
            var p = h.deskPlaces(key, sideOf(key));
            if (!p) return;
            var top = function (list, at) {
                if (!list) return null;
                var o = list[0];
                o.key = key; o.x = at.x; o.y = at.y; o.z = at.z; o.top = p.top; o.item = p.item; o.others = o.replay ? 0 : list.length - 1 + (o.more || 0);
                return o;
            };
            var v = { key: key, work: top(work[key], p.work), mark: top(mark[key], p.mark) };
            V.desks.push(v);
            V.byAgent[key] = v;
        });
        if (play && play.link) addLink(play.link, REPLAY.tint);
        waiting.forEach(function (e) { addLink(e, '#ffca28'); });
        values(huddles).filter(live).slice(-RINGS_MAX).forEach(function (e) { addRing(h, e); });
        addHealth(h);
        any = !!(V.desks.length || V.links.length || V.rings.length || V.plates.length || V.areas.length);
        return V;
    }
    // Where a string of beads ends: over the coworker's place, on the branch's board, else its sign.
    function target(e) {
        var h = H();
        if (e.onKind === 'branch') {
            var is = function (f) { return f.branchId === e.on; }, b = h.furniture('branchBoard').filter(is)[0], s = h.furniture('branchSign').filter(is)[0];
            if (b) return { x: b.x + (b.rotation === 90 || b.rotation === 180 ? -30 : 30), y: b.y + 40, z: 54 };
            return s ? { x: s.x, y: 92, z: 92 - s.y + 12 } : null;
        }
        var p = e.on && agentOf(e.on) ? h.deskPlaces(e.on, sideOf(e.on)) : null;
        return p ? { x: p.mark.x, y: p.mark.y, z: p.mark.z + (values(waits).concat(values(blocked)).some(function (w) { return w.agent === e.on; }) ? 24 : 8) } : null;
    }
    // The side of the desk the marks hang on: right, or in a turned 3D view the one nearer to the viewer (the other is
    // behind the sitter's head).
    function sideOf(key) {
        var S = root.VOStack, a, l;
        if (!solid() || !S.viewY || !(a = agentOf(key)) || !(l = H().deskPlaces(key, -1))) return 1;
        var r = H().deskPlaces(key, 1), yaw = S.state && !S.state.plan ? S.state.yawTo : 0, s = Math.sin(yaw), c = Math.cos(yaw);
        return l.mark.x * s + l.mark.y * c > r.mark.x * s + r.mark.y * c + 1 ? -1 : 1;
    }
    function turnNow() { var S = root.VOStack; return solid() && S.state ? (S.state.plan ? 0 : S.state.yawTo) + (S.state.plan ? 10 : 20) : 0; }
    function addLink(e, tint) {
        if (V.links.length >= LINKS_MAX) return;
        var p = H().deskPlaces(e.agent, sideOf(e.agent)), q = target(e);
        if (!p || !q || V.links.some(function (l) { return l.from === e.agent && l.to === e.on; })) return;
        var a = p.mark, len = Math.hypot(q.x - a.x, q.y - a.y), n = Math.max(4, Math.min(BEADS_MAX, Math.round(len / BEAD_GAP)));
        var rise = Math.min(60, 14 + len * 0.09), z0 = a.z + 10;
        var l = { from: e.agent, to: e.on, e: e, n: n, x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n), look: { tint: tint },
            end: q, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        for (var i = 0; i < n; i++) {
            var t = (i + 0.5) / n;
            l.x[i] = a.x + (q.x - a.x) * t; l.y[i] = a.y + (q.y - a.y) * t; l.z[i] = z0 + (q.z - z0) * t + rise * 4 * t * (1 - t);
            l.x0 = Math.min(l.x0, l.x[i]); l.x1 = Math.max(l.x1, l.x[i]); l.y0 = Math.min(l.y0, l.y[i] - l.z[i]); l.y1 = Math.max(l.y1, l.y[i] - l.z[i]);
        }
        V.links.push(l);
    }
    function addRing(h, e) {
        var keys = members(e);
        if (keys.length < 2) return;
        var x = 0, y = 0;
        keys.forEach(function (k) { var a = agentOf(k), d = a.desk || a._autoDesk || a; x += d.x / keys.length; y += d.y / keys.length; });
        var s = h.circleSpot(x, y, keys.length, V.rings);
        if (s) V.rings.push({ job: e.job, e: e, x: s.x, y: s.y, r: s.r, keys: keys, look: { tint: tintOf(e.branch) } });
    }
    function addHealth(h) {
        var signs = h.furniture('branchSign'), byBranch = Object.create(null);
        h.agents().forEach(function (a) { var d = a.desk || a._autoDesk; if (a.branch && d && !a._lifeExtra) (byBranch[a.branch] || (byBranch[a.branch] = [])).push(d); });
        h.branches().forEach(function (id) {
            var e = health[id];
            if (!e || !HEALTH_TEXT[e.level]) return;
            var sign = signs.filter(function (s) { return s.branchId === id; })[0];
            if (sign) { var r = h.signRect(sign); V.plates.push({ branch: id, level: e.level, look: { level: e.level }, item: sign, x: r.x - 9, y: sign.y, dx: r.x - 9 - sign.x, r: r }); }
            if (e.level !== 'calm' && byBranch[id]) V.areas.push({ branch: id, level: e.level, spots: byBranch[id], sign: !!sign });
        });
    }

    // ================= the floor glow =================
    // One picture of the whole floor at half size, made when health, the desks or the look changed: 'pixel' (Classic,
    // Retro: ordered dots) or 'soft' (3D High). Every level has its own pattern, so it never says it by colour alone:
    // busy = dots, stuck = slanted stripes, needs = rings.
    var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    function pattern(level, x, y, rho) {
        if (level === 'stuck') return (x + y) % 7 < 3;
        if (level === 'needs') return Math.floor(rho * 7) % 2 === 0;
        return true;
    }
    function groundPicture(look) {
        var v = view(), h = H();
        if (!v.areas.length || !h || typeof document === 'undefined') { ground.canvas = null; ground.key = ''; ground.seen = -1; return null; }
        var ver = h.layoutVersion();
        if (ground.seen === v.version && ground.look === look && ground.layout === ver) return ground.canvas;   // nothing changed since
        ground.seen = v.version; ground.look = look; ground.layout = ver;
        var w = h.view(), key = look + '|' + w.worldW + 'x' + w.worldH + '|' + v.areas.map(function (a) { return a.level + a.sign + ':' + a.spots.map(function (s) { return Math.round(s.x) + ',' + Math.round(s.y); }).join(';'); }).join('|');
        if (ground.key === key) return ground.canvas;
        var K = GLOW.cell, c = document.createElement('canvas'), W2 = c.width = Math.max(1, Math.ceil(w.worldW / K)), H2 = c.height = Math.max(1, Math.ceil(w.worldH / K));
        var g = c.getContext('2d');
        if (!g) return null;
        var img = g.createImageData(W2, H2), px = img.data, rx = GLOW.rx / K, ry = GLOW.ry / K;
        v.areas.forEach(function (a) {
            // one shape for the whole area: how far a point is from the nearest desk of the branch, desks running together
            var n = parseInt(root.ORG_HEALTH[a.level].color.slice(1), 16), x0 = W2, y0 = H2, x1 = 0, y1 = 0;
            a.spots.forEach(function (s) {
                x0 = Math.min(x0, s.x / K - rx); x1 = Math.max(x1, s.x / K + rx); y0 = Math.min(y0, (s.y + 4) / K - ry); y1 = Math.max(y1, (s.y + 4) / K + ry);
            });
            x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(W2 - 1, Math.ceil(x1)); y1 = Math.min(H2 - 1, Math.ceil(y1));
            var bw = x1 - x0 + 1, far = new Float32Array(Math.max(0, bw * (y1 - y0 + 1)));
            a.spots.forEach(function (s) {
                var cx = s.x / K, cy = (s.y + 4) / K;
                for (var y = Math.max(y0, Math.ceil(cy - ry)); y <= Math.min(y1, cy + ry); y++) for (var x = Math.max(x0, Math.ceil(cx - rx)); x <= Math.min(x1, cx + rx); x++) {
                    var q = 1 - (x - cx) * (x - cx) / (rx * rx) - (y - cy) * (y - cy) / (ry * ry), i = (y - y0) * bw + x - x0;
                    if (q > 0) far[i] += q * q;
                }
            });
            for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) {
                var f = far[(y - y0) * bw + x - x0];
                if (f <= 0) continue;
                var k = Math.min(1, Math.sqrt(f) * 1.15), o = (y * W2 + x) * 4, al;
                if (look === 'pixel') al = pattern(a.level, x, y, 1 - k) && BAYER[(x & 3) + (y & 3) * 4] / 16 < k * 0.62 ? 255 : 0;
                else al = Math.round(255 * k * k * (3 - 2 * k) * (pattern(a.level, x, y, 1 - k) ? 1 : 0.5));
                if (al <= px[o + 3]) continue;               // where two branches meet, the stronger one counts
                px[o] = n >> 16; px[o + 1] = (n >> 8) & 255; px[o + 2] = n & 255; px[o + 3] = al;
            }
        });
        g.putImageData(img, 0, 0);
        ground.canvas = c; ground.key = key; ground.version++;
        return c;
    }
    // On the floor art, under walls and furniture: game.js (the static layer) and stack-overlay.js (the 3D floor).
    function drawGround(ctx, look) {
        if (!on() || editing()) return;
        var c = groundPicture(look || 'pixel');
        if (!c) return;
        ctx.save();
        ctx.globalAlpha *= look === 'soft' ? GLOW.soft : GLOW.pixel;
        ctx.imageSmoothingEnabled = look === 'soft';
        ctx.drawImage(c, 0, 0, c.width * GLOW.cell, c.height * GLOW.cell);
        ctx.restore();
        view().areas.forEach(function (a) {
            if (a.sign) return;                              // (its sign carries the mark)
            var x = 0, y = 0;
            a.spots.forEach(function (s) { x += s.x / a.spots.length; y += s.y / a.spots.length; });
            SP().draw(ctx, 'jobPlate', x, y + 44, { level: a.level, scale: 2 });
        });
    }

    // ================= drawing (Classic 2D) =================
    var SPRITE = { folder: 'jobFolder', review: 'jobReview', tray: 'jobTray', cone: 'jobCone', ask: 'jobAsk', wait: 'jobWait' };
    var LIES = { folder: 1, review: 1 };   // lies on the desk (its middle on the spot); the others stand on it
    var HANGS = { cone: 1, ask: 1, wait: 1 };   // in the air beside the screen
    var drawOpts = {};
    // A mark in the air moves up and down a little (world px), each at its own moment.
    function bob(o, t) { return still() ? 0 : Math.sin(t / 700 + o.x * 0.7) * 1.5; }
    function fade(o, t) { return Math.min(1, o.at ? Math.max(0.05, (t - o.at) / FADE_MS) : 1, o.until ? Math.max(0, (o.until - t) / FADE_MS) : 1); }
    function drawThing(ctx, o, t) {
        var sp = SP(), size = sp.size(SPRITE[o.kind]);
        var look = o.look || (o.look = {});
        look.alpha = still() ? 1 : fade(o, t);
        if (o.top != null && HANGS[o.kind]) { ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.fillRect(Math.round(o.x) - 4, Math.round(o.y - o.top) - 1, 8, 2); }
        sp.draw(ctx, SPRITE[o.kind], o.x, LIES[o.kind] ? o.y - o.z : Math.round(o.y - o.z - (HANGS[o.kind] ? bob(o, t) : 0)) + (HANGS[o.kind] ? 0 : 3) - size.h / 2, look);
        if (o.replay) badge(ctx, o.x + 8, o.y - o.z - (HANGS[o.kind] ? size.h - 2 : 9));
        var s = stampLift(o, t);
        if (s >= 0) { drawOpts.alpha = 1; sp.draw(ctx, 'jobStamp', o.x + 3, o.y - o.z - 5 - s, drawOpts); }
    }
    // How high the rubber stamp is over the folder now (world px), -1 when there is none.
    function stampLift(o, t) {
        if (!o.sealAt || o.kind !== 'folder' || still()) return -1;
        var k = (t - o.sealAt) / SEAL_MS;
        return k < 0 || k > 1 ? -1 : Math.abs(k - 0.4) < 0.1 ? 0 : k < 0.4 ? (0.3 - k) / 0.3 * 14 : (k - 0.5) / 0.5 * 14;
    }
    function drawDesk(ctx, owners) {
        if (stale) view();
        if (!any || !owners || !V.desks.length || solid() || editing()) return;
        var t = now();
        for (var i = 0; i < owners.length; i++) {
            var v = V.byAgent[owners[i].statusKey || owners[i].id];
            if (!v) continue;
            if (v.work) drawThing(ctx, v.work, t);
            if (v.mark) drawThing(ctx, v.mark, t);
        }
    }
    function drawFloor(ctx) {
        if (stale) view();
        if (!any || !V.rings.length || solid() || editing() || !on()) return;
        H().viewRect(viewBox);
        for (var i = 0; i < V.rings.length; i++) {
            var r = V.rings[i], pad = r.r + 4;
            if (r.x + pad < viewBox.x0 || r.x - pad > viewBox.x1 || r.y + pad < viewBox.y0 || r.y - pad > viewBox.y1) continue;
            SP().draw(ctx, r.sprite || (r.sprite = ringSprite(r.r)), r.x, r.y, r.look);
        }
    }
    // The bead the running light is on now, -1 when nothing may move.
    function pulseAt(l, t) { return still() ? -1 : Math.floor((t % PULSE_MS) / PULSE_MS * (l.n + 3)); }
    function drawLinks(ctx) {
        if (stale) view();
        if (!any || !V.links.length || solid() || editing()) return;
        H().viewRect(viewBox);
        var sp = SP(), t = now();
        for (var i = 0; i < V.links.length; i++) {
            var l = V.links[i];
            if (l.x1 < viewBox.x0 - 6 || l.x0 > viewBox.x1 + 6 || l.y1 < viewBox.y0 - 6 || l.y0 > viewBox.y1 + 6) continue;
            var p = pulseAt(l, t), lit = hit && hit.link === l, k;
            ctx.strokeStyle = lit ? 'rgba(255,213,79,0.95)' : 'rgba(120,90,10,0.45)'; ctx.lineWidth = lit ? 2 : 1;
            ctx.beginPath(); ctx.moveTo(l.x[0], l.y[0] - l.z[0]);
            for (k = 1; k < l.n; k++) ctx.lineTo(l.x[k], l.y[k] - l.z[k]);
            ctx.stroke();
            for (k = 0; k < l.n; k++) {
                l.look.scale = k === p ? 1.4 : 1;
                l.look.alpha = lit || k === p ? 1 : 0.8;
                sp.draw(ctx, 'jobBead', l.x[k], l.y[k] - l.z[k], l.look);
            }
            l.look.scale = 1; l.look.alpha = 1;
            sp.draw(ctx, 'jobArrow', l.end.x, l.end.y - l.end.z - 4, l.look);
        }
    }
    function drawFlight(ctx, p) {
        if (p.caught || solid()) return;                    // (in 3D the folder is a model in the scene)
        var sp = SP(), y = Math.min(p.startY, p.endY) + 60;
        register();
        ctx.fillStyle = 'rgba(0,0,0,0.10)'; ctx.fillRect(Math.round(p.x) - 7, y, 14, 3);
        sp.draw(ctx, 'jobFolder', p.x, p.y + Math.sin(p.wobble) * 1.5, p.job.look);
        if (p.job.replay) badge(ctx, p.x + 8, p.y - 9);
    }
    function drawPlates(ctx) {
        if (solid() || editing()) return;
        view().plates.forEach(function (p) { SP().draw(ctx, 'jobPlate', p.x, p.y, p.look); });
    }

    // ================= pointing at things =================
    // The canvas point of a world point at height z, in every look and at every turn.
    function at(x, y, z) { var S = root.VOStack; return solid() ? S.project(x, y, z) : H().worldToCanvas(x, y - z); }
    function box(x, y, z, w, hh) { var c = at(x, y, z), s = H().scale(); return { x: c.x - w * s / 2, y: c.y - hh * s / 2, w: w * s, h: hh * s }; }
    function inside(r, x, y, min) {
        var gx = Math.max(0, (min - r.w) / 2), gy = Math.max(0, (min - r.h) / 2);
        return x >= r.x - gx && x <= r.x + r.w + gx && y >= r.y - gy && y <= r.y + r.h + gy;
    }
    function thingBox(o) { return LIES[o.kind] ? box(o.x, o.y, o.z + 1, 16, 13) : box(o.x, o.y, o.z + (HANGS[o.kind] ? 8 : 6), 14, 16); }
    function find(x, y, min) {
        var i, k, v = V;
        for (i = 0; i < v.desks.length; i++) {
            var d = v.desks[i];
            if (d.mark && inside(thingBox(d.mark), x, y, min)) return { thing: d.mark };
            if (d.work && inside(thingBox(d.work), x, y, min)) return { thing: d.work };
        }
        var planes = H().planes();
        for (i = 0; i < planes.length; i++) {
            var p = planes[i];
            if (!p.job || p.caught) continue;
            var lift = 30 + 60 * Math.sin(p.progress * Math.PI), fy = p.startY + 30 + (p.endY - p.startY) * p.progress;
            if (inside(box(p.x, fy, lift, 16, 13), x, y, Math.max(min, 20))) return { flight: p };
        }
        for (i = 0; i < v.rings.length; i++) if (inside(box(v.rings[i].x, v.rings[i].y, 0, 16, 16), x, y, min)) return { ring: v.rings[i] };
        for (i = 0; i < v.plates.length; i++) if (inside(plateBox(v.plates[i]), x, y, min)) return { plate: v.plates[i] };
        for (i = 0; i < v.links.length; i++) for (k = 0; k < v.links[i].n; k++) {
            if (inside(box(v.links[i].x[k], v.links[i].y[k], v.links[i].z[k], 6, 6), x, y, Math.max(10, min / 2))) return { link: v.links[i] };
        }
        return null;
    }
    // A plate and its sign: on the wall, at the sign's place in the look on screen.
    function plateBox(p) {
        var S = root.VOStack, s = H().scale(), c;
        if (solid() && S.placeOf) { var q = S.placeOf(p.item); c = S.project(q.x, q.y, q.z); }
        else c = H().worldToCanvas(p.item.x, p.item.y);
        return { x: c.x - (p.r.w / 2 + 18) * s, y: c.y - 9 * s, w: (p.r.w + 18) * s, h: 18 * s };
    }
    function hitTest(x, y, touch) {
        var h = H();
        view();
        if (!any || !h || editing() || !on()) return null;
        // squarely on it, then a person's body, then a finger (44 px) or a small mouse margin round it
        var o = find(x, y, 0);
        if (o || (h.agentAt && h.agentAt(x, y))) return o;
        return find(x, y, touch ? 44 : 20);
    }
    function labelOf(o) {
        var text = '', th = o.thing, e;
        if (th) {
            e = th.e;
            var name = nameOf(th.key);
            if (th.kind === 'folder' || th.kind === 'ask') text = life.t(FOLDER_TEXT[e.state] || 'jobFolderNew', { name: name, job: jobText(e) });
            else if (th.kind === 'review') text = life.t(e.to ? 'jobReview' : 'jobReviewHuman', { name: e.to ? nameOf(e.to) : nameOf(e.agent), other: nameOf(e.agent), job: jobText(e) });
            else if (th.kind === 'tray') text = life.t('jobDone', { name: name, job: jobText(e) });
            else if (th.kind === 'cone') text = life.t('jobBlocked', { name: name, job: jobText(e) });
            else text = waitText(e);
            text = text.charAt(0).toUpperCase() + text.slice(1);
            if (th.replay) return life.t('jobReplay', { text: text });
            return th.others > 0 ? life.t('jobMore', { text: text, n: th.others }) : text;
        }
        if (o.link) return waitText(o.link.e);
        if (o.ring) return life.t('jobHuddle', { job: jobText(o.ring.e), names: o.ring.keys.map(nameOf).join(', ') });
        if (o.flight) { e = o.flight.job; return life.t(FOLDER_TEXT[e.folder.state], { name: nameOf(e.folder.state === 'no' ? e.folder.from : e.to), job: jobText(e) }); }
        if (o.plate) return branchText(o.plate.branch);
        if (o.board) return branchText(o.board.branchId);
        return '';
    }
    function waitText(e) {
        var b = e.onKind === 'branch' && branchOf(e.on), other = e.onKind === 'branch' ? (b ? b.name : '') : e.on ? nameOf(e.on) : '';
        var key = (e.onKind === 'agent' || e.onKind === 'branch') && !other ? 'jobWaitOther' : WAIT_TEXT[e.onKind] || 'jobWaitOther';
        return life.t(key, { name: nameOf(e.agent), other: other, job: jobText(e) });
    }
    function branchText(id) {
        var b = branchOf(id), e = health[id], parts = [];
        if (!b) return '';
        if (e && HEALTH_TEXT[e.level]) parts.push(life.t(HEALTH_TEXT[e.level]));
        if (e) [['open', 'boardOpen'], ['waiting', 'boardWaiting'], ['blocked', 'boardBlocked'], ['needs', 'boardNeeds'], ['done', 'boardDone']].forEach(function (c) { if (e[c[0]] != null && (e[c[0]] > 0 || c[0] === 'open')) parts.push(life.t(c[1], { n: e[c[0]] })); });
        return life.t('boardLine', { name: b.name, parts: parts.length ? parts.join(' · ') : life.t('boardNothing') });
    }
    function anchorOf(o) {
        if (o.thing) return at(o.thing.x, o.thing.y, o.thing.z + 18);
        if (o.link) { var m = o.link.n >> 1; return at(o.link.x[m], o.link.y[m], o.link.z[m] + 6); }
        if (o.ring) return at(o.ring.x, o.ring.y - 12, 0);
        if (o.flight) return at(o.flight.x, o.flight.startY + 30 + (o.flight.endY - o.flight.startY) * o.flight.progress, 40 + 60 * Math.sin(o.flight.progress * Math.PI));
        if (o.plate) { var r = plateBox(o.plate); return { x: r.x + r.w / 2, y: r.y + r.h + 4, below: true }; }
        var b = o.board, turned = b.rotation === 90 || b.rotation === 180 ? -30 : 30;
        return solid() ? root.VOStack.project(b.x + (b.rotation === 90 || b.rotation === 270 ? 0 : turned), b.y + 44, 52) : H().worldToCanvas(b.x + (b.rotation === 90 || b.rotation === 270 ? 0 : turned), b.y - 4);
    }
    // The same thing now: under a resting pointer it may be gone after an event, or worked out again (a new object).
    function stands(o) {
        if (o.flight) return !o.flight.caught && H().planes().indexOf(o.flight) >= 0 ? o : null;
        if (o.board) return H().furniture('branchBoard').indexOf(o.board) >= 0 ? o : null;
        var v = view(), th = o.thing, d = th && v.byAgent[th.key], i;
        if (th) {
            if (d && (d.work === th || d.mark === th)) return o;
            var same = function (q) { return q && q.kind === th.kind && q.e.job === th.e.job; };
            return !d ? null : same(d.work) ? { thing: d.work } : same(d.mark) ? { thing: d.mark } : null;
        }
        for (i = 0; o.link && i < v.links.length; i++) if (v.links[i].e.job === o.link.e.job) return v.links[i] === o.link ? o : { link: v.links[i] };
        for (i = 0; o.ring && i < v.rings.length; i++) if (v.rings[i].job === o.ring.job) return v.rings[i] === o.ring ? o : { ring: v.rings[i] };
        for (i = 0; o.plate && i < v.plates.length; i++) if (v.plates[i].branch === o.plate.branch) return v.plates[i] === o.plate ? o : { plate: v.plates[i] };
        return null;
    }
    // What the replay shows now, in words over the one who does it (at the edge when that is out of the picture).
    function drawReplay(ctx) {
        if (!play || !play.actor || editing() || !on()) return;
        var q = H().deskPlaces(play.actor, sideOf(play.actor));
        if (!q) return;
        badge(ctx, -99, -99);                                // (made the first time)
        var p = at(q.mark.x, q.mark.y, q.mark.z + 56), room = H().view ? H().view().w - 16 : 300;
        SP().label(ctx, play.text, p.x, p.y, { kind: 'neutral', icon: 'jobAgain', maxW: Math.min(room, 380) });
    }
    function drawScreen(ctx) {
        if (hit) hit = now() - hitAt > HOVER_MS || editing() || !on() ? null : stands(hit);
        if (!hit) { drawReplay(ctx); return; }
        var p = anchorOf(hit), room = H().view ? H().view().w - 16 : 300;    // (a branch's counts are the longest words)
        SP().label(ctx, labelOf(hit), p.x, p.y, { kind: 'neutral', anchor: p.below ? 'top' : 'bottom', maxW: Math.min(room, hit.board || hit.plate ? 460 : 300) });
    }

    // ---- the one way out: the organization windows (app/org) ----
    function canOpen(what) { var O = root.VOOrg; return !!(O && typeof O[what === 'branch' ? 'openBranch' : 'openJob'] === 'function'); }
    function openJob(id) { if (!id || !canOpen('job')) return false; root.VOOrg.openJob(id); return true; }
    function openBranch(id) { if (!id || !on() || !canOpen('branch')) return false; root.VOOrg.openBranch(id); return true; }
    function open(o) {
        if (o.plate) return openBranch(o.plate.branch);
        return openJob(o.thing ? o.thing.e.job : o.link ? o.link.e.job : o.ring ? o.ring.job : o.flight.job.id);
    }

    // ================= time =================
    function expire(t) {
        var gone = false;
        if (play && t >= play.until) { held = play.job; endReplay(); }     // (played to its end: the office is itself again)
        Object.keys(folders).forEach(function (key) {
            folders[key].slice().forEach(function (f) {
                if (f.backAt && t >= f.backAt) {
                    takeFolder(key, f.job); gone = true;
                    var to = f.from, g = Object.assign({}, f, { backAt: 0, until: 0, sealAt: 0, from: key });
                    if (still() || hidden()) putFolder(to, g); else fly(key, to, g);
                } else if (t >= f.until) { takeFolder(key, f.job); gone = true; }
            });
        });
        Object.keys(trays).forEach(function (key) { if (t >= trays[key].until) { delete trays[key]; gone = true; } });
        if (gone) changed();
    }
    // In Classic the boards, the plates and the glow live in the still layer: it is drawn again only when what they show
    // changed, and at most every BOARD_MS however many events come. In 3D they are models and a decal of their own, so
    // the floor's picture stays as it is.
    function refreshStill(t) {
        if (t - boardAt < BOARD_MS) return;
        var h = H(), v = view(), sig = solid() ? '3d' : '';
        if (sig) { boardSig = sig; boardAt = t; return; }
        v.areas.forEach(function (a) { sig += 'a' + a.branch + a.level; });
        v.plates.forEach(function (p) { sig += 'p' + p.branch + p.level; });
        if (on()) h.furniture('branchBoard').forEach(function (f) { var e = health[f.branchId]; if (e) sig += 'b' + f.branchId + [e.level, e.open, e.waiting, e.blocked, e.done].join(); });
        if (sig === boardSig) return;
        boardSig = sig; boardAt = t;
        if (h.invalidateStatic) h.invalidateStatic();
    }
    var healthSeen = null;
    function update(t) {
        landLate(t);
        flushFlights(t);
        if (nextEnd && t >= nextEnd) expire(t);
        if (any && t - layoutAt > LAYOUT_CHECK_MS) {
            layoutAt = t;
            var ver = H().layoutVersion();
            if (ver !== layoutSeen) { layoutSeen = ver; stale = true; }
        }
        if (any && turnNow() !== turnSeen) stale = true;
        if (stale || healthSeen !== V.version) {
            view();
            refreshStill(t);
            if (t === boardAt || t - boardAt >= BOARD_MS) healthSeen = V.version;   // (else looked at again when it may)
        }
    }
    function clear(keep) {
        var d = D();
        if (d) d.cancelFeature('teamwork', 'off');
        folders = {}; trays = {}; flights = []; hit = null; endReplay();
        if (!keep) { waits = {}; blocked = {}; reviews = {}; huddles = {}; health = {}; }
        changed();
        boardAt = 0;
    }

    var wasOn = null, lookNow = { still: false, now: 0 };
    root.VOTeamwork = {
        // game.js and the 3D files (guarded there: this file may be missing)
        drawGround: drawGround, drawFloor: drawFloor, drawFlight: drawFlight,
        branch: function (id) { return on() && health[id] ? health[id] : null; },
        openBranch: openBranch, openJob: openJob, canOpen: canOpen,
        hoverBoard: function (item) { if (item && on()) { hit = { board: item }; hitAt = now(); } else if (hit && hit.board) hit = null; },
        // What stands now, for the 3D models; null when there is nothing (or nothing may show).
        scene: function () { if (stale) view(); return any && on() && !editing() ? V : null; },
        look: function () { lookNow.still = still(); lookNow.now = now(); return lookNow; },
        fade: fade, stampLift: stampLift, pulseAt: pulseAt, bob: function (o, t) { return HANGS[o.kind] ? bob(o, t) : 0; },
        // A number that changes with the floor glow's picture, 0 when there is none.
        groundVersion: function (look) { return on() && !editing() && groundPicture(look) ? ground.version : 0; },
        carrying: function (key) { var d = D(), c = d && d.current(key); return c && c.feature === 'teamwork' && c.data.folder && !c.data.given ? c.data.folder : null; },
        folderLook: folderLook
    };
    root.VOTeamwork.feature = life.feature('teamwork', {
        order: 25,
        onState: syncState,
        onEvent: onEvent,
        onSettings: function () {
            var is = on();
            if (wasOn && !is) clear(true);
            wasOn = is;
            changed();
        },
        update: function (t) {
            if (on()) update(t);
            else if (!gate.open && !gate.asking && t - gate.askedAt > ASK_AGAIN_MS && !hidden()) ask();
        },
        drawDesk: function (ctx, owners) { if (on()) drawDesk(ctx, owners); },
        drawWorld: function (ctx) { if (on()) drawLinks(ctx); },
        drawStatic: function (ctx) { if (on()) drawPlates(ctx); },
        drawScreen: drawScreen,
        click: function (x, y, touch) { var o = hitTest(x, y, touch); return o ? open(o) : false; },
        hover: function (x, y) {
            var o = hitTest(x, y, false);
            if (o) { hit = o; hitAt = now(); } else if (hit && !hit.board) hit = null;
            return !!o && canOpen(o.plate ? 'branch' : 'job');
        },
        isBusy: function () { return now() < busyUntil; },
        // back on the page (maybe signed in elsewhere meanwhile): ask at once
        onVisibility: function (visible) { if (visible && !gate.open) ask(); },
        onRoster: changed,
        reset: function (reason) {
            if (reason === 'calm') { var d = D(); if (d) d.cancelFeature('teamwork', 'calm'); flushFlights(Infinity); if (play) { dropAir(); play.things.forEach(function (o) { o.flying = false; }); } changed(); return; }
            clear(false);
        },
        // tests and debugging
        _debug: function () {
            var v = view(), short = function (o) { return o && { kind: o.kind, job: o.e.job, state: o.e.state || '', others: o.others, replay: !!o.replay, x: o.x, y: o.y, z: o.z }; };
            return { any: any, open: gate.open, desks: v.desks.map(function (d) { return { key: d.key, work: short(d.work), mark: short(d.mark) }; }),
                links: v.links.map(function (l) { return { from: l.from, to: l.to, job: l.e.job, n: l.n }; }),
                rings: v.rings.map(function (r) { return { job: r.job, x: r.x, y: r.y, r: r.r, keys: r.keys }; }),
                plates: v.plates.map(function (p) { return { branch: p.branch, level: p.level }; }), areas: v.areas.map(function (a) { return { branch: a.branch, level: a.level, n: a.spots.length }; }),
                replay: play ? { job: play.job, text: play.text, actor: play.actor, air: !!play.air } : null,
                flights: flights.length, health: Object.assign({}, health), label: hit ? labelOf(hit) : '', version: v.version };
        },
        _canvasOf: function (key, which) { var d = view().byAgent[key], o = d && d[which || 'work']; if (!o) return null; var r = thingBox(o); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; },
        _find: function (kind, i) {
            var v = view(), o = v[kind] && v[kind][i || 0];
            if (!o) return null;
            var r = kind === 'plates' ? plateBox(o) : kind === 'rings' ? box(o.x, o.y, 0, 16, 16) : box(o.x[o.n >> 1], o.y[o.n >> 1], o.z[o.n >> 1], 5, 5);
            return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
        }
    });
})(typeof window !== 'undefined' ? window : globalThis);
