#!/usr/bin/env node
/**
 * Turns a recording (screencast frames + timeline.json from record.mjs) into the demo videos and README GIF.
 * Speed marks compress waits, camera marks ease the crop toward the element of interest, and each frame sits in a
 * phone frame under its caption. Frames are resampled from their paint timestamps to a steady rate, composed with
 * sharp, and encoded by ffmpeg in Docker (never a host install): an H.264 MP4 and a VP9 WebM at 30 fps, and a
 * palettegen/paletteuse GIF at 20 fps or fewer, cut until it fits GIF_MAX_BYTES.
 * Usage: node scripts/demo/encode.mjs <recording-dir> [out.gif] [--stills 4,9.5]
 *   writes out.gif, out.mp4, out.webm and out-poster.png; stills are PNGs of the GIF and the MP4 at those output seconds.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";

export const VIEWPORT = { width: 390, height: 844 };
const SCALE = 1;
const SCREEN_W = Math.round(VIEWPORT.width * SCALE);
const SCREEN_H = Math.round(VIEWPORT.height * SCALE);
const BEZEL = 8;
const SIDE = 40;
const BAND = 124;
// Output canvas and where the phone screen sits on it, in output pixels. Both sides are even, as yuv420p needs.
export const LAYOUT = {
  width: SCREEN_W + 2 * (BEZEL + SIDE),
  height: BAND + SCREEN_H + 2 * BEZEL + 32,
  screen: { left: SIDE + BEZEL, top: BAND + BEZEL, width: SCREEN_W, height: SCREEN_H, radius: 34 },
  bezel: BEZEL,
};
export const FPS = 30;
// README GIF rates, tried in order until the file fits; below the last one the width shrinks instead.
export const GIF_FPS = [20, 18, 15];
export const GIF_SCALES = [1, 0.9, 0.8];
export const GIF_MAX_BYTES = 6 * 1024 * 1024;
export const FFMPEG_IMAGE = process.env.DEMO_FFMPEG_IMAGE || "jrottenberg/ffmpeg:7.1-ubuntu2404";
const EASE_S = 0.8;
const TITLE_S = 2.0;
const END_S = 1.8;
const FADE_S = 0.35;

export const ease = (x) => x <= 0 ? 0 : x >= 1 ? 1 : x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
const lerp = (a, b, k) => a + (b - a) * k;
export const FULL = { x: 0, y: 0, w: VIEWPORT.width, h: VIEWPORT.height };

// Source time (ms, wall clock) → output time (s), from piecewise-constant speed marks.
export function timeMap(speeds, t0) {
  const marks = [{ t: t0, speed: 1 }, ...speeds.filter((m) => m.t > t0)];
  const at = [0];
  for (let i = 1; i < marks.length; i++) at.push(at[i - 1] + (marks[i].t - marks[i - 1].t) / 1000 / marks[i - 1].speed);
  const out = (t) => { let i = marks.length - 1; while (i > 0 && marks[i].t > t) i--; return at[i] + (t - marks[i].t) / 1000 / marks[i].speed; };
  const back = (o) => { let i = marks.length - 1; while (i > 0 && at[i] > o) i--; return marks[i].t + (o - at[i]) * 1000 * marks[i].speed; };
  return { out, back };
}

// Eased crop rectangle (CSS px) at each output time, asked in increasing order; each camera mark starts a new ease from wherever the camera is.
export function cameraPath(cameras, map) {
  const marks = cameras.map((m) => ({ o: map.out(m.t), rect: m.rect || FULL })).sort((a, b) => a.o - b.o);
  let i = 0, from = FULL, to = FULL, start = -Infinity;
  const value = (o) => { const k = ease((o - start) / EASE_S); return { x: lerp(from.x, to.x, k), y: lerp(from.y, to.y, k), w: lerp(from.w, to.w, k), h: lerp(from.h, to.h, k) }; };
  return (o) => {
    while (i < marks.length && marks[i].o <= o) { from = value(marks[i].o); to = marks[i].rect; start = marks[i].o; i++; }
    return value(o);
  };
}

async function roundedMask({ width, height, radius }) {
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" fill="#fff"/></svg>`)).png().toBuffer();
}

const raw = (img) => img.ensureAlpha().raw().toBuffer();
const isFull = (r) => r.x === FULL.x && r.y === FULL.y && r.w === FULL.w && r.h === FULL.h;

/** Capture rate of a recording: frame count, span and the mean and 95th-percentile gap between paints. */
export function captureStats(tl) {
  const ts = tl.frames.map((f) => f.t).filter((t) => t >= tl.t0 && t <= tl.t1).sort((a, b) => a - b);
  const gaps = ts.slice(1).map((t, i) => t - ts[i]).sort((a, b) => a - b);
  const seconds = (tl.t1 - tl.t0) / 1000;
  return { frames: ts.length, seconds: +seconds.toFixed(1), fps: +(ts.length / seconds).toFixed(1), p95GapMs: gaps.length ? Math.round(gaps[Math.floor(gaps.length * 0.95)]) : null };
}

