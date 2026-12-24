// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Files in a chat: how they look in a message and in the Library, and the tray of files waiting to be sent (group-chat.js).
// A file goes to the office's own Library first (chat-upload.js, original bytes); a message then carries its id.
import { count, locale, said, t, tHtml } from '../core/i18n.js';
import { esc } from '../core/util.js';
import { storeAttachment } from './chat-upload.js';

export const MAX_FILES = 10;
export const sizeOf = b => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GiB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);
export const fileUrl = id => '/api/chat/attachments/file?id=' + encodeURIComponent(id);
// A full-size image or video may be as big as the entire Library. Don't fetch one for every row.
export const thumbnailOf = f => /^image\/(png|jpeg|gif|webp)$/.test(f.mime) && (f.size ?? 0) <= 8 * 1048576;
export function fileIcon(n) { const e = (/\.(\w+)$/.exec(n || '') || [])[1]?.toLowerCase(); return /^(zip|7z|rar|tar|gz)$/.test(e) ? '📦' : /^(glb|gltf|blend|fbx|stl|obj|usdz)$/.test(e) ? '🧊' : /^(png|jpe?g|gif|webp)$/.test(e) ? '🖼' : /^(mp4|m4v|mov|webm|mkv|avi|3gp)$/.test(e) ? '🎥' : /^(mp3|m4a|wav|ogg|oga|opus|flac|aac)$/.test(e) ? '🎧' : '📄'; }

/** The files a person sent with a message. */
export function filesHtml(list) {
  if (!list?.length) return '';
  return '<div class="cw-mfiles">' + list.map(f => {
    const src = fileUrl(f.id), name = esc(f.name);
    return /^video\//.test(f.mime) ? '<figure class="cw-mvid cw-mine"><video src="' + src + '" controls preload="none" playsinline></video><figcaption>🎥 ' + name + (Number.isFinite(f.size) ? ' · ' + sizeOf(f.size) : '') + '</figcaption></figure>'
      : /^audio\//.test(f.mime) ? '<figure class="cw-maud cw-mine"><audio src="' + src + '" controls preload="none"></audio><figcaption>🎧 ' + name + '</figcaption></figure>'
      : thumbnailOf(f) ? '<a class="cw-thumb" href="' + src + '" target="_blank" rel="noopener"><img src="' + src + '" alt="' + name + '" loading="lazy"></a>'
      : '<a class="cw-fchip" href="' + src + '" target="_blank" rel="noopener"><span aria-hidden="true">' + fileIcon(f.name) + '</span><span>' + name + '</span></a>';
  }).join('') + '</div>';
}
/** Files of the Library as an answer's media (chat-window.js mediaHtml): pictures that open large, players, downloads. */
export const asMedia = list => (list || []).map(f => ({ kind: /^image\/(png|jpeg|gif|webp)$/.test(f.mime) ? 'image' : /^video\//.test(f.mime) ? 'video' : /^audio\//.test(f.mime) ? 'audio' : 'file', src: fileUrl(f.id), name: f.name, size: f.size }));

/** The Library: every file this account has in the office, to look at again or to attach. lib: { list, used, max } or { error } or null. */
export function libraryHtml(lib) {
  if (!lib) return '<div class="cw-empty">' + tHtml('Loading your files…') + '</div>';
  if (lib.error) return '<div class="cw-empty">' + esc(said(lib.error)) + '</div>';
  if (!lib.list.length) return '<div class="cw-empty">' + tHtml('Upload any file in chat to keep it here. Sending a message shares the file with the provider.') + '</div>';
  return '<div class="cw-group">' + esc(count(lib.list.length, '{n} file', '{n} files') + (lib.used ? ' · ' + (lib.max ? t('{used} of {size}', { used: sizeOf(lib.used), size: sizeOf(lib.max) }) : sizeOf(lib.used)) : '')) + '</div><div class="cw-lib">' + lib.list.map(f => {
    const url = fileUrl(f.id), name = esc(f.name);
    return '<div class="cw-lib-item" role="listitem"><a class="cw-lib-open" href="' + url + '" target="_blank" rel="noopener" title="' + tHtml('Open {name}', { name }) + '">' + (thumbnailOf(f) ? '<img src="' + url + '" alt="" loading="lazy">' : '<span class="cw-lib-ic" aria-hidden="true">' + fileIcon(f.name) + '</span>') + '</a>'
      + '<span class="cw-lib-t"><span class="cw-lib-n" data-noicon>' + name + '</span><span class="cw-lib-s">' + sizeOf(f.size) + ' · ' + new Date(f.created).toLocaleDateString(locale()) + '</span></span>'
      + '<span class="cw-lib-b"><button type="button" class="btn small" data-attach="' + esc(f.id) + '" data-i18n title="Attach it to your next message">Attach</button>'
      + '<button type="button" class="btn icon small" data-unfile="' + esc(f.id) + '" title="' + tHtml('Delete {name}', { name }) + '" aria-label="' + tHtml('Delete {name}', { name }) + '">🗑</button></span></div>';
  }).join('') + '</div>';
}
/** Lines as a Markdown file, downloaded to this device. */
export function saveMarkdown(label, lines) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }));
  a.download = (String(label || 'chat').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || 'chat') + '.md';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
/** What was pasted, with a name for a picture that has none. */
export const pasted = e => [...(e.clipboardData?.files || [])].map(x => (x.name && x.name !== 'image.png' ? x : new File([x], 'pasted-' + Date.now() + '.' + (x.type.split('/')[1] || 'png').replace('jpeg', 'jpg'), { type: x.type })));

