import type { SourceControlSignInPrompt } from "@t3tools/contracts/sourceControl";
import { msg, T, useGT, Var } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";

/** The device code, one cell per character, as GitHub prints it. */
function DeviceCode(props: { readonly code: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1 font-mono text-lg font-medium">
      <span className="sr-only">{props.code}</span>
      {Array.from(props.code, (char, index) =>
        char === "-" ? (
          <span key={index} aria-hidden className="px-0.5 text-muted-foreground">
            –
          </span>
        ) : (
          <span
            key={index}
            aria-hidden
            className="grid h-10 w-8 place-items-center rounded-md border border-border bg-background shadow-xs"
          >
            {char}
          </span>
        ),
      )}
    </div>
  );
}

/** A sign-in waiting for approval: the code to enter, and the page to enter it on. */
export function SourceControlSignInCode({
  prompt: waiting,
  cancel,
}: {
  readonly prompt: SourceControlSignInPrompt;
  /** Set where the page itself says what it waits for: drops the status line for a way out. */
  readonly cancel?: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const expiryTime = formatShortTimestamp(
    new Date(waiting.expiresAt).toISOString(),
    timestampFormat,
  );
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "sign-in code",
      unavailableMessage: msg("Clipboard API is unavailable while copying sign-in code."),
      failureMessage: msg("Failed to copy sign-in code to the clipboard."),
    },
  });
  const code = (
    <div className="flex min-w-0 items-center gap-2">
      <DeviceCode code={waiting.userCode} />
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={isCopied ? gt`Copied` : gt`Copy code`}
        onClick={() => copyToClipboard(waiting.userCode, undefined)}
      >
        {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
  const open = (
    <Button
      size="sm"
      render={<a href={waiting.verificationUri} target="_blank" rel="noreferrer noopener" />}
      onClick={() => copyToClipboard(waiting.userCode, undefined)}
    >
      <T>Copy code & open GitHub</T>
      <ExternalLinkIcon aria-hidden className="size-3.5" />
    </Button>
  );
  if (cancel)
    return (
      <div className="@container/code">
        <div className="flex flex-col gap-4 @2xl/code:flex-row @2xl/code:items-center @2xl/code:justify-between">
          {code}
          <div className="flex flex-col gap-2 @2xl/code:flex-row">
            {open}
            <Button size="sm" variant="ghost" onClick={cancel}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      </div>
    );
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-6">
      {code}
      <div className="grid gap-2 sm:justify-items-end">
        {open}
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          <T>
            Waiting for approval · code expires at <Var>{expiryTime}</Var>
          </T>
        </p>
      </div>
    </div>
  );
}
