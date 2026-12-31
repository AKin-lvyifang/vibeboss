import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";

const REASONS = ["service-write", "service-always"];

/** VibeBoss itself asks before a service plugin changes anything; agents' own requests differ. */
export const isServiceApproval = ({ requestKind, appName, reason }: ThreadPendingApproval) =>
  requestKind === "permission" && !!appName && REASONS.includes(reason ?? "");

/** "tool {json}" as rows. Whatever does not parse is shown as it came. */
export function serviceCall(detail: string): {
  tool: string;
  rows: ReadonlyArray<readonly [string, string]>;
  raw?: string;
} {
  const at = detail.search(/\s/);
  if (at < 0) return { tool: detail, rows: [] };
  const tool = detail.slice(0, at);
  const raw = detail.slice(at).trim();
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value))
      return {
        tool,
        rows: Object.entries(value).map(([key, item]) => [
          key,
          typeof item === "string" ? item : JSON.stringify(item, null, 2),
        ]),
      };
  } catch {
    // Shown raw below.
  }
  return raw ? { tool, rows: [], raw } : { tool, rows: [] };
}
