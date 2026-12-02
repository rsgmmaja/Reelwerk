import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { motion } from "./motion.js";
import { cutPauses, parseSilences, findHighlight, remapWords, fixTerms, markRetakes, cutRanges, autoEmphasis } from "./edit.js";

const run = promisify(execFile);
const HF = resolve("node_modules/.bin/hyperframes");
const ENV = { ...process.env, NODE_USE_ENV_PROXY: "1", HYPERFRAMES_SKIP_SKILLS: "1", HYPERFRAMES_NO_TELEMETRY: "1" };
const BIG = { env: ENV, maxBuffer: 1 << 28 };

export const FORMATS = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080] };
export const STYLES = ["podcast", "bts"];
const MAX_SECONDS = 600; // longer sources tie up the single render queue for too long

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
  return words.filter((w) => /\w/.test(w.text)).map(({ text, start, end }) => ({ text, start, end }));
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

// Step 1: transcribe and propose the edit. People review it in the editor before rendering.
export async function analyze(job, dir) {
  await mkdir(dir, { recursive: true });
  const src = job.style === "bts" ? job.voice : job.files[0];
  if ((await duration(src)) > MAX_SECONDS) throw new Error(`Aufnahme länger als ${MAX_SECONDS / 60} Minuten.`);
  job.step("Transkribiere");
  let words = await transcribe(src, dir, job.language);
  if (!words.length) throw new Error("Keine Sprache erkannt.");
  words = markRetakes(fixTerms(words, job.terms));
  if (job.highlight) {
    const keep = new Set(findHighlight(words.filter((w) => !w.cut), job.maxLen));
    words = words.map((w) => (w.cut || keep.has(w) ? w : { ...w, cut: true }));
  }
  job.step("Suche Pausen");
  return { src, words: autoEmphasis(words), silences: await silences(src) };
}

const f = (n) => n.toFixed(3);

// Two synthetic sound effects, made once per render with ffmpeg (no sample files to license).
const SFX = {
  whoosh: "anoisesrc=d=0.5:c=pink:a=0.6,highpass=f=300,lowpass=f=4000,afade=t=in:d=0.3,afade=t=out:st=0.3:d=0.2",
  pop: "sine=f=880:d=0.09,afade=t=out:st=0:d=0.09,volume=0.5",
};

// Mix every effect at its time into one track.
async function sfxTrack(events, len, out) {
  if (!events.length) return false;
  const ins = events.flatMap((e) => ["-f", "lavfi", "-i", SFX[e.kind]]);
  const graph = events.map((e, i) => `[${i}]adelay=${Math.round(e.t * 1000)}:all=1[s${i}];`).join("") +
    events.map((_, i) => `[s${i}]`).join("") + `amix=inputs=${events.length}:normalize=0,volume=0.35,apad=whole_dur=${len}[a]`;
  await run("ffmpeg", ["-v", "error", "-y", ...ins, "-filter_complex", graph, "-map", "[a]", "-t", String(len), out], BIG);
  return true;
}

const IMG = /\.(png|jpe?g|webp|gif)$/i;

async function compose(dir, { w, h, len, visuals, audio, words, cuts, brolls }) {
  const m = motion({ words, cuts, len, w, h, brolls });
  const hasSfx = await sfxTrack(m.sfx, len, join(dir, "sfx.m4a"));
  const sfx = hasSfx ? `<audio id="sfx" class="clip" src="sfx.m4a" data-start="0" data-duration="${f(len)}" data-track-index="2"></audio>` : "";
  return `<!doctype html>
<html lang="de"><head><meta charset="UTF-8"><meta name="viewport" content="width=${w}, height=${h}">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${w}px;height:${h}px;overflow:hidden;background:#000;font-family:"Inter",Arial,sans-serif}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
${m.css}
</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${len.toFixed(2)}" data-width="${w}" data-height="${h}">
<div id="stage"><div id="cam">
${visuals.join("\n")}
</div></div>
${audio ?? ""}
${sfx}
${m.html}
</div>
<script>
const tl = gsap.timeline({ paused: true });
${m.js}
window.__timelines["main"] = tl;
</script></body></html>`;
}

// B-roll attached to words: copied into the job, timed from the word for up to 2.5 s.
async function placeBrolls(dir, words, len) {
  const marked = words.filter((x) => x.broll);
  return Promise.all(marked.map(async (x, k) => {
    const ext = x.broll.file.slice(x.broll.file.lastIndexOf("."));
    const src = `broll${k}${ext}`;
    await copyFile(x.broll.path, join(dir, src));
    const kind = IMG.test(ext) ? "img" : "video";
    const max = kind === "img" ? 2.5 : Math.min(2.5, await duration(x.broll.path));
    const e = Math.min(len, marked[k + 1]?.start ?? len, x.start + max);
    return { src, kind, layout: x.broll.layout, s: x.start, e };
  }));
}

// Step 2: render the (possibly edited) plan.
export async function render(job, dir, plan) {
  const [w, h] = FORMATS[job.format];
  const kept = plan.words.filter((x) => !x.cut);
  if (!kept.length) throw new Error("Alle Wörter sind weggeschnitten.");
  job.step("Schneide");
  const segs = cutPauses([...plan.silences, ...cutRanges(plan.words)], kept[0].start, kept.at(-1).end);
  let t = 0;
  const cuts = segs.slice(0, -1).map(([s, e]) => (t += e - s)); // output times of each cut
  const words = remapWords(kept, segs);
  let visuals, audio, len;
  if (job.style === "bts") {
    await cut(plan.src, segs, join(dir, "voice.m4a"), true);
    len = await duration(join(dir, "voice.m4a"));
    const slot = len / job.files.length;
    visuals = await Promise.all(job.files.map(async (file, i) => {
      await copyFile(file, join(dir, `clip${i}.mp4`));
      const start = Math.max(0, ((await duration(file)) - slot) / 2); // middle of each clip
      return `<video id="v${i}" class="clip" src="clip${i}.mp4" muted playsinline data-start="${f(i * slot)}" data-duration="${f(slot)}" data-media-start="${f(start)}" data-track-index="0"></video>`;
    }));
    audio = `<audio id="vo" class="clip" src="voice.m4a" data-start="0" data-duration="${len}" data-track-index="1"></audio>`;
  } else {
    await cut(plan.src, segs, join(dir, "cut.mp4"));
    len = await duration(join(dir, "cut.mp4"));
    visuals = [`<video id="a" class="clip" src="cut.mp4" playsinline data-start="0" data-duration="${len}" data-track-index="0" data-has-audio="true"></video>`];
  }
  const brolls = await placeBrolls(dir, words, len);
  await writeFile(join(dir, "index.html"), await compose(dir, { w, h, len, visuals, audio, words, cuts, brolls }));
  job.step("Rendere Video");
  await run(HF, ["render", "-o", join(dir, "reel.mp4")], { ...BIG, cwd: dir });
  return join(dir, "reel.mp4");
}
