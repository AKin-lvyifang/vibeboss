/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { MarketTargetKind } from "@t3tools/contracts/vibeboss";
import type { MarketListResult, MarketSkill } from "@t3tools/contracts/vibebossMarket";
import { marketTargetNames as AGENT_LABEL } from "@t3tools/shared/VibeBossMarketTargets";
import { T, useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { installRestriction } from "./community/installRestriction";
import { Success, TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import { useOnboardingProviders } from "./VibeBossOnboardingAgents";
import {
  updateOnboardingDrafts,
  useOnboardingStore,
  type OnboardingSkillGroupKey,
} from "./VibeBossOnboardingStore";

const QUIET = { reportFailure: false, reportDefect: false } as const;
const KIND_BY_DRIVER: Readonly<Record<string, MarketTargetKind>> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "agy",
};

type GroupKey = OnboardingSkillGroupKey;
const GROUPS: ReadonlyArray<GroupKey> = ["fdesign", "video", "doc", "lark"];

const inGroup = (group: GroupKey, item: MarketSkill) => {
  if (group !== "lark" && item.label !== "official") return false;
  switch (group) {
    case "fdesign":
      return item.id === "Fdesign";
    case "video":
      return item.id.startsWith("video-");
    case "doc":
      return item.id === "human-doc-writing";
    case "lark":
      return item.via === "lark-cli";
  }
};

const settled = (state: string) => state === "installed" || state === "own";

/** Chapter 4: community skills, installed into every agent that can load them. */
export function SkillsPage(props: ActionPageProps) {
  const gt = useGT();
  const { environmentId } = props;
  const { providers } = useOnboardingProviders(environmentId);
  const supported = useAtomValue(serverEnvironment.configValueAtom(environmentId), (config) =>
    config === null ? null : config?.environment.capabilities.vibebossSkillMarket === true,
  );
  const cwd = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.cwd,
  );
  const canInstall = useAtomValue(vibeBossEnvironment.market.install.permissionAtom(environmentId));
  const canRead = useAtomValue(vibeBossEnvironment.market.list.permissionAtom(environmentId));
  const install = useAtomCommand(vibeBossEnvironment.market.install, QUIET);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, QUIET);
  const [market, setMarket] = useState<MarketListResult | null>(null);
  const [attempt, retry] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- show the local catalog first, then reconcile with the serving environment
  useEffect(() => {
    if (!supported || !canRead) return;
    const controller = new AbortController();
    const load = async () => {
      for (const input of attempt === 0 ? [{}, { refresh: true }] : [{ refresh: true }]) {
        const reply = await runAtomCommand(
          appAtomRegistry,
          vibeBossEnvironment.market.list,
          { environmentId, input },
          { ...QUIET, signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (reply._tag !== "Success") {
          setUnavailable(true);
          return;
        }
        setMarket(reply.value);
        setUnavailable(reply.value.offline);
      }
    };
    void load();
    return () => controller.abort();
  }, [environmentId, supported, canRead, attempt]);
  const { busy, run } = useBusy();
  const storedPicked = useOnboardingStore((state) => state.drafts.skillsPicked);
  const picked: ReadonlySet<GroupKey> = new Set(storedPicked ?? GROUPS);
  const [error, setError] = useState<string | null>(null);

  const kinds = [
    ...new Set(
      providers
        .filter((provider) => provider.enabled && provider.installed)
        .map((provider) => KIND_BY_DRIVER[provider.driver])
        .filter((kind): kind is MarketTargetKind => kind !== undefined),
    ),
  ];
  const items = (group: GroupKey) =>
    market?.index.skills.filter((item) => inGroup(group, item)) ?? [];
  const stateOf = (item: MarketSkill, kind: MarketTargetKind) =>
    market?.installs[item.id]?.find((entry) => entry.kind === kind)?.state;
  // Per agent: what this group still needs there. A same-named skill of the user's own counts as done.
  const missingIn = (group: GroupKey, kind: MarketTargetKind) =>
    items(group)
      .filter((item) => !settled(stateOf(item, kind) ?? ""))
      .map((item) => item.id);
  const done = (group: GroupKey) =>
    market !== null &&
    kinds.length > 0 &&
    items(group).length > 0 &&
    kinds.every((kind) => missingIn(group, kind).length === 0);
  const statusFor = (group: GroupKey, kind: MarketTargetKind) => {
    const states = items(group).map((item) => stateOf(item, kind));
    const own = states.includes("own");
    const status = states.includes("outdated")
      ? gt`Outdated`
      : states.includes("missing")
        ? gt`Not installed`
        : gt`Installed`;
    return (
      <span key={kind}>
        {AGENT_LABEL[kind]} · {status}
        {own ? (
          <>
            {" "}
            · <T>You already have a skill with this name; it is kept.</T>
          </>
        ) : null}
      </span>
    );
  };
  const larkMissing = market?.larkCli === false;
  const lark = items("lark")[0];
  const blocked = (group: GroupKey) =>
    !items(group).length || (group === "lark" && market?.larkCli !== true);
  const chosen = GROUPS.filter((group) => picked.has(group) && !done(group) && !blocked(group));

  const titles: Record<GroupKey, string> = {
    fdesign: gt`Fdesign series`,
    video: gt`Video series`,
    doc: "human-doc-writing",
    lark: gt`Feishu skill pack (${{ count: lark?.via === "lark-cli" ? lark.members.length : 11 }} skills)`,
  };
  const descriptions: Record<GroupKey, string> = {
    fdesign: gt`Our own interface design skills: finding a style, clickable prototypes, building the real interface, and reviewing it.`,
    video: gt`Our own video skills: scripts, animated and edited videos, captions, translation, and breaking down videos you like.`,
    doc: gt`Writes and edits Chinese articles, documents, PRDs and reviews, drops the AI tone, and learns your style from feedback.`,
    lark: lark?.summary.zh ?? "",
  };

  const installChosen = () =>
    void run(
      gt`Installing skills…`,
      async () => {
        setError(null);
        const failed: string[] = [];
        const changed = new Set<MarketTargetKind>();
        const queue = chosen.flatMap((group) => items(group));
        const explain = (reason: unknown) =>
          reason === "offline"
            ? gt`The Developer Community is offline.`
            : reason === "bad_package"
              ? gt`The downloaded file did not pass verification.`
              : reason === "not_found"
                ? gt`This skill is unavailable.`
                : reason === "write_failed"
                  ? gt`Could not write the skill files.`
                  : gt`The skills did not install. Try again.`;
        const batch = async (item: MarketSkill) => {
          const targets = kinds.filter((kind) => !settled(stateOf(item, kind) ?? ""));
          const [first, ...rest] = targets;
          if (!first) return;
          const result = await install({
            environmentId,
            input: { id: item.id, kinds: [first, ...rest] },
          });
          if (result._tag !== "Success") {
            const problem = squashAtomCommandFailure(result);
            const reason =
              typeof problem === "object" && problem !== null && "reason" in problem
                ? problem.reason
                : undefined;
            failed.push(
              [
                item.id,
                ...targets.map((k) => AGENT_LABEL[k]),
                installRestriction(problem, "skill", gt) ?? explain(reason),
              ].join(" · "),
            );
            return;
          }
          for (const entry of result.value.results) {
            if (entry.changed) changed.add(entry.kind);
            if (entry.failure || !settled(entry.state))
              failed.push([item.id, AGENT_LABEL[entry.kind], explain(entry.failure)].join(" · "));
          }
        };
        for (let offset = 0; offset < queue.length; offset += 4)
          await Promise.all(queue.slice(offset, offset + 4).map(batch));
        for (const provider of providers) {
          const kind = KIND_BY_DRIVER[provider.driver];
          if (kind && changed.has(kind) && provider.enabled && provider.installed)
            void refreshProviders({
              environmentId,
              input: { instanceId: provider.instanceId, cwd, fresh: true },
            });
        }
        retry((n) => n + 1);
        if (failed.length) {
          setError(failed.join(" / "));
          return null;
        }
        return gt`Skills installed.`;
      },
      props.onDone,
    );

  const toggle = (group: GroupKey, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(group);
    else next.delete(group);
    updateOnboardingDrafts({ skillsPicked: [...next] });
  };

  const ready = supported === true && canInstall && canRead && kinds.length > 0;
  const allDone = market !== null && GROUPS.every((group) => done(group));
  return (
    <TaskSheet
      chapter={4}
      heading={gt`Install skills`}
      sub={gt`Choose which skills to install from the Developer Community.`}
      onBack={props.onBack}
      busy={busy}
      extra={
        allDone ? null : (
          <button type="button" className="textbtn" onClick={props.onDone}>
            <T>Install later</T>
          </button>
        )
      }
      cta={
        allDone
          ? { label: gt`Continue`, onClick: props.onDone }
          : ready
            ? {
                label: gt`Install skills (${{ count: chosen.length }})`,
                disabled: chosen.length === 0 || market === null,
                onClick: installChosen,
              }
            : null
      }
    >
      <div className="summary">
        {GROUPS.map((group) => (
          <label key={group} className="row">
            <span className="grow skill">
              <strong>{titles[group]}</strong>
              {descriptions[group] ? gt`: ${{ description: descriptions[group] }}` : null}
              {market && kinds.length > 0 && items(group).length > 0 ? (
                <span className="agent-status">{kinds.map((kind) => statusFor(group, kind))}</span>
              ) : null}
            </span>
            {done(group) ? (
              <Success>
                <T>Installed</T>
              </Success>
            ) : (
              <input
                type="checkbox"
                name="skills"
                aria-label={titles[group]}
                checked={picked.has(group) && !blocked(group)}
                hidden={!canInstall}
                disabled={!ready || blocked(group)}
                onChange={(event) => toggle(group, event.target.checked)}
              />
            )}
          </label>
        ))}
      </div>
      {supported === false ? (
        <p className="stepnote">
          <T>Update VibeBoss on this computer to install skills.</T>
        </p>
      ) : null}
      {unavailable || larkMissing || error !== null ? (
        <p className="stepnote">
          {unavailable ? gt`The Developer Community is offline.` : null}
          <button
            type="button"
            className="textbtn"
            onClick={() => {
              setError(null);
              retry((n) => n + 1);
            }}
          >
            <T>Retry</T>
          </button>
        </p>
      ) : null}
      {larkMissing ? (
        <p className="stepnote">
          <T>The Feishu skill pack needs the Feishu CLI first: npm install -g @larksuite/cli</T>
        </p>
      ) : null}
      {canInstall && kinds.length === 0 ? (
        <p className="stepnote">
          <T>Install Claude, Codex or Antigravity first, then install skills for them.</T>
        </p>
      ) : null}
      {canInstall ? null : (
        <p className="stepnote">
          <T>This connection cannot install skills on the computer.</T>
        </p>
      )}
      {error === null ? null : (
        <p className="stepnote error" role="alert">
          <TriangleAlertIcon aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </TaskSheet>
  );
}
