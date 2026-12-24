// My Virtual Office. Copyright (c) 2026 My Virtual Office. Licensed under the GNU AGPL-3.0 (see LICENSE).
// Texts a program puts together, in the interface language (vo-i18n.js holds it and its packs, app/locales).
// A sentence is always one text with its {values}: in another language its words stand in another order. A fixed text in a
// piece of HTML needs none of this: data-i18n on its element is enough, and a button's title is looked up without it.
import { esc } from './util.js';

const page = () => globalThis.VOI18n;
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (all, k) => (Object.hasOwn(values, k) ? String(values[k]) : all));

export const t = (text, values = {}) => (page() ? page().t(text, values) : fill(text, values));
/** A finished sentence, as the server sends it. */
export const said = text => (page()?.said ? page().said(text) : String(text ?? ''));
/** t as HTML: the sentence is escaped here, its values are HTML already. */
export const tHtml = (text, values = {}) => fill(esc(t(text)), values);
export const language = () => page()?.language || 'en';
/** For dates and numbers. In English as the person's own browser writes them. */
export const locale = () => (language() === 'en' ? undefined : language());
/** "Ada", "Ada and Bo", "Ada, Bo and Cy". */
export const names = list => (list.length < 2 ? String(list[0] ?? '') : new Intl.ListFormat(language() === 'en' ? 'en-GB' : language(), { type: 'conjunction' }).format(list.map(String)));
/** One of two texts by number: count(3, '{n} agent', '{n} agents'). */
export const count = (n, one, many, values = {}) => t(n === 1 ? one : many, { n: Number(n).toLocaleString(locale()), ...values });
/** How long ago, briefly: "just now", "5m ago", "2h ago", or the day. */
export function ago(at) {
  const s = (Date.now() - at) / 1000, say = (n, unit) => new Intl.RelativeTimeFormat(language(), { style: 'narrow' }).format(-n, unit);
  return s < 45 ? t('just now') : s < 3600 ? say(Math.max(1, Math.round(s / 60)), 'minute') : s < 86400 ? say(Math.floor(s / 3600), 'hour') : new Date(at).toLocaleDateString(locale());
}
/** Calls fn when the person chooses another language; returns how to stop that. */
export const onLanguage = fn => { addEventListener('vo:languagechange', fn); return () => removeEventListener('vo:languagechange', fn); };
