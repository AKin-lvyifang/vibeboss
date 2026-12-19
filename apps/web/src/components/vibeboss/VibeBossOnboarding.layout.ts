/**
 * Panel geometry for the quick-start comic, ported from the approved design. Each chapter page is
 * a 1000 × 530 grid; every panel is a quadrilateral given as top-left, top-right, bottom-right,
 * bottom-left corners.
 */
type Quad = readonly [number, number, number, number, number, number, number, number];

export const CHAPTER_COUNT = 8;
const GRID_WIDTH = 1000;
const GRID_HEIGHT = 530;

const CHAPTER_CUTS: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
  [600, 487, 358, 431, 296, 216],
  [450, 408, 373, 436, 221, 274],
  [453, 362, 406, 483, 298, 214],
  [408, 510, 349, 413, 197, 289],
  [539, 455, 386, 470, 299, 213],
  [370, 436, 464, 386, 207, 285],
  [556, 467, 402, 490, 292, 212],
  [450, 538, 428, 383, 193, 248],
];

function chapterPanels(chapter: number): ReadonlyArray<Quad> {
  const [x, y, a, b, h, t] = CHAPTER_CUTS[chapter]!;
  const p = (n: number) => h + ((t - h) * n) / 1000;
  const d = 11;
  const top: ReadonlyArray<Quad> =
    chapter === 2
      ? [
          [0, 0, 439, 0, 359, p(359), 0, h],
          [450, 0, 705, 0, 636, p(636), 370, p(370)],
          [716, 0, 1000, 0, 1000, t, 647, p(647)],
        ]
      : [
          [0, 0, x, 0, y, p(y), 0, h],
          [x + d, 0, 1000, 0, 1000, t, y + d, p(y + d)],
        ];
  return [
    ...top,
    [0, h + d, a, p(a) + d, b, 530, 0, 530],
    [a + d, p(a + d) + d, 1000, t + d, 1000, 530, b + d, 530],
  ];
}

/** Which drawing each panel shows. Chapter 2 has five panels. */
function panelArtId(chapter: number, index: number): number {
  return chapter === 2 ? [8, 9, 32, 10, 11][index]! : chapter * 4 + index;
}

export const panelArtUrl = (id: number) => `/onboarding/panel-${String(id).padStart(2, "0")}.webp`;

/** Covers on the "keep going" page between the basics and the advanced chapters. */
export const OFFER_ART_IDS = [17, 22, 25] as const;

// Sound-effect placement per panel: left %, top %, rotation, font size in cqw.
const SFX_PLACEMENT: ReadonlyArray<
  ReadonlyArray<readonly [number, number, number, number] | null>
> = [
  [[69, 13, 9, 2.38], [65, 11, -7, 2.36], [45, 32, -13, 2.14], null],
  [[59, 17, -8, 2.4], [67, 7, 5, 2.18], [49, 61, -4, 1.9], null],
  [[42, 10, 6, 2.2], [63, 53, -8, 1.85], [55, 48, 5, 1.99], null, [74, 14, -4, 2.18]],
  [[13, 14, -9, 2.35], [69, 10, -6, 2.35], [44, 17, -4, 2.03], null],
  [null, [68, 11, 6, 2.35], [43, 15, -5, 2.08], null],
  [[58, 12, 5, 2.25], [69, 14, -6, 2.24], null, null],
  [[64, 11, 4, 2.25], [71, 13, -5, 2.24], null, null],
  [null, [68, 14, -8, 2.35], null, [68, 12, 5, 2.22]],
];

// Framing per drawing: width %, horizontal center %, top offset %.
const SHOT: Record<number, readonly [number, number, number]> = {
  0: [106, 53, -20],
  1: [100, 50, 0],
  2: [90, 45, 9],
  3: [100, 50, 0],
  4: [102, 51, 0],
  5: [100, 50, 0],
  6: [90, 45, 2],
  7: [100, 50, 1],
  8: [93, 46.5, 2],
  9: [77, 55, 11],
  32: [86, 57, 8],
  10: [98, 49, 8],
  11: [94, 53, 7],
  12: [100, 50, -2],
  13: [105, 51, -6],
  14: [136, 50, 2],
  15: [101, 50, 6],
  16: [103, 50, 0],
  17: [100, 50, 0],
  18: [89, 44.5, 5],
  19: [102, 50, 9],
  20: [106, 51, -4],
  21: [105, 50, -7],
  22: [108, 54, 2],
  23: [101, 50, 5],
  24: [100, 50, 0],
  25: [100, 50, 0],
  26: [92, 46, 3],
  27: [100, 50, 6],
  28: [100, 50, -16],
  29: [100, 50, -6],
  30: [125, 54, 2],
  31: [93, 53.5, 5],
};

