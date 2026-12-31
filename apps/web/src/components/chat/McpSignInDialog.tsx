import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  McpGatewayServerInput,
  ProviderMcpSignInStartInput,
} from "@t3tools/contracts/provider";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

type Target = McpGatewayServerInput | ProviderMcpSignInStartInput;
type SignIn =
  | { readonly phase: "starting" }
  | { readonly phase: "ready" | "finishing"; readonly url: string; readonly automatic: boolean }
  | {
      readonly phase: "failed";
      readonly url: string | null;
      readonly message: string;
      readonly automatic: boolean;
    };

type Attempt = {
  readonly target: Target;
  id?: string;
  timer?: ReturnType<typeof setTimeout>;
  cancel?: () => void;
};

export function useMcpSignInDialog(
  environmentId: EnvironmentId,
  target: Target | null | undefined,
) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [active, setActive] = useState<Target | null>(null);
  const current = useRef<Attempt | null>(null);
  const startGateway = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, {
    reportFailure: false,
  });
  const finishGateway = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const startThread = useAtomCommand(threadEnvironment.mcpSignInStart, { reportFailure: false });
  const finishThread = useAtomCommand(threadEnvironment.mcpSignInComplete, {
    reportFailure: false,
  });
  const request = useAtomCommand(threadEnvironment.mcpSignInAttempt, { reportFailure: false });

  const stop = useStableCallback(() => {
    const attempt = current.current;
    current.current = null;
    clearTimeout(attempt?.timer);
    attempt?.cancel?.();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the remote listener if the row disappears
  useEffect(() => stop, [stop]);
  const close = () => {
    stop();
    setSignIn(null);
    setActive(null);
  };
  const done = (attempt: Attempt) => {
    delete attempt.cancel;
    close();
    toastManager.add({
      type: "success",
      title: gt`Signed in to ${{ server: attempt.target.server }}`,
    });
  };
  const watch = async (attempt: Attempt, pasteError?: string) => {
    if (attempt !== current.current || !attempt.id) return;
    clearTimeout(attempt.timer);
    const result = await request({
      environmentId,
      input: { attemptId: attempt.id, action: "status" },
    });
    if (attempt !== current.current) return;
    if (result._tag === "Failure") {
      stop();
      setSignIn({
        phase: "failed",
        automatic: true,
        url: null,
        message: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    const { status } = result.value;
    if (status === "succeeded") return done(attempt);
    if (status === "pending" || status === "finishing") {
      // A browser callback already exchanging the code wins over a simultaneous paste.
      if (pasteError && status === "pending") {
        setSignIn((state) =>
          state?.phase === "finishing" ? { ...state, phase: "failed", message: pasteError } : state,
        );
      }
      clearTimeout(attempt.timer);
      attempt.timer = setTimeout(() => void watch(attempt), 1000);
      return;
    }
    const message =
      status === "expired"
        ? gt`Sign-in expired. Try again.`
        : status === "declined"
          ? gt`Access was denied. Try signing in again.`
          : status === "cancelled"
            ? gt`Sign-in was cancelled. Try again.`
            : (result.value.status === "failed" && result.value.detail) ||
              gt`Could not complete sign-in. Try again.`;
    delete attempt.cancel;
    stop();
    setSignIn({ phase: "failed", automatic: true, url: null, message });
  };
  const begin = async () => {
    const input = active ?? target;
    if (!input) return;
    stop();
    const attempt: Attempt = { target: input };
    current.current = attempt;
    setActive(input);
    setSignIn({ phase: "starting" });
    setCallbackUrl("");
    const result =
      "threadId" in input
        ? await startThread({ environmentId, input })
        : await startGateway({ environmentId, input });
    if (result._tag === "Failure") {
      if (attempt === current.current)
        setSignIn({
          phase: "failed",
          url: null,
          automatic: true,
          message: formatEnvironmentQueryError(result.cause, m),
        });
      return;
    }
    const { attemptId, authorizationUrl } = result.value;
    if (attemptId) {
      attempt.id = attemptId;
      attempt.cancel = () =>
        void request({ environmentId, input: { attemptId, action: "cancel" } });
    }
    // A close while discovery was in flight must also cancel the listener it just created.
    if (attempt !== current.current) return attempt.cancel?.();
    if (authorizationUrl === null) return done(attempt);
    setSignIn({ phase: "ready", url: authorizationUrl, automatic: !!attemptId });
    if (attemptId) void watch(attempt);
  };
  const finish = async (url: string) => {
    const attempt = current.current;
    const address = callbackUrl.trim();
    if (!attempt || !address) return;
    const { target: input } = attempt;
    setSignIn({ phase: "finishing", url, automatic: !!attempt.id });
    const result =
      "threadId" in input
        ? await finishThread({ environmentId, input: { ...input, callbackUrl: address } })
        : await finishGateway({ environmentId, input: { ...input, callbackUrl: address } });
    if (attempt !== current.current) return;
    if (result._tag === "Success") return done(attempt);
    const message = formatEnvironmentQueryError(result.cause, m);
    if (attempt.id) return watch(attempt, message);
    setSignIn({ phase: "failed", url, automatic: false, message });
  };
  const url = signIn !== null && signIn.phase !== "starting" ? signIn.url : null;

  const dialog = active && (
    <Dialog
      open={signIn !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Sign in to ${{ server: active.server }}`}</DialogTitle>
          <DialogDescription>
            {signIn && signIn.phase !== "starting" && !signIn.automatic ? (
              <T>
                Approve access in your browser. It then opens a page that may not load: copy that
                page's address and paste it here.
              </T>
            ) : (
              <T>
                Sign-in completes automatically after you approve access in your browser. If you
                sign in on another device, copy the address of the page that opens and paste it
                here.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {signIn?.phase === "starting" ? (
            <p className="text-sm text-muted-foreground">
              <T>Starting the sign-in…</T>
            </p>
          ) : null}
          {url !== null ? (
            <form
              id={formId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void finish(url);
              }}
            >
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void ensureLocalApi().shell.openExternal(url)}
                >
                  <ExternalLinkIcon aria-hidden />
                  <T>Open sign-in page</T>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => copyToClipboard(url)}>
                  {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  <T>Copy link</T>
                </Button>
              </div>
              <label className="grid gap-1.5 text-sm">
                <T>Address of the page your browser opened</T>
                <Input
                  // Browsers can hide `http://`, which the environment adds back.
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={callbackUrl}
                  maxLength={16_384}
                  disabled={signIn?.phase === "finishing"}
                  onChange={(event) => setCallbackUrl(event.target.value)}
                />
              </label>
            </form>
          ) : null}
          {signIn?.phase === "failed" ? (
            <p role="alert" className="mt-3 text-sm text-destructive-foreground">
              {signIn.message}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={close}>
            <T>Cancel</T>
          </Button>
          {url === null && signIn?.phase === "failed" ? (
            <Button onClick={() => void begin()}>
              <T>Try again</T>
            </Button>
          ) : (
            <Button
              type="submit"
              form={formId}
              disabled={
                url === null || signIn?.phase === "finishing" || callbackUrl.trim().length === 0
              }
            >
              <T>Finish sign-in</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  return { begin, dialog };
}
