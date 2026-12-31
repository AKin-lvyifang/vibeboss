import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  readHostCredentialSettings,
  type SourceControlAppSignIn,
} from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  SourceControlProviderKind,
  SourceControlSignInPrompt,
} from "@t3tools/contracts/sourceControl";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { type M, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";

type SignInState =
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly prompt: SourceControlSignInPrompt }
  | { readonly status: "failed"; readonly message: string };

const failureMessage = (cause: Cause.Cause<unknown>, m: M) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error);
};

/** Signs one environment in to a forge app with a device code. */
export function useSourceControlAppSignIn({
  environmentId,
  provider,
  appSignIn,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: SourceControlProviderKind;
  readonly appSignIn: SourceControlAppSignIn | undefined;
}) {
  const m = useMessages();
  const host = appSignIn?.hosts[0] ?? "";
  const { signIns, tokens } = useEnvironmentSettings(environmentId, (settings) =>
    readHostCredentialSettings(settings, provider),
  );
  const canSignIn = useAtomValue(
    sourceControlEnvironment.startSignIn.permissionAtom(environmentId),
  );
  const start = useAtomCommand(sourceControlEnvironment.startSignIn, { reportFailure: false });
  const wait = useAtomCommand(sourceControlEnvironment.waitForSignIn, { reportFailure: false });
  const cancel = useAtomCommand(sourceControlEnvironment.cancelSignIn, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `sign out of ${appSignIn?.appName ?? provider}`,
  });
  const [state, setState] = useState<SignInState>({ status: "idle" });
  const input = { provider, host };
  return {
    state,
    canSignIn,
    signedIn: (signIns[host] ?? "").length > 0,
    token: tokens[host],
    /** Resolves once GitHub answers: undefined when signed in, otherwise what went wrong. */
    signIn: async (): Promise<string | undefined> => {
      setState({ status: "starting" });
      const started = await start({ environmentId, input });
      if (started._tag !== "Success") {
        const message = failureMessage(started.cause, m);
        setState({ status: "failed", message });
        return message;
      }
      const prompt = started.value;
      setState({ status: "waiting", prompt });
      const finished = await wait({ environmentId, input });
      const message = finished._tag === "Success" ? undefined : failureMessage(finished.cause, m);
      // A newer attempt, a cancel, or a sign-out owns the state by now.
      setState((current) => {
        if (current.status !== "waiting" || current.prompt !== prompt) return current;
        return message === undefined ? { status: "idle" } : { status: "failed", message };
      });
      return message;
    },
    cancel: () => {
      setState({ status: "idle" });
      void cancel({ environmentId, input });
    },
    /** Resolves to whether the environment dropped the session. */
    signOut: async () => {
      setState({ status: "idle" });
      const result = await updateSettings({
        environmentId,
        // Send the whole map; other hosts' redaction markers preserve their sessions.
        input: {
          patch: { sourceControlHosts: { [provider]: { signIns: { ...signIns, [host]: "" } } } },
        },
      });
      return result._tag === "Success";
    },
  };
}
