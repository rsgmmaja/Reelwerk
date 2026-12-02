import { captionGroups } from "./edit.js";

// The look follows modern talking-head ads: small clean captions, kinetic headlines
// (small lead-in words over one giant word), yellow accent words, simulated camera
// angles on every cut, B-roll in split or full frame with a colour flash.

const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const f = (n) => n.toFixed(3);
const bare = (t) => t.replace(/[.,!?;:"“”„]+/g, "");

// Framings a single camera can fake: wide, tight left, medium right, close-up.
const ANGLES = [
  { scale: 1, x: 0, y: 0 },
  { scale: 1.22, x: -5, y: 3 },
  { scale: 1.12, x: 5, y: 1 },
  { scale: 1.38, x: 0, y: 6 },
];

const ACCENT = "#e8f53b";
const FLASH = ["#ff3b30", "#ffffff", "#6a4cf5"];

export function motion({ words, cuts, len, w, h, brolls, cam2 = null, cutout = false }) {
  const portrait = h > w;
  const min = Math.min(w, h);
  const html = [], js = [], sfx = [];

  // Captions: 2-4 words, sentence case, soft shadow, below the face.
  captionGroups(words, 3).forEach((g, i) => {
    html.push(`<div class="cap" id="c${i}">${g.map((x) => `<span>${esc(x.text)}</span>`).join(" ")}</div>`);
    const s = Math.max(0.1, g[0].start), e = Math.max(s + 0.3, g.at(-1).end);
    js.push(`tl.set("#c${i}",{visibility:"visible"},${f(s)});`);
    g.forEach((x, j) => js.push(`tl.from("#c${i} span:nth-child(${j + 1})",{y:14,opacity:0,duration:.12,ease:"power2.out"},${f(x.start)});`));
    js.push(`tl.set("#c${i}",{visibility:"hidden"},${f(e)});`);
  });

  // Headlines on emphasised words, alternating two layouts.
  const emph = words.map((x, i) => ({ x, i })).filter(({ x }) => x.emph);
  emph.forEach(({ x, i }, k) => {
    const s = x.start;
    const next = emph[k + 1]?.x.start ?? len;
    const e = Math.min(len, next - 0.05, s + 2.8);
    const word = bare(x.text);
    if (k % 2 === 0) {
      // Lead-in words of the same sentence, spread above one giant word.
      const lead = [];
      for (let j = i - 1; j >= 0 && lead.length < 3 && !/[.!?]$/.test(words[j].text); j--) lead.unshift(bare(words[j].text));
      const size = Math.min(min * 0.24, (w * 0.9) / Math.max(4, word.length * 0.62));
      html.push(`<div class="hl" id="h${k}"><div class="lead">${lead.map((l) => `<span>${esc(l)}</span>`).join("")}</div>` +
        `<div class="giant" style="font-size:${Math.round(size)}px">${[...word].map((c) => `<span>${esc(c)}</span>`).join("")}</div></div>`);
      js.push(`tl.set("#h${k}",{visibility:"visible",opacity:1},${f(Math.max(0, s - 0.25))});`,
        `tl.from("#h${k} .lead span",{y:20,opacity:0,duration:.18,stagger:.06,ease:"power2.out"},${f(Math.max(0, s - 0.25))});`,
        `tl.from("#h${k} .giant span",{yPercent:60,opacity:0,duration:.22,stagger:.025,ease:"back.out(2)"},${f(s)});`,
        `tl.to("#h${k}",{opacity:0,duration:.15},${f(e - 0.15)});tl.set("#h${k}",{visibility:"hidden"},${f(e)});`);
      sfx.push({ t: s, kind: "pop" });
    } else {
      html.push(`<div class="accent" id="h${k}">${esc(word)}</div>`);
      js.push(`tl.set("#h${k}",{visibility:"visible",opacity:1},${f(s)});`,
        `tl.from("#h${k}",{scale:.4,rotation:-6,opacity:0,duration:.25,ease:"back.out(2.5)"},${f(s)});`,
        `tl.to("#h${k}",{opacity:0,duration:.12},${f(e - 0.12)});tl.set("#h${k}",{visibility:"hidden"},${f(e)});`);
      sfx.push({ t: s, kind: "pop" });
    }
  });

  // Camera: a new framing on every cut, with a slow push-in during each shot.
  const starts = [0, ...cuts];
  starts.forEach((s, i) => {
    const a = ANGLES[i % ANGLES.length], d = (starts[i + 1] ?? len) - s;
    // With a second camera, odd shots show it at a wide framing; the cutout follows camera A only.
    // cam2: per-shot list of whether camera 2 covers it (null = one camera).
    const two = !!cam2?.[i] && i % 2 === 1;
    if (cam2) js.push(`tl.set("#v2",{opacity:${+two}},${f(s)});`);
    if (cutout) js.push(`tl.set("#fg",{opacity:${+!two}},${f(s)});`);
    js.push(`tl.fromTo("#cam,#fgcam",{scale:${a.scale},xPercent:${a.x},yPercent:${a.y}},{scale:${f(a.scale * 1.04)},duration:${f(d)},ease:"none",immediateRender:${i === 0}},${f(s)});`);
  });

  // B-roll: split (B-roll on top, speaker below) or full frame, entered with a colour flash.
  brolls.forEach((b, k) => {
    const { s, e } = b;
    const box = b.layout === "split" ? `top:0;height:50%` : `top:0;height:100%`;
    const tag = b.kind === "img"
      ? `<img id="b${k}" class="clip br" src="${b.src}" data-start="${f(s)}" data-duration="${f(e - s)}" data-track-index="${3 + k}" style="${box}">`
      : `<video id="b${k}" class="clip br" src="${b.src}" muted playsinline data-start="${f(s)}" data-duration="${f(e - s)}" data-track-index="${3 + k}" style="${box}"></video>`;
    html.push(tag);
    js.push(`tl.fromTo("#b${k}",{scale:1.15},{scale:1,duration:.45,ease:"power3.out",immediateRender:false},${f(s)});`);
    if (b.layout === "split") js.push(`tl.set("#stage,#fgstage",{top:"50%"},${f(s)});tl.set("#stage,#fgstage",{top:0},${f(e)});`);
    js.push(`tl.fromTo("#flash",{opacity:1,backgroundColor:"${FLASH[k % FLASH.length]}"},{opacity:0,duration:.2,ease:"power1.in",immediateRender:false},${f(s)});`);
    sfx.push({ t: Math.max(0, s - 0.15), kind: "whoosh" });
  });
  html.push(`<div id="flash"></div>`);

  const css = `
#stage,#fgstage{position:absolute;left:0;right:0;top:0;bottom:0;overflow:hidden}
#fgstage{z-index:3;pointer-events:none}
#cam,#fgcam{position:absolute;inset:0;transform-origin:50% 30%}
#cam video,#fgcam video{object-position:50% 30%}
#v2{opacity:0}
.br{position:absolute;left:0;width:100%;object-fit:cover;z-index:4}
#flash{position:absolute;inset:0;opacity:0;z-index:6;pointer-events:none}
.cap{position:absolute;left:0;right:0;top:${portrait ? "61%" : "78%"};padding:0 ${Math.round(w * 0.1)}px;text-align:center;visibility:hidden;z-index:5;
 font-size:${Math.round(min * 0.058)}px;font-weight:700;letter-spacing:-.02em;line-height:1.15;color:#fff;
 text-shadow:0 2px 4px rgba(0,0,0,.5),0 4px 20px rgba(0,0,0,.45)}
.cap span{display:inline-block}
.hl{position:absolute;left:${Math.round(w * 0.05)}px;right:${Math.round(w * 0.05)}px;top:${cutout ? (portrait ? "17%" : "14%") : portrait ? "8%" : "6%"};visibility:hidden;z-index:2;color:#fff;
 text-shadow:0 4px 30px rgba(0,0,0,.35)}
.hl .lead{display:flex;justify-content:space-between;font-size:${Math.round(min * 0.042)}px;font-weight:600;letter-spacing:-.01em;padding:0 2%}
.hl .lead span:last-child{color:${ACCENT}}
.giant{font-weight:900;letter-spacing:-.045em;line-height:.9;text-transform:uppercase;text-align:center;white-space:nowrap}
.giant span{display:inline-block}
.accent{position:absolute;left:${Math.round(w * 0.06)}px;top:${portrait ? "9%" : "8%"};visibility:hidden;z-index:2;transform-origin:0 50%;
 font-size:${Math.round(min * 0.11)}px;font-weight:900;letter-spacing:-.04em;color:${ACCENT};text-shadow:0 4px 24px rgba(0,0,0,.35)}`;

  return { css, html: html.join("\n"), js: js.join("\n"), sfx };
}
