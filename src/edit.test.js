import test from "node:test";
import assert from "node:assert/strict";
import { cutPauses, parseSilences, findHighlight, remapWords, captionGroups } from "./edit.js";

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

test("remapWords closes the gap and snaps stretched words", () => {
  const out = remapWords([...words, w("weg", 1.5, 2.5)], [[0, 1], [3, 4]]);
  assert.deepEqual(out.map((x) => [x.text, x.start, x.end]),
    [["Hallo", 0, 0.5], ["Welt.", 0.6, 1], ["Lange", 1, 1.5], ["Pause.", 1.6, 2]]);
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
