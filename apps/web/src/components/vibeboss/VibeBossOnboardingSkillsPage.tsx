/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { VibeBossAgentKind, VibeBossBuiltin } from "@t3tools/contracts/vibeboss";
import { T, useGT, useMessages } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Success, TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import { useOnboardingProviders } from "./VibeBossOnboardingAgents";
import {
  updateOnboardingDrafts,
  useOnboardingStore,
  type OnboardingSkillGroupKey,
} from "./VibeBossOnboardingStore";

const QUIET = { reportFailure: false, reportDefect: false } as const;
const KIND_BY_DRIVER: Readonly<Record<string, VibeBossAgentKind>> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "agy",
};

type GroupKey = OnboardingSkillGroupKey;
const AGENT_LABEL = { claude: "Claude", codex: "Codex", agy: "Antigravity" };
const GROUPS: ReadonlyArray<GroupKey> = ["fdesign", "video", "doc", "prd", "lark"];

const inGroup = (group: GroupKey, item: VibeBossBuiltin) => {
  if (item.section !== "skills") return false;
  switch (group) {
    case "fdesign":
      return item.id.startsWith("Fdesign");
    case "video":
      return item.id.startsWith("video-");
    case "doc":
      return item.id === "human-doc-writing";
    case "prd":
      return item.id === "write-a-prd";
    case "lark":
      return item.needs === "lark-cli";
  }
};

const settled = (state: string) => state === "installed" || state === "own";

/** Chapter 4: the bundled skills, installed into every agent that can load them. */
export function SkillsPage(props: ActionPageProps) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const { providers } = useOnboardingProviders(environmentId);
  const query = useEnvironmentQuery(vibeBossEnvironment.builtins({ environmentId, input: {} }));
  const builtins = query.data;
  const canInstall = useAtomValue(vibeBossEnvironment.installBuiltin.permissionAtom(environmentId));
  const install = useAtomCommand(vibeBossEnvironment.installBuiltin, QUIET);
  const { busy, run } = useBusy();
  const storedPicked = useOnboardingStore((state) => state.drafts.skillsPicked);
  const picked: ReadonlySet<GroupKey> = new Set(storedPicked ?? GROUPS);
  const [error, setError] = useState<string | null>(null);

  const kinds = [
    ...new Set(
      providers
        .filter((provider) => provider.enabled && provider.installed)
        .map((provider) => KIND_BY_DRIVER[provider.driver])
        .filter((kind): kind is VibeBossAgentKind => kind !== undefined),
    ),
  ];
  const items = (group: GroupKey) => builtins?.items.filter((item) => inGroup(group, item)) ?? [];
  // Per agent: what this group still needs there. A same-named skill of the user's own counts as done.
  const missingIn = (group: GroupKey, kind: VibeBossAgentKind) =>
    items(group)
      .filter((item) => !settled(item.installs.find((entry) => entry.kind === kind)?.state ?? ""))
      .map((item) => item.id);
  const done = (group: GroupKey) =>
    builtins !== null &&
    kinds.length > 0 &&
    items(group).length > 0 &&
    kinds.every((kind) => missingIn(group, kind).length === 0);
  const statusFor = (group: GroupKey, kind: VibeBossAgentKind) => {
    const states = items(group).map(
      (item) => item.installs.find((entry) => entry.kind === kind)?.state,
    );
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
  const larkMissing = builtins !== null && !builtins.larkCli;
  const blocked = (group: GroupKey) => group === "lark" && larkMissing;
  const chosen = GROUPS.filter((group) => picked.has(group) && !done(group) && !blocked(group));

  const titles: Record<GroupKey, string> = {
    fdesign: gt`Fdesign series`,
    video: gt`Video series`,
    doc: "human-doc-writing",
    prd: "write-a-prd",
    lark: gt`Feishu skill pack (${{ count: items("lark").length || 12 }} skills)`,
  };
  const descriptions: Record<GroupKey, string> = {
    fdesign: gt`Our own interface design skills: finding a style, clickable prototypes, building the real interface, and reviewing it.`,
    video: gt`Our own video skills: scripts, animated and edited videos, captions, translation, and breaking down videos you like.`,
    doc: gt`Writes and edits Chinese articles, documents, PRDs and reviews, drops the AI tone, and learns your style from feedback.`,
    prd: gt`Turns scattered product ideas into a clearly structured product requirements document (PRD).`,
    lark: gt`Reads and writes Feishu messages, docs, calendars and sheets. Install the Feishu companion tool first.`,
  };

  const installChosen = () =>
    void run(
      gt`Installing skills…`,
      async () => {
        setError(null);
        for (const kind of kinds) {
          const ids = chosen.flatMap((group) => missingIn(group, kind));
          if (ids.length === 0) continue;
          const result = await install({ environmentId, input: { ids, kind } });
          if (result._tag !== "Success") {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error
                ? (thrownErrorMessage(failure, m) ?? failure.message)
                : gt`The skills did not install. Try again.`,
            );
            query.refresh();
            return null;
          }
        }
        query.refresh();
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

  const ready = canInstall && kinds.length > 0;
  const allDone = builtins !== null && GROUPS.every((group) => done(group));
  return (
    <TaskSheet
      chapter={4}
      heading={gt`Install built-in skills`}
      sub={gt`Hand-picked built-in skills, friendly to beginners, covering most internet office work.`}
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
                disabled: chosen.length === 0 || builtins === null,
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
              {gt`: ${{ description: descriptions[group] }}`}
              {builtins && kinds.length > 0 && items(group).length > 0 ? (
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
