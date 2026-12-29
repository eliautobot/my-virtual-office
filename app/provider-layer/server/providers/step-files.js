// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Which files a step (a tool call) works on, for the Agent PC (docs/AGENT-PC-ARCHITECTURE.md). Every adapter gives this the
// step's whole arguments, before anything is shortened for the chat, and puts the answer in the event's "files":
//   [{ path, op: 'read' | 'write' | 'delete', cwd?, guess? }]
// path: as the provider wrote it (absolute on its computer, or relative to cwd). guess: read out of words that need not name a
// file (a shell command, a tool nobody here knows): it is shown only once the provider says there is such a file.
export const FILES_MAX = 20;
const PATH_MAX = 4096;
const str = v => (typeof v === 'string' ? v : '');
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// the names the providers' own tools and the common tool servers give a file (compared without case, "-" and "_")
const FILE_KEYS = new Set(['path', 'filepath', 'file', 'filename', 'notebookpath', 'targetfile', 'targetpath', 'absolutepath', 'fullpath', 'outputpath', 'outputfile',
  'outpath', 'outfile', 'savepath', 'savedpath', 'artifactpath', 'imagepath', 'audiopath', 'videopath', 'documentpath', 'sourcepath', 'destinationpath', 'destination',
  'inputpath', 'inputfile', 'localpath', 'oldpath', 'newpath', 'pdf', 'image', 'uri']);
const LIST_KEYS = new Set(['paths', 'files', 'filepaths', 'images', 'pdfs', 'imagepaths', 'edits', 'changes', 'savedpaths', 'outputs', 'locations']);
const WRITES = new Set(['outputpath', 'outputfile', 'outpath', 'outfile', 'savepath', 'savedpath', 'savedpaths', 'artifactpath', 'destinationpath', 'destination', 'newpath', 'outputs']);
const CWD_KEYS = ['cwd', 'workdir', 'work_dir', 'workingDirectory', 'working_directory', 'Cwd'];
const fold = k => k.toLowerCase().replace(/[-_]/g, '');

