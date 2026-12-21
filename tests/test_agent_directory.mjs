import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { directory, pickerGroups, providerLogo, providerMark, sortMode } from '../app/provider-layer/client/js/ui/agent-directory.js';

test('all supported providers have local marks; never build URLs from unknown labels', () => {
  for (const kind of ['openclaw','agent-zero','letta','paperclip','nanobot','mausbot','hermes','codex','claude-code','opencode','antigravity']) {
    const path = providerLogo(kind);
    assert.match(path, /^\/provider-marks\/[a-z-]+\.(png|svg)$/);
    assert.ok(statSync(new URL('../app' + path, import.meta.url)).size > 0);
    assert.ok(providerMark(kind).includes(path));
  }
  for (const value of [undefined, 'unknown', '../config', 'x" onerror="bad()']) {
    assert.equal(providerLogo(value), '');
    assert.doesNotMatch(providerMark(value), /src=|onerror/);
  }
});

const chat = [
  { id: 42, name: 'default', provider: {kind:'hermes',label:'Hermes',connection:'West'} },
  { id: 24, name: 'default', provider: {kind:'hermes',label:'Hermes',connection:'East'} },
  { id: 91, name: 'Agent 10', provider: {kind:'office',label:'Office'} },
  { id: 57, name: 'Agent 2', provider: {kind:'openclaw',label:'OpenClaw'} },
];
const desks = new Map([
  [42,{branch:'Hermes',branchId:'UNASSIGNED'}],
  [24,{branch:'Zürich',branchId:'zh'}],
  [91,{branch:'Zürich',branchId:'zh',kind:'claude-code',platform:'Claude Code'}],
  [55,{name:'Agent 3',branch:'Private',branchId:'private'}],
]);
const data = directory(chat, a=>desks.get(a.id));
const labels = groups => groups.map(g=>g.label);
const indices = groups => groups.flatMap(g=>g.rows.map(x=>x.index));

test('branch is default, unknown and unassigned desks go last, no extra agents', () => {
  assert.equal(sortMode(null),'branch');
  assert.equal(sortMode('invalid'),'branch');
  const byBranch = pickerGroups(data);
  assert.deepEqual(labels(byBranch),['Zürich','Unassigned branch']);
  assert.deepEqual(indices(byBranch),[2,1,3,0]);
});

test('name sort is natural, flat, and does not reorder the backing list', () => {
  const byName = pickerGroups(data,'name');
  assert.deepEqual(labels(byName),['']);
  assert.deepEqual(indices(byName),[3,2,1,0]);
  assert.deepEqual(data.map(row=>row.agent.id),[42,24,91,57]);
});

test('built-in platforms use their desk provider, duplicate names retain chat targets', () => {
  const byPlatform = pickerGroups(data,'provider');
  assert.deepEqual(labels(byPlatform),['Claude Code','Hermes','OpenClaw']);
  assert.deepEqual(indices(byPlatform),[2,1,0,3]);
  for(const row of byPlatform.flatMap(g=>g.rows)) assert.equal(row.agent,chat[row.index]);
});

test('query matches connection, name, provider and branch regardless of accents', () => {
  assert.deepEqual(indices(pickerGroups(data,'name','  ZURICH   Hermes ')),[1]);
  assert.deepEqual(indices(pickerGroups(data,'branch','west default')),[0]);
  assert.deepEqual(indices(pickerGroups(data,'provider','Claude Zurich')),[2]);
  assert.deepEqual(pickerGroups(data,'provider','missing'),[]);
});