// Width / height of each source drawing, so the fade masks know where the picture ends.
const artAspect = (id: number) =>
  [1, 6, 9, 32].includes(id) ? 1.5 : id < 12 || id >= 28 ? 1.78 : 2;

const pct = (value: number, of: number) => `${(value / of) * 100}%`;

interface PanelStyle {
  readonly artId: number;
  readonly style: Record<string, string>;
  readonly outline: string;
  readonly viewBox: string;
  readonly sfx: { readonly style: Record<string, string> } | null;
}

/** CSS variables that place, clip and frame one panel, as the design computes them. */
export function panelStyle(chapter: number, index: number, panelCount: number): PanelStyle {
  const v = chapterPanels(chapter)[index]!;
  const upper = index < panelCount - 2;
  const X = [v[0], v[2], v[4], v[6]];
  const Y = [v[1], v[3], v[5], v[7]];
  const l = Math.min(...X);
  const t = Math.min(...Y);
  const w = Math.max(...X) - l;
  const h = Math.max(...Y) - t;
  const poly = X.map((x, j) => `${pct(x - l, w)} ${pct(Y[j]! - t, h)}`).join(",");
  const angle = (Math.atan((Y[1]! - Y[0]!) / (X[1]! - X[0]!)) * 180) / Math.PI;
  const artId = panelArtId(chapter, index);
  const [imageWidth, center, topOffset] = SHOT[artId] ?? [Math.max(100, (200 * h) / w), 50, 0];
  const blend = (direction: string, end: number) =>
    `linear-gradient(${direction},transparent 0%,#000 ${end}%)`;
  const masks: string[] = [];
  if (center - imageWidth / 2 > 1) masks.push(blend("to right", 7));
  if (center + imageWidth / 2 < 99) masks.push(blend("to left", 6));
  if (topOffset > 1) masks.push(blend("to bottom", 6));
  if ((imageWidth * w) / h / artAspect(artId) + topOffset < 99) masks.push(blend("to top", 9));
  const align =
    artId === 20
      ? "flex-end"
      : index === 0
        ? "flex-start"
        : index === 1 && chapter !== 2
          ? "flex-end"
          : "center";
  const cl = 17 + (X[3]! - l) + Math.max(-5, 0.46 * (X[0]! - X[3]!));
  const cr = 19 + (l + w - X[2]!) + Math.max(-3, 0.42 * (X[2]! - X[1]!));
  const cb = upper ? Math.abs(Y[2]! - Y[3]!) * (index === 0 ? 0.74 : 0.8) + 15 : 17;
  const placement = SFX_PLACEMENT[chapter]?.[index] ?? null;
  return {
    artId,
    style: {
      "--x": pct(l, GRID_WIDTH),
      "--y": pct(t, GRID_HEIGHT),
      "--w": pct(w, GRID_WIDTH),
      "--h": pct(h, GRID_HEIGHT),
      "--poly": `polygon(${poly})`,
      "--numX": pct(v[0] - l + (v[0] === 0 ? 1 : 6), w),
      "--numY": pct(v[1] - t + 1, h),
      "--tilt": `${angle}deg`,
      "--delay": `${index * 0.19 + 0.06}s`,
      "--cl": pct(cl, w),
      "--cr": pct(cr, w),
      "--cb": pct(cb, h),
      "--just": align,
      "--imgX": `${center}%`,
      "--imgW": `${imageWidth}%`,
      "--imgY": `${topOffset}%`,
      "--edge": masks.join(",") || "none",
    },
    outline: X.map((x, j) => `${x - l},${Y[j]! - t}`).join(" "),
    viewBox: `0 0 ${w} ${h}`,
    sfx:
      placement === null
        ? null
        : {
            style: {
              "--fx": `${placement[0]}%`,
              "--fy": `${placement[1]}%`,
              "--angle": `${placement[2]}deg`,
              "--fs": `${placement[3]}cqw`,
              "--fc": index === 0 ? "#fff5cd" : "#ffeb4b",
            },
          },
  };
}

/** Background sparkles: fixed positions, so the field looks the same every time. */
export const STAR_STYLES = Array.from({ length: 58 }, (_, i) => ({
  "--s": `${9 + ((i * 19) % 29)}px`,
  "--x": `${(i * 79.4) % 102}%`,
  "--y": `${(i * 17.9) % 109}%`,
  "--d": `${2.6 + (i % 11) * 0.43}s`,
  "--lag": `-${i * 1.41}s`,
  "--c": ["#fff9c9", "#fff", "#ffd969", "#f8fffd"][i % 4]!,
}));
