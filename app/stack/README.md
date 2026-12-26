# Office graphics: Retro and High

**3D Retro** draws the office as a sprite-stacked pixel diorama. Every object is a
voxel model baked into a strip of flat top-down slices (ground slice first), and
each slice is drawn rotated by the object's turn, squashed for the camera pitch
and lifted one world px per slice (the sprite-stacking method). A WebGL2 depth
buffer sorts everything per pixel, a post pass draws one dark outline round each
finished stack, and the frame is rendered at ~1 px per world px and scaled up
with nearest filtering.

Settings > General > Display > Graphics switches looks without reloading. The browser saves
the choice in `vo-display-prefs.graphics`; `hiDof` controls the zoom-dependent depth of field
in both High modes. All modes share the same office layout, simulation and customization.

| Choice | Preference | One-visit override |
| --- | --- | --- |
| Auto (Retro with hardware WebGL 2, otherwise Classic) | `auto` | |
| 3D High – Smooth | `3dhi-smooth` | `?smooth=1` |
| 3D High – Voxel | `3dhi` | `?hi=1` |
| 3D Retro | `3d` | `?stack=1` |
| Classic 2D | `2d` | `?classic=1` |

`index.html` loads `stack-loader.js`. It loads the rest of the 3D system on demand.
`VOGraphics.resolved()` reports 2D or 3D. In 3D, `VOGraphics.style()` distinguishes High
from Retro, and `VOStack.hiStats().model` identifies the active High model. Smooth uses
the same item descriptions and animation poses as Voxel. Add a shape to `stack-forms.js`
when a new asset needs a curved counterpart; unsupported shapes retain their voxel mesh.

Files:

