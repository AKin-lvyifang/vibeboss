// Pixel icons and the palette the profile's pictures share. Moved as is from the approved design.

export type PixelGlyphName = "heart" | "trophy" | "chat" | "star" | "crown" | "flash";
export type Rgb = readonly number[];

const GLYPHS: Readonly<Record<PixelGlyphName, readonly string[]>> = {
  heart: [
    "..........",
    ".xx....xx.",
    "xrrx..xrrx",
    "xwrrxxrrrx",
    "xrprrrrrrx",
    ".xrrrrrrx.",
    "..xrrrrx..",
    "...xrrx...",
    "....xx....",
    "..........",
  ],
  trophy: [
    "..oooooo..",
    "ooYYYYyyoo",
    "oyoYyyyoyo",
    "o.oYyyyo.o",
    ".ooyyyooo.",
    "...oyyo...",
    "....oy....",
    "...oooo...",
    "..oyyyyo..",
    "..oooooo..",
  ],
  chat: [
    "..........",
    ".bbbbbbbb.",
    "bwWWWWWWWb",
    "bWCCCCCCWb",
    "bWWWWWWWWb",
    "bWCCCCWWWb",
    "bWWWWWWWWb",
    ".bbWWbbbb.",
    "..bWb.....",
    "..bb......",
  ],
  star: [
    "....oo....",
    "...oYYo...",
    "...oYYo...",
    "oooYYYYooo",
    "oYwwwyyyyo",
    ".oYyyyyyo.",
    "..oyyyyo..",
    ".oyyoyyyo.",
    ".oyoo.oyo.",
    "oo......oo",
  ],
  crown: [
    "..........",
    "....YY....",
    "Y...YY...Y",
    "YY.YYYY.YY",
    "YYYYwwYYYY",
    "YwwwYYYwwY",
    "YYYYYYYYYY",
    "..........",
    ".yyyyyyyy.",
    "..........",
  ],
  flash: [
    "....yy....",
    "....yy....",
    "...yYYy...",
    "..yYYYYy..",
    "yyYYwwYYyy",
    "yyYYwwYYyy",
    "..yYYYYy..",
    "...yYYy...",
    "....yy....",
    "....yy....",
  ],
};

export interface Pigments {
  readonly light: Rgb;
  readonly shadow: Rgb;
  readonly sky: Rgb;
  readonly ocean: Rgb;
  readonly gold: Rgb;
  readonly blue: Rgb;
  readonly green: Rgb;
  readonly red: Rgb;
}

const TOKENS = {
  light: "--color-white",
  shadow: "--color-zinc-900",
  sky: "--color-sky-200",
  ocean: "--color-sky-950",
  gold: "--warning",
  blue: "--info",
  green: "--success",
  // The approved night scene keeps the plain red; `--error` is lightened in dark themes.
  red: "--color-red-500",
} as const satisfies Record<keyof Pigments, string>;

export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return a.map((c, i) => Math.round(c + (b[i]! - c) * t));
}

export const rgb = (c: Rgb) => `rgb(${c.join(" ")})`;

let swatch: CanvasRenderingContext2D | null = null;

/** Reads the theme's colors where `element` sits, as the plain RGB the pictures blend. */
export function readPigments(element: Element): Pigments {
  swatch ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const context = swatch;
  const style = getComputedStyle(element);
  const token = (name: string): Rgb => {
    if (!context) return [0, 0, 0];
    context.fillStyle = style.getPropertyValue(name).trim();
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  return {
    light: token(TOKENS.light),
    shadow: token(TOKENS.shadow),
    sky: token(TOKENS.sky),
    ocean: token(TOKENS.ocean),
    gold: token(TOKENS.gold),
    blue: token(TOKENS.blue),
    green: token(TOKENS.green),
    red: token(TOKENS.red),
  };
}

export function paintGlyph(canvas: HTMLCanvasElement, name: PixelGlyphName, pigments: Pigments) {
  const { light, shadow, sky, ocean, gold, blue, red } = pigments;
  const inks: Readonly<Record<string, Rgb>> = {
    x: mix(red, shadow, 0.38),
    r: red,
    p: mix(red, light, 0.54),
    w: light,
    o: mix(gold, shadow, 0.33),
    y: gold,
    Y: mix(gold, light, 0.55),
    b: mix(blue, ocean, 0.32),
    C: blue,
    W: mix(sky, light, 0.48),
  };
  canvas.width = canvas.height = 10;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  GLYPHS[name].forEach((row, y) =>
    [...row].forEach((k, x) => {
      const ink = inks[k];
      if (ink) {
        ctx.fillStyle = rgb(ink);
        ctx.fillRect(x, y, 1, 1);
      }
    }),
  );
}
