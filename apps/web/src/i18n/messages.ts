import { mSource, type M, type Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

// HUD and reminder callbacks outlive a render and resolve their copy when an event arrives.
let currentMessages: M = mSource;
export function setBackgroundMessages(messages: M) {
  currentMessages = messages;
}
export const m: M = (message, values) => currentMessages(message, values);
