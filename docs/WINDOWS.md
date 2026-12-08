# Moving and sizing the office's windows

Every floating window in the office moves and resizes the same way. One implementation does it for all of them:
`app/vo-window-frame.js` and `app/vo-window-frame.css` (`window.VOWindowFrame`, since 0.16.1).

| Window | Code | Not movable while |
| --- | --- | --- |
| Host-Caster | `app/vo-apps.js` | phone (full screen) |
| Chat window (provider layer: OpenClaw, Hermes, Codex, every agent with unify) | `app/provider-layer/client/js/ui/chat-window.js` | maximized, side drawer, phone |
| Office chat window and its extra windows | `app/chat.js` | narrow screens (900 px and less) |
| SMS | `app/sms-panel.js` | maximized, phone |
| Agent Browser | `app/browser-panel.js` | maximized, minimized |
| Agent PC | `app/browser-window-controller.mjs` (`app/agent-preview-hub.mjs`) | maximized, compact layout |
| Agent workspace | `app/game.js` (`_initAgentWorkspaceUI`) | maximized |

Agent Providers, Settings and the office's dialogs are modal, centred windows. They don't move.

## How it feels

- **Moving.** Drag the title bar anywhere except its buttons, fields and menus. A press on the title bar only becomes a
  move after 4 px with a mouse or 8 px with a finger, so a click or a double-click stays one. Double-clicking the
  title bar maximizes the windows that have that.
- **Sizing.** Every edge and every corner can be grabbed. The grab zones sit mostly outside the visible border, so
  they never take a click from what is inside the window. Only a thin band reaches in.

  | | Mouse | Finger (`pointer: coarse`) |
  | --- | --- | --- |
  | Edge | 8 px outside + 3 px inside = 11 px | 18 px outside + 6 px inside = 24 px |
  | Corner | 13 px outside + 7 px inside = 20 px square | 30 px outside + 12 px inside = 42 px square |

  Corners are L-shaped. They reach far out along both sides but only the edge's thin band in, so a button in a corner
  of the title bar keeps its clicks. When a side touches the screen's edge there is no room outside it, so its zone
  moves inward by the same amount and stays the same size.
- **Cursor.** It shows the resize direction (`ns`, `ew`, `nesw`, `nwse`) over each zone. During a move or resize it
  stays the same everywhere on the page, and no text gets selected.
- **Touch.** The zones and the title bar have `touch-action: none` and take pointer capture, so a finger drag never
  scrolls the page and doesn't lose the window when it leaves the zone. The zones also count as tap targets for the
  browser's touch adjustment, so a finger on a zone isn't handed to a button nearby. In return, an enabled control
  inside the window keeps the taps on it.
- **During a move or resize** the window's iframes don't take pointer events (they would swallow the pointer). The
  window updates once per frame. Escape, or the browser taking the pointer, puts the window back where it started.
  A lost pointer ends the gesture where the window is. Each window keeps its own least size and its own
  rules: snapping, docking, how much must stay on screen, and what it remembers.
- **No zones** while a window can't be sized (maximized, the phone layout) or can't be seen: closed, faded out,
  click-through or `inert`.

## For developers

```js
const frame = VOWindowFrame.attach(win, {
  head: titleBar,                       // the element (or elements, or a function) that moves the window
  can: (kind, dir, ev) => !maximized,   // false: not now (no zones; the press goes to the page)
  start: (kind, dir, p) => { /* note the starting geometry; false cancels */ },
  move: (dx, dy, p, kind, dir) => { /* from where it started: kind 'move', or 'resize' with dir n e s w ne nw se sw */ },
  end: (p, kind, dir) => { /* p.cancelled: Escape or pointercancel (move(0, 0) was called first: back at the start) */ },
  dblclick: () => toggleMaximized(),
  hostIn: 'after',                      // for a window that clips its content (overflow hidden): its zones beside it
});
frame.update();   // after the window changed in a way the frame can't see (it watches size, style, class, hidden)
```

`VOWindowFrame.moved(rect, dx, dy, bounds, keep)` and `VOWindowFrame.resized(rect, dir, dx, dy, { min, max, bounds })`
give the usual geometry for windows without rules of their own. `VOWindowFrame.metrics()` returns the zone sizes in
use, and `VOWindowFrame.busy()` says whether a gesture is going on.

A window should not clip its zones. Either keep `overflow: visible` on the window and round or clip its inner parts
instead (Host-Caster, SMS, the office chat window, the agent workspace), or pass `hostIn`: an element of its own (the
provider chat window's `.chat-back`) or `'after'` (the Agent Browser, the Agent PC). The zones then sit in a fixed
layer kept on the window's rect, at its z-index.

## Tests

`PLAYWRIGHT_CORE_PATH=... node tests/apps/window-ux.mjs` runs in the normal suite as
`tests/test_window_ux_browser.mjs`. It uses the fixture office in real Chrome and covers every window above with a
mouse (1600×1000) and with a finger (a 1366×1024 touchscreen, CDP touch events):

- the title bar moves it, and a title-bar button doesn't;
- each edge and corner, grabbed 5/8 px (mouse) or 12/20 px (finger) outside the border, sizes it: that edge follows,
  the others stay, out and back, kept after letting go;
- a side against the screen's edge is grabbed inside it;
- 6/9 px inside the border is content, not a zone, and a real click or tap there (with a finger: on the enabled
  control nearest the border) reaches it;
- Escape while sizing puts it back, and a quick release lands where the pointer was;
- no zones left behind by a closed window;
- the zone sizes, cursors, `touch-action` and least sizes.

The same file tests the Host-Caster window's volume pill ([APPS.md](APPS.md)).
