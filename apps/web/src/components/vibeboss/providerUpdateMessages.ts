import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { ServerProviderUpdateError } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

const isProviderUpdateError = Schema.is(ServerProviderUpdateError);

// The English text must match apps/server/src/provider/providerMaintenanceRunner.ts exactly.
const FIXED_MESSAGES = [
  msg("Waiting for another provider update to finish."),
  msg("Checking for the latest version"),
  msg("Waiting for running provider work to finish."),
  msg("Installing the latest version"),
  msg("Verifying the installed version"),
  msg("Provider updated."),
  msg("Already up to date."),
  msg("OpenCode CLI updated. Restart the configured local OpenCode server to use the new version."),
  msg(
    "Active turns or a running server are using this provider. Finish or stop them, then try updating again.",
  ),
  msg("Provider installation changed. Refresh and try again."),
  msg("Could not verify the latest provider version. Check the network connection and try again."),
  msg(
    "The latest provider version is incompatible with this VibeBoss release. Review provider settings.",
  ),
  msg(
    "This version is no longer recommended or this installer cannot install a specific version. Refresh provider settings.",
  ),
  msg("Update completed, but the expected provider version could not be verified."),
  msg("Update command completed, but VibeBoss could not verify the provider version."),
  msg("Update command completed, but VibeBoss still detects an outdated provider version."),
  msg("Update command failed."),
  msg("Update command failed to run."),
  msg("Update stopped before it finished."),
  msg("Could not configure Homebrew download timeouts."),
  msg("An update is already running for this provider."),
  msg("This provider does not support one-click updates."),
];

const DETAILED_MESSAGES: ReadonlyArray<
  readonly [RegExp, (resolve: MessageResolver, first: string, second: string) => string]
> = [
  [/^Running (.+)$/s, (resolve, command) => resolve(msg`Running ${{ command }}`)],
  [
    /^Update command exited with code (-?\d+)\.$/,
    (resolve, code) => resolve(msg`Update command exited with code ${{ code }}.`),
  ],
  [
    /^Update command exited with code (-?\d+): (.+)$/s,
    (resolve, code, reason) =>
      resolve(msg`Update command exited with code ${{ code }}: ${{ reason }}`),
  ],
  [
    /^Update command failed: (.+)$/s,
    (resolve, reason) => resolve(msg`Update command failed: ${{ reason }}`),
  ],
  [
    /^Update command completed, but the provider cannot start: (.+)$/s,
    (resolve, reason) =>
      resolve(msg`Update command completed, but the provider cannot start: ${{ reason }}`),
  ],
];

/** Localizes the server's update status text; installer output and unknown text pass through. */
export function providerUpdateMessage(message: string, resolve: MessageResolver = mSource): string {
  const fixed = FIXED_MESSAGES.find((candidate) => mSource(candidate) === message);
  if (fixed !== undefined) return resolve(fixed);
  for (const [pattern, format] of DETAILED_MESSAGES) {
    const match = pattern.exec(message);
    if (match) return format(resolve, match[1] ?? "", match[2] ?? "");
  }
  return message;
}

export function providerUpdateErrorMessage(
  error: unknown,
  resolve: MessageResolver = mSource,
): string | null {
  if (isProviderUpdateError(error)) {
    const reason = providerUpdateMessage(error.reason, resolve);
    if (reason !== error.reason) return reason;
  }
  return thrownErrorMessage(error, resolve);
}
