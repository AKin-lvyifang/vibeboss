import type { AcpCommandSession } from "@t3tools/provider-acp/server/adapter";
import { isInsideMarkdownCode } from "@t3tools/shared/composerContextReferences";
import { matchInlineSkills, type InlineSkill } from "@t3tools/shared/inlineSkills";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as AcpSchema from "effect-acp/compat";
import type { AcpRegistrySettings } from "../settings.ts";

export function isWorkBuddy(settings: AcpRegistrySettings): boolean {
  return (
    settings.source === "local" &&
    /(?:^|[\\/])codebuddy(?:\.exe|\.cmd)?$/iu.test(settings.commandPath) &&
    settings.commandArgs.includes("--acp")
  );
}

interface SessionSkills {
  readonly skills: ReadonlyArray<InlineSkill>;
  readonly ready?: Deferred.Deferred<void>;
}

export function makeWorkBuddySkills(grace: Duration.Input) {
  // A restarted agent can reuse the same session id before it advertises a new list.
  const byRuntime = new WeakMap<AcpCommandSession["runtime"], Map<string, SessionSkills>>();
  const sessionsFor = (runtime: AcpCommandSession["runtime"]) => {
    let sessions = byRuntime.get(runtime);
    if (!sessions) {
      sessions = new Map<string, SessionSkills>();
      byRuntime.set(runtime, sessions);
    }
    return sessions;
  };

  return {
    replace: Effect.fn("WorkBuddy.replaceSkills")(function* (
      { runtime, sessionId }: AcpCommandSession,
      commands: ReadonlyArray<AcpSchema.AvailableCommand>,
    ) {
      const sessions = sessionsFor(runtime);
      const ready = sessions.get(sessionId)?.ready;
      const skills = commands.filter((command) => command._meta?.type === "skill");
      sessions.set(sessionId, { skills });
      if (ready) yield* Deferred.succeed(ready, undefined);
    }),
    rewriteUserText: Effect.fn("WorkBuddy.rewriteUserText")(function* (
      { runtime, sessionId }: AcpCommandSession,
      text: string,
      inlineContextLength = 0,
    ) {
      const userText = text.slice(inlineContextLength);
      if (!userText.includes("$") || userText.trimStart().startsWith("/")) return text;
      const sessions = sessionsFor(runtime);
      if (!sessions.has(sessionId)) {
        // An empty entry after timeout prevents a second wait without blocking late updates.
        const ready = Deferred.makeUnsafe<void>();
        sessions.set(sessionId, { skills: [], ready });
        yield* Deferred.await(ready).pipe(Effect.timeoutOption(grace));
      }
      for (const { start, skill } of matchInlineSkills(userText, sessions.get(sessionId)!.skills)) {
        if (userText[start] !== "$" || isInsideMarkdownCode(userText, start)) continue;
        return inlineContextLength === 0 && start === 0
          ? "/" + text.slice(1)
          : `/${skill.name} ${text}`;
      }
      return text;
    }),
  };
}