/** The files of the next message: added, uploaded two at a time, shown with how far they are, taken out again. */
export class FileTray {
  /** box: where they show; toast(text, kind); changed(): what can be sent changed. */
  constructor(box, { toast, changed }) {
    Object.assign(this, { box, toast, changed, files: [] });
    box.addEventListener('click', e => {
      const x = e.target.closest('[data-x], [data-retry]'), f = x && this.files[Number(x.dataset.x ?? x.dataset.retry)];
      if (!f || x.disabled) return;
      if (x.hasAttribute('data-retry')) Object.assign(f, { status: 'up', progress: 0, error: null, phase: null }); else this.out(f);
      this.paint(); this.pump();
    });
    this.paint();
  }
  get any() { return this.files.length > 0; }
  /** Whether something is still on its way, or failed: the message waits. */
  get pending() { return this.files.length > MAX_FILES || this.files.some(f => f.status !== 'ok'); }
  get ready() { return this.any && !this.pending; }
  full() { if (this.files.length < MAX_FILES) return false; this.toast(t('At most {n} files in one message.', { n: MAX_FILES }), 'bad'); return true; }
  add(list) {
    for (const file of list) {
      if (this.full()) break;
      // (the original bytes go up, with a picture's own metadata; only a small picture gets a thumbnail here)
      const preview = file.size <= 4 * 1048576 && /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(file) : null;
      this.files.push({ file, name: file.name || 'file', size: file.size, mime: file.type, status: 'up', progress: 0, preview });
    }
    this.paint(); this.pump();
  }
  /** Files that are in the Library already. */
  put(list) {
    for (const f of list) { if (this.files.some(x => x.id === f.id)) continue; if (this.full()) break; this.files.push({ id: f.id, name: f.name, mime: f.mime, size: f.size, status: 'ok', progress: 1, preview: null }); }
    this.paint();
  }
  out(f) { f.controller?.abort(); if (f.preview) URL.revokeObjectURL(f.preview); this.files = this.files.filter(x => x !== f); }
  forget(id) { for (const f of this.files.filter(x => x.id === id)) this.out(f); this.paint(); }
  /** What goes with a message now; they are out of the tray (put() brings them back when it was not sent). */
  take() { const list = this.files.filter(f => f.status === 'ok' && f.id).map(f => ({ id: f.id, name: f.name, mime: f.mime, size: f.size })); for (const f of [...this.files]) this.out(f); this.paint(); return list; }
  clear() { for (const f of [...this.files]) this.out(f); this.paint(); }
  label(f) { return f.status === 'ok' ? t('In MVO') : f.status === 'bad' ? t('Failed') : f.phase === 'Uploading' ? Math.min(99, Math.floor(f.progress * 100)) + '%' : t(f.phase || 'Waiting'); }
  paint() {
    this.box.innerHTML = this.files.map((f, k) => {
      const name = esc(f.name), bad = f.status === 'bad';
      return '<div class="cw-file-chip' + (bad ? ' bad' : '') + '" title="' + esc(f.error ? said(f.error) : f.name) + '">' + (f.preview ? '<img src="' + f.preview + '" alt="">' : '<span class="cw-file-ic" aria-hidden="true">' + fileIcon(f.name) + '</span>')
        + '<span class="cw-file-info"><span class="cw-file-n">' + name + '</span><small>' + (Number.isFinite(f.size) ? sizeOf(f.size) + ' · ' : '') + '<span class="cw-file-p">' + esc(this.label(f)) + '</span></small></span>'
        + (bad ? '<button type="button" class="btn small" data-retry="' + k + '" aria-label="' + tHtml('Retry upload of {name}', { name }) + '">' + tHtml('Retry') + '</button>' : '')
        + '<button type="button" class="cw-file-x" data-x="' + k + '" aria-label="' + tHtml(f.status === 'up' ? 'Cancel upload of {name}' : 'Remove {name}', { name }) + '">✕</button></div>';
    }).join('');
    const failed = this.files.find(f => f.status === 'bad');
    if (failed) this.box.insertAdjacentHTML('beforeend', '<small class="cw-file-alert" role="alert">' + esc(said(failed.error)) + ' ' + tHtml('Retry or remove the failed file before sending.') + '</small>');
    this.box.classList.toggle('hidden', !this.any);
    this.changed();
  }
  pump() { for (const f of this.files.filter(x => x.status === 'up' && !x.controller).slice(0, Math.max(0, 2 - this.files.filter(x => x.controller).length))) this.upload(f); }
  async upload(f) {
    const controller = f.controller = new AbortController(), here = () => this.files.includes(f) && !controller.signal.aborted;
    try {
      const saved = await storeAttachment(f.file, controller.signal, (phase, progress) => {
        if (!here()) return;
        f.phase = phase; if (progress != null) f.progress = progress;
        const node = this.box.children[this.files.indexOf(f)]?.querySelector('.cw-file-p');
        if (node) node.textContent = this.label(f);
      });
      if (!here()) return;
      Object.assign(f, { id: saved.id, name: saved.name || f.name, mime: saved.mime, size: saved.size ?? f.size, status: 'ok', file: null });
    } catch (e) {
      if (!here()) return;
      f.status = 'bad'; f.error = e.message || 'Upload failed.';
    } finally {
      f.controller = null;
      if (here()) this.paint();
      this.pump();
    }
  }
}
