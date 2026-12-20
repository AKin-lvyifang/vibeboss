import type { EnvironmentId, VibeBossTodayLogin } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { DoubaoIcon } from "../Icons";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useVibeBossTaskRefresh } from "./useVibeBossTaskRefresh";

const POLL_MS = 2000;

/**
 * Signs in to the Lark agent by QR code; VibeBoss runs its login and watches for the result.
 * Without Doubao Work on the computer there is no code to show, so it offers to install it here.
 */
export function TodayLoginDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly initial: VibeBossTodayLogin;
  readonly onClose: () => void;
  readonly onSignedIn: () => void;
}) {
  const gt = useGT();
  const read = useAtomCommand(vibeBossEnvironment.todayLogin, { reportFailure: false });
  const start = useAtomCommand(vibeBossEnvironment.startTodayLogin);
  const [login, setLogin] = useState(props.initial);
  const [starting, setStarting] = useState(false);
  const startRequest = useRef<AbortController | null>(null);
  const closed = useRef(false);
  const setupOnly = login.phase === "missing" || login.phase === "installing";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leave the server's sign-in running, while discarding the response to a closed view
  useEffect(() => () => startRequest.current?.abort(), []);

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    startRequest.current?.abort();
    props.onClose();
  };

  const accept = (next: VibeBossTodayLogin) => {
    if (closed.current || next.phase === "idle") return;
    setLogin(next);
    if (next.phase === "done") {
      toastManager.add({ type: "success", title: gt`Doubao Work is signed in` });
      props.onSignedIn();
      close();
    }
  };

  const begin = async (install: boolean) => {
    if (closed.current || startRequest.current !== null) return;
    const controller = new AbortController();
    startRequest.current = controller;
    setStarting(true);
    const result = await start(
      { environmentId: props.environmentId, input: install ? { install: true } : {} },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    startRequest.current = null;
    setStarting(false);
    if (result._tag === "Success") accept(result.value);
  };

  useVibeBossTaskRefresh({
    scope: props.environmentId,
    active: login.phase === "waiting" || login.phase === "installing",
    intervalMs: POLL_MS,
    refresh: async (signal) => {
      if (closed.current) return;
      const result = await read({ environmentId: props.environmentId, input: {} }, { signal });
      if (!signal.aborted && result._tag === "Success") accept(result.value);
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <DoubaoIcon className="size-5" />
              {setupOnly ? <T>Install Doubao Work</T> : <T>Sign in to Doubao Work</T>}
            </span>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col items-center gap-3 pb-2 text-center">
            {login.phase === "failed" ? (
              <div className="flex size-52 flex-col items-center justify-center gap-3 rounded-lg border text-sm">
                {login.message ?? gt`The QR code expired`}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={starting}
                  onClick={() => void begin(false)}
                >
                  <RefreshCwIcon />
                  <T>Refresh</T>
                </Button>
              </div>
            ) : login.phase === "missing" ? (
              <div className="flex size-52 flex-col items-center justify-center gap-3 rounded-lg border px-4 text-sm">
                <T>Doubao Work isn't on this computer yet.</T>
                <Button size="sm" disabled={starting} onClick={() => void begin(true)}>
                  <DownloadIcon />
                  <T>Download and install</T>
                </Button>
              </div>
            ) : login.phase === "installing" ? (
              <div className="flex size-52 flex-col items-center justify-center gap-3 rounded-lg border px-4 text-sm">
                <Spinner />
                <T>Downloading and installing…</T>
              </div>
            ) : login.qr ? (
              <img
                src={login.qr}
                alt={gt`Sign-in QR code`}
                className="size-52 rounded-lg border bg-white object-contain p-2"
              />
            ) : (
              <div className="grid size-52 place-items-center rounded-lg border">
                <Spinner />
              </div>
            )}
            <p className="text-sm">
              {login.phase === "missing" ? (
                <T>
                  KevinHarness installs it for you, about 50 MB. The sign-in code shows up next.
                </T>
              ) : login.phase === "installing" ? (
                <T>This takes a minute or two. You can close this; it keeps going.</T>
              ) : (
                <T>Scan with 豆包 on your phone and confirm</T>
              )}
            </p>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
