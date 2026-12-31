import { mix, rgb, type Pigments, type Rgb } from "./pixelGlyphs";

// The lakeside picture and the three stamps, moved as is from the approved design. The seed is
// fixed, so one size always paints the same picture.
export function scenery(
  cv: HTMLCanvasElement,
  { stamp = -1, dark, pigments }: { stamp?: number; dark: boolean; pigments: Pigments },
) {
  const { light, shadow, sky, ocean, gold, blue, green, red } = pigments;
  const night = dark,
    mini = stamp >= 0;
  let seed = 127;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const R = (n: number) => Math.floor(rand() * n);
  const W = mini ? 84 : Math.round((140 * cv.clientWidth) / cv.clientHeight),
    H = mini ? 80 : 140;
  if (!W || !Number.isFinite(W)) return;
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  const rect = (x: number, y: number, w: number, h: number, c: Rgb) => {
    ctx.fillStyle = rgb(c);
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  function disc(cx: number, cy: number, r: number, c: Rgb) {
    for (let dy = -r; dy <= r; dy++) {
      let n = Math.round(Math.sqrt(r * r - dy * dy));
      rect(cx - n, cy + dy, 2 * n + 1, 1, c);
    }
  }
  const shade = (c: Rgb, f: number) => (night ? mix(c, ocean, f) : c);
  const air = night ? mix(ocean, shadow, 0.29) : mix(blue, sky, 0.56);
  const haze = night ? mix(sky, ocean, 0.5) : mix(light, gold, 0.12);
  const horizon = mini ? 54 : 90;
  const sunX = Math.round(W * (mini ? 0.68 : 0.765)),
    sunY = mini ? 17 : 23;
  const warm = stamp === 2 ? mix(gold, light, 0.2) : haze;
  for (let y = 0; y <= horizon; y++)
    rect(0, y, W, 1, mix(air, warm, Math.min(1, y / (horizon * 0.86))));
  if (night)
    for (let i = 0; i < W * 0.47; i++) {
      let x = R(W),
        y = R(Math.round(horizon * 0.72));
      let s = mix(sky, light, rand());
      rect(x, y, 1, 1, s);
      if (i % 11 === 0) {
        rect(x - 1, y, 3, 1, s);
        rect(x, y - 1, 1, 3, s);
      }
    }
  const sun = night ? mix(gold, light, 0.75) : mix(gold, light, 0.56);
  disc(sunX, sunY, mini ? 8 : 13, mix(warm, air, 0.38));
  disc(sunX, sunY, mini ? 7 : 11, mix(sun, air, 0.35));
  disc(sunX, sunY, mini ? 6 : 9, sun);
  if (night) disc(sunX + 4, sunY - 3, mini ? 5 : 8, mix(air, haze, 0.24));
  function cloud(x: number, y: number, size: number) {
    let c = night ? mix(air, haze, 0.38) : light;
    let d = night ? mix(air, haze, 0.32) : mix(sky, light, 0.56);
    const p = (a: number, b: number, w: number, h: number, color: Rgb) =>
      rect(x + a * size, y + b * size, w * size, h * size, color);
    p(-6, -1, 38, 2, d);
    p(0, -2, 29, 3, c);
    p(3, -4, 20, 3, c);
    p(6, -6, 9, 3, c);
    p(8, -7, 4, 2, c);
    p(16, -5, 4, 3, c);
    p(21, -3, 5, 2, c);
    p(-4, 1, 15, 1, d);
    p(25, 1, 12, 1, c);
    p(1, 3, 7, 1, d);
  }
  cloud(-4, mini ? 13 : 18, mini ? 0.55 : 1.55);
  cloud(Math.round(W * 0.64), mini ? 24 : 38, mini ? 0.8 : 1.1);
  cloud(W - 15, mini ? 21 : 22, 0.85);
  if (!mini) {
    cloud(W * 0.18, 34, 0.68);
    cloud(-10, 47, 1.42);
    cloud(W * 0.84, 48, 1.12);
  }
  if (!night) {
    let birds = mix(ocean, sky, 0.24);
    for (const [x, y] of [
      [0.25, 12],
      [0.295, 9],
      [0.335, 14],
    ] as const) {
      const n = Math.round(W * x),
        m = mini ? y : y + 12;
      rect(n - 2, m, 2, 1, birds);
      rect(n, m + 1, 1, 1, birds);
      rect(n + 1, m, 2, 1, birds);
    }
  }
  const far = night ? mix(ocean, sky, 0.29) : mix(blue, sky, 0.72);
  const snow = shade(mix(light, sky, 0.12), 0.47);
  for (let x = 0; x < W; x++) {
    let h =
      Math.round(horizon * (0.61 + 0.102 * Math.cos((x / W) * 9.3) + 0.04 * Math.sin(x * 0.31))) +
      R(3);
    rect(x, h, 1, horizon - h, mix(far, sky, 0.2));
  }
  const summits: readonly (readonly [number, number, number])[] = mini
    ? [
        [0.1, 42, 37],
        [0.55, 36, 32],
        [0.36, 25, 32],
        [0.92, 36, 21],
      ]
    : [
        [0.02, 52, 43],
        [0.37, 57, 38],
        [0.65, 60, 55],
        [0.81, 43, 46],
        [0.92, 58, 27],
        [0.22, 38, 39],
        [0.085, 55, 26],
      ];
  for (const [where, y0, w] of summits) {
    let x0 = Math.floor(W * where);
    for (let x = -w; x <= w; x++) {
      let dist = Math.abs(x);
      let y =
        y0 +
        Math.round(
          ((horizon - y0) * dist) / w + Math.sin(dist * 0.52) + Math.sin(dist * 0.93) * 0.94,
        ) +
        R(2);
      let base = x > 0 ? mix(far, sky, 0.26) : mix(far, ocean, 0.13);
      if ((x < 0 && dist % 10 < 4) || (x > 0 && dist % 14 > 11)) base = mix(base, far, 0.64);
      rect(x0 + x, y, 1, horizon - y + 2, base);
      let len = Math.max(
        0,
        Math.round((horizon - y0) * 0.29 - dist * 0.5 + Math.sin(x * 0.86) * 2 + R(3)),
      );
      if (len) rect(x0 + x, y, 1, len, x < 0 ? mix(snow, far, 0.52) : snow);
      for (let k = 0; k < 2; k++) {
        let m = R(18) + 7;
        if (m + y < horizon) rect(x + x0, y + m, 1, R(4) + 1, mix(base, ocean, 0.11));
      }
    }
  }
  const distant = night ? mix(ocean, blue, 0.12) : mix(mix(green, sky, 0.66), blue, 0.27);
  const treeline = night ? mix(ocean, shadow, 0.25) : mix(ocean, green, 0.48);
  for (let x = 0; x < W; x++) {
    let wave = x / W,
      height =
        Math.round(horizon * (0.76 + 0.08 * Math.sin(wave * 5 + 0.4) + 0.04 * Math.sin(x * 0.16))) +
        R(3);
    rect(x, height, 1, horizon - height + 1, distant);
    let h =
      Math.round(horizon * (0.83 + 0.14 * Math.sin(Math.PI * wave) + 0.018 * Math.cos(x * 0.17))) -
      R(4);
    rect(x, h, 1, horizon - h + 1, mix(distant, treeline, 0.58));
    if (R(4) === 1) rect(x, h - 2, 1, 4, treeline);
  }
  const water = night ? mix(ocean, blue, 0.22) : mix(sky, blue, 0.34);
  const glint = night ? mix(gold, light, 0.52) : light;
  for (let y = horizon; y < H; y++) {
    let c = mix(water, night ? ocean : sky, Math.min(1, (y - horizon) / 27));
    rect(0, y, W, 1, c);
    for (let i = 0; i < 5; i++)
      rect(R(W), y, 2 + R(12), 1, mix(c, i % 2 ? light : treeline, i % 2 ? 0.28 : 0.12));
    if (R(5) !== 0) rect(sunX - 7 + R(8), y, 3 + R(11), 1, mix(c, glint, 0.75));
  }

  function pine(x: number, y: number, h: number, tone: Rgb) {
    const dark = mix(tone, ocean, 0.42),
      lit = mix(tone, sky, night ? 0.08 : 0.18);
    rect(x - 1, y - h + 5, 2, h - 4, dark);
    for (let k = 0; k < 4; k++) {
      let b = y - h + Math.round(h * (0.16 * k)),
        r = Math.round(h * (0.09 + 0.033 * k));
      for (let i = 0; i < r * 2; i++) {
        let w = Math.max(0, Math.floor(i * 0.5) - R(2));
        rect(x - w, b + i, w * 2 + 1, 1, tone);
        rect(x - w, b + i, Math.max(1, w - R(2)), 1, dark);
        if (i % 3 === 0) rect(x + w - 1, b + i, 2, 1, lit);
      }
    }
  }
  const wood = night ? mix(ocean, shadow, 0.34) : mix(green, ocean, 0.29),
    leaf = night ? mix(green, ocean, 0.6) : mix(green, gold, 0.31);
  for (let i = 0; i < (mini ? 13 : 23); i++) {
    const k = i % 2 === 0;
    let x = k ? R(Math.ceil(0.23 * W)) : W - R(Math.ceil(0.19 * W));
    pine(
      x,
      horizon + 2,
      Math.round((mini ? 4 : 8) + R(12) + Math.max(0, 0.1 - Math.min(x / W, 1 - x / W)) * 105),
      k ? wood : mix(treeline, distant, 0.38),
    );
  }
  rect(0, horizon + 1, W * 0.25, 1, wood);
  rect(W * 0.8, horizon + 1, W * 0.2, 1, wood);
  function house(x: number, y: number, s: number) {
    const block = (a: number, b: number, w: number, h: number, c: Rgb) =>
      rect(x + a * s, y + b * s, w * s, h * s, c);
    const wall = shade(mix(light, gold, 0.24), 0.32),
      roof = shade(mix(red, gold, 0.36), 0.18);
    block(10, -11, 2, 5, treeline);
    block(0, -6, 14, 7, wall);
    block(7, -6, 7, 7, mix(wall, gold, 0.39));
    for (let i = 0; i < 6; i++) block(3 - i, -11 + i, 8 + i * 2, 1, roof);
    for (let i = 0; i < 4; i++) block(3 - i, -9 + i, 1 + i * 2, 1, wall);
    block(3, -4, 2, 5, treeline);
    block(9, -4, 3, 3, night ? gold : water);
    block(-2, 1, 18, 1, treeline);
    block(10, -14, 2, 1, snow);
    block(11, -16, 3, 1, snow);
    block(14, -17, 2, 1, snow);
  }
  if (!mini || stamp === 1) house(W - (mini ? 40 : 32), horizon - 2, mini ? 1.4 : 1);
  if (stamp === 2 || !mini) {
    const x = stamp === 2 ? 37 : Math.floor(W * 0.22),
      y = horizon + (mini ? 10 : 9);
    rect(x, y - 9, 1, 9, treeline);
    rect(x - 6, y, 13, 1, treeline);
    rect(x - 4, y + 1, 9, 1, treeline);
    for (let i = 0; i < 7; i++) rect(x + 1, y - 8 + i, Math.floor(i * 0.66) + 1, 1, light);
  }
  const ground = night ? mix(green, ocean, 0.72) : mix(leaf, light, 0.25);
  for (let x = 0; x < W; x++) {
    const edge = Math.abs(x / W - 0.5);
    const y =
      Math.round((mini ? 73 : 116) - edge * edge * (mini ? 46 : 65) + Math.sin(x * 0.14)) + R(2);
    rect(x, y, 1, H - y, ground);
    rect(x, y - 1 - R(3), 1, 4, leaf);
    let foot = H - 4 - Math.round(edge * edge * 38) - R(3);
    rect(x, foot, 1, Math.max(1, H - foot), leaf);
    if (R(3) === 0) rect(x, foot - 2, 1, 3, leaf);
  }
  for (let i = 0; i < W; i++) {
    let x = R(W),
      y = H - 2 - R(mini ? 6 : 19);
    rect(x, y, 1 + R(4), 1, mix(ground, i % 3 ? wood : gold, 0.26));
  }
  for (const [x, h] of [
    [0, 52],
    [0.055, 38],
    [0.985, 49],
    [0.932, 29],
  ] as const) {
    pine(Math.round(x * W), mini ? 69 : 114, Math.round(h * (mini ? 0.58 : 1)), wood);
  }
  for (let i = 0; i < (mini ? 32 : 85); i++) {
    let x = R(W),
      y = H - R(mini ? 12 : 26);
    if (x > W * 0.29 && x < W * 0.71) continue;
    if (R(3)) rect(x, y, 1, 2 + R(4), wood);
    if (R(4) === 0) {
      let petal = night ? mix(gold, light, 0.54) : [light, red, gold][R(3)]!;
      rect(x - 1, y, 3, 1, petal);
      rect(x, y - 1, 1, 3, petal);
      rect(x, y, 1, 1, gold);
    } else rect(x + 1, y + 1, 2, 1, leaf);
  }
}
