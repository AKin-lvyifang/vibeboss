import type { SuperAgentSetup, SuperAgentState } from "@t3tools/contracts/vibebossSuperAgent";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";

import { PixelRobot } from "../profile/PixelRobot";
import css from "./superAgentWelcome.module.css";
import { useSetupAction } from "./superAgentWelcomeState";
import { WelcomeIntro } from "./WelcomeIntro";
import { hasNoMemories, WelcomeMemory } from "./WelcomeMemory";

const ROBOT = { new: "idle", running: "think", failed: "oops", done: "done" } as const;

function useHeadline(setup: SuperAgentSetup): readonly [title: string, text: string] {
  const gt = useGT();
  switch (setup.phase) {
    case "new":
      return [
        gt`Just tell the Super Agent`,
        gt`No need to work out which project it is or who should do it`,
      ];
    case "running":
      return [
        gt`Preparing its first memory`,
        gt`Taken from the memories you already have, which stay as they are`,
      ];
    case "failed":
      return [gt`Stopped halfway`, gt`What was read is kept, and a retry goes on from here`];
    case "done":
      return hasNoMemories(setup)
        ? [gt`Ready to start`, gt`No earlier memories yet. It remembers more as you use it`]
        : [gt`The first memory is ready`, gt`You can change it later in Agent profile`];
  }
}

/** The first visit: what the Super Agent is, then how its first memory comes along. */
export function SuperAgentWelcome(props: {
  readonly environmentId: EnvironmentId;
  readonly state: Pick<SuperAgentState, "robot" | "projectId">;
  readonly setup: SuperAgentSetup;
  readonly leaving: boolean;
}) {
  const { environmentId, state, setup, leaving } = props;
  const gt = useGT();
  const { busy, run } = useSetupAction(environmentId, setup);
  const [title, text] = useHeadline(setup);
  const { phase } = setup;
  const intro = phase === "new";
  return (
    <section
      className={css.welcome}
      aria-label={gt`First visit to the Super Agent`}
      data-leaving={leaving || undefined}
      inert={leaving}
    >
      {/* Another page starts at its top, and only the introduction rises in. */}
      <div key={intro ? "intro" : "memory"} className={css.scroll}>
        <div className={css.page} data-intro={intro || undefined} data-memory={!intro || undefined}>
          <header className={css.head}>
            <div>
              <PixelRobot
                robot={state.robot}
                play={{ action: ROBOT[phase], id: phase, loop: phase !== "done" }}
              />
            </div>
            <div className="min-w-0">
              <h1>{title}</h1>
              <p>{text}</p>
            </div>
          </header>
          {intro ? (
            <WelcomeIntro
              environmentId={environmentId}
              superAgentProjectId={state.projectId}
              busy={busy}
              onNext={() => void run("start")}
            />
          ) : (
            <WelcomeMemory
              setup={setup}
              busy={busy}
              onStart={() => void run("start")}
              onEnter={() => void run("enter")}
            />
          )}
        </div>
      </div>
    </section>
  );
}

/** Above the composer, for a user who went in before the first memory was finished. */
export function WelcomeResumeBar(props: {
  readonly environmentId: EnvironmentId;
  readonly setup: SuperAgentSetup;
}) {
  const { busy, run } = useSetupAction(props.environmentId, props.setup);
  return (
    <div className={css.resume}>
      <span>
        <T>The first memory is not finished</T>
      </span>
      <Button size="card" variant="outline" disabled={busy} onClick={() => void run("start")}>
        <T context="go on with the first memory">Continue</T>
      </Button>
    </div>
  );
}