| file | what |
| --- | --- |
| `stack-loader.js` | the Graphics setting (`window.VOGraphics`: pref, set, resolved, describe) and the on-demand loading of the files below |
| `stack-core.js` | voxel `Model`, the modelling kit (`box`, `rbox`, `cyl`, `cone`, `ellipsoid`, `line`, `carve`, `paint`, `text`, `put`), colours/textures, `bake()` (normals, AO, slice strip), the model registry `VOStack.def` |
| `stack-changed.js` | what changed between two pictures: rectangles, a piece's place seen through a projection, the comparison (shared by the two renderers) |
| `stack-gl.js` | the WebGL2 renderer (atlas, instanced slices, floor, shadows, outline post pass, picking) |
| `stack-hi.js` | **3D High** (v0.17): the same items drawn as real lit 3D. Reads each model's voxels back out of the 3D Retro atlas and greedy-meshes them (per-corner AO; busy surfaces merge by shape and read colour from a 3D texture), then sun shadow map (PCF), sky/bounce/warm fill light, lamp/screen point lights, floor contact shade (top-down height map), bloom, tilt-shift depth of field, ACES tone map, grade, vignette, FXAA. Same camera, ids and picking as 3D Retro |
| `stack-forms.js` | Loaded only for Smooth. Builds continuous surfaces for furniture, characters, pets and their pose variants. |
| `stack-scene.js` | camera (turn/pitch, plan view in the editor), projection both ways, office state -> stacks, lighting, picking, the turn / straight-view map buttons, classic-plane -> diorama mapping for overlays (`entityAt`, `classicToCanvas`, `hitBox`, desk monitor anchors) |
| `stack-overlay.js` | the classic world-space extras (desk items, paper planes, RPS, darts, pong, Office life props and decor) re-anchored onto the diorama as upright billboards; gathering floor decals; the once-a-second layout housekeeping |
| `stack-legacy.js` | fallback: any piece without a model is rebuilt from its manifest 3D parts + the classic art of each view |
| `stack-walls.js` | back wall, partitions, the diorama base |
| `stack-chars.js` | people and pets; dancers (v0.16) are drawn from bones: a capsule per limb segment at one of 13 quantised elevations, shared by colour (`boneMesh`, `pushDancer`), posed by `app/radio/radio-moves.js` |
| `models/*.js` | hand-built furniture models (`models-variants.js`: the desk / boss desk variants, registered as `desk~<id>` / `bossDesk~<id>`; the scene looks up the variant's own def first; `models-studio.js`: the Radio Studio, its moving parts as extra stacks of the same item through a chained `S.extraFor`) |
| `gallery.html` | any model at several turns: `/stack/gallery.html?type=desk&turns=0,45,90,180` |

## The start

`game.js _bootWait` keeps the office behind a curtain (`index.html`, `ui-modern.css .vo-curtain`) until the layout,
the people and, in 3D, every model are there; `S.prewarm` makes the models meanwhile. The page never opens in one
look and changes to another. `index.html` names every 3D file (`data-part="stack"`) so that it gets the server's
cache token: a new file goes into both lists (`tests/test_start_calm.mjs` compares them).

The High looks have their own light, so `bake(light)` leaves out the normals and the shade that only Retro reads.
Switching to Retro fills them in, a slice per frame (`stack-scene.js meshFor`).

## Only what changed

Both 3D renderers keep the last picture (3D High also the sun's shadow map, the map from above and the steps of the glow)
and compare its pieces with the new ones (`stack-changed.js`). A changed piece is drawn again with everything it can reach: its
shadow on the floor and, in 3D High, the shade round its feet and the width of the filters round that. So:

- A piece is compared by its numbers. What changes its look must be in what `S.collect` pushes (mesh, place, turn, tint,
  screen, sway), never only in a shader's own clock: the screens get their time as `anim`, a step at a time.
- A new effect that reaches further (a longer shadow, a wider glow, another light on the floor) must widen
  `placeInView` or the margins. `tests/test_stack_power.mjs` finds it: it compares with a complete picture.
- What moves all the time costs all the time. The plants move on 15 times a second, all at once.
- `renderer.full = true` draws everything every time, `renderer.stats.share` tells how much of the picture was drawn.

## Faces in one plane

Two faces of different colours in one plane flicker: the graphics card picks the front one pixel by pixel. In
`stack-forms.js` let one of the two stand at least 0.1 px in front of the other, and let what stands on a top reach a
little into it. Between two pieces the renderer decides (`stack-hi.js stepOf`: every piece has its own small depth step).
`tests/test_stack_planes.mjs` measures all pieces, variants and wall joints.

## Model conventions

- 1 voxel = 1 world px (a tile is 40). Local space = the piece's own space in
  `FURNITURE_MANIFEST`: x right, y south (toward the camera at turn 0), z up,
  origin at the item anchor `(item.x, item.y)`. The renderer turns the model by
  `item.rotation`; build every model at rotation 0 only.
- Front = south (+y). A desk's chair side, a couch's seat side, an appliance's
  door all face +y at turn 0. People face +y at turn 0.
- Stay inside the classic footprint: the manifest `projection.parts` plans
  (`plan: [x, y, w, d]`, `z`, `h`) are the real 3D boxes the office logic uses
  (seats, depth, surfaces). Match their x/y extents and heights; details may go
  a pixel or two past them.
- The classic view is the plan camera (yaw 0, squash 1, spacing 1): a box
  `plan [x, y, w, d], z, h` shows its top face from screen y `y - z - h` and its
  front face down to `y + d - z`, exactly like `_camBox` in game.js.
- Wall pieces (`mount: 'wall'`: window, interactiveWindow, clock, noticeBoard)
  are placed at `(item.x, wallH, wallH - item.y)`: build them with local
  `x` = classic art x, local `z` = minus the classic art y (so art row 0 is z 0
  and rows below are negative z), local `y` = 0..3 standing out from the wall.
- Counter pieces (`mount: 'surface'`: coffeeMaker, microwave, toaster) are placed
  on the counter top: the model's z 0 is the worktop, its front edge (max y) is at
  local `y = 0`, it extends north into negative y.
- Chairs are their own models (the scene places them at the seats and turns them
  with their sitter): `chair:desk`, `chair:boss`, `chair:meeting`. A chair model's
  origin is the seat centre on the floor, seat front facing +y.

- Visible surfaces and painted decals are at least 2 voxels deep (a 1-voxel
  skin shows see-through stripes when the stack turns); a face seen from the
  front sits at least 2 voxels in front of solid, so its baked normal is clean.
- Pieces the saved layout tucks behind the back wall (the classic paints them
  over it) are moved forward by the scene until their back touches the wall
  (`S.nudgeOf(item)`, also applied to their seats, sitters and counter items);
  boards against a partition stand on its room face. Models need not care.
- **Arms and legs never grow.** A pose (the ARM table in stack-chars.js), a victory move (_sigFrame in game.js) or a
  dance (radio-moves.js) says where a hand goes; it stays within an arm's reach (about 16 from the shoulder, which goes up
  a little with it), up and out beside the head. In 3D High - Smooth a leg ends in its shoe (smoothLegFit)
  and the shirt narrows into the round top of the arm (smoothArmFit): nothing of it may point along a hanging arm.
  tests/test_stack_limbs.mjs measures all of them.
- A look that changes by itself (the clock's hands) registers with
  `{ pool: 'dynamic' }`: its key may change every minute without filling the atlas.

## The kit

```js
VOStack.def('plant', function (item, ctx) {
  var m = VOStack.model(x0, y0, x1, y1, zTop);   // local bounds, z from 0
  m.box(x, y, z, w, d, h, '#8d6e63');            // colour: '#hex', [r,g,b] or fn(x, y, z)
  m.rbox(x, y, z, w, d, h, r, colour);           // rounded top edges
  m.cyl(cx, cy, z, rx, ry, h, colour);           // use .5 centres for even widths
  m.cone(cx, cy, z, r0, r1, h, colour);          // pots, shades
  m.ellipsoid(cx, cy, cz, rx, ry, rz, colour);   // foliage, heads
  m.line([x, y, z], [x, y, z], r, colour);       // rods, cables, legs
  m.carve(x, y, z, w, d, h);                     // cut holes / knee spaces
  m.paint(x, y, z, w, d, h, colour);             // repaint existing voxels (decals, seams)
  m.text('KITCHEN', x, y, z, 'south', colour, { scale: 1, depth: 1 });
  m.material(VOStack.MAT.SCREEN);                // material for following calls (or pass as last arg)
  return m;
}, function key(item, ctx) { return item.couchColor || ''; });   // cache key for item-dependent looks
```

Materials: `SOLID` (default, toon lit), `SOFT` (fabric, leaves, hair: softer bands),
`SHINY` (metal, gloss: specular band), `EMIT` (glows at night: LEDs, lamp shades),
`SCREEN` (a display: the shader draws code / resting / TV per instance), `GLASS`
(window glass: shows the sky of the hour, rain and stars).

Textures: `VOStack.tex.wood(base)`, `.speckle(base, amount)`, `.checker(a, b, n)`,
`.bands([[z, colour], ...])`. Colours: `VOStack.color.tone(c, k)` (k < 1 darker
and cooler, k > 1 lighter and warmer), `.mix(a, b, t)`, `.hash(x, y, z)`.

Light is applied by the renderer (three-tone bands from a world-fixed sun, AO,
outline): paint base colours, not shading. Use 2-3 close tones per material for
texture and pick out edges/details with darker or lighter pixels. Thin parts at
least 2 px (1 px parts blink as the stack turns).

Optional extras on a def: `{ flat: true }` (no shadow, e.g. rugs), `surfaceZ`
(height of a worktop other pieces stand on), `animate(spec, item, t, ctx)` (per
frame: `spec.sway = fn(k, n) -> [dx, dy]` per slice, `spec.x/y/z` offsets,
`spec.screen`). Click reactions: `ctx.rx` is `null` or
`{ n, state, t (0..1 while it plays, else -1), held }` (see the classic
`_rxCur` use in each draw function); make the key include what changes.

Check a model: `/stack/gallery.html?type=<type>&turns=0,45,90,135,180,270`
(`&plan=1` for the classic straight camera, `&night=1`, `&scale=4`).
