import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { ensureLocalApi } from "../../../localApi";
import { useRemoteOpenResolution } from "../../../remoteOpen";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { useSourceControlAppSignIn } from "../../settings/useSourceControlAppSignIn";
import { toastManager } from "../../ui/toast";
import { usePluginText } from "../plugins/usePlugins";
import { reasonOf, serviceErrorText, usesGitHub } from "./services";

const commands = vibeBossEnvironment.plugins.services;
const GITHUB = SourceControlProviderKind.make("github");
const gitHubApp = sourceControlClients.find(GITHUB)?.credentials?.appSignIn;

export type ServiceSignInAttempt = {
  plugin: ServiceListing;
  /** Unset until the environment has opened the sign-in. */
  opened?: { attemptId: string; url: string; expiresAt: number };
  /** Chat continuation only. The source control client owns the device login. */
  gitHubAttemptId?: string;
  finishing?: boolean;
  problem?: string;
};

type Outcome = { state: string; connected: boolean };

/** One sign-in at a time. Its progress is only queried while `ServiceSignInProgress` is on screen. */
export function useServiceSignIn(environmentId: EnvironmentId, threadId?: ThreadId) {
  const gt = useGT();
  const text = usePluginText();
  const options = { reportFailure: false };
  const gitHub = useSourceControlAppSignIn({
    environmentId,
    provider: GITHUB,
    appSignIn: gitHubApp,
  });
  const canSignIn = useAtomValue(commands.signInStart.permissionAtom(environmentId));
  const start = useAtomCommand(commands.signInStart, options);
  const status = useAtomCommand(commands.signInStatus, options);
  const complete = useAtomCommand(commands.signInComplete, options);
  const cancelAttempt = useAtomCommand(commands.signInCancel, options);
  const remote = useRemoteOpenResolution(environmentId);
  const local = remote.isResolved && remote.state.mode === "local-exec";
  // Counts attempts, so an answer that lands after a cancel or a restart changes nothing.
  const run = useRef(0);
  const [attempt, setAttempt] = useState<ServiceSignInAttempt>();
  const [ended, setEnded] = useState<{ id: string; problem?: string; waits?: boolean }>();

  const request = (plugin: ServiceListing, attemptId: string) => ({
    environmentId,
    input: { id: plugin.id, digest: plugin.digest, attemptId },
  });
  const openPage = (url: string) =>
    ensureLocalApi()
      .shell.openExternal(url)
      .catch(() => {
        toastManager.add({ type: "error", title: gt`Unable to open link.` });
      });
  const end = (plugin: ServiceListing, problem?: string, waits = false) => {
    run.current += 1;
    setAttempt(undefined);
    setEnded({ id: plugin.id, waits, ...(problem ? { problem } : {}) });
  };
  const settle = ({ plugin }: ServiceSignInAttempt, { state, connected }: Outcome) => {
    if (state === "pending") return;
    if (state === "succeeded") {
      end(plugin, undefined, !connected);
      const name = text(plugin.name);
      toastManager.add({
        type: "success",
        title: gt`Signed in to ${{ name }}.`,
        ...(connected
          ? {}
          : {
              description: gt`Threads in progress can use it once their agent starts a new session.`,
            }),
      });
    } else {
      end(plugin, state === "cancelled" ? undefined : serviceErrorText({ reason: state }, gt));
    }
  };

  const begin = async (plugin: ServiceListing) => {
    const current = ++run.current;
    setEnded(undefined);
    setAttempt({ plugin });
    const beginGitHub = async (attemptId?: string) => {
      if (attemptId) setAttempt({ plugin, gitHubAttemptId: attemptId });
      const problem = await gitHub.signIn();
      if (current !== run.current) return;
      if (problem === undefined) settle({ plugin }, { state: "succeeded", connected: true });
      else {
        if (attemptId) void cancelAttempt(request(plugin, attemptId));
        end(plugin, problem);
      }
    };
    if (usesGitHub(plugin) && !threadId) return beginGitHub();
    const { id, digest } = plugin;
    const result = await start({
      environmentId,
      input: { id, digest, ...(threadId ? { threadId } : {}) },
    });
    if (result._tag === "Failure") {
      if (current === run.current)
        end(plugin, serviceErrorText(squashAtomCommandFailure(result), gt));
      return;
    }
    const { attemptId, authorizationUrl: url, expiresAt } = result.value;
    if (current !== run.current) {
      void cancelAttempt(request(plugin, attemptId));
      return;
    }
    if (usesGitHub(plugin)) return beginGitHub(attemptId);
    setAttempt({ plugin, opened: { attemptId, url, expiresAt } });
    if (local) void openPage(url);
  };
  const cancel = () => {
    run.current += 1;
    if (attempt && usesGitHub(attempt.plugin)) gitHub.cancel();
    const attemptId = attempt?.gitHubAttemptId ?? attempt?.opened?.attemptId;
    if (attempt && attemptId) void cancelAttempt(request(attempt.plugin, attemptId));
    setAttempt(undefined);
    setEnded(undefined);
  };
  /** Resolves to whether to ask again. */
  const check = async (signal: AbortSignal) => {
    if (!attempt?.opened) return false;
    const current = run.current;
    const { attemptId, expiresAt } = attempt.opened;
    const result = await status(request(attempt.plugin, attemptId), { signal });
    if (signal.aborted || current !== run.current) return false;
    if (result._tag === "Success") {
      settle(attempt, result.value);
      return result.value.state === "pending";
    }
    const error = squashAtomCommandFailure(result);
    // A dropped connection says nothing about the sign-in, so keep asking until it runs out.
    if (reasonOf(error) === undefined && Date.now() < expiresAt) return true;
    end(attempt.plugin, serviceErrorText(reasonOf(error) ? error : { reason: "expired" }, gt));
    return false;
  };
  const finish = async (callbackUrl: string) => {
    if (!attempt?.opened || attempt.finishing) return;
    const current = run.current;
    const { problem: _, ...waiting } = attempt;
    setAttempt({ ...waiting, finishing: true });
    const { environmentId, input } = request(attempt.plugin, attempt.opened.attemptId);
    const result = await complete({ environmentId, input: { ...input, callbackUrl } });
    if (current !== run.current) return;
    if (result._tag === "Success") {
      setAttempt(waiting);
      settle(attempt, result.value);
      return;
    }
    const error = squashAtomCommandFailure(result);
    if (reasonOf(error) === "expired") {
      end(attempt.plugin, serviceErrorText(error, gt));
      return;
    }
    setAttempt({
      ...waiting,
      problem:
        reasonOf(error) === "invalid_input"
          ? gt`Invalid address. Copy the full address from the browser after you approve access.`
          : serviceErrorText(error, gt),
    });
  };
  return {
    attempt,
    ended,
    /** The code to enter on GitHub, once there is one. */
    code:
      attempt && usesGitHub(attempt.plugin) && gitHub.state.status === "waiting"
        ? gitHub.state.prompt
        : undefined,
    installUrl: gitHubApp?.installUrl,
    signOutOfGitHub: gitHub.signOut,
    canBegin: (plugin: ServiceListing) =>
      usesGitHub(plugin) ? gitHub.canSignIn && (!threadId || canSignIn) : canSignIn,
    /** The browser that opens can reach the environment, so the sign-in returns on its own. */
    local,
    begin,
    cancel,
    check,
    finish,
    openPage,
    clear: () => setEnded(undefined),
  };
}
export type ServiceSignIn = ReturnType<typeof useServiceSignIn>;
