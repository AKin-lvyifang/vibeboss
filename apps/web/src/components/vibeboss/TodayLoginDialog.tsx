import type { EnvironmentId, VibeBossTodayLogin } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { DoubaoIcon } from "../Icons";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

const POLL_MS = 2000;

/** Signs in to the Lark agent by QR code; VibeBoss runs its login and watches for the result. */
export function TodayLoginDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly initial: VibeBossTodayLogin;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
  readonly onSignedIn: () => void;
}) {
  const gt = useGT();
  const read = useAtomCommand(vibeBossEnvironment.todayLogin, { reportFailure: false });
  const [polled, setPolled] = useState<VibeBossTodayLogin | null>(null);
  const login = polled !== null && polled.phase !== "idle" ? polled : props.initial;

  const poll = useEffectEvent(async () => {
    const result = await read({ environmentId: props.environmentId, input: {} });
    if (result._tag !== "Success") return;
    setPolled(result.value);
    if (result.value.phase !== "done") return;
    toastManager.add({ type: "success", title: gt("Doubao Work is signed in") });
    props.onSignedIn();
    props.onClose();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sign-in runs on the server; poll it until it ends
  useEffect(() => {
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <DoubaoIcon className="size-5" />
              <T>Sign in to Doubao Work</T>
            </span>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col items-center gap-3 pb-2 text-center">
            {login.phase === "failed" ? (
              <div className="flex size-52 flex-col items-center justify-center gap-3 rounded-lg border text-sm">
                {login.message ?? gt("The QR code expired")}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setPolled(null);
                    props.onRefresh();
                  }}
                >
                  <RefreshCwIcon />
                  <T>Refresh</T>
                </Button>
              </div>
            ) : login.qr ? (
              <img
                src={login.qr}
                alt={gt("Sign-in QR code")}
                className="size-52 rounded-lg border bg-white object-contain p-2"
              />
            ) : (
              <div className="grid size-52 place-items-center rounded-lg border">
                <Spinner />
              </div>
            )}
            <p className="text-sm">
              <T>Scan with 豆包 on your phone and confirm</T>
            </p>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
