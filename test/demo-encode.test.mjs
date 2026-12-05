import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { FPS, GIF_FPS, GIF_MAX_BYTES, LAYOUT, MP4_ARGS, VIEWPORT, WEBM_ARGS, captureStats, gifAttempts, gifFilter, plan, renderFrames } from "../scripts/demo/encode.mjs";

const T0 = 1_000_000;
// Paints at uneven gaps, as a screencast under load delivers them.
function timeline({ gaps = [16, 33, 200, 16, 90, 400, 16, 16, 120], span = 6000, cameras = [], speeds = [] } = {}) {
  const frames = [];
  for (let t = T0, i = 0; t <= T0 + span; t += gaps[i++ % gaps.length]) frames.push({ t, file: `f${frames.length}.png` });
  return { t0: T0, t1: T0 + span, frames, cameras, speeds, captions: [{ t: T0, stage: "stage-1.png" }], title: "title.png", end: "end.png" };
}
const body = (p) => p.frames.filter((f) => f.kind === "body");

test("plan resamples uneven paints to a steady 30 fps, each frame the latest paint at its time", () => {
  const tl = timeline();
  const p = plan(tl);
  assert.equal(p.fps, 30);
  const frames = body(p);
  assert.equal(frames.length, Math.floor(6 * FPS) + 1);
  const at = new Map(tl.frames.map((f) => [f.file, f.t]));
  frames.forEach((f, i) => {
    const t = T0 + (i / FPS) * 1000;
    const latest = tl.frames.filter((s) => s.t <= t + 1e-6).at(-1);
    assert.equal(f.file, latest.file, `output frame ${i}`);
    assert.ok(at.get(f.file) <= t + 1e-6);
  });
});

test("plan keeps speed marks: a 3× stretch plays in a third of the output time", () => {
  const plain = body(plan(timeline())).length;
  const fast = body(plan(timeline({ speeds: [{ t: T0 + 1500, speed: 3 }, { t: T0 + 4500, speed: 1 }] }))).length;
  assert.equal(fast, Math.floor((1.5 + 1 + 1.5) * FPS) + 1);
  assert.ok(fast < plain);
});

test("camera eases are interpolated per output frame and land on the mark", () => {
  const rect = { x: 40, y: 200, w: 195, h: 422 };
  const p = plan(timeline({ cameras: [{ t: T0 + 1000, rect }, { t: T0 + 3000, rect: null }] }));
  const rects = body(p).map((f) => f.rect);
  const easing = rects.slice(31, 30 + 24); // inside the 0.8 s ease that starts at 1 s
  for (let i = 1; i < easing.length; i++) assert.notDeepEqual(easing[i], easing[i - 1], `frame ${i} repeats the last rect`);
  // Cubic in-out peaks at 3× the mean slope: no step may jump further than that.
  const maxStep = (3 * (VIEWPORT.width - rect.w)) / (0.8 * FPS) + 1e-9;
  for (let i = 1; i < rects.length; i++) assert.ok(Math.abs(rects[i].w - rects[i - 1].w) <= maxStep, `frame ${i} jumps ${rects[i].w - rects[i - 1].w}`);
  assert.deepEqual(rects[2 * FPS], rect);
  assert.deepEqual(rects.at(-1), { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height });
});

test("captureStats reports paint rate and the long gaps", () => {
  const s = captureStats(timeline({ gaps: [50], span: 1000 }));
  assert.equal(s.frames, 21);
  assert.equal(s.fps, 21);
  assert.equal(s.p95GapMs, 50);
});

test("the README GIF cuts fps (20 to 15) before it shrinks, and stays under 6 MB", () => {
  const attempts = gifAttempts();
  assert.deepEqual(attempts.slice(0, GIF_FPS.length).map((a) => a.scale), GIF_FPS.map(() => 1));
  for (const a of attempts) assert.ok(a.fps >= 15 && a.fps <= 20);
  const firstSmaller = attempts.findIndex((a) => a.scale < 1);
  assert.ok(attempts.slice(firstSmaller).every((a) => a.fps === Math.min(...GIF_FPS)));
  assert.ok(GIF_MAX_BYTES <= 6 * 1024 * 1024);
  assert.match(gifFilter(), /palettegen=stats_mode=diff/);
  assert.match(gifFilter(), /paletteuse=dither=bayer/);
  assert.match(gifFilter(0.8), /^scale=\d*[02468]:-2:flags=lanczos,/);
});

test("the MP4 is H.264 yuv420p with faststart and the WebM is VP9", () => {
  const mp4 = MP4_ARGS.join(" ");
  assert.match(mp4, /libx264/);
  assert.match(mp4, /-pix_fmt yuv420p/);
  assert.match(mp4, /-movflags \+faststart/);
  assert.match(WEBM_ARGS.join(" "), /libvpx-vp9/);
  assert.equal(LAYOUT.width % 2, 0);
  assert.equal(LAYOUT.height % 2, 0);
});

test("renderFrames writes one canvas-sized PNG per planned frame, including a sub-pixel zoom", async () => {
  const dir = mkdtempSync(join(tmpdir(), "demo-encode-"));
  try {
    const tl = timeline({ gaps: [100], span: 1000, cameras: [{ t: T0 + 200, rect: { x: 10.5, y: 20.25, w: 195, h: 422 } }] });
    const solid = (w, h, c) => sharp({ create: { width: w, height: h, channels: 4, background: c } }).png().toBuffer();
    const shot = await solid(VIEWPORT.width * 2, VIEWPORT.height * 2, "#336699");
    for (const f of tl.frames) writeFileSync(join(dir, f.file), shot);
    for (const name of ["stage-1.png", "title.png", "end.png"]) writeFileSync(join(dir, name), await solid(LAYOUT.width, LAYOUT.height, "#0b1020"));
    const p = await renderFrames(dir, tl, join(dir, "out"), 15);
    const written = readdirSync(join(dir, "out")).sort();
    assert.equal(written.length, p.frames.length);
    assert.equal(written[0], "00000.png");
    const mid = await sharp(join(dir, "out", written[p.bodyStart + 10])).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([mid.info.width, mid.info.height], [LAYOUT.width, LAYOUT.height]);
    const s = LAYOUT.screen, i = ((s.top + 400) * LAYOUT.width + s.left + 200) * mid.info.channels;
    assert.deepEqual([...mid.data.subarray(i, i + 3)], [0x33, 0x66, 0x99]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
