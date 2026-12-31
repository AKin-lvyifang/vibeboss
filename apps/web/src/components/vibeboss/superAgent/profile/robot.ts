import type { SuperAgentRobot } from "@t3tools/contracts/vibebossSuperAgent";

// The approved pixel robot: a 40 by 40 grid built from layers. The four models differ only in
// headgear and accent colors and share every action. Keep the drawing as is; it was signed off.

export type RobotKind = "boss" | "scout" | "dj" | "night";
export type RobotAction = "idle" | "think" | "send" | "ask" | "done" | "oops" | "sleep";
/** dy moves the body, e is the face, L and R are the hands, x is a prop. */
export interface RobotFrame {
  readonly dy?: number;
  readonly e?: string;
  readonly L?: string;
  readonly R?: string;
  readonly x?: string;
}
export type RobotGrid = string[][];

export const ROBOT_KINDS: Readonly<Record<SuperAgentRobot, RobotKind>> = {
  crown: "boss",
  antenna: "scout",
  headphones: "dj",
  nightcap: "night",
};

const PAL: Readonly<Record<string, string>> = {
  k: "#171a26",
  w: "#f4f6fb",
  l: "#d3d9e8",
  m: "#a3adc6",
  g: "#6f7a97",
  v: "#0b0e18",
  V: "#1c2338",
  b: "#4d8dff",
  B: "#8fbcff",
  d: "#1f4fd6",
  y: "#f6c453",
  Y: "#ffe39a",
  o: "#c98a1e",
  r: "#ff6b6b",
  p: "#ff9ecb",
  n: "#3fd0a0",
  N: "#9af0cf",
  c: "#2f4274",
  C: "#5570b3",
};
export function Bot(kind: RobotKind): (frame: RobotFrame) => RobotGrid {
  const G = (): RobotGrid => Array.from({ length: 40 }, () => Array<string>(40).fill(""));
  const R = (g: RobotGrid, x: number, y: number, w: number, h: number, c: string) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const row = g[j];
        if (row && i >= 0 && i < 40) row[i] = c;
      }
  };
  const P = (g: RobotGrid, x: number, y: number, s: string) =>
    s.split("\n").forEach((r, j) =>
      [...r].forEach((c, i) => {
        const row = g[y + j];
        if (c !== "." && row) row[x + i] = c;
      }),
    );
  /* Rounded block: outline, top-left highlight, bottom-right shade. */
  const blob = (
    g: RobotGrid,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    c: string,
    hi: string,
    sh: string,
  ) => {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const dx = Math.max(r - i - 0.5, i + 0.5 - (w - r), 0),
          dy = Math.max(r - j - 0.5, j + 0.5 - (h - r), 0),
          d = Math.hypot(dx, dy);
        if (d > r) continue;
        const e = (d > r - 1.05 && (dx || dy)) || i === 0 || j === 0 || i === w - 1 || j === h - 1;
        g[y + j]![x + i] = e
          ? "k"
          : j > h - 4 || i > w - 3
            ? sh
            : j < 3 && i > 2 && i < w - 5
              ? hi
              : c;
      }
  };
  const T =
    kind === "scout"
      ? { a: "n", A: "N" }
      : kind === "night"
        ? { a: "y", A: "Y" }
        : { a: "b", A: "B" };
  const top = (g: RobotGrid, y: number) => {
    if (kind === "boss")
      P(g, 15, y - 5, "k...kk...k\nyk.kyyk.ky\nyyykYYkyyy\nyYyyyyyyYy\noyyoyyoyyo\nkkkkkkkkkk");
    if (kind === "scout") {
      P(g, 18, y - 7, ".kkk.\nknNnk\nknnnk\n.kkk.\n..m..\n..m..");
    }
    if (kind === "night") {
      P(
        g,
        8,
        y - 3,
        "...kkkkkkkkkkkkkkkkkk...\n..kccccccccccccccccCck..\n.kccccccccccccccccccCck.\nkkkkkkkkkkkkkkkkkkkkkkkk",
      );
      P(g, 28, y - 6, ".kkk\nkwwk\nkwwk\n.kk.");
    }
    if (kind === "dj") {
      P(g, 9, y - 3, "....kkkkkkkkkkkkkk....\n..kkmmmmmmmmmmmmmmkk..\n.kmmkkkkkkkkkkkkkkmmk.");
    }
  };
  const eyes = (g: RobotGrid, x: number, y: number, e: string) => {
    const a = T.A,
      b = T.a;
    if (e === "smug")
      P(
        g,
        x,
        y,
        `${b}${b}${b}${b}${b}....${b}${b}${b}${b}${b}\n${a}${a}${a}${a}${a}....${a}${a}${a}${a}${a}\n.${b}${b}${b}......${b}${b}${b}.`,
      );
    if (e === "open")
      P(
        g,
        x,
        y - 1,
        `.${b}${b}${b}......${b}${b}${b}.\n${b}${a}${a}${a}${b}....${b}${a}${a}${a}${b}\n${b}${a}${a}${a}${b}....${b}${a}${a}${a}${b}\n.${b}${b}${b}......${b}${b}${b}.`,
      );
    if (e === "shut") P(g, x, y + 1, `${b}${b}${b}${b}${b}....${b}${b}${b}${b}${b}`);
    if (e === "happy")
      P(g, x, y - 1, `.${a}${a}${a}......${a}${a}${a}.\n${a}...${a}....${a}...${a}\n`);
    if (e === "look")
      P(
        g,
        x + 1,
        y - 1,
        `..${b}${b}${b}.....${b}${b}${b}\n..${b}${a}${b}.....${b}${a}${b}\n..${b}${b}${b}.....${b}${b}${b}`,
      );
    if (e === "oops")
      P(
        g,
        x,
        y - 1,
        `r...r....r...r\n.r.r......r.r.\n..r........r..\n.r.r......r.r.`.replace(/$/gm, ""),
      );
    if (e === "dots") P(g, x + 1, y, `${a}${a}..${b}${b}..${b}${b}\n${a}${a}..${b}${b}..${b}${b}`);
    if (e === "dots2") P(g, x + 1, y, `${b}${b}..${a}${a}..${b}${b}\n${b}${b}..${a}${a}..${b}${b}`);
    if (e === "dots3") P(g, x + 1, y, `${b}${b}..${b}${b}..${a}${a}\n${b}${b}..${b}${b}..${a}${a}`);
  };

  return function (f) {
    const g = G(),
      y = 9 + (f.dy || 0);
    /* Body */
    blob(g, 13, y + 18, 14, 9, 4, "w", "w", "l");
    R(g, 18, y + 21, 4, 2, T.a);
    g[y + 21]![18] = T.A;
    R(g, 17, y + 17, 6, 2, "g");
    R(g, 15, y + 27, 3, 2, "k");
    R(g, 22, y + 27, 3, 2, "k");
    /* Head */
    if (kind === "dj") {
      blob(g, 4, y + 6, 5, 8, 2, "b", "B", "d");
      blob(g, 31, y + 6, 5, 8, 2, "b", "B", "d");
    } else {
      blob(g, 5, y + 7, 4, 6, 2, T.a, T.A, "d");
      blob(g, 31, y + 7, 4, 6, 2, T.a, T.A, "d");
    }
    blob(g, 7, y, 26, 18, 8, "w", "w", "l");
    blob(g, 10, y + 5, 20, 9, 4, "v", "V", "v");
    R(g, 12, y + 6, 3, 1, "g");
    eyes(g, 13, y + 8, f.e || "smug");
    top(g, y);
    /* Hands */
    const h = (x: number, yy: number) => blob(g, x, yy, 5, 5, 2, "w", "w", "l");
    h(8, y + (f.L === "up" ? 14 : f.L === "chin" ? 14 : 21));
    h(27, y + (f.R === "up" ? 13 : f.R === "up2" ? 11 : 21) + 0);
    if (f.x === "card") {
      P(
        g,
        28,
        y + 15,
        "kkkkkkkkk\nkwwwwwwwk\nk" +
          T.a +
          "wgggggk\nkwwwwwwwk\nk" +
          T.a +
          "wggggwk\nkwwwwwwwk\nkkkkkkkkk",
      );
      h(26, y + 20);
    }
    if (f.x === "z1") P(g, 33, y - 4, "BBB\n.B.\nBBB");
    if (f.x === "z2") {
      P(g, 33, y - 2, "BBB\n.B.\nBBB");
      P(g, 36, y - 8, "BBBB\n..B.\n.B..\nBBBB");
    }
    if (f.x === "ask") P(g, 34, y - 5, ".yy.\ny..y\n..y.\n..y.\n....\n..y.");
    if (f.x === "bang") P(g, 35, y - 5, "rr\nrr\nrr\n..\nrr");
    if (f.x === "spark") {
      P(g, 2, y - 4, ".Y.\nYyY\n.Y.");
      P(g, 35, y - 1, ".Y.\nYyY\n.Y.");
    }
    if (f.x === "spark2") {
      P(g, 4, y - 1, "Y");
      P(g, 34, y - 5, ".Y.\nYyY\n.Y.");
      P(g, 1, y + 9, "Y");
    }
    return g;
  };
}
export const ACT: Readonly<
  Record<RobotAction, readonly [fps: number, frames: readonly RobotFrame[]]>
