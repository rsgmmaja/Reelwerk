import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cutPauses, parseSilences, findHighlight, remapWords, captionGroups, fixTerms, markRetakes, cutRanges, autoEmphasis } from "./edit.js";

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

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const f = (n) => n.toFixed(3);

// Motion layer: word-by-word captions, emphasis cards, punch-in zooms on cuts, progress bar.
function motion(words, cuts, len, w, h) {
  const groups = captionGroups(words);
  const caps = groups.map((g, i) => `<div class="cap" id="c${i}">${g.map((x) => `<span>${esc(x.text)}</span>`).join(" ")}</div>`).join("\n");
  const emph = words.filter((x) => x.emph);
  const cards = emph.map((x, i) => `<div class="emph" id="e${i}"><b>${esc(x.text.replace(/[.,!?;:]+$/, ""))}</b></div>`).join("\n");
  const js = [
    ...groups.map((g, i) => {
      const s = Math.max(0.15, g[0].start), e = Math.max(s + 0.3, g.at(-1).end);
      const pops = g.map((x, j) => `tl.from("#c${i} span:nth-child(${j + 1})",{y:30,scale:.7,opacity:0,duration:.16,ease:"back.out(3)"},${f(x.start)});`).join("");
      return `tl.set("#c${i}",{visibility:"visible"},${f(s)});${pops}tl.to("#c${i}",{opacity:0,duration:.1},${f(e - 0.1)});tl.set("#c${i}",{visibility:"hidden"},${f(e)});`;
    }),
    ...emph.map((x, i) => {
      const s = x.start, e = Math.min(len, Math.max(x.end + 0.7, s + 1.1));
      return `tl.set("#e${i}",{visibility:"visible"},${f(s)});tl.from("#e${i} b",{scale:.3,rotation:-8,opacity:0,duration:.35,ease:"back.out(2.2)"},${f(s)});` +
        `tl.to("#e${i} b",{scale:1.06,duration:${f(e - s - 0.5)},ease:"none"},${f(s + 0.35)});tl.to("#e${i}",{opacity:0,y:-40,duration:.15,ease:"power2.in"},${f(e - 0.15)});tl.set("#e${i}",{visibility:"hidden"},${f(e)});`;
    }),
    // Every cut alternates between a tight and a wide frame: the classic jump-cut punch-in.
    ...cuts.map((t, i) => `tl.set("#cam",{scale:${i % 2 ? 1 : 1.12}},${f(t)});`),
    `tl.fromTo("#bar",{scaleX:0},{scaleX:1,duration:${f(len)},ease:"none"},0);`,
  ].join("\n");
  const portrait = h > w;
  const css = `
#cam{position:absolute;inset:0;transform-origin:50% 35%}
.cap{position:absolute;left:0;right:0;bottom:${portrait ? 672 : 110}px;padding:0 ${Math.round(w * 0.08)}px;text-align:center;visibility:hidden;overflow:visible;
 font-size:${Math.round(Math.min(w, h) * 0.07)}px;font-weight:900;line-height:1.1;color:#fff;text-transform:uppercase;
 -webkit-text-stroke:${Math.round(w / 180)}px #000;paint-order:stroke fill;text-shadow:0 6px 18px rgba(0,0,0,.45)}
.cap span{display:inline-block}
.cap span:nth-child(3n+2){color:#ffd400}
.emph{position:absolute;left:0;right:0;top:${portrait ? "22%" : "12%"};text-align:center;visibility:hidden;overflow:visible}
.emph b{display:inline-block;padding:.18em .5em;border-radius:.45em;font-size:${Math.round(Math.min(w, h) * 0.1)}px;font-weight:900;letter-spacing:-.03em;color:#fff;
 background:linear-gradient(135deg,#6a4cf5,#d44df0 60%,#ff7a3d);box-shadow:0 20px 60px rgba(0,0,0,.35)}
#bar{position:absolute;left:0;right:0;bottom:0;height:${Math.round(h / 160)}px;background:linear-gradient(90deg,#6a4cf5,#d44df0,#ff7a3d);transform-origin:0 50%}`;
  return { css, html: `<div data-track-kind="captions">\n${caps}\n</div>\n${cards}\n<div id="bar"></div>`, js };
}

function compose({ w, h, len, visuals, audio, words, cuts }) {
  const m = motion(words, cuts, len, w, h);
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
<div id="cam">
${visuals.join("\n")}
</div>
${audio ?? ""}
${m.html}
</div>
<script>
const tl = gsap.timeline({ paused: true });
${m.js}
window.__timelines["main"] = tl;
</script></body></html>`;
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
  await writeFile(join(dir, "index.html"), compose({ w, h, len, visuals, audio, words, cuts }));
  job.step("Rendere Video");
  await run(HF, ["render", "-o", join(dir, "reel.mp4")], { ...BIG, cwd: dir });
  return join(dir, "reel.mp4");
}
