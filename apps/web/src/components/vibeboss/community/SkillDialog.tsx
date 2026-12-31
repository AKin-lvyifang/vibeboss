import { useStableCallback } from "../../../hooks/useStableCallback";
import { Dialog as Primitive } from "@animate-ui/react/primitives/base-ui/dialog";
import type { MarketTargetKind } from "@t3tools/contracts/vibeboss";
import type {
  MarketInstallState,
  MarketSkill,
  MarketText,
} from "@t3tools/contracts/vibebossMarket";
import { part, plural, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CopyIcon,
  FileTextIcon,
  MessageSquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { writeTextToClipboard } from "../../../hooks/useCopyToClipboard";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Dialog } from "../../ui/dialog";
import { usePortalContainer } from "../../ui/portal-container";
import { toastManager } from "../../ui/toast";
import { ProviderIcon } from "../VibeBossShared";
import { SkillRow, Source } from "./Catalog";
import { kindsOf, skillState, syncedTarget } from "./community";
import type { Community } from "./useCommunity";
import { Reviews } from "./Reviews";
import css from "./Community.module.css";

export function MarketDialog({
  title,
  close,
  back,
  small = false,
  children,
  footer,
  mark,
  mini,
}: {
  title: string;
  close: () => void;
  back?: (() => void) | undefined;
  small?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  mark?: ReactNode;
  mini?: ReactNode;
}) {
  const gt = useGT();
  const [compact, setCompact] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Primitive.Portal container={usePortalContainer()}>
        <Primitive.Viewport className={css.viewport}>
          <Primitive.Popup
            className={css.dialog}
            data-small={small}
            data-store={!!mini}
            data-compact={compact}
            aria-label={title}
          >
            <header className={css.popHead}>
              {back ? (
                <Button size="icon-sm" variant="ghost" aria-label={gt`Back`} onClick={back}>
                  <ArrowLeftIcon />
                </Button>
              ) : null}
              {mini ? (
                <div className={css.mini}>{mini}</div>
              ) : (
                <Primitive.Title>{title}</Primitive.Title>
              )}
              {mark}
              <div className="ml-auto">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Close details`}
                  onClick={close}
                >
                  <XIcon />
                </Button>
              </div>
            </header>
            <div
              className={css.popBody}
              onScroll={mini ? (e) => setCompact(e.currentTarget.scrollTop > 100) : undefined}
            >
              {children}
            </div>
            {footer ? <footer className={css.popFoot}>{footer}</footer> : null}
          </Primitive.Popup>
        </Primitive.Viewport>
      </Primitive.Portal>
    </Dialog>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={css.detailSection}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <p className={css.warning}>
      <TriangleAlertIcon size={16} />
      <span>{children}</span>
    </p>
  );
}

function useCopy() {
  const gt = useGT();
  return async (value: string) => {
    const ok = await writeTextToClipboard(value).catch(() => false);
    toastManager.add({
      type: ok ? "success" : "error",
      title: ok ? gt`Copied.` : gt`Select the text to copy it.`,
    });
  };
}

function Examples({ values }: { values: readonly string[] }) {
  const gt = useGT();
  const copy = useCopy();
  return (
    <Section title={gt`Try saying`}>
      {values.map((value) => (
        <div key={value} className={css.example}>
          <MessageSquareIcon size={16} />
          <span className="flex-1">{value}</span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Copy example`}
            onClick={() => void copy(value)}
          >
            <CopyIcon />
          </Button>
        </div>
      ))}
    </Section>
  );
}

