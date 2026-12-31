import { useStableCallback } from "../../../hooks/useStableCallback";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MarketTargetKind } from "@t3tools/contracts/vibeboss";
import type {
  MarketAgentResult,
  MarketListResult,
  MarketSkill,
} from "@t3tools/contracts/vibebossMarket";
import { useGT } from "gt-react";
import { usePluginText } from "../plugins/usePlugins";
import { useEffect, useRef, useState } from "react";
import { toastManager } from "../../ui/toast";
import { kindsOf, mergeChanges, skillState, type Page } from "./community";
import { installRestriction } from "./installRestriction";
import { useCommunityApi } from "./useCommunityApi";

type Operation = "install" | "update" | "remove" | "undo";

function errorReason(error: unknown) {
  if (typeof error === "object" && error && "reason" in error) return error.reason;
  return error;
}

export function useCommunity(environmentId: EnvironmentId) {
  const gt = useGT();
  const text = usePluginText();
  const api = useCommunityApi(environmentId);
  const [data, setData] = useState<MarketListResult | null>(null);
  const [failure, setFailure] = useState<"offline" | "failed" | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, retry] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState<Record<string, Operation>>({});
  const [saved, setSaved] = useState<Record<string, readonly MarketAgentResult[]>>({});
  const [notice, setNotice] = useState<Record<string, string>>({});
  const revision = useRef(0);
  const enabled = api.canRead && api.supported === true;
  const load = useStableCallback(async (signal: AbortSignal, attempt: number) => {
    const started = revision.current;
    setLoading(true);
    setFailure(null);
    const fetchCatalog = async () => {
      if (!attempt) {
        const cached = await api.list({}, signal);
        if (signal.aborted) return;
        setData(cached);
      }
      const fresh = await api.list({ refresh: true }, signal);
      // A slow refresh must not replace the results of an installation.
      if (!signal.aborted && started === revision.current) setData(fresh);
    };
    return fetchCatalog()
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setFailure(errorReason(error) === "offline" ? "offline" : "failed");
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the environment cache first, then revalidate against the catalog server
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void load(controller.signal, attempt);
    return () => controller.abort();
  }, [enabled, attempt, load]);

  const failureMessage = (reason: unknown) => {
    const restriction = installRestriction(reason, "skill", gt);
    if (restriction) return restriction;
    switch (errorReason(reason)) {
      case "offline":
        return gt`Unable to connect to the community right now.`;
      case "bad_package":
        return gt`The skill package failed verification. Try again later.`;
      case "write_failed":
        return gt`Could not save the skill. Check folder permissions.`;
      case "not_found":
        return gt`This skill is no longer available.`;
      default:
        return gt`Something went wrong. Please try again.`;
    }
  };
  const run = async (
    skill: MarketSkill,
    operation: Operation,
    kinds: readonly MarketTargetKind[],
    at?: string,
  ) => {
    const { id } = skill;
    const [first, ...rest] = new Set(kinds);
    if (!first || busy[id] || !api.canWrite) return;
    const input = { id, kinds: [first, ...rest] as const };
    setBusy((current) => ({ ...current, [id]: operation }));
    const applyChange = async () => {
      const result =
        operation === "remove"
          ? await api.remove(input)
          : operation === "undo" && at
            ? await api.undo({ ...input, at })
            : await api.install(input);
      revision.current++;
      setData((current) => current && mergeChanges(current, id, result.results));
      api.refresh(result.results);
      const changed = result.results.filter((r) => r.changed && !r.failure);
      const failed = result.results.flatMap((r) =>
        r.failure ? [`${api.names([r.kind])} · ${failureMessage(r.failure)}`] : [],
      );
      const name = text(skill.name);
      if (changed.length) {
        const backups = changed.filter((r) => r.savedCount && r.backupPath);
        setSaved((current) => ({ ...current, [id]: backups }));
        const agents = api.names(kindsOf(changed));
        const message =
          operation === "remove"
            ? gt`Removed “${{ name }}” from ${{ agents }}.`
            : operation === "undo"
              ? gt`Restored “${{ name }}” for ${{ agents }}.`
              : operation === "update"
                ? gt`Updated for ${{ agents }}. Available in new threads.`
                : gt`Installed for ${{ agents }}. Available in new threads.`;
        setNotice((current) => ({ ...current, [id]: operation === "remove" ? "" : message }));
        const removedAt = operation === "undo" ? undefined : result.at;
        if (removedAt) {
          setPage((current) => (current && "id" in current && current.id === id ? null : current));
          toastManager.add({
            type: "success",
            title: message,
            actionProps: {
              children: gt`Undo`,
              onClick: () => void run(skill, "undo", kindsOf(changed), removedAt),
            },
          });
        } else if (operation === "undo" || !page || page.mode === "updates") {
          toastManager.add({ type: "success", title: message });
        } else {
          setPage((current) =>
            current && "id" in current && current.id === id ? { id, mode: "detail" } : current,
          );
        }
      }
      if (failed.length) toastManager.add({ type: "error", title: failed.join(" · ") });
    };
    return applyChange()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: `${api.names(input.kinds)} · ${failureMessage(error)}`,
        });
      })
      .finally(() => {
        setBusy((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
      });
  };
  return {
    api,
    text,
    data,
    failure,
    loading,
    retry: () => retry((n) => n + 1),
    page,
    setPage,
    busy,
    saved,
    notice,
    run,
    failureMessage,
    state: (skill: MarketSkill) => skillState(skill, data!, api.agents),
    offline: data?.offline === true || failure === "offline",
  };
}
export type Community = ReturnType<typeof useCommunity>;
