import type { ThemeCardPreviewColors } from "./ThemePreviewCircles";

// Small illustrations for the two clickable swatches, drawn in each mode's own colors.
export function VibeBossThemeMotif({ id, colors }: { id: string; colors: ThemeCardPreviewColors }) {
  const { accent, canvas, messageSurface } = colors;
  return (
    <svg
      aria-hidden
      viewBox="0 0 56 56"
      className="absolute inset-0 size-full"
      fill="none"
      stroke={accent}
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <circle cx="28" cy="28" r="28" fill={canvas} stroke="none" />
      {id === "vb-sketchbook" ? (
        <>
          <path d="M7 17h42M4 26h46M7 35h42M11 44h36M15 5v46" opacity=".17" strokeWidth="1" />
          <path d="m9 24 37-12-13 30-7-11-7 6 1-9Z" fill={messageSurface} />
          <path d="m9 24 12 4 25-16-20 19 7 11M20 28l-1 9 7-6" />
          <path d="M6 38q3 10 14 4M10 10l2 5m-4-1 6-2m24 23 3 6m-5-2 7-3" />
        </>
      ) : id === "vb-mecha" ? (
        <>
          <path d="M3 19h50M3 37h50M18 0v56M38 0v56M28 0v56" opacity=".17" strokeWidth="1" />
          <path d="m12 18 10-8h12l10 8v17L34 46H22L12 35Z" fill={messageSurface} />
          <path d="m9 12 19 14 19-14-6 13-13 6-13-6Z" fill={accent} />
          <path d="m19 32 9 4 9-4-4 9H23Z" fill={canvas} />
          <path d="M26 14h4l-2 5Z" fill="var(--warning)" stroke="var(--warning)" />
        </>
      ) : (
        <>
          <path
            d="M5 8h46M5 48h46"
            strokeWidth="4"
            strokeDasharray="5 4"
            opacity=".5"
            strokeLinecap="butt"
          />
          <path d="m12 17 16-6 16 6-2 16q-5 8-14 12-10-4-14-12Z" fill={messageSurface} />
          <path d="m36 10-14 19h7l-9 16 17-21h-7Z" fill={accent} />
          <path d="m13 23 8-4m-6 9 3-2m20 6 9-3M4 37l4-3" />
        </>
      )}
    </svg>
  );
}