/**
 * Output frames at a steady fps: title card, fade in, body, fade out, end card. A body frame holds the latest
 * source frame painted at or before its source time, and its camera rect is eased for that exact output time.
 */
export function plan(tl, fps = FPS) {
  const frames = tl.frames.filter((f) => f.t >= tl.t0 && f.t <= tl.t1).sort((a, b) => a.t - b.t);
  if (!frames.length) throw new Error("no frames in the recording");
  const map = timeMap(tl.speeds, tl.t0);
  const camera = cameraPath(tl.cameras, map);
  const stageAt = (t) => { let c = tl.captions[0]; for (const m of tl.captions) if (m.t <= t) c = m; return c?.stage; };
  const length = map.out(tl.t1);
  const body = [];
  let f = 0;
  for (let i = 0, n = Math.floor(length * fps + 1e-9); i <= n; i++) {
    const o = i / fps;
    const t = map.back(o);
    while (f + 1 < frames.length && frames[f + 1].t <= t) f++;
    body.push({ kind: "body", file: frames[f].file, rect: camera(o), stage: stageAt(t) });
  }
  const fade = Math.round(FADE_S * fps);
  const out = [];
  for (let i = 0; i < Math.round(TITLE_S * fps); i++) out.push({ kind: "title" });
  for (let k = 1; k <= fade; k++) out.push({ kind: "fade-in", k: k / fade });
  const bodyStart = out.length;
  out.push(...body);
  for (let k = 1; k <= fade; k++) out.push({ kind: "fade-out", k: k / fade });
  for (let i = 0; i < Math.round(END_S * fps); i++) out.push({ kind: "end" });
  return { frames: out, bodyStart, fps, seconds: +(out.length / fps).toFixed(1) };
}

