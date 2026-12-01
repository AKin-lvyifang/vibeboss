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

/** Each user signs in to Lark and pastes their own server address; VibeBoss ships none. */
export function LarkMcpDialog(props: {
  agent: string;
  onClose: () => void;
  onInstall: (url: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = /^https:\/\/\S+$/.test(url.trim());
  const submit = async () => {
    setBusy(true);
    const done = await props.onInstall(url.trim());
    setBusy(false);
    if (done) props.onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{gt("Connect Lark MCP to {agent}", { agent: props.agent })}</DialogTitle>
          <DialogDescription>
            <T>Create a remote MCP server in Lark, then paste its address here.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            autoFocus
            value={url}
            placeholder="https://"
            aria-label={gt("MCP address")}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && valid && !busy) void submit();
            }}
          />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!valid || busy} onClick={() => void submit()}>
            <T>Connect</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
