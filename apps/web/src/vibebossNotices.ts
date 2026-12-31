import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { managedUpdatesDenial } from "@t3tools/contracts/managedPolicy";
import type { VibeBossAccountView } from "@t3tools/contracts/vibebossMobileAccess";
import type { VibeBossNotice } from "@t3tools/contracts/vibebossNotices";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { getLocale, onLocaleChange } from "gt-react";

import { resolveDesktopUpdateButtonAction } from "./components/desktopUpdate.logic";
import { downloadLocalUpdate } from "./components/sidebar/SidebarUpdatePill";
import { stackedThreadToast, toastManager } from "./components/ui/toast";
import { useOnboardingStore } from "./components/vibeboss/VibeBossOnboardingStore";
import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { getDocumentActivity, subscribeDocumentActivity } from "./lib/documentActivity";
import { watchWindowIdle } from "./lib/waitForIdle";
import type { AppRouter } from "./router";
import { appAtomRegistry, subscribeAtomChanges } from "./rpc/atomRegistry";
import { desktopUpdateStateAtom } from "./state/desktopUpdate";
import { primaryServerConfigAtom } from "./state/server";
import {
  matchesNoticeAudience,
  nextNoticeCheck,
  noticeContent,
  noticeDay,
  noticePaths,
  type NoticeFeed,
} from "./vibebossNotices.logic";

export const VIBEBOSS_ACCOUNT_CHANGED = "vibeboss:account-changed";
const SHOWN_KEY = "vibeboss:shown-notices";
const ShownDates = Schema.Record(Schema.String, Schema.String);
const POLL_MS = 30 * 60_000;

const canUpdateAtom = Atom.make((get) => {
  const update = AsyncResult.getOrElse(get(desktopUpdateStateAtom), () => null);
  return (
    !!update?.enabled &&
    !!update.availableVersion &&
    update.status === "available" &&
    resolveDesktopUpdateButtonAction(update) === "download" &&
    managedUpdatesDenial(get(primaryServerConfigAtom)?.managedPolicy) === undefined
  );
});

function displayNotice(
  router: AppRouter,
  bridge: DesktopBridge,
  notice: VibeBossNotice,
  { copy, imageUrl }: NonNullable<ReturnType<typeof noticeContent>>,
  onClose: () => void,
) {
  const { action } = notice;
  const onClick = async () => {
    if (action?.type === "page") {
      await router.navigate({ to: noticePaths[action.page] });
    } else if (action?.type === "url") {
      void bridge.openExternal(action.url).catch(() => undefined);
    } else if (action?.type === "update" && appAtomRegistry.get(canUpdateAtom)) {
      void downloadLocalUpdate(bridge, { notifyDownloaded: true });
    }
    toastManager.close(id);
  };
  const id = toastManager.add({
    ...stackedThreadToast({
      ...(notice.size === "l" ? {} : { type: "info" }),
      title: copy.title,
      description: copy.body,
      ...(notice.size === "s" ? {} : { timeout: 0 }),
      ...(imageUrl ? { data: { image: imageUrl } } : {}),
      ...(action && copy.button ? { actionProps: { children: copy.button, onClick } } : {}),
    }),
    onClose,
  });
}

