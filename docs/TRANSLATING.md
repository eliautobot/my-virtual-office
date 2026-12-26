# Translating My Virtual Office

**Settings → General → Interface language** switches immediately between English, Spanish
(Español), Brazilian Portuguese (Português do Brasil), Simplified Chinese (简体中文),
Japanese (日本語), Hindi (हिन्दी), German (Deutsch), Korean (한국어), Russian (Русский),
French (Français), Indonesian (Bahasa Indonesia) and Thai (ไทย).

**Automatic** follows the browser's preferred languages, falling back to English.
Regional variants such as es-MX, pt-BR, zh-CN, zh-SG, ja-JP, hi-IN, de-AT, ko-KR,
ru-RU, fr-CA, id-ID and th-TH are recognized.
A Traditional Chinese preference does not automatically select Simplified Chinese.
Automatic uses language and script, not a country inferred from your IP address.
The packs include offline machine translations edited for MVO. Wording corrections from native speakers are welcome.

This is a preference for this browser and office address, not an office-wide setting. Other tabs on the same
origin follow the choice. It does not require **Save changes**, a model or a translation service.

This changes MVO's interface, not chat history, agent instructions, speech recognition,
office content, file contents, service responses or third-party interfaces. Provider names,
technical identifiers and software names can stay in the original language. A missing string
displays the original English. A missing pack leaves the app usable in English.

Text drawn on the office floor (room signs, speech bubbles above the agents), the Daily Office newspaper and the release
notes are in English.

## Improve a translation or contribute a language

1. Edit the relevant UTF-8 JSON dictionary under [app/locales](../app/locales), or
   copy a complete dictionary to a BCP 47 filename such as `fr.json` or `fr-CA.json`. Files are UTF-8 JSON objects. The
   keys are the source English labels, so no separate English download is necessary.
   Translate only the values. Remove untranslated entries from a new language rather
   than carrying over the original translation. Keep keys sorted for easy review.
2. Keep placeholders such as `{name}` and `{n}` intact. They may move within a sentence.
   Use plain text, not HTML or JavaScript. Preserve literal command names and keyboard
   shortcuts. A prefix such as `providers::` allows context-specific translations:
   `Open` on a button and a job that is `Open` are different words in most languages.
3. For a new language, add its tag and direction to `languages` in `app/vo-i18n.js`
   (also `regionalDefaults` if it should be a regional fallback), its native
   name as a fixed-value option in `#mm-language` in `app/index.html` (keep
   `translate="no"`), and its exact filename to `_STATIC_LOCALES` in `app/server.py`.
   Only explicitly registered JSON files are public. Never put private data in a locale.
   Include a representative browser language tag in `regions` in `tests/test_vo_i18n.mjs`.
   Add the pack to the locale endpoint and settings search tests. Check layout and
   reading order separately for right-to-left languages.
4. Test on desktop and phone, including switching while editing a draft, reloading,
   provider settings, setup and sign-in. Submit the changes as a pull request. For a
   single wording correction, the JSON change alone is enough.

## Adding new UI

The runtime captures text and accessibility labels in the original HTML shell.
For a new dynamically inserted label, use a dedicated text element such as
`<span data-i18n>Save changes</span>` and put variable user content in a **different**
element. For older components the `controls` list in `vo-i18n.js` identifies the
specific UI elements eligible for translation. Do not use a broad selector over a
chat log, workspace, agent name, provider schema or user-entered values. Use
`translate="no"` or `data-i18n-skip` to exclude an entire subtree. Always give a
translated option an explicit, stable `value`. Never use a translated label as an ID,
a submitted value, a permission or a control-flow condition.

For non-DOM output use `window.VOI18n.t('Projects · {n}', { n: count })` and render
the result as text, not markup. Listen for `vo:languagechange` to redraw custom views.
Locale files are data, not selectors, scripts or templates for generating HTML.

A sentence is always **one** text with its `{values}`, never pieces put together: in another language its words
stand in another order. Say `t('{name} could not answer.', { name })`, not `name + ' could not answer.'`. The chat's modules
import `t`, `tHtml`, `count`, `names`, `ago` and `said` from `provider-layer/client/js/core/i18n.js`:

- `count(n, '{n} agent', '{n} agents')` picks one of two texts. A language with more plural forms words both so that
  they fit every number.
- `said(message)` translates a finished sentence that came from the server, whole or by its template.
- A value named `{item}` (or `{itemName}` and so on) is itself a text of the office and is translated too.

`node tests/test_i18n_sentences.mjs` reads these texts from the sources and fails when a language lacks one, or has other
`{values}`. `LIST=1` prints what is missing.

Run `node tests/test_vo_i18n.mjs` with Playwright Core and Chrome installed (or
set `PLAYWRIGHT_CORE_PATH` and `CHROME_PATH`), and
`python3 -m pytest -q tests/test_v08_backend_http.py` with the server test dependencies.
