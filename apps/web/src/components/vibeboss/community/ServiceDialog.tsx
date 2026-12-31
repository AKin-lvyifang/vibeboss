import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServiceInstalled, ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { T, useGT, useLocale, Var } from "gt-react";
import { ChevronDownIcon, CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { use, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useEnvironmentLabel } from "../../../state/environments";
import { formatShortTimestamp } from "../../../timestampFormat";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { Source } from "./Catalog";
import { Artwork, useCategories } from "./PluginCatalog";
import { FeedbackContext } from "./feedback";
import { Reviews } from "./Reviews";
import { Recommendation } from "./Highlights";
import { ServiceAction } from "./ServiceAction";
import { SourceControlSignInCode } from "../../settings/SourceControlSignInCode";
import { hasSignIn, hostOf, pendingSignIn, programOf, signInKind, usesGitHub } from "./services";
import { MarketDialog, Section, Warning } from "./SkillDialog";
import { useServiceOperations, type ServiceOperations } from "./useServiceOperations";
import type { ServicePlugins } from "./useServicePlugins";
import type { ServiceSignIn } from "./useServiceSignIn";
import css from "./Community.module.css";

const POLL_MS = 1500;

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className={css.problem}>
      {children}
    </p>
  ) : null;
}

/** The row an account or key section shows: a state, what it means, and what to do about it. */
function State({
  tone,
  title,
  body,
  children,
}: {
  tone: "ok" | "warn" | "busy";
  title: string;
  body?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <div className={css.account}>
      <div>
        <b data-tone={tone}>
          {tone === "ok" ? (
            <CircleCheckIcon />
          ) : tone === "warn" ? (
            <TriangleAlertIcon />
          ) : (
            <Spinner size="md" />
          )}
          {title}
        </b>
        {body ? <p>{body}</p> : null}
      </div>
      {children ? <div className={css.accountActions}>{children}</div> : null}
    </div>
  );
}

function CallbackForm({ flow }: { flow: ServiceSignIn }) {
  const gt = useGT();
  const id = useId();
  const [value, setValue] = useState("");
  const { attempt, finish } = flow;
  return (
    <form
      className={css.field}
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) void finish(value.trim());
      }}
    >
      <label htmlFor={id}>{gt`Address after signing in`}</label>
      <div>
        <Input
          id={id}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="http://127.0.0.1…"
          maxLength={16_384}
          value={value}
          aria-invalid={!!attempt?.problem}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="submit" disabled={!value.trim() || !!attempt?.finishing}>
          {attempt?.finishing ? <Spinner /> : null}
          {gt`Finish sign-in`}
        </Button>
      </div>
      <Problem>{attempt?.problem}</Problem>
    </form>
  );
}

