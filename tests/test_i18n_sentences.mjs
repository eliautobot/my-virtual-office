// Every text the group chats, the branch window, the chat picker, the files of a message and the company put on the screen is in
// every language pack (app/locales), with the same {values}. The texts are read from the sources: a new one is missed here
// before a person misses it. Usage: node tests/test_i18n_sentences.mjs   (LIST=1: prints what is missing as JSON)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../', import.meta.url), read = f => fs.readFileSync(new URL(f, root), 'utf8'), UI = 'app/provider-layer/client/js/ui/';
const packs = Object.fromEntries(fs.readdirSync(new URL('app/locales/', root)).map(f => [f.slice(0, -5), JSON.parse(read('app/locales/' + f))]));

/** The text literals inside the calls of these functions: not what is compared, nor the names of values. */
function called(src, names) {
  const out = new Set(), at = new RegExp('(?<![\\w.$])(?:' + names + ')\\(', 'g');
  for (let hit; (hit = at.exec(src));) {
    let i = at.lastIndex, depth = 1, braces = 0;
    while (i < src.length && depth) {
      const c = src[i];
      if (c === "'" || c === '"') {
        let j = i + 1, text = '';
        while (src[j] !== c) { if (src[j] === '\\') { text += src[j + 1] === 'n' ? '\n' : src[j + 1]; j += 2; } else text += src[j++]; }
        const before = src.slice(Math.max(0, i - 12), i);
        if (!braces && !/([=!]==?|includes\(|\[)\s*$/.test(before) && !/^\s*[=!]==/.test(src.slice(j + 1, j + 6))) out.add(text);
        i = j + 1; continue;
      }
      if (c === '(') depth++; else if (c === ')') depth--; else if (c === '{') braces++; else if (c === '}') braces--;
      i++;
    }
  }
  return out;
}
/** Fixed texts in a piece of HTML: of an element with data-i18n, and the titles, names and hints of controls. */
function inHtml(src) {
  const out = new Set();
  for (const m of src.matchAll(/data-i18n(?![-\w])[^<>]*>([^<>'"$]+)</g)) out.add(m[1].trim());
  for (const m of src.matchAll(/ (?:title|aria-label|placeholder)="([A-Z][^"<>$+]*)"/g)) out.add(m[1].replaceAll("\\'", "'"));
  return out;
}
const texts = new Map(), add = (from, list) => { for (const s of list) if (/\p{L}{2}/u.test(s) && !texts.has(s)) texts.set(s, from); };
for (const f of ['group-chat', 'group-voice', 'chat-files']) { const src = read(UI + f + '.js'); add(f, called(src, 't|tHtml|count|about')); add(f, called(src, 'act').values().filter(s => /^\p{Lu}/u.test(s))); add(f, inHtml(src)); for (const m of src.matchAll(/sendB\.(?:title = |setAttribute\('aria-label', )stop \? '([^']+)' : '([^']+)'/g)) add(f, m.slice(1)); }
{ const src = read(UI + 'chat-window.js'); add('chat-window', called(src, 'tr|trHtml|howMany')); const picker = src.slice(src.indexOf('function agentMenu('), src.indexOf('const go = (e, neww)')); add('picker', inHtml(picker)); for (const m of picker.matchAll(/search\.(?:placeholder|title) = here \? '([^']+)' : '([^']+)'|'aria-label', here \? '([^']+)' : '([^']+)'/g)) add('picker', m.slice(1).filter(Boolean)); for (const m of picker.matchAll(/empty\((?:[^']*)'([^']+)' : '([^']+)'/g)) add('picker', m.slice(1)); }
for (const f of ['chat.js', 'chat-voice.js']) add(f, called(read(UI + f), 'tr'));
add('chat-dock', called(read(UI + 'chat-dock.js'), 'i18n|count'));
add('voice-settings', called(read(UI + 'voice-settings.js'), 'tHtml').values().filter(s => s.startsWith('{') || / /.test(s)));
add('agent-hub', called(read('app/agent-hub.js'), 'say|count'));
// what the chat's small menus and notices say, and the words for how a voice conversation or a task stands
{ const plain = s => s.replace(/\\(.)/g, '$1').replace(/^(?:ℹ|\P{L})+?\s+(?=\p{L})/u, '');
  for (const f of ['chat-window', 'chat-dock', 'chat-voice', 'provider-screen', 'provider-browser', 'chat-upload', 'voice']) { const src = read(UI + f + '.js');
    for (const m of src.matchAll(/(?:toast\??\.?\(|\b(?:label|sub): |\b(?:label|sub): [^,\n']*\? '(?:[^'\\]|\\.)*' : |e\.message \|\| )'((?:[^'\\]|\\.)+)'/g)) if (/ /.test(m[1])) add(f, [plain(m[1])]); }
  const voice = read(UI + 'chat-voice.js'), dock = read(UI + 'chat-dock.js');
  for (const m of voice.slice(voice.indexOf('const STATE_WORDS'), voice.indexOf('class Conversation')).matchAll(/: '([^']+)'/g)) add('chat-voice', [m[1]]);
  for (const m of dock.slice(dock.indexOf('const RUNTIME'), dock.indexOf('const live =')).matchAll(/: '([A-Z][a-z][^']+)'/g)) add('chat-dock', [m[1]]); }
add('branch-window', called(read('app/branch-window.js'), 't|count'));
// (texts that reach t() by a name)
{ const g = read(UI + 'group-chat.js'), between = (a, b) => { const i = g.indexOf(a); assert.ok(i >= 0, 'group-chat.js has no ' + a); return g.slice(i, g.indexOf(b, i)); };
  for (const [a, b] of [["{ none: 'Takes no files'", '.filter(Boolean)'], ['const WHY = {', '};'], ['const doing = asks ?', ';'], ["{ agent_paused: '{name} is paused", '}[x.held]']]) for (const m of between(a, b).matchAll(/'((?:[^'\\]|\\.)*)'/g)) if (/ |^P/.test(m[1])) add('group-chat', [m[1].replaceAll("\\'", "'")]); }
texts.set('{n} s', 'group-chat');
add('picker', ['Branch', 'Name', 'Provider', 'Agents', 'Group chats', 'Branches', 'Your groups']);
add('desk', ['Pick a branch', 'Assign a branch to this board', 'Assign a branch to this sign', 'Branch on this board', 'Marker board', 'Cork board', 'Status screen', 'Branch Board', 'A white board on an easel, like the office whiteboard.', 'Paper cards pinned on cork in a wooden frame, like the notice board.', 'A flat screen on a foot, like the TV and the desk screens. It glows at night.', 'Open Company', 'Company settings']);
add('states', [...read('app/game.js').matchAll(/displayState = '([a-z ]+)'/g)].map(m => m[1]).concat(['working', 'idle', 'meeting', 'moving', 'offline']));
// the company's own texts; one that only puts values side by side needs no translation
const company = createRequire(import.meta.url)('../app/org/text.js');
add('company', Object.values(company).filter(s => typeof s === 'string' && /\p{L}{2}/u.test(s.replace(/\{\w+\}/g, ''))));

// one language never knows less than another (org:: or dock:: marks a word that is said differently in that place, where a language needs it)
const everything = new Set(Object.values(packs).flatMap(p => Object.keys(p)).filter(k => !/^\w+::/.test(k)));
assert.deepEqual(Object.entries(packs).map(([l, p]) => [l, [...everything].filter(k => !Object.hasOwn(p, k))]).filter(x => x[1].length), []);

const values = s => (s.match(/\{\w+\}/g) || []).sort().join();
const missing = Object.entries(packs).map(([l, p]) => [l, [...texts.keys()].filter(s => !Object.hasOwn(p, s) && !Object.hasOwn(p, 'org::' + s))]).filter(x => x[1].length);
if (process.env.LIST) { console.log(JSON.stringify([...new Set(missing.flatMap(x => x[1]))], null, 1)); process.exit(0); }
assert.deepEqual(missing.map(([l, s]) => l + ': ' + s.length + ' without a translation: ' + s.slice(0, 5).join(' | ')), []);
const other = [];
for (const [l, p] of Object.entries(packs)) for (const s of texts.keys()) { const v = p[s] ?? p['org::' + s]; if (values(v) !== values(s)) other.push(l + ': ' + s + ' -> ' + v); }
assert.deepEqual(other, [], 'a translation has the same {values}');
console.log('PASS', texts.size + ' texts in ' + Object.keys(packs).length + ' languages');
