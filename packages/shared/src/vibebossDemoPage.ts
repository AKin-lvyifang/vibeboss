import type { DemoNoteTarget } from "@t3tools/contracts/vibebossDemo";

import { vibebossDemo } from "./htmlRender/assets.generated.ts";
import {
  DEMO_LOCATE_METHOD,
  DEMO_LOCATED_METHOD,
  DEMO_PLACES_METHOD,
  DEMO_READY_METHOD,
  DEMO_TRACK_METHOD,
} from "./htmlRender/protocol.ts";

/** Asks for the script that tells the Demo panel what a note points at. */
export const VIBEBOSS_DEMO_PAGE_PARAM = "vibeboss-demo";
export const VIBEBOSS_DEMO_PAGE_SCRIPT = `<script>${vibebossDemo}</script>`;

/** A point in the page's own viewport, in CSS pixels. */
export interface DemoPagePoint {
  readonly x: number;
  readonly y: number;
}

export const demoLocateMessage = (id: string, { x, y }: DemoPagePoint) =>
  ({ jsonrpc: "2.0", method: DEMO_LOCATE_METHOD, params: { id, x, y } }) as const;

export const demoTrackMessage = (
  targets: ReadonlyArray<Pick<DemoNoteTarget, "selector" | "text" | "offset">>,
) =>
  ({
    jsonrpc: "2.0",
    method: DEMO_TRACK_METHOD,
    params: {
      targets: targets.map(({ selector, text, offset }) => ({ selector, text, offset })),
    },
  }) as const;

export type DemoPageMessage =
  | { readonly type: "ready" }
  /** `target` is unchecked: a page can post anything. */
  | { readonly type: "located"; readonly id: string; readonly target: unknown }
  /** One place per tracked target, null for one that is not in view. */
  | { readonly type: "places"; readonly places: ReadonlyArray<DemoPagePoint | null> };

const isPoint = (value: unknown): value is DemoPagePoint =>
  typeof value === "object" &&
  value !== null &&
  Number.isFinite((value as Record<string, unknown>).x) &&
  Number.isFinite((value as Record<string, unknown>).y);

export function readDemoPageMessage(data: unknown): DemoPageMessage | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0" || typeof params !== "object" || params === null) return undefined;
  if (method === DEMO_READY_METHOD) return { type: "ready" };
  const { id, target, places } = params as Record<string, unknown>;
  if (method === DEMO_LOCATED_METHOD) {
    return typeof id === "string" ? { type: "located", id, target } : undefined;
  }
  if (method !== DEMO_PLACES_METHOD || !Array.isArray(places)) return undefined;
  return { type: "places", places: places.map((place) => (isPoint(place) ? place : null)) };
}
