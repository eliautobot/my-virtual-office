// Radio hosts are not agents (v0.16), offline audit of the code: every place that walks the office's people.
// Host-Caster's hosts live in window._radioHosts (radio/radio-office.js), never in `agents`, agentMap, AGENT_DEFS or
// officeConfig.agents: so the roster, chat, meetings, projects, XP / leaderboard, licence and dashboard counts, A2A,
// presence, stand-ups, needs and handoffs (all built from those) never see them. They DO take part where the office
// moves and draws people: the simulation step, the world rules (_worldPeople), steering and social facing, idle life,
// seats, the classic draw list, the 3D figures, the minimap, the footsteps, clicks and the name tags. This test reads
// the sources and fails when a path is added or lost; the browser test (tests/radio/browser.mjs) checks the same live.
// Run: node tests/test_radio_audit.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, '..', 'app');
const read = (p) => fs.readFileSync(path.join(APP, p), 'utf8');
const game = read('game.js'), office = read('radio/radio-office.js'), studio = read('radio/radio-studio.js'), chars = read('stack/stack-chars.js');
let n = 0;
function pass(name) { n++; console.log('[PASS] ' + name); }
const fnBody = (src, name) => {
  const i = src.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name + ' not found');
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1); }
  return src.slice(i);
};

// 1. the radio code never puts a host where agents are
{
  for (const [name, src] of [['radio-office.js', office], ['radio-studio.js', studio]]) {
    assert.ok(!/\bagents\s*\.\s*(push|unshift|splice)\s*\(/.test(src), name + ': no agents.push');
    assert.ok(!/\bagentMap\s*\[[^\]]+\]\s*=/.test(src), name + ': no agentMap writes');
    assert.ok(!/AGENT_DEFS/.test(src), name + ': no AGENT_DEFS');
    assert.ok(!/officeConfig\.agents/.test(src), name + ': not in the layout\'s agents');
    assert.ok(!/VOLifeHost\.(agents|hold|release|signature)\b/.test(src), name + ': not handed to Office life');
    assert.ok(!/\/api\/(agents|meetings|projects|a2a|status|presence|chat|license)/.test(src), name + ': no agent API calls');
  }
  const urls = (office.match(/['"]\/api\/[^'"]+['"]/g) || []).map((s) => s.slice(1, -1));
  assert.deepEqual([...new Set(urls)], ['/api/apps/hostcaster/hosts'], 'the one server call: the hosts\' looks');
  assert.ok(/new Agent\(/.test(office) && /_radioHost\s*=/.test(office) && /hosts\(\)\.push\(ch\)/.test(office), 'hosts are Agent characters in their own list');
  pass('the radio code never puts a host in agents, agentMap, AGENT_DEFS, the layout\'s agents or Office life; one server call (the looks)');
}

// 2. where hosts take part
{
  const has = (fn, what) => assert.ok(fnBody(game, fn).includes(what), fn + ' should include ' + what);
  has('_worldPeople', '_radioHosts');                     // world rules: seats taken, settling, the invariant
  has('_steerPeople', '_radioHosts');
  has('_simulationStep', '_radioHosts[_rh].update()');   // they walk and live
  has('_simulationStep', 'VORadioOffice.step()');
  has('_renderFrame', '_probePeople, _radioHosts');        // the classic draw list (depth sorted with everyone)
  has('_renderFrame', 'VORadioOffice.drawScreen()');      // their name tags, speaking glow and line
  has('_renderStackFrame', 'VORadioOffice.drawScreen()');
  has('_drawMiniMap', 'VORadioOffice.miniDots()');        // the minimap
  has('handleCanvasClick', 'VORadioOffice.hostAt(');      // a click opens Host-Caster at the host
  has('handleCanvasClick', 'VORadioOffice.studioAt(');    // ... and at the studio
  has('_sceneIsBusy', 'VORadioOffice.busy()');
  // Agent.update steers round hosts and faces them (three loops over the people, not just `agents`)
  const update = game.slice(game.indexOf('    update() {'), game.indexOf('    startIdleAction() {'));
  assert.equal((update.match(/_steerPeople\(\)/g) || []).length, 3, 'steering, separation and social facing include hosts');
  assert.ok(game.includes('if (window.VORadioOffice && window.VORadioOffice.idleAction(this)) return;'), 'idle life: the dancing trip');
  assert.ok(/for \(i = 0; i < rh\.length; i\+\+\)[\s\S]{0,300}pushPerson\(h, out, idFor\('host'/.test(chars), '3D figures');
  assert.ok(/_radioHosts/.test(read('office-sound-world.js')), 'footsteps and actor sounds');
  pass('hosts take part in: walking, world rules, steering, idle life, the classic and 3D drawing, minimap, sound, clicks, tags');
}

// 3. where they must not: everything built from agents / agentMap / the roster stays as it was
{
  const noHosts = ['updateSidebar', 'drawAgentActivityChips', 'processMeetings', '_fetchRoster', '_autoAssignDesks', '_buildAgentDefs',
    'startGathering', 'maybeThrowAirplane', 'drawChatBubbles', '_findOfficeAgent', '_initAgentsFromDefs', 'focusOfficeAgent', '_deskRoster'];
  for (const fn of noHosts) assert.ok(!/_radioHosts|VORadioOffice/.test(fnBody(game, fn)), fn + ' must not see hosts');
  const life = fs.readdirSync(path.join(APP, 'office-life')).map((f) => fs.readFileSync(path.join(APP, 'office-life', f), 'utf8')).join('\n');
  assert.ok(!/_radioHosts|VORadioOffice/.test(life), 'Office life (stand-ups, needs, handoffs, moods, the paper) never sees hosts');
  const host = game.slice(game.indexOf('window.VOLifeHost = {'), game.indexOf('window.VOOffice = {'));
  assert.ok(/agents: function\(\) \{ return agents\.slice\(\); \}/.test(host), 'VOLifeHost.agents() is the agents');
  const server = read('server.py');
  assert.ok(!/_radioHost|radio_host|radioHost/.test(server), 'the server roster, presence, A2A, XP and licences: no hosts');
  for (const f of ['projects.js', 'chat.js', 'ui-modern.js', 'chat-windows.js', 'sms-panel.js']) assert.ok(!/_radioHosts/.test(read(f)), f);
  pass('not in the roster, sidebar, chips, meetings, desks, gatherings, chat, projects, dashboard, Office life or the server');
}

// 4. the studio: one per office, in the editor's Modules, its seats on the world's rules
{
  assert.ok(/radioStudio:\s*\{[^]*?unique: true/.test(game), 'the manifest marks it unique');
  assert.ok(/name: 'Modules', note:/.test(game) && /type: 'radioStudio', label: 'Radio Studio'/.test(game), 'Edit office > Modules');
  assert.ok(fnBody(game, '_placementProblem').includes('_uniqueProblem('), 'placing, dragging, pasting and layouts ask the one rule');
  assert.ok(fnBody(game, '_pasteGroup').includes('_uniqueProblem('), 'a copy is refused');
  assert.ok(/uniqueProblem\(asset\)/.test(read('office-layouts.js')), 'a layout with a second studio is refused');
  assert.ok(fnBody(game, '_itemSeatsWorld').includes("kind: 'studio'") && fnBody(game, '_worldSeats').includes("s.kind === 'studio'"), 'its seats are world seats');
  assert.ok(/radioStudio: true/.test(game), 'drawn live (the music)');
  const lib = read('layout_library.py');
  assert.ok(/room-radio-studio/.test(lib), 'a room template');
  pass('the Radio Studio: unique (editor, paste, layouts), in Modules, its seats on the world rules, a room template');
}
console.log(`test_radio_audit: ${n} passed`);
