import type { SVGProps } from "react";
import { T3_WORDMARK_PATH } from "./t3WordmarkPath";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="15.5309 37 94.3941 56.96" xmlns="http://www.w3.org/2000/svg">
      {/* VibeBoss: "VB" drawn to the original T3 mark's height and stroke weight. */}
      <path d={T3_WORDMARK_PATH} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
