import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// Exercise the actual Settings reader, including old saved custom themes.
// Boot is deferred so these tests neither need a browser nor save settings.
function suite() {
  const store = new Map(),window = {};
  const document = {documentElement:{},readyState:'loading',addEventListener(){}};
  const localStorage = { getItem:key=>store.get(key) };
  vm.runInNewContext(readFileSync(new URL('../app/ui-themes.js',import.meta.url),'utf8'),{window,document,localStorage});
  return {api:window.VOThemeSuite,store};
}
function luminance(hex) {
  const linear=hex.slice(1).match(/../g).map(x=>parseInt(x,16)/255)
    .map(c=>c<=.04045?c/12.92:Math.pow((c+.055)/1.055,2.4));
  return linear[0]*.2126+linear[1]*.7152+linear[2]*.0722;
}
function contrast(a,b) {
  const [x,y]=[luminance(a),luminance(b)].sort((a,b)=>a-b);
  return (y+.05)/(x+.05);
}

test('a custom accent keeps readable text even when an old cache chose white ink',()=>{
  const {api,store}=suite();
  const accents=['#3388ee','#33ab5c','#cf7704',...Array.from({length:256},(_,i)=>'#'+i.toString(16).padStart(2,'0').repeat(3))];
  for(const accent of accents){
    const old={accent,accentContrast:'#ffffff'};
    const saved=JSON.stringify({base:'classic',modes:{dark:old,light:old}});
    store.set('vo-ui-custom-theme',saved);
    const theme=api.getCustom();
    for(const m of ['dark','light']){
      const colors=theme.modes[m];
      assert.equal(colors.accent,accent);
      assert.ok(contrast(accent,colors.accentContrast)>=4.5,accent+' '+m);
    }
    assert.equal(store.get('vo-ui-custom-theme'),saved);
  }
});

test('custom copies retain the original preset colors in both modes',()=>{
  const {api,store}=suite();
  for(const [base,palette] of Object.entries(api.palettes)){
    store.set('vo-ui-custom-theme',JSON.stringify({base}));
    assert.deepEqual(api.getCustom().modes,palette);
  }
});
