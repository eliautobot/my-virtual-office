// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Only our local files are valid image sources. Names, endpoints and profile
// labels are user controlled, and must never turn into URLs.
import { t } from '../core/i18n.js';

const platforms = new Set(['openclaw', 'agent-zero', 'letta', 'paperclip', 'nanobot', 'mausbot', 'hermes', 'codex', 'claude-code', 'opencode', 'antigravity']);
export function providerLogo(kind) {
  if (!platforms.has(kind)) return '';
  const suffix = kind === 'nanobot' || kind === 'mausbot' ? 'png' : 'svg';
  return '/provider-marks/' + kind + '.' + suffix;
}
export function providerMark(kind) {
  const url = providerLogo(kind);
  return url ? `<img class="vo-provider-logo" data-platform="${kind}" src="${url}" alt="" draggable="false">`
    : '<span aria-hidden="true" class="vo-provider-placeholder">◇</span>';
}

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const clean = value => String(value ?? '').trim();
const fold = value => clean(value).normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
export const modes = ['branch', 'name', 'provider'];
export const sortMode = key => modes.includes(key) ? key : 'branch';

// The chat list alone grants membership. Office desks only decorate a row
// (never match by a display name, even for two "default" Hermes profiles).
export function directory(list, deskFor) {
  return list.map((agent, index) => {
    const desk = deskFor?.(agent);
    const provider = agent.provider || {};
    const kind = (provider.kind && provider.kind !== 'office' ? provider.kind : desk?.kind) || 'office';
    const platform = clean(desk?.platform || provider.label) || (kind === 'office' ? 'Office' : kind);
    const branchId = clean(desk?.branchId);
    const assigned = !!branchId && branchId !== 'UNASSIGNED' && !!clean(desk?.branch);
    const branch = assigned ? clean(desk.branch) : t('Unassigned branch');
    const connection = clean(provider.connection) === 'This office' ? t('This office') : clean(provider.connection);
    const name = clean(agent.name) || clean(desk?.name) || 'Agent';
    const match = fold([name, desk?.name, desk?.role, platform, connection, branch].filter(Boolean).join(' '));
    return { agent, index, name, kind, platform, connection, branch, branchId: assigned ? branchId : '', match, portrait:desk?.portrait };
  });
}

// Row.index is always the original chat index, not a display position. Sorting
// and filtering must never retarget either a click or a new-window action.
export function pickerGroups(rows, sort, query = '') {
  const mode = sortMode(sort);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const groups = new Map();
  for (const row of rows) {
    if (!words.every(word => row.match.includes(word))) continue;
    const key = mode === 'branch' ? row.branchId : mode === 'provider' ? row.kind : 'all';
    if (!groups.has(key)) groups.set(key, {
      key, label: mode === 'branch' ? row.branch : mode === 'provider' ? row.platform : '', rows: [],
    });
    groups.get(key).rows.push(row);
  }
  const result = [...groups.values()].sort((a,b) =>
    Number(!a.key) - Number(!b.key) || compare(a.label, b.label) || compare(a.key, b.key));
  for (const group of result) group.rows.sort((a,b) => compare(a.name,b.name) ||
    compare(a.platform,b.platform) || compare(a.connection,b.connection) || a.index - b.index);
  return result;
}
