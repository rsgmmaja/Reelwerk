import { createServer } from "node:http";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, readdir, rm } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { join, extname, resolve, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { analyze, render, FORMATS, STYLES } from "./src/pipeline.js";

const DATA = resolve("data");
const PORT = Number(process.env.PORT ?? 3000);
const TERMS = ["Reelwerk"]; // always known, on top of what the user types
const PASSWORD = process.env.APP_PASSWORD ?? "";
const MAX_UPLOAD = 500 * 1024 * 1024;
const KEEP_HOURS = 24;

// shortcut: one shared password via HTTP Basic auth; replace with customer accounts.
function authorized(req) {
  if (!PASSWORD) return true;
  const [, b64] = (req.headers.authorization ?? "").split(" ");
  const pass = Buffer.from(b64 ?? "", "base64").toString().split(":").slice(1).join(":");
  const a = Buffer.from(pass), b = Buffer.from(PASSWORD);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Uploads and renders are deleted after KEEP_HOURS.
async function cleanup() {
  const cutoff = Date.now() - KEEP_HOURS * 3600e3;
  for (const sub of ["uploads", "jobs"]) {
    const dir = join(DATA, sub);
    for (const name of await readdir(dir).catch(() => [])) {
      const p = join(dir, name);
      if ((await stat(p)).mtimeMs < cutoff) await rm(p, { recursive: true, force: true });
    }
  }
  for (const [id, job] of jobs) if (job.created < cutoff) jobs.delete(id);
}
setInterval(() => cleanup().catch(console.error), 3600e3).unref();
// shortcut: jobs live in memory and run one at a time; use a queue/db once several people use it.
const jobs = new Map();
let queue = Promise.resolve();

const json = (res, code, body) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
const ID = /^[0-9a-f-]{36}$/;
const EXT = /^\.(mp4|mov|m4v|webm|mkv|m4a|mp3|wav|aac|ogg|png|jpe?g|webp)$/i;
const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav" };
const isUpload = (f) => typeof f === "string" && ID.test(f.slice(0, 36)) && EXT.test(f.slice(36));

async function readJson(req) {
  let s = "";
  for await (const c of req) if ((s += c).length > 2e6) throw new Error("zu groß");
  return JSON.parse(s);
}

// Runs `work` in the queue, keeps status/error on the job.
function enqueue(job, work, done) {
  job.status = "wartet"; job.error = null;
  queue = queue.then(work)
    .then((r) => done(r))
    .catch((e) => { job.status = "fehler"; job.error = String(e.stderr || e.message).slice(-500); });
}

// Files with Range support, so the editor's player can seek.
async function sendFile(req, res, file, type) {
  const { size } = await stat(file);
  const m = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (!m) {
    res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes" });
    return createReadStream(file).pipe(res);
  }
  const start = m[1] ? +m[1] : size - +m[2], end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (start > end || start < 0) return res.writeHead(416, { "content-range": `bytes */${size}` }).end();
  res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes" });
  createReadStream(file, { start, end }).pipe(res);
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x");

  if (!authorized(req)) {
    return res.writeHead(401, { "www-authenticate": 'Basic realm="Reelwerk", charset="UTF-8"' }).end("Passwort nötig");
  }

  if (req.method === "GET" && url.pathname === "/") {
    return createReadStream("public/index.html").pipe(res.writeHead(200, { "content-type": "text/html; charset=utf-8" }));
  }

  // Raw file body, original name in ?name= (only the extension is kept).
  if (req.method === "POST" && url.pathname === "/api/upload") {
    const ext = extname(url.searchParams.get("name") ?? "");
    if (!EXT.test(ext)) return json(res, 400, { error: "Dateityp nicht unterstützt" });
    if (Number(req.headers["content-length"]) > MAX_UPLOAD) return json(res, 413, { error: "Datei größer als 500 MB" });
    const id = randomUUID() + ext.toLowerCase();
    await mkdir(join(DATA, "uploads"), { recursive: true });
    let bytes = 0;
    try {
      await pipeline(req, async function* (src) {
        for await (const c of src) {
          if ((bytes += c.length) > MAX_UPLOAD) throw new Error("Datei größer als 500 MB");
          yield c;
        }
      }, createWriteStream(join(DATA, "uploads", id)));
    } catch (e) {
      await rm(join(DATA, "uploads", id), { force: true });
      return json(res, 413, { error: e.message });
    }
    return json(res, 200, { id });
  }

  const up = url.pathname.match(/^\/api\/uploads\/(.+)$/);
  if (req.method === "GET" && up && isUpload(up[1])) return sendFile(req, res, join(DATA, "uploads", up[1]), TYPES[extname(up[1]).toLowerCase()] ?? "video/mp4");

  if (req.method === "POST" && url.pathname === "/api/jobs") {
    const b = await readJson(req);
    const files = b.files ?? [];
    if (!STYLES.includes(b.style) || !FORMATS[b.format] || !files.length || !files.every(isUpload)) return json(res, 400, { error: "Ungültige Eingabe" });
    if (b.style === "bts" && !isUpload(b.voice)) return json(res, 400, { error: "Sprachmemo fehlt" });

    const id = randomUUID();
    const job = {
      style: b.style, format: b.format,
      files: files.map((f) => join(DATA, "uploads", f)),
      voice: b.voice ? join(DATA, "uploads", b.voice) : null,
      cam2: b.style === "podcast" && isUpload(b.cam2) ? join(DATA, "uploads", b.cam2) : null,
      cutout: !!b.cutout, uploads: join(DATA, "uploads"),
      language: /^[a-z]{2}$/.test(b.language) ? b.language : "de",
      terms: [...TERMS, ...String(b.terms ?? "").split(/[,\n]/).map((t) => t.trim()).filter((t) => /^[\p{L}\p{N}-]{3,40}$/u.test(t))],
      highlight: !!b.highlight, maxLen: Math.min(90, Math.max(10, Number(b.maxLen) || 45)),
      created: Date.now(),
      step(s) { this.status = s; },
    };
    jobs.set(id, job);
    enqueue(job, () => analyze(job, join(DATA, "jobs", id)), (plan) => { job.plan = plan; job.status = "bereit"; });
    return json(res, 200, { id });
  }

  const m = url.pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})(\/render|\/reel\.mp4)?$/);
  const job = m && jobs.get(m[1]);
  if (!job) return json(res, 404, { error: "Nicht gefunden" });

  if (req.method === "GET" && !m[2]) {
    const plan = job.plan && { src: basename(job.plan.src), words: job.plan.words };
    return json(res, 200, { status: job.status, error: job.error, plan, rendered: !!job.rendered });
  }

  // Body: { words: [{ text, cut, emph, broll: { file, layout } | null }] } in the same order as plan.words.
  if (req.method === "POST" && m[2] === "/render" && job.plan) {
    const { words } = await readJson(req);
    if (!Array.isArray(words) || words.length !== job.plan.words.length) return json(res, 400, { error: "Transkript passt nicht" });
    const edited = job.plan.words.map((w, i) => ({
      ...w,
      text: String(words[i].text ?? w.text).trim().slice(0, 60) || w.text,
      cut: !!words[i].cut, emph: !!words[i].emph,
      broll: isUpload(words[i].broll?.file)
        ? { file: words[i].broll.file, path: join(DATA, "uploads", words[i].broll.file), layout: words[i].broll.layout === "full" ? "full" : "split" }
        : null,
    }));
    job.rendered = false;
    enqueue(job, () => render(job, join(DATA, "jobs", m[1]), { ...job.plan, words: edited }), () => {
      job.plan.words = edited; job.rendered = true; job.status = "fertig";
    });
    return json(res, 200, { ok: true });
  }

  if (req.method === "GET" && m[2] === "/reel.mp4" && job.rendered) return sendFile(req, res, join(DATA, "jobs", m[1], "reel.mp4"), "video/mp4");

  json(res, 404, { error: "Nicht gefunden" });
}

createServer((req, res) => handle(req, res).catch((e) => json(res, 500, { error: e.message })))
  .listen(PORT, () => console.log(`Reelwerk läuft auf http://localhost:${PORT}`));