function Metadata({
  author,
  license,
  version,
  source,
  date,
  bytes,
  files,
}: {
  author: string;
  license: string;
  version?: string | undefined;
  source: string;
  date: string;
  bytes?: number | undefined;
  files?: number | undefined;
}) {
  const gt = useGT();
  return (
    <dl className={css.meta}>
      <dt>{gt`Author`}</dt>
      <dd>{author}</dd>
      <dt>{gt`License`}</dt>
      <dd>{license}</dd>
      <dt>{gt`Repository`}</dt>
      <dd>
        <a
          className={css.jump}
          target="_blank"
          rel="noopener noreferrer"
          href={source.startsWith("https://") ? source : undefined}
        >
          {source
            .replace(/^https:\/\/github\.com\//u, "")
            .split("/")
            .slice(0, 2)
            .join("/")}
        </a>
      </dd>
      {version ? (
        <>
          <dt>{gt`Version`}</dt>
          <dd>{version}</dd>
        </>
      ) : null}
      <dt>{gt`Updated`}</dt>
      <dd>{date}</dd>
      {bytes ? (
        <>
          <dt>{gt`Size`}</dt>
          <dd>
            {bytes >= 1048576
              ? `${(bytes / 1048576).toFixed(1)} MB`
              : `${Math.ceil(bytes / 1024)} KB`}
          </dd>
        </>
      ) : null}
      {files ? (
        <>
          <dt>{gt`File count`}</dt>
          <dd>{files}</dd>
        </>
      ) : null}
    </dl>
  );
}

export function SkillAction({
  skill,
  store,
  selected,
}: {
  skill: MarketSkill;
  store: Community;
  selected?: readonly MarketTargetKind[];
}) {
  const gt = useGT();
  const { api, busy, state, text, setPage, run, offline } = store;
  const { id } = skill;
  const { installed, own, missing, outdated, disabled } = state(skill);
  const detail = selected !== undefined;
  const kinds = selected ?? kindsOf(missing);
  const count = api.agents.reduce(
    (n, group) => (group.kind && kinds.includes(group.kind) ? n + group.members.length : n),
    0,
  );
  const blocked = offline || !api.canWrite || (skill.via === "lark-cli" && !store.data?.larkCli);
  if (busy[id])
    return (
      <Button size="sm" disabled variant="outline">
        {busy[id] === "update"
          ? gt`Updating…`
          : busy[id] === "remove"
            ? gt`Removing…`
            : gt`Installing…`}
      </Button>
    );
  if (!detail && disabled.length)
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => setPage({ mode: "detail", id })}
      >{gt`Skill disabled`}</Button>
    );
  if (outdated.length)
    return (
      <Button
        size="sm"
        disabled={blocked}
        onClick={() => setPage({ mode: "update", id })}
      >{gt`Update`}</Button>
    );
  if (installed.length && (!detail || !kinds.length))
    return (
      <Button
        size="sm"
        variant={detail ? "default" : "outline"}
        onClick={() =>
          void api.openDraft(skill.examples[0] ? text(skill.examples[0]) : `$${skill.id} `)
        }
      >{gt`Open`}</Button>
    );
  if (!detail && !missing.length && own.length)
    return <span className="text-xs text-muted-foreground">{gt`Already on this machine`}</span>;
  return (
    <Button
      size="sm"
      variant={detail ? "default" : "outline"}
      disabled={blocked || !kinds.length}
      title={kinds.length ? gt`Install for ${{ agents: api.names(kinds) }}` : undefined}
      onClick={() => {
        if (!detail && (skill.label === "community" || own.length)) setPage({ mode: "detail", id });
        else void run(skill, "install", kinds);
      }}
    >
      {!detail
        ? gt`Install`
        : !count
          ? gt`Select at least one`
          : gt`${plural({ count }, { one: part`Install for ${{ count }} agent`, other: part`Install for ${{ count }} agents` })}`}
    </Button>
  );
}

