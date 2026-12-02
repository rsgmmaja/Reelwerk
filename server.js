import { createServer } from "node:http";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { join, extname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { makeReel, FORMATS, STYLES } from "./src/pipeline.js";

const DATA = resolve("data");
const PORT = Number(process.env.PORT ?? 3000);
// shortcut: jobs live in memory and run one at a time; use a queue/db once several people use it.
const jobs = new Map();
let queue = Promise.resolve();

const json = (res, code, body) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
const ID = /^[0-9a-f-]{36}$/;
const EXT = /^\.(mp4|mov|m4v|webm|mkv|m4a|mp3|wav|aac|ogg)$/i;

async function readJson(req) {
  let s = "";
  for await (const c of req) if ((s += c).length > 1e5) throw new Error("zu groß");
  return JSON.parse(s);
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x");

  if (req.method === "GET" && url.pathname === "/") {
    return createReadStream("public/index.html").pipe(res.writeHead(200, { "content-type": "text/html; charset=utf-8" }));
  }

  // Raw file body, original name in ?name= (only the extension is kept).
  if (req.method === "POST" && url.pathname === "/api/upload") {
    const ext = extname(url.searchParams.get("name") ?? "");
    if (!EXT.test(ext)) return json(res, 400, { error: "Dateityp nicht unterstützt" });
    const id = randomUUID() + ext.toLowerCase();
    await mkdir(join(DATA, "uploads"), { recursive: true });
    await pipeline(req, createWriteStream(join(DATA, "uploads", id)));
    return json(res, 200, { id });
  }

  if (req.method === "POST" && url.pathname === "/api/jobs") {
    const b = await readJson(req);
    const upload = (f) => (typeof f === "string" && ID.test(f.slice(0, 36)) && EXT.test(f.slice(36)) ? join(DATA, "uploads", f) : null);
    const files = (b.files ?? []).map(upload);
    const voice = b.voice ? upload(b.voice) : null;
    if (!STYLES[b.style] || !FORMATS[b.format] || !files.length || files.includes(null)) return json(res, 400, { error: "Ungültige Eingabe" });
    if (b.style === "bts" && !voice) return json(res, 400, { error: "Sprachmemo fehlt" });

    const id = randomUUID();
    const job = {
      style: b.style, format: b.format, files, voice,
      language: /^[a-z]{2}$/.test(b.language) ? b.language : "de",
      highlight: !!b.highlight, maxLen: Math.min(90, Math.max(10, Number(b.maxLen) || 45)),
      status: "wartet", error: null,
      step(s) { this.status = s; },
    };
    jobs.set(id, job);
    queue = queue.then(() => makeReel(job, join(DATA, "jobs", id)))
      .then(() => job.step("fertig"))
      .catch((e) => { job.status = "fehler"; job.error = String(e.stderr || e.message).slice(-500); });
    return json(res, 200, { id });
  }

  const m = url.pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})(\/reel\.mp4)?$/);
  const job = m && jobs.get(m[1]);
  if (req.method === "GET" && job && !m[2]) return json(res, 200, { status: job.status, error: job.error });
  if (req.method === "GET" && job?.status === "fertig") {
    const file = join(DATA, "jobs", m[1], "reel.mp4");
    const { size } = await stat(file);
    res.writeHead(200, { "content-type": "video/mp4", "content-length": size, "content-disposition": 'inline; filename="reel.mp4"' });
    return createReadStream(file).pipe(res);
  }

  json(res, 404, { error: "Nicht gefunden" });
}

createServer((req, res) => handle(req, res).catch((e) => json(res, 500, { error: e.message })))
  .listen(PORT, () => console.log(`Reelwerk läuft auf http://localhost:${PORT}`));
