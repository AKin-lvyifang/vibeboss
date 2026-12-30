import type { AcpCommandSession } from "@t3tools/provider-acp/server/adapter";
import { isInsideMarkdownCode } from "@t3tools/shared/composerContextReferences";
import { matchInlineSkills, type InlineSkill } from "@t3tools/shared/inlineSkills";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as AcpSchema from "effect-acp/compat";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";

export function workBuddyCommandSkills(settings: AcpRegistrySettings) {
  return settings.source === "local" &&
    /(?:^|[\\/])codebuddy(?:\.exe|\.cmd)?$/iu.test(settings.commandPath) &&
    settings.commandArgs.includes("--acp")
    ? makeWorkBuddySkills
    : undefined;
}

const isSkill = (command: AcpSchema.AvailableCommand) => command._meta?.type === "skill";

/**
 * CodeBuddy advertises its bundled commands first and sends the full list again once it has
 * read the skills installed on this computer, so the first list never contains them.
 */
const advertisesInstalledSkills = (commands: ReadonlyArray<AcpSchema.AvailableCommand>) =>
  commands.some((command) => isSkill(command) && command._meta?.isBuiltIn !== true);

interface SessionSkills {
  skills: ReadonlyArray<InlineSkill>;
  /** Installed skills have arrived, or a message already waited for them. */
  readonly settled: Deferred.Deferred<void>;
}

function makeWorkBuddySkills(grace: Duration.Input) {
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
  const sessionFor = ({ runtime, sessionId }: AcpCommandSession) => {
    const sessions = sessionsFor(runtime);
    let session = sessions.get(sessionId);
    if (!session) {
      session = { skills: [], settled: Deferred.makeUnsafe<void>() };
      sessions.set(sessionId, session);
    }
    return session;
  };

  return {
    isSkill,
    isComplete: advertisesInstalledSkills,
    replace: Effect.fn("WorkBuddy.replaceSkills")(function* (
      commandSession: AcpCommandSession,
      commands: ReadonlyArray<AcpSchema.AvailableCommand>,
    ) {
      const session = sessionFor(commandSession);
      session.skills = commands.filter(isSkill);
      if (advertisesInstalledSkills(commands)) yield* Deferred.succeed(session.settled, undefined);
    }),
    rewriteUserText: Effect.fn("WorkBuddy.rewriteUserText")(function* (
      commandSession: AcpCommandSession,
      text: string,
      inlineContextLength = 0,
    ) {
      const userText = text.slice(inlineContextLength);
      if (!userText.includes("$") || userText.trimStart().startsWith("/")) return text;
      const session = sessionFor(commandSession);
      const mentioned = () =>
        matchInlineSkills(userText, session.skills).find(
          ({ start }) => userText[start] === "$" && !isInsideMarkdownCode(userText, start),
        );
      let mention = mentioned();
      if (!mention) {
        yield* Deferred.await(session.settled).pipe(Effect.timeoutOption(grace));
        // Only the first message waits; a later update still replaces the skills.
        yield* Deferred.succeed(session.settled, undefined);
        mention = mentioned();
      }
      if (!mention) return text;
      return inlineContextLength === 0 && mention.start === 0
        ? "/" + text.slice(1)
        : `/${mention.skill.name} ${text}`;
    }),
  };
}
