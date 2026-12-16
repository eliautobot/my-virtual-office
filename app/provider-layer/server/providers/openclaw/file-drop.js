// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Plan before reading bytes: chat.send takes a single base64 frame. A local drop is a separate,
// pre-authorized transport, never a retry of a failed (or possibly accepted) chat.send.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stageFiles, fileNote, nativeBytes } from '../file-drop.js';

const MiB = 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });
const unavailable = () => fail('attachment_refused', 'OpenClaw could not verify a writable shared workspace for this chat. No message was sent.');
const disabled = () => fail('forbidden', 'OpenClaw uploads are disabled. No message was sent.');
const image = f => /^image\//.test(f.mime || '');
const limit = (v, fallback) => Number.isSafeInteger(v) && v >= 0 ? v : fallback;
const read = (l, method, params) => l.request(method, params, { timeoutMs:12000, againMs:0 });

function plan(list, policy, input) {
  const limits = policy?.attachments;
  if (policy?.uploadsEnabled === false || limits?.enabled === false) throw disabled();
  if (!Array.isArray(list) || list.length > 10) throw fail('bad_attachments', 'Choose up to ten attachments.');
  const native = [], shared = [];
  // Leave room for JSON, the prompt and all shared-file metadata. Never size a buffer
  // from an untrusted server's policy alone. Older gateways may omit the announcement.
  const frame = Math.min(25 * MiB, limit(policy?.maxPayload, 25 * MiB));
  let budget = frame - Math.min(256 * 1024, Math.ceil(frame / 10)) - Buffer.byteLength(JSON.stringify(input));
  for (const f of list) {
    if (!Number.isSafeInteger(f?.size) || f.size < 0 || typeof f.path !== 'string')
      throw fail('bad_attachment', 'Reattach this file to verify its size.');
    const cap = limit(limits?.maxBytes, 20 * MiB);
    const max = image(f) ? Math.min(cap, limit(limits?.maxImageBytes, 6 * MiB)) : cap;
    const encoded = Math.ceil(f.size / 3) * 4;
    if (!f.size || f.size > max || encoded > budget) shared.push(f);
    else { native.push(f); budget -= encoded; }
  }
  return { native, shared };
}

async function inline(f) {
  const data = await nativeBytes(f, 25 * MiB);
  return { type:image(f) ? 'image' : 'file', origin:'file', fileName:f.name, mimeType:f.mime || 'application/octet-stream',
    content:data.toString('base64'), sizeBytes:data.length };
}

async function mapping(l, agentId) {
  const cfg = await read(l, 'config.get', {});
  if (cfg?.valid !== true || cfg.writeError || !cfg.config || typeof cfg.config !== 'object' ||
      Array.isArray(cfg.config) || typeof cfg.path !== 'string') throw unavailable();
  for (const view of [cfg.config, cfg.runtimeConfig, cfg.sourceConfig]) {
    const enabled = view?.gateway?.uploads?.enabled;
    if (enabled === false) throw disabled();
    if (enabled != null && enabled !== true) throw unavailable();
  }
  // A pending config edit is not the active Gateway policy. Don't use it as authorization.
  if (('configRevisionHash' in cfg || 'appliedConfigHash' in cfg) &&
      (!cfg.configRevisionHash || cfg.appliedConfigHash !== cfg.configRevisionHash)) throw unavailable();
  const agent = await read(l, 'agents.files.list', { agentId });
  const workspace = agent?.workspace;
  if (agent?.agentId !== agentId || typeof workspace !== 'string' || !workspace) throw unavailable();
  // Gateways can report paths in another namespace. Only compare them, never resolve
  // a path supplied by the gateway against the local disk.
  const remote = /^[a-z]:[\\/]/i.test(workspace) ? path.win32 : path.posix;
  const leaf = remote.basename(workspace);
  if (!remote.isAbsolute(workspace) || remote.normalize(workspace) !== workspace ||
      !remote.isAbsolute(cfg.path) || remote.dirname(workspace) !== remote.dirname(cfg.path) ||
      !['workspace', 'workspace-' + agentId].includes(leaf)) throw unavailable();
  const base = process.env.VO_OPENCLAW_PATH ||
    ((await fs.stat('/openclaw').catch(()=>null))?.isDirectory() ? '/openclaw' : path.join(os.homedir(), '.openclaw'));
  if (!path.isAbsolute(base) || path.resolve(base) === path.parse(base).root) throw unavailable();
  const root = path.resolve(base, leaf);
  if (await fs.realpath(root) !== root || !(await fs.lstat(root)).isDirectory()) throw unavailable();
  return { root, workspace, configRevision:cfg.configRevisionHash };
}

