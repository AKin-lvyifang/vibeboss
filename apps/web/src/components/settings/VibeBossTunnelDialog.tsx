import { T, useGT } from "gt-react";
import { useState } from "react";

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
import type { MobileAccess } from "./VibeBossMobileAccessProvider";

function TunnelForm(props: { readonly access: MobileAccess; readonly onClose: () => void }) {
  const gt = useGT();
  const { onClose } = props;
  const { state, busy, send } = props.access;
  const customDomain =
    state?.customDomain ?? (state?.route === "free" ? "" : (state?.domain ?? ""));
  const [domain, setDomain] = useState(customDomain);
  const [token, setToken] = useState("");
  const [failedAction, setFailedAction] = useState<"save" | "delete" | null>(null);
  const save = async () => {
    const ok = await send({
      action: "enable",
      domain,
      ...(token.trim() ? { token: token.trim() } : {}),
    });
    setToken("");
    if (ok) onClose();
    else setFailedAction("save");
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Cloudflare tunnel</T>
        </DialogTitle>
        <DialogDescription>
          {gt`In Cloudflare, set the domain’s service URL to ${{ origin: state?.localUrl ?? "" }}. While this computer is on, keep VibeBoss running to connect the tunnel automatically.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-sm">
              <T>Domain</T>
            </span>
            <Input
              value={domain}
              placeholder={gt`e.g. phone.example.com`}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setDomain(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm">
              <T>Tunnel token</T>
            </span>
            <Input
              type="password"
              autoComplete="new-password"
              value={token}
              placeholder={
                customDomain
                  ? gt`Leave blank to keep saved token`
                  : gt`Paste token only (no command)`
              }
              onChange={(event) => setToken(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            <T>Traffic passes through Cloudflare. Use a dedicated tunnel.</T>
          </p>
          {failedAction ? (
            <p role="alert" className="text-sm text-destructive">
              {failedAction === "delete"
                ? gt`Could not delete the configuration. Check file permissions on this computer and try again.`
                : state?.phase === "blocked"
                  ? gt`Organization policy does not allow remote access. Contact an administrator about phone access.`
                  : gt`Could not save tunnel settings. Check the domain, token, and system keychain, then try again.`}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        {customDomain || state?.phase === "storage-error" ? (
          <Button
            variant="destructive-outline"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (await send({ action: "forget" })) onClose();
              else setFailedAction("delete");
            }}
          >
            <T>Delete configuration</T>
          </Button>
        ) : null}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onClose()}>
          <T>Cancel</T>
        </Button>
        <Button
          size="sm"
          disabled={
            busy ||
            !domain.trim() ||
            (!customDomain && !token.trim()) ||
            !state?.localUrl ||
            state?.phase === "blocked"
          }
          onClick={() => void save()}
        >
          <T>Save and connect</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** The user's own Cloudflare tunnel. Each opening starts from what is saved. */
export function VibeBossTunnelDialog(props: {
  readonly access: MobileAccess;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-md">
        <TunnelForm access={props.access} onClose={() => props.onOpenChange(false)} />
      </DialogPopup>
    </Dialog>
  );
}
