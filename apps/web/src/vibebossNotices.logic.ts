import type { VibeBossAccountView } from "@t3tools/contracts/vibebossMobileAccess";
import type { VibeBossNotice, VibeBossNoticesResult } from "@t3tools/contracts/vibebossNotices";
import { compareSemverVersions } from "@t3tools/shared/semver";

export type NoticeFeed = Extract<VibeBossNoticesResult, { ok: true }>;

export const noticePaths = {
  capabilities: "/settings/capabilities",
  agents: "/agents",
  usage: "/usage",
  mobile: "/settings/access",
} as const;

const BEIJING_OFFSET = 8 * 60 * 60_000;
const DAY = 24 * 60 * 60_000;

export function noticeDay(now: number) {
  return new Date(now + BEIJING_OFFSET).toISOString().slice(0, 10);
}

export function nextNoticeCheck(notices: NoticeFeed["notices"], now: number) {
  let next = Number.POSITIVE_INFINITY;
  for (const notice of notices) {
    if (notice.startsAt > now) next = Math.min(next, notice.startsAt);
    if (notice.endsAt > now) next = Math.min(next, notice.endsAt);
    if (notice.repeat === "daily" && notice.endsAt > now) {
      next = Math.min(next, now + DAY - ((now + BEIJING_OFFSET) % DAY));
    }
  }
  return next;
}

export function matchesNoticeAudience(
  audience: VibeBossNotice["audience"],
  account: VibeBossAccountView | undefined,
): boolean | undefined {
  if (audience === "all") return true;
  if (
    !account ||
    account.refreshing ||
    account.problem ||
    account.state === "pending" ||
    account.state === "unknown"
  ) {
    return undefined;
  }
  if (audience === "signed-in") return account.state !== "signed-out";
  if (audience === "active") return account.state === "active" || account.state === "expiring";
  return audience === account.state;
}

interface NoticeContext {
  readonly now: number;
  readonly feed: NoticeFeed;
  readonly launchIds: ReadonlySet<string>;
  readonly shown: Readonly<Record<string, string>>;
  readonly path: string;
  readonly locale: string;
  readonly idle: boolean;
  readonly canUpdate: boolean;
}

export function noticeContent(notice: VibeBossNotice, context: NoticeContext) {
  const { now, feed, shown } = context;
  if (now < notice.startsAt || now >= notice.endsAt) return;
  if (notice.platform !== "all" && notice.platform !== feed.platform) return;
  if (notice.version) {
    const lower = compareSemverVersions(feed.version, notice.version.value) < 0;
    if (lower !== (notice.version.op === "lt")) return;
  }
  if (shown[notice.id] && (notice.repeat === "once" || shown[notice.id] === noticeDay(now))) return;
  if (notice.timing === "launch" && !context.launchIds.has(notice.id)) return;
  if (notice.timing === "idle" && !context.idle) return;
  if (notice.timing === "page" && (!notice.page || noticePaths[notice.page] !== context.path))
    return;
  if (notice.action?.type === "update" && !context.canUpdate) return;
  const chinese = context.locale === "zh";
  const copy = chinese ? notice.zh : notice.en;
  if (!copy) return;
  const imageUrl = chinese ? notice.imageUrl : (notice.imageEnUrl ?? notice.imageUrl);
  if (notice.size === "l" && !imageUrl) return;
  return { copy, imageUrl };
}
