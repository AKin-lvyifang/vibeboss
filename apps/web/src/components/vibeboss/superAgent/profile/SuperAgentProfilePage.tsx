import type { SuperAgentLevel, SuperAgentRobot } from "@t3tools/contracts/vibebossSuperAgent";
import type { TaskCardRef } from "@t3tools/contracts/vibebossTaskCards";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon, HistoryIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import type { RobotPlay } from "./PixelRobot";
import type { ProfileChapters } from "./profile.logic";
import { ProfileCard } from "./ProfileCard";
import { ProfileHistoryDialog, type ProfileHistory } from "./ProfileHistoryDialog";
import { type PassageSave, ProfileJournal } from "./ProfileJournal";
import type { RobotAction } from "./robot";
import type { TaskArchive } from "./StoryChapter";
import styles from "./SuperAgentProfile.module.css";
import { useLevelUp } from "./useLevelUp";

export interface SuperAgentProfilePageProps {
  readonly robot: SuperAgentRobot;
  readonly firstChoice: boolean;
  /** Null until it arrives. A higher level than the one shown plays the level up. */
  readonly level: SuperAgentLevel | null;
  /** Null until it arrives. The page then shows the pictures without numbers or text. */
  readonly profile: {
    readonly finishedCards: number;
    readonly knownDays: number;
    readonly words: readonly string[];
    readonly chapters: ProfileChapters;
  } | null;
  readonly problem: string | null;
  readonly history: ProfileHistory;
  readonly onRetry: () => void;
  readonly onOpenHistory: () => void;
  /** Opens the task's own details dialog. */
  readonly onOpenTask: (ref: TaskCardRef) => void;
  readonly archive: TaskArchive;
  /** Null where this connection may only read. */
  readonly onSelectRobot: ((robot: SuperAgentRobot) => void) | null;
  readonly onSavePassage: ((save: PassageSave) => Promise<boolean>) | null;
  readonly onUndo: ((changeId: string) => Promise<void>) | null;
}

/** The Super Agent's notebook. Shows what it is given and reports what the user does. */
export function SuperAgentProfilePage(props: SuperAgentProfilePageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { profile } = props;
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [play, setPlay] = useState<RobotPlay & { readonly id: number }>({ action: "idle", id: 0 });
  const perform = (action: RobotAction) => setPlay((last) => ({ action, id: last.id + 1 }));
  const standing = useLevelUp(props.level, profile?.finishedCards ?? null, () => perform("done"));
  const { onSelectRobot } = props;

  return (
    <div className={cn(styles.palette, styles.page)}>
      <WorkspacePageHeader electron={isElectron} className={styles.header}>
        <h1>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Back to the Super Agent`}
            onClick={() => void navigate({ to: "/super-agent" })}
          >
            <ArrowLeftIcon aria-hidden />
          </Button>
          {gt`Agent profile`}
        </h1>
        <Button
          variant="ghost-muted"
          aria-haspopup="dialog"
          onClick={() => {
            setHistoryOpen(true);
            props.onOpenHistory();
          }}
        >
          <HistoryIcon aria-hidden />
          {gt({ context: "edits to the Super Agent's profile" })`Change history`}
        </Button>
      </WorkspacePageHeader>
      <div className={styles.main}>
        <section className={styles.book} aria-label={gt`Super Agent profile`}>
          <ProfileCard
            robot={props.robot}
            firstChoice={props.firstChoice}
            play={play}
            standing={standing}
            knownDays={profile?.knownDays ?? null}
            wordCount={profile?.words.length ?? null}
            robotLocked={onSelectRobot === null}
            portal={portal}
            onSelectRobot={(robot) => {
              perform(robot === "nightcap" ? "sleep" : "done");
              if (props.firstChoice || robot !== props.robot) onSelectRobot?.(robot);
            }}
          />
          <ProfileJournal
            chapters={profile?.chapters ?? null}
            words={profile?.words ?? []}
            problem={props.problem}
            onRetry={props.onRetry}
            onSavePassage={props.onSavePassage}
            onStartEdit={() => perform("think")}
            onSaved={() => perform("send")}
            onOpenTask={props.onOpenTask}
            archive={props.archive}
          />
        </section>
      </div>
      <div ref={setPortal} />
      <ProfileHistoryDialog
        open={historyOpen}
        history={props.history}
        onOpenChange={setHistoryOpen}
        onRetry={props.onOpenHistory}
        onUndo={props.onUndo}
      />
    </div>
  );
}