type SkillProps = { skill: MarketSkill; store: Community };
function SkillSource({ skill, store }: SkillProps) {
  const gt = useGT();
  const copy = useCopy();
  const members = skill.via === "bundle" ? skill.members : [];
  const [member, setMember] = useState(members[0]?.id);
  const [result, setResult] = useState<{ text: string } | { error: string } | null>(null);
  const read = useStableCallback(async (signal: AbortSignal, member: string | undefined) => {
    try {
      const file = await store.api.read(
        { id: skill.id, ...(member ? { memberId: member } : {}) },
        signal,
      );
      if (!signal.aborted) setResult(file);
    } catch (error) {
      if (!signal.aborted) setResult({ error: store.failureMessage(error) });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- request only the selected file and release the request when the dialog closes
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal, member);
    return () => controller.abort();
  }, [member, read]);
  const back = () => store.setPage({ mode: "detail", id: skill.id });
  return (
    <MarketDialog
      title={`${store.text(skill.name)} / SKILL.md`}
      back={back}
      close={() => store.setPage(null)}
      footer={
        <>
          {result && "text" in result ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void copy(result.text)}
            >{gt`Copy source`}</Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={back}>{gt`Back to details`}</Button>
        </>
      }
    >
      {members.length ? (
        <select
          className={css.select}
          value={member}
          aria-label={gt`Skill in bundle`}
          onChange={(e) => {
            setResult(null);
            setMember(e.target.value);
          }}
        >
          {members.map((item) => (
            <option key={item.id} value={item.id}>
              {store.text(item.name)}
            </option>
          ))}
        </select>
      ) : null}
      {result === null ? (
        gt`Loading…`
      ) : "error" in result ? (
        <Warning>{result.error}</Warning>
      ) : (
        <pre className={css.code}>{result.text}</pre>
      )}
    </MarketDialog>
  );
}

function Changes({ skill, store, items }: { items: readonly MarketInstallState[] } & SkillProps) {
  const gt = useGT();
  const { text } = store;
  const versions = [
    ...new Set(items.flatMap((item) => (item.installedVersion ? [item.installedVersion] : []))),
  ].join(", ");
  return (
    <Section title={gt`What's new`}>
      <p className="text-muted-foreground">
        {versions ? `${versions} → ` : ""}
        {skill.displayVersion ?? skill.updatedAt}
      </p>
      {skill.changes ? <p>{text(skill.changes)}</p> : null}
      {items.map((item) =>
        item.backupCount ? (
          <Warning
            key={item.kind}
          >{gt`Modified files to back up for ${{ agent: store.api.names([item.kind]) }}: ${{ count: item.backupCount }}`}</Warning>
        ) : null,
      )}
    </Section>
  );
}

