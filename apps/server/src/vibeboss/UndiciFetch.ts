import type * as Undici from "undici";
import { loadUndici } from "../outboundHttp.ts";

/** An explicit dispatcher must be consumed by the fetch from the same Undici installation. */
export function fetchWithDispatcher(dispatcher: Undici.Dispatcher): typeof globalThis.fetch {
  const undici = loadUndici();
  return ((input, init) =>
    undici.fetch(
      input as Undici.RequestInfo,
      {
        ...init,
        dispatcher,
      } as Undici.RequestInit,
    )) as typeof globalThis.fetch;
}