/** Crop rect (CSS px) of a device-pixel frame, scaled to the screen size; sub-pixel offsets resample, so a slow pan glides. */
async function crop(file, box, frameScale, s) {
  const rect = { ...box, x: Math.min(Math.max(box.x, 0), FULL.w - box.w), y: Math.min(Math.max(box.y, 0), FULL.h - box.h) };
  if (isFull(rect)) return sharp(file).resize(s.width, s.height, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
  const kx = s.width / (rect.w * frameScale), ky = s.height / (rect.h * frameScale);
  // sharp runs extract before affine within one pipeline, so the crop takes a second one.
  const moved = await sharp(file).affine([[kx, 0], [0, ky]], { odx: -rect.x * frameScale * kx, ody: -rect.y * frameScale * ky, interpolator: sharp.interpolators.bicubic }).png({ compressionLevel: 0 }).toBuffer();
  return sharp(moved).extract({ left: 0, top: 0, width: s.width, height: s.height }).png().toBuffer();
}

function mix(a, b, k) {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * k;
  return out;
}

/** Writes the planned frames as numbered PNGs in outDir; repeated frames reuse the last render. */
export async function renderFrames(dir, tl, outDir, fps) {
  const p = plan(tl, fps);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const s = LAYOUT.screen;
  const mask = await roundedMask(s);
  const frameScale = (await sharp(join(dir, p.frames[p.bodyStart].file)).metadata()).width / VIEWPORT.width;
  const size = { raw: { width: LAYOUT.width, height: LAYOUT.height, channels: 4 } };
  const title = await raw(sharp(join(dir, tl.title)));
  const end = await raw(sharp(join(dir, tl.end)));
  const firstBody = p.frames[p.bodyStart], lastBody = p.frames[p.frames.length - 1 - Math.round(END_S * fps) - Math.round(FADE_S * fps)];
  const compose = async (fr) => {
    const screen = await sharp(await crop(join(dir, fr.file), fr.rect, frameScale, s)).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
    return raw(sharp(join(dir, fr.stage)).composite([{ input: screen, left: s.left, top: s.top }]));
  };
  const first = await compose(firstBody), last = await compose(lastBody);
  let prevKey = null, prevPng = null;
  for (const [i, fr] of p.frames.entries()) {
    const key = fr.kind === "body" ? `${fr.file}|${fr.stage}|${fr.rect.x},${fr.rect.y},${fr.rect.w},${fr.rect.h}` : fr.kind + (fr.k ?? "");
    if (key !== prevKey) {
      const rgba = fr.kind === "title" ? title : fr.kind === "end" ? end : fr.kind === "fade-in" ? mix(title, first, fr.k) : fr.kind === "fade-out" ? mix(last, end, fr.k) : await compose(fr);
      prevPng = await sharp(rgba, size).png({ compressionLevel: 1 }).toBuffer();
      prevKey = key;
    }
    writeFileSync(join(outDir, `${String(i).padStart(5, "0")}.png`), prevPng);
  }
  return { ...p, title };
}

/** Runs ffmpeg in Docker with work mounted at /w; arguments use /w-relative paths. */
export function ffmpeg(work, args) {
  const user = typeof process.getuid === "function" ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
  const run = spawnSync("docker", ["run", "--rm", ...user, "-v", `${resolve(work)}:/w`, "-w", "/w", FFMPEG_IMAGE, "-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "inherit", "inherit"] });
  if (run.error) throw new Error(`encode.mjs runs ffmpeg from Docker (${FFMPEG_IMAGE}) and could not start docker: ${run.error.message}`);
  if (run.status !== 0) throw new Error(`ffmpeg exited ${run.status}: ${args.join(" ")}`);
}

export const MP4_ARGS = ["-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
export const WEBM_ARGS = ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "2", "-pix_fmt", "yuv420p"];
export function gifFilter(scale = 1) {
  const resize = scale === 1 ? "" : `scale=${Math.round(LAYOUT.width * scale / 2) * 2}:-2:flags=lanczos,`;
  return `${resize}split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`;
}
/** GIF attempts in order: every rate at full size first, then smaller widths at the lowest rate. */
export const gifAttempts = () => [...GIF_FPS.map((fps) => ({ fps, scale: 1 })), ...GIF_SCALES.slice(1).map((scale) => ({ fps: GIF_FPS.at(-1), scale }))];

/** Encodes dir/timeline.json into out (GIF) plus the MP4, WebM and poster beside it. */
export async function encode(dir, out, { stills = [] } = {}) {
  const tl = JSON.parse(readFileSync(join(dir, "timeline.json"), "utf8"));
  const stem = out.replace(/\.gif$/, "");
  const files = { gif: `${stem}.gif`, mp4: `${stem}.mp4`, webm: `${stem}.webm`, poster: `${stem}-poster.png` };
  const input = (fps, sub) => ["-framerate", String(fps), "-i", `${sub}/%05d.png`];
  const video = await renderFrames(dir, tl, join(dir, "out-30"), FPS);
  ffmpeg(dir, [...input(FPS, "out-30"), ...MP4_ARGS, "out.mp4"]);
  ffmpeg(dir, [...input(FPS, "out-30"), ...WEBM_ARGS, "out.webm"]);
  await sharp(video.title, { raw: { width: LAYOUT.width, height: LAYOUT.height, channels: 4 } }).png().toFile(join(dir, "out-poster.png"));
  let gif = null;
  for (const { fps, scale } of gifAttempts()) {
    const sub = `out-${fps}`;
    if (fps !== FPS) await renderFrames(dir, tl, join(dir, sub), fps);
    ffmpeg(dir, [...input(fps, sub), "-filter_complex", gifFilter(scale), "-loop", "0", "out.gif"]);
    gif = { fps, scale, bytes: statSync(join(dir, "out.gif")).size };
    if (gif.bytes <= GIF_MAX_BYTES) break;
  }
  for (const s of stills) {
    ffmpeg(dir, ["-ss", String(s), "-i", "out.mp4", "-frames:v", "1", `still-${s}-mp4.png`]);
    ffmpeg(dir, ["-i", "out.gif", "-ss", String(s), "-frames:v", "1", `still-${s}-gif.png`]);
  }
  for (const [kind, name] of [["gif", "out.gif"], ["mp4", "out.mp4"], ["webm", "out.webm"], ["poster", "out-poster.png"]]) {
    mkdirSync(dirname(files[kind]), { recursive: true });
    if (resolve(join(dir, name)) !== resolve(files[kind])) copyFileSync(join(dir, name), files[kind]);
  }
  for (const sub of new Set(["out-30", ...GIF_FPS.map((f) => `out-${f}`)])) rmSync(join(dir, sub), { recursive: true, force: true });
  const size = (f) => statSync(f).size;
  return { files, seconds: video.seconds, frames: video.frames.length, fps: FPS, capture: captureStats(tl), gif, bytes: { gif: size(files.gif), mp4: size(files.mp4), webm: size(files.webm) } };
}

export const summary = (r) => [
  `capture: ${r.capture.frames} paints in ${r.capture.seconds} s (${r.capture.fps} fps mean, p95 gap ${r.capture.p95GapMs} ms), resampled to ${r.fps} fps, ${r.seconds} s`,
  ...["mp4", "webm", "gif"].map((k) => `${r.files[k]}: ${(r.bytes[k] / 1048576).toFixed(2)} MB${k === "gif" ? ` at ${r.gif.fps} fps${r.gif.scale === 1 ? "" : `, ${r.gif.scale}× width`}` : ` at ${r.fps} fps`}`),
].join("\n");

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values, positionals: [dir, out = join(dir || "", "demo.gif")] } = parseArgs({ allowPositionals: true, options: { stills: { type: "string", default: "" } } });
  if (!dir) { console.error("usage: encode.mjs <recording-dir> [out.gif] [--stills 4,9.5]"); process.exit(2); }
  const result = await encode(dir, out, { stills: values.stills ? values.stills.split(",").map(Number) : [] });
  console.log(summary(result));
  if (values.stills) console.log(`stills: ${dir}/still-<s>-gif.png and still-<s>-mp4.png`);
}