function ConfirmUpdate({ skill, store }: SkillProps) {
  const gt = useGT();
  const { api, run, text, busy, setPage } = store;
  const [preview, setPreview] = useState<readonly MarketInstallState[] | null>(null);
  const [error, setError] = useState("");
  const getPreview = useStableCallback(async (signal: AbortSignal) => {
    try {
      const result = await api.list({ previewId: skill.id }, signal);
      if (signal.aborted) return;
      const items = skillState(skill, result, api.agents).outdated;
      if (!items.length || items.some((item) => item.backupCount === null))
        setError(gt`Refresh the skill list and try again.`);
      else setPreview(items);
    } catch (reason) {
      if (!signal.aborted) setError(store.failureMessage(reason));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- compare against the selected package before offering the update
  useEffect(() => {
    const controller = new AbortController();
    void getPreview(controller.signal);
    return () => controller.abort();
  }, [getPreview]);
  const back = () => setPage({ mode: "detail", id: skill.id });
  return (
    <MarketDialog
      small
      title={gt`Update ${{ name: text(skill.name) }}`}
      close={() => setPage(null)}
      back={back}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={back}>{gt`Cancel`}</Button>
          <Button
            size="sm"
            disabled={!preview || !!busy[skill.id] || !api.canWrite}
            onClick={() => preview && void run(skill, "update", kindsOf(preview))}
          >
            {busy[skill.id]
              ? gt`Updating…`
              : preview?.some((t) => t.backupCount)
                ? gt`Back up and update`
                : gt`Confirm update`}
          </Button>
        </>
      }
    >
      {error ? (
        <Warning>{error}</Warning>
      ) : preview ? (
        <>
          <Changes store={store} skill={skill} items={preview} />
          <p>{gt`New threads in ${{ agents: api.names(kindsOf(preview)) }} will use the new version.`}</p>
        </>
      ) : (
        gt`Loading…`
      )}
    </MarketDialog>
  );
}

export function SkillDialog({ store, skill }: SkillProps) {
  const gt = useGT();
  const copy = useCopy();
  const { api, text, setPage, page, state, run, notice, saved } = store;
  const { installed, own, missing, targets, outdated, disabled } = state(skill);
  const notes: readonly MarketText[] =
    "safetyNotes" in skill && Array.isArray(skill.safetyNotes) ? skill.safetyNotes : [];
  const [selected, setSelected] = useState(() => (installed.length ? [] : kindsOf(missing)));
  const chosen = selected.filter((kind) => missing.some((t) => t.kind === kind));
  const close = () => setPage(null);
  const { id } = skill;
  const name = text(skill.name);
  const back = () => setPage({ mode: "detail", id });
  if (page?.mode === "source") return <SkillSource skill={skill} store={store} />;
  if (page?.mode === "update") return <ConfirmUpdate skill={skill} store={store} />;
  if (page?.mode === "remove")
    return (
      <MarketDialog
        title={gt`Uninstall skill`}
        close={close}
        small
        footer={
          <>
            <Button size="sm" variant="outline" onClick={back}>{gt`Cancel`}</Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={!api.canWrite || !!store.busy[id]}
              onClick={() => void run(skill, "remove", kindsOf(installed))}
            >{gt`Confirm uninstall`}</Button>
          </>
        }
      >
        <p>{gt`Uninstall “${{ name }}” from ${{ agents: api.names(kindsOf(installed)) }}?`}</p>
        {installed.some((item) => syncedTarget(item.kind)) ? (
          <Warning>{gt`This also uninstalls it on synced computers. You can undo it on this computer.`}</Warning>
        ) : null}
        {own.length ? <p>{gt`Skills you added yourself are kept.`}</p> : null}
      </MarketDialog>
    );
  const archives = skill.via === "zip" ? [skill] : skill.via === "bundle" ? skill.members : [];
  const lark = skill.via === "lark-cli";
  return (
    <MarketDialog
      title={name}
      mark={<Source label={skill.label} />}
      close={close}
      footer={
        <>
          {installed.length && api.canWrite ? (
            <Button
              variant="ghost-destructive"
              size="sm"
              disabled={!!store.busy[id]}
              onClick={() => setPage({ mode: "remove", id })}
            >{gt`Uninstall`}</Button>
          ) : null}
          <span className="min-w-0 flex-1 text-success-foreground wrap-anywhere">{notice[id]}</span>
          <SkillAction store={store} skill={skill} selected={chosen} />
        </>
      }
    >
      {disabled.length ? (
        <Section title={gt`Skill disabled`}>
          {[...new Set(disabled.map((entry) => entry.reason))].map((reason) =>
            reason ? <Warning key={reason}>{reason}</Warning> : null,
          )}
          {disabled.map(({ kind, path }) =>
            path ? (
              <div key={kind} className="grid min-w-0 gap-1">
                <p>{gt`Backup of your edited files for ${{ agent: api.names([kind]) }}`}</p>
                <code className="min-w-0 text-xs wrap-anywhere">{path}</code>
                {api.openBackup ? (
                  <button
                    type="button"
                    className={css.jump}
                    onClick={() => api.openBackup?.(path)}
                  >{gt`Open folder`}</button>
                ) : null}
              </div>
            ) : null,
          )}
          <p>{gt`Restart open threads for the change to take effect. Actions already performed by scripts cannot be undone.`}</p>
        </Section>
      ) : null}
      <div className={css.columns}>
        <div>
          <Section title={gt`What it does`}>
            <p>{text(skill.detail) || text(skill.summary)}</p>
            {notes.map((note) => (
              <Warning key={note.en}>{text(note)}</Warning>
            ))}
            {skill.label === "community" ? (
              <Warning>{gt`Not verified by VibeBoss. Check the source and author before installing.`}</Warning>
            ) : null}
            {skill.via !== "zip" ? (
              <>
                <p>{gt`Skills installed together: ${{ count: skill.members.length }}`}</p>
                <p className="text-muted-foreground">
                  {skill.members.map((m) => text(m.name)).join("、")}
                </p>
              </>
            ) : null}
          </Section>
          {outdated.length ? <Changes skill={skill} store={store} items={outdated} /> : null}
          {skill.examples.length ? <Examples values={skill.examples.map(text)} /> : null}
          <Section title={gt`Skill source`}>
            {lark ? (
              <a
                className={css.jump}
                href={skill.source}
                target="_blank"
                rel="noopener noreferrer"
              >{gt`Official repository`}</a>
            ) : (
              <button
                className={css.jump}
                type="button"
                onClick={() => setPage({ mode: "source", id })}
              >
                <FileTextIcon />
                {gt`View source (SKILL.md)`}
              </button>
            )}
          </Section>
        </div>
        <div>
          <Section title={gt`Install for`}>
            {!targets.length ? <p>{gt`Enable an agent first.`}</p> : null}
            <div className="divide-y">
              {targets.map(({ group, status }) => {
                const { kind, members } = group;
                const provider = api.config?.providers.find(
                  (p) => p.instanceId === members[0]?.instanceIds[0],
                );
                const done = status === "installed" || status === "outdated";
                const available = status === "missing" && !!kind && !store.busy[id] && api.canWrite;
                const message =
                  status === "missing"
                    ? members.length > 1
                      ? gt`Shared, installed together`
                      : null
                    : api.statusText(done ? "installed" : status);
                return (
                  <label
                    key={group.key}
                    className="flex min-w-0 items-start gap-2.5 py-2.5 cursor-pointer has-disabled:cursor-default has-disabled:text-muted-foreground"
                  >
                    <span className="flex h-5 shrink-0 items-center">
                      <Checkbox
                        checked={done || (!!kind && chosen.includes(kind))}
                        disabled={!available}
                        onCheckedChange={(checked) => {
                          if (!available) return;
                          setSelected((previous) =>
                            checked ? [...previous, kind] : previous.filter((k) => k !== kind),
                          );
                        }}
                      />
                    </span>
                    {provider ? (
                      <span className="flex h-5 shrink-0 items-center">
                        <ProviderIcon environmentId={api.environmentId} provider={provider} />
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 wrap-anywhere">{api.label(group)}</span>
                    {message ? (
                      <small className="max-w-2/5 text-right text-xs leading-5 text-muted-foreground">
                        {message}
                      </small>
                    ) : null}
                  </label>
                );
              })}
            </div>
            {missing.length && !installed.length && !chosen.length ? (
              <Warning>{gt`Select at least one agent.`}</Warning>
            ) : null}
            {saved[id]?.map((result) =>
              result.backupPath ? (
                <div key={result.kind}>
                  <p className="text-success-foreground">{gt`Files backed up before updating: ${{ count: result.savedCount }}`}</p>
                  <code>{result.backupPath}</code>
                  <button
                    type="button"
                    className={css.jump}
                    onClick={() => void copy(result.backupPath!)}
                  >{gt`Copy path`}</button>
                </div>
              ) : null,
            )}
          </Section>
          <Section title={gt`Required software`}>
            {skill.needs.length ? (
              skill.needs.map((need) => <p key={need.en}>{text(need)}</p>)
            ) : (
              <p className="text-muted-foreground">{gt`No additional software required`}</p>
            )}
            {lark && !store.data?.larkCli ? <code>npm install -g @larksuite/cli</code> : null}
          </Section>
          <Section title={gt`Skill information`}>
            <Metadata
              author={skill.author}
              license={skill.license}
              source={skill.source}
              version={skill.displayVersion}
              date={skill.updatedAt}
              bytes={archives.reduce((sum, a) => sum + a.package.bytes, 0)}
              files={archives.reduce((sum, a) => sum + a.package.files, 0)}
            />
          </Section>
        </div>
      </div>
      <Reviews item={"skill:" + id} name={text(skill.name)} />
    </MarketDialog>
  );
}

export function SkillUpdates({
  store,
  items,
}: {
  store: Community;
  items: readonly MarketSkill[];
}) {
  const gt = useGT();
  return (
    <MarketDialog title={gt`Available skill updates`} close={() => store.setPage(null)} small>
      {items.map((skill) => (
        <SkillRow
          key={skill.id}
          skill={skill}
          text={store.text}
          open={() => store.setPage({ mode: "detail", id: skill.id })}
          action={<SkillAction skill={skill} store={store} />}
        />
      ))}
    </MarketDialog>
  );
}
