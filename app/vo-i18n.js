// MVO interface language. The English UI is the source catalogue and fallback.
// Load after the static shell, before office data or provider views are rendered.
(function () {
    'use strict';
    const storageKey = 'vo-ui-language';
    // Keys are both canonical BCP 47 tags and the only accepted pack names.
    const languages = {
        en: 'ltr', es: 'ltr', 'pt-BR': 'ltr', 'zh-Hans': 'ltr', ja: 'ltr', hi: 'ltr',
        de: 'ltr', ko: 'ltr', ru: 'ltr', fr: 'ltr', id: 'ltr', th: 'ltr',
    };
    const regionalDefaults = { pt: 'pt-BR', zh: 'zh-Hans' };
    const base = new URL('locales/', document.currentScript.src);
    const chooser = document.getElementById('mm-language');
    const notice = document.getElementById('mm-language-error');
    const attributes = ['title', 'aria-label', 'placeholder', 'alt', 'aria-description', 'label'];
    const skip = 'script,style,noscript,datalist,.vo-auth-token,.vo-apps-folder-path,.conn-head b,html[data-ui-preset=custom] .theme-current-name,svg,pre,code,kbd,[contenteditable],[translate="no"],[data-i18n-skip]';
    // Only direct text of UI controls. Never match arbitrary messages, filenames,
    // office/agent names, custom prompts, provider data or editable values.
    const controls = [
        '[data-i18n]', '#msg', '#submit', '#mm-language-error',
        '#main-menu-panel :is(label,button,h3,h4,h5,legend,summary,.mm-btn,.mm-label,.mm-hint,.mm-check,.mm-section-title,.mm-status:not([data-ap-id]),.settings-nav span,.vo-auth-hint,.ui-unsaved-indicator)',
        '#main-menu-panel option[value=""]', '#ui-theme-suite .theme-preview-status',
        '.cw-new,.cw-nav,.cw-nav span,.cw-note,.cw-drop div,.cw-earlier,.cw-back,.cw-view-head strong,.cw-tool[data-cm],.cw-effort .cw-tool-lb,.cw-queue,.cw-send,.cw-blocked',
        '.cw-rail-empty,.cw-empty,.cw-menu button,.cw-menu button span,.cw-project-new,.cw-side-head,.cw-rail-head,.cw-rail-label,.cw-search-clear,.cw-side-nav button,.cw-side-nav span',
        '.cw-tools :is(.cw-attach,.cw-mic,.cw-vm,.cw-perm,.cw-ctx) .cw-tool-lb,.cw-dock-tabs button,.cw-dock-empty,.cw-copy,.cw-action,.cw-act',
        ".provb .pv-l",
        ".ap .ap-head h2",
        ".ap .ap-kicker",
        ".ap .ap-sub",
        ".ap .ap-pill",
        ".ap .ap-hapi-t",
        ".ap .ap-hapi-page > p",
        ".ap .ap-ph .tag",
        ".ap .ap-side .hint",
        ".ap .ap-h",
        ".ap .ap-tabs .oc-group",
        ".ap .ap-tabs option",
        ".ap .ap-form label",
        ".ap .ap-form option",
        ".ap .ap-form .hint",
        ".ap .ap-form .ap-card h4",
        ".ap .ap-form .ap-card p",
        ".ap .btn:not(.ap-use)",
        ".ap .ap-confirm h3",
        ".ap .ap-confirm th",
        ".ap .ap-confirm .hint",
        ".ap .ap-confirm .tag",
        ".ap .ap-office-fold > summary",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .hint",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .hint > b",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .ap-card",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .ap-card > b",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .ap-card:not(.bad) > h4",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .ap-card.wait > .hint",
        ".ap .ap-tabbody[data-for$=\":connection\"] > .kv2 > b:not(.mono)",
        ".ap .ap-cmd > h3",
        ".ap .oc-heading h3",
        ".ap .oc-heading .hint",
        ".ap .oc-search select[name=\"pinned\"] option",
        ".ap .oc-search select[name=\"archive\"] option",
        ".ap .oc-search option[value=\"\"]",
        ".ap .oc-runtime label",
        ".ap .oc-runtime option[value=\"\"]",
        ".ap .oc-runtime select[name=\"minutes\"] option",
        ".ap .oc-runtime select[name=\"responseUsage\"] option",
        ".ap .oc-runtime select[name=\"fastMode\"] option",
        ".ap .oc-page .hint:not(.op-err)",
        ".ap .oc-receipt .op-main > strong",
        ".ap .oc-settings button",
        ".ap .oc-settings h5",
        ".ap .ocs-tools option",
        ".ap .ocs-sections option",
        ".ap .ocs-switch output",
        ".ap .ocs-title h4",
        ".ap .ocs-title a",
        ".ap .ocs-notice",
        ".ap .ocs-message",
        ".ap .ocs-tag",
        ".ap .ocs-error",
        ".ap .ocs-control > small",
        ".ap .op-pick",
        ".ap .op-policy label",
        ".ap .op-policy option",
        ".ap .op-acts .check",
        ".ap .op-model option[value=\"\"]",
        ".ap .op-secs button",
        ".ap .op-fields label:not(.check)",
        ".ap .op-fields select[name=\"repeat\"] option",
        ".ap .op-fields select[name=\"responder\"] option[value=\"auto\"]",
        ".ap .op-fields select[name=\"responder\"] option[value=\"mentions\"]",
        ".ap .op-fields select[name=\"responder\"] option[value=\"everyone\"]",
        ".ap .op-fields select[name=\"botId\"] option[value=\"\"]",
        ".ap .ap-tabbody > p.hint",
        ".ap .ap-tabbody > .ap-card:not(.bad) > p.hint",
        ".ap .ap-tabbody > .op-list > p.hint",
        ".ap .ap-tabbody > .op-grid .ap-card > p.hint",
        ".ap .letta-menu label",
        ".ap .letta-menu .ap-card > .ap-cmd > b",
        ".ap .letta-menu .ap-card > h4[data-i18n]",
        ".ap .letta-menu label option[value=\"\"]",
        ".ap .letta-menu label option[value=\"deny\"]",
        ".ap .letta-menu label option[value=\"allow\"]",
        ".ap .letta-body > p.hint",
        ".ap .letta-details > p.hint",
        ".ap .letta-results > p.hint",
        ".ap .letta-results > .op-list > p.hint",
        ".ap .pc-body label",
        ".ap .pc-body p.hint",
        ".ap .a0-menu label > b",
        ".ap .a0-menu summary",
        ".ap .a0-menu p.hint:not(details:not(.ap-card) p)",
        ".ap .a0-menu option[value=\"\"]",
        ".ap .nb-menu label",
        ".ap .nb-heading h3",
        ".ap .nb-menu p.hint",
        ".ap .nb-field > span",
        ".ap .nb-menu .nb-filter option",
        ".ap .nb-menu .nb-section option",
        ".ap .nb-menu .nb-name .tag",
        ".ap .ap-pl small",
        ".ap .kv2 > span:not(.nb-body details span)",
        ".ap .nb-body details .kv2 > b",
        ".ap .nb-body summary",
        ".ap .ocs-list > p",
        ".ap .ocs-version",
        ".ap .oc-page .tag",
        ".ap .ap-tabbody > form.op-fields > h4",
        ".ap .nb-field select[data-bool] option",
        ".oc-settings nav,.oc-settings optgroup,.oc-settings .ocs-info > strong[data-i18n],.ap-tabs optgroup",
        ".vo-conn-retry",
        ".vo-conn-text",
        ".vo-empty-action",
        ".vo-empty-action>span",
        ".vo-empty-title",
        ".vo-empty-text",
        ".vo-toast-text",
        ".vo-toast button",
        ".vo-action>.vo-btn-label",
        ".vo-action[data-vo-action=edit]",
        ".vo-agent-menu-text>strong",
        ".vo-agent-menu-text>small",
        ".vo-agent-menu-close",
        ".vo-agent-menu-status",
        ".vo-agent-menu-chip",
        "#vo-agent-list>.vo-empty",
        ".vo-provider-note-link",
        ".vo-office-save-status",
        ".vo-osp-mode",
        ".vo-osp-state",
        ".ui-edit-save-state",
        ".vo-edit-save-state",
        ".vo-conn-banner",
        ".vo-dialog .vo-window-title",
        ".vo-dialog .vo-window-foot button",
        ".vo-dialog .vo-dialog-body>p",
        ".vo-dialog .vo-dialog-body>.vo-field-label",
        ".mtg-section-title",
        ".mtg-badge-active",
        ".mtg-badge-completed",
        ".mtg-response-expand",
        ".mtg-response-none",
        ".mtg-btn",
        ".mtg-empty",
        ".mtg-label",
        ".mtg-label>.vo-meta",
        ".mtg-tab",
        ".sidebar-mtg-empty",
        ".proj-btn",
        ".proj-search",
        ".proj-select",
        ".proj-select:not([data-filter=tag]) option",
        ".proj-select[data-filter=tag] option[value=\"\"]",
        ".proj-form-select option",
        ".proj-review-select option",
        "#detail-pri option",
        "#detail-assignee option[value=\"\"]",
        ".proj-loading>div:not(.proj-loading-detail)",
        ".proj-lb-empty",
        ".proj-board-desc-toggle",
        ".proj-chat-empty",
        ".proj-col-add-btn",
        ".proj-quick-add-input",
        ".proj-toggle-label",
        ".proj-workflow-controls label",
        ".proj-auto-toggle",
        "#wf-auto-toggle",
        ".proj-wf-status",
        ".proj-badge:not(.proj-badge-branch)",
        ".proj-field-label",
        ".proj-form-title",
        ".proj-form-label",
        ".proj-form-input",
        ".proj-form-textarea",
        ".proj-detail-kicker",
        ".proj-detail-close",
        ".proj-detail-input",
        ".proj-detail-textarea",
        ".proj-detail-title-input",
        ".proj-tag-input",
        ".proj-stat-label",
        ".proj-section-title",
        ".proj-chart-title",
        ".proj-chart-text",
        ".proj-toolbar-title",
        ".proj-view-intro",
        ".proj-tl-meta>.proj-tl-overdue",
        ".proj-tl-meta>.proj-tl-done",
        ".proj-desc-tab",
        ".proj-checklist-edit",
        ".proj-checklist-delete",
        ".proj-toast",
        ".proj-muted-note",
        ".sidebar-proj-empty",
        ".agent-panel-title",
        ".agent-add-btn",
        ".agent-add-btn>span",
        ".acp-toast",
        ".agent-create-modal .modal-header>h2",
        ".agent-create-steps",
        ".agent-create-steps>li",
        ".agent-create-step[data-step=\"1\"] label",
        ".agent-create-step input",
        ".agent-create-actions>button",
        ".agent-create-error",
        ".st-field-title",
        ".st-field-hint",
        ".st-input-label",
        ".st-hint",
        ".st-disabled-note",
        ".st-link-warn",
        ".st-host-note",
        ".st-btn-label",
        ".st-warn",
        ".st-unsaved",
        ".st-cat-label",
        ".st-seg-btn",
        ".st-locks-title",
        ".st-locks-pop label",
        ".st-dl dt",
        ".st-gender-note",
        ".st-tile-label",
        ".st-tile-cur",
        ".st-sw-text",
        ".st-input",
        ".st-select option[value=\"\"]",
        ".st-offline",
        ".st-find",
        ".st-reset",
        ".st-dice",
        ".st-adv-link",
        ".st-poses",
        ".st-facing",
        ".st-zoom",
        ".st-locks-btn",
        ".st-desk-show",
        ".st-delete",
        ".st-sigplay",
        ".st-peek-back",
        ".st-more",
        ".st-danceplay",
        ".st-stage-canvas",
        ".st-dance-fav",
        "#furniture-catalog",
        ".catalog-title",
        ".catalog-close-btn",
        ".catalog-search",
        ".catalog-tabs",
        ".catalog-tabs button",
        ".catalog-cat-header",
        ".catalog-label",
        ".catalog-note",
        ".catalog-quick-title",
        ".catalog-item",
        ".catalog-unique",
        ".catalog-tips summary",
        ".catalog-tips-body p",
        ".catalog-variant-info",
        ".catalog-empty",
        ".catalog-fav",
        ".catalog-variant-toggle",
        ".layout-section-heading>span",
        ".layout-link-btn",
        ".layout-marketplace-copy",
        ".layout-upload-btn",
        ".layout-group-title",
        ".layout-btn",
        ".layout-icon-btn",
        ".layout-input",
        ".layout-selection-status",
        ".layout-status",
        ".layout-empty",
        ".vo-pet-pane .vo-field>span",
        ".vo-pet-pane .vo-pane-intro",
        ".vo-pet-tile",
        ".vo-pet-tile>span",
        "#pet-favorite-select>option[value=\"\"]",
        "#pet-favorite-select>option[value=\"auto\"]",
        "#furniture-toolbar",
        "#furniture-toolbar button",
        ".vo-ed-menu-title",
        ".vo-ed-menu-note",
        ".vo-variant-name",
        ".vo-ec-title",
        ".vo-ec-empty",
        ".vo-ec-close",
        ".vo-ec-sub",
        ".vo-ec-hex",
        ".vo-ec-row button",
        ".vo-ed-help",
        ".vo-ed-select",
        ".vo-ed-snap",
        ".vo-ed-snap-opt",
        ".vo-editor-keys",
        ".vo-es-why",
        ".vo-es-actions button",
        ".vo-ek-title",
        ".vo-ek-list dt",
        ".vo-ek-list dd",
        ".vo-ek-head button",
        ".vo-paint-title",
        ".vo-paint-section .vo-pane-intro",
        ".vo-paint-swatch",
        ".vo-paint-swatch>span",
        ".vo-paint-actions button",
        ".vo-paint-custom label",
        ".vo-paint-custom span",
        ".vo-mini-row label",
        ".vo-mini-row span",
        ".vo-mini-check-title",
        ".agent-workspace-card>h3",
        ".agent-workspace-grid>.agent-workspace-card:first-child>h3+div:not([class])",
        ".agent-workspace-empty",
        ".agent-workspace-action",
        ".agent-workspace-actions button",
        ".agent-workspace-skill-section-actions button",
        ".agent-workspace-form button",
        ".agent-workspace-form input",
        ".agent-workspace-form textarea",
        ".agent-workspace-checkbox",
        ".agent-workspace-settings-span",
        ".agent-workspace-settings-section>h3",
        ".agent-workspace-skill-section>summary",
        ".agent-workspace-skill-section>h3",
        ".agent-workspace-item>button[data-aw-action=deleteBulletin]",
        ".agent-workspace-toolbar button",
        ".agent-workspace-row>button",
        ".agent-workspace-file-tools input",
        ".agent-workspace-file-tools button",
        ".agent-workspace-note-title-row button",
        ".agent-workspace-note-title-row input",
        ".agent-workspace-settings-section label",
        ".agent-workspace-form select[name=mode] option[value]",
        ".skill-workshop-actions button",
        ".skill-row-btns button",
        ".skill-workshop-empty",
        ".skill-workshop-review-mode",
        ".skill-workshop-review-dialog button",
        ".skl-card-actions button",
        ".skl-card-actions button>span",
        ".browser-status",
        ".sms-empty",
        ".sms-empty p",
        ".sms-thread-badge",
        ".api-window",
        ".api-message",
        ".api-warning",
        ".pc-fallback-note",
        ".pc-live-note",
        "#ui-agent-search",
        "#ui-agent-branch-filter",
        "#ui-agent-branch-filter option[value=\"\"]",
        "#ui-agent-branch-filter option[value=\"UNASSIGNED\"]",
        "#ui-agent-mobile-select",
        ".ui-agent-mobile-picker button",
        ".vo-agent-row>.vo-right[data-state]",
        ".agent-workspace-skill-section>summary>span",
        ".agent-workspace-skill-editor>.agent-workspace-panel-heading>span",
        ".agent-workspace-editor-header button",
        ".agent-workspace-editor-header input",
        ".agent-workspace-settings-section>.agent-workspace-item>b",
        ".agent-workspace-settings-section>.agent-workspace-meta",
        ".agent-workspace-settings-section .agent-workspace-item",
        ".agent-workspace-skill-section-body>.agent-workspace-meta",
        ".agent-workspace-skill-section-body .skill-workshop-list>span",
        ".st-tile-group",
        ".st-locks-pop label>span",
        ".st-cat",
        ".st-desk-opt-name",
        ".st-desk-opt-note",
        ".st-desk-list",
        ".st-dance-fav option",
        ".st-seg",
        ".st-footer button",
        ".st-footer button>span",
        "#acp-undo-btn",
        "#acp-redo-btn",
        ".vo-es-title",
        ".vo-ed-select>.vo-btn-label",
        ".vo-ed-extra button>span",
        "#vo-agent-list .vo-link",
        "[data-vo-online]",
        "[data-vo-status=\"offline\"]",
        "[data-vo-meta=\"projects\"]",
        "[data-vo-meta=\"meetings\"]",
        "[data-vo-meta=\"activity\"]",
        "#modal-status",
        ".mtg-meta>.mtg-meta-item:nth-child(2)",
        "#main-menu-panel :is(.settings-nav,#voAccessSettings,#voVoiceSettings,#voLifeSettings,.vo-agent-voice-host,.vo-auth-state,.vo-auth-msg)",
        "#ui-theme-suite",
        "#ui-theme-suite :is(.theme-field-label,.theme-select option,.theme-studio-copy,.theme-current-pill > span,.theme-mode-label,.theme-subheading,.theme-card-copy strong,.theme-card-copy small,.theme-card-state,.theme-save-status,.theme-mode-editing,.theme-color-field strong,.theme-preview-title span,.theme-preview-body strong,.theme-preview-body p)",
        "html:not([data-ui-preset=custom]) #ui-theme-suite .theme-current-name",
        "#voLifeSettings :is(.vo-ls-toggle-text b,.vo-ls-toggle-text small,.vo-ls-field > span,.vo-ls-card select:not([data-field=timeZone]) option,.vo-ls-readonly,.vo-ls-hint,.vo-ls-note,.vo-ls-warn > span,.vo-ls-err,.vo-ls-status)",
        "#voAppsSettings :is(.vo-apps-label,.vo-apps-notice-title,.vo-apps-notice-text strong,.vo-apps-notice-fine)",
        ".vo-app-folders :is(.vo-window-subtitle,.vo-app-folders-item.is-up,.mm-hint:not(.vo-app-error))",
        "#voVoiceSettings :is(.tier-head,.vs > p.hint,.vs > fieldset p.hint,.pl-voice-body > p.hint,.vs-f-key-l,.vs-f-hint,.vs-f-hint a,.vs-c-mhint,.vs-f-out,.vs-c-out,.vs-try-out,.kv > span,.vs > p .tag,.conn-head .tag ~ .tag)",
        "#voVoiceSettings :is(.vs-lang,.vs-ambient-mode,.vs-patience,.vs-f-does,.vs-f-scope,.vs-a-day) option",
        "#voVoiceSettings :is(.vs-listen,.vs-speak) :is(option[value=auto],option[value=browser])",
        "#voAgentVoice :is(.st-sec-h small,.pl-voice-sec > p.hint,.pl-voice > p.hint,.sv-out,.sv-svc option[value=auto],.sv-svc option[value=browser])",
        "#voUpdateBanner :is(.vo-update-text,.vo-update-link)",
        "#voWhatsNewTitle",
        "#voWhatsNew .vo-window-foot button",
        ".vo-dialog .vo-dialog-body .vo-field-label",
        ".setup-page :is(#step-counter,#setup-subtitle,#prefill-error-text,#sms-cred-hint,#hermes-ap-existing,#hermes-ap-existing a,#hermes-ap-later-text,[data-action=hermes-ap-again],#s-hermes-connections label,#s-hermes-connections button,#access-next,#oc-layer-status .note,#oc-layer-status .note a)",
        ".setup-page :is(#change-summary,#change-summary b,#change-summary .hint,#change-summary li)",
        ".setup-page :is(#agent-status,#gateway-config-status,#access-status,#browser-test-status,#pcmetrics-test-status,#claude-test-status,#save-status,#license-status) :is(.status-box,.sub)",
        ".setup-page #hermes-ap-form :is(.ap-label,.ap-hint,.ps-button,.ap-link,.ap-field-error,select option)",
        ".job-actions button",
        ".job-status .badge",
        ".job-meta>span:not(.cron-error-tag)",
        "#delivery-settings",
        "#modal-title",
        "#modal-save",
        "#modal-cancel",
        ".vo-state-title",
        ".vo-state-body",
        ".vo-state-btn",
        ".ui-theme-toggle",
        "#ws-status",
        "#jobs-container .empty",
        "body > .toast",
        ".ap,.ap .ap-side,.ap .ap-hapi,.ap .ap-tabs,.ap .ap-kinds,.ap .ap-tabbody > .hint",
        "#voLifeSettings .vo-ls",
        ".ap .ap-fields .hint, .ap .ap-form .hint span, .ap .ap-tabbody .ap-card > p.hint",
        "#btn-edit-office > .vo-btn-label",
        "[data-vo-action=edit] span",
        // the chat windows' own lines (what people, agents and providers write stands in other elements, or in data-noicon)
        '.cw-hello h2,.cw-hello > p.dim,.cw-sug,.cw-status,.cw-native-hint,.cw-native-projects option[value=""],.cw-group,.cw-proj-l,.cw-item-n,.cw-stopped,.cw-via,.cw-blk-card p,.cw-pop-note,.cw-pi-warn,.cw-pi em',
        '.cw-card-t,.cw-card-sub,.cw-card-st,.cw-appr-s:not([data-noicon]),.cw-q-head b,.cw-q-acts button,.cw-q-text,.hv-ovl.confirm button',
        ':is(.cw-tk-none,.cw-tk-empty,.cw-tk-empty > b,.cw-tk-sh,.cw-tk-h,.cw-tk-dl,.cw-tk-rt,.cw-tk-st,.cw-tk-l2,.cw-tk-l2 > span,.cw-tk-p > .dim,.cw-tk-more,.cw-tk-back,.cw-tk-who,.cw-tk-err,.cw-tk-err > button,.cw-tk-scope button):not([data-noicon])',
        '.cw-bw-wait,.cw-bw-note,.cw-bw-view,.psc-bar button,.psc-st,.psc-st b,.psc-wait,.psc-note,.fb-wins',
        '.cw-meta,.cw-rail,[data-a="oc-fork"]',
        // the agent's own page and its PC
        '.ah-button > :is(span,strong,small),.ah-row,.ah-row > span,.ah-row option,.ah-auto > span,.ah-help,.ah-model,.ah-who > span,.ah-status,.ah-branch,.ah-heading h2,.ah-nav,[class^="ah-"] > h3,.agent-workspace-tabs button',
        '.agent-pc-nav button,.agent-pc-nav button > span,.agent-pc-connect,.agent-pc-connect-form :is(label,small,button),.agent-pc-empty,.agent-pc-browser-header :is(h2,small),.agent-pc-toast,.agent-pc-resource-time,.agent-preview-meta,.agent-preview-empty > strong,#agentPreviewPanelTitle,.agent-pc-history > summary',
        '.sv-grid label,.sv-try,.sv-svc option[value=auto],.sv-svc option[value=browser],.sv-bvoice option[value=""],.st-seg-btn > span,.st-cats,.ah-page',
        // the editor's catalogue and bars, the layouts
        '.catalog-item-meta,.catalog-variant-facts,.vo-osp-size,.layout-card-meta,.layout-card-heading span,.layout-card:not(:has([data-layout-delete])) > p',
    ].join(',');
    const attrControls = 'button,input,textarea,select,[role="button"],[role="tab"],[data-i18n]';
    const originals = new WeakMap();
    const cache = new Map();
    let language = 'en', preference = 'auto', ticket = 0, dictionary = new Map(), patterns = [];

    function clean(value) { return value.trim().replace(/\s+/g, ' '); }
    function fill(template, params) {
        return template.replace(/\{(\w+)\}/g, (token, key) =>
            Object.hasOwn(params, key) ? String(params[key]) : token);
    }
    function t(source, params = {}) {
        return fill(dictionary.get(source) || source, params);
    }
    // A few legacy controls render counts or time zone labels before mounting.
    // Match complete templates only; never interpret a locale as HTML or code.
    function pattern(source, translated) {
        const names = [];
        const parts = source.split(/\{(\w+)\}/g).map((part, i) => {
            if (!(i % 2)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            names.push(part);
            return /^(n|count|num|total)$/.test(part) ? '(\\d+)' : '(.+?)';
        });
        return { re: new RegExp('^' + parts.join('') + '$'), names, translated, fixed: source.replace(/\{\w+\}/g, '').length };
    }
    function byTemplate(key) {
        if (key.length >= 1024) return '';
        for (const p of patterns) {
            const match = key.match(p.re);
            // A value called {item…} is a text of the office itself ("Place {item}"): it is translated too.
            if (match) return fill(p.translated, Object.fromEntries(p.names.map((name, i) => [name, name.startsWith('item') ? said(match[i + 1]) : match[i + 1]])));
        }
        return '';
    }
    // A finished sentence, as a server sends it: translated when a pack has it, whole or as a template with its {values}.
    function said(text) {
        const key = clean(String(text ?? ''));
        return dictionary.get(key) || byTemplate(key) || String(text ?? '');
    }
    function lookup(value, element) {
        if (!dictionary.size) return value;
        const key = clean(value);
        if (!key) return value;
        const context = element.closest('[data-i18n-context]')?.dataset.i18nContext;
        let text = (context && dictionary.get(context + '::' + key)) || dictionary.get(key);
        if (!text) {
            const icon = key.match(/^([^\p{L}\p{N}]+\s)(.+)$/u);
            if (icon && dictionary.has(icon[2])) text = icon[1] + dictionary.get(icon[2]);
        }
        if (!text) text = byTemplate(key);
        return text ? value.replace(value.trim(), () => text) : value;
    }

    // Remember the actual source, not a reverse dictionary: multiple English
    // strings may share a translation. Reused nodes can receive new English text.
    function render(node, attr, capture, dynamic) {
        const current = attr ? node.getAttribute(attr) : node.data;
        if (current == null || !current.trim()) return;
        let record = originals.get(node);
        let pair = record && record[attr];
        if (!pair || pair.output !== current) {
            if (!capture && !dynamic) return;
            pair = { source: current, output: current };
        }
        const next = capture ? current : lookup(pair.source, attr ? node : node.parentElement);
        if (capture || next !== current) {
            if (!record) originals.set(node, record = Object.create(null));
            record[attr] = pair;
            pair.output = next;
            if (next !== current) {
                if (attr) node.setAttribute(attr, next);
                else node.data = next;
            }
        }
    }
    function inspect(el, capture = false) {
        // Ignore layout-only nodes (including the animated office scene).
        if (!el.firstChild && !attributes.some(a => el.hasAttribute(a))) return;
        if (el.closest(skip)) return;
        const dynamic = !capture && el.matches(controls);
        // An option without a value gets its submission value from its text.
        if (!el.matches('textarea,option:not([value])')) {
            for (const node of el.childNodes) {
                if (node.nodeType === 3 && (capture || dynamic || originals.has(node))) render(node, '', capture, dynamic);
            }
        }
        if (el.hasAttributes()) {
            for (const attr of attributes) {
                if (el.hasAttribute(attr)) render(el, attr, capture, dynamic || el.matches(attrControls));
            }
        }
    }
    function visit(root, capture = false) {
        inspect(root, capture);
        for (const el of root.querySelectorAll('*')) inspect(el, capture);
    }
    // Legacy controls that inspect their label must see the source, not a translation.
    // New controls should use a stable data attribute for behavior.
    function source(el, attr = '') {
        const node = attr ? el : el.firstChild;
        const pair = originals.get(node)?.[attr];
        const current = attr ? el.getAttribute(attr) : el.textContent;
        return pair && pair.output === current ? pair.source : current;
    }
    // Capture only the original HTML, not later text inserted into those nodes.
    const title = document.querySelector('title');
    if (title) inspect(title, true);
    visit(document.body, true);
    const observer = new MutationObserver(changes => {
        const singles = new Set(), trees = new Set();
        for (const m of changes) {
            if (m.type !== 'childList') singles.add(m.target.parentElement && m.type === 'characterData' ? m.target.parentElement : m.target);
            else for (const n of m.addedNodes) {
                if (n.nodeType === 1) trees.add(n);
                if (n.nodeType === 3) singles.add(m.target);
            }
        }
        for (const el of trees) if (el.isConnected && !trees.has(el.parentElement)) visit(el);
        for (const el of singles) if (el.isConnected && el.nodeType === 1 && !trees.has(el)) inspect(el);
    });

    function detect() {
        for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
            try {
                const locale = new Intl.Locale(tag);
                const { baseName, language: primary } = locale;
                if (Object.hasOwn(languages, baseName)) return baseName;
                // Never silently substitute a different writing system, e.g. zh-TW → zh-Hans.
                const script = locale.maximize().script;
                const candidates = [primary + '-' + script, primary, regionalDefaults[primary]];
                for (const code of candidates) {
                    if (Object.hasOwn(languages, code) && new Intl.Locale(code).maximize().script === script) return code;
                }
            } catch (_) { /* Ignore invalid preference tags and try the next one. */ }
        }
        return 'en';
    }
    async function load(code) {
        if (code === 'en') return new Map();
        if (!cache.has(code)) {
            cache.set(code, fetch(new URL(code + '.json', base), { cache: 'no-cache' }).then(async response => {
                if (!response.ok) throw Error('Missing language');
                const data = await response.json();
                if (!data || Array.isArray(data) || typeof data !== 'object') throw Error('Invalid language');
                const entries = Object.entries(data);
                if (!entries.length || entries.some(([k, v]) => !k || typeof v !== 'string' || !v.trim())) throw Error('Invalid language');
                return new Map(entries);
            }).catch(e => { cache.delete(code); throw e; }));
        }
        return cache.get(code);
    }
    async function apply(value, save) {
        const id = ++ticket;
        preference = Object.hasOwn(languages, value) ? value : 'auto';
        if (chooser) chooser.value = preference;
        if (notice) notice.hidden = true;
        let next = preference === 'auto' ? detect() : preference;
        let nextDict, error = '';
        try { nextDict = await load(next); }
        catch (_) {
            next = 'en';
            nextDict = new Map();
            error = 'Could not load the language. Showing English. Check your connection and try again.';
        }
        if (ticket !== id) return;
        if (save) {
            try { localStorage.setItem(storageKey, preference); }
            catch (_) { error ||= 'Language changed for this tab only. Browser storage is unavailable.'; }
        }
        if (notice && error) { notice.textContent = error; notice.hidden = false; }
        if (language === next && !error) return;
        observer.disconnect();
        language = next;
        dictionary = nextDict;
        patterns = [];
        for (const [k, v] of dictionary) if (/\{\w+\}/.test(k)) patterns.push(pattern(k, v));
        // Where two templates fit, the one that says more in its own words is meant.
        patterns.sort((a, b) => b.fixed - a.fixed);
        document.documentElement.lang = language;
        document.documentElement.dir = languages[language];
        if (title) inspect(title);
        visit(document.body);
        if (language !== 'en') observer.observe(document.body, {
            childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: attributes,
        });
        window.dispatchEvent(new CustomEvent('vo:languagechange', { detail: { language, preference } }));
    }
    if (chooser) chooser.addEventListener('change', () => apply(chooser.value, true));
    window.addEventListener('storage', e => {
        if (e.key === storageKey || e.key === null) apply(e.newValue, false);
    });
    window.addEventListener('languagechange', () => {
        if (preference === 'auto') apply('auto', false);
    });
    let initial;
    try { initial = localStorage.getItem(storageKey); } catch (_) {}
    window.VOI18n = Object.freeze({
        t, said, source, get language() { return language; }, get preference() { return preference; },
        setLanguage(value) { return apply(value, true); },
        ready: apply(initial, false)
    });
    // (index.html keeps the page back until its words are there, so that it does not start in English)
    window.VOI18n.ready.finally(() => document.documentElement.classList.remove('vo-lang-loading'));
})();