/** A sign-in under way. The environment is asked about it only while this is mounted. */
export function ServiceSignInProgress({ flow }: { flow: ServiceSignIn }) {
  const gt = useGT();
  const [manual, setManual] = useState(false);
  const { attempt, code, local, openPage, cancel } = flow;
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const check = useStableCallback(flow.check);
  const attemptId = attempt?.opened?.attemptId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the environment finishes the sign-in in another window, so ask until it settles or this closes
  useEffect(() => {
    if (!attemptId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      if ((await check(controller.signal)) && !controller.signal.aborted)
        timer = setTimeout(() => void ask(), POLL_MS);
    };
    timer = setTimeout(() => void ask(), POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attemptId, check]);
  if (!attempt) return null;
  const provider = attempt.plugin.author;
  const url = attempt.opened?.url;
  if (code)
    return (
      <>
        <State
          tone="busy"
          title={gt`Waiting for you to sign in to ${{ provider }}…`}
          body={gt`Code expires at ${{ time: formatShortTimestamp(new Date(code.expiresAt).toISOString(), timestampFormat, locale) }}`}
        />
        <SourceControlSignInCode prompt={code} cancel={cancel} />
      </>
    );
  if (!url)
    return (
      <State
        tone="busy"
        title={
          usesGitHub(attempt.plugin)
            ? gt`Getting a sign-in code…`
            : gt`Opening the ${{ provider }} sign-in page…`
        }
      >
        <Button size="sm" variant="ghost" onClick={cancel}>{gt`Cancel`}</Button>
      </State>
    );
  if (local)
    return (
      <>
        <State
          tone="busy"
          title={gt`Waiting for you to sign in to ${{ provider }}…`}
          body={gt`Sign in and approve access in the browser page that opened. This page updates on its own.`}
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => void openPage(url)}
          >{gt`Reopen sign-in page`}</Button>
          <Button size="sm" variant="ghost" onClick={cancel}>{gt`Cancel`}</Button>
        </State>
        {manual ? (
          <CallbackForm flow={flow} />
        ) : (
          <button
            type="button"
            className={css.jump}
            onClick={() => setManual(true)}
          >{gt`Finish sign-in manually`}</button>
        )}
      </>
    );
  return (
    <>
      <ol className={css.steps}>
        <li>
          <p>{gt`Sign in on the ${{ provider }} website and approve access.`}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void openPage(url)}
          >{gt`Open sign-in page`}</Button>
        </li>
        <li>
          <p>{gt`A page that cannot load opens after you approve. Copy its address.`}</p>
        </li>
        <li>
          <CallbackForm flow={flow} />
        </li>
      </ol>
      <div>
        <Button size="sm" variant="ghost" onClick={cancel}>{gt`Cancel sign-in`}</Button>
      </div>
    </>
  );
}

function Account({
  plugin,
  entry,
  store,
  environmentId,
}: {
  plugin: ServiceListing;
  entry: ServiceInstalled | undefined;
  store: ServicePlugins;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const computer = useEnvironmentLabel(environmentId);
  const { signIn, busy, canWrite } = store;
  const provider = plugin.author;
  const ended = signIn.ended?.id === plugin.id ? signIn.ended : undefined;
  if (signIn.attempt?.plugin.id === plugin.id) return <ServiceSignInProgress flow={signIn} />;
  const leave = entry ? (
    <Button
      size="sm"
      variant="outline"
      disabled={!!busy || !canWrite}
      onClick={() => store.askLeave(entry)}
    >{gt`Sign out`}</Button>
  ) : null;
  if (entry?.status === "signed-in")
    return (
      <>
        <State
          tone="ok"
          title={gt`Signed in`}
          body={
            computer
              ? gt`Sign-in details are saved on ${{ computer }}.`
              : gt`Sign-in details are saved on the computer running VibeBoss.`
          }
        >
          {leave}
        </State>
        {usesGitHub(plugin) && signIn.installUrl ? (
          <div className={css.account}>
            <p>{gt`Private repositories are available only after you install the app and choose them.`}</p>
            <div className={css.accountActions}>
              <Button
                size="sm"
                variant="outline"
                render={<a href={signIn.installUrl} target="_blank" rel="noreferrer" />}
              >{gt`Choose repositories`}</Button>
            </div>
          </div>
        ) : null}
        {ended?.waits ? (
          <p>{gt`Threads in progress can use it once their agent starts a new session.`}</p>
        ) : null}
      </>
    );
  return (
    <>
      {entry?.status === "expired" ? (
        <State
          tone="warn"
          title={gt`Sign-in expired`}
          body={gt`${{ provider }} no longer accepts the saved sign-in. Please sign in again.`}
        >
          {leave}
        </State>
      ) : (
        <p>{gt`You sign in on the ${{ provider }} website. Sign-in details are saved only on the computer running VibeBoss.`}</p>
      )}
      <Problem>{ended?.problem}</Problem>
    </>
  );
}

function KeyLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {hostOf(url)}
    </a>
  );
}