async function session(l, key, agentId) {
  const { session:s } = await read(l, 'sessions.describe', { key, agentId });
  if (s?.key !== key || s.agentId !== agentId || typeof s.sessionId !== 'string' || !s.sessionId ||
      typeof s.lifecycleRevision !== 'string' || !s.lifecycleRevision ||
      s.archived || s.archivedAt || s.workspaceReadDisabledReason || s.workspaceWriteDisabledReason || s.sendDisabledReason ||
      s.permissionMode === 'read-only' || (s.sharingRole && !['owner','admin'].includes(s.sharingRole)) ||
      s.pendingWorktree || s.initializationPending || s.worktree || s.worktreeState || s.repositoryWorkspaceId ||
      s.repository || s.deviceFolder || s.execNode ||
      (s.projectId && s.projectId !== 'workspace:' + agentId)) throw unavailable();
  return [s.sessionId, s.lifecycleRevision];
}

async function deliverShared(l, agentId, key, files, canStage, current) {
  if (canStage !== true || !l.grants?.('operator.admin'))
    throw fail('too_large', 'These files do not fit OpenClaw’s direct attachment rules. A Full connection manager and a shared workspace are required.');
  const target = { sessionKey:key, agentId };
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(agentId) || !key.startsWith('agent:' + agentId + ':') ||
      !['sessions.describe','config.get','agents.files.list','sessions.files.get','sessions.files.list'].every(m=>l.offers(m)))
    throw unavailable();
  try {
    const [id, revision] = await session(l,key,agentId);
    const { root, workspace, configRevision } = await mapping(l, agentId);
    const valid = () => current() && l.grants('operator.admin');
    if (!valid()) throw unavailable();
    return await stageFiles({ root, files,
      async prove({path:marker, secret}) {
        const r = await read(l, 'sessions.files.get', { ...target, path:marker });
        const f = r?.file;
        return valid() && r?.sessionKey === key && r.root === workspace && f?.missing === false &&
          f.path === marker && f.workspacePath === marker && f.contentEncoding === 'utf8' && f.content === secret;
      },
      async verify({folder,entries}) {
        const r = await read(l, 'sessions.files.list', { ...target, path:folder });
        const b = r?.browser;
        if (r?.sessionKey !== key || r.root !== workspace || b?.path !== folder || b.truncated || !Array.isArray(b.entries)) return false;
        if (!entries.every(x => b.entries.filter(y => y.path === x.path && y.kind === 'file' && y.size === x.size).length === 1)) return false;
        const mapped = await mapping(l,agentId);
        const [now, rev] = await session(l,key,agentId);
        return valid() && id === now && revision === rev && root === mapped.root && workspace === mapped.workspace &&
          configRevision === mapped.configRevision;
      },
    });
  } catch (e) {
    if (e?.code === 'bad_attachment' || e?.code === 'drop_space') throw e;
    if (e?.code === 'forbidden' && e.message === disabled().message) throw disabled();
    throw unavailable();
  }
}

export async function prepareFiles(link, p, sessionKey, agentId) {
  const message = String(p.input || '');
  if (!p.attachments?.length) return { message, attachments:[] };
  const hello = link.hello, client = link.client;
  const current = () => link.hello === hello && link.client === client && link.connected !== false;
  const { native, shared } = plan(p.attachments, hello?.policy, message);
  const attachments = [];
  for (const f of native) attachments.push(await inline(f));
  const entries = shared.length ? await deliverShared(link,agentId,sessionKey,shared,p.canStageFiles,current) : [];
  if (!current() || entries.length !== shared.length) throw unavailable();
  return { message:entries.length ? [message,fileNote(entries)].filter(Boolean).join('\n\n') : message, attachments,
    fileDelivery:{native:attachments.length,shared:entries.length} };
}
