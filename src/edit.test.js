import test from "node:test";
import assert from "node:assert/strict";
import { cutPauses, parseSilences, findHighlight, remapWords, captionGroups, fixTerms, markRetakes, cutRanges, autoEmphasis } from "./edit.js";

const seq = (s) => s.split(" ").map((t, i) => ({ text: t, start: i, end: i + 0.8 }));

test("fixTerms snaps misheard names, keeps punctuation and unrelated words", () => {
  const out = fixTerms(seq("Das ist Realwork, echt Reel."), ["Reelwerk"]);
  assert.deepEqual(out.map((w) => w.text), ["Das", "ist", "Reelwerk,", "echt", "Reel."]);
});

test("markRetakes cuts the abandoned first try", () => {
  const out = markRetakes(seq("ich zeige dir wie ich zeige dir wie du"));
  assert.deepEqual(out.filter((w) => !w.cut).map((w) => w.text).join(" "), "ich zeige dir wie du");
});

test("cutRanges joins consecutive cut words up to the next kept word", () => {
  const w = seq("a b c d").map((x, i) => ({ ...x, cut: i === 1 || i === 2 }));
  assert.deepEqual(cutRanges(w), [[1, 3, 0]]);
  assert.deepEqual(cutPauses(cutRanges(w), 0, 3.8, 0.1), [[0, 1], [3, 3.8]]);
});

test("autoEmphasis picks long kept words, spaced out", () => {
  const w = [{ text: "Animationen", start: 0, end: 1 }, { text: "Kommentiere", start: 2, end: 3 }, { text: "Schneiden", start: 5, end: 6, cut: true }];
  assert.deepEqual(autoEmphasis(w).map((x) => !!x.emph), [true, false, false]);
});

const w = (text, start, end) => ({ text, start, end });
const words = [w("Hallo", 0, 0.5), w("Welt.", 0.6, 1), w("Lange", 3, 3.5), w("Pause.", 3.6, 4)];

test("cutPauses removes silences, keeps padding and the window", () => {
  assert.deepEqual(cutPauses([[1, 3]], 0, 4, 0), [[0, 1], [3, 4]]);
  assert.deepEqual(cutPauses([[1, 3]], 0, 4, 0.1), [[0, 1.1], [2.9, 4]]);
  assert.deepEqual(cutPauses([[0, 0.5], [1, 3], [3.8, Infinity]], 0.2, 4, 0), [[0.5, 1], [3, 3.8]]);
});

test("parseSilences reads ffmpeg output, open silence at the end", () => {
  const log = "silence_start: 1.5\nsilence_end: 2.25 | silence_duration: 0.75\nsilence_start: 9";
  assert.deepEqual(parseSilences(log), [[1.5, 2.25], [9, Infinity]]);
});

test("remapWords closes the gap and keeps misplaced words with a minimum length", () => {
  const out = remapWords([...words.slice(0, 2), w("drin", 1.5, 2.5), ...words.slice(2)], [[0, 1], [3, 4]]);
  assert.deepEqual(out.map((x) => [x.text, x.start, x.end]),
    [["Hallo", 0, 0.5], ["Welt.", 0.6, 1], ["drin", 1, 1.2], ["Lange", 1, 1.5], ["Pause.", 1.6, 2]]);
  assert.deepEqual(remapWords([w("lang", 0.5, 3.5)], [[0, 1], [3, 4]])[0], { text: "lang", start: 0.5, end: 1.5 });
});

test("findHighlight keeps whole sentences within maxLen", () => {
  assert.deepEqual(findHighlight(words, 1.5).map((x) => x.text), ["Hallo", "Welt."]);
  assert.equal(findHighlight(words, 60).length, 4);
});

test("captionGroups breaks at sentence ends and word limit", () => {
  const g = captionGroups([w("a", 0, .1), w("b", .1, .2), w("c", .2, .3), w("d.", .3, .4), w("e", .4, .5)], 3);
  assert.deepEqual(g.map((x) => x.map((y) => y.text)), [["a", "b", "c"], ["d."], ["e"]]);
});

import { syncOffset } from "./edit.js";
test("syncOffset finds the shift between two recordings", () => {
  const a = Array.from({ length: 300 }, (_, i) => Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.11)));
  const b = [...Array(42).fill(0), ...a];
  assert.equal(syncOffset(a, b, 100), 42);
});
