// Pure editing logic: works on Whisper word lists [{ text, start, end }], no I/O.

// Keep [from, to] minus silences (from ffmpeg silencedetect, already >= the min pause),
// leaving `pad` seconds of air on each side of a cut. Returns [[start, end], ...] in source time.
// Word timings are not used here: Whisper stretches words over pauses.
// A range may carry its own pad as a third value (0 for removed words: no air kept).
export function cutPauses(silences, from, to, pad = 0.12) {
  const segs = [];
  let cur = from;
  for (const [s, e, p = pad] of [...silences].sort((a, b) => a[0] - b[0])) {
    if (e <= cur || s >= to) continue;
    if (s + p > cur) segs.push([cur, Math.min(s + p, to)]);
    cur = Math.max(cur, e - p);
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
const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function lev(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]++;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

// Whisper spells unknown names by ear ("Realwork"): snap close words to the given terms.
export function fixTerms(words, terms) {
  return words.map((w) => {
    const core = w.text.match(/[\p{L}\p{N}]+/u)?.[0];
    if (!core || core.length < 4) return w;
    const hit = terms.find((t) => t.toLowerCase() !== core.toLowerCase() && lev(core.toLowerCase(), t.toLowerCase()) <= (t.length >= 7 ? 2 : 1));
    return hit ? { ...w, text: w.text.replace(core, hit) } : w;
  });
}

// A restarted sentence repeats its first n words shortly after: cut the abandoned try.
// Marks words with cut: true, returns a new list.
export function markRetakes(words, n = 3, window = 25) {
  const out = words.map((w) => ({ ...w }));
  const key = (i) => out.slice(i, i + n).map((w) => norm(w.text)).join(" ");
  for (let i = 0; i + n <= out.length; i++) {
    for (let j = i + n; j + n <= out.length && j <= i + window; j++) {
      if (key(i) !== key(j)) continue;
      for (let k = i; k < j; k++) out[k].cut = true;
      i = j - 1;
      break;
    }
  }
  return out;
}

// Ranges of cut words become cuts with no padding: [start, next kept word's start, 0].
export function cutRanges(words) {
  const ranges = [];
  words.forEach((w, i) => {
    if (!w.cut || words[i - 1]?.cut) return;
    let j = i;
    while (words[j + 1]?.cut) j++;
    ranges.push([w.start, words[j + 1]?.start ?? words[j].end, 0]);
  });
  return ranges;
}

// shortcut: long words as emphasis, at most one every 4 s; the editor lets people pick.
export function autoEmphasis(words, minLen = 9, gap = 4) {
  let last = -Infinity;
  return words.map((w) => {
    if (w.cut || norm(w.text).length < minLen || w.start - last < gap) return w;
    last = w.start;
    return { ...w, emph: true };
  });
}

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
// A time inside a removed gap snaps to the next kept moment. Words are never dropped:
// Whisper misplaces some into pauses although they are still heard, so they get a minimum length.
export function remapWords(words, segs, minLen = 0.2) {
  const at = (t) => {
    let offset = 0;
    for (const [s, e] of segs) {
      if (t < s) break;
      if (t <= e) return Math.round((offset + t - s) * 1000) / 1000;
      offset += e - s;
    }
    return Math.round(offset * 1000) / 1000;
  };
  return words.map((w) => {
    const start = at(w.start);
    return { ...w, start, end: Math.max(at(w.end), Math.round((start + minLen) * 1000) / 1000) };
  });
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

// Lag (in envelope steps) that best lines up envelope `b` with `a`: a[i] ≈ b[i + lag].
export function syncOffset(a, b, maxLag) {
  const norm = (x) => { const m = x.reduce((s, v) => s + v, 0) / x.length; return x.map((v) => v - m); };
  const A = norm(a), B = norm(b);
  let best = 0, score = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i < A.length; i++) { const j = i + lag; if (j >= 0 && j < B.length) s += A[i] * B[j]; }
    if (s > score) { score = s; best = lag; }
  }
  return best;
}
