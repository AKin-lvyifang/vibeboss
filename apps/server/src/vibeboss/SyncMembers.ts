import type * as Effect from "effect/Effect";

// delegate_task identifies a roster member by the documented "@name：" title prefix.
export const rosterCheck = new Map<string, (name: string) => Effect.Effect<boolean>>();
export function namedMember(title: string | undefined) {
  return title?.trim().match(/^@([^：:\s]+)(?=[：:\s]|$)/u)?.[1];
}
