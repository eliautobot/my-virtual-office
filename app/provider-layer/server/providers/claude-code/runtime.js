// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Optional, lazy Claude Agent SDK. No npm install, sign-in, prompt, or access to a user's CLI profile at office startup.
import fs from 'node:fs/promises';
import { stageFiles, fileNote, nativeBytes } from '../file-drop.js';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

export const fail = (code, message, fix) => Object.assign(new Error(message), { code, fix, safe: true });
export const denied = message => ({ behavior: 'deny', message });
export const runtimeError = () => fail('sdk_missing', 'The Claude Code runtime is not installed on this server.',
  'Install its optional packages in app/provider-layer/server/providers/claude-code with npm ci --ignore-scripts, then reconnect.');
export async function loadRuntime() {
  try { return await import('@anthropic-ai/claude-agent-sdk'); }
  catch { throw runtimeError(); }
}

// The SDK can be initialized even with an invalid key. Verify access to the vendor's model catalog separately;
// never treat the presence of a key or a functioning local executable as authentication.
export async function checkAccount(key, signal) {
  let response;
  try {
    response = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw fail('bad_credentials',
        'Anthropic did not allow this key to list models.', 'Check the Anthropic Console key and workspace access, then edit the connection.');
    }
    if (response.ok) {
      const { data } = await response.json();
      if (Array.isArray(data) && data.some(x => x?.id)) return data;
      throw fail('no_models', 'No models are available for this key.', 'Check the workspace in the Anthropic Console.');
    }
    await response.body?.cancel();
  } catch (e) { if (e.safe) throw e; }
  throw fail('catalog_unavailable', response?.status === 429 ? 'Anthropic is rate limiting this connection.' : 'Could not check Anthropic model access.', 'Try reconnecting later.');
}

export const within = (root, file) => {
  const part = path.relative(root, file);
  return !path.isAbsolute(part) && part !== '..' && !part.startsWith('..' + path.sep);
};
export function signature({ config = {}, secrets = {} }) {
  return createHash('sha256').update(JSON.stringify([config.access || 'chat', config.folder || '', secrets.apiKey])).digest('hex');
}

export async function workspace(p, root) {
  const id = String(p.connectionId), config = p.config || {};
  const key = String(p.secrets?.apiKey || '').trim();
  if (!key || /[\s\0]/.test(key)) throw fail('bad_credentials', 'Enter your Anthropic Console API key.');
  if (!root || !/^[1-9]\d*$/.test(id)) throw fail('no_storage', 'No private storage is available for Claude Code.');
  const access = ['read', 'edit'].includes(config.access) ? config.access : 'chat';
  const home = path.join(root, 'claude-code', id), work = path.join(home, 'workspace'), files = path.join(home, 'files');
  const folder = access !== 'chat' && String(config.folder || '').trim();
  await fs.mkdir(work, { recursive: true, mode: 0o700 });
  // (files sent in a chat are put here, never into the person's project)
  if (access !== 'chat') await fs.mkdir(files, { recursive: true, mode: 0o700 });
  let cwd = await fs.realpath(work);
  if (folder) {
    const invalid = fail('bad_workspace', 'Choose a dedicated project folder.', 'Use an existing absolute path accessible to the office, outside office data. Leave it blank for a private workspace.');
    if (!path.isAbsolute(folder)) throw invalid;
    try {
      cwd = await fs.realpath(folder);
      const data = await fs.realpath(path.dirname(root));
      if (cwd === path.parse(cwd).root || cwd === os.homedir() || within(cwd, data) || within(data, cwd)
          || within(cwd, process.cwd()) || !(await fs.stat(cwd)).isDirectory()) throw invalid;
      await fs.access(cwd, fs.constants.R_OK | fs.constants.X_OK | (access === 'edit' ? fs.constants.W_OK : 0));
    } catch { throw invalid; }
  }
  const tools = access === 'chat' ? [] : ['Read', 'Glob', 'Grep', ...(access === 'edit' ? ['Edit', 'Write'] : [])];
  // Do not forward the office environment (gateway keys, other providers, login helpers, custom API hosts).
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, 'config'), ANTHROPIC_API_KEY: key,
    PATH: process.env.PATH || '', LANG: 'C.UTF-8', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1' };
  return { cwd, env, access, tools, privateFolder: !folder, inbox: access === 'chat' ? null : await fs.realpath(files) };
}

// What may be put before the person at all: an allowlist, not a shell. File tools stay in the selected project (and, to read, among
// the files sent in a chat): no path outside it, no symlink escape, no nested configuration; only existing files, or a new file
// directly under a real directory. Commands are never offered: they run with the office's own rights, next to its secrets.
export async function eligible(w, name, input) {
  if (!w.tools.includes(name) || !input || typeof input !== 'object') return false;
  const search = name === 'Glob' || name === 'Grep';
  const dest = search ? (input.path || '.') : input.file_path;
  if (typeof dest !== 'string' || !dest || dest.startsWith('~') || dest.includes('\0')) return false;
  const target = path.resolve(w.cwd, dest);
  const under = (root, f) => within(root, f) && !path.relative(root, f).split(path.sep).some(s => s.startsWith('.'));
  const inside = f => under(w.cwd, f) || (!!w.inbox && ['Read', 'Glob', 'Grep'].includes(name) && under(w.inbox, f));
  if (!inside(target)) return false;
  if (search && [input.pattern, input.glob].some(v => typeof v === 'string' && (v.includes('..') || v.startsWith('/') || v.includes('\\') && name === 'Glob'))) return false;
  try {
    const st = await fs.lstat(target);
    return !st.isSymbolicLink() && (st.isFile() || (search && st.isDirectory())) && inside(await fs.realpath(target));
  } catch (e) {
    if (name !== 'Write' || e.code !== 'ENOENT') return false;
    try { return inside(await fs.realpath(path.dirname(target))); } catch { return false; }
  }
}

