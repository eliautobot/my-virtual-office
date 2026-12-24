/* Agent Studio — one selection, one set of editors. Keep the office's real
   workspace and PC mounted only once; hand them back when leaving the tab. */
(() => {
  'use strict';
  const tabs = [
    ['overview','Overview','grid'], ['brain','Brain','chip'], ['voice','Voice','mic'],
    ['workspace','Workspace','folder'], ['pc','PC','monitor'], ['look','Look & desk','palette'], ['activity','Activity','pulse']
  ];
  const names = { 'AGENTS.md':'Instructions', 'SOUL.md':'Personality', 'USER.md':'About the user',
    'IDENTITY.md':'Identity', 'TOOLS.md':'Tools', 'HEARTBEAT.md':'Heartbeat', 'MEMORY.md':'Memory', 'BOOTSTRAP.md':'First run' };
  const $ = (s, root = document) => root.querySelector(s);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  // A sentence with its {values}, in the interface language (vo-i18n.js; a fixed text alone needs none of this).
  const say = (text,values = {}) => window.VOI18n ? VOI18n.t(text,values) : text.replace(/\{(\w+)\}/g,(all,k) => k in values ? values[k] : all);
  const ico = id => _agentMenuIcon('i-' + id);
  function btn(text, icon, handler, cls = '') {
    const b = el('button','ah-button ' + cls);
    b.type = 'button';
    if (icon) b.append(ico(icon));
    b.append(el('span','',text));
    b.addEventListener('click', handler);
    return b;
  }
  const key = a => a.statusKey || a.id;
  const label = a => _providerKindDisplay(a.providerKind,a);
  const profile = a => window.voPL?.studioFor?.(key(a));
  const drafts = new Map(); // unsaved text is never copied to localStorage
  let current, page, nav, release, section = 'overview', ticket = 0;
  const message = (host,text) => host.replaceChildren(el('p','ah-help',text));
  const explain = e => e?.message || 'The connection did not answer. Try again.';
  function portrait(target,a,view = 'card',size = 64) {
    function draw() {
      if (!target.isConnected || !window.VOOffice?.renderAgentPreview) return;
      const cv = el('canvas','ah-portrait');
      cv.setAttribute('aria-hidden','true');
      const look = a.getAppearance ? a.getAppearance() : a.appearance;
      if (VOOffice.renderAgentPreview(cv,look,{width:size,height:size,view,color:a.color,gender:a.gender,floor:false})) target.replaceChildren(cv);
    }
    if (_voLazyReady('studio')) queueMicrotask(draw);
    else _voLazyLoad('studio',draw);
  }
  function open(agent, where = 'overview') {
    if (!agent) return;
    if (window._voLicense?.demo) { toggleAgentPanel(); return; }
    const id = agent.id, n = ++ticket;
    const go = () => {
      if (n !== ticket) return;
      if (!window.VOStudio || !_acpSubject(id)) return _voNotify('This agent is no longer available.','warning');
      const visible = $('#agent-creator-panel')?.classList.contains('visible');
      if (!visible) {
        if (!_agentPanel) _buildAgentPanel();
        _agentPanelSelectedId = null;
        _agentPanel.classList.add('visible');
        section = where;
        _acpSelectAgent(id);
      } else {
        VOStudio.openFor(id);
        if (current?.a.id === id) show(where);
      }
      const selected = $('#acp-agent-list .agent-card.selected');
      selected?.scrollIntoView({block:'nearest'});
      requestAnimationFrame(() => nav?.querySelector('[aria-current="page"]')?.focus({preventScroll:true}));
    };
    if (_voLazyReady('studio')) go(); else _voLazyLoad('studio',go);
  }
  function leave() {
    if (release) { release(); release = null; }
    page?.remove();
    page = null;
  }
  function detach() {
    leave();
    nav?.remove();
    nav = null;
    current?.col.classList.remove('ah-active');
    current = null;
    if (!$('#agent-creator-panel')?.classList.contains('visible')) section = 'overview';
  }
  function attach(col,a) {
    const header = $('.agent-panel-header');
    current = { col, a };
    nav = el('nav','ah-nav');
    nav.setAttribute('aria-label','Agent Studio sections');
    for (const [id,title,icon] of tabs) {
      const b = btn(title,icon,() => show(id));
      b.dataset.studioTab = id;
      nav.append(b);
    }
    header.insertBefore(nav,header.querySelector('button'));
    show(section);
    $('.agent-card.selected')?.scrollIntoView({block:'nearest'});
  }
  // Only launch another window after the user has dealt with pending look edits.
  function exitTo(fn) {
    if (_acpUnsaved) { show('look'); _voNotify('Save or discard your look changes first.','warning'); return; }
    toggleAgentPanel();
    fn();
  }
  const chat = (a,newWindow=false) => exitTo(() => window.VirtualOfficeChat.openForAgent(key(a),{newWindow}));
  function show(id) {
    if (!current) return;
    const {a,col} = current;
    leave();
    section = id;
    for (const b of nav.children) {
      if (b.dataset.studioTab === id) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
      if (b.dataset.studioTab === 'look') b.classList.toggle('ah-pending',!!_acpUnsaved);
    }
    col.classList.toggle('ah-active', id !== 'look');
    if (id === 'look') {
      requestAnimationFrame(() => { window.VOStudio?.refreshNow(); window.VOStudio?.wake(); });
      return;
    }
    const root = page = el('section','ah-page ah-' + id);
    root.setAttribute('aria-label',tabs.find(t => t[0] === id)[1]);
    col.append(root);
    if (id !== 'overview') {
      const bar = el('div','ah-context');
      const av = el('div','ah-avatar');
      portrait(av,a);
      const info = el('div','ah-who');
      info.append(el('strong','',a.name),el('span','',label(a) + ' · ' + say(_agentMenuStatus(a).label)));
      bar.append(av,info,btn('Chat','chat',()=>chat(a),'ah-quiet'));
      root.append(bar);
    }
    const body = el('div','ah-body');
    root.append(body);
    const paint = {overview,brain,voice,workspace,pc,activity}[id];
    Promise.resolve().then(async () => {
      if (id !== 'overview' && !window.voPL) await window.voPLReady;
      if (body.isConnected) await paint(body,a);
    }).catch(e => {
      if (body.isConnected) message(body,explain(e));
      console.warn('[Agent Studio]', e);
    });
  }
  function heading(host,title,note) {
    const block = el('div','ah-heading');
    block.append(el('h2','',title));
    if (note) block.append(el('p','ah-help',note));
    host.append(block);
  }
  function chip(a) {
    const v = _agentMenuStatus(a);
    const tag = el('span','vo-agent-menu-status ah-status',v.label);
    tag.dataset.tone = v.tone;
    return tag;
  }
  function autoBubbles(id) {
    try { return localStorage.getItem('vo.agent.bubbles.'+encodeURIComponent(id)) !== 'off'; } catch { return true; }
  }
  function setAuto(id,enabled) {
    try { localStorage.setItem('vo.agent.bubbles.'+encodeURIComponent(id),enabled?'on':'off'); }
    catch { _voNotify('Your browser did not save the bubble preference.','warning'); }
    if (!enabled) _closeChatBubble(id);
  }
  function bubbleButton(a) {
    const has = !!agentChatData[key(a)]?.length;
    const shown = has && !chatMinimized[key(a)];
    const b = btn(has ? (shown ? 'Hide bubble' : 'Show bubble') : 'Show bubble','bubbles',() => {
      _runAgentCharacterAction(a,'speech');
      b.replaceWith(bubbleButton(a));
    });
    b.disabled = !has;
    b.title = has ? 'Toggle the latest message above this agent' : 'The bubble becomes available after a message';
    b.setAttribute('aria-pressed',String(shown));
    return b;
  }
  function overview(body,a) {
    const hero = el('div','ah-hero');
    const figure = el('div','ah-figure');
    portrait(figure,a,'body',180);
    const copy = el('div','ah-bio');
    const meta = el('div','ah-row');
    meta.append(chip(a), el('span','ah-branch',_agentBranchInfo(a).branch));
    const actions = el('div','ah-row');
    actions.append(btn('Chat','chat',()=>chat(a),'ah-primary'), btn('Edit look & desk','palette',()=>show('look')));
    copy.append(meta,el('h1','',a.name), el('p','',a.role || label(a)),actions);
    window.VOOrg?.card?.(copy, key(a), {onOpen:()=>toggleAgentPanel()});
    hero.append(copy,figure);
    body.append(hero);
    const tiles = el('div','ah-tiles');
    function tile(id, title, icon, value, hint) {
      const b = btn('',null,()=>show(id),'ah-tile');
      b.dataset.goto = id;
      const row = el('div','ah-row');
      row.append(ico(icon),el('span','',title),ico('chev'));
      const main = el('strong','',value), sub = el('small','',hint);
      b.replaceChildren(row,main,sub);
      tiles.append(b);
      return (v,h) => { main.textContent = v; main.title = v; if(h) sub.textContent = h; };
    }
    const setBrain = tile('brain','Brain','chip',label(a),'Provider & model');
    const setVoice = tile('voice','Voice','mic','Speech settings','Voice, speed & preview');
    const owner = profile(a);
    const workTitle = owner?.provider.kind === 'openclaw' && owner?.level === 'manage' ? 'Instructions & tasks' : 'Tasks, notes & skills';
    const setWork = tile('workspace','Workspace','folder',workTitle,'Notes and skills');
    const setPC = tile('pc','PC','monitor','Files & previews','Outputs and saved work');
    body.append(tiles);
    const quick = el('div','ah-office');
    const controls = el('div','ah-row');
    if (agentChatData[key(a)]?.length) controls.append(bubbleButton(a));
    if (_reactionsOn()) controls.append(btn('Wave','wave',()=>exitTo(()=>_reactAgent(a,'wave'))));
    controls.append(btn('Find in office','locate',()=>exitTo(()=>VOOffice.focusAgent(a.id))));
    const bubbleLabel = el('label','ah-auto');
    const auto = el('input');
    auto.type = 'checkbox';
    auto.checked = autoBubbles(key(a));
    auto.onchange = () => { setAuto(key(a),auto.checked); update(); };
    bubbleLabel.append(auto,el('span','','Show new replies in bubbles'));
    bubbleLabel.title = say('Only for {name} on this browser',{name:a.name});
    quick.append(bubbleLabel, controls);
    body.append(quick);
    const line = btn('Activity','pulse',()=>show('activity'),'ah-line');
    line.append(el('small','',a.task || _agentMenuStatus(a).label),ico('chev'));
    body.append(line);
    const update = () => {
      const b = controls.querySelector('[aria-pressed]');
      if (agentChatData[key(a)]?.length) {
        if (!b) controls.prepend(bubbleButton(a));
        else if (b !== document.activeElement && b.getAttribute('aria-pressed') !== String(!chatMinimized[key(a)])) b.replaceWith(bubbleButton(a));
      } else b?.remove();
      meta.firstChild.replaceWith(chip(a));
      $('small',line).textContent = a.task || _agentMenuStatus(a).label;
    };
    const clock = setInterval(update,2500);
    release = () => clearInterval(clock);
    getWork(a).then(d => {
      const w = d.workspace;
      if (w) setWork(workTitle,count((w.tasks||[]).filter(t=>!t.done),'{n} open task','{n} open tasks')+' · '+count(w.notes,'{n} note','{n} notes'));
    }).catch(()=>{});
    getPC(a).then(d => setPC('Files & previews',count(d.outputs,'{n} output','{n} outputs')+' · '+count(d.saved,'{n} saved item','{n} saved items'))).catch(()=>{});
    Promise.resolve(window.voPLReady).then(async () => {
      if (!body.isConnected) return;
      const x = profile(a);
      if (!x) return setVoice('Office default','Voice service unavailable');
      x.voice().then(async ({speak:v,services})=>{
        if (!v) return;
        const browser = v.source === 'browser';
        const hint = say('{n}× speed',{n:v.speed || 1}) + ' · ' + say(browser ? 'Browser' : v.chosen ? 'Custom voice' : 'Automatic voice');
        setVoice(browser ? v.browserVoice || 'Browser voice' : v.voice || v.service?.name || 'Default voice',hint);
        if (!browser && v.voice && services?.some(s=>s.id === v.service?.id && s.speak) && body.isConnected) {
          const {voices} = await x.voiceChoices(v.service.id);
          const choice = voices?.find(item=>item.id===v.voice);
          if (choice?.label) setVoice(choice.label.split(' — ')[0],hint);
        }
      }).catch(()=>{});
      const c = await x.connection();
      if (c && body.isConnected) {
        const m = await modelFor(x,c,false);
        setBrain(label(a),m.display);
      }
    }).catch(()=>{});
  }
  const count = (arr,one,many) => say((arr || []).length === 1 ? one : many,{n:(arr || []).length});
  async function data(path,a) {
    const r = await fetch('/api/' + path + '/' + encodeURIComponent(key(a)),{cache:'no-store'});
    const d = await r.json();
    if (!r.ok || d.ok === false) throw new Error(d.message || d.error || 'Unavailable');
    return d;
  }
  const getWork = a => data('agent-workspace',a);
  const getPC = a => data('agent-pc',a);
  const canManage = (x,c) => c?.level === 'manage' && x.level === 'manage' && c.config?.access === 'full';
  const ref = m => typeof m === 'string' ? m : m?.primary || '';
  async function modelFor(x,c,full) {
    if (c.status?.state !== 'connected') return {display:'Connection offline'};
    if (c.level !== 'manage') return {display:'Provider default'};
    if (c.kind === 'openclaw') {
      const r = await x.menu('agents.list');
      const item = r.agents?.find(v => v.id === x.native);
      if (!item) throw new Error('This agent is no longer listed by OpenClaw.');
      const own = ref(item.model), model = own || ref(item.effectiveModel);
      const result = {display:model || 'Provider default', effort:item.thinkingDefault, selected:own};
      if (full && canManage(x,c)) {
        const list = await x.menu('models.list');
        result.options = [{label:'Use provider default',value:''}, ...(list.models || []).filter(m=>m.available!==false).map(m=>{
          const value = m.provider ? m.provider + '/' + m.id : m.id;
          return {label:value,value};
        })];
      }
      return result;
    }
    if (c.kind === 'hermes') {
      if (!full) {
        const r = await x.menu('profiles.list');
        return {display:r.profiles?.find(p=>p.name === x.native)?.model || 'Profile default'};
      }
      const r = await x.menu('models.options',{profile:x.native});
      const result = {display:r.model || 'Profile default',selected:r.provider+'/'+r.model};
      if (canManage(x,c)) result.options = (r.providers || []).filter(p=>p.authenticated!==false || p.is_current)
        .flatMap(p=>(p.models||[]).map(model=>({label:(p.name||p.slug)+' / '+model,value:p.slug+'/'+model,provider:p.slug,model})));
      return result;
    }
    if (c.kind === 'codex') {
      const r = await x.menu('config.read');
      return {display:r.settings?.model || 'Codex default',effort:r.settings?.model_reasoning_effort};
    }
    return {display:'Provider default'};
  }
  async function brain(body,a) {
    heading(body,'Brain','Provider and default model for new conversations.');
    const x = profile(a);
    const card = el('div','ah-block');
    const p = el('div','ah-row');
    const logo = window.voPL?.providerLogo?.(a.providerKind);
    if (logo) {
      const mark = el('img','vo-provider-logo');
      mark.alt = '';
      mark.dataset.platform = a.providerKind;
      mark.src = logo;
      p.append(mark);
    } else p.append(ico('plug'));
    p.append(el('h3','',label(a)),chip(a));
    card.append(p);
    const kind = x?.provider.kind;
    const managed = kind && kind !== 'office';
    const connection = managed ? x.provider.connection : label(a);
    card.append(el('p','ah-help',connection + '  /  ' + (managed ? x.native : a.providerAgentId || key(a))));
    body.append(card);
    const panel = el('div','ah-block');
    body.append(panel);
    message(panel,'Reading model…');
    try {
      const c = managed ? await x.connection() : null;
      if (!body.isConnected) return;
      if (c?.level === 'manage' || !managed) {
        const jump = btn('Manage connection','window',()=>exitTo(()=>window.voPL?.openProviders(c?.id || a.providerKind)),'ah-quiet');
        p.append(jump);
      }
      const m = c ? await modelFor(x,c,true) : {display:a.model || x?.provider.model || 'Provider managed'};
      if (!body.isConnected) return;
      panel.replaceChildren(el('h3','','Default model'),el('strong','ah-model',m.display === 'inherit' ? 'Provider default' : m.display));
      if (m.effort) panel.append(el('p','ah-help',say('Thinking level: {level}',{level:m.effort})));
      if (m.options?.length) {
        const select = el('select','ah-select');
        select.setAttribute('aria-label','Default model');
        if (!m.options.some(o=>o.value === m.selected)) m.options.unshift({value:m.selected,label:m.display});
        for (const o of m.options) select.add(new Option(o.label,o.value,false,o.value === m.selected));
        const save = btn('Apply model','check',async()=>{
          const next = m.options.find(o=>o.value===select.value);
          if (!next || next.value === m.selected) return;
          save.disabled = select.disabled = true;
          try {
            const yes = await _voConfirm({title:say('Change the live model for {name}?',{name:a.name}),body:connection + ' / ' + x.native + ': ' + m.display + ' → ' + next.label + '. ' + say('This changes the provider, including other offices using this agent. Existing chats can keep their own model.'),okLabel:'Change model'});
            if (!yes || !body.isConnected) return;
            if (kind === 'openclaw') await x.menu('agents.update',{agentId:x.native,model:next.value || null});
            else {
              const change = {profile:x.native,provider:next.provider,model:next.model};
              const r = await x.menu('model.default',change);
              if (r?.confirm_required) {
                if (!await _voConfirm({title:'Confirm Hermes model',body:r.confirm_message || 'This model is expensive.',okLabel:'Change model'}) || !body.isConnected) return;
                await x.menu('model.default',{...change,confirm:true});
              }
            }
            if (body.isConnected) { _voNotify(say('Model saved for {name}',{name:a.name}),'success'); show('brain'); }
          } catch(e) { _voNotify(explain(e),'error'); }
          finally { select.disabled=false; save.disabled = select.value === m.selected; }
        },'ah-primary');
        save.disabled = true;
        select.onchange = () => {save.disabled=select.value === m.selected;};
        const row = el('div','ah-row');
        row.append(select,save);
        panel.append(row,el('p','ah-help','Changes apply to the live provider, not just this office.'));
      } else if (!managed && (await getWork(a)).settings?.modelEditable) {
        if (!body.isConnected) return;
        const input = el('input','ah-select');
        input.type = 'text';
        input.placeholder = 'Use provider default';
        input.setAttribute('aria-label','Default model');
        const original = input.value = a.model || '';
        const apply = btn('Apply model','check',async()=>{
          const model = input.value.trim();
          if (!await _voConfirm({title:say('Change the live model for {name}?',{name:a.name}),body:'This updates the provider default for this agent. Other offices using this profile may see the change.',okLabel:'Change model'})) return;
          if (!body.isConnected || input.value.trim() !== model) return;
          input.disabled = apply.disabled = true;
          try {
            const result = a.providerKind === 'openclaw' ? await _agentWorkspaceSetModel(model,a) :
              await _agentWorkspaceRequest('updateSettings',{model},key(a));
            if (!result || result.ok === false) throw new Error(result?.error || 'The provider did not confirm the change.');
            _voNotify(say('Model saved for {name}',{name:a.name}),'success');
            await _fetchRoster();
            if (body.isConnected) show('brain');
          } catch(e) { _voNotify(explain(e),'error'); }
          finally { input.disabled = apply.disabled = false; }
        },'ah-primary');
        apply.disabled = true;
        input.oninput = () => {apply.disabled=input.value.trim() === original;};
        const row = el('div','ah-row');
        row.append(input,apply);
        panel.append(row,el('p','ah-help','Use a model ID supported by this provider. Changes apply to the live agent.'));
      } else {
        panel.append(el('p','ah-help',c?.config?.access === 'chat' ? 'Chat-only connection. A manager controls the default model.' :
          kind === 'codex' ? 'Codex defaults apply to the entire machine. Choose a different model in a chat without changing other agents.' :
          'This provider manages the default outside the office.'));
      }
    } catch(e) { message(panel,explain(e)); }
    const scope = el('div','ah-block');
    scope.append(el('h3','','Decisions & chat'),el('p','ah-help','The provider handles decisions. Choose a different model inside a chat to change only that conversation.'),btn('Open chat','chat',()=>chat(a)));
    body.append(scope);
  }
  async function voice(body,a) {
    heading(body,'Voice',say('Changes save automatically for {name} and also appear in Settings → Voice.',{name:a.name}));
    const group = el('div','ah-voice-layout');
    const stage = el('div','ah-sound');
    const face = el('div','ah-speaker');
    portrait(face,a,'body',180);
    stage.append(face);
    const bars = el('div','ah-bars');
    for(let i=0; i<25; i++) {
      const bar = el('i');
      bar.style.setProperty('--height', (6 + Math.floor(Math.abs(Math.sin(i*1.3)*Math.sin(i*.29))*27))+'px');
      bar.style.setProperty('--i', i);
      bars.append(bar);
    }
    stage.append(bars);
    const box = el('div','ah-voice-box');
    group.append(stage,box);
    body.append(group);
    if (!window.voPL?.mountAgentVoice) return message(box,'The voice service is offline.');
    message(box,'Loading voice choices…');
    await voPL.mountAgentVoice(box,key(a),a.name);
    if (!body.isConnected) return;
    const button = btn('Office voice settings','gear',()=>exitTo(()=>VOUI.openAgentVoice(key(a))),'ah-quiet');
    body.append(button);
  }
  // Mount the original panel (and all of its event handlers) inside Studio.
  // A comment keeps its exact place among the floating windows.
  function dock(body,node) {
    const marker = document.createComment('Studio panel');
    node.before(marker);
    const style = node.getAttribute('style');
    const role = node.getAttribute('role');
    // The office marked this window inert while it was a background sibling
    // of the modal. As part of Studio it must follow the modal's focus scope.
    const managedInert = node.dataset.voInertManaged === '1';
    if (managedInert) { node.inert = false; delete node.dataset.voInertManaged; }
    node.setAttribute('role','region');
    body.append(node);
    return () => {
      marker.replaceWith(node);
      if (managedInert) { node.inert = true; node.dataset.voInertManaged = '1'; }
      if (style == null) node.removeAttribute('style'); else node.setAttribute('style',style);
      if (role) node.setAttribute('role',role); else node.removeAttribute('role');
    };
  }
  function workspace(body,a) {
    const panel = $('#agent-workspace-panel');
    const restore = dock(body,panel);
    const x = profile(a);
    const controls = $('.ah-context',page);
    const refresh = btn('Refresh','refresh',()=>_loadAgentWorkspace(a),'ah-quiet');
    controls.insertBefore(refresh,controls.lastChild);
    const tab = n => $('[data-aw-tab="'+n+'"]',panel);
    const native = x?.provider.kind === 'openclaw' && x.level === 'manage';
    tab('documents').hidden = !native;
    tab('overview').hidden = true;
    tab('settings').textContent = 'Score';
    tab('settings').title = 'Leaderboard points';
    tab('files').hidden = native || !a.capabilities?.resourcesRead;
    _agentWorkspace.activeTab = native ? 'documents' : 'tasks';
    release = () => {
      panel.classList.add('hidden');
      restore();
      _agentWorkspace.loadSeq = (_agentWorkspace.loadSeq||0)+1;
      _agentWorkspace.panelKey = '';
      _agentWorkspace.agent = _agentWorkspace.data = null;
      _agentWorkspace.activeTab = 'overview';
      tab('documents').hidden = true;
      tab('overview').hidden = tab('files').hidden = false;
      tab('settings').textContent = 'Settings';
      tab('settings').title = '';
      $('#agent-workspace-body').replaceChildren();
    };
    _openAgentWorkspace(a,a.desk);
    panel.classList.remove('hidden');
  }
  async function documents(host,a) {
    const x = profile(a);
    const panel = el('div','ah-docs');
    host.replaceChildren(panel);
    if (!x) return message(panel,'This agent is not connected.');
    message(panel,'Finding instruction files…');
    try {
      const {files,write} = await x.documents('docs');
      if (!panel.isConnected) return;
      const available = files.filter(f=>!f.missing);
      if (!available.length) { message(panel,'No instruction files are available from this provider.'); return; }
      const list = el('div','ah-doc-list');
      const editor = el('div','ah-doc-editor');
      panel.replaceChildren(list,editor);
      let serial = 0;
      function stamp(name) { return JSON.stringify([x.id,x.provider.connectionId,name]); }
      const pending = (name,b) => b.classList.toggle('ah-pending',drafts.has(stamp(name)));
      for (const f of available) {
        const b = btn(names[f.name] || f.name,'file',()=>select(f.name,b));
        b.dataset.doc = f.name;
        b.append(el('small','',f.name));
        pending(f.name,b);
        list.append(b);
      }
      async function select(name,b) {
        const seq = ++serial;
        for (const other of list.children) other.classList.toggle('selected',other===b);
        const id = stamp(name);
        message(editor,say('Opening {name}…',{name}));
        try {
          const r = await x.documents('doc',{name});
          if (!panel.isConnected || seq !== serial) return;
          const text = el('textarea','ah-code');
          text.spellcheck = false;
          text.setAttribute('aria-label',name);
          text.readOnly = !write || !r.hash || !!r.missing;
          const old = drafts.get(id);
          text.value = old?.value ?? r.content;
          const stale = old && old.hash !== r.hash;
          const status = el('p','ah-help');
          status.setAttribute('role','status');
          const row = el('div','ah-row');
          const reset = btn('Discard draft','undo',async()=>{
            if (await _voConfirm({title:say('Discard changes to {name}?',{name}),body:'Your draft will be replaced by the version on the provider.',okLabel:'Discard'})) {
              drafts.delete(id);
              pending(name,b);
              if (editor.isConnected && seq===serial) select(name,b);
            }
          });
          const save = btn('Save file','save',async()=>{
            const value = text.value;
            const ok = await _voConfirm({title:say('Update {file} for {name}?',{file:name,name:a.name}),body:say('This writes to the live agent on {connection}. Other offices using this agent will see the change.',{connection:x.provider.connection}),okLabel:'Update live file'});
            if (!ok || !editor.isConnected || seq!==serial || value !== text.value) return;
            text.readOnly = save.disabled = reset.disabled = true;
            status.textContent = 'Saving…';
            try {
              await x.documents('docSet',{name,content:value,expectedHash:r.hash});
              if (drafts.get(id)?.value===value) drafts.delete(id);
              pending(name,b);
              _voNotify(name+' saved for '+a.name,'success');
              if (editor.isConnected && seq===serial) select(name,b);
            } catch(e) {
              status.textContent = explain(e);
              text.readOnly = save.disabled = reset.disabled = false;
            }
          },'ah-primary');
          const update = () => {
            const dirty = text.value !== r.content && !text.readOnly;
            if (dirty) drafts.set(id,{hash:old?.hash || r.hash,value:text.value}); else if (!text.readOnly) drafts.delete(id);
            pending(name,b);
            status.textContent = text.readOnly ? 'Read only' : stale ? 'Changed on the provider. Copy your draft before reloading.' : dirty ? 'Unsaved draft · kept in this tab' : 'Live provider file';
            reset.hidden = !dirty;
            save.disabled = !dirty || !!stale;
          };
          text.oninput = update;
          update();
          row.append(el('strong','',name),reset);
          if (!text.readOnly) row.append(save);
          editor.replaceChildren(row,status,text);
        } catch(e) { if (seq===serial) message(editor,explain(e)); }
      }
      const first = list.firstChild;
      await select(first.dataset.doc,first);
    } catch(e) { message(panel,explain(e)); }
  }
  function pc(body,a) {
    const api = window.VirtualOfficePreviews;
    const panel = $('#agentPreviewPanel');
    if (!api?.openPC || !panel) return message(body,'The PC is still loading. Reopen this tab in a moment.');
    let previous = panel.style.display !== 'none' ? api.getCurrentAgentId() : '';
    const restore = dock(body,panel);
    const bar = $('.ah-context',page);
    const id = key(a);
    const storageKey = 'vo.agent.pc.start.'+encodeURIComponent(id);
    const preferences = el('div','ah-pc-prefs');
    preferences.hidden = true;
    const toggle = btn('PC settings','gear',()=>{
      preferences.hidden = !preferences.hidden;
      toggle.setAttribute('aria-expanded',String(!preferences.hidden));
    },'ah-quiet ah-pc-settings');
    toggle.setAttribute('aria-expanded','false');
    toggle.title = 'PC settings';
    toggle.setAttribute('aria-label','PC settings');
    const initial = el('select');
    initial.setAttribute('aria-label','Open PC on');
    initial.add(new Option('Automatic','auto'));
    for (const name of ['Recent','Files','Outputs','Sources','Saved']) initial.add(new Option(name,name.toLowerCase()));
    try { initial.value = localStorage.getItem(storageKey) || 'auto'; } catch {}
    initial.onchange = () => {
      try { localStorage.setItem(storageKey,initial.value); }
      catch { _voNotify('Your browser did not save the start tab.','warning'); }
    };
    const start = el('label','ah-row','Open PC on');
    start.append(initial);
    preferences.append(start,el('span','ah-help',say('For {name} on this browser.',{name:a.name})));
    const bubble = btn('','monitor',()=>{ api.toggleBubble(id); sync(); },'ah-quiet');
    function sync() {
      const show = api.isBubbleVisible(id);
      bubble.hidden = !api.getTargets().some(t=>t.agentId === id && !t.workspaceOnly);
      bubble.setAttribute('aria-pressed',String(show));
      $('span',bubble).textContent = show ? 'Hide PC bubble' : 'Show PC bubble';
    }
    toggle.addEventListener('click',sync);
    sync();
    preferences.append(bubble);
    body.prepend(preferences);
    bar.insertBefore(toggle,bar.lastChild);
    const pop = btn('Pop out','window',()=>{ previous = ''; exitTo(()=>api.openPC(key(a))); },'ah-quiet');
    bar.insertBefore(pop,bar.lastChild);
    release = () => {
      api.closeWindow();
      restore();
      if (previous) api.openPC(previous);
    };
    api.openPC(id,{section:initial.value || 'auto'});
  }
  async function activity(body,a) {
    const head = el('div','ah-row');
    heading(head,'Activity','Current task, recent messages and events.');
    head.append(btn('Refresh','refresh',()=>show('activity')));
    body.append(head);
    const now = el('div','ah-block');
    now.append(chip(a),el('p','',a.task || say('No current task')));
    body.append(now);
    const ex = _agentLastExchange(a);
    function group(title, entries) {
      const rows = entries.filter(Boolean);
      if (!rows.length) return;
      const card = el('div','ah-block');
      card.append(el('h3','',title));
      rows.forEach(item=>card.append(el('p','ah-log',String(item))));
      body.append(card);
    }
    group('Last request',[ex.input?.text]);
    group('Last response',[ex.output?.text]);
    group('Plan',a.intentHistory || []);
    group('Event log',(a.logHistory || []).slice(-60).reverse());
    const d = await getWork(a).catch(()=>null);
    if (d?.activity?.length) {
      const history = el('div','ah-block');
      history.append(el('h3','','Recent activity'));
      const list = el('div');
      list.innerHTML = _agentWorkspaceRecentActivity(d,12);
      history.append(list);
      body.append(history);
    } else if (body.children.length===2) {
      body.append(el('p','ah-help','No recent activity reported for this agent.'));
    }
  }
  window.VOAgentHub = { open, attach, detach, show, portrait, documents, autoBubbles, setAuto };
})();
