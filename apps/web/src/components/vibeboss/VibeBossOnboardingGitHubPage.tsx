/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  readHostCredentialSettings,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";
import { SourceControlProviderKind, type SourceControlSignInPrompt } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, GlobeIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { Success, TaskSheet, useBusy, type ActionPageProps } from "./VibeBossOnboardingActions";
import { updateOnboardingDrafts, useOnboardingStore } from "./VibeBossOnboardingStore";

const GITHUB = SourceControlProviderKind.make("github");
const QUIET = { reportFailure: false } as const;

type SignIn =
  | { readonly status: "idle" }
  | { readonly status: "waiting"; readonly prompt: SourceControlSignInPrompt }
  | { readonly status: "failed"; readonly message: string };

/** Chapter 3: sign in to GitHub with a device code, or keep projects on this computer only. */
export function GitHubPage(props: ActionPageProps) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const definition = sourceControlClients.find(GITHUB);
  const host = definition?.credentials?.appSignIn?.hosts[0] ?? "github.com";
  const { signIns } = useEnvironmentSettings(environmentId, (settings) =>
    readHostCredentialSettings(settings, GITHUB),
  );
  const discoveryQuery = useEnvironmentQuery(
    sourceControlEnvironment.discovery({ environmentId, input: {} }),
  );
  const githubItem = discoveryQuery.data?.sourceControlProviders.find(
    (item) => item.kind === GITHUB,
  );
  const account = githubItem ? Option.getOrNull(githubItem.auth.account) : null;
  // A GitHub CLI already signed in on the computer counts too; it is what projects push with.
  const signedIn = (signIns[host] ?? "").length > 0 || account !== null;
  // Sign-in through the VibeBoss app needs its client ID on the server; without it, start fails.
  const appSignIn = githubItem === undefined || githubItem.appSignIn === true;
  const canSignIn = useAtomValue(
    sourceControlEnvironment.startSignIn.permissionAtom(environmentId),
  );
  const start = useAtomCommand(sourceControlEnvironment.startSignIn, QUIET);
  const wait = useAtomCommand(sourceControlEnvironment.waitForSignIn, QUIET);
  const cancel = useAtomCommand(sourceControlEnvironment.cancelSignIn, QUIET);
  const pending = useRef<symbol | null>(null);
  const cancelPending = useEffectEvent(
    () => void cancel({ environmentId, input: { provider: GITHUB, host } }),
  );
  const [starting, setStarting] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the action page must end the server's device-code poll
  useEffect(
    () => () => {
      if (pending.current) {
        pending.current = null;
        cancelPending();
      }
    },
    [],
  );
  const choice = useOnboardingStore((state) => state.drafts.githubAccountChoice);
  const [signIn, setSignIn] = useState<SignIn>({ status: "idle" });
  const { busy, run } = useBusy();

  const failure = (cause: Cause.Cause<unknown>) => {
    const error = Cause.squash(cause);
    return error instanceof Error
      ? (thrownErrorMessage(error, m) ?? error.message)
      : gt`GitHub sign-in did not finish. Try again.`;
  };

  const connect = async () => {
    const input = { provider: GITHUB, host };
    if (pending.current) return;
    const attempt = Symbol();
    pending.current = attempt;
    setStarting(true);
    const started = await start({ environmentId, input });
    if (pending.current !== attempt) return;
    setStarting(false);
    if (started._tag !== "Success") {
      pending.current = null;
      setSignIn({ status: "failed", message: failure(started.cause) });
      return;
    }
    const prompt = started.value;
    setSignIn({ status: "waiting", prompt });
    // The web build may block the new window; the link and code below still work.
    void readLocalApi()
      ?.shell.openExternal(prompt.verificationUri)
      .catch(() => undefined);
    const finished = await wait({ environmentId, input });
    if (pending.current !== attempt) return;
    pending.current = null;
    if (finished._tag === "Success") discoveryQuery.refresh();
    setSignIn((current) => {
      if (current.status !== "waiting" || current.prompt !== prompt) return current;
      return finished._tag === "Success"
        ? { status: "idle" }
        : { status: "failed", message: failure(finished.cause) };
    });
  };

  const stop = () => {
    pending.current = null;
    setStarting(false);
    setSignIn({ status: "idle" });
    void cancel({ environmentId, input: { provider: GITHUB, host } });
  };

  const keepLocal = () => {
    if (pending.current) stop();
    void run(
      gt`Saving the setting…`,
      async () => gt`Projects will be saved on this computer.`,
      props.onDone,
      270,
    );
  };

  const localButton = (
    <button type="button" className="textbtn" onClick={keepLocal}>
      <T>Save on this computer only</T>
    </button>
  );

  if (signedIn) {
    return (
      <TaskSheet
        chapter={3}
        heading={gt`Choose where projects are saved`}
        sub={gt`Connect GitHub to back projects up to the cloud, or save them on this computer only.`}
        onBack={props.onBack}
        busy={busy}
        extra={localButton}
        cta={{ label: gt`Continue`, onClick: props.onDone }}
      >
        <div className="summary">
          <div className="row">
            <Success>
              {account ? gt`Connected as @${{ account }}` : gt`Connected to GitHub`}
            </Success>
          </div>
        </div>
      </TaskSheet>
    );
  }

  if (signIn.status === "waiting") {
    const { prompt } = signIn;
    return (
      <TaskSheet
        chapter={3}
        heading={gt`Connect GitHub`}
        sub={gt`GitHub is open in your browser. You come back here once you approve.`}
        onBack={props.onBack}
        busy={busy}
        extra={
          <>
            <button type="button" className="textbtn" onClick={stop}>
              <T>Cancel connecting</T>
            </button>
            {localButton}
          </>
        }
      >
        <div className="summary device" role="status">
          <T>Enter this code on GitHub and approve</T>
          <div className="code">{prompt.userCode}</div>
          <div className="mut">
            <span className="spin">
              <LoaderCircleIcon aria-hidden="true" />
            </span>
            <T>Waiting for the browser…</T>
          </div>
        </div>
        <p className="stepnote">
          <ExternalLinkIcon aria-hidden="true" />
          <span>
            <T>Browser did not open?</T>{" "}
            <a
              className="link"
              href={prompt.verificationUri}
              target="_blank"
              rel="noreferrer noopener"
              onClick={(event) => {
                if (!window.desktopBridge) return;
                event.preventDefault();
                void readLocalApi()
                  ?.shell.openExternal(prompt.verificationUri)
                  .catch(() => undefined);
              }}
            >
              {prompt.verificationUri}
            </a>
          </span>
        </p>
      </TaskSheet>
    );
  }

  return (
    <TaskSheet
      chapter={3}
      heading={gt`Choose where projects are saved`}
      sub={gt`Connect GitHub to back projects up to the cloud, or save them on this computer only.`}
      onBack={props.onBack}
      busy={busy}
      extra={localButton}
      cta={
        canSignIn && appSignIn
          ? { label: gt`Sign in and connect`, disabled: starting, onClick: () => void connect() }
          : null
      }
    >
      <div className="summary">
        <label className="row">
          <input
            disabled={!canSignIn}
            type="radio"
            name="account"
            checked={choice === "login"}
            onChange={() => updateOnboardingDrafts({ githubAccountChoice: "login" })}
          />
          <div className="grow">
            <strong>
              <T>I have a GitHub account</T>
            </strong>
            <div className="mut">
              <T>Enter a code in the browser and approve; you come back here when done.</T>
            </div>
          </div>
        </label>
        <label className="row">
          <input
            disabled={!canSignIn}
            type="radio"
            name="account"
            checked={choice === "new"}
            onChange={() => updateOnboardingDrafts({ githubAccountChoice: "new" })}
          />
          <div className="grow">
            <strong>
              <T>No GitHub account yet</T>
            </strong>
            <div className="mut">
              <T>Sign up on GitHub first, then come back to connect.</T>
            </div>
          </div>
        </label>
      </div>
      {choice === "new" ? (
        <p className="stepnote">
          <GlobeIcon aria-hidden="true" />
          <T>
            Sign up on the GitHub sign-up page (github.com/signup) and verify your email, then click
            Sign in and connect.
          </T>
        </p>
      ) : null}
      {signIn.status === "failed" ? (
        <p className="stepnote error" role="alert">
          <TriangleAlertIcon aria-hidden="true" />
          <span>{signIn.message}</span>
        </p>
      ) : null}
      {!canSignIn ? (
        <p className="stepnote">
          <T>This connection cannot sign in to GitHub for the computer.</T>
        </p>
      ) : !appSignIn ? (
        <p className="stepnote">
          <T>
            This computer is not set up to sign in to GitHub yet. Save projects on this computer for
            now.
          </T>
        </p>
      ) : null}
    </TaskSheet>
  );
}