export function options(w, abortController) {
  return { cwd: w.cwd, env: w.env, abortController, ...(w.inbox ? { additionalDirectories: [w.inbox] } : {}), settingSources: [], strictMcpConfig: true, mcpServers: {},
    tools: w.tools, permissionMode: 'default', includePartialMessages: true, maxTurns: 25,
    permissionPrompts: w.tools.length ? 'host' : 'none', settings: { permissions: { ask: w.tools } },
    extraArgs: { 'disable-slash-commands': null } };
}

// No user message: discovery never asks the model to answer, and creates no session.
export async function initialize(sdk, w, ctrl) {
  let release, query;
  const hold = new Promise(resolve => { release = resolve; });
  async function* idle() { await hold; }
  const timeout = setTimeout(() => ctrl.abort(), 10000);
  try {
    query = sdk.query({ prompt: idle(), options: { ...options(w, ctrl), persistSession: false } });
    return await query.initializationResult();
  } catch {
    throw fail('sdk_start', 'Could not start Claude Code.', 'Check the optional runtime, its platform binary and the workspace permissions, then reconnect.');
  } finally { clearTimeout(timeout); release(); query?.close(); }
}

export function modelsOf(init, catalog) {
  const ids = new Set(catalog.map(x => x.id));
  const rows = (init.models || []).filter(m => m.value && (!m.resolvedModel || ids.has(m.resolvedModel)));
  const models = rows.map(m => ({ id: m.value, label: m.displayName || m.value, description: m.description || '',
    reasoning: !!m.supportedEffortLevels?.length, isDefault: m.value === 'default',
    effort: (m.supportedEffortLevels || []).map(id => ({ id, label: id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) })) }));
  for (const item of catalog) {
    if (!/^claude-[\w.-]+$/.test(item.id) || rows.some(m => [m.value, m.resolvedModel].includes(item.id))) continue;
    models.push({ id: item.id, label: item.display_name || item.id });
  }
  if (!models.length) throw fail('no_models', 'This account has no models usable in Claude Code.');
  return { default: models.find(m => m.isDefault)?.id || models[0].id, models };
}

// The office supplies only previously confirmed attachments belonging to this account. Do not expose their paths in the office.
// Pictures, PDFs and texts go with the message. With file access anything else is put into the connection's own files folder,
// where Claude Code can read it.
const OPENS = /^(text\/|image\/(png|jpeg|gif|webp)$|application\/(pdf|json|xml)$)/;
export async function blocksOf(p,work) {
  const blocks = [];
  let bytes = 0;
  const copies=[];
  for (const file of p.attachments || []) {
    const mime = file.mime;
    const image = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(mime);
    const pdf = mime === 'application/pdf';
    const canCopy=p.canStageFiles===true && !!work?.inbox;
    if (!image && !pdf && !/^text\/|^application\/(json|xml)$/.test(mime)) {
      if (canCopy) { copies.push(file); continue; }
      throw fail('unsupported_file', 'With chat only, Claude Code takes pictures, PDFs and texts, not ' + (file.name || 'this file') + '. Give the connection file access to send any file. Nothing was sent.');
    }
    const size = (await fs.stat(file.path)).size;
    if (!size || bytes+size > 12 * 1024 * 1024 || (image && size > 5 * 1024 * 1024) || (!image && !pdf && size > 250000)) {
      if (canCopy) { copies.push(file); continue; }
      throw fail('attachment_size', 'With chat only, a message takes 12 MB in all, 5 MB for each picture and 250 KB for each text. Give the connection file access to send more. Nothing was sent.');
    }
    const data = await nativeBytes({...file,size},12*1024*1024);
    if (!image && !pdf && (!data.equals(Buffer.from(data.toString('utf8'))) || data.includes(0))) {
      if (canCopy) { copies.push(file); continue; }
      throw fail('unsupported_file','This text file contains binary data. Give the connection file access to send the original. Nothing was sent.');
    }
    bytes+=size;
    blocks.push(image || pdf ? { type: image ? 'image' : 'document', source: { type: 'base64', media_type: mime, data: data.toString('base64') } }
      : { type: 'text', text: 'Attached file: ' + file.name + '\n' + data.toString('utf8') });
  }
  if (copies.length) {
    // This SDK runs here. Check the very same read policy as the agent's tool, not just file existence.
    const there=relative=>path.join(work.inbox,relative);
    const entries=await stageFiles({root:work.inbox,files:copies,
      prove:async ({path:relative,secret})=>await eligible(work,'Read',{file_path:there(relative)}) &&
        (await fs.readFile(there(relative),'utf8'))===secret,
      verify:async ({entries})=>(await Promise.all(entries.map(e=>eligible(work,'Read',{file_path:there(e.path)})))).every(Boolean)});
    // (its Read tool opens texts, pictures, PDFs and notebooks, nothing else)
    const closed=copies.some(f=>!OPENS.test(f.mime) && !/\.ipynb$/i.test(f.name || ''));
    blocks.push({type:'text',text:fileNote(entries.map(e=>({...e,path:there(e.path)})))+(closed?'\nYou have no commands here, so you cannot open archives, office documents, sound or video. Say so where it matters.':'')});
  }
  if (p.input) blocks.push({ type: 'text', text: p.input });
  return blocks;
}
