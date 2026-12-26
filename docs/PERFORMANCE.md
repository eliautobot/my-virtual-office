# Performance

How the office keeps a phone cool, what each look needs, and what to change when a device struggles.

## What a device needs

| Look | Needs | A picture, the view still | A picture, the view moving |
| --- | --- | --- | --- |
| Classic 2D | any current browser | 1 | 1 |
| 3D High (Voxel, Smooth) | WebGL 2 with graphics acceleration | about 2 | about 8 |
| 3D Retro | WebGL 2 with graphics acceleration | about 4 | about 23 |

The numbers compare the work of one picture at the size of a phone's screen in an office with 31 agents, measured with software graphics (Classic 2D is 1). They are a guide: a graphics chip does this work much faster, and chips differ.

**Settings > General > Display > Graphics: Auto** takes 3D Retro with graphics acceleration and Classic 2D without. A browser without WebGL 2 always shows Classic 2D.

The server itself is small: with about 30 agents it uses around 300 MB of memory and next to no processor time while nobody works. What the agents' own programs need comes on top.

## What the office does by itself

- **It draws again only what changed.** In 3D most of the office stands still between two pictures. The rest is kept, down to shadows and glow, so the picture is the same as a complete one.
- **It leaves out what nobody sees:** what is outside the view, and what lies under an open chat on a phone. While a screen covers the whole office, or its tab is in the background, it draws nothing.
- **It keeps to a pace.** On phones and tablets people move at 30 pictures a second. Dragging, zooming and turning run at the full 60.
- **It rests between pictures** instead of asking for every beat of the screen.

## When a device still gets warm

1. **Settings > General > Display > Movement: Battery saver.** People move at 20 pictures a second, and a still office is drawn 10 times a second. The look stays the same.
2. Choose **Classic 2D**.

**Movement: Full frame rate** draws everything at 60, on a phone too.

## A slow or changing connection

- "Lost connection to the office" appears when nothing has come through for at least six seconds. A gap of a moment, such as a change from Wi-Fi to mobile data, is not reported.
- While a voice recording or pictures are on their way, or a long answer comes in, the office waits as long as their size takes on a slow line. Its own regular questions wait too, so that they do not get in the way.
- Chat histories go to the browser compressed, at a fifth to a third of their size.

## For developers

- `tests/test_stack_power.mjs` compares partly drawn pictures with complete ones, to the pixel, and measures the pace.
- `tests/test_connection_slow.mjs` puts a slow line with gaps between a browser and the office.
- How the 3D looks find out what changed: `app/stack/README.md`, "Only what changed".
