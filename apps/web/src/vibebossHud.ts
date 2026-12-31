import { threadKey } from "@t3tools/client-runtime/state/entities";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VibeBossHudAction, VibeBossHudSnapshot } from "@t3tools/contracts/vibebossHud";
import type { MemoryProposal } from "@t3tools/contracts/vibebossMemoryProposal";
import { collectLimitAccounts, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import type { AnyRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { msg } from "gt-react";
import { resolveThreadLastVisitedAt } from "./components/Sidebar.logic";
import { providerClients } from "./components/settings/providerDriverMeta";
import { showsChange } from "./components/vibeboss/memoryProposal.logic";
import { subscribeLocalStorageKey } from "./hooks/useLocalStorage";
import { getClientSettings, subscribeClientSettings } from "./hooks/useSettings";
import { subscribeRenderedAppearance } from "./hooks/useTheme";
import { m } from "./i18n/messages";
import { environmentPresentations } from "./state/presentation";
import { environmentProjects } from "./state/projects";
import { serverEnvironment } from "./state/server";
import { getThemePreviewAppearance } from "./themePalette";
import { readEnvironmentScope } from "./state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "./state/threads";
import { vibeBossEnvironment } from "./state/vibeboss";
import { useUiStateStore } from "./uiStateStore";
import { HUD_PREVIEW_EVENT, HUD_STORAGE_KEYS, readHudAppearance } from "./vibebossAppearance";
import {
  buildHudSnapshot,
  hudDoneKey,
  hudLowUsage,
  hudMemoryItemKey,
  hudMemoryMark,
  hudMemoryRefresh,
  hudThreadKey,
  hudUsageKey,
  type HudThread,
  type HudUsageAccount,
} from "./vibebossHud.logic";
import { refreshMemoryDestinations } from "./vibebossMemoryDestinationRefresh";
import {
  loadMemoryProposalPreview,
  previewKey,
  useMemoryProposalPreviews,
} from "./vibebossMemoryProposalPreview";
import {
  memoryProposalKey,
  newestProposal,
  useMemoryProposalStore,
} from "./vibebossMemoryProposalStore";
import {
  openTodayTodo,
  refreshTodayLists,
  todayAttentionAtom,
  todayNoticeAtom,
} from "./vibebossTodayReminders";

const AVATAR_PIXELS = 88;
const USAGE_NOTICE_MS = 8_000;

/** Every thread with what the HUD needs; only asking and working threads open a detail stream. */
const hudThreadsAtom = Atom.make((get): ReadonlyArray<HudThread> => {
  const delegatedUnderParent = get(environmentThreadShells.delegatedUnderParentAtom);
  return get(environmentThreadShells.visibleThreadShellsAtom).flatMap((thread) => {
    if (thread.archivedAt !== null) return [];
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    const localVisitedAt = useUiStateStore.getState().threadLastVisitedAtById[threadKey(ref)];
    const visited = {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisitedAt),
    };
    const status = resolveThreadListRowStatus(visited);
    const ownsPendingRequest = thread.hasPendingApprovals || thread.hasPendingUserInput;
    const working = status === "working" || status === "preparing";
    const todo = working
      ? get(environmentThreadDetails.quietThreadAtom(ref))?.projection.plans.findLast(
          (plan) => plan.kind === "todo_list" && plan.status === "active",
        )
      : undefined;
    return [
      {
        thread,
        status,
        unseenCompletion: hasUnseenCompletion(visited),
        shownUnderParent: isShownUnderParent(ref, thread.lineage, delegatedUnderParent),
        ownsPendingRequest,
        pendingMemory: thread.pendingMemoryItemCount ?? 0,
        requests: ownsPendingRequest
          ? get(environmentThreadDetails.pendingRequestsAtom(ref))
          : null,
        steps:
          todo?.kind === "todo_list" && todo.steps.length > 0
            ? {
                done: todo.steps.filter((step) => step.status === "completed").length,
                total: todo.steps.length,
                current:
                  (
                    todo.steps.find((step) => step.status === "running") ??
                    todo.steps.find((step) => step.status === "pending")
                  )?.text ?? null,
              }
            : null,
      },
    ];
  });
}).pipe(Atom.withLabel("vibeboss-hud-threads"));

function usageAccounts(registry: AtomRegistry.AtomRegistry): ReadonlyArray<HudUsageAccount> {
  const now = Date.now();
  return collectLimitAccounts(
    registry.get(environmentPresentations.presentationsWithProvidersAtom),
  ).flatMap((account) =>
    account.limits.windows.length === 0
      ? []
      : [
          {
            key: account.key,
            driver: account.driver,
            name:
              account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver,
            plan: account.plan ?? account.email ?? "",
            windows: account.limits.windows.map((window) => ({
              label: window.label,
              remainingPercent: remainingPercent(window),
              resets: formatResetsIn(window, now, m) ?? "",
            })),
          },
        ],
  );
}

/** The chosen square of the mascot image as a small PNG, so the HUD window loads nothing itself. */
async function renderAvatar(image: string, crop: ReturnType<typeof readHudAppearance>["crop"]) {
  const element = new Image();
  element.src = image;
  await element.decode();
  const side = crop.size * element.naturalWidth;
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_PIXELS;
  canvas.height = AVATAR_PIXELS;
  canvas
    .getContext("2d")
    ?.drawImage(
      element,
      crop.centerX * element.naturalWidth - side / 2,
      crop.centerY * element.naturalHeight - side / 2,
      side,
      side,
      0,
      0,
      AVATAR_PIXELS,
      AVATAR_PIXELS,
    );
  return canvas.toDataURL("image/png");
}

/**
 * Feeds the macOS menu-bar HUD. The HUD window holds no app state: this renderer sends it a
 * finished snapshot whenever threads, usage or the HUD settings change, and runs its actions.
 */
export function startVibeBossHud(registry: AtomRegistry.AtomRegistry, router: AnyRouter): void {
  const bridge = window.desktopBridge;
  if (!bridge?.setVibeBossHud || bridge.getClientPlatform() !== "darwin") return;
  const setHud = bridge.setVibeBossHud;

  let avatar: string | null = null;
  let avatarSource = "";
  let lastSent = "";
  let queued = false;
  let previewId = 0;
  let previewRequested = false;
  let appearance = readHudAppearance();
  let appearanceChanged = false;
  // Dismissed with "Clear" for this session only; opening the thread is what marks it read.
  let dismissedDone: ReadonlySet<string> = new Set();
  // A low-quota warning shows on the closed bar briefly, then folds away; the panel keeps it.
  let quietUsage: ReadonlySet<string> = new Set();
  const shownUsage = new Set<string>();

  // Cards read per thread, so a thread never opened since launch can be answered here too.
  const memoryCards = new Map<string, ReadonlyArray<MemoryProposal>>();
  const memoryRead = new Map<string, string>();

  const readMemoryCards = (environmentId: EnvironmentId, threadId: ThreadId, mark: string) => {
    const key = hudThreadKey({ environmentId, id: threadId });
    memoryRead.set(key, mark);
    void executeAtomQuery(
      registry,
      vibeBossEnvironment.memoryProposalList({ environmentId, input: { threadId } }),
      { refresh: true, reportFailure: false },
    ).then((result) => {
      if (memoryRead.get(key) !== mark) return;
      if (result._tag !== "Success") {
        memoryRead.delete(key);
        return;
      }
      // The server's answer replaces what was read before, including answers given elsewhere.
      memoryCards.set(key, result.value);
      schedule();
    });
  };

  /** Each thread's cards with any newer answer a click in the app or here brought back. */
  const currentMemoryCards = () => {
    const watched = watchedThreadKey();
    const answered = useMemoryProposalStore.getState().answered;
    const cards = new Map<string, ReadonlyArray<MemoryProposal>>();
    for (const entry of registry.get(hudThreadsAtom)) {
      const { environmentId, id } = entry.thread;
      const key = hudThreadKey(entry.thread);
      const pending = entry.pendingMemory ?? 0;
      const plan = hudMemoryRefresh({
        pending,
        proposalId: entry.thread.pendingMemoryProposalId,
        cached: memoryCards.has(key),
        watched: key === watched,
        readAt: memoryRead.get(key),
      });
      if (plan === "drop") {
        memoryCards.delete(key);
        memoryRead.delete(key);
      } else if (plan === "read") {
        readMemoryCards(
          environmentId,
          id,
          hudMemoryMark(pending, entry.thread.pendingMemoryProposalId),
        );
      }
      const read = memoryCards.get(key);
      if (read === undefined) continue;
      cards.set(
        key,
        read.map(
          (card) =>
            newestProposal(
              card,
              answered[memoryProposalKey(environmentId, card.threadId, card.proposalId)],
            ) ?? card,
        ),
      );
    }
    return cards;
  };

  /** Before and after of each pending change to existing words, read through the shared preview. */
  const currentMemoryChanges = (cards: ReadonlyMap<string, ReadonlyArray<MemoryProposal>>) => {
    const previews = useMemoryProposalPreviews.getState().entries;
    const changes = new Map<string, { before: string; after: string }>();
    for (const entry of registry.get(hudThreadsAtom)) {
      const environmentId = entry.thread.environmentId;
      for (const card of cards.get(hudThreadKey(entry.thread)) ?? []) {
        for (const item of card.items) {
          if (item.state !== "pending" || !showsChange(item)) continue;
          const ref = {
            environmentId,
            threadId: card.threadId,
            proposalId: card.proposalId,
            itemId: item.itemId,
            revision: item.revision,
          };
          const state = previews[previewKey(ref)];
          if (state === undefined) void loadMemoryProposalPreview(registry, ref);
          if (state?.status === "ready") {
            changes.set(
              hudMemoryItemKey(environmentId, card, item.itemId, item.revision),
              state.data.changes,
            );
          }
        }
      }
    }
    return changes;
  };

  const onMemoryAction = async (
    action: Extract<
      VibeBossHudAction,
      { type: "memory-accept" | "memory-decline" | "memory-undo" | "memory-accept-all" }
    >,
  ) => {
    const entry = findThread(action);
    if (!entry) return;
    const environmentId = entry.thread.environmentId;
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
    )
      return;
    const threadId = entry.thread.id;
    const result =
      action.type === "memory-accept-all"
        ? await runAtomCommand(registry, vibeBossEnvironment.memoryProposalResolveAll, {
            environmentId,
            input: {
              threadId,
              proposalId: action.proposalId,
              expectedProposalRevision: action.expectedProposalRevision,
              clientRequestId: action.clientRequestId,
            },
          })
        : action.type === "memory-undo"
          ? await runAtomCommand(registry, vibeBossEnvironment.memoryProposalUndo, {
              environmentId,
              input: {
                threadId,
                proposalId: action.proposalId,
                itemId: action.itemId,
                expectedItemRevision: action.expectedItemRevision,
                clientRequestId: action.clientRequestId,
              },
            })
          : await runAtomCommand(registry, vibeBossEnvironment.memoryProposalResolve, {
              environmentId,
              input: {
                threadId,
                proposalId: action.proposalId,
                itemId: action.itemId,
                expectedItemRevision: action.expectedItemRevision,
                clientRequestId: action.clientRequestId,
                decision: action.type === "memory-accept" ? "accept" : "decline",
              },
            });
    if (result._tag === "Success") {
      useMemoryProposalStore.getState().recordAnswer(environmentId, result.value.proposal);
      refreshMemoryDestinations(registry, environmentId, result.value);
    }
    schedule();
  };

  const memoryScope = (
    destination: MemoryProposal["items"][number]["destination"],
    environmentId: EnvironmentId,
  ) => {
    if (destination.scope === "global") return m(msg`All projects`);
    const title =
      destination.projectId === undefined
        ? undefined
        : registry.get(
            environmentProjects.projectAtom(scopeProjectRef(environmentId, destination.projectId)),
          )?.title;
    return title ? m(msg`Only ${{ project: title }}`) : m(msg`This project only`);
  };

  const watchedThreadKey = () => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) return null;
    const { environmentId, threadId } = (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: string;
      threadId?: string;
    };
    return environmentId && threadId ? hudThreadKey({ environmentId, id: threadId }) : null;
  };

  // Rows the user just answered leave the panel at once; the next list read confirms them.
  let answeredTodos: ReadonlySet<string> = new Set();
  let todoWrites = 0;

  const todoList = () => {
    const view = registry.get(todayAttentionAtom);
    return view === null
      ? null
      : {
          environmentId: view.environmentId,
          items: view.attentionTodos.filter((todo) => !answeredTodos.has(todo.todoId)),
        };
  };

  const onTodoListRead = () => {
    if (todoWrites === 0 && answeredTodos.size > 0) answeredTodos = new Set();
    schedule();
  };

  const onTodoAction = async (
    action: Extract<
      VibeBossHudAction,
      { type: "todo-done" | "todo-done-all" | "todo-open" | "todo-snooze" }
    >,
  ) => {
    const view = registry.get(todayAttentionAtom);
    // Only the environment the list came from; a stale row from another one is ignored.
    if (view === null || view.environmentId !== action.environmentId) return;
    const environmentId: EnvironmentId = view.environmentId;
    if (action.type === "todo-open") {
      openTodayTodo(router, action.todoId);
      return;
    }
    const ids =
      action.type === "todo-done-all"
        ? (todoList()?.items.map((todo) => todo.todoId) ?? [])
        : [action.todoId];
    if (ids.length === 0) return;
    answeredTodos = new Set([...answeredTodos, ...ids]);
    todoWrites += 1;
    schedule();
    const result =
      action.type === "todo-snooze"
        ? await runAtomCommand(registry, vibeBossEnvironment.snoozeTodayTodo, {
            environmentId,
            input: { id: action.todoId, snooze: action.snooze },
          })
        : await runAtomCommand(registry, vibeBossEnvironment.setTodayDone, {
            environmentId,
            input: { ids, done: true },
          });
    todoWrites -= 1;
    if (result._tag === "Success") {
      refreshTodayLists(registry, environmentId);
      return;
    }
    answeredTodos = new Set([...answeredTodos].filter((id) => !ids.includes(id)));
    schedule();
  };

  const build = (): VibeBossHudSnapshot => {
    if (appearanceChanged) {
      appearance = readHudAppearance();
      appearanceChanged = false;
      refreshAvatar();
    }
    const cards = appearance.enabled
      ? currentMemoryCards()
      : new Map<string, ReadonlyArray<MemoryProposal>>();
    const usage = appearance.enabled ? usageAccounts(registry) : [];
    const snapshot = buildHudSnapshot({
      threads: appearance.enabled ? registry.get(hudThreadsAtom) : [],
      watchedThreadKey: watchedThreadKey(),
      dismissedDoneKeys: dismissedDone,
      usage,
      quietUsageKeys: quietUsage,
      todos: appearance.enabled ? todoList() : null,
      todoNotice: appearance.enabled ? registry.get(todayNoticeAtom) : null,
      memoryCards: cards,
      memoryChanges: appearance.enabled ? currentMemoryChanges(cards) : new Map(),
      memoryScope,
      appearance: {
        enabled: appearance.enabled,
        doNotDisturb: appearance.doNotDisturb,
        avatar,
        avatarShape: appearance.shape,
      },
      resolve: m,
    });
    // The countdown starts only once the closed bar actually shows the warning, not while a more
    // urgent state covers it.
    const low = hudLowUsage(usage, quietUsage);
    if (low && snapshot.collapsed?.tone === "warning") {
      const key = hudUsageKey(low.account, low.window.remainingPercent);
      if (!shownUsage.has(key)) {
        shownUsage.add(key);
        setTimeout(() => {
          quietUsage = new Set(quietUsage).add(key);
          schedule();
        }, USAGE_NOTICE_MS);
      }
    }
    return {
      ...snapshot,
      style: appearance.style,
      palette: appearance.palette,
      previewId: previewRequested && appearance.enabled ? previewId : undefined,
      corners: appearance.corners,
      motion:
        appearance.motion === "theme"
          ? getClientSettings().chatAppearance.motion
          : appearance.motion,
    };
  };

  const flush = () => {
    queued = false;
    const snapshot = build();
    previewRequested = false;
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSent) return;
    lastSent = serialized;
    void setHud(snapshot).catch(() => {
      lastSent = "";
    });
  };
  // Thread shells tick while agents stream; one snapshot per frame is plenty.
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(flush);
  };

  const refreshAvatar = () => {
    const { image, crop } = appearance;
    const source = JSON.stringify([image, crop]);
    if (source === avatarSource) return;
    avatarSource = source;
    void renderAvatar(image, crop)
      .then((next) => {
        if (avatarSource === source) avatar = next;
      })
      .catch(() => {
        if (avatarSource === source) avatar = null;
      })
      .finally(schedule);
  };

  const findThread = (action: Exclude<VibeBossHudAction, { type: "customize" }>) =>
    registry
      .get(hudThreadsAtom)
      .find(
        (entry) =>
          entry.thread.environmentId === action.environmentId &&
          entry.thread.id === action.threadId,
      );

  const refreshUsage = () => {
    for (const [environmentId, presentation] of registry.get(
      environmentPresentations.presentationsAtom,
    )) {
      if (presentation.connection.phase !== "connected" || presentation.serverConfig === null) {
        continue;
      }
      void refreshUsageLimits(
        environmentId,
        () =>
          runAtomCommand(
            registry,
            serverEnvironment.refreshProviders,
            { environmentId, input: {} },
            { reportFailure: false },
          ),
        true,
      ).finally(schedule);
    }
  };

  const onAction = (action: VibeBossHudAction) => {
    if (action.type === "customize") {
      void bridge.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/settings/appearance",
        hash: "appearance-vibeboss-hud",
        hashScrollIntoView: false,
        state: { settingsTargetHighlight: true },
      });
      return;
    }
    if (action.type === "clear-done") {
      dismissedDone = new Set(
        registry
          .get(hudThreadsAtom)
          .filter((entry) => entry.unseenCompletion)
          .map(hudDoneKey),
      );
      schedule();
      return;
    }
    if (action.type === "refresh-usage") {
      refreshUsage();
      return;
    }
    if (
      action.type === "todo-done" ||
      action.type === "todo-done-all" ||
      action.type === "todo-open" ||
      action.type === "todo-snooze"
    ) {
      void onTodoAction(action);
      return;
    }
    if (
      action.type === "memory-accept" ||
      action.type === "memory-decline" ||
      action.type === "memory-undo" ||
      action.type === "memory-accept-all"
    ) {
      void onMemoryAction(action);
      return;
    }
    const entry = findThread(action);
    if (!entry) return;
    const { environmentId, id: threadId } = entry.thread;
    if (action.type === "open" || action.type === "memory-open") {
      if (action.type === "memory-open") {
        const proposalId = action.proposalId ?? entry.thread.pendingMemoryProposalId;
        if (proposalId)
          useMemoryProposalStore.getState().reveal({ environmentId, threadId, proposalId });
      }
      void bridge.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
      return;
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (action.type === "approve" || action.type === "decline") {
      const approval = entry.requests?.approvals.find(
        (candidate) => candidate.requestId === action.requestId,
      );
      if (!approval) return;
      void runAtomCommand(registry, threadEnvironment.respondToApproval, {
        environmentId,
        input: {
          threadId,
          requestId: approval.requestId,
          decision: action.type === "approve" ? "accept" : "decline",
        },
      });
      return;
    }
    const userInput = entry.requests?.userInputs.find(
      (candidate) => candidate.requestId === action.requestId,
    );
    if (!userInput || action.questionId === undefined || action.value === undefined) return;
    const answers = buildPendingUserInputAnswers(userInput.questions, {
      [action.questionId]: { selectedOptionValues: [action.value] },
    });
    if (answers === null) return;
    void runAtomCommand(registry, threadEnvironment.respondToUserInput, {
      environmentId,
      input: { threadId, requestId: userInput.requestId, answers },
    });
  };

  registry.subscribe(hudThreadsAtom, schedule);
  registry.subscribe(todayAttentionAtom, onTodoListRead);
  registry.subscribe(todayNoticeAtom, schedule);
  useMemoryProposalStore.subscribe(schedule);
  useMemoryProposalPreviews.subscribe(schedule);
  registry.subscribe(environmentPresentations.presentationsWithProvidersAtom, schedule);
  useUiStateStore.subscribe(schedule);
  router.subscribe("onResolved", schedule);
  window.addEventListener("focus", schedule);
  window.addEventListener("blur", schedule);
  document.addEventListener("visibilitychange", schedule);
  // Resolving theme colors forces style calculation for copied themes. Never do that on
  // each streamed token, or before the renderer has finished applying the new palette.
  const refreshAppearance = () => {
    appearanceChanged = true;
    schedule();
  };
  // The color picker updates the preview in place, without a new theme ID or mode.
  const editor = new MutationObserver(refreshAppearance);
  subscribeRenderedAppearance(() => {
    editor.disconnect();
    if (getThemePreviewAppearance()) {
      editor.observe(document.documentElement, { attributeFilter: ["style"] });
    }
    refreshAppearance();
  });
  subscribeClientSettings(schedule);
  window.addEventListener(HUD_PREVIEW_EVENT, () => {
    previewId += 1;
    previewRequested = true;
    refreshAppearance();
  });
  for (const key of HUD_STORAGE_KEYS) {
    subscribeLocalStorageKey(key, refreshAppearance);
  }
  bridge.onVibeBossHudAction?.(onAction);
  refreshAvatar();
  schedule();
}
