import Anthropic from "@anthropic-ai/sdk";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

// Claude picks emphasis words, B-roll moments and extra retakes. Without a key the
// caller keeps the simple length-based autoEmphasis.
const SCHEMA = {
  type: "object",
  properties: {
    emphasis: { type: "array", items: { type: "integer" }, description: "Indices of the punchiest words, at most one per ~4 seconds" },
    broll: {
      type: "array",
      items: {
        type: "object",
        properties: { index: { type: "integer" }, query: { type: "string" }, layout: { type: "string", enum: ["split", "full"] } },
        required: ["index", "query", "layout"], additionalProperties: false,
      },
      description: "Moments where stock footage helps; query is 2-4 English words for a stock video search",
    },
    cut: { type: "array", items: { type: "integer" }, description: "Indices of words to cut: false starts, repeats, filler" },
  },
  required: ["emphasis", "broll", "cut"], additionalProperties: false,
};

export async function aiPlan(words) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic();
  const transcript = words.map((w, i) => `${i}|${w.start.toFixed(1)}|${w.cut ? "[cut]" : ""}${w.text}`).join("\n");
  const res = await client.beta.messages.create({
    model: "claude-opus-5-5",
    max_tokens: 8000,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: "You edit short social media reels from a talking-head transcript. Lines are index|seconds|word; [cut] words are already removed. " +
      "Choose emphasis words that carry the message (numbers, outcomes, strong nouns), not filler. Suggest B-roll for 1 moment per ~8 seconds where an image clarifies what is said; never in the first 2 seconds. " +
      "Only add cuts for clear repeats or false starts.",
    messages: [{ role: "user", content: transcript }],
  });
  if (res.stop_reason === "refusal") return null;
  const text = res.content.find((b) => b.type === "text")?.text;
  return text ? JSON.parse(text) : null;
}

// Apply the plan to the words (indices validated, cut words get no emphasis/B-roll).
export function applyPlan(words, plan) {
  const ok = (i) => Number.isInteger(i) && i >= 0 && i < words.length;
  const out = words.map((w) => ({ ...w, emph: false }));
  for (const i of plan.cut ?? []) if (ok(i)) out[i].cut = true;
  for (const i of plan.emphasis ?? []) if (ok(i) && !out[i].cut) out[i].emph = true;
  for (const b of plan.broll ?? []) if (ok(b.index) && !out[b.index].cut) out[b.index].brollQuery = { query: String(b.query).slice(0, 60), layout: b.layout === "full" ? "full" : "split" };
  return out;
}

// First portrait-friendly Pexels video for a query, saved to `file`. Returns false if none.
export async function pexels(query, file, portrait) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return false;
  const url = `https://api.pexels.com/videos/search?per_page=5&size=medium&orientation=${portrait ? "portrait" : "landscape"}&query=${encodeURIComponent(query)}`;
  const r = await fetch(url, { headers: { Authorization: key } });
  if (!r.ok) return false;
  const { videos = [] } = await r.json();
  const pick = videos.flatMap((v) => v.video_files).filter((x) => x.file_type === "video/mp4" && x.height <= 1920 && x.width <= 1920)
    .sort((a, b) => b.height * b.width - a.height * a.width)[0];
  if (!pick) return false;
  const v = await fetch(pick.link);
  if (!v.ok) return false;
  await pipeline(Readable.fromWeb(v.body), createWriteStream(file));
  return true;
}