export function startVibeBossNotices(router: AppRouter) {
  const bridge = window.desktopBridge;
  const read = bridge?.getVibeBossNotices;
  if (!bridge || !read) return;

  let feed: NoticeFeed | undefined;
  let receivedAt = 0;
  let launchIds: Set<string> | undefined;
  let shown: Record<string, string> = readLocalStorageValue(SHOWN_KEY, {}, ShownDates);
  let images = new Map<string, "loading" | "ready" | "failed">();
  let active = false;
  let resolved = !!router.state.resolvedLocation;
  let revision = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let boundary: ReturnType<typeof setTimeout> | undefined;
  let idle = false;
  let stopIdle: (() => void) | undefined;

  function canShow() {
    const { visible, focused } = getDocumentActivity();
    const { firstRunDecided, open } = useOnboardingStore.getState();
    return resolved && visible && focused && firstRunDecided && !open;
  }

  function preload(url: string) {
    const current = images;
    current.set(url, "loading");
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    img.src = url;
    void img
      .decode()
      .then(
        () => {
          current.set(url, "ready");
        },
        () => {
          current.set(url, "failed");
        },
      )
      .then(() => {
        if (current === images) check();
      });
  }

  const next = async (batch: NoticeFeed, first: ReadonlySet<string>, run: number) => {
    const now = () => batch.serverTimeAt + Math.floor(performance.now() - receivedAt);
    const context = () => ({
      feed: batch,
      launchIds: first,
      now: now(),
      shown,
      idle,
      path: router.state.location.pathname,
      locale: getLocale(),
      canUpdate: appAtomRegistry.get(canUpdateAtom),
    });
    let account: VibeBossAccountView | undefined;
    let requested = false;
    let unsettled = false;
    for (const notice of batch.notices) {
      let content = noticeContent(notice, context());
      if (!content) continue;
      if (notice.audience !== "all" && !requested) {
        requested = true;
        account = (await bridge.mobileAccess?.({ action: "status" }).catch(() => undefined))
          ?.account;
        if (run !== revision || !canShow()) return;
        content = noticeContent(notice, context());
        if (!content) continue;
      }
      const match = matchesNoticeAudience(notice.audience, account);
      if (!match) {
        if (account && match === undefined) unsettled = true;
        continue;
      }
      const { imageUrl } = content;
      if (imageUrl) {
        const state = images.get(imageUrl);
        if (state === "failed") continue;
        if (!state) preload(imageUrl);
        if (state !== "ready") return;
      }
      active = true;
      displayNotice(router, bridge, notice, content, () => {
        active = false;
        check();
      });
      shown[notice.id] = noticeDay(now());
      writeLocalStorageValue(SHOWN_KEY, shown, {}, ShownDates);
      return;
    }
    if (unsettled) retry = setTimeout(check, 3000);
  };

  function check() {
    clearTimeout(retry);
    const run = ++revision;
    if (!feed || !launchIds || active || !canShow()) return;
    void next(feed, launchIds, run);
  }

  function schedule() {
    clearTimeout(boundary);
    if (!feed) return;
    const now = feed.serverTimeAt + Math.floor(performance.now() - receivedAt);
    const delay = nextNoticeCheck(feed.notices, now) - now;
    if (Number.isFinite(delay)) {
      boundary = setTimeout(
        () => {
          schedule();
          check();
        },
        Math.min(delay, POLL_MS),
      );
    }
  }

  const refresh = async () => {
    const result = await read().catch(() => undefined);
    if (result?.ok) {
      feed = result;
      receivedAt = performance.now();
      images = new Map();
      const ids = new Set(result.notices.map((n) => n.id));
      launchIds ??= ids;
      if (Object.keys(shown).some((id) => !ids.has(id))) {
        shown = Object.fromEntries(Object.entries(shown).filter(([id]) => ids.has(id)));
        writeLocalStorageValue(SHOWN_KEY, shown, {}, ShownDates);
      }
      const needsIdle = result.notices.some((n) => n.timing === "idle");
      if (needsIdle) {
        stopIdle ??= watchWindowIdle((value) => {
          idle = value;
          check();
        });
      } else {
        stopIdle?.();
        stopIdle = undefined;
        idle = false;
      }
      schedule();
    }
    check();
  };

  router.subscribe("onResolved", () => {
    resolved = true;
    check();
  });
  subscribeDocumentActivity(check);
  useOnboardingStore.subscribe((state, previous) => {
    if (state.open !== previous.open || state.firstRunDecided !== previous.firstRunDecided) check();
  });
  window.addEventListener(VIBEBOSS_ACCOUNT_CHANGED, check);
  subscribeAtomChanges(canUpdateAtom, check);
  onLocaleChange(check);
  void refresh();
  setInterval(refresh, POLL_MS);
}
