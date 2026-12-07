// Voice-output preferences belong to this signed-in account on this listening device.
import { auth } from '../core/auth.js';
import { PATIENCE } from './voice-core.js';
export const defaults = Object.freeze({ controls:true, live:true, read:true, dictate:true, barge:false, patience:"normal", smart:true, learn:true, ambient:false, overlap:false, limit:0 });
const key = () => auth.account ? 'vo.voice.device.v1.' + auth.account.id : null;
export function validLimit(v) { return Number.isSafeInteger(v) && v >= 0; }
export function policy() {
  let v; try { v=JSON.parse(localStorage.getItem(key())) || {}; } catch { v={}; }
  return Object.fromEntries(Object.entries(defaults).map(([k,d])=>[k,k==='patience'?(Object.hasOwn(PATIENCE,v[k])?v[k]:d):k==='limit'?(validLimit(v[k])?v[k]:d):(typeof v[k]==='boolean'?v[k]:d)]));
}
export function savePolicy(k,v) {
  if (!key() || !Object.hasOwn(defaults,k) || !(k==='patience'?Object.hasOwn(PATIENCE,v):k==='limit'?validLimit(v):typeof v==='boolean')) throw Error('Invalid voice preference');
  localStorage.setItem(key(),JSON.stringify({...policy(),[k]:v}));
  window.dispatchEvent(new Event('vo:voice-behavior'));
}
if (typeof window!=='undefined') window.addEventListener('storage',e=>{if(!e.key||e.key===key())window.dispatchEvent(new Event('vo:voice-behavior'));});
export function capSpeech(text,n) { return n ? Array.from(text).slice(0,n).join('') : text; }
