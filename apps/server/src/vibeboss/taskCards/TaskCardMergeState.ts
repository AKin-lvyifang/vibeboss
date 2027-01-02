import type { TaskCardPullRequest } from "@t3tools/contracts/vibebossTaskCards";
import * as Struct from "effect/Struct";
import { threadPullRequestKeysEqual as same } from "../../sourceControl/threadPullRequests.ts";
import type { Request } from "./TaskCardMerge.ts";
import type { State } from "./TaskCardModel.ts";

export type MergeRequest = Request & {
  pins: readonly { number: number; headSha: string; baseBranch: string }[];
  planVersion: number;
  id: string;
  state: "asking" | "waiting" | "sent" | "failed";
  approved: boolean;
  // A PR can be waiting solely for the previous submission, with no CI configured.
  expectsChecks?: boolean;
};

export const pending = (q: MergeRequest) => q.state === "waiting" || q.state === "sent";
export const question = (c: State) =>
  c.meta?.merges?.find((q) => !pending(q) && q.id === c.ask?.id);
export const includesPr = (q: MergeRequest, p: TaskCardPullRequest) =>
  q.pins.some((pin) => same({ ...q, number: pin.number }, p));
export const notDelivered = "合并请求没有送到，请重新发起";
type Change =
  | { kind: "put"; request: MergeRequest; reason?: string }
  | { kind: "stop"; request: MergeRequest; reason: string }
  | { kind: "reset" };

// Keep the host snapshot independent of the queue. Only a fresh observation of
// the top PR can resolve a submission, even when it matches the last snapshot.
export function transition(
  card: State,
  fresh: readonly TaskCardPullRequest[],
  at: string,
  change?: Change,
): State {
  const prior = card.meta?.merges ?? [];
  if (!prior.length && !change) return card;
  const owner = question(card);
  let c = card;
  // Whoever resets has taken the merge off the host first, and nothing reads it again after.
  if (change?.kind === "reset" && c.pullRequests.some((p) => p.state === "merging"))
    c = {
      ...c,
      pullRequests: c.pullRequests.map((p) =>
        p.state === "merging" ? { ...p, state: "open" } : p,
      ),
    };
  function stop(q: MergeRequest, detail: string) {
    const reason = "#" + q.number + " " + detail;
    c = {
      ...c,
      reason,
      unread: true,
      meta: { ...c.meta, wake: { kind: "merge", eventId: String(c.revision), text: reason } },
    };
    return false;
  }
  const merges = prior.filter((q) => {
    if (change?.kind === "reset" || c.stage === "dropped") return false;
    if (change?.kind === "stop" && change.request.id === q.id) return stop(q, change.reason);
    if (change?.kind === "put" && same(q, change.request)) return false;
    if (!pending(q) && q !== owner) return false;
    if (
      q.state === "waiting" &&
      (!c.qa || (c.stage !== "active" && c.waiting?.reason !== "paused"))
    )
      return false;
    const top = fresh.find((p) => same(q, p));
    if (top?.state === "merged" || top?.state === "closed") return false;
    if (q.state === "sent") return !top || top.state === "merging" || stop(q, notDelivered);
    if (q.state === "failed") return true;
    for (const p of q.state === "asking" ? c.pullRequests : fresh) {
      if (!includesPr(q, p)) continue;
      if (p.state === "merged" || p.state === "closed") return false;
      if (p.checks?.state === "failed") return stop(q, "检查没过，已停止等待，修好后重新发起合并");
      const pin = q.pins.find((h) => h.number === p.number)!;
      if (pin.headSha !== p.headSha || pin.baseBranch !== p.baseBranch)
        return stop(q, "提交或目标分支已更新，请重新验收并确认。");
      if (p.state === "conflict" || p.state === "resolving" || p.state === "draft")
        return stop(q, "请先处理冲突、检查失败或草稿。");
    }
    return true;
  });
  if (owner && !merges.includes(owner)) {
    c = { ...(c === card ? Struct.omit(c, ["reason"]) : c), ask: null };
  }
  if (change?.kind === "put") {
    const q = change.request;
    merges.push(q);
    if (!c.ask) {
      c = Struct.omit(c, ["reason"]);
      if (!pending(q)) {
        const failed = q.state === "failed";
        c = {
          ...c,
          unread: true,
          ...(change.reason ? { reason: change.reason } : {}),
          ask: {
            id: q.id,
            gate: failed ? "error" : "merge",
            question: null,
            askedAt: at,
            ...(failed ? { cause: { kind: "mergeFailed" as const } } : {}),
            options: [
              { id: failed ? "retry" : "merge", role: "primary" },
              { id: failed ? "stop" : "hold", role: "secondary" },
            ],
          },
        };
      }
    }
  } else if (merges.length === prior.length) return c;
  return {
    ...c,
    meta: merges.length ? { ...c.meta, merges } : Struct.omit(c.meta ?? {}, ["merges"]),
  };
}
