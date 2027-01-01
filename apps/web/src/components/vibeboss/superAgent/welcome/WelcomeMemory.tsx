import {
  SUPER_AGENT_SETUP_STEPS,
  type SuperAgentChapter,
  type SuperAgentSetup,
  type SuperAgentSetupStep,
} from "@t3tools/contracts/vibebossSuperAgent";
import { part, plural, T, useGT } from "gt-react";
import { useState } from "react";

import ChatMarkdown from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { TaskStepCheck } from "~/components/vibeboss/taskCards/parts";

import { useChapterLabels } from "../profile/profileLabels";
import css from "./superAgentWelcome.module.css";
import { useSetupFailureText } from "./superAgentWelcomeState";

/** Reading takes a moment. Writing the two parts is what takes the time. */
const READ_PERCENT = 8;
const PART_PERCENT = 30;

/** Everything was read and there was nothing in it. */
export const hasNoMemories = ({ finished, notes }: SuperAgentSetup) =>
  notes.length === 0 &&
  finished.filter(({ count }) => count === 0).length === SUPER_AGENT_SETUP_STEPS.length - 1;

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
    personal: gt`Personal memory`,
    rules: gt`Common rules`,
    lessons: gt`Pitfall memory`,
    projects: gt`Project memory`,
    saving: gt`Sum it up`,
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

/** What it wrote, as one document: how it works, then what the two did together. */
function Notes({ setup }: { readonly setup: SuperAgentSetup }) {
  const chapters = useChapterLabels();
  const textOf = (chapter: SuperAgentChapter) =>
    setup.notes.filter((note) => note.chapter === chapter).map((note) => note.text);
  const stories = textOf("story");
  const parts = [
    { chapter: "manner", text: textOf("manner").join("\n\n") },
    {
      chapter: "story",
      text:
        stories.length === 0
          ? ""
          : `## ${chapters.story}\n${stories.map((story) => `- ${story}`).join("\n")}`,
    },
  ] as const;
  // What was there when the page opened stands still; only a new part rises in.
  const [seen] = useState(
    () => new Set(parts.filter(({ text }) => text !== "").map(({ chapter }) => chapter)),
  );
  return parts.map(({ chapter, text }) =>
    text === "" ? (
      setup.phase === "done" ? null : (
        <div key={chapter} className={css.awaited} aria-hidden>
          <div className={css.bone} />
          <div className={css.bone} />
          <div className={css.bone} />
        </div>
      )
    ) : (
      <div key={chapter} className={seen.has(chapter) ? undefined : css.rise}>
        <ChatMarkdown text={text} cwd={undefined} />
      </div>
    ),
  );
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
  const empty = phase === "done" && hasNoMemories(setup);
  const percent =
    phase === "done"
      ? 100
      : 2 +
        setup.finished.length * READ_PERCENT +
        new Set(setup.notes.map((note) => note.chapter)).size * PART_PERCENT;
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
        {empty ? null : (
          <section
            className={css.notes}
            // A long document scrolls, so the keyboard has to reach it.
            tabIndex={0}
            aria-label={gt`Agent profile`}
          >
            <Notes setup={setup} />
          </section>
        )}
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
