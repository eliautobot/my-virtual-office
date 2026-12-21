(function () {
  'use strict';

  var root = document.documentElement;
  var PRESET_KEY = 'vo-ui-preset';
  var CUSTOM_KEY = 'vo-ui-custom-theme';
  var MODE_KEY = 'vo-ui-theme';
  var validPresets = ['classic', 'midnight', 'cozy', 'nord', 'cyberpunk', 'retro', 'gameboy', 'custom'];
  var colorKeys = [
    ['bg0', 'Page background'],
    ['bg1', 'Window background'],
    ['bg2', 'Card background'],
    ['bg3', 'Control background'],
    ['text1', 'Primary text'],
    ['text2', 'Secondary text'],
    ['text3', 'Muted text'],
    ['accent', 'Primary accent'],
    ['accent2', 'Secondary accent'],
    ['borderSoft', 'Soft border'],
    ['borderStrong', 'Strong border'],
    ['info', 'Info'],
    ['success', 'Success'],
    ['warning', 'Warning'],
    ['danger', 'Danger']
  ];

  // Palette key -> design token written on <html> for the Custom theme.
  var tokenNames = {
    bg0:'--vo-surface-0', bg1:'--vo-surface-1', bg2:'--vo-surface-2', bg3:'--vo-surface-3',
    text1:'--vo-text-1', text2:'--vo-text-2', text3:'--vo-text-3',
    accent:'--vo-accent', accent2:'--vo-accent-2', accentContrast:'--vo-accent-ink',
    borderSoft:'--vo-border-subtle', borderStrong:'--vo-border-strong',
    info:'--vo-info', success:'--vo-success', warning:'--vo-warning', danger:'--vo-danger'
  };
  var CUSTOM_VARS_KEY = 'vo-ui-custom-vars';

  // Same values as the palettes in ui-tokens.css (the CSS is the source of truth; this copy
  // only seeds the Custom theme editor). tests/test_v08_design_tokens.py keeps them in sync.
  var palettes = {
    midnight: {
      dark: { bg0:'#09090f', bg1:'#101018', bg2:'#171721', bg3:'#1f1f2b', text1:'#f4f4fb', text2:'#c9c9da', text3:'#9a9ab2', accent:'#a78bfa', accent2:'#38bdf8', borderSoft:'#2a2a3b', borderStrong:'#6a6a8c', info:'#38bdf8', success:'#4ade80', warning:'#fbbf24', danger:'#fb7185', accentContrast:'#160f2e' },
      light: { bg0:'#ebebf3', bg1:'#f6f6fb', bg2:'#ffffff', bg3:'#efeff6', text1:'#14141f', text2:'#33334a', text3:'#55556e', accent:'#6d28d9', accent2:'#0369a1', borderSoft:'#dadae7', borderStrong:'#7a7a98', info:'#0369a1', success:'#15803d', warning:'#a15c00', danger:'#be123c', accentContrast:'#ffffff' }
    },
    cozy: {
      dark: { bg0:'#120d0a', bg1:'#1a1410', bg2:'#231b15', bg3:'#2e241c', text1:'#f7efe6', text2:'#dccbb8', text3:'#b39c87', accent:'#f4b860', accent2:'#ec9474', borderSoft:'#3b2f25', borderStrong:'#8f7864', info:'#93badf', success:'#9fd27e', warning:'#f4c35a', danger:'#f28c7c', accentContrast:'#1e1408' },
      light: { bg0:'#efe5d8', bg1:'#faf4ec', bg2:'#fffcf7', bg3:'#f4ebe0', text1:'#2a1d14', text2:'#4a3728', text3:'#6b5543', accent:'#924a10', accent2:'#a3412a', borderSoft:'#e0d1bd', borderStrong:'#8c7764', info:'#2c628c', success:'#3d6922', warning:'#875200', danger:'#b0261e', accentContrast:'#ffffff' }
    },
    nord: {
      dark: { bg0:'#1d2129', bg1:'#242933', bg2:'#2b303b', bg3:'#343a47', text1:'#eceff4', text2:'#d3d9e4', text3:'#a9b3c6', accent:'#88c0d0', accent2:'#c09cba', borderSoft:'#3b4252', borderStrong:'#71809b', info:'#8fb0d2', success:'#a9c592', warning:'#ebcb8b', danger:'#e7959a', accentContrast:'#132029' },
      light: { bg0:'#e3e8ef', bg1:'#eef1f6', bg2:'#fafbfc', bg3:'#e6eaf1', text1:'#1d232e', text2:'#38404f', text3:'#525c70', accent:'#2b6579', accent2:'#774c71', borderSoft:'#cfd6e1', borderStrong:'#6b7890', info:'#365c88', success:'#3c682a', warning:'#855700', danger:'#a3343c', accentContrast:'#ffffff' }
    },
    classic: {
      dark: {
        bg0:'#070b13', bg1:'#0d1422', bg2:'#131c2c', bg3:'#1b2638',
        text1:'#f3f6fb', text2:'#c3cddc', text3:'#8d9ab0',
        accent:'#f5c84c', accent2:'#60a5fa', borderSoft:'#243247',
        borderStrong:'#5b6f8c', info:'#60a5fa', success:'#4ade80',
        warning:'#fbbf24', danger:'#fb7185', accentContrast:'#1a1405'
      },
      light: {
        bg0:'#e9eef5', bg1:'#f8fafc', bg2:'#ffffff', bg3:'#eef2f7',
        text1:'#0f172a', text2:'#334155', text3:'#556378',
        accent:'#8a5800', accent2:'#1d4ed8', borderSoft:'#d5dde8',
        borderStrong:'#7b8aa0', info:'#1d4ed8', success:'#15803d',
        warning:'#a15c00', danger:'#be123c', accentContrast:'#ffffff'
      }
    },
    retro: {
      dark: {
        bg0:'#160d20', bg1:'#21122f', bg2:'#2c1840', bg3:'#3a2152',
        text1:'#fff4d6', text2:'#f0cdfa', text3:'#c9a3dc',
        accent:'#ffb000', accent2:'#2de2e6', borderSoft:'#4a2d63',
        borderStrong:'#a173b8', info:'#2de2e6', success:'#63f58a',
        warning:'#ffd166', danger:'#ff6b85', accentContrast:'#211128'
      },
      light: {
        bg0:'#ead8b5', bg1:'#fff4d8', bg2:'#fffaf0', bg3:'#f3e3c4',
        text1:'#2b1734', text2:'#45244c', text3:'#6a4470',
        accent:'#8f3f00', accent2:'#006e78', borderSoft:'#dcc39c',
        borderStrong:'#7d5a48', info:'#006e78', success:'#2c6a32',
        warning:'#8a5200', danger:'#a9203e', accentContrast:'#fff8e8'
      }
    },
    cyberpunk: {
      dark: {
        bg0:'#05020d', bg1:'#0c0920', bg2:'#15102c', bg3:'#21133a',
        text1:'#f9f7ff', text2:'#d9ccff', text3:'#ab98ca',
        accent:'#00f5ff', accent2:'#ff2bd6', borderSoft:'#33204f',
        borderStrong:'#00bfc8', info:'#00f5ff', success:'#64ff72',
        warning:'#ffe14d', danger:'#ff4f8b', accentContrast:'#031116'
      },
      light: {
        bg0:'#eae5f5', bg1:'#faf8ff', bg2:'#ffffff', bg3:'#f1ecfb',
        text1:'#180d2d', text2:'#2f1748', text3:'#5a4472',
        accent:'#006f78', accent2:'#b00091', borderSoft:'#ddd3ee',
        borderStrong:'#6f4f93', info:'#006f78', success:'#16703b',
        warning:'#8a5a00', danger:'#b40c4c', accentContrast:'#ffffff'
      }
    },
    gameboy: {
      dark: {
        bg0:'#0f1a0f', bg1:'#152315', bg2:'#1d2e1d', bg3:'#283d28',
        text1:'#d6e8a8', text2:'#bfd48f', text3:'#9fb874',
        accent:'#9bbc0f', accent2:'#6f9a22', borderSoft:'#2f472d',
        borderStrong:'#6f8f45', info:'#b0cf45', success:'#b7d84b',
        warning:'#e8c547', danger:'#ec8a6f', accentContrast:'#0f380f'
      },
      light: {
        bg0:'#8bac0f', bg1:'#b4cf52', bg2:'#cadc9f', bg3:'#bdd286',
        text1:'#0f380f', text2:'#183f17', text3:'#1a3f19',
        accent:'#0f380f', accent2:'#306230', borderSoft:'#7f9a3a',
        borderStrong:'#274f27', info:'#163f1a', success:'#174f22',
        warning:'#5a3b00', danger:'#6b1f16', accentContrast:'#d8e9ae'
      }
    }
  };

  // Cards in the Theme Studio. icon: a name in the icon sprite (index.html <symbol id="i-*">).
  var presetMeta = {
    classic: { name:'Classic', icon:'sparkle', description:'Deep navy and warm gold. The polished Virtual Office look.', swatches:['#f5c84c','#0d1422','#60a5fa'] },
    midnight: { name:'Midnight', icon:'monitor', description:'Graphite glass with a soft violet glow. Calm and focused.', swatches:['#a78bfa','#101018','#38bdf8'] },
    cozy: { name:'Cozy', icon:'office', description:'Espresso, cream and amber. Warm like the 3D High office at dusk.', swatches:['#f4b860','#1a1410','#ec9474'] },
    nord: { name:'Nord', icon:'globe', description:'Arctic blue-grey with frost accents. Cool, quiet and easy on the eyes.', swatches:['#88c0d0','#242933','#c09cba'] },
    cyberpunk: { name:'Cyberpunk Neon', icon:'pulse', description:'Electric cyan, hot magenta, dark glass and neon glow.', swatches:['#00f5ff','#15102c','#ff2bd6'] },
    retro: { name:'Retro Pixel', icon:'grid', description:'Arcade titles, hard pixel edges and warm 8-bit colour.', swatches:['#ffb000','#321b46','#2de2e6'] },
    gameboy: { name:'Gameboy Classic', icon:'chip', description:'Four-shade grey-green nostalgia with crisp pixel controls.', swatches:['#9bbc0f','#0f380f','#cadc9f'] },
    custom: { name:'Custom Theme', icon:'palette', description:'Build your own palette, type, corners, shadows and density.', swatches:['#f472b6','#22d3ee','#a3e635'] }
  };

  var shapeOptions = {
    square:{xs:'0px', sm:'0px', md:'0px', lg:'0px'},
    pixel:{xs:'0px', sm:'2px', md:'4px', lg:'6px'},
    rounded:{xs:'4px', sm:'8px', md:'12px', lg:'16px'},
    pill:{xs:'8px', sm:'18px', md:'22px', lg:'26px'}
  };
  var fontOptions = {
    clean:{
      ui:'"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
      display:'"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    },
    modern:{
      ui:'"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
      display:'"Press Start 2P", ui-monospace, monospace'
    },
    pixel:{
      ui:'"Press Start 2P", ui-monospace, monospace',
      display:'"Press Start 2P", ui-monospace, monospace'
    },
    mono:{
      ui:'"SFMono-Regular", Consolas, "Liberation Mono", monospace',
      display:'"SFMono-Regular", Consolas, "Liberation Mono", monospace'
    }
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function validColor(value, fallback) {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  }

  function readableAccentText(color) {
    var value = validColor(color, '#000000').slice(1);
    var channels = [0, 2, 4].map(function (index) {
      var channel = parseInt(value.slice(index, index + 2), 16) / 255;
      return channel <= .03928 ? channel / 12.92 : Math.pow((channel + .055) / 1.055, 2.4);
    });
    var luminance = .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
    // Use dark ink as soon as white would drop below 4.5:1. In the
    // narrow crossover range, pure black has more contrast than #111.
    if (1.05 / (luminance + .05) >= 4.5) return '#ffffff';
    return (luminance + .05) / .05561 >= 4.5 ? '#111111' : '#000000';
  }

  // Pixel presets keep the pixel font for titles, tabs and numbers only (sentences and
  // controls stay in the UI font so labels do not wrap or overflow).
  function baseStyle(name) {
    if (name === 'retro') return {font:'modern', shape:'pixel', shadow:'flat', density:'compact'};
    if (name === 'cyberpunk') return {font:'clean', shape:'pixel', shadow:'glow', density:'comfortable'};
    if (name === 'gameboy') return {font:'modern', shape:'pixel', shadow:'flat', density:'compact'};
    return {font:'clean', shape:'rounded', shadow:'soft', density:'comfortable'};
  }

  function customFromBase(base) {
    var normalized = palettes[base] ? base : 'classic';
    var style = baseStyle(normalized);
    return {
      version:1,
      name:'My Custom Theme',
      base:normalized,
      font:style.font,
      shape:style.shape,
      shadow:style.shadow,
      density:style.density,
      modes:clone(palettes[normalized])
    };
  }

  function normalizeCustom(candidate) {
    var fallback = customFromBase(candidate && candidate.base);
    if (!candidate || typeof candidate !== 'object') return fallback;
    fallback.name = typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim().slice(0, 40) : fallback.name;
    fallback.font = fontOptions[candidate.font] ? candidate.font : fallback.font;
    fallback.shape = shapeOptions[candidate.shape] ? candidate.shape : fallback.shape;
    fallback.shadow = ['flat','soft','glow'].indexOf(candidate.shadow) >= 0 ? candidate.shadow : fallback.shadow;
    fallback.density = ['compact','comfortable'].indexOf(candidate.density) >= 0 ? candidate.density : fallback.density;
    ['dark','light'].forEach(function (mode) {
      var incoming = candidate.modes && candidate.modes[mode] || {};
      Object.keys(fallback.modes[mode]).forEach(function (key) {
        fallback.modes[mode][key] = validColor(incoming[key], fallback.modes[mode][key]);
      });
      // Ink is derived, not a user-facing color. Correct older saved
      // accents on read without writing the user's palette back.
      var colors = fallback.modes[mode];
      if (colors.accent !== palettes[fallback.base][mode].accent) {
        colors.accentContrast = readableAccentText(colors.accent);
      }
    });
    return fallback;
  }

  function loadCustom() {
    try {
      return normalizeCustom(JSON.parse(localStorage.getItem(CUSTOM_KEY) || 'null'));
    } catch (e) {
      return customFromBase('classic');
    }
  }

  function currentPreset() {
    return validPresets.indexOf(root.dataset.uiPreset) >= 0 ? root.dataset.uiPreset : 'classic';
  }

  function currentMode() {
    return root.dataset.uiTheme === 'light' ? 'light' : 'dark';
  }

  var customStyleNames = [
    '--vo-font-ui','--vo-font-pixel','--vo-radius-xs','--vo-radius-sm','--vo-radius-md','--vo-radius-lg',
    '--vo-shadow-1','--vo-shadow-2','--vo-shadow-3','--vo-control-h','--vo-border-w',
    '--vo-display-weight','--vo-pixel-sm','--vo-pixel-md','--vo-pixel-lg'
  ];

  function clearCustomProperties() {
    Object.keys(tokenNames).forEach(function (key) { root.style.removeProperty(tokenNames[key]); });
    customStyleNames.forEach(function (name) { root.style.removeProperty(name); });
  }

  // Every CSS variable the Custom theme sets, per mode. Cached in localStorage so the inline
  // <head> snippet on each page can paint the custom palette before any script loads.
  function customVariables(theme, mode) {
    var colors = theme.modes[mode];
    var vars = {};
    Object.keys(tokenNames).forEach(function (key) {
      if (colors[key]) vars[tokenNames[key]] = colors[key];
    });
    var fonts = fontOptions[theme.font];
    var shape = shapeOptions[theme.shape];
    vars['--vo-font-ui'] = fonts.ui;
    vars['--vo-font-pixel'] = fonts.display;
    var pixelTitles = /Press Start/.test(fonts.display);
    vars['--vo-display-weight'] = pixelTitles ? '400' : '650';
    vars['--vo-pixel-sm'] = pixelTitles ? '.6875rem' : '.75rem';
    vars['--vo-pixel-md'] = pixelTitles ? '.75rem' : '.8125rem';
    vars['--vo-pixel-lg'] = pixelTitles ? '1rem' : '1.0625rem';
    vars['--vo-radius-xs'] = shape.xs;
    vars['--vo-radius-sm'] = shape.sm;
    vars['--vo-radius-md'] = shape.md;
    vars['--vo-radius-lg'] = shape.lg;
    vars['--vo-control-h'] = theme.density === 'compact' ? '34px' : '38px';
    if (theme.shadow === 'flat') {
      vars['--vo-border-w'] = '2px';
      vars['--vo-shadow-1'] = '3px 3px 0 ' + colors.borderSoft;
      vars['--vo-shadow-2'] = '4px 4px 0 ' + colors.borderStrong;
      vars['--vo-shadow-3'] = '6px 6px 0 ' + colors.borderStrong;
    } else if (theme.shadow === 'glow') {
      vars['--vo-shadow-2'] = '0 0 18px color-mix(in srgb, ' + colors.accent + ' 25%, transparent)';
      vars['--vo-shadow-3'] = '0 18px 60px color-mix(in srgb, ' + colors.accent + ' 18%, transparent), 0 0 24px color-mix(in srgb, ' + colors.accent2 + ' 12%, transparent)';
    }
    return vars;
  }

  function applyCustomVariables(custom) {
    var theme = normalizeCustom(custom);
    root.dataset.uiFontStyle = theme.font;
    var vars = customVariables(theme, currentMode());
    Object.keys(vars).forEach(function (name) { root.style.setProperty(name, vars[name]); });
    try {
      localStorage.setItem(CUSTOM_VARS_KEY, JSON.stringify({
        dark: customVariables(theme, 'dark'),
        light: customVariables(theme, 'light')
      }));
    } catch (e) { /* The theme still applies for this page. */ }
  }

  function syncModeButtons() {
    var mode = currentMode();
    document.querySelectorAll('[data-theme-mode]').forEach(function (button) {
      var active = button.dataset.themeMode === mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-ui-theme-toggle]').forEach(function (button) {
      var next = mode === 'dark' ? 'light' : 'dark';
      button.textContent = next === 'light' ? 'Light' : 'Dark';
    });
  }

  function syncPresetCards() {
    var preset = currentPreset();
    document.querySelectorAll('.theme-preset-card').forEach(function (card) {
      var active = card.dataset.preset === preset;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
      var state = card.querySelector('.theme-card-state');
      if (state) state.textContent = active ? 'Applied' : 'Apply';
    });
    var label = document.querySelector('.theme-current-name');
    if (label) label.textContent = preset === 'custom' ? loadCustom().name : presetMeta[preset].name;
  }

  function updateMetaColor() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var preset = currentPreset();
    var color;
    if (preset === 'custom') color = loadCustom().modes[currentMode()].bg1;
    else color = palettes[preset][currentMode()].bg1;
    meta.setAttribute('content', color);
  }

  function announce(message) {
    var status = document.querySelector('.theme-save-status');
    if (!status) return;
    status.textContent = message;
    status.classList.add('visible');
    window.clearTimeout(announce.timer);
    announce.timer = window.setTimeout(function () { status.classList.remove('visible'); }, 1800);
  }

  function refreshStudio() {
    syncPresetCards();
    syncModeButtons();
    var custom = loadCustom();
    var suite = document.getElementById('ui-theme-suite');
    if (!suite) return;
    var name = suite.querySelector('[data-custom-field="name"]');
    var base = suite.querySelector('[data-custom-field="base"]');
    var font = suite.querySelector('[data-custom-field="font"]');
    var shape = suite.querySelector('[data-custom-field="shape"]');
    var shadow = suite.querySelector('[data-custom-field="shadow"]');
    var density = suite.querySelector('[data-custom-field="density"]');
    if (name && document.activeElement !== name) name.value = custom.name;
    if (base) base.value = custom.base;
    if (font) font.value = custom.font;
    if (shape) shape.value = custom.shape;
    if (shadow) shadow.value = custom.shadow;
    if (density) density.value = custom.density;
    colorKeys.forEach(function (entry) {
      var input = suite.querySelector('[data-color-key="' + entry[0] + '"]');
      if (input) input.value = custom.modes[currentMode()][entry[0]];
      var value = suite.querySelector('[data-color-value="' + entry[0] + '"]');
      if (value) value.textContent = custom.modes[currentMode()][entry[0]].toUpperCase();
    });
    var editingLabel = suite.querySelector('.theme-mode-editing');
    if (editingLabel) editingLabel.textContent = currentMode() === 'dark' ? 'Editing dark palette' : 'Editing light palette';
  }

  function emitChange() {
    updateMetaColor();
    syncModeButtons();
    syncPresetCards();
    window.dispatchEvent(new CustomEvent('vo-theme-change', {
      detail:{preset:currentPreset(), mode:currentMode()}
    }));
  }

  function applyPreset(preset, persist) {
    var normalized = validPresets.indexOf(preset) >= 0 ? preset : 'classic';
    clearCustomProperties();
    root.dataset.uiPreset = normalized;
    root.dataset.uiFontStyle = baseStyle(normalized).font;
    if (normalized === 'custom') applyCustomVariables(loadCustom());
    if (persist) {
      try { localStorage.setItem(PRESET_KEY, normalized); } catch (e) { /* Ignore storage errors. */ }
    }
    emitChange();
    refreshStudio();
  }

  function setMode(mode, persist) {
    root.dataset.uiTheme = mode === 'light' ? 'light' : 'dark';
    if (persist) {
      try { localStorage.setItem(MODE_KEY, currentMode()); } catch (e) { /* Ignore storage errors. */ }
    }
    if (currentPreset() === 'custom') {
      clearCustomProperties();
      applyCustomVariables(loadCustom());
    }
    emitChange();
    refreshStudio();
  }

  function saveCustom(custom, message) {
    var normalized = normalizeCustom(custom);
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(normalized));
      localStorage.setItem(PRESET_KEY, 'custom');
    } catch (e) { /* Theme still applies for this page. */ }
    clearCustomProperties();
    root.dataset.uiPreset = 'custom';
    applyCustomVariables(normalized);
    emitChange();
    refreshStudio();
    announce(message || 'Custom theme saved');
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function syncIconOnlyButton(button) {
    if (!button || button.tagName !== 'BUTTON') return;
    var label = (button.textContent || '').replace(/\s+/g, ' ').trim();
    var iconOnly = !!label && Array.from(label).length <= 12 && !/[\p{L}\p{N}]/u.test(label);
    button.classList.toggle('ui-icon-only', iconOnly);
  }

  function syncIconOnlyButtons(scope) {
    if (!scope) return;
    if (scope.nodeType === 1 && scope.matches('button')) syncIconOnlyButton(scope);
    if (scope.querySelectorAll) scope.querySelectorAll('button').forEach(syncIconOnlyButton);
  }

  // Tag symbol-only buttons once per surface instead of observing every DOM change in the page
  // (a whole-document observer ran on every streamed chat token). Windows opened through
  // VOUI.openWindow fire vo:window-open, which re-tags that window.
  function watchIconOnlyButtons() {
    syncIconOnlyButtons(document);
    window.addEventListener('vo:window-open', function (event) {
      syncIconOnlyButtons(event.detail && event.detail.element);
    });
  }

  function labeledSelect(labelText, field, choices) {
    var label = element('label', 'theme-field');
    label.appendChild(element('span', 'theme-field-label', labelText));
    var select = element('select', 'theme-select');
    select.dataset.customField = field;
    choices.forEach(function (choice) {
      var option = element('option', '', choice[1]);
      option.value = choice[0];
      select.appendChild(option);
    });
    label.appendChild(select);
    return label;
  }

  function buildThemeStudio() {
    var suite = document.getElementById('ui-theme-suite');
    if (!suite || suite.dataset.ready) return;
    suite.dataset.ready = 'true';

    var hero = element('div', 'theme-studio-hero');
    var heroCopy = element('div');
    heroCopy.appendChild(element('div', 'mm-section-title', 'Theme Studio'));
    heroCopy.appendChild(element('p', 'theme-studio-copy', 'Choose a complete interface style, then switch between its dark and light palettes. Your selection follows you across Office, Chat, SMS, Cron, and Models.'));
    hero.appendChild(heroCopy);
    var current = element('div', 'theme-current-pill');
    current.appendChild(element('span', '', 'Current'));
    current.appendChild(element('strong', 'theme-current-name', 'Classic'));
    hero.appendChild(current);
    suite.appendChild(hero);

    var modeBar = element('div', 'theme-mode-bar');
    modeBar.appendChild(element('span', 'theme-mode-label', 'Appearance'));
    var modeGroup = element('div', 'theme-segmented');
    [['dark','Dark'],['light','Light']].forEach(function (choice) {
      var button = element('button', '', choice[1]);
      button.type = 'button';
      button.dataset.themeMode = choice[0];
      button.addEventListener('click', function () {
        setMode(choice[0], true);
        announce((choice[0] === 'dark' ? 'Dark' : 'Light') + ' palette applied');
      });
      modeGroup.appendChild(button);
    });
    modeBar.appendChild(modeGroup);
    suite.appendChild(modeBar);

    var heading = element('div', 'theme-subheading', 'Theme presets');
    suite.appendChild(heading);
    var grid = element('div', 'theme-preset-grid');
    validPresets.forEach(function (id) {
      var meta = presetMeta[id];
      var card = element('button', 'theme-preset-card');
      card.type = 'button';
      card.dataset.preset = id;
      card.setAttribute('aria-label', 'Apply ' + meta.name + ' theme');
      var preview = element('span', 'theme-card-preview theme-card-preview-' + id);
      var dots = element('span', 'theme-card-swatches');
      meta.swatches.forEach(function (color) {
        var dot = element('i');
        dot.style.backgroundColor = color;
        dots.appendChild(dot);
      });
      var mini = element('span', 'theme-card-mini-window');
      if (window.VOIcon && window.VOIcon.svg) mini.appendChild(window.VOIcon.svg(meta.icon));
      preview.appendChild(mini);
      preview.appendChild(dots);
      card.appendChild(preview);
      var copy = element('span', 'theme-card-copy');
      copy.appendChild(element('strong', '', meta.name));
      copy.appendChild(element('small', '', meta.description));
      card.appendChild(copy);
      card.appendChild(element('span', 'theme-card-state', 'Apply'));
      card.addEventListener('click', function () {
        applyPreset(id, true);
        announce(meta.name + ' applied');
        if (id === 'custom') {
          var editor = suite.querySelector('.theme-custom-editor');
          if (editor) editor.scrollIntoView({behavior:'smooth', block:'start'});
        }
      });
      grid.appendChild(card);
    });
    suite.appendChild(grid);

    var editor = element('div', 'theme-custom-editor');
    var editorHead = element('div', 'theme-custom-head');
    var editorCopy = element('div');
    editorCopy.appendChild(element('div', 'theme-subheading', 'Custom theme builder'));
    editorCopy.appendChild(element('p', 'theme-studio-copy', 'Start from any preset and tune both its dark and light palettes. Changes preview and save automatically.'));
    editorHead.appendChild(editorCopy);
    var saveState = element('span', 'theme-save-status', 'Saved');
    saveState.setAttribute('aria-live', 'polite');
    editorHead.appendChild(saveState);
    editor.appendChild(editorHead);

    var controls = element('div', 'theme-custom-controls');
    var nameLabel = element('label', 'theme-field theme-field-wide');
    nameLabel.appendChild(element('span', 'theme-field-label', 'Theme name'));
    var nameInput = element('input', 'theme-text-input');
    nameInput.type = 'text';
    nameInput.maxLength = 40;
    nameInput.dataset.customField = 'name';
    nameLabel.appendChild(nameInput);
    controls.appendChild(nameLabel);
    controls.appendChild(labeledSelect('Start from', 'base', [
      ['classic','Classic'],['midnight','Midnight'],['cozy','Cozy'],['nord','Nord'],['cyberpunk','Cyberpunk Neon'],['retro','Retro Pixel'],['gameboy','Gameboy Classic']
    ]));
    controls.appendChild(labeledSelect('Typography', 'font', [
      ['clean','Clean (Inter everywhere)'],['modern','Modern + pixel titles'],['pixel','Pixel everywhere'],['mono','Monospace']
    ]));
    controls.appendChild(labeledSelect('Border shape', 'shape', [
      ['square','Square'],['pixel','Pixel cut'],['rounded','Rounded'],['pill','Extra rounded']
    ]));
    controls.appendChild(labeledSelect('Effects', 'shadow', [
      ['flat','Flat / hard shadow'],['soft','Soft depth'],['glow','Neon glow']
    ]));
    controls.appendChild(labeledSelect('Density', 'density', [
      ['compact','Compact'],['comfortable','Comfortable']
    ]));
    editor.appendChild(controls);

    var paletteHead = element('div', 'theme-palette-head');
    paletteHead.appendChild(element('div', 'theme-subheading', 'Color palette'));
    paletteHead.appendChild(element('span', 'theme-mode-editing', 'Editing dark palette'));
    editor.appendChild(paletteHead);
    var colors = element('div', 'theme-color-grid');
    colorKeys.forEach(function (entry) {
      var label = element('label', 'theme-color-field');
      var input = element('input', 'theme-color-input');
      input.type = 'color';
      input.dataset.colorKey = entry[0];
      label.appendChild(input);
      var colorCopy = element('span');
      colorCopy.appendChild(element('strong', '', entry[1]));
      var value = element('small', '', '#000000');
      value.dataset.colorValue = entry[0];
      colorCopy.appendChild(value);
      label.appendChild(colorCopy);
      colors.appendChild(label);
    });
    editor.appendChild(colors);

    var sample = element('div', 'theme-live-preview');
    var sampleTop = element('div', 'theme-preview-title');
    sampleTop.appendChild(element('span', '', 'LIVE PREVIEW'));
    sampleTop.appendChild(element('span', 'theme-preview-status', 'Online'));
    sample.appendChild(sampleTop);
    var sampleBody = element('div', 'theme-preview-body');
    sampleBody.appendChild(element('strong', '', 'Your custom interface'));
    sampleBody.appendChild(element('p', '', 'Text, surfaces, borders, accents, spacing, and controls update together.'));
    var sampleInput = element('input');
    sampleInput.value = 'Preview field';
    sampleInput.setAttribute('aria-label', 'Theme preview input');
    sampleBody.appendChild(sampleInput);
    var sampleButtons = element('div', 'theme-preview-actions');
    sampleButtons.appendChild(element('button', 'theme-preview-primary', 'Primary action'));
    sampleButtons.appendChild(element('button', '', 'Secondary'));
    sampleBody.appendChild(sampleButtons);
    sample.appendChild(sampleBody);
    editor.appendChild(sample);

    var actions = element('div', 'theme-custom-actions');
    var reset = element('button', 'theme-reset-button', 'Reset from base');
    reset.type = 'button';
    reset.addEventListener('click', function () {
      var custom = loadCustom();
      custom = customFromBase(custom.base);
      saveCustom(custom, 'Custom theme reset');
    });
    var duplicate = element('button', 'theme-apply-button', 'Customize active preset');
    duplicate.type = 'button';
    duplicate.addEventListener('click', function () {
      var active = currentPreset();
      if (active === 'custom') active = loadCustom().base;
      saveCustom(customFromBase(active), presetMeta[active].name + ' copied to Custom');
    });
    actions.appendChild(reset);
    actions.appendChild(duplicate);
    editor.appendChild(actions);
    suite.appendChild(editor);

    controls.addEventListener('input', function (event) {
      var field = event.target.dataset.customField;
      if (!field || field === 'base') return;
      var custom = loadCustom();
      custom[field] = event.target.value;
      saveCustom(custom, 'Custom theme updated');
    });
    controls.addEventListener('change', function (event) {
      var field = event.target.dataset.customField;
      if (!field) return;
      if (field === 'base') {
        saveCustom(customFromBase(event.target.value), presetMeta[event.target.value].name + ' loaded');
        return;
      }
      var custom = loadCustom();
      custom[field] = event.target.value;
      saveCustom(custom, 'Custom theme updated');
    });
    colors.addEventListener('input', function (event) {
      var key = event.target.dataset.colorKey;
      if (!key) return;
      var custom = loadCustom();
      custom.modes[currentMode()][key] = event.target.value;
      if (key === 'accent') custom.modes[currentMode()].accentContrast = readableAccentText(event.target.value);
      saveCustom(custom, 'Color updated');
    });
  }

  function init() {
    var storedPreset = 'classic';
    try {
      storedPreset = localStorage.getItem(PRESET_KEY) || root.dataset.uiPreset || 'classic';
    } catch (e) {
      storedPreset = root.dataset.uiPreset || 'classic';
    }
    if (validPresets.indexOf(storedPreset) < 0) storedPreset = 'classic';
    applyPreset(storedPreset, false);
    buildThemeStudio();
    watchIconOnlyButtons();
    refreshStudio();

    var observer = new MutationObserver(function (records) {
      var modeChanged = records.some(function (record) {
        return record.attributeName === 'data-ui-theme';
      });
      if (!modeChanged) return;
      if (currentPreset() === 'custom') {
        clearCustomProperties();
        applyCustomVariables(loadCustom());
      }
      emitChange();
      refreshStudio();
    });
    observer.observe(root, {attributes:true, attributeFilter:['data-ui-theme']});

    window.addEventListener('storage', function (event) {
      if ([PRESET_KEY, CUSTOM_KEY, MODE_KEY].indexOf(event.key) < 0) return;
      var preset = localStorage.getItem(PRESET_KEY) || 'classic';
      root.dataset.uiTheme = localStorage.getItem(MODE_KEY) === 'light' ? 'light' : 'dark';
      applyPreset(preset, false);
    });
  }

  window.VOThemeSuite = {
    tagIconButtons:syncIconOnlyButtons,
    palettes:palettes,
    applyPreset:applyPreset,
    setMode:setMode,
    getPreset:currentPreset,
    getMode:currentMode,
    getCustom:loadCustom
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