const words = name => str(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const has = (w, ...names) => names.some(n => w.includes(n));
/** What a tool does to its file, by its name: { op, sure }; null: it works on folders, searches or something else entirely. */
export function toolOp(name, kind = '') {
  const w = words(name);
  if (has(w, 'delete', 'remove', 'rm', 'unlink', 'trash')) return { op: 'delete', sure: kind === 'delete' || has(w, 'file') };
  if (has(w, 'grep', 'glob', 'search', 'find', 'list', 'ls', 'tree', 'dir', 'mkdir', 'folder', 'directory', 'codebase')) return null;
  if (has(w, 'write', 'edit', 'multiedit', 'notebookedit', 'patch', 'applypatch', 'create', 'replace', 'save', 'export', 'insert', 'append', 'generate', 'render', 'overwrite')) return { op: 'write', sure: kind === 'edit' || has(w, 'write', 'edit', 'multiedit', 'notebookedit', 'patch', 'applypatch', 'file', 'replace') };
  if (has(w, 'read', 'view', 'open', 'cat', 'image', 'pdf', 'load')) return { op: 'read', sure: kind === 'read' || has(w, 'read', 'view') };
  if (kind === 'edit') return { op: 'write', sure: true };
  if (kind === 'read') return { op: 'read', sure: false };
  if (kind === 'search' || kind === 'think' || kind === 'fetch') return null;
  return { op: 'read', sure: false };
}

/** A path as a tool wrote it, or '' for what is no file: an address, a data link, a whole text. */
export function cleanPath(v) {
  let p = str(v).trim();
  if (!p || p.length > PATH_MAX || /[\0\n\r]/.test(p)) return '';
  if (/^file:\/\//i.test(p)) { try { const u = new URL(p); p = decodeURIComponent(u.pathname); if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1); } catch { return ''; } }
  if (/^[A-Za-z][A-Za-z0-9+.-]+:/.test(p)) return '';          // (https:, data:, mcp:… — a drive letter is one character)
  if (/[/\\]$/.test(p) || p === '.' || p === '..' || p === '~' || p === '-') return '';
  if (/[*?]|\$\{?\w|`/.test(p) && !/^[A-Za-z]:\\|^\//.test(p)) return '';   // (a pattern, a variable)
  return p;
}

/** The files a patch names (apply_patch's own form, and a unified diff). */
export function patchFiles(text) {
  const out = [], s = str(text);
  if (!s) return out;
  for (const m of s.matchAll(/^\*\*\* (Add|Update|Delete) File: *(.+)$/gm)) out.push({ path: m[2].trim(), op: m[1] === 'Delete' ? 'delete' : 'write' });
  for (const m of s.matchAll(/^\*\*\* Move to: *(.+)$/gm)) out.push({ path: m[1].trim(), op: 'write' });
  if (!out.length) for (const m of s.matchAll(/^--- (?:a\/)?(\S.*)\n\+\+\+ (?:b\/)?(\S.*)$/gm)) {
    const gone = m[2].startsWith('/dev/null');
    out.push({ path: (gone ? m[1] : m[2]).split('\t')[0].trim(), op: gone ? 'delete' : 'write' });
  }
  return out;
}

// ── shell commands ──
const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'nl', 'bat', 'batcat', 'sed', 'jq', 'xxd', 'strings']);
const WRITERS = new Set(['tee', 'touch']);
/** A command line in words and operators, as a shell reads it; null where only a shell could say (substitutions, loops). */
function shellWords(line) {
  const out = [];
  let word = null, i = 0;
  const end = () => { if (word !== null) { out.push({ w: word.t, plain: word.plain }); word = null; } };
  const add = (t, plain = true) => { word = word || { t: '', plain: true }; word.t += t; if (!plain) word.plain = false; };
  while (i < line.length) {
    const c = line[i];
    if (c === "'") { const j = line.indexOf("'", i + 1); if (j < 0) return null; add(line.slice(i + 1, j)); i = j + 1; continue; }
    if (c === '"') {
      let j = i + 1, t = '';
      for (; j < line.length && line[j] !== '"'; j++) { if (line[j] === '\\' && /["\\$`]/.test(line[j + 1] || '')) j++; else if (line[j] === '$' || line[j] === '`') word = Object.assign(word || { t: '' }, { plain: false }); t += line[j]; }
      if (j >= line.length) return null;
      add(t, word ? word.plain !== false : true); i = j + 1; continue;
    }
    if (c === '\\') { if (line[i + 1] === '\n') { i += 2; continue; } add(line[i + 1] || ''); i += 2; continue; }
    if (c === '$' || c === '`') { add(c, false); i++; continue; }
    if (c === '#' && word === null) { while (i < line.length && line[i] !== '\n') i++; continue; }
    if (/[ \t]/.test(c)) { end(); i++; continue; }
    if (/[;&|\n()<>]/.test(c)) {
      const op = /^(?:&&|\|\||>>|<<<|<<-?|>&|&>>?|<\(|>\(|[;&|\n()<>])/.exec(line.slice(i))[0];
      // (2>&1, 2>file: the number belongs to the operator)
      if (/^[<>]/.test(op) && word && /^\d$/.test(word.t)) word = null; else end();
      if (op.startsWith('<<') && op !== '<<<') {
        // (a here-document: its text is no command; what follows its end is)
        const m = /^<<-?\s*(['"]?)([\w.-]+)\1([^\n]*)\n/.exec(line.slice(i));
        if (!m) return null;
        const body = i + m[0].length, close = new RegExp('^\\t*' + m[2].replace(/[.\-]/g, '\\$&') + '[ \\t]*$', 'm').exec(line.slice(body));
        const rest = shellWords(m[3]) || [];
        out.push(...rest, { op: '\n' });
        if (!close) return out;
        i = body + close.index + close[0].length; continue;
      }
      out.push({ op }); i += op.length; continue;
    }
    add(c, !/[*?[\]{}]/.test(c)); i++;
  }
  end();
  return out;
}
/** The files a shell command plainly reads or writes (cat, sed -n, > …). Anything it takes a shell to know is left out. */
export function commandFiles(command, cwd = '') {
  const line = Array.isArray(command) ? null : str(command);
  if (Array.isArray(command)) {   // (bash -lc "…", as a list)
    const a = command.map(str);
    return /(^|\/)(ba|z|da)?sh$/.test(a[0] || '') && /c/.test(a[1] || '') ? commandFiles(a[2], cwd) : [];
  }
  if (!line || line.length > 60000) return [];
  const tokens = shellWords(line);
  if (!tokens) return [];
  const out = [];
  let dir = cwd, depth = 0, args = [];
  const at = (path, op) => { const p = cleanPath(path); if (p && !/^\/dev\/|^&?\d+$/.test(p)) out.push({ path: p, op, guess: true, ...(dir && !isAbs(p) ? { cwd: dir } : {}) }); };
  const run = () => {
    const a = args; args = [];
    while (a.length && /^\w+=/.test(a[0].w)) a.shift();
    if (a.length && ['sudo', 'command', 'time', 'nice', 'stdbuf'].includes(a[0].w)) a.shift();
    if (!a.length || !a[0].plain) return;
    const name = a[0].w.split('/').pop(), rest = a.slice(1);
    if (name === 'cd') { if (!depth) dir = rest.length === 1 && rest[0].plain ? joinPath(dir, rest[0].w) : ''; return; }
    if (name === 'sed' && !rest.some(x => /^-n|^-[a-zA-Z]*n/.test(x.w)) && !rest.some(x => /^(-i|--in-place)/.test(x.w))) return;
    if (!READERS.has(name) && !WRITERS.has(name)) return;
    const inPlace = name === 'sed' && rest.some(x => /^(-i|--in-place)/.test(x.w));
    let script = name === 'sed' || name === 'jq', skip = false;
    for (const x of rest) {
      if (skip) { skip = false; continue; }
      if (/^-/.test(x.w)) { if (/^-(n|c|e|f|-lines|-bytes)$/.test(x.w) && !(name === 'sed' && x.w === '-n') && !(name === 'cat' || name === 'nl')) { skip = true; if (/^-[ef]$/.test(x.w)) script = false; } continue; }
      if (script) { script = false; continue; }
      if (x.plain) at(x.w, WRITERS.has(name) || inPlace ? 'write' : 'read');
    }
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.op === undefined) { args.push(t); continue; }
    if (t.op === '(' || t.op === '<(' || t.op === '>(') { run(); depth++; continue; }
    if (t.op === ')') { run(); depth = Math.max(0, depth - 1); continue; }
    if (['>', '>>', '&>', '&>>'].includes(t.op)) { const n = tokens[i + 1]; if (n && n.op === undefined) { if (n.plain) at(n.w, 'write'); i++; } continue; }
    if (t.op === '<') { const n = tokens[i + 1]; if (n && n.op === undefined) { if (n.plain) at(n.w, 'read'); i++; } continue; }
    if (t.op === '>&' || t.op === '<<<') { i++; continue; }
    run();
  }
  run();
  return out;
}

// ── putting it together ──
export const isAbs = p => /^(\/|\\\\|~(?=$|[/\\])|[A-Za-z]:[\\/])/.test(p);
export function joinPath(dir, p) {
  if (!p) return dir || '';
  if (isAbs(p) || !dir) return p;
  const win = /^[A-Za-z]:|^\\\\/.test(dir), parts = [];
  const all = (dir + (win ? '\\' : '/') + p).split(win ? /[\\/]+/ : /\/+/);
  for (const x of all) { if (x === '.' ) continue; if (x === '..') { if (parts.length > 1) parts.pop(); continue; } if (x || !parts.length) parts.push(x); }
  return parts.join(win ? '\\' : '/') || '/';
}
/** Each file once: writing wins over reading, being sure over guessing. */
export function tidy(list) {
  const seen = new Map(), rank = { read: 0, write: 1, delete: 2 };
  for (const f of list) {
    const path = cleanPath(f && f.path);
    if (!path) continue;
    const cwd = !isAbs(path) && f.cwd ? str(f.cwd).slice(0, PATH_MAX) : '', key = joinPath(cwd, path), was = seen.get(key);
    const op = rank[f.op] === undefined ? 'read' : f.op;
    if (!was) { if (seen.size < FILES_MAX) seen.set(key, { path, op, ...(cwd ? { cwd } : {}), ...(f.guess ? { guess: true } : {}) }); continue; }
    if (rank[op] > rank[was.op]) was.op = op;
    if (!f.guess) delete was.guess;
  }
  return [...seen.values()];
}
const parsed = v => { if (typeof v !== 'string') return v; if (!/^\s*[{[]/.test(v)) return v; try { return JSON.parse(v); } catch { return v; } };

/**
 * The files of one step. name, args (its arguments, whole: an object, or JSON text); kind: the step's kind where the provider
 * says one; cwd: the folder it works in; result: what it gave back (only fields that name a file are read, never its words).
 */
export function stepFiles(name, args, { kind = '', cwd = '', result = null } = {}) {
  const input = parsed(args), out = [];
  const dir = (isObj(input) && CWD_KEYS.map(k => str(input[k])).find(Boolean)) || cwd || '';
  const w = words(name), shell = kind === 'execute' || has(w, 'bash', 'shell', 'exec', 'execute', 'terminal', 'command', 'cmd');
  const does = toolOp(name, kind);
  if (typeof input === 'string') out.push(...patchFiles(input).map(f => ({ ...f, cwd: dir })), ...(shell ? commandFiles(input, dir) : []));
  if (isObj(input)) {
    for (const k of ['patch', 'patchText', 'patch_text', 'input', 'diff', 'value']) out.push(...patchFiles(input[k]).map(f => ({ ...f, cwd: dir })));
    if (shell) out.push(...commandFiles(input.command ?? input.CommandLine ?? input.cmd ?? input.script, dir));
    if (does && !out.length) named(input, does, dir, out);
  }
  if (result) named(isObj(result) ? result : {}, { op: does && does.op === 'write' ? 'write' : 'read', sure: false }, dir, out, true);
  return tidy(out);
}
function named(o, does, cwd, out, given = false, depth = 0) {
  for (const [k, v] of Object.entries(o)) {
    const f = fold(k), op = WRITES.has(f) ? 'write' : does.op, item = { op, cwd, ...(does.sure && !given ? {} : { guess: true }) };
    if (FILE_KEYS.has(f) && typeof v === 'string') {
      // (a bare name under a word that can mean anything — "image", "destination" — is a file when it looks like one)
      if (does.sure || given || /[/\\]|\.\w{1,8}$/.test(v)) out.push({ path: v, ...item });
    } else if (LIST_KEYS.has(f) && Array.isArray(v)) {
      for (const x of v.slice(0, FILES_MAX)) { if (typeof x === 'string') out.push({ path: x, ...item }); else if (isObj(x) && depth < 2) named(x, does, cwd, out, given, depth + 1); }
    }
  }
}
/** The files the Agent Client Protocol names itself: a step's locations and the diffs it shows. */
export const acpFiles = (u, op = 'read') => [...(Array.isArray(u?.locations) ? u.locations : []).map(l => ({ path: l?.path, op })),
  ...(Array.isArray(u?.content) ? u.content : []).filter(c => c?.type === 'diff').map(c => ({ path: c.path, op: 'write' }))];
/** An event with its files, where it has some. */
export const withFiles = (event, files) => (files && files.length ? { ...event, files } : event);
