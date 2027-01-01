import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SuperAgentState } from "@t3tools/contracts/vibebossSuperAgent";
import { T, useGT } from "gt-react";
import { WaypointsIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { ProjectMonogram } from "~/components/ProjectMonogram";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { deriveProjectIdentity } from "~/projectIdentity";

import css from "./superAgentWelcome.module.css";
import { useRecentProjects } from "./superAgentWelcomeState";
import { WelcomeTaskCard } from "./WelcomeTaskCard";

interface ShownProject {
  readonly key: string;
  readonly title: string;
  readonly icon: ReactNode;
}

/** Three of them: the user's latest, filled up with made-up ones. */
function useShownProjects(
  environmentId: EnvironmentId,
  superAgentProjectId: SuperAgentState["projectId"],
): ReadonlyArray<ShownProject> {
  const gt = useGT();
  const own = useRecentProjects(environmentId, superAgentProjectId).map((project) => ({
    key: project.id as string,
    title: project.title,
    icon: <ProjectFavicon project={project} className="size-4" />,
  }));
  const samples = [
    gt({ context: "name of a sample project" })`Mobile app`,
    gt({ context: "name of a sample project" })`Website`,
    gt({ context: "name of a sample project" })`Reports`,
  ].map((title) => {
    const { monogram, color } = deriveProjectIdentity(title);
    return { key: title, title, icon: <ProjectMonogram text={monogram} color={color} /> };
  });
  return [...own, ...samples].slice(0, 3);
}

function Wire(props: { readonly height: number; readonly all: string; readonly hot: string }) {
  return (
    <svg
      viewBox={`0 0 300 ${props.height}`}
      height={props.height}
      preserveAspectRatio="none"
      aria-hidden
    >
      <path d={props.all} />
      <path d={props.hot} data-hot />
    </svg>
  );
}

export function WelcomeIntro(props: {
  readonly environmentId: EnvironmentId;
  readonly superAgentProjectId: SuperAgentState["projectId"];
  readonly busy: boolean;
  readonly onNext: () => void;
}) {
  const projects = useShownProjects(props.environmentId, props.superAgentProjectId);
  return (
    <>
      <div className={css.columns}>
        <section>
          <h2>
            <T>Super Agent</T>
          </h2>
          <p>
            <T>
              The way in to all your projects. It decides which project a task belongs to, hands it
              to that project's lead and writes no code itself.
            </T>
          </p>
          <div className={css.route}>
            <div className={cn(css.bubble, css.rise)}>
              <T>Pasting images fails on my phone, have a look</T>
            </div>
            <Wire height={26} all="M150 0V26" hot="M150 0V26" />
            <div className={css.node} data-self>
              <WaypointsIcon aria-hidden />
              <T>Super Agent</T>
            </div>
            <Wire
              height={44}
              all="M150 0V44M150 0V16Q150 22 144 22H56Q50 22 50 28V44M150 0V16Q150 22 156 22H244Q250 22 250 28V44"
              hot="M150 0V16Q150 22 144 22H56Q50 22 50 28V44"
            />
            <div className={css.projects}>
              {projects.map(({ key, title, icon }, index) => (
                <div key={key} className={css.node} data-hit={index === 0 || undefined}>
                  {icon}
                  <span className="min-w-0 truncate" dir="auto">
                    {title}
                  </span>
                </div>
              ))}
            </div>
            <dl className={css.duties}>
              <div>
                <dt>
                  <T context="what the Super Agent does without asking">On its own</T>
                </dt>
                <dd>
                  <T>Hands out tasks, follows progress, remembers your habits</T>
                </dd>
              </div>
              <div>
                <dt>
                  <T context="what the Super Agent asks the user about">Asks you</T>
                </dt>
                <dd>
                  <T>Merging, releasing, deleting, spending money</T>
                </dd>
              </div>
              <div>
                <dt>
                  <T context="what the lead agent of each project does">Project leads</T>
                </dt>
                <dd>
                  <T>Plan, write code, check the result</T>
                </dd>
              </div>
            </dl>
          </div>
        </section>
        <section>
          <h2>
            <T>Task cards</T>
          </h2>
          <p>
            <T>
              Every task handed out gets a card. How far it is and whether you need to decide is all
              on it.
            </T>
          </p>
          <WelcomeTaskCard environmentId={props.environmentId} project={projects[0]!} />
        </section>
      </div>
      <footer className={css.footer}>
        <span>
          <T>Next, the memories you already have are sorted for it</T>
        </span>
        <Button disabled={props.busy} onClick={props.onNext}>
          <T context="go to the next page">Next</T>
        </Button>
      </footer>
    </>
  );
}
