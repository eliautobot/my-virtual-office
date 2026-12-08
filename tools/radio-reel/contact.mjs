// Contact sheets of the review reels (encode.mjs contactSheet): one frame from the middle of every step.
//   node tools/radio-reel/contact.mjs <reel.mp4> <out.png> <every seconds> [cols=6] [width=320]
import { contactSheet } from './encode.mjs';
const [mp4, png, every, cols, w] = process.argv.slice(2);
await contactSheet(mp4, png, { every: Number(every || 1), cols: Number(cols || 6), w: Number(w || 320) });
console.log('wrote', png);
