import { createBrowserWindowController } from './browser-window-controller.mjs?v=20261208-v0161';
import { buildBrowserViewerUrl } from './browser-viewer-url.mjs?v=20260814-vo-preview-r1';
import {
  getChatBubbleDisplayScale,
  normalizeChatBubbleDisplaySettings,
} from './chat-bubble-layout.mjs?v=20260814-vo-preview-r1';

const PATH_KEYS = Object.freeze([
  'path', 'file_path', 'filePath', 'file', 'filename', 'output_path', 'outputPath',
  'output_file', 'outputFile', 'artifact_path', 'artifactPath', 'target_path', 'targetPath',
]);
const WORKDIR_KEYS = Object.freeze(['workdir', 'work_dir', 'cwd', 'directory']);
const URL_KEYS = Object.freeze(['url', 'uri', 'href', 'target_url', 'targetUrl']);
const FILE_TOOL_PATTERN = /(^|[._-])(read|write|edit|patch|view[_-]?image|open[_-]?preview|read[_-]?preview|imagegen|image[_-]?gen|video|audio|tts|pdf|artifact)([._-]|$)/i;
const BROWSER_TOOL_PATTERN = /(^|[._-])(browser|agent[_-]?browser|playwright|puppeteer)([._-]|$)/i;
const WEB_TOOL_PATTERN = /(^|[._-])(web[_-]?fetch|fetch[_-]?url|open[_-]?url)([._-]|$)/i;
const MAX_TARGETS_PER_AGENT = 20;
const MAX_TARGETS_TOTAL = 80;
const PREVIEW_POLL_MS = 2200;
const FILE_VERSION_POLL_MS = 2500;
const PREVIEW_CONTENT_ZOOM_MIN = 50;
const PREVIEW_CONTENT_ZOOM_MAX = 200;
const PREVIEW_BUBBLE_COLLISION_GAP = 10;
const PREVIEW_CLIENT_STATE_STORAGE_KEY = 'vo-agent-preview-state-v1';
const PREVIEW_DISMISSAL_LIMIT = 200;
const SECTIONS = Object.freeze(['live', 'recent', 'sources', 'outputs', 'files', 'saved', 'screen']);
const BUBBLE_QUIET_MS = 25000;     // (how long a live bubble stays over the desk of an agent that is done)
const COMPUTER_ROOT = 'computer';   // (files anywhere on the agent's computer, by their full path: agent_pc.COMPUTER)

/** A text of the office in the person's language (vo-i18n.js), its {values} filled in. */
const say = (text, values = {}) => (globalThis.VOI18n?.t ? globalThis.VOI18n.t(text, values) : text.replace(/\{(\w+)\}/g, (all, key) => (key in values ? values[key] : all)));
// What the office's server or a provider answered, in the person's language where the office knows the sentence.
const heard = text => (globalThis.VOI18n?.said ? globalThis.VOI18n.said(text) : String(text ?? ''));

// (the agent's own folder is named by the office; a connected one by the person)
const rootName = root => (root.kind === 'home' ? say(root.label) : root.label);

/** Whether a stored tab was opened by an agent's step, not by a person. */
export const openedByTool = tab => /^tool:/.test(String(tab?.source || '')) && ['file', 'url'].includes(tab.kind);

// Pixel icons from the shared sprite (index.html <symbol id="i-*">), never emoji (UI-07).
const KIND_ICONS = Object.freeze({
  browser: 'globe', url: 'link', html: 'code', image: 'image', pdf: 'note',
  video: 'film', audio: 'music', markdown: 'note', code: 'code', text: 'file', file: 'file', document: 'note',
});
const ICON_NAMES = new Set([...Object.values(KIND_ICONS), 'edit', 'monitor', 'folder', 'warn', 'hourglass', 'clock', 'book', 'sparkle', 'save']);
function iconHtml(name, cls = '') {
  const id = ICON_NAMES.has(name) ? name : 'file';
  return `<svg class="vo-icon${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false"><use href="#i-${id}"/></svg>`;
}
const kindIcon = kind => iconHtml(KIND_ICONS[kind] || 'file');

function asObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length > 200000) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function firstString(source, keys) {
  if (!source || typeof source !== 'object') return '';
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function basename(value) {
  const clean = String(value || '').replace(/[?#].*$/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  return clean.split('/').pop() || clean || 'Preview';
}

function safeHttpUrl(value) {
  try {
    const parsed = new URL(String(value || ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function extractPatchPath(value) {
  const text = typeof value === 'string' ? value : '';
  const match = text.match(/^\*\*\* (?:Add|Update) File:\s*(.+)$/m);
  return match ? match[1].trim() : '';
}

function extractResultPath(value) {
  const object = asObject(value);
  const direct = firstString(object, PATH_KEYS);
  if (direct) return direct;
  const text = typeof value === 'string' ? value : '';
  const labeled = text.match(/(?:generated(?:\s+and\s+saved)?|saved|created|written|output)(?:\s+(?:to|at))?[:\s]+([^\n\r]+\.(?:html?|md|txt|json|ya?ml|toml|csv|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|css|svg|png|jpe?g|gif|webp|pdf|mp4|webm|mov|mp3|wav|ogg))\b/i);
  return labeled ? labeled[1].trim().replace(/^['"`]|['"`]$/g, '') : '';
}

export function normalizePreviewTarget(raw = {}) {
  const agentId = String(raw.agentId || raw.agent || '').trim();
  const requestedKind = String(raw.kind || raw.type || '').trim().toLowerCase();
  const path = String(raw.path || raw.file || '').trim();
  const url = safeHttpUrl(raw.url || (requestedKind === 'url' ? raw.target : ''));
  const kind = requestedKind === 'browser'
    ? 'browser'
    : (url ? 'url' : (path ? 'file' : requestedKind));
  if (!agentId || !['browser', 'url', 'file'].includes(kind)) return null;
  if ((kind === 'url' && !url) || (kind === 'file' && !path)) return null;
  const workdir = String(raw.workdir || raw.cwd || '').trim();
  const title = String(raw.title || raw.label || (kind === 'browser' ? 'Live Agent Browser' : basename(path || url))).trim();
  const normalized = {
    id: String(raw.id || '').trim(),
    agentId,
    kind,
    path: kind === 'file' ? path : '',
    workdir: kind === 'file' ? workdir : '',
    url: kind === 'url' ? url : '',
    title: title || 'Preview',
    source: String(raw.source || 'agent').trim(),
    createdAt: raw.createdAt || new Date().toISOString(),
  };
  const rootId = String(raw.rootId || '').trim();
  const savedId = String(raw.savedId || '').trim();
  if (rootId) normalized.rootId = rootId;
  const activityId = String(raw.activityId || '').trim();
  if (activityId && !rootId) normalized.activityId = activityId;
  if (savedId) normalized.savedId = savedId;
  if (raw.workspaceOnly) normalized.workspaceOnly = true;
  const publicationSerial = Number(raw.publicationSerial || raw.serial || 0);
  if (Number.isSafeInteger(publicationSerial) && publicationSerial > 0) normalized.publicationSerial = publicationSerial;
  const runId = String(raw.runId || '').trim();
  const sessionKey = String(raw.sessionKey || '').trim();
  if (runId) normalized.runId = runId;
  if (sessionKey) normalized.sessionKey = sessionKey;
  return normalized;
}

export function previewTargetKey(target) {
  if (!target) return '';
  if (target.kind === 'browser') return `${target.agentId}:browser`;
  if (target.kind === 'url') return `${target.agentId}:url:${target.url}`;
  if (target.savedId) return `${target.agentId}:saved:${target.savedId}`;
  if (target.rootId) return `${target.agentId}:file:${target.rootId}:${target.path}`;
  return `${target.agentId}:file:${target.workdir || ''}:${target.path}`;
}

/** The files the live bubbles show, from what the server says agents work on now or finished a moment ago: [{ key, agentId, file }], the
 *  oldest first. dismissed: files a person closed, until the agent touches them again. */
export function liveFileEntries(agents = [], dismissed = new Map()) {
  const out = [];
  for (const row of agents) {
    if (!row?.working && Number(row?.quietMs || 0) > BUBBLE_QUIET_MS) continue;
    for (const file of Array.isArray(row?.files) ? row.files : []) {
      if (!row.agentId || !file?.rootId || !file.path) continue;
      const key = previewTargetKey({ agentId: row.agentId, kind: 'file', rootId: file.rootId, path: file.path });
      if ((dismissed.get(key) || 0) < Number(file.touch || 0)) out.push({ key, agentId: row.agentId, file });
    }
  }
  return out.sort((a, b) => Number(a.file.touch) - Number(b.file.touch));
}

/** The first line where a text differs from what it was, counted from 0; -1: it is the same. */
export function firstChangedLine(before = '', after = '') {
  if (before === after) return -1;
  let at = 0;
  const end = Math.min(before.length, after.length);
  while (at < end && before[at] === after[at]) at++;
  return after.slice(0, at).split('\n').length - 1;
}

export function previewTargetsForAgent(targets = [], agentId = '') {
  const normalizedAgentId = String(agentId || '');
  return targets.filter(target => String(target?.agentId || '') === normalizedAgentId);
}

export function previewTargetEvictionIndex(targets = [], agentId = '', perAgentLimit = MAX_TARGETS_PER_AGENT, totalLimit = MAX_TARGETS_TOTAL) {
  const normalizedAgentId = String(agentId || '');
  const agentTargets = previewTargetsForAgent(targets, normalizedAgentId);
  if (agentTargets.length > Math.max(1, Number(perAgentLimit) || MAX_TARGETS_PER_AGENT)) {
    return targets.findIndex(target => String(target?.agentId || '') === normalizedAgentId);
  }
  return targets.length > Math.max(1, Number(totalLimit) || MAX_TARGETS_TOTAL) ? 0 : -1;
}

export function resolveAgentPreviewTarget(targets = [], agentId = '', preferredKey = '') {
  const agentTargets = previewTargetsForAgent(targets, agentId);
  if (!agentTargets.length) return null;
  return agentTargets.find(target => previewTargetKey(target) === preferredKey) || agentTargets[agentTargets.length - 1];
}

export function normalizePreviewClientState(value = {}) {
  const source = asObject(value);
  const hiddenBubbleAgents = Array.from(new Set(
    (Array.isArray(source.hiddenBubbleAgents) ? source.hiddenBubbleAgents : [])
      .map(agentId => String(agentId || '').trim())
      .filter(Boolean),
  )).slice(0, 100);
  const dismissals = source.dismissedPublications && typeof source.dismissedPublications === 'object'
    ? source.dismissedPublications
    : {};
  const dismissedPublications = {};
  for (const [key, value] of Object.entries(dismissals).slice(-PREVIEW_DISMISSAL_LIMIT)) {
    const serial = Number(value);
    if (key && Number.isSafeInteger(serial) && serial > 0) dismissedPublications[key] = serial;
  }
  return { hiddenBubbleAgents, dismissedPublications };
}

export function shouldReplayPublishedPreview(record = {}, dismissedPublications = {}) {
  const serial = Number(record.serial || 0);
  const target = normalizePreviewTarget({
    ...(record.target && typeof record.target === 'object' ? record.target : record),
    publicationSerial: serial,
    createdAt: record.createdAt || record.target?.createdAt,
  });
  if (!target) return false;
  return !Number.isSafeInteger(serial)
    || serial <= 0
    || serial > Number(dismissedPublications?.[previewTargetKey(target)] || 0);
}

export function normalizePreviewBubbleSettings(value = {}) {
  const display = normalizeChatBubbleDisplaySettings(value);
  const rawZoom = value?.contentZoom === null || value?.contentZoom === ''
    ? Number.NaN
    : Number(value?.contentZoom);
  const contentZoom = Number.isFinite(rawZoom)
    ? Math.max(PREVIEW_CONTENT_ZOOM_MIN, Math.min(PREVIEW_CONTENT_ZOOM_MAX, Math.round(rawZoom)))
    : 100;
  return {
    displayMode: display.displayMode,
    size: display.size,
    contentZoom,
    live: value?.live !== false,   // (bubbles over the desks of agents at work)
  };
}

export function getPreviewBubbleDisplayScale(value = {}, cameraDistance = 40) {
  const settings = normalizePreviewBubbleSettings(value);
  const display = getChatBubbleDisplayScale(settings, cameraDistance);
  return {
    ...settings,
    baseScale: display.baseScale,
    zoomScale: display.zoomScale,
    transformScale: settings.displayMode === 'world' ? display.effectiveScale : 1,
    effectiveScale: display.effectiveScale,
  };
}

function previewRectsOverlap(first, second, gap = 0) {
  return first.left < second.left + second.width + gap
    && first.left + first.width + gap > second.left
    && first.top < second.top + second.height + gap
    && first.top + first.height + gap > second.top;
}

function previewRectContainsPoint(rect, point, padding = 0) {
  return point.x >= rect.left - padding
    && point.x <= rect.left + rect.width + padding
    && point.y >= rect.top - padding
    && point.y <= rect.top + rect.height + padding;
}

function previewOverlapArea(first, second, gap = 0) {
  const width = Math.max(0, Math.min(first.left + first.width, second.left + second.width + gap) - Math.max(first.left, second.left - gap));
  const height = Math.max(0, Math.min(first.top + first.height, second.top + second.height + gap) - Math.max(first.top, second.top - gap));
  return width * height;
}

/**
 * Deterministically keeps live Preview Bubbles apart without moving their desk
 * anchors. Earlier bubbles keep their preferred position; later bubbles try the
 * other anchor sides and then the nearest free viewport slot.
 */
export function resolvePreviewBubbleCollisionLayout(entries = [], bounds = {}, options = {}) {
  const gap = Math.max(0, Number(options.gap) || PREVIEW_BUBBLE_COLLISION_GAP);
  const padding = Math.max(0, Number(options.padding) || 8);
  const leftBound = Number(bounds.left) || 0;
  const topBound = Number(bounds.top) || 0;
  const rightBound = Math.max(leftBound, Number(bounds.right) || leftBound);
  const bottomBound = Math.max(topBound, Number(bounds.bottom) || topBound);
  const controls = entries.map(entry => ({
    x: Number.isFinite(Number(entry.controlX)) ? Number(entry.controlX) : Number(entry.anchorX) || 0,
    y: Number.isFinite(Number(entry.controlY)) ? Number(entry.controlY) : Number(entry.anchorY) || 0,
  }));
  const occupied = [];

  return entries.map(entry => {
    const width = Math.max(1, Number(entry.width) || 1);
    const height = Math.max(1, Number(entry.height) || 1);
    const anchorX = Number(entry.anchorX) || 0;
    const anchorY = Number(entry.anchorY) || 0;
    const controlX = Number.isFinite(Number(entry.controlX)) ? Number(entry.controlX) : anchorX;
    const controlY = Number.isFinite(Number(entry.controlY)) ? Number(entry.controlY) : anchorY;
    const minLeft = leftBound + padding;
    const maxLeft = Math.max(minLeft, rightBound - width - padding);
    const minTop = topBound + padding;
    const maxTop = Math.max(minTop, bottomBound - height - 32);
    const baseCandidates = [
      { placement: 'above', left: anchorX - width / 2, top: anchorY - height - 24 },
      { placement: 'right', left: controlX + 28, top: anchorY - height / 2 },
      { placement: 'left', left: controlX - width - 28, top: anchorY - height / 2 },
      { placement: 'below', left: anchorX - width / 2, top: controlY + 28 },
    ];
    const candidates = [];
    const seen = new Set();
    const append = candidate => {
      const left = Math.max(minLeft, Math.min(maxLeft, candidate.left));
      const top = Math.max(minTop, Math.min(maxTop, candidate.top));
      const signature = `${Math.round(left)}:${Math.round(top)}`;
      if (seen.has(signature)) return;
      seen.add(signature);
      candidates.push({ ...candidate, left, top, width, height });
    };

    // Preserve the established above/right/left/below behavior first.
    baseCandidates.forEach(append);
    // When desks are close together, fan bubbles along the edge that still
    // points back toward their assigned monitor.
    for (let step = 1; step <= Math.max(2, entries.length); step++) {
      for (const candidate of baseCandidates) {
        const horizontal = candidate.placement === 'above' || candidate.placement === 'below';
        const distance = (horizontal ? width : height) + gap;
        for (const direction of [-1, 1]) {
          append({
            ...candidate,
            left: candidate.left + (horizontal ? direction * distance * step : 0),
            top: candidate.top + (horizontal ? 0 : direction * distance * step),
          });
        }
      }
    }

    // Dense scenes get a bounded grid fallback, ordered by distance to the
    // assigned desk so bubbles do not jump to an arbitrary corner.
    const grid = [];
    const stepX = width + gap;
    const stepY = height + gap;
    for (let top = minTop; top <= maxTop + 0.5; top += stepY) {
      for (let left = minLeft; left <= maxLeft + 0.5; left += stepX) {
        grid.push({
          placement: left + width / 2 < controlX ? 'left' : 'right',
          left,
          top,
          distance: Math.hypot(left + width / 2 - anchorX, top + height / 2 - anchorY),
        });
      }
    }
    grid.sort((first, second) => first.distance - second.distance).forEach(append);

    const isClear = candidate => !occupied.some(rect => previewRectsOverlap(candidate, rect, gap))
      && !controls.some(point => previewRectContainsPoint(candidate, point, 8));
    let selected = candidates.find(isClear);
    if (!selected) {
      selected = candidates.reduce((best, candidate) => {
        const overlap = occupied.reduce((sum, rect) => sum + previewOverlapArea(candidate, rect, gap), 0);
        const blockedControl = controls.some(point => previewRectContainsPoint(candidate, point, 8)) ? width * height : 0;
        const score = overlap + blockedControl + Math.hypot(candidate.left + width / 2 - anchorX, candidate.top + height / 2 - anchorY) * 0.01;
        return !best || score < best.score ? { ...candidate, score } : best;
      }, null) || { ...baseCandidates[0], width, height };
    }
    const resolved = {
      id: entry.id,
      placement: selected.placement,
      left: selected.left,
      top: selected.top,
      width,
      height,
    };
    occupied.push(resolved);
    return resolved;
  });
}

export function classifyPreviewToolEvent(detail = {}) {
  const agentId = String(detail.agentId || '').trim();
  const tool = detail.tool && typeof detail.tool === 'object' ? detail.tool : {};
  const name = String(tool.name || detail.name || '').replace(/^functions\./, '').trim();
  const args = asObject(tool.arguments || tool.args || detail.arguments || {});
  const result = tool.result ?? detail.result ?? '';
  const phase = String(detail.phase || '').toLowerCase();
  const eventContext = {
    runId: String(detail.runId || '').trim(),
    sessionKey: String(detail.sessionKey || '').trim(),
  };
  if (!agentId || !name || tool.error || detail.error) return null;

  if (BROWSER_TOOL_PATTERN.test(name)) {
    return normalizePreviewTarget({
      agentId,
      kind: 'browser',
      title: 'Live Agent Browser',
      source: `tool:${name}`,
      ...eventContext,
    });
  }

  const argUrl = safeHttpUrl(firstString(args, URL_KEYS));
  if (argUrl && (WEB_TOOL_PATTERN.test(name) || /preview|open/i.test(name))) {
    return normalizePreviewTarget({ agentId, kind: 'url', url: argUrl, title: basename(argUrl), source: `tool:${name}` });
  }

  if (!FILE_TOOL_PATTERN.test(name)) return null;
  let path = firstString(args, PATH_KEYS);
  if (!path) path = extractPatchPath(args.patch || args.input || args.value || '');
  if (!path && ['result', 'done', 'completed', 'complete'].includes(phase)) path = extractResultPath(result);
  if (!path) return null;
  if (safeHttpUrl(path)) {
    return normalizePreviewTarget({ agentId, kind: 'url', url: path, title: basename(path), source: `tool:${name}` });
  }
  return normalizePreviewTarget({
    agentId,
    kind: 'file',
    path,
    workdir: firstString(args, WORKDIR_KEYS),
    title: basename(path),
    source: `tool:${name}`,
  });
}

function previewViewportBounds() {
  const canvas = document.getElementById('officeCanvas');
  const rect = canvas?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  }
  return {
    left: Math.max(0, rect.left),
    top: Math.max(0, rect.top),
    right: Math.min(innerWidth, rect.right),
    bottom: Math.min(innerHeight, rect.bottom),
  };
}

function previewWindowBounds() {
  return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function sanitizeHtml(html, own = false) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('script, iframe, object, embed, base, meta[http-equiv], link[rel="preload"], link[rel="modulepreload"]').forEach(node => node.remove());
  for (const element of doc.querySelectorAll('*')) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith('on') || name === 'srcdoc' || /^(?:javascript|data:text\/html):/i.test(value)) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  // (the office's own words in a page its reader made: agent_pc_view.py)
  if (own) doc.querySelectorAll('[data-say]').forEach(node => { node.textContent = say(node.textContent); });
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob: http: https:; media-src data: blob:; style-src 'unsafe-inline'; font-src data:;">`;
  return `<!doctype html><html><head>${policy}${doc.head.innerHTML}</head><body>${doc.body.innerHTML}</body></html>`;
}

async function responseText(response) {
  if (!response.ok) {
    let message = `Preview request failed (${response.status})`;
    try {
      const payload = await response.json();
      message = payload?.error?.message || payload?.error || payload?.message || message;
    } catch { /* keep status */ }
    throw new Error(heard(message));
  }
  return response.text();
}

function makeEmptyState(message, icon = 'monitor') {
  const empty = document.createElement('div');
  empty.className = 'agent-preview-empty vo-empty';
  empty.innerHTML = `<span class="vo-empty-icon">${iconHtml(icon)}</span><strong>${escapeHtml(message)}</strong>`;
  return empty;
}

/** Where a file is: a folder of its agent's PC and the path in it. */
const placeOf = target => ({ rootId: target.rootId || target.place?.rootId || '', path: target.place?.path || target.path || '' });
function contentUrl(target, { route = 'content', ...flags } = {}) {
  if (!target?.descriptor) return '';
  const place = placeOf(target);
  const params = new URLSearchParams(target.savedId ? { savedId: target.savedId } : place);
  params.set('v', target.descriptor.version || '');
  for (const [key, on] of Object.entries(flags)) if (on) params.set(key, '1');
  return `/api/agent-pc/${encodeURIComponent(target.agentId)}/${route}?${params}`;
}
const sizeWords = n => { let v = Number(n) || 0, unit = 0; while (v >= 1024 && unit < 3) { v /= 1024; unit++; } return (unit ? v.toFixed(1) : v) + ' ' + ['bytes', 'KB', 'MB', 'GB'][unit]; };

export function createAgentPreviewHub({ resolveAnchor, fetchImpl = globalThis.fetch?.bind(globalThis), storage = null } = {}) {
  const panel = document.getElementById('agentPreviewPanel');
  const bubbleContainer = document.getElementById('previewBubbleContainer');
  if (!panel || !bubbleContainer || typeof resolveAnchor !== 'function' || typeof fetchImpl !== 'function') return null;

  const stage = panel.querySelector('.agent-preview-stage');
  const tabs = panel.querySelector('.agent-preview-tabs');
  const title = panel.querySelector('#agentPreviewPanelTitle');
  const meta = panel.querySelector('.agent-preview-meta');
  const refreshButton = panel.querySelector('[data-preview-action="refresh"]');
  const saveButton = panel.querySelector('[data-preview-action="save"]');
  const editButton = panel.querySelector('[data-preview-action="edit"]');
  const downloadButton = panel.querySelector('[data-preview-action="download"]');
  const openButton = panel.querySelector('[data-preview-action="open"]');
  const maximizeButton = panel.querySelector('[data-preview-action="maximize"]');
  const snapLeftButton = panel.querySelector('[data-preview-action="snap-left"]');
  const snapRightButton = panel.querySelector('[data-preview-action="snap-right"]');
  const closeButton = panel.querySelector('[data-preview-action="close"]');
  const identityName = panel.querySelector('[data-agent-pc-name]');
  const identityProvider = panel.querySelector('[data-agent-pc-provider]');
  const sectionButtons = [...panel.querySelectorAll('[data-agent-pc-section]')];
  const rootsContainer = panel.querySelector('[data-agent-pc-roots]');
  const connectForm = panel.querySelector('[data-agent-pc-connect-form]');
  const mappingSelect = panel.querySelector('[data-agent-pc-mapping]');
  const connectPath = panel.querySelector('[data-agent-pc-connect-path]');
  const connectLabel = panel.querySelector('[data-agent-pc-connect-label]');
  const connectHelp = panel.querySelector('[data-agent-pc-connect-help]');
  const panelSurface = document.createElement('div');
  panelSurface.className = 'agent-preview-render-surface';
  stage.replaceChildren(panelSurface);
  // (what a person should know of the file on show: deleted, cut short, changed while they edit it)
  const noticeBar = document.createElement('div');
  noticeBar.className = 'agent-pc-notice';
  noticeBar.setAttribute('role', 'status');
  noticeBar.hidden = true;
  stage.before(noticeBar);
  let clientStorage = storage;
  if (!clientStorage) {
    try { clientStorage = globalThis.localStorage; } catch { clientStorage = null; }
  }
  let restoredClientState = normalizePreviewClientState();
  try {
    restoredClientState = normalizePreviewClientState(clientStorage?.getItem(PREVIEW_CLIENT_STATE_STORAGE_KEY) || '');
  } catch {
    // Private browsing and locked-down embedded browsers can reject storage.
  }
  const targets = [];
  const bubbles = new Map();
  const bubbleActiveKeys = new Map();
  const hiddenBubbleAgents = new Set(restoredClientState.hiddenBubbleAgents);
  const dismissedPublications = new Map(Object.entries(restoredClientState.dismissedPublications));
  // Virtual Office is dependency-free in the browser. PDF previews use the
  // browser's native renderer, while these maps keep the shared lifecycle
  // cleanup paths compatible with the Virtual World implementation.
  const expandedPdfViews = new Map();
  const pdfDocumentCache = new Map();
  let previewBubbleSettings = normalizePreviewBubbleSettings();
  let activeKey = '';
  let currentAgentId = '';
  let currentSection = 'recent';
  let screenView = null;   // the live screen (provider layer) while the Screen section shows: { agentId, el, destroy }
  const summaries = new Map();
  const restoredAgents = new Set();
  const treeCache = new Map();
  const agentViewStates = new Map();
  const stateSaveTimers = new Map();
  let explicitCursor = 0;
  let destroyed = false;
  // what agents work on now (the server's word, agent_pc_live.py), whichever chat is open
  const live = { supported: false, serial: -1, agents: new Map() };
  const liveDismissed = new Map();   // a live file a person closed → the touch they saw
  const liveFollowed = new Map();    // agent → the touch its bubble last turned to
  let livePick = null;               // the live file a person chose to stay with: { agentId, key }
  let liveTarget = null;             // the file the Live section shows
  // edits: a file's key → { text, base, revision, changed }: kept while other files are looked at, until saved or dropped
  const drafts = new Map();
  let editing = '';

  function persistClientState() {
    const dismissedEntries = Array.from(dismissedPublications.entries()).slice(-PREVIEW_DISMISSAL_LIMIT);
    try {
      clientStorage?.setItem(PREVIEW_CLIENT_STATE_STORAGE_KEY, JSON.stringify({
        hiddenBubbleAgents: Array.from(hiddenBubbleAgents),
        dismissedPublications: Object.fromEntries(dismissedEntries),
      }));
    } catch {
      // Previewing must continue even when browser storage is unavailable.
    }
  }

  function rememberPublicationDismissal(target) {
    const serial = Number(target?.publicationSerial || 0);
    if (!target || !Number.isSafeInteger(serial) || serial <= 0) return;
    const key = previewTargetKey(target);
    const previous = Number(dismissedPublications.get(key) || 0);
    dismissedPublications.delete(key);
    dismissedPublications.set(key, Math.max(serial, previous));
    while (dismissedPublications.size > PREVIEW_DISMISSAL_LIMIT) {
      dismissedPublications.delete(dismissedPublications.keys().next().value);
    }
    persistClientState();
  }

  const controller = createBrowserWindowController({
    panel,
    dragHandle: panel.querySelector('.agent-preview-panel-header'),
    frame: stage,
    maximizeButton,
    resizeHandles: panel.querySelectorAll('[data-resize]'),
    getBounds: previewWindowBounds,
    minimumSize: { width: 520, height: 380 },
    // (a phone, or one held sideways: the window fills the screen, no moving, sizing or maximize: ui-modern.css, v08-office.css)
    isCompactLayout: () => matchMedia('(max-width: 640px), (max-height: 520px) and (pointer: coarse)').matches,
    windowLabel: 'Agent PC',
    bodyInteractionClass: 'preview-window-interacting',
  });

  function activeTarget() {
    const selected = targets.find(item => previewTargetKey(item) === activeKey);
    if (selected && (!currentAgentId || selected.agentId === currentAgentId)) return selected;
    const agentTargets = currentAgentId ? tabTargets(currentAgentId) : targets;
    return agentTargets[agentTargets.length - 1] || null;
  }

  /** The files a person has open in an agent's PC: not those only its live bubble shows. */
  function tabTargets(agentId) {
    return previewTargetsForAgent(targets, agentId).filter(target => !target.live || target.kept);
  }

  function bubbleTargetsForAgent(agentId) {
    return previewTargetsForAgent(targets, agentId).filter(target => !target.workspaceOnly);
  }

  function applyPreviewBubbleSettings(value) {
    previewBubbleSettings = normalizePreviewBubbleSettings(value);
    if (live.supported) syncLiveBubbles();
    updatePositions();
    return previewBubbleSettings;
  }

  async function loadPreviewBubbleSettings() {
    try {
      const response = await fetchImpl('/vo-config', { cache: 'no-store' });
      if (!response.ok) return;
      const config = await response.json();
      applyPreviewBubbleSettings(config?.office?.previewBubbles);
    } catch {
      // Keep backwards-compatible Consistent / Large / 100% defaults.
    }
  }

  function handleSettingsSaved(event) {
    applyPreviewBubbleSettings(event.detail?.config?.office?.previewBubbles);
  }

  function setSnapButtons(mode = null) {
    snapLeftButton?.setAttribute('aria-pressed', String(mode === 'left'));
    snapRightButton?.setAttribute('aria-pressed', String(mode === 'right'));
  }

  function browserFrame(viewerUrl, compact) {
    const frame = document.createElement('iframe');
    frame.className = compact ? 'agent-preview-browser agent-preview-compact-frame' : 'agent-preview-browser';
    frame.title = 'Live Agent Browser preview';
    frame.allow = 'autoplay; clipboard-read; clipboard-write; pointer-lock; keyboard-map';
    frame.src = buildBrowserViewerUrl(viewerUrl, location.href);
    frame.tabIndex = compact ? -1 : 0;
    return frame;
  }

  async function renderBrowser(container, compact) {
    container.replaceChildren(makeEmptyState('Connecting to Agent Browser…', 'globe'));
    try {
      const response = await fetchImpl('/browser-status', { cache: 'no-store' });
      const status = await response.json();
      if (!status.enabled || !status.viewerUrl) {
        container.replaceChildren(makeEmptyState(status.locked ? 'Agent Browser is locked' : 'Agent Browser is not configured', 'globe'));
        return;
      }
      container.replaceChildren(browserFrame(status.viewerUrl, compact));
    } catch (error) {
      container.replaceChildren(makeEmptyState(error.message || 'Agent Browser unavailable', 'warn'));
    }
  }

  function disposePdfDocument(key) {
    pdfDocumentCache.delete(key);
  }

  /** A file nothing here can show: what it is, and its download. */
  function fileCard(target, compact, why = '') {
    const { descriptor } = target, card = document.createElement('div');
    card.className = 'agent-pc-file-card';
    card.innerHTML = `<span class="vo-empty-icon">${kindIcon('file')}</span><strong>${escapeHtml(descriptor.name || target.title)}</strong><small>${escapeHtml(sizeWords(descriptor.size))}</small>`;
    if (compact) return card;
    const text = document.createElement('p');
    text.textContent = heard(why) || say('This kind of file has no preview. Download it to open it.');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = say('Download');
    button.addEventListener('click', () => downloadTarget(target));
    card.append(text, button);
    return card;
  }
  /** A file no browser shows (Word, Excel, an archive …), as the page the office made of it. */
  async function renderPage(container, target, compact) {
    if (!container.querySelector('iframe')) container.replaceChildren(makeEmptyState(say('Opening the file…'), 'hourglass'));
    const { version } = target.descriptor;
    try {
      const source = await responseText(await fetchImpl(contentUrl(target, { route: 'view' }), { cache: 'no-store' }));
      if (target.descriptor?.version !== version) return;
      const frame = document.createElement('iframe');
      frame.className = compact ? 'agent-preview-document agent-preview-compact-frame' : 'agent-preview-document';
      frame.title = target.title;
      frame.setAttribute('sandbox', '');
      frame.srcdoc = sanitizeHtml(source, true);
      frame.tabIndex = compact ? -1 : 0;
      container.replaceChildren(frame);
    } catch (error) {
      container.replaceChildren(fileCard(target, compact, error.message || ''));
    }
  }
  function downloadTarget(target) {
    const url = contentUrl(target, { download: true });
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = target.descriptor?.name || target.title || '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function renderFile(container, target, compact) {
    const descriptor = target.descriptor;
    if (!descriptor) {
      container.replaceChildren(makeEmptyState(target.error || say('Opening the file…'), target.error ? 'warn' : 'hourglass'));
      return;
    }
    const url = contentUrl(target);
    if (descriptor.view === 'none') { container.replaceChildren(fileCard(target, compact)); return; }
    if (descriptor.view === 'page') return renderPage(container, target, compact);
    if (descriptor.kind === 'image') {
      const image = document.createElement('img');
      image.className = 'agent-preview-image';
      image.alt = target.title;
      image.src = url;
      if (compact) {
        const scrollSurface = document.createElement('div');
        scrollSurface.className = 'agent-preview-compact-media-scroll';
        scrollSurface.appendChild(image);
        container.replaceChildren(scrollSurface);
      } else {
        container.replaceChildren(image);
      }
      return;
    }
    if (descriptor.kind === 'pdf') {
      const frame = document.createElement('iframe');
      frame.className = compact
        ? 'agent-preview-document agent-preview-pdf-frame agent-preview-compact-frame'
        : 'agent-preview-document agent-preview-pdf-frame';
      frame.title = `${target.title} PDF preview`;
      frame.src = url;
      frame.tabIndex = compact ? -1 : 0;
      container.replaceChildren(frame);
      return;
    }
    if (descriptor.kind === 'video') {
      const video = document.createElement('video');
      video.className = 'agent-preview-video';
      video.controls = !compact;
      video.muted = compact;
      video.autoplay = compact;
      video.loop = compact;
      video.playsInline = true;
      video.src = url;
      if (compact) {
        const scrollSurface = document.createElement('div');
        scrollSurface.className = 'agent-preview-compact-media-scroll';
        scrollSurface.appendChild(video);
        container.replaceChildren(scrollSurface);
      } else {
        container.replaceChildren(video);
      }
      return;
    }
    if (descriptor.kind === 'audio') {
      if (compact) {
        container.replaceChildren(makeEmptyState(target.title, 'music'));
      } else {
        const audio = document.createElement('audio');
        audio.className = 'agent-preview-audio';
        audio.controls = true;
        audio.src = url;
        container.replaceChildren(audio);
      }
      return;
    }

    try {
      const source = await responseText(await fetchImpl(descriptor.cut ? contentUrl(target, { head: true }) : url, { cache: 'no-store' }));
      if (target.descriptor !== descriptor && target.descriptor?.version !== descriptor.version) return;   // (it changed meanwhile: the newer one is drawn)
      if (descriptor.kind === 'html') {
        const frame = document.createElement('iframe');
        frame.className = compact ? 'agent-preview-document agent-preview-compact-frame' : 'agent-preview-document';
        frame.title = target.title;
        frame.setAttribute('sandbox', '');
        frame.srcdoc = sanitizeHtml(source);
        frame.tabIndex = compact ? -1 : 0;
        container.replaceChildren(frame);
        return;
      }
      if (descriptor.kind === 'markdown' && globalThis.marked?.parse) {
        const rendered = document.createElement('iframe');
        rendered.className = compact ? 'agent-preview-document agent-preview-compact-frame' : 'agent-preview-document';
        rendered.title = target.title;
        rendered.setAttribute('sandbox', '');
        rendered.srcdoc = sanitizeHtml(`<article class="markdown-body">${globalThis.marked.parse(source)}</article>`);
        rendered.tabIndex = compact ? -1 : 0;
        container.replaceChildren(rendered);
        return;
      }
      const was = container.firstElementChild, same = was?.matches?.('pre.agent-preview-source') && container.dataset.previewKey === previewTargetKey(target);
      const pre = same ? was : document.createElement('pre');
      const before = same ? container._previewText || '' : source;
      // (a bubble shows the piece an agent just wrote, or the beginning)
      const line = firstChangedLine(before, source), lines = compact ? source.split('\n') : null;
      const from = compact && line > 12 ? line - 6 : 0;
      pre.className = `agent-preview-source language-${descriptor.language || 'text'}`;
      pre.textContent = compact ? (from ? '…\n' : '') + lines.slice(from).join('\n').slice(0, 3500) + (source.length > 3500 ? '\n…' : '') : source;
      container._previewText = source;
      container.dataset.previewKey = previewTargetKey(target);
      if (!same) container.replaceChildren(pre);
      else if (!compact && line >= 0 && container.dataset.followChanges === 'true') {
        // (the live view goes to where the agent just wrote)
        const spot = document.createRange(), textNode = pre.firstChild, offset = source.split('\n').slice(0, line).join('\n').length;
        if (textNode) {
          spot.setStart(textNode, Math.min(offset, textNode.length));
          const box = spot.getBoundingClientRect(), frame = container.getBoundingClientRect();
          container.scrollTo({ top: Math.max(0, container.scrollTop + box.top - frame.top - frame.height / 3), behavior: 'smooth' });
        }
        pre.classList.remove('is-changed'); void pre.offsetWidth; pre.classList.add('is-changed');
      }
    } catch (error) {
      container.replaceChildren(makeEmptyState(error.message || 'Could not load file', 'warn'));
    }
  }

  async function renderTarget(container, target, compact = false) {
    container._agentPreviewCleanup?.();
    container._agentPreviewCleanup = null;
    container.dataset.previewKind = target?.descriptor?.kind || target?.kind || '';
    if (!target) {
      container.replaceChildren(makeEmptyState('Agent work will appear here'));
      return;
    }
    if (target.kind === 'browser') return renderBrowser(container, compact);
    if (target.kind === 'url') {
      const frame = document.createElement('iframe');
      frame.className = compact ? 'agent-preview-document agent-preview-compact-frame' : 'agent-preview-document';
      frame.title = target.title;
      frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox', 'allow-forms allow-popups');
      frame.src = target.url;
      frame.tabIndex = compact ? -1 : 0;
      container.replaceChildren(frame);
      return;
    }
    return renderFile(container, target, compact);
  }

  async function askDescriptor(agentId, params) {
    const response = await fetchImpl(`/api/agent-pc/${encodeURIComponent(agentId)}/descriptor?${new URLSearchParams(params)}`, { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.ok) return data.preview;
    // (a refusal that stays true — no such place, a credential, too large — is asked again only now and then, not on
    //  every two-second refresh)
    throw Object.assign(new Error(heard(data?.error?.message || data?.error || data?.message || '') || `Preview request failed (${response.status})`),
      { settled: [400, 403, 404, 413, 415].includes(response.status), code: data?.error?.code || '' });
  }

  async function hydrateFileTarget(target) {
    if (target.kind !== 'file') return target;
    try {
      if (!target.savedId && !target.rootId && !target.place) {
        // (a path an agent or a chat named: the server says where it is, in a folder or on the agent's computer)
        const response = await fetchImpl(`/api/previews/descriptor?${new URLSearchParams({ agentId: target.agentId, path: target.path, workdir: target.workdir || '' })}`, { cache: 'no-store' });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) throw Object.assign(new Error(heard(data?.error?.message || data?.error || '') || `Preview request failed (${response.status})`), { settled: response.status < 500 });
        target.place = { rootId: data.preview.rootId || 'home', path: data.preview.path };
      }
      target.descriptor = await askDescriptor(target.agentId, target.savedId ? { savedId: target.savedId } : placeOf(target));
      target.title = target.title || target.descriptor.name;
      target.error = '';
      target.errorSettled = 0;
    } catch (error) {
      // (a file that was on show and is gone, or out of reach for a moment, stays on show as it was)
      if (target.descriptor && ['file_not_found', 'root_offline', 'unavailable', 'timeout'].includes(error.code)) {
        if (error.code === 'file_not_found') target.descriptor = { ...target.descriptor, gone: true, editable: false };
        target.errorSettled = Date.now();
        return target;
      }
      target.errorSettled = error.settled ? Date.now() : 0;
      target.descriptor = null;
      target.error = error.message || say('This file cannot be opened right now.');
    }
    return target;
  }

  /** Asks for a file's state again. Whoever asks (the bubble, the window, the clock), every place that shows it is told of a change. */
  async function refreshFileTarget(target) {
    const stateOf = () => `${target.descriptor?.version || ''}|${Boolean(target.descriptor?.gone)}|${target.error || ''}`, previous = stateOf();
    await hydrateFileTarget(target);
    if (destroyed || stateOf() === previous) return false;
    const key = previewTargetKey(target), inPanel = currentSection === 'preview' && activeKey === key && panel.style.display !== 'none';
    // (a file being edited is never redrawn under the person's hands: they are told that it changed)
    if (inPanel && editing === key) { noticeFor(target); if (!target.workspaceOnly) renderBubble(target.agentId); }
    else if (inPanel || target === liveTarget) renderAll();
    else renderAllBubbles();
    return true;
  }

  function bubbleTarget(agentId) {
    const target = resolveAgentPreviewTarget(bubbleTargetsForAgent(agentId), agentId, bubbleActiveKeys.get(agentId) || '');
    if (target) bubbleActiveKeys.set(agentId, previewTargetKey(target));
    else bubbleActiveKeys.delete(agentId);
    return target;
  }

  function renderBubbleTabs(state, agentId, selectedTarget) {
    const tabList = state.el.querySelector('.agent-preview-bubble-tabs');
    if (!tabList) return;
    tabList.replaceChildren();
    for (const target of bubbleTargetsForAgent(agentId)) {
      const key = previewTargetKey(target);
      const item = document.createElement('div');
      item.className = 'agent-preview-bubble-tab-item';
      item.dataset.active = String(key === previewTargetKey(selectedTarget));
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'agent-preview-bubble-tab';
      tab.dataset.active = item.dataset.active;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(key === previewTargetKey(selectedTarget)));
      tab.title = target.title;
      tab.innerHTML = `<span aria-hidden="true">${kindIcon(target.descriptor?.kind || target.kind)}</span><strong>${escapeHtml(target.title)}</strong>`;
      tab.addEventListener('click', event => {
        event.stopPropagation();
        bubbleActiveKeys.set(agentId, key);
        activeKey = key;
        renderBubble(agentId);
        if (panel.style.display !== 'none') renderPanel();
      });
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'agent-preview-bubble-tab-close';
      close.textContent = '×';
      close.title = `Close ${target.title}`;
      close.setAttribute('aria-label', `Close ${target.title} preview`);
      close.addEventListener('click', event => {
        event.stopPropagation();
        closeTarget(key);
      });
      item.append(tab, close);
      tabList.appendChild(item);
    }
    // (the file on show stays in sight when the tabs scroll sideways: the newest is last, past the edge)
    const shown = tabList.querySelector('.agent-preview-bubble-tab-item[data-active="true"]');
    if (shown) {
      const x = shown.offsetLeft - tabList.offsetLeft, w = shown.offsetWidth;
      if (x < tabList.scrollLeft) tabList.scrollLeft = Math.max(0, x - 5);
      else if (x + w > tabList.scrollLeft + tabList.clientWidth) tabList.scrollLeft = x + w - tabList.clientWidth + 5;
    }
  }

  function renderBubble(agentId) {
    const target = bubbleTarget(agentId);
    if (target && (target.pendingPreview || target.stale) && !hiddenBubbleAgents.has(agentId)) {
      delete target.pendingPreview; delete target.stale;
      refreshFileTarget(target).then(changed => { if (!destroyed && !changed) renderBubble(agentId); });
    }
    if (!target) {
      const staleState = bubbles.get(agentId);
      staleState?.el.querySelector('.agent-preview-bubble-stage')?._agentPreviewCleanup?.();
      staleState?.el.remove();
      bubbles.delete(agentId);
      bubbleActiveKeys.delete(agentId);
      return;
    }
    let state = bubbles.get(agentId);
    if (!state) {
      const el = document.createElement('div');
      el.className = 'agent-preview-bubble';
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.innerHTML = `
        <div class="agent-preview-bubble-head"><span class="agent-preview-live-dot"></span><strong></strong><span class="agent-preview-count"></span><button class="agent-preview-bubble-open" type="button" aria-label="Open Agent PC" title="Open Agent PC"><svg class="vo-icon" aria-hidden="true" focusable="false"><use href="#i-window"/></svg></button><button class="agent-preview-bubble-hide" type="button" aria-label="Hide preview bubble" title="Hide preview bubble">×</button></div>
        <div class="agent-preview-bubble-tabs" role="tablist" aria-label="Open previews"></div>
        <div class="agent-preview-bubble-stage"></div>
        <div class="agent-preview-bubble-tail"></div>`;
      const open = event => {
        if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
        if (event.target.closest('button')) return;
        event.preventDefault();
        openWindow(previewTargetKey(bubbleTarget(agentId)));
      };
      el.addEventListener('click', open);
      el.addEventListener('keydown', open);
      el.querySelector('.agent-preview-bubble-open').addEventListener('click', event => {
        event.stopPropagation();
        openWindow(previewTargetKey(bubbleTarget(agentId)));
      });
      el.querySelector('.agent-preview-bubble-hide').addEventListener('click', event => {
        event.stopPropagation();
        hideBubble(agentId);
      });
      const bubbleStage = el.querySelector('.agent-preview-bubble-stage');
      bubbleStage.addEventListener('click', event => {
        event.stopPropagation();
        openWindow(previewTargetKey(bubbleTarget(agentId)));
      });
      bubbleStage.addEventListener('pointerdown', event => event.stopPropagation());
      bubbleStage.addEventListener('wheel', event => event.stopPropagation(), { passive: true });
      bubbleContainer.appendChild(el);
      state = { el, renderedKey: '', renderedVersion: '', renderGeneration: 0 };
      bubbles.set(agentId, state);
    }
    const agentCount = bubbleTargetsForAgent(agentId).length;
    state.el.setAttribute('aria-label', `Open ${agentId} preview window`);
    state.el.querySelector('strong').innerHTML = `${kindIcon(target.descriptor?.kind || target.kind)} ${escapeHtml(target.title)}`;
    state.el.querySelector('.agent-preview-count').textContent = agentCount > 1 ? `${agentCount}` : say('LIVE');
    state.el.dataset.working = String(!target.live || Boolean(live.agents.get(agentId)?.working));
    renderBubbleTabs(state, agentId, target);
    const renderKey = previewTargetKey(target);
    const version = target.descriptor?.version || target.error || '';
    if (state.renderedKey !== renderKey || state.renderedVersion !== version) {
      state.renderedKey = renderKey;
      state.renderedVersion = version;
      const renderGeneration = ++state.renderGeneration;
      state.rendering = (state.rendering || 0) + 1;
      const settle = () => {
        state.rendering -= 1;
        if (state.renderGeneration === renderGeneration) return;
        // A newer render started while this one ran. Only when none is running any more may this one have drawn
        // last (an older file over the newer one): draw the current file once more. While one still runs it draws
        // last itself. (Re-rendering on every superseded finish made each run supersede the others: files opened
        // in quick succession kept the bubble rebuilding its frame and fetching the file, and it showed blank.)
        if (state.rendering > 0) return;
        state.renderedKey = '';
        renderBubble(agentId);
      };
      Promise.resolve(renderTarget(state.el.querySelector('.agent-preview-bubble-stage'), target, true)).then(settle, settle);
    }
  }

  function setBubbleVisibility(agentId, visible) {
    const agentTargets = bubbleTargetsForAgent(agentId);
    if (!agentTargets.length) return { agentId, visible: false, count: 0, reason: 'empty' };
    if (visible) hiddenBubbleAgents.delete(agentId);
    else hiddenBubbleAgents.add(agentId);
    persistClientState();
    renderBubble(agentId);
    const state = bubbles.get(agentId);
    if (!visible && state) state.el.style.display = 'none';
    if (visible) updatePositions();
    return { agentId, visible, count: agentTargets.length, reason: visible ? 'shown' : 'hidden' };
  }

  function showBubble(agentId) {
    return setBubbleVisibility(String(agentId || ''), true);
  }

  function hideBubble(agentId) {
    return setBubbleVisibility(String(agentId || ''), false);
  }

  function toggleBubble(agentId) {
    const normalizedAgentId = String(agentId || '');
    return setBubbleVisibility(normalizedAgentId, hiddenBubbleAgents.has(normalizedAgentId));
  }

  function relativeTime(value) {
    const epoch = Date.parse(value || '');
    if (!Number.isFinite(epoch)) return '';
    const seconds = Math.max(0, Math.round((Date.now() - epoch) / 1000));
    const words = new Intl.RelativeTimeFormat(globalThis.VOI18n?.language || 'en', { numeric: 'auto', style: 'narrow' });
    if (seconds < 60) return words.format(0, 'second');
    if (seconds < 3600) return words.format(-Math.floor(seconds / 60), 'minute');
    if (seconds < 86400) return words.format(-Math.floor(seconds / 3600), 'hour');
    return words.format(-Math.floor(seconds / 86400), 'day');
  }

  function showAgentPCToast(message, action = null) {
    panel.querySelector('.agent-pc-toast')?.remove();
    const toast = document.createElement('div');
    toast.className = 'agent-pc-toast';
    toast.textContent = message;
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action[0];
      button.addEventListener('click', () => { toast.remove(); action[1](); });
      toast.append(button);
    }
    panel.appendChild(toast);
    setTimeout(() => toast.remove(), action ? 12000 : 4200);
  }

  async function jsonRequest(url, options = {}) {
    const response = await fetchImpl(url, { cache: 'no-store', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(heard(data?.error?.message || data?.error || data?.message || '') || `Request failed (${response.status})`);
    }
    return data;
  }

  function serializableTabs(agentId) {
    return tabTargets(agentId).filter(target => target.kind !== 'browser').slice(-MAX_TARGETS_PER_AGENT).map(target => ({
      agentId: target.agentId,
      kind: target.kind,
      path: target.path || '',
      workdir: target.workdir || '',
      rootId: target.rootId || '',
      savedId: target.savedId || '',
      url: target.url || '',
      title: target.title,
      source: target.source || 'agent-pc-state',
      workspaceOnly: true,
    }));
  }

  function rememberAgentViewState(agentId = currentAgentId) {
    const normalizedAgentId = String(agentId || '');
    if (!normalizedAgentId) return null;
    const previous = agentViewStates.get(normalizedAgentId) || {};
    const selected = targets.find(target => target.agentId === normalizedAgentId && previewTargetKey(target) === activeKey);
    const state = {
      section: [...SECTIONS, 'preview'].includes(currentSection) ? currentSection : 'recent',
      activeKey: selected ? activeKey : (previous.activeKey || ''),
    };
    if (state.section === 'preview' && !state.activeKey) state.section = 'recent';
    agentViewStates.set(normalizedAgentId, state);
    return state;
  }

  function applyAgentViewState(agentId) {
    const state = agentViewStates.get(String(agentId || '')) || {};
    currentSection = [...SECTIONS, 'preview'].includes(state.section) ? state.section : 'recent';
    activeKey = typeof state.activeKey === 'string' ? state.activeKey : '';
    if (currentSection === 'preview' && !targets.some(target => target.agentId === agentId && previewTargetKey(target) === activeKey)) {
      currentSection = 'recent';
      activeKey = '';
    }
  }

  function scheduleAgentPCStateSave(agentId = currentAgentId) {
    const normalizedAgentId = String(agentId || '');
    if (!normalizedAgentId) return;
    if (normalizedAgentId === currentAgentId) rememberAgentViewState(normalizedAgentId);
    clearTimeout(stateSaveTimers.get(normalizedAgentId));
    const viewState = { ...(agentViewStates.get(normalizedAgentId) || { section: 'recent', activeKey: '' }) };
    const state = {
      section: viewState.section,
      activeKey: viewState.activeKey,
      tabs: serializableTabs(normalizedAgentId),
    };
    const timer = setTimeout(() => {
      stateSaveTimers.delete(normalizedAgentId);
      jsonRequest(`/api/agent-pc/${encodeURIComponent(normalizedAgentId)}/state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }),
      }).catch(() => {});
    }, 350);
    stateSaveTimers.set(normalizedAgentId, timer);
  }

  function updateAgentPCChrome(summary) {
    const profile = summary?.profile || {};
    const agentName = profile.name || currentAgentId || 'Agent';
    title.textContent = `${agentName}'s PC`;
    if (identityName) identityName.textContent = agentName;
    if (identityProvider) identityProvider.textContent = [profile.providerKind || 'Agent', profile.archived ? say('Archived') : ''].filter(Boolean).join(' · ');
    for (const section of ['recent', 'sources', 'outputs', 'saved']) {
      const count = panel.querySelector(`[data-agent-pc-count="${section}"]`);
      if (count) {
        const n = (summary?.[section] || []).length;
        count.textContent = String(n);
        count.dataset.zero = String(n === 0);
      }
    }
    updateLiveButton();
    // (an OpenClaw or Hermes agent on the provider layer: its live screen — Hermes' own desktop, OpenClaw's browser)
    const screenKind = layerScreenKind(currentAgentId);
    const screenButton = sectionButtons.find(button => button.dataset.agentPcSection === 'screen');
    if (screenButton) {
      screenButton.hidden = !screenKind;
      const label = screenButton.querySelector('[data-agent-pc-screen-label]');
      if (label) label.textContent = screenKind === 'browser' ? 'Browser' : 'Screen';
    }
    if (!screenKind && currentSection === 'screen') currentSection = 'recent';
    sectionButtons.forEach(button => button.classList.toggle('active', button.dataset.agentPcSection === currentSection));
    const connect = panel.querySelector('[data-agent-pc-action="connect"]');
    if (connect) connect.hidden = !summary?.capabilities?.connectFolder;
    if (rootsContainer) rootsContainer.dataset.heading = say('Connected folders');
    renderAgentPCRoots(summary);
  }

  function layerScreenKind(agentId) {
    try { return window.voPL?.screenKind?.(agentId) || null; } catch { return null; }
  }

  function dropScreen() {
    const view = screenView;
    screenView = null;
    try { view?.destroy?.(); } catch { /* already gone */ }
  }

  function renderScreen() {
    if (screenView && screenView.agentId === currentAgentId && panelSurface.contains(screenView.el)) return;
    dropScreen();
    const el = document.createElement('div');
    el.className = 'agent-pc-screen';
    panelSurface.replaceChildren(el);
    const mounted = window.voPL?.mountScreen?.(el, currentAgentId);
    if (!mounted) {
      panelSurface.replaceChildren(makeEmptyState('This agent has no live screen here.', 'monitor'));
      return;
    }
    screenView = { agentId: currentAgentId, el, destroy: () => mounted.destroy() };
  }

  const folderRoots = summary => (summary?.roots || []).filter(root => root.id !== COMPUTER_ROOT);
  /** Whether a remembered file's folder is still one of the agent's (its own computer is, while it can be asked). */
  const knownRoot = (summary, rootId) => !rootId || (rootId === COMPUTER_ROOT ? summary?.capabilities?.computer !== false : (summary?.roots || []).some(root => root.id === rootId));
  function renderAgentPCRoots(summary) {
    if (!rootsContainer) return;
    rootsContainer.replaceChildren();
    for (const root of folderRoots(summary)) {
      const row = document.createElement('div');
      row.className = 'agent-pc-root-row';
      row.dataset.online = String(Boolean(root.online));
      row.title = root.displayPath || root.label;
      row.innerHTML = `<span class="agent-pc-root-status"></span><strong>${escapeHtml(rootName(root))}</strong>`;
      row.addEventListener('click', () => {
        currentSection = 'files';
        renderPanel();
      });
      if (root.kind === 'connected') {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'agent-pc-root-remove';
        remove.title = `Disconnect ${root.label}`;
        remove.setAttribute('aria-label', `Disconnect ${root.label}`);
        remove.textContent = '×';
        remove.addEventListener('click', event => {
          event.stopPropagation();
          disconnectAgentPCRoot(root);
        });
        row.appendChild(remove);
      } else {
        row.appendChild(document.createElement('span'));
      }
      rootsContainer.appendChild(row);
    }
  }

  // In-app confirm (window.VOUI, contract C3) with the native dialog as fallback.
  async function confirmAction(title, body, okLabel) {
    const ui = globalThis.VOUI;
    if (ui && typeof ui.confirm === 'function') {
      try { return Boolean(await ui.confirm({ title, body, okLabel, danger: true })); } catch { /* fall through */ }
    }
    return globalThis.confirm([title, body].filter(Boolean).join('\n\n'));
  }

  async function disconnectAgentPCRoot(root) {
    if (!root || root.kind !== 'connected') return;
    const owner = currentAgentId;
    if (!(await confirmAction(`Disconnect ${root.label}?`, 'Files will not be deleted.', 'Disconnect'))) return;
    if (owner !== currentAgentId) return;
    try {
      await jsonRequest(`/api/agent-pc/${encodeURIComponent(currentAgentId)}/roots/${encodeURIComponent(root.id)}`, { method: 'DELETE' });
      for (const key of [...treeCache.keys()]) if (key.startsWith(`${currentAgentId}:${root.id}:`)) treeCache.delete(key);
      for (const open of targets.filter(target => target.agentId === currentAgentId && target.rootId === root.id).map(previewTargetKey)) {
        closeTarget(open, { rememberDismissal: false, render: false });
      }
      await loadAgentPCSummary(currentAgentId, { force: true });
      renderPanel();
      scheduleAgentPCStateSave();
      showAgentPCToast(`${root.label} disconnected. No provider files were changed.`);
    } catch (error) { showAgentPCToast(error.message); }
  }

  async function loadAgentPCSummary(agentId, { force = false } = {}) {
    const normalizedAgentId = String(agentId || '').trim();
    if (!normalizedAgentId) return null;
    if (!force && summaries.has(normalizedAgentId)) return summaries.get(normalizedAgentId);
    const summary = await jsonRequest(`/api/agent-pc/${encodeURIComponent(normalizedAgentId)}`);
    summaries.set(normalizedAgentId, summary);
    let prunedInvalidRoot = false;
    if (!restoredAgents.has(normalizedAgentId)) {
      restoredAgents.add(normalizedAgentId);
      const state = summary.state && typeof summary.state === 'object' ? summary.state : {};
      for (const raw of (Array.isArray(state.tabs) ? state.tabs : []).slice(-MAX_TARGETS_PER_AGENT)) {
        // (up to 0.23.6 every file a step named got a tab of its own: the live view and Recent have those now)
        if ((raw?.kind === 'file' && !knownRoot(summary, raw.rootId)) || openedByTool(raw)) {
          prunedInvalidRoot = true;
          continue;
        }
        const target = normalizePreviewTarget({ ...raw, agentId: normalizedAgentId, workspaceOnly: true });
        if (!target || targets.some(item => previewTargetKey(item) === previewTargetKey(target))) continue;
        targets.push(target);
        // Restore tab labels only. Archived tabs may be stale or offline;
        // resolve a descriptor only for the file the person actually opens.
        if (target.kind === 'file') target.pendingPreview = true;
      }
      const restoredActiveKey = typeof state.activeKey === 'string'
        && targets.some(item => item.agentId === normalizedAgentId && previewTargetKey(item) === state.activeKey)
        ? state.activeKey
        : '';
      const restoredSection = SECTIONS.includes(state.section)
        ? state.section
        : (state.section === 'preview' && restoredActiveKey ? 'preview' : 'recent');
      agentViewStates.set(normalizedAgentId, { section: restoredSection, activeKey: restoredActiveKey });
    }
    for (const staleKey of targets
      .filter(target => target.agentId === normalizedAgentId && target.kind === 'file' && !target.live && !knownRoot(summary, target.rootId))
      .map(previewTargetKey)) {
      closeTarget(staleKey, { rememberDismissal: false, render: false });
      prunedInvalidRoot = true;
    }
    if (prunedInvalidRoot) {
      const viewState = agentViewStates.get(normalizedAgentId);
      if (viewState?.activeKey && !targets.some(item => item.agentId === normalizedAgentId && previewTargetKey(item) === viewState.activeKey)) {
        viewState.activeKey = '';
        if (viewState.section === 'preview') viewState.section = 'recent';
      }
      scheduleAgentPCStateSave(normalizedAgentId);
    }
    return summary;
  }

  function resourceTarget(item, section) {
    if (item.kind === 'url') return normalizePreviewTarget({
      agentId: currentAgentId, kind: 'url', url: item.url, title: item.title, source: `agent-pc:${section}`, workspaceOnly: true,
    });
    if (section === 'saved' && item.contentAvailable) return normalizePreviewTarget({
      agentId: currentAgentId, kind: 'file', path: item.path || item.title, savedId: item.id,
      title: item.title, source: 'agent-pc:saved', workspaceOnly: true,
    });
    if (item.kind === 'file' && item.rootId && item.path) return normalizePreviewTarget({
      agentId: currentAgentId, kind: 'file', path: item.path, rootId: item.rootId,
      title: item.title, source: `agent-pc:${section}`, workspaceOnly: true,
    });
    // (a row from before its place was known: the server looks for it when it is opened)
    if (item.kind === 'file' && item.openable && item.id) return normalizePreviewTarget({
      agentId: currentAgentId, kind: 'file', path: item.rawPath || item.title, activityId: item.id,
      title: item.title, source: `agent-pc:${section}`, workspaceOnly: true,
    });
    return null;
  }

  function renderResourceList(summary, section) {
    const items = summary?.[section] || [];
    const wrap = document.createElement('div');
    wrap.className = 'agent-pc-browser';
    const heading = section === 'recent' ? 'Recent work' : section[0].toUpperCase() + section.slice(1);
    wrap.innerHTML = `<div class="agent-pc-browser-header"><h2>${escapeHtml(heading)}</h2><small>${items.length === 1 ? '1 item' : `${items.length} items`}</small></div>`;
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'agent-pc-empty';
      empty.textContent = section === 'saved' ? 'Saved copies and bookmarks will appear here.' : 'No matching agent file or source activity has been recorded yet.';
      wrap.appendChild(empty);
      panelSurface.replaceChildren(wrap);
      return;
    }
    const list = document.createElement('div');
    list.className = 'agent-pc-resource-list';
    const history = document.createElement('details');
    history.className = 'agent-pc-history';
    const older = document.createElement('div');
    older.className = 'agent-pc-resource-list';
    for (const item of items) {
      const target = resourceTarget(item, section);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'agent-pc-resource-row';
      const kind = item.kind === 'url' ? 'url' : item.fileKind || (item.mimeType?.startsWith('image/') ? 'image' : 'file');
      row.innerHTML = `<span class="agent-pc-resource-icon">${kindIcon(kind)}</span><span class="agent-pc-resource-copy"><strong>${escapeHtml(item.title || item.path || item.url || 'Resource')}</strong><small>${escapeHtml(item.path || item.url || item.rawPath || (item.contentAvailable ? 'Saved copy' : 'Unavailable source'))}</small></span><span class="agent-pc-resource-time">${escapeHtml(relativeTime(item.lastSeenAt || item.createdAt))}</span>`;
      row.disabled = !target;
      if (!target) {
        row.title = say('Outside a connected folder · history only');
        row.querySelector('.agent-pc-resource-time').textContent = say('History only');
      } else if (item.state === 'gone') {
        row.classList.add('is-gone');
        row.querySelector('.agent-pc-resource-time').textContent = say('Deleted');
      }
      row.addEventListener('click', () => target ? openTarget(target, { showWindow: true }) : showAgentPCToast('Connect the containing folder to open this item.'));
      if (section === 'saved') {
        const savedRow = document.createElement('div');
        savedRow.className = 'agent-pc-saved-row';
        savedRow.appendChild(row);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'agent-pc-saved-remove';
        remove.title = `Remove saved copy of ${item.title || 'this item'}`;
        remove.setAttribute('aria-label', remove.title);
        remove.textContent = '×';
        remove.addEventListener('click', async () => {
          const owner = currentAgentId;
          if (!(await confirmAction(`Remove the saved copy of ${item.title || 'this item'}?`, "The provider's original file will not be changed.", 'Remove'))) return;
          if (owner !== currentAgentId) return;
          try {
            await jsonRequest(`/api/agent-pc/${encodeURIComponent(currentAgentId)}/saved/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
            if (owner !== currentAgentId) return;
            await loadAgentPCSummary(currentAgentId, { force: true });
            if (owner !== currentAgentId) return;
            for (const open of targets.filter(target => target.agentId === owner && target.savedId === item.id).map(previewTargetKey)) closeTarget(open, { rememberDismissal: false, render: false });
            renderPanel();
            scheduleAgentPCStateSave();
            showAgentPCToast('Saved copy removed. The provider original was not changed.');
          } catch (error) { showAgentPCToast(error.message); }
        });
        savedRow.appendChild(remove);
        list.appendChild(savedRow);
      } else {
        (target ? list : older).appendChild(row);
      }
    }
    wrap.appendChild(list);
    if (older.children.length) {
      const summaryLine = document.createElement('summary');
      summaryLine.textContent = say('History only') + ' · ' + older.children.length;
      history.append(summaryLine,older);
      history.open = !list.children.length;
      wrap.appendChild(history);
    }
    panelSurface.replaceChildren(wrap);
  }

  async function loadTreeDirectory(root, path, container) {
    const key = `${currentAgentId}:${root.id}:${path}`;
    container.innerHTML = '<div class="agent-pc-empty">Loading folder…</div>';
    try {
      let data = treeCache.get(key);
      if (!data) {
        data = await jsonRequest(`/api/agent-pc/${encodeURIComponent(currentAgentId)}/tree?${new URLSearchParams({ rootId: root.id, path })}`);
        treeCache.set(key, data);
      }
      container.replaceChildren();
      if (!data.entries.length) {
        container.innerHTML = '<div class="agent-pc-empty">This folder is empty.</div>';
        return;
      }
      for (const entry of data.entries) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'agent-pc-tree-row';
        row.innerHTML = `<span class="agent-pc-resource-icon">${entry.type === 'directory' ? iconHtml('folder') : kindIcon(entry.kind)}</span><strong>${escapeHtml(entry.name)}</strong><small>${entry.type === 'directory' ? '' : `${Math.max(1, Math.ceil((entry.size || 0) / 1024))} KB`}</small>`;
        container.appendChild(row);
        if (entry.type === 'directory') {
          const nested = document.createElement('div');
          nested.className = 'agent-pc-tree-nested';
          nested.hidden = true;
          container.appendChild(nested);
          row.addEventListener('click', async () => {
            nested.hidden = !nested.hidden;
            row.classList.toggle('is-open', !nested.hidden);
            if (!nested.hidden && !nested.dataset.loaded) {
              nested.dataset.loaded = 'true';
              await loadTreeDirectory(root, entry.path, nested);
            }
          });
        } else {
          row.addEventListener('click', () => openTarget({
            agentId: currentAgentId, kind: 'file', path: entry.path, rootId: root.id,
            title: entry.name, source: 'agent-pc:files', workspaceOnly: true,
          }, { showWindow: true }));
        }
      }
    } catch (error) {
      container.innerHTML = `<div class="agent-pc-empty">${escapeHtml(error.message)}</div>`;
    }
  }

  function renderFiles(summary) {
    const wrap = document.createElement('div');
    wrap.className = 'agent-pc-browser';
    wrap.innerHTML = `<div class="agent-pc-browser-header"><h2>Files</h2></div>`;
    const roots = folderRoots(summary);
    if (!roots.length) {
      wrap.innerHTML += '<div class="agent-pc-empty">No shared folders for this agent. ' + (summary?.capabilities?.connectFolder ? 'Connect an approved folder to browse its files.' : 'Shared folders need to be enabled on this connection. Recent work and saved items are still available.') + '</div>';
      panelSurface.replaceChildren(wrap);
      return;
    }
    for (const root of roots) {
      const details = document.createElement('details');
      details.className = 'agent-pc-tree-root';
      details.open = root.id === 'home';
      details.innerHTML = `<summary><span class="vo-status-dot${root.online ? ' is-on' : ''}" aria-hidden="true"></span> ${escapeHtml(rootName(root))}${root.online ? '' : ' · Offline'}</summary>`;
      const children = document.createElement('div');
      children.className = 'agent-pc-tree-children';
      if (root.kind === 'connected') {
        const disconnect = document.createElement('button');
        disconnect.type = 'button';
        disconnect.className = 'agent-pc-tree-disconnect';
        disconnect.textContent = say('Disconnect');
        disconnect.setAttribute('aria-label', `Disconnect ${root.label}`);
        disconnect.addEventListener('click', () => disconnectAgentPCRoot(root));
        details.appendChild(disconnect);
      }
      details.appendChild(children);
      wrap.appendChild(details);
      if (!root.online) children.innerHTML = '<div class="agent-pc-empty">Provider folder is currently offline.</div>';
      else if (details.open) {
        children.dataset.loaded = 'true';
        loadTreeDirectory(root, '', children);
      }
      details.addEventListener('toggle', () => {
        if (details.open && root.online && !children.dataset.loaded) {
          children.dataset.loaded = 'true';
          loadTreeDirectory(root, '', children);
        }
      });
    }
    panelSurface.replaceChildren(wrap);
  }

  function renderWorkspaceSection() {
    const summary = summaries.get(currentAgentId);
    if (!summary) {
      panelSurface.replaceChildren(makeEmptyState('Loading Agent PC…', 'hourglass'));
      return;
    }
    updateAgentPCChrome(summary);
    showNotice('');
    if (currentSection === 'live') { dropScreen(); renderLive(); return; }
    meta.textContent = summary.profile?.archived ? say('Archived files · Read only') :
      folderRoots(summary).some(root=>root.online) ? say('Connected folders') : summary.capabilities?.computer ? say('Files this agent worked on') : say('Activity and saved items · No shared folders online');
    if (currentSection === 'screen') { renderScreen(); return; }
    dropScreen();
    if (currentSection === 'files') renderFiles(summary);
    else renderResourceList(summary, currentSection);
  }

  let pcRequest = 0;
  async function openAgentPC(agentId, { targetKey = '', section = '' } = {}) {
    const nextAgentId = String(agentId || '').trim();
    if (!nextAgentId) return null;
    const request = ++pcRequest;
    if (currentAgentId && currentAgentId !== nextAgentId) {
      rememberAgentViewState(currentAgentId);
      scheduleAgentPCStateSave(currentAgentId);
    }
    const switchingAgent = currentAgentId !== nextAgentId;
    currentAgentId = nextAgentId;
    if (switchingAgent) {
      if (connectForm) connectForm.hidden = true;
      dropScreen();
      applyAgentViewState(currentAgentId);
    }
    let requestedSection = SECTIONS.includes(section) ? section : '';
    if (requestedSection) currentSection = requestedSection;
    panel.style.display = 'flex';
    panelSurface.replaceChildren(makeEmptyState('Loading Agent PC…', 'hourglass'));
    try {
      const pcSummary = await loadAgentPCSummary(currentAgentId, { force: true });
      if (request !== pcRequest) return null;
      const atWork = Boolean(live.agents.get(currentAgentId)?.files?.length);
      if (section === 'auto') requestedSection = atWork ? 'live' : folderRoots(pcSummary).some(r=>r.online) ? 'files' : 'recent';
      // (opened while its agent is at work: what it works on; else where the person left it)
      if (!requestedSection && !targetKey && switchingAgent) { applyAgentViewState(currentAgentId); if (atWork) requestedSection = 'live'; }
      if (requestedSection) {
        currentSection = requestedSection;
        activeKey = agentViewStates.get(currentAgentId)?.activeKey || '';
      }
      if (targetKey) {
        activeKey = targetKey;
        currentSection = 'preview';
      }
      rememberAgentViewState(currentAgentId);
      renderPanel();
      requestAnimationFrame(() => controller.constrain());
      return summaries.get(currentAgentId);
    } catch (error) {
      if (request !== pcRequest) return null;
      title.textContent = `${currentAgentId}'s PC`;
      meta.textContent = 'Agent PC unavailable';
      panelSurface.replaceChildren(makeEmptyState(error.message || 'Agent PC unavailable', 'warn'));
      return null;
    }
  }

  function renderTabs() {
    const at = tabs.scrollLeft;
    tabs.replaceChildren();
    for (const target of (currentAgentId ? tabTargets(currentAgentId) : [])) {
      const key = previewTargetKey(target);
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'agent-preview-tab';
      tab.dataset.active = String(key === activeKey);
      tab.title = target.path || target.url || target.title;
      tab.innerHTML = `<span>${kindIcon(target.descriptor?.kind || target.kind)} ${isDirty(key) ? '• ' : ''}${escapeHtml(target.title)}</span><span class="agent-preview-tab-close" aria-label="Close preview">×</span>`;
      tab.addEventListener('click', event => {
        if (event.target.closest('.agent-preview-tab-close')) {
          closeTab(key);
          return;
        }
        activeKey = key;
        currentSection = 'preview';
        renderPanel();
        scheduleAgentPCStateSave();
      });
      tabs.appendChild(tab);
    }
    // (the strip stays where it was; the open one is in sight, also when it is the newest, past the edge)
    tabs.scrollLeft = at;
    const open = currentSection === 'preview' ? tabs.querySelector('[data-active="true"]') : null;
    if (open) tabs.scrollLeft = Math.max(open.offsetLeft - tabs.offsetLeft + open.offsetWidth - tabs.clientWidth + 9, Math.min(tabs.scrollLeft, open.offsetLeft - tabs.offsetLeft - 9));
  }

  function renderPanel() {
    const target = activeTarget();
    if (currentSection === 'preview' && !target) currentSection = 'recent';
    const summary = summaries.get(currentAgentId);
    updateAgentPCChrome(summary);
    if (target && currentSection === 'preview') {
      activeKey = previewTargetKey(target);
      if (target.pendingPreview) {
        delete target.pendingPreview;
        hydrateFileTarget(target).then(() => {
          if (currentSection === 'preview' && activeTarget() === target && panel.style.display !== 'none') renderPanel();
        });
      }
    }
    const shown = shownTarget(), file = shown?.kind === 'file' ? shown : null;
    openButton.disabled = !shown;
    saveButton.disabled = !(shown && shown.kind !== 'browser');
    if (editButton) {
      editButton.disabled = !file?.descriptor?.editable;
      editButton.title = heard(file?.descriptor?.why) || say('Edit');
      editButton.setAttribute('aria-pressed', String(Boolean(editing) && currentSection === 'preview' && editing === activeKey));
    }
    if (downloadButton) downloadButton.disabled = !file?.descriptor;
    refreshButton.disabled = !currentAgentId;
    renderTabs();
    panelSurface.hidden = false;
    if (currentSection === 'preview' && target) {
      dropScreen();
      meta.textContent = metaOf(target);
      meta.title = heard(target.descriptor?.why);
      panelSurface.dataset.followChanges = 'false';
      if (editing === activeKey && drafts.has(activeKey)) { renderEditor(target); return; }
      noticeFor(target);
      renderTarget(panelSurface, target, false);
    } else {
      renderWorkspaceSection();
    }
  }

  function renderAllBubbles() {
    const withBubble = new Set(targets.filter(item => !item.workspaceOnly).map(item => item.agentId));
    for (const agentId of [...bubbles.keys()]) if (!withBubble.has(agentId)) renderBubble(agentId);
    for (const agentId of withBubble) renderBubble(agentId);
  }

  function renderAll() {
    renderAllBubbles();
    if (panel.style.display !== 'none') renderPanel();
  }

  function closeTarget(key, { rememberDismissal = true, render = true } = {}) {
    const index = targets.findIndex(item => previewTargetKey(item) === key);
    if (index < 0) return;
    const [removed] = targets.splice(index, 1);
    if (rememberDismissal) rememberPublicationDismissal(removed);
    if (rememberDismissal && removed.live) liveDismissed.set(key, Number(removed.touch || 0));
    drafts.delete(key);
    if (editing === key) editing = '';
    expandedPdfViews.get(key)?.destroy();
    expandedPdfViews.delete(key);
    disposePdfDocument(key);
    const removedViewState = agentViewStates.get(removed.agentId);
    if (removedViewState?.activeKey === key) {
      const remainingForAgent = previewTargetsForAgent(targets, removed.agentId);
      removedViewState.activeKey = previewTargetKey(remainingForAgent[remainingForAgent.length - 1] || null);
      if (!removedViewState.activeKey && removedViewState.section === 'preview') removedViewState.section = 'recent';
    }
    if (currentAgentId === removed.agentId && activeKey === key) {
      const remainingForAgent = previewTargetsForAgent(targets, removed.agentId);
      activeKey = previewTargetKey(remainingForAgent[remainingForAgent.length - 1] || null);
      if (!activeKey && currentAgentId === removed.agentId) currentSection = 'recent';
    }
    if (bubbleActiveKeys.get(removed.agentId) === key) {
      const replacement = resolveAgentPreviewTarget(targets, removed.agentId);
      if (replacement) bubbleActiveKeys.set(removed.agentId, previewTargetKey(replacement));
      else bubbleActiveKeys.delete(removed.agentId);
    }
    scheduleAgentPCStateSave(removed.agentId);
    if (!render) return removed;
    renderBubble(removed.agentId);
    renderAll();
    return removed;
  }

  function closeWindow() {
    ++pcRequest;
    panel.style.display = 'none';
    dropScreen();
    expandedPdfViews.forEach(view => view.deactivate());
    controller.setMaximized(false);
    controller.snap(null);
    setSnapButtons(null);
  }

  function openWindow(key = '') {
    const target = targets.find(item => previewTargetKey(item) === key) || activeTarget();
    if (target?.live) target.kept = true;   // (opened by a person: it stays open when the agent goes on)
    const agentId = target?.agentId || currentAgentId;
    if (key) activeKey = key;
    if (agentId) return openAgentPC(agentId, { targetKey: key || (target ? previewTargetKey(target) : '') });
    panel.style.display = 'flex';
    renderPanel();
    requestAnimationFrame(() => controller.constrain());
    return null;
  }

  async function openTarget(raw, { showWindow = false } = {}) {
    let normalized = normalizePreviewTarget(raw);
    if (!normalized) return null;
    if (normalized.activityId) {
      try {
        const found = await askDescriptor(normalized.agentId, { activityId: normalized.activityId });
        normalized = normalizePreviewTarget({ ...raw, activityId: '', rootId: found.rootId, path: found.path });
      } catch (error) { showAgentPCToast(error.message); return null; }
    }
    if (normalized.kind === 'browser') {
      const staleBrowserKeys = targets
        .filter(item => item.kind === 'browser' && item.agentId !== normalized.agentId)
        .map(previewTargetKey);
      for (const staleKey of staleBrowserKeys) {
        // The configured Agent Browser is a shared live viewer. Transfer that
        // single live preview to the agent whose tool event activated it.
        closeTarget(staleKey, { rememberDismissal: true, render: false });
      }
    }
    const key = previewTargetKey(normalized);
    let target = targets.find(item => previewTargetKey(item) === key);
    if (target) {
      Object.assign(target, normalized, { updatedAt: new Date().toISOString() });
      if (!normalized.workspaceOnly) delete target.workspaceOnly;
      else if (target.live) { delete target.workspaceOnly; target.kept = true; }
      targets.splice(targets.indexOf(target), 1);
      targets.push(target);
    } else {
      target = { ...normalized, updatedAt: new Date().toISOString() };
      targets.push(target);
      while (true) {
        const removeIndex = previewTargetEvictionIndex(targets, target.agentId);
        if (removeIndex < 0) break;
        const [removed] = targets.splice(removeIndex, 1);
        if (removed) {
          const removedKey = previewTargetKey(removed);
          expandedPdfViews.get(removedKey)?.destroy();
          expandedPdfViews.delete(removedKey);
          disposePdfDocument(removedKey);
          if (removedKey === activeKey) activeKey = '';
          const removedView = agentViewStates.get(removed.agentId);
          if (removedView?.activeKey === removedKey) {
            removedView.activeKey = '';
            if (removedView.section === 'preview') removedView.section = 'recent';
          }
          scheduleAgentPCStateSave(removed.agentId);
        }
      }
    }
    if (target.kind === 'file') await hydrateFileTarget(target);
    if (!target.workspaceOnly) bubbleActiveKeys.set(target.agentId, key);
    if (showWindow || currentAgentId === target.agentId) activeKey = key;
    renderAll();
    if (showWindow) {
      currentSection = 'preview';
      await openAgentPC(target.agentId, { targetKey: key });
    }
    if (target.workspaceOnly) scheduleAgentPCStateSave();
    return target;
  }

  async function refreshTarget(target = activeTarget()) {
    if (!target) return;
    if (target.kind === 'file') await hydrateFileTarget(target);
    renderAll();
  }

  async function pollExplicitTargets() {
    if (destroyed || document.visibilityState === 'hidden') return;
    try {
      const response = await fetchImpl(`/api/previews?after=${explicitCursor}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !data.ok) return;
      applyLive(data.live);
      for (const record of (data.previews || [])) {
        const serial = Number(record.serial) || 0;
        explicitCursor = Math.max(explicitCursor, serial);
        const dismissed = Object.fromEntries(dismissedPublications);
        if (!shouldReplayPublishedPreview(record, dismissed)) continue;
        await openTarget({
          ...(record.target || record),
          id: record.id || record.target?.id,
          createdAt: record.createdAt || record.target?.createdAt,
          publicationSerial: serial,
        });
      }
      explicitCursor = Math.max(explicitCursor, Number(data.cursor) || 0);
    } catch { /* explicit preview publishing is optional */ }
  }

  async function pollFileVersions() {
    if (destroyed || document.visibilityState === 'hidden') return;
    // Live preview bubbles keep following provider file changes. Agent PC tabs
    // are hydrated only while actively viewed so closed/background workspaces do
    // not become a permanent two-second filesystem poll (or repeatedly probe a
    // folder after the user disconnects it).
    const visibleBubbleKeys = new Set(bubbleActiveKeys.values());
    const fileTargets = targets.filter(item => {
      if (item.kind !== 'file' || item.savedId || item.pendingPreview) return false;
      const key = previewTargetKey(item);
      const visibleInBubble = !item.workspaceOnly && visibleBubbleKeys.has(key) && !hiddenBubbleAgents.has(item.agentId);
      const visibleInPC = panel.style.display !== 'none' && currentSection === 'preview' && key === activeKey;
      return visibleInBubble || visibleInPC;
    });
    if (liveTarget && currentSection === 'live' && panel.style.display !== 'none' && !fileTargets.includes(liveTarget)) fileTargets.push(liveTarget);
    for (const target of fileTargets) {
      if (target.error && target.errorSettled && Date.now() - target.errorSettled < 30000) continue;
      await refreshFileTarget(target);
    }
  }

  function updatePositions() {
    // Runs every drawn frame: with no preview bubble there is nothing to place,
    // so skip the canvas getBoundingClientRect (a forced layout per frame).
    if (!bubbles.size) return;
    const layouts = [];
    const bounds = previewViewportBounds();
    for (const [agentId, state] of bubbles) {
      if (hiddenBubbleAgents.has(agentId)) {
        state.el.style.display = 'none';
        continue;
      }
      const anchor = resolveAnchor(agentId);
      if (!anchor?.visible) {
        state.el.style.display = 'none';
        continue;
      }
      state.el.style.setProperty('--agent-preview-accent', anchor.color || '#ffd600');
      const display = getPreviewBubbleDisplayScale(previewBubbleSettings, anchor.cameraDistance);
      const compactLayout = matchMedia('(max-width: 640px)').matches;
      const baseWidth = compactLayout ? Math.min(220, Math.max(120, innerWidth - 20)) : Math.max(210, Math.min(innerWidth * 0.18, 270));
      const baseHeight = compactLayout ? 166 : Math.max(168, Math.min(innerWidth * 0.17, 210));
      const rigidWorldBubble = display.displayMode === 'world';
      const intrinsicWidth = Math.max(1, Math.round(baseWidth * (rigidWorldBubble ? 1 : display.baseScale)));
      const intrinsicHeight = Math.max(1, Math.round(baseHeight * (rigidWorldBubble ? 1 : display.baseScale)));
      const transformScale = Math.max(0.05, Number(display.transformScale) || 1);
      const contentZoom = display.contentZoom / 100;
      state.el.style.width = `${intrinsicWidth}px`;
      state.el.style.height = `${intrinsicHeight}px`;
      state.el.style.transformOrigin = 'top left';
      state.el.style.transform = transformScale === 1 ? '' : `scale(${transformScale})`;
      state.el.style.setProperty('--agent-preview-content-zoom', contentZoom.toFixed(3));
      const frameScale = Math.max(0.1, 0.6 * contentZoom);
      state.el.style.setProperty('--agent-preview-frame-scale', frameScale.toFixed(3));
      state.el.style.setProperty('--agent-preview-frame-size', `${(100 / frameScale).toFixed(3)}%`);
      state.el.dataset.displayMode = display.displayMode;
      state.el.dataset.displaySize = display.size;
      state.el.dataset.contentZoom = String(display.contentZoom);
      state.el.dataset.transformScale = transformScale.toFixed(4);
      const width = intrinsicWidth * transformScale;
      const height = intrinsicHeight * transformScale;
      const controlX = Number.isFinite(Number(anchor.controlX)) ? Number(anchor.controlX) : Number(anchor.x);
      const controlY = Number.isFinite(Number(anchor.controlY)) ? Number(anchor.controlY) : Number(anchor.y);
      layouts.push({
        id: agentId,
        state,
        width,
        height,
        anchorX: Number(anchor.x),
        anchorY: Number(anchor.y),
        controlX,
        controlY,
      });
    }

    const positions = resolvePreviewBubbleCollisionLayout(layouts, bounds);
    for (const position of positions) {
      const layout = layouts.find(item => item.id === position.id);
      const state = layout?.state;
      if (!state) continue;
      state.el.dataset.anchorPlacement = position.placement;
      state.el.style.left = `${Math.round(position.left)}px`;
      state.el.style.top = `${Math.round(position.top)}px`;
      state.el.style.display = 'flex';
    }
  }

  // ── the live view ──
  /** The file on show: a tab, or what the Live section follows. */
  function shownTarget() {
    if (currentSection === 'live') return liveTarget?.descriptor || liveTarget?.error ? liveTarget : null;
    return currentSection === 'preview' ? activeTarget() : null;
  }
  const metaOf = target => {
    const d = target.descriptor;
    return [d?.location || target.path || target.url || (target.kind === 'browser' ? say('Live desktop') : ''), d?.gone ? say('Deleted') : target.kind === 'file' && d && d.text && !d.editable ? say('Read only') : ''].filter(Boolean).join(' · ');
  };

  function showNotice(text, actions = []) {
    noticeBar.replaceChildren();
    noticeBar.hidden = !text;
    if (!text) return;
    const words = document.createElement('span');
    words.textContent = text;
    noticeBar.append(words, ...actions.map(([label, run]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', run);
      return button;
    }));
  }
  function noticeFor(target) {
    const d = target?.descriptor, draft = drafts.get(previewTargetKey(target));
    if (editing && editing === previewTargetKey(target) && draft) {
      if (d?.gone) return showNotice(say('This file was deleted while you were editing it. Your text is still here.'));
      if (d?.revision && d.revision !== draft.revision) return showNotice(say('This file was changed while you were editing it.'), [[say('Keep my text'), () => rebase(target)], [say('Take the new version'), () => dropDraft(target)]]);
      return showNotice('');
    }
    if (d?.gone) return showNotice(say('This file was deleted. This is the last version the office saw.'));
    if (d?.cut) return showNotice(say('Only the beginning of this file is shown.'), [[say('Download'), () => downloadTarget(target)]]);
    return showNotice('');
  }

  function updateLiveButton() {
    const button = sectionButtons.find(item => item.dataset.agentPcSection === 'live'), row = live.agents.get(currentAgentId);
    if (!button) return;
    button.dataset.working = String(Boolean(row?.working));
    const count = button.querySelector('b');
    if (count) { count.textContent = String(row?.files?.length || 0); count.dataset.zero = String(!row?.files?.length); }
  }

  /** What the server says agents work on now. */
  function applyLive(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.agents)) { live.supported = false; return; }
    const fresh = !live.supported || snapshot.serial !== live.serial, before = live.agents.get(currentAgentId);
    live.supported = true;
    live.serial = snapshot.serial;
    live.agents = new Map(snapshot.agents.map(row => [String(row.agentId), row]));
    syncLiveBubbles();   // (each time: a bubble goes by the clock)
    if (!fresh) return;
    if (panel.style.display === 'none' || !currentAgentId) return;
    updateLiveButton();
    if (currentSection === 'live') renderPanel();
    // (its lists follow, too)
    if ((live.agents.get(currentAgentId)?.files?.[0]?.touch || 0) !== (before?.files?.[0]?.touch || 0)) {
      const agentId = currentAgentId;
      loadAgentPCSummary(agentId, { force: true }).then(() => {
        if (agentId === currentAgentId && panel.style.display !== 'none' && ['recent', 'sources', 'outputs'].includes(currentSection)) renderPanel();
      }).catch(() => {});
    }
  }

  function syncLiveBubbles() {
    const wanted = previewBubbleSettings.live ? liveFileEntries([...live.agents.values()], liveDismissed) : [], keys = new Set(wanted.map(entry => entry.key));
    let changed = false;
    for (const target of targets.filter(item => item.live && !keys.has(previewTargetKey(item)))) {
      changed = true;
      if (target.kept) { delete target.live; delete target.kept; target.workspaceOnly = true; }
      else closeTarget(previewTargetKey(target), { rememberDismissal: false, render: false });
    }
    for (const { key, agentId, file } of wanted) {
      const known = targets.find(item => previewTargetKey(item) === key);
      if (known?.live && known.touch === file.touch) continue;
      changed = true;
      const target = known || { ...normalizePreviewTarget({ agentId, kind: 'file', rootId: file.rootId, path: file.path, title: file.title, source: 'live', runId: file.runId, sessionKey: file.sessionKey }), pendingPreview: true };
      if (known) {
        if (known.workspaceOnly) { delete known.workspaceOnly; known.kept = true; }
        known.stale = true;
        targets.splice(targets.indexOf(known), 1);
      }
      Object.assign(target, { live: true, touch: file.touch, op: file.op });
      targets.push(target);
      while (previewTargetEvictionIndex(targets, agentId) >= 0) {
        const old = targets.find(item => item.agentId === agentId && item !== target && !drafts.has(previewTargetKey(item))) || targets[previewTargetEvictionIndex(targets, agentId)];
        if (!old || old === target) break;
        closeTarget(previewTargetKey(old), { rememberDismissal: false, render: false });
      }
      // (the bubble turns to what the agent touched last)
      if (file.touch > (liveFollowed.get(agentId) || 0)) { liveFollowed.set(agentId, file.touch); bubbleActiveKeys.set(agentId, key); }
    }
    if (changed) renderAllBubbles();
  }

  function renderLive() {
    const row = live.agents.get(currentAgentId), files = row?.files || [];
    const picked = livePick?.agentId === currentAgentId ? files.find(file => liveKey(file) === livePick.key) : null;
    if (livePick && !picked) livePick = null;
    const file = picked || files[0] || null;
    let view = panelSurface.querySelector(':scope > .agent-pc-live');
    if (!view) {
      view = document.createElement('div');
      view.className = 'agent-pc-live';
      view.innerHTML = '<div class="agent-pc-live-head"><span class="agent-pc-live-state"></span><div class="agent-pc-live-files" role="tablist"></div></div><div class="agent-pc-live-stage"></div>';
      panelSurface.replaceChildren(view);
      liveTarget = null;
    }
    const stateLine = view.querySelector('.agent-pc-live-state'), list = view.querySelector('.agent-pc-live-files'), stageBox = view.querySelector('.agent-pc-live-stage');
    stateLine.dataset.working = String(Boolean(row?.working));
    stateLine.textContent = row?.working ? say('Working now') : files.length ? say('Just finished') : say('Not working right now');
    list.replaceChildren(...files.map(item => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'agent-pc-live-file';
      chip.setAttribute('role', 'tab');
      chip.setAttribute('aria-selected', String(item === file));
      chip.title = item.path;
      chip.innerHTML = `${iconHtml(item.op === 'write' ? 'edit' : 'book')}<span>${escapeHtml(item.title)}</span>`;
      chip.addEventListener('click', () => { livePick = item === files[0] ? null : { agentId: currentAgentId, key: liveKey(item) }; renderPanel(); });
      return chip;
    }));
    if (picked && picked !== files[0]) {
      const follow = document.createElement('button');
      follow.type = 'button';
      follow.className = 'agent-pc-live-follow';
      follow.textContent = say('Follow the agent');
      follow.addEventListener('click', () => { livePick = null; renderPanel(); });
      list.append(follow);
    }
    meta.textContent = file ? (liveTarget && previewTargetKey(liveTarget) === liveKey(file) ? metaOf(liveTarget) : file.path) : say('Files this agent opens or changes show up here at once');
    if (!file) {
      liveTarget = null;
      stageBox.replaceChildren(makeEmptyState(row?.working ? say('This agent is working. Its files show up here as soon as it opens or changes one.') : say('Nothing is being worked on right now.'), 'monitor'));
      return;
    }
    stageBox.dataset.followChanges = 'true';
    const key = liveKey(file);
    if (!liveTarget || previewTargetKey(liveTarget) !== key) {
      liveTarget = { ...normalizePreviewTarget({ agentId: currentAgentId, kind: 'file', rootId: file.rootId, path: file.path, title: file.title, source: 'live', workspaceOnly: true }), touch: 0 };
      stageBox.replaceChildren(makeEmptyState(say('Opening the file…'), 'hourglass'));
      view.dataset.drawn = '';
    }
    const target = liveTarget;
    if (target.touch !== file.touch) {
      target.touch = file.touch;
      hydrateFileTarget(target).then(() => { if (liveTarget === target && currentSection === 'live' && panel.style.display !== 'none') renderPanel(); });
    }
    const drawn = `${key}|${target.descriptor?.version || ''}|${Boolean(target.descriptor?.gone)}|${target.error || ''}`;
    if ((target.descriptor || target.error) && view.dataset.drawn !== drawn) {
      view.dataset.drawn = drawn;
      renderTarget(stageBox, target, false);
    }
    noticeFor(target);
  }
  const liveKey = file => previewTargetKey({ agentId: currentAgentId, kind: 'file', rootId: file.rootId, path: file.path });

  // ── editing ──
  const isDirty = key => { const draft = drafts.get(key); return Boolean(draft && draft.text !== draft.base); };
  async function startEditing() {
    let target = shownTarget();
    if (!target?.descriptor?.editable) return;
    if (currentSection === 'live') target = await openTarget({ ...target, live: undefined, workspaceOnly: true, source: 'agent-pc:live' }, { showWindow: true });
    if (!target) return;
    const key = previewTargetKey(target);
    if (editing === key) { stopEditing(); return; }
    if (!drafts.has(key)) {
      try {
        await hydrateFileTarget(target);
        if (!target.descriptor?.editable) { renderPanel(); return; }
        const { revision } = target.descriptor, text = await responseText(await fetchImpl(contentUrl(target), { cache: 'no-store' }));
        drafts.set(key, { text: text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, ''), base: text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, ''), revision });
      } catch (error) { showAgentPCToast(error.message); return; }
    }
    editing = key;
    activeKey = key;
    currentSection = 'preview';
    renderPanel();
    panelSurface.querySelector('textarea')?.focus();
  }
  /** Back to reading. Changes not saved stay with the file until it is closed. */
  function stopEditing() {
    if (!isDirty(editing)) drafts.delete(editing);
    editing = '';
    renderPanel();
  }
  function renderEditor(target) {
    const key = previewTargetKey(target), draft = drafts.get(key);
    let form = panelSurface.querySelector(':scope > .agent-pc-editor');
    if (form?.dataset.key !== key) {
      form = document.createElement('div');
      form.className = 'agent-pc-editor';
      form.dataset.key = key;
      form.innerHTML = '<textarea spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"></textarea><div class="agent-pc-editor-bar"><span></span><button type="button" data-do="cancel"></button><button type="button" class="is-main" data-do="save"></button></div>';
      const box = form.querySelector('textarea');
      box.setAttribute('aria-label', target.title);
      box.value = draft.text;
      let leaving = false;   // (Tab writes a tab; after Escape it moves on, as on any page)
      box.addEventListener('input', () => { const was = isDirty(key); drafts.get(key).text = box.value; if (was !== isDirty(key)) { renderTabs(); drawEditorBar(form, target); } });
      box.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); saveDraft(target); return; }
        if (event.key === 'Escape') { leaving = true; return; }
        if (event.key === 'Tab' && !event.shiftKey && !leaving) { event.preventDefault(); box.setRangeText('\t', box.selectionStart, box.selectionEnd, 'end'); box.dispatchEvent(new Event('input')); }
        leaving = false;
      });
      form.querySelector('[data-do="save"]').addEventListener('click', () => saveDraft(target));
      form.querySelector('[data-do="cancel"]').addEventListener('click', async () => {
        if (isDirty(key) && !(await confirmAction(say('Discard your changes?'), say('What you changed in {file} is lost.', { file: target.title }), say('Discard')))) return;
        drafts.delete(key);
        stopEditing();
      });
      panelSurface.replaceChildren(form);
    }
    const box = form.querySelector('textarea');
    if (box.value !== draft.text) box.value = draft.text;
    drawEditorBar(form, target);
    noticeFor(target);
  }
  function drawEditorBar(form, target) {
    const key = previewTargetKey(target), dirty = isDirty(key), saving = drafts.get(key)?.saving;
    form.querySelector('.agent-pc-editor-bar span').textContent = saving ? say('Saving…') : dirty ? say('Not saved yet') : say('No changes');
    const [cancel, save] = form.querySelectorAll('button');
    cancel.textContent = dirty ? say('Cancel') : say('Done');
    save.textContent = say('Save');
    save.disabled = !dirty || Boolean(saving);
  }
  const putFile = (target, content, revision) => jsonRequest(`/api/agent-pc/${encodeURIComponent(target.agentId)}/file`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...placeOf(target), content, revision }),
  });
  async function saveDraft(target) {
    const key = previewTargetKey(target), draft = drafts.get(key);
    if (!draft || draft.saving || !isDirty(key)) return;
    draft.saving = true;
    const text = draft.text, before = draft.base;
    renderPanel();
    try {
      const { preview } = await putFile(target, text, draft.revision);
      draft.saving = false;
      Object.assign(target, { descriptor: preview, error: '', errorSettled: 0 });
      Object.assign(draft, { base: text, revision: preview.revision });
      if (!isDirty(key)) { drafts.delete(key); if (editing === key) editing = ''; }
      renderAll();
      showAgentPCToast(say('{file} saved.', { file: target.title }), [say('Undo'), async () => {
        try {
          const back = await putFile(target, before, preview.revision);
          drafts.delete(key);
          target.descriptor = back.preview;
          renderAll();
          showAgentPCToast(say('{file} is as it was before.', { file: target.title }));
        } catch (error) { showAgentPCToast(error.message); }
      }]);
    } catch (error) {
      draft.saving = false;
      await hydrateFileTarget(target);
      renderPanel();
      showAgentPCToast(error.message);
    }
  }
  /** The person's text over the newer version: saving it then replaces that one. */
  async function rebase(target) {
    await hydrateFileTarget(target);
    const draft = drafts.get(previewTargetKey(target));
    if (draft && target.descriptor?.revision) draft.revision = target.descriptor.revision;
    renderPanel();
  }
  function dropDraft(target) {
    drafts.delete(previewTargetKey(target));
    editing = '';
    renderPanel();
    startEditing();
  }
  async function closeTab(key) {
    const target = targets.find(item => previewTargetKey(item) === key);
    if (isDirty(key) && !(await confirmAction(say('Discard your changes?'), say('What you changed in {file} is lost.', { file: target?.title || '' }), say('Discard')))) return;
    drafts.delete(key);
    if (target?.live) { delete target.kept; if (activeKey === key) { activeKey = ''; currentSection = 'live'; } renderAll(); scheduleAgentPCStateSave(target.agentId); return; }
    closeTarget(key);
  }
  function handleLeaving(event) {
    if ([...drafts.keys()].some(isDirty)) event.preventDefault();
  }
  function handleLanguage() {
    if (panel.style.display !== 'none') renderPanel();
  }

  function handleToolPreview(event) {
    const target = classifyPreviewToolEvent(event.detail || {});
    if (!target) return;
    // (the server tells itself which files agents work on, for every agent and whether its chat is open or not)
    if (live.supported && target.kind === 'file') return;
    openTarget(target);
    if (live.supported && target.kind === 'url') return;
    jsonRequest(`/api/agent-pc/${encodeURIComponent(target.agentId)}/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...target,
        toolName: event.detail?.tool?.name || '',
        phase: event.detail?.phase || '',
        sessionId: event.detail?.sessionKey || '',
        runId: event.detail?.runId || '',
      }),
    }).then(() => {
      if (summaries.has(target.agentId)) loadAgentPCSummary(target.agentId, { force: true });
    }).catch(() => {});
  }

  function handleExplicitPreview(event) {
    openTarget(event.detail || {}, { showWindow: Boolean(event.detail?.showWindow) });
  }

  async function refreshAgentPC() {
    if (!currentAgentId) return;
    for (const key of [...treeCache.keys()]) if (key.startsWith(`${currentAgentId}:`)) treeCache.delete(key);
    await loadAgentPCSummary(currentAgentId, { force: true });
    if (currentSection === 'preview') await refreshTarget();
    else if (currentSection === 'live' && liveTarget) await hydrateFileTarget(liveTarget);
    renderPanel();
  }

  async function saveActiveTarget() {
    const target = shownTarget();
    if (!target || target.kind === 'browser' || !currentAgentId) return;
    const owner = currentAgentId;
    try {
      let body;
      if (target.kind === 'url') {
        body = { kind: 'url', url: target.url, title: target.title };
      } else {
        let { rootId, path } = placeOf(target);
        if (!rootId) {
          const resolved = await jsonRequest(`/api/agent-pc/${encodeURIComponent(currentAgentId)}/activity`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: 'file', path: target.path, workdir: target.workdir || '', title: target.title,
              operation: 'source', toolName: 'agent_pc.save', source: 'agent-pc-ui',
            }),
          });
          rootId = resolved.rootId || '';
          path = resolved.path || '';
        }
        if (!rootId || !path) throw new Error('Connect the folder containing this file before saving a durable copy.');
        body = { kind: 'file', rootId, path, title: target.title };
      }
      if (owner !== currentAgentId) return;
      await jsonRequest(`/api/agent-pc/${encodeURIComponent(owner)}/saved`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (owner !== currentAgentId) return;
      await loadAgentPCSummary(owner, { force: true });
      if (owner !== currentAgentId) return;
      showAgentPCToast(`Saved a durable copy of ${target.title}.`);
      renderPanel();
    } catch (error) { showAgentPCToast(error.message); }
  }

  function openConnectForm() {
    const summary = summaries.get(currentAgentId);
    const mappings = summary?.mappings || [];
    if (!mappings.length) {
      showAgentPCToast('No approved folder mappings are configured. Add VO_AGENT_PC_PATH_MAPPINGS_JSON and expose the folder to the container or connector.');
      return;
    }
    mappingSelect.replaceChildren(...mappings.map(mapping => {
      const option = document.createElement('option');
      option.value = mapping.id;
      option.textContent = `${mapping.label}${mapping.online ? '' : ' (offline)'}`;
      option.disabled = !mapping.online;
      return option;
    }));
    connectHelp.textContent = 'Connecting adds a read-only view. It never moves or copies the folder.';
    connectForm.hidden = false;
  }

  async function connectFolder() {
    try {
      await jsonRequest(`/api/agent-pc/${encodeURIComponent(currentAgentId)}/roots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mappingId: mappingSelect.value, path: connectPath.value.trim(), label: connectLabel.value.trim() }),
      });
      connectForm.hidden = true;
      connectPath.value = '';
      connectLabel.value = '';
      await loadAgentPCSummary(currentAgentId, { force: true });
      currentSection = 'files';
      renderPanel();
      showAgentPCToast('Folder connected. Provider files remain read only.');
    } catch (error) {
      connectHelp.textContent = error.message;
    }
  }

  refreshButton?.addEventListener('click', refreshAgentPC);
  saveButton?.addEventListener('click', saveActiveTarget);
  editButton?.addEventListener('click', startEditing);
  downloadButton?.addEventListener('click', () => { const target = shownTarget(); if (target) downloadTarget(target); });
  openButton?.addEventListener('click', () => {
    const target = shownTarget();
    if (!target) return;
    if (target.kind === 'browser') {
      document.getElementById('browser-toggle')?.click();
      return;
    }
    const url = target.kind === 'url' ? target.url : contentUrl(target, target.descriptor?.view === 'page' && !target.descriptor.text ? { route: 'view' } : {});
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  });
  snapLeftButton?.addEventListener('click', () => setSnapButtons(controller.snap('left')));
  snapRightButton?.addEventListener('click', () => setSnapButtons(controller.snap('right')));
  closeButton?.addEventListener('click', closeWindow);
  sectionButtons.forEach(button => button.addEventListener('click', () => {
    currentSection = button.dataset.agentPcSection || 'recent';
    renderPanel();
    scheduleAgentPCStateSave();
  }));
  panel.querySelector('[data-agent-pc-action="connect"]')?.addEventListener('click', openConnectForm);
  panel.querySelector('[data-agent-pc-action="connect-save"]')?.addEventListener('click', connectFolder);
  panel.querySelector('[data-agent-pc-action="connect-cancel"]')?.addEventListener('click', () => { connectForm.hidden = true; });
  window.addEventListener('vo:agent-tool-preview', handleToolPreview);
  window.addEventListener('vo:open-agent-preview', handleExplicitPreview);
  window.addEventListener('vo:settings-saved', handleSettingsSaved);
  window.addEventListener('vo:languagechange', handleLanguage);
  window.addEventListener('beforeunload', handleLeaving);

  const explicitTimer = setInterval(pollExplicitTargets, PREVIEW_POLL_MS);
  const versionTimer = setInterval(pollFileVersions, FILE_VERSION_POLL_MS);
  loadPreviewBubbleSettings();
  pollExplicitTargets();

  const api = {
    open: (target, options) => openTarget(target, options),
    openPC: (agentId, options) => openAgentPC(agentId, options),
    closeWindow,
    close: closeTarget,
    openWindow,
    showBubble,
    hideBubble,
    toggleBubble,
    isBubbleVisible: agentId => bubbleTargetsForAgent(String(agentId || '')).length > 0 && !hiddenBubbleAgents.has(String(agentId || '')),
    getCurrentAgentId: () => currentAgentId,
    getVisibleBubbleRects: () => Array.from(bubbles.entries()).flatMap(([agentId, state]) => {
      if (hiddenBubbleAgents.has(agentId) || state.el.style.display === 'none') return [];
      const rect = state.el.getBoundingClientRect();
      if (!rect.width || !rect.height) return [];
      return [{ agentId, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }];
    }),
    applySettings: applyPreviewBubbleSettings,
    getSettings: () => ({ ...previewBubbleSettings }),
    updatePositions,
    getTargets: () => targets.map(item => ({ ...item })),
    getLive: () => [...live.agents.values()].map(row => ({ ...row })),
    destroy() {
      destroyed = true;
      stateSaveTimers.forEach(timer => clearTimeout(timer));
      stateSaveTimers.clear();
      clearInterval(explicitTimer);
      clearInterval(versionTimer);
      controller.destroy();
      window.removeEventListener('vo:agent-tool-preview', handleToolPreview);
      window.removeEventListener('vo:open-agent-preview', handleExplicitPreview);
      window.removeEventListener('vo:settings-saved', handleSettingsSaved);
      window.removeEventListener('vo:languagechange', handleLanguage);
      window.removeEventListener('beforeunload', handleLeaving);
      bubbles.forEach(state => {
        state.el.querySelector('.agent-preview-bubble-stage')?._agentPreviewCleanup?.();
        state.el.remove();
      });
      panelSurface._agentPreviewCleanup?.();
      expandedPdfViews.forEach(view => view.destroy());
      pdfDocumentCache.forEach((_entry, key) => disposePdfDocument(key));
      bubbles.clear();
      bubbleActiveKeys.clear();
      hiddenBubbleAgents.clear();
      expandedPdfViews.clear();
      pdfDocumentCache.clear();
    },
  };
  globalThis.VirtualOfficePreviews = api;
  globalThis.openAgentPreview = (target, options) => api.open(target, options);
  renderPanel();
  return api;
}
