import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cutPauses, parseSilences, findHighlight, remapWords, captionGroups } from "./edit.js";

const run = promisify(execFile);
const HF = resolve("node_modules/.bin/hyperframes");
const ENV = { ...process.env, NODE_USE_ENV_PROXY: "1", HYPERFRAMES_SKIP_SKILLS: "1", HYPERFRAMES_NO_TELEMETRY: "1" };
const BIG = { env: ENV, maxBuffer: 1 << 28 };

export const FORMATS = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080] };

async function duration(file) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return parseFloat(stdout);
}

// Pauses of 0.35 s+ below -35 dB (speech sits around -16 to -26 dB).
async function silences(file) {
  const { stderr } = await run("ffmpeg", ["-v", "info", "-i", file, "-af", "silencedetect=noise=-35dB:d=0.35", "-f", "null", "-"], BIG);
  return parseSilences(stderr);
}

async function transcribe(file, dir, language) {
  const args = ["transcribe", file, "--model", "small", "--json"];
  if (language) args.push("--language", language);
  const { stdout } = await run(HF, args, { ...BIG, cwd: dir });
  // The CLI writes next to the input; its last JSON line names the file.
  const { transcriptPath } = JSON.parse(stdout.trim().split("\n").at(-1));
  const words = JSON.parse(await readFile(transcriptPath, "utf8"));
  return words.filter((w) => /\w/.test(w.text));
}

// Cut `segs` out of `src` and join them. Audio only when `audioOnly`.
async function cut(src, segs, out, audioOnly) {
  const parts = segs.map(([s, e], i) =>
    (audioOnly ? "" : `[0:v]trim=${s}:${e},setpts=PTS-STARTPTS[v${i}];`) + `[0:a]atrim=${s}:${e},asetpts=PTS-STARTPTS[a${i}];`);
  const ins = segs.map((_, i) => (audioOnly ? `[a${i}]` : `[v${i}][a${i}]`)).join("");
  const graph = parts.join("") + `${ins}concat=n=${segs.length}:v=${audioOnly ? 0 : 1}:a=1` + (audioOnly ? "[a]" : "[v][a]");
  const maps = audioOnly ? ["-map", "[a]"] : ["-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p"];
  await run("ffmpeg", ["-v", "error", "-y", "-i", src, "-filter_complex", graph, ...maps, "-c:a", "aac", out], BIG);
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function captionsHtml(words) {
  const groups = captionGroups(words);
  const html = groups.map((g, i) => `<div class="cap" id="c${i}">${g.map((w) => `<span>${esc(w.text)}</span>`).join(" ")}</div>`).join("\n");
  const js = groups.map((g, i) => {
    const s = Math.max(0.15, g[0].start), e = Math.max(s + 0.3, g.at(-1).end);
    const pops = g.map((w, j) => `tl.from("#c${i} span:nth-child(${j + 1})",{scale:0.6,opacity:0,duration:0.14,ease:"back.out(3)"},${w.start.toFixed(3)});`).join("");
    return `tl.set("#c${i}",{visibility:"visible"},${s.toFixed(3)});${pops}tl.to("#c${i}",{opacity:0,duration:0.1},${(e - 0.1).toFixed(3)});tl.set("#c${i}",{visibility:"hidden"},${e.toFixed(3)});`;
  }).join("\n");
  return { html, js };
}

function compose({ w, h, len, visuals, audio, words }) {
  const caps = captionsHtml(words);
  const bottom = h > w ? 672 : 110; // 9:16 safe area per HyperFrames caption guide
  return `<!doctype html>
<html lang="de"><head><meta charset="UTF-8"><meta name="viewport" content="width=${w}, height=${h}">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${w}px;height:${h}px;overflow:hidden;background:#000;font-family:"Inter",Arial,sans-serif}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.cap{position:absolute;left:0;right:0;bottom:${bottom}px;padding:0 ${Math.round(w * 0.1)}px;text-align:center;visibility:hidden;overflow:visible;
 font-size:${Math.round(Math.min(w, h) * 0.072)}px;font-weight:900;line-height:1.1;color:#fff;text-transform:uppercase;
 -webkit-text-stroke:${Math.round(w / 180)}px #000;paint-order:stroke fill;text-shadow:0 6px 18px rgba(0,0,0,.45)}
.cap span{display:inline-block}
.cap span:nth-child(2n){color:#ffd400}
</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${len.toFixed(2)}" data-width="${w}" data-height="${h}">
${visuals.join("\n")}
${audio ?? ""}
<div data-track-kind="captions">
${caps.html}
</div>
</div>
<script>
const tl = gsap.timeline({ paused: true });
${caps.js}
window.__timelines["main"] = tl;
</script></body></html>`;
}

async function render(dir, out) {
  await run(HF, ["render", "-o", out], { ...BIG, cwd: dir });
}

// Podcast: one long video -> optional highlight -> pauses cut -> captions -> format.
async function podcast(job, dir) {
  const [w, h] = FORMATS[job.format];
  job.step("Transkribiere");
  let words = await transcribe(job.files[0], dir, job.language);
  if (!words.length) throw new Error("Keine Sprache im Video erkannt.");
  if (job.highlight) words = findHighlight(words, job.maxLen);
  job.step("Schneide Pausen");
  const segs = cutPauses(await silences(job.files[0]), words[0].start, words.at(-1).end);
  await cut(job.files[0], segs, join(dir, "cut.mp4"));
  const len = await duration(join(dir, "cut.mp4"));
  const visuals = [`<video id="a" class="clip" src="cut.mp4" playsinline data-start="0" data-duration="${len}" data-track-index="0" data-has-audio="true"></video>`];
  return { w, h, len, visuals, words: remapWords(words, segs) };
}

// Behind the scenes: several clips cut to the rhythm of a voice memo.
async function bts(job, dir) {
  const [w, h] = FORMATS[job.format];
  job.step("Transkribiere Sprachmemo");
  const words = await transcribe(job.voice, dir, job.language);
  if (!words.length) throw new Error("Keine Sprache im Sprachmemo erkannt.");
  job.step("Schneide Pausen");
  const segs = cutPauses(await silences(job.voice), words[0].start, words.at(-1).end);
  await cut(job.voice, segs, join(dir, "voice.m4a"), true);
  const len = await duration(join(dir, "voice.m4a"));
  const slot = len / job.files.length;
  const visuals = await Promise.all(job.files.map(async (f, i) => {
    const name = `clip${i}.mp4`;
    await copyFile(f, join(dir, name));
    const start = Math.max(0, ((await duration(f)) - slot) / 2); // middle of each clip
    return `<video id="v${i}" class="clip" src="${name}" muted playsinline data-start="${(i * slot).toFixed(3)}" data-duration="${slot.toFixed(3)}" data-media-start="${start.toFixed(3)}" data-track-index="0"></video>`;
  }));
  const audio = `<audio id="vo" class="clip" src="voice.m4a" data-start="0" data-duration="${len}" data-track-index="1"></audio>`;
  return { w, h, len, visuals, audio, words: remapWords(words, segs) };
}

export const STYLES = { podcast, bts };

export async function makeReel(job, dir) {
  await mkdir(dir, { recursive: true });
  const parts = await STYLES[job.style](job, dir);
  await writeFile(join(dir, "index.html"), compose(parts));
  job.step("Rendere Video");
  await render(dir, join(dir, "reel.mp4"));
  return join(dir, "reel.mp4");
}