> = {
  idle: [
    8,
    [
      {},
      {},
      {},
      { dy: 1 },
      { dy: 1 },
      { dy: 1 },
      {},
      {},
      { e: "shut" },
      {},
      {},
      { dy: 1 },
      { dy: 1 },
      {},
    ],
  ],
  think: [
    6,
    [
      { e: "dots", L: "chin" },
      { e: "dots2", L: "chin" },
      { e: "dots3", L: "chin", dy: 1 },
      { e: "dots2", L: "chin", dy: 1 },
    ],
  ],
  send: [
    7,
    [
      { e: "open" },
      { e: "look", x: "card" },
      { e: "look", x: "card", dy: -1 },
      { e: "look", x: "card" },
      { e: "happy", x: "card" },
      { e: "happy", R: "up" },
    ],
  ],
  ask: [
    5,
    [
      { e: "open", R: "up", x: "ask" },
      { e: "open", R: "up2", x: "ask" },
      { e: "open", R: "up", x: "ask" },
      { e: "open", R: "up2", x: "ask", dy: -1 },
    ],
  ],
  done: [
    8,
    [
      { e: "happy", dy: 1 },
      { e: "happy", L: "up", R: "up", dy: -2, x: "spark" },
      { e: "happy", L: "up", R: "up", dy: -3, x: "spark2" },
      { e: "happy", L: "up", R: "up", dy: -1, x: "spark" },
      { e: "happy" },
      { e: "smug" },
    ],
  ],
  oops: [
    4,
    [
      { e: "oops", x: "bang" },
      { e: "oops", dy: 1 },
      { e: "oops", x: "bang", dy: 1 },
      { e: "oops" },
    ],
  ],
  sleep: [
    2,
    [
      { e: "shut", dy: 1 },
      { e: "shut", dy: 1, x: "z1" },
      { e: "shut", dy: 2, x: "z2" },
      { e: "shut", dy: 2, x: "z1" },
    ],
  ],
};
export function paint(cv: HTMLCanvasElement, g: RobotGrid) {
  const c = cv.getContext("2d");
  if (!c) return;
  c.clearRect(0, 0, 40, 40);
  g.forEach((r, j) =>
    r.forEach((k, i) => {
      if (k) {
        c.fillStyle = PAL[k]!;
        c.fillRect(i, j, 1, 1);
      }
    }),
  );
}
