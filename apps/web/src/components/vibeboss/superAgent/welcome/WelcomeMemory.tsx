import {
  SUPER_AGENT_SETUP_STEPS,
  type SuperAgentChapter,
  type SuperAgentSetup,
  type SuperAgentSetupStep,
} from "@t3tools/contracts/vibebossSuperAgent";
import { part, plural, T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { TaskStepCheck } from "~/components/vibeboss/taskCards/parts";

import { useChapterLabels } from "../profile/profileLabels";
import css from "./superAgentWelcome.module.css";
import { useSetupFailureText } from "./superAgentWelcomeState";

const PERCENT = [6, 22, 38, 54, 80, 100];
const CHAPTERS: readonly SuperAgentChapter[] = ["about", "manner", "story"];

/** Everything was read and there was nothing in it. */
export const hasNoMemories = ({ finished, notes }: SuperAgentSetup) =>
  notes.length === 0 &&
  finished.filter(({ count }) => count === 0).length === SUPER_AGENT_SETUP_STEPS.length - 1;

function useSourceLabels(): Readonly<Record<"personal" | "rules" | "lessons", string>> {
  const gt = useGT();
  return {
    personal: gt`Personal memory`,
    rules: gt`Common rules`,
    lessons: gt`Pitfall memory`,
  };
}

function useCountText() {
  const gt = useGT();
  return (step: SuperAgentSetupStep, count: number | undefined) => {
    if (count === undefined) return null;
    if (count === 0) return gt({ context: "no memories of this kind" })`None`;
    return step === "projects"
      ? gt`${plural({ count }, { one: "1 project", other: part`${{ count }} projects` })}`
      : gt`${plural({ count }, { one: "1 item", other: part`${{ count }} items` })}`;
  };
}

function Steps({ setup }: { readonly setup: SuperAgentSetup }) {
  const gt = useGT();
  const countText = useCountText();
  const labels = {
    ...useSourceLabels(),
    projects: gt`Project memory`,
    saving: gt`Write the first memory`,
  };
  const done = setup.phase === "done";
  const finished = new Map(setup.finished.map(({ step, count }) => [step, count]));
  const current = done ? undefined : SUPER_AGENT_SETUP_STEPS.find((step) => !finished.has(step));
  return (
    <ol className={css.steps}>
      {SUPER_AGENT_SETUP_STEPS.map((step) => {
        const mark =
          done || finished.has(step)
            ? "done"
            : step !== current
              ? "none"
              : setup.phase === "failed"
                ? "failed"
                : "now";
        return (
          <li key={step} data-mark={mark}>
            {mark === "now" ? <Spinner size="md" tone="info" /> : <TaskStepCheck mark={mark} />}
            <span>{labels[step]}</span>
            <em>{countText(step, finished.get(step))}</em>
          </li>
        );
      })}
    </ol>
  );
}

const keyOf = (chapter: SuperAgentChapter, index: number) => `${chapter}:${index}`;
const notesOf = ({ notes }: SuperAgentSetup, chapter: SuperAgentChapter) =>
  notes.filter((note) => note.chapter === chapter);

function Notes({ setup }: { readonly setup: SuperAgentSetup }) {
  const chapters = useChapterLabels();
  const sources = useSourceLabels();
  // What was there when the page opened stands still; only new ones rise in.
  const [seen] = useState(
    () =>
      new Set(
        CHAPTERS.flatMap((chapter) =>
          notesOf(setup, chapter).map((_, index) => keyOf(chapter, index)),
        ),
      ),
  );
  if (hasNoMemories(setup)) return setup.phase === "done" ? null : <div className={css.bone} />;
  return CHAPTERS.map((chapter) => {
    const notes = notesOf(setup, chapter);
    if (notes.length === 0 && setup.phase === "done") return null;
    return (
      <div key={chapter}>
        <h3>{chapters[chapter]}</h3>
        {notes.length === 0 ? (
          <div className={css.awaited}>
            <div className={css.bone} />
          </div>
        ) : (
          <ul>
            {notes.map(({ text, source }, index) => {
              const key = keyOf(chapter, index);
              return (
                <li
                  key={key}
                  className={seen.has(key) ? undefined : css.rise}
                  style={{ animationDelay: `${index * 90}ms` }}
                >
                  <span dir="auto">{text}</span>
                  <small dir="auto">
                    {source.kind === "project" ? source.title : sources[source.kind]}
                  </small>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  });
}

export function WelcomeMemory(props: {
  readonly setup: SuperAgentSetup;
  readonly busy: boolean;
  readonly onStart: () => void;
  readonly onEnter: () => void;
}) {
  const { setup, busy } = props;
  const gt = useGT();
  const failureText = useSetupFailureText();
  const { phase } = setup;
  const percent =
    phase === "done" ? 100 : PERCENT[Math.min(setup.finished.length, PERCENT.length - 1)]!;
  return (
    <>
      <div className={css.progress} data-failed={phase === "failed" || undefined}>
        <div
          role="progressbar"
          aria-label={gt`Progress of the first memory`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <i style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
        <span>{percent}%</span>
      </div>
      <div className={css.columns} data-memory>
        <section>
          <Steps setup={setup} />
          {phase === "failed" && (
            <p className={css.failure} role="alert">
              {failureText(setup.failure ?? { reason: "failed" })}
            </p>
          )}
        </section>
        <section className={css.notes}>
          <Notes setup={setup} />
        </section>
      </div>
      <footer className={css.footer}>
        {phase === "failed" && (
          <>
            <Button variant="ghost-muted" disabled={busy} onClick={props.onEnter}>
              <T>Go in, finish later</T>
            </Button>
            <Button disabled={busy} onClick={props.onStart}>
              <T context="button after something failed">Retry</T>
            </Button>
          </>
        )}
        {phase === "done" && (
          <Button disabled={busy} onClick={props.onEnter}>
            <T>Get started</T>
          </Button>
        )}
      </footer>
    </>
  );
}
