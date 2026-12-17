// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
import { nativeBytes } from '../file-drop.js';

// nanobot 0.5.1 channels/websocket/attachment_policy.py. Video has a separate
// allowance; binary HTTP requests do not use the WebSocket frame size.
const MiB = 1024 * 1024;
const videos = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const files = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/json', 'application/pdf', 'application/toml', 'application/x-yaml',
  'application/xhtml+xml', 'application/xml', 'application/yaml',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/csv', 'text/html', 'text/markdown', 'text/plain', 'text/xml', 'text/yaml',
]);
const refused = (text, code = 'attachment_refused') =>
  Object.assign(new Error(text + ' Your originals remain in MVO. The message was not sent.'), { code });

// The Library classifies some document formats as plain text or unknown.
// Supply their real MIME type so nanobot stores the correct extension.
function mimeOf({ name, mime }) {
  if (mime === 'text/plain' || mime === 'application/octet-stream') {
    if (/\.ya?ml$/i.test(name)) return 'application/yaml';
    if (/\.toml$/i.test(name)) return 'application/toml';
    if (/\.xhtml$/i.test(name)) return 'application/xhtml+xml';
    if (/\.html?$/i.test(name)) return 'text/html';
    if (/\.markdown$/i.test(name)) return 'text/markdown';
  }
  return mime;
}

export function validateFiles(attachments = []) {
  if (!Array.isArray(attachments)) throw refused('Invalid attachment list.', 'bad_attachment');
  let count = 0, videoCount = 0;
  for (const f of attachments) {
    if (typeof f?.name !== 'string' || !f.name.trim() || !f.name.isWellFormed() ||
        /[\\/\u0000-\u001f\u007f]/.test(f.name) || Buffer.byteLength(f.name) > 255 ||
        !Number.isSafeInteger(f.size) || f.size < 0)
      throw refused('Invalid attachment details.', 'bad_attachment');
    const mime = mimeOf(f);
    if (!f.size) throw refused('nanobot cannot receive empty files.');
    if (videos.has(mime)) {
      if (++videoCount > 1 || f.size > 20 * MiB)
        throw refused('nanobot accepts one MP4, WebM or MOV video up to 20 MiB per message.', 'too_large');
    } else {
      if (!files.has(mime))
        throw refused('nanobot does not support this file type. Send PNG, JPEG, WebP, GIF, PDF, Office Open XML, text, MP4, WebM or MOV.');
      if (++count > 4 || f.size > 6 * MiB)
        throw refused('nanobot accepts up to four images or documents, 6 MiB each, per message.', 'too_large');
    }
  }
}

const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);

// The upload capability belongs only to the live socket that received ready.
// A 201 stages a reference; only message_accepted for this turn confirms delivery.
export async function uploadFiles(link, attachments = [], signal) {
  validateFiles(attachments);
  if (!attachments.length) return { media: [], delivery: null };
  const frame = link.readyFrame;
  const { path, token } = frame?.upload || {};
  if (path !== '/api/attachments' || !opaque(token))
    throw refused('This nanobot connection has no usable binary upload capability. Check access and gateway version.');
  // Leave time for the message acknowledgement inside the office run timeout.
  const deadline = AbortSignal.timeout(100000);
  const active = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const check = () => {
    if (active.aborted || link.readyFrame !== frame)
      throw refused('The nanobot upload was interrupted. Retry after reconnecting.');
  };
  const media = [];
  for (const f of attachments) {
    check();
    const mime = mimeOf(f);
    // Bound memory to a single file; check size, SHA-256 and path before posting.
    const body = await nativeBytes(f, (videos.has(mime) ? 20 : 6) * MiB);
    check();
    let reply;
    try {
      reply = await link.http(path, {
        method: 'POST', body, signal: active, timeout: 100000,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': mime,
          'Content-Length': String(body.length), 'X-Attachment-Name': encodeURIComponent(f.name) },
      });
    } catch {
      check();
      throw refused('nanobot did not confirm the upload. Check the server’s storage and file limits.');
    }
    check();
    const ref = reply?.reference;
    if (!opaque(ref) || ref.length > 64 || media.some(item => item.reference === ref))
      throw refused('nanobot did not return a valid file reference.');
    media.push({ reference: ref, name: f.name });
  }
  return { media, delivery: { native: media.length, shared: 0 } };
}
