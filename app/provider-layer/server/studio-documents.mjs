// Agent Studio: the provider's agent documents only, never arbitrary PC paths.
import { AuthError } from '../vo-router.mjs';

const allowed = new Set(['AGENTS.md','SOUL.md','IDENTITY.md','USER.md','TOOLS.md','HEARTBEAT.md','BOOTSTRAP.md','MEMORY.md','memory.md']);
export async function documentAction({ agents, agentProviders }, P, body) {
  const { agent, op, name, content, expectedHash } = body || {};
  const a = Number.isSafeInteger(agent) && agents.get(agent);
  if (!a || !agents.canManage(P, a)) throw new AuthError(403, 'forbidden', 'Only an agent manager can open these files.');
  const pc = agentProviders.computerOf(P, a);
  if (!pc?.docs) throw new AuthError(403, 'unsupported', 'This connection does not share agent documents.');
  const call = (operation, params = {}, change = false) => agentProviders.computer(P, a, operation, params,
    { id: P.account.id, login: P.account.login }, { change });
  if (op === 'docs') {
    const { files } = await call('docs');
    return { files: files.filter(f => allowed.has(f.name)), write: pc.write };
  }
  if (!allowed.has(name)) throw new AuthError(400, 'bad_request', 'Choose an agent document.');
  if (op === 'doc') return call('doc', { name });
  if (op !== 'docSet' || typeof content !== 'string' || !expectedHash || typeof expectedHash !== 'string') {
    throw new AuthError(400, 'bad_request', 'Reopen the document before saving.');
  }
  if (!pc.write) throw new AuthError(403, 'forbidden', 'This connection is read only.');
  // Pass the original revision through to the gateway for its atomic conflict check.
  return call('docSet', { name, content, expectedHash }, true);
}
