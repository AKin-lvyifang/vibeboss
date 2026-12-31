import { useLayoutEffect, useRef } from "react";

import { useTheme } from "~/hooks/useTheme";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { paintGlyph, readPigments, type PixelGlyphName } from "./pixelGlyphs";
import { scenery } from "./scenery";

/** Changes with the theme. A canvas keeps the colors it was painted in, so it notes which. */
function usePaletteKey(): string {
  const { theme, resolvedTheme } = useTheme();
  return `${theme}/${resolvedTheme}`;
}

/** A 10 by 10 icon in the theme's colors. */
export function PixelGlyph({
  name,
  className,
}: {
  readonly name: PixelGlyphName;
  readonly className?: string | undefined;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const palette = usePaletteKey();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints a canvas, which React cannot render, again when the theme changes
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (canvas === null) return;
    canvas.dataset.palette = palette;
    paintGlyph(canvas, name, readPigments(canvas));
  }, [name, palette]);
  return (
    <canvas
      ref={ref}
      aria-hidden
      width={10}
      height={10}
      className={cn("block shrink-0 [image-rendering:pixelated]", className)}
    />
  );
}

/** The lakeside picture. With `stamp` it is one of the three postage stamps. */
export function LakeScene({
  stamp,
  className,
}: {
  readonly stamp?: 0 | 1 | 2;
  readonly className?: string | undefined;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const palette = usePaletteKey();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints a canvas, which React cannot render, once per size and theme
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (canvas === null) return;
    canvas.dataset.palette = palette;
    const pigments = readPigments(canvas);
    const dark = palette.endsWith("/dark");
    if (stamp !== undefined) {
      scenery(canvas, { stamp, dark, pigments });
      return;
    }
    let painted = -1;
    const draw = () => {
      const width = Math.round((140 * canvas.clientWidth) / canvas.clientHeight);
      if (width === painted) return;
      painted = width;
      scenery(canvas, { dark, pigments });
    };
    draw();
    return observeResize(canvas, draw);
  }, [stamp, palette]);
  return (
    <canvas
      ref={ref}
      aria-hidden
      width={stamp === undefined ? 172 : 84}
      height={stamp === undefined ? 140 : 80}
      className={cn("block [image-rendering:pixelated]", className)}
    />
  );
}