function Key({
  plugin,
  entry,
  store,
  environmentId,
}: {
  plugin: ServiceListing;
  entry: ServiceInstalled | undefined;
  store: ServicePlugins;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const id = useId();
  const computer = useEnvironmentLabel(environmentId);
  const [values, setValues] = useState<Record<string, string>>({});
  const [replacing, setReplacing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { text, busy, canWrite } = store;
  const fields = plugin.auth.type === "key" ? plugin.auth.fields : [];
  const separator = gt({ context: "list separator" })`, `;
  if (entry?.hasKey && entry.status !== "expired" && !replacing)
    return (
      <State
        tone="ok"
        title={gt`Key saved`}
        body={
          computer ? gt`Saved on ${{ computer }}.` : gt`Saved on the computer running VibeBoss.`
        }
      >
        <Button
          size="sm"
          variant="outline"
          disabled={!!busy || !canWrite}
          onClick={() => setReplacing(true)}
        >{gt`Replace`}</Button>
        <Button
          size="sm"
          variant="ghost-destructive"
          disabled={!!busy || !canWrite}
          onClick={() => void store.leave(entry)}
        >{gt`Remove`}</Button>
      </State>
    );
  const names = fields.map((field) => text(field.label)).join(separator);
  const links = [...new Set(fields.map((field) => field.helpUrl))];
  const link = links.map((url, index) => (
    <span key={url}>
      {index ? separator : null}
      <KeyLink url={url} />
    </span>
  ));
  const complete = fields.every((field) => values[field.id]?.trim());
  const save = async () => {
    if (!complete || checking) return;
    setChecking(true);
    setProblem(undefined);
    const failure = await store.saveKey(
      plugin,
      Object.fromEntries(fields.map((field) => [field.id, values[field.id]!.trim()])),
    );
    setChecking(false);
    setProblem(failure);
    if (failure) return;
    setValues({});
    setReplacing(false);
  };
  return (
    <>
      <p>
        <T>
          <Var>{plugin.author}</Var> does not offer web sign-in yet. Create <Var>{names}</Var> at{" "}
          <Var>{link}</Var>. The key is saved only on the computer running VibeBoss.
        </T>
      </p>
      {entry ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {fields.map((field, index) => (
            <div key={field.id} className={css.field}>
              <label htmlFor={id + field.id}>{text(field.label)}</label>
              <div>
                <Input
                  id={id + field.id}
                  type="password"
                  autoComplete="off"
                  autoFocus={index === 0}
                  value={values[field.id] ?? ""}
                  aria-invalid={!!problem}
                  disabled={!canWrite}
                  onChange={(event) =>
                    setValues((current) => ({ ...current, [field.id]: event.target.value }))
                  }
                />
                {index === fields.length - 1 ? (
                  <Button type="submit" disabled={!complete || checking || !canWrite}>
                    {checking ? <Spinner /> : null}
                    {checking ? gt`Verifying` : gt`Verify and save`}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
          <Problem>{problem}</Problem>
          {replacing ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={checking}
              onClick={() => {
                setReplacing(false);
                setValues({});
                setProblem(undefined);
              }}
            >{gt`Cancel`}</Button>
          ) : null}
        </form>
      ) : null}
    </>
  );
}

function OperationGroup({
  title,
  level,
  names,
}: {
  title: string;
  level: string;
  names: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <h4>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>
            {title}
            <small>{names.length.toLocaleString("en-US")}</small>
          </span>
          <span>{level}</span>
          <ChevronDownIcon />
        </button>
      </h4>
      {open ? (
        <ul tabIndex={0} aria-label={title}>
          {names.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Operations({ operations }: { operations: ServiceOperations }) {
  const gt = useGT();
  const groups = [
    [gt`Search and read content`, gt`Runs directly`, operations.read],
    [gt`Create or change content`, gt`Asks before running`, operations.write],
    [gt`Delete, pay and other sensitive actions`, gt`Asks every time`, operations.always],
  ] as const;
  return (
    <div className={css.operations}>
      {groups.map(([title, level, names]) =>
        names.length ? <OperationGroup key={title} {...{ title, level, names }} /> : null,
      )}
    </div>
  );
}

function DetailOperations({
  plugin,
  entry,
  environmentId,
}: {
  plugin: ServiceListing;
  entry: ServiceInstalled | undefined;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const { operations, counts, failed, retry } = useServiceOperations(environmentId, plugin, entry);
  const total = operations
    ? operations.read.length + operations.write.length + operations.always.length
    : counts && counts.read + counts.write + counts.always;
  if (total === 0)
    return (
      <p className="text-muted-foreground">
        {signInKind(plugin) !== "none" && (!entry || pendingSignIn(entry))
          ? gt`The list appears after you sign in. Anything not listed asks every time.`
          : gt`The service has not listed its actions. Anything not listed asks every time.`}
      </p>
    );
  if (operations) return <Operations operations={operations} />;
  return failed ? (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-muted-foreground">{gt`Could not load the list.`}</p>
      <Button size="sm" variant="outline" onClick={retry}>{gt`Retry`}</Button>
    </div>
  ) : (
    <p role="status" className="text-muted-foreground">{gt`Loading…`}</p>
  );
}

function Information({ plugin, signIn = false }: { plugin: ServiceListing; signIn?: boolean }) {
  const gt = useGT();
  const { connection } = plugin;
  const kind = signInKind(plugin);
  const info = [
    [gt`Service provider`, plugin.author],
    [gt`Category`, useCategories()[plugin.category]],
    connection.type === "http"
      ? [gt`Network access`, hostOf(connection.url)]
      : [gt`Runs with`, programOf(connection.command).name],
    [gt`Version`, plugin.version],
    ...(signIn
      ? [
          [
            gt`Sign-in method`,
            kind === "none"
              ? gt`No sign-in needed`
              : kind === "login"
                ? gt`Sign-in required`
                : gt`Key required`,
          ],
        ]
      : []),
  ];
  return (
    <dl className={css.information}>
      {info.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ServiceDialog({
  plugin,
  store,
  environmentId,
  offline = false,
}: {
  plugin: ServiceListing;
  store: ServicePlugins;
  environmentId: EnvironmentId;
  offline?: boolean;
}) {
  const gt = useGT();
  const { text, busy, canWrite } = store;
  const entry = store.installed(plugin.id);
  const rated = use(FeedbackContext).stats["plugin:" + plugin.id];
  const name = text(plugin.name);
  const about = text(plugin.about);
  const kind = signInKind(plugin);
  const program = entry?.missingProgram ? programOf(entry.missingProgram) : undefined;
  const account = useRef<HTMLDivElement>(null);
  const action = (
    <ServiceAction
      store={store}
      plugin={plugin}
      offline={offline}
      detail
      onEnterKey={() => account.current?.querySelector("input")?.focus()}
    />
  );
  return (
    <MarketDialog
      title={name}
      close={() => store.show()}
      mini={
        <>
          <Artwork plugin={plugin} />
          <b>{name}</b>
          {action}
        </>
      }
    >
      <div className={css.hero}>
        <Artwork plugin={plugin} />
        <div>
          <div className={css.name}>
            <h2>{name}</h2>
            <Source label="official" />
          </div>
          <p>{text(plugin.summary)}</p>
        </div>
        <div className={css.actions}>
          {entry && canWrite ? (
            <>
              <Button
                size="sm"
                variant="ghost-destructive"
                disabled={!!busy}
                onClick={() => store.askRemove(plugin)}
              >{gt`Uninstall`}</Button>
              {entry.enabled ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => void store.setEnabled(entry, false)}
                >{gt`Disable`}</Button>
              ) : null}
            </>
          ) : null}
          {action}
        </div>
      </div>
      <div className={css.notices}>
        {entry?.blockedReason ? <Warning>{entry.blockedReason}</Warning> : null}
        {entry?.delisted ? <Warning>{gt`This plugin is no longer available.`}</Warning> : null}
        {plugin.connection.type === "stdio" ? (
          <Warning>{gt`Can run programs and read and write files as you.`}</Warning>
        ) : null}
        {!canWrite ? <Warning>{gt`This connection cannot change settings.`}</Warning> : null}
      </div>
      <Recommendation item={"plugin:" + plugin.id} label="official" />
      {entry && program ? (
        <Section title={gt`Setup`}>
          <State
            tone="warn"
            title={gt`${{ program: program.name }} is not installed`}
            body={gt`Install ${{ program: program.name }} on the computer running VibeBoss, then check again.`}
          >
            <Button
              size="sm"
              variant="outline"
              render={<a href={program.url} target="_blank" rel="noreferrer" />}
            >{gt`Get ${{ program: program.name }}`}</Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy}
              onClick={() => void store.recheck(plugin)}
            >{gt`Check again`}</Button>
          </State>
        </Section>
      ) : entry?.status === "unavailable" ? (
        <div className={css.notices}>
          <Warning>{gt`The service is unavailable right now. Try again later.`}</Warning>
        </div>
      ) : null}
      {kind !== "none" ? (
        <Section title={kind === "login" ? gt({ context: "plugin sign-in" })`Account` : gt`Key`}>
          <div ref={account} className={css.accountBody}>
            {kind === "login" ? (
              <Account {...{ plugin, entry, store, environmentId }} />
            ) : (
              <Key {...{ plugin, entry, store, environmentId }} />
            )}
          </div>
        </Section>
      ) : null}
      <Section title={gt`What it can do`}>
        <DetailOperations {...{ plugin, entry, environmentId }} />
      </Section>
      {about && about !== text(plugin.summary) ? (
        <Section title={gt`Introduction`}>
          <p className="whitespace-pre-line">{about}</p>
        </Section>
      ) : null}
      <Reviews plugin item={"plugin:" + plugin.id} name={name} showRatings={!!rated} />
      <Section title={gt`Information`}>
        <Information plugin={plugin} />
      </Section>
    </MarketDialog>
  );
}

/** The dialogs a service change waits on: agreeing to an update, or uninstalling. */
export function ServiceConfirmation({ store }: { store: ServicePlugins }) {
  const gt = useGT();
  const { preview, removing, leaving, busy, dismiss, text } = store;
  const back = <Button variant="outline" disabled={!!busy} onClick={dismiss}>{gt`Cancel`}</Button>;
  if (leaving) {
    const name = text(leaving.plugin.name);
    return (
      <MarketDialog
        small
        title={gt`Sign out of ${{ name }}`}
        close={dismiss}
        footer={
          <>
            {back}
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={() => void store.leave(leaving)}
            >{gt`Sign out`}</Button>
          </>
        }
      >
        <p>{gt`Signing out here also signs you out of GitHub in settings.`}</p>
      </MarketDialog>
    );
  }
  if (removing) {
    const { plugin } = removing;
    const name = text(plugin.name);
    const provider = plugin.author;
    return (
      <MarketDialog
        small
        title={gt`Uninstall ${{ name }}`}
        close={dismiss}
        footer={
          <>
            {back}
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={() => void store.remove(removing)}
            >{gt`Uninstall`}</Button>
          </>
        }
      >
        <p>
          {!hasSignIn(removing) || usesGitHub(plugin)
            ? gt`You can install it again from the developer community.`
            : signInKind(plugin) === "login"
              ? gt`This also deletes the sign-in details on this computer. Your content in ${{ provider }} is not affected.`
              : gt`This also deletes the key on this computer. Your content in ${{ provider }} is not affected.`}
        </p>
      </MarketDialog>
    );
  }
  if (!preview) return null;
  const { current, target } = preview;
  return (
    <MarketDialog
      title={gt`Update plugin`}
      close={dismiss}
      footer={
        <>
          {back}
          <Button disabled={!!busy} onClick={() => void store.update()}>
            {gt`Agree and update`}
          </Button>
        </>
      }
    >
      <h3>
        {text(target.name)} · {current.version} → {target.version}
      </h3>
      <div className={css.columns}>
        <Section title={gt`Current permissions`}>
          <Operations operations={current.actions} />
          <Information plugin={current} signIn />
        </Section>
        <Section title={gt`New permissions`}>
          <Operations operations={target.actions} />
          <Information plugin={target} signIn />
        </Section>
      </div>
    </MarketDialog>
  );
}
