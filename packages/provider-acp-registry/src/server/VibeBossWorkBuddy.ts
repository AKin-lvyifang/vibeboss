import { SKILL_MENTION_PATTERN } from "@t3tools/shared/composerInlineTokens";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as AcpSchema from "effect-acp/compat";
import type { AcpRegistrySettings } from "../settings.ts";

export function isWorkBuddy(settings: AcpRegistrySettings): boolean {
  return (
    settings.source === "local" &&
    /(?:^|[\\/])codebuddy(?:\.exe|\.cmd)?$/iu.test(settings.commandPath) &&
    settings.commandArgs.includes("--acp")
  );
}

// CodeBuddy dispatches a skill only when /name is the first word of the prompt.
function skillPrompt(text: string, names: ReadonlySet<string>): string {
  for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
    const name = match[2];
    if (!name || !names.has(name)) continue;
    const start = match.index + (match[1]?.length ?? 0);
    if (text[start] !== "$") continue;
    const before = text.slice(0, start).trimEnd();
    const after = text.slice(start + name.length + 1).trimStart();
    return [`/${name}`, before, after].filter(Boolean).join(" ");
  }
  return text;
}

export const makeWorkBuddySkills = Effect.fn("WorkBuddy.makeSkills")(function* (
  grace: Duration.Input,
) {
  const names = yield* SubscriptionRef.make<ReadonlySet<string> | undefined>(undefined);
  return {
    replace: (commands: ReadonlyArray<AcpSchema.AvailableCommand>) =>
      SubscriptionRef.set(
        names,
        new Set(
          commands
            .filter((command) => command._meta?.type === "skill")
            .map((command) => command.name),
        ),
      ),
    rewriteUserText: (text: string) => {
      if (!text.includes("$") || text.trimStart().startsWith("/")) return Effect.succeed(text);
      // The first prompt can beat the command update sent just after session/new.
      return SubscriptionRef.changes(names).pipe(
        Stream.filter((current) => current !== undefined),
        Stream.runHead,
        Effect.timeoutOption(grace),
        Effect.map(Option.flatten),
        Effect.map((current) => (Option.isSome(current) ? skillPrompt(text, current.value) : text)),
      );
    },
  };
});
