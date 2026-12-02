// Pure editing logic: works on Whisper word lists [{ text, start, end }], no I/O.

// Keep [from, to] minus silences (from ffmpeg silencedetect, already >= the min pause),
// leaving `pad` seconds of air on each side of a cut. Returns [[start, end], ...] in source time.
// Word timings are not used here: Whisper stretches words over pauses.
export function cutPauses(silences, from, to, pad = 0.12) {
  const segs = [];
  let cur = from;
  for (const [s, e] of silences) {
    if (e <= cur || s >= to) continue;
    if (s + pad > cur) segs.push([cur, Math.min(s + pad, to)]);
    cur = Math.max(cur, e - pad);
  }
  if (cur < to) segs.push([cur, to]);
  return segs.filter(([s, e]) => e - s > 0.05);
}

// ffmpeg silencedetect stderr -> [[start, end], ...]
export function parseSilences(log) {
  const starts = [...log.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1]);
  const ends = [...log.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1]);
  return starts.map((s, i) => [s, ends[i] ?? Infinity]);
}

const endsSentence = (w) => /[.!?]["')\]]*$/.test(w.text);

// shortcut: picks the densest stretch of whole sentences, not the most interesting one;
// swap in an LLM ranking of the transcript when quality matters.
export function findHighlight(words, maxLen = 45) {
  const starts = [0, ...words.flatMap((w, i) => (endsSentence(w) && i + 1 < words.length ? [i + 1] : []))];
  let best = null;
  for (const a of starts) {
    for (let b = a; b < words.length; b++) {
      const len = words[b].end - words[a].start;
      if (len > maxLen) break;
      if (!endsSentence(words[b]) && b !== words.length - 1) continue;
      const score = (b - a + 1) + len; // longer and denser wins
      if (!best || score > best.score) best = { score, a, b };
    }
  }
  // No sentence fits: fall back to the first maxLen seconds.
  if (!best) return words.filter((w) => w.end <= words[0].start + maxLen);
  return words.slice(best.a, best.b + 1);
}

// Map source-time words onto the timeline after keeping only `segs`.
// A time inside a removed gap snaps to the next kept moment; words fully outside are dropped.
export function remapWords(words, segs) {
  const at = (t) => {
    let offset = 0;
    for (const [s, e] of segs) {
      if (t < s) break;
      if (t <= e) return Math.round((offset + t - s) * 1000) / 1000;
      offset += e - s;
    }
    return Math.round(offset * 1000) / 1000;
  };
  return words
    .map((w) => ({ ...w, start: at(w.start), end: at(w.end) }))
    .filter((w) => w.end - w.start > 0.02);
}

// 3-5 words per caption group, break at sentence end or a 150 ms pause.
export function captionGroups(words, max = 4) {
  const groups = [];
  let cur = [];
  words.forEach((w, i) => {
    cur.push(w);
    const next = words[i + 1];
    if (cur.length >= max || endsSentence(w) || !next || next.start - w.end >= 0.15) {
      groups.push(cur);
      cur = [];
    }
  });
  return groups;
}
