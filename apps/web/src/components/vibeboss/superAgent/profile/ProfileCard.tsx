import { SUPER_AGENT_ROBOTS, type SuperAgentRobot } from "@t3tools/contracts/vibebossSuperAgent";
import { useGT } from "gt-react";
import { CheckIcon, ShirtIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useRef, useState } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { PortalContainerContext } from "~/components/ui/portal-container";
import { LakeScene, PixelGlyph } from "./PixelPictures";
import { PixelRobot, type RobotPlay } from "./PixelRobot";
import type { PixelGlyphName } from "./pixelGlyphs";
import { LEVEL_UP_SPARKS } from "./profile.logic";
import { useRobotLabels } from "./profileLabels";
import styles from "./SuperAgentProfile.module.css";
import type { useLevelUp } from "./useLevelUp";

const SUPER_AGENT_NAME = "Super Agent";
const levelName = (level: number) => `Lv.${level}`;

/** The robot and the button beside it both open the four looks, and focus returns to either one. */
function Dresser({
  robot,
  firstChoice,
  play,
  disabled,
  portal,
  scene,
  effects,
  onSelect,
}: {
  readonly robot: SuperAgentRobot;
  readonly firstChoice: boolean;
  readonly play: RobotPlay;
  readonly disabled: boolean;
  readonly portal: HTMLElement | null;
  readonly scene: HTMLElement | null;
  /** Painted above the robot and below the button. */
  readonly effects: ReactNode;
  readonly onSelect: (robot: SuperAgentRobot) => void;
}) {
  const gt = useGT();
  const labels = useRobotLabels();
  // Wait for the subscription and the portal. Dismissing the chooser still works before a pick.
  const [opened, setOpen] = useState<boolean | null>(null);
  const open = opened ?? (firstChoice && !disabled && portal !== null && scene !== null);
  const currentRef = useRef<HTMLButtonElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            className={styles.actor}
            aria-label={gt`Change robot, now ${{ look: labels[robot] }}`}
          />
        }
      >
        <PixelRobot robot={robot} play={play} />
      </PopoverTrigger>
      {effects}
      <PopoverTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            className={styles.change}
            data-dressing={open ? "" : undefined}
            aria-label={gt`Change look`}
          />
        }
      >
        <ShirtIcon aria-hidden />
      </PopoverTrigger>
      <PortalContainerContext value={portal ?? undefined}>
        <PopoverPopup
          anchor={scene}
          // It starts 23px above the picture's lower edge.
          sideOffset={-23}
          collisionAvoidance={{ side: "none", align: "shift" }}
          padding="none"
          aria-label={gt`Choose a look`}
          initialFocus={currentRef}
        >
          <div className={styles.choices}>
            {SUPER_AGENT_ROBOTS.map((option) => (
              <button
                key={option}
                ref={option === robot ? currentRef : undefined}
                type="button"
                className={styles.choice}
                aria-pressed={option === robot}
                onClick={() => {
                  setOpen(false);
                  onSelect(option);
                }}
              >
                <PixelRobot robot={option} size={40} />
                {labels[option]}
                {option === robot ? <CheckIcon aria-hidden /> : null}
              </button>
            ))}
          </div>
        </PopoverPopup>
      </PortalContainerContext>
    </Popover>
  );
}

function Stat(props: {
  readonly glyph: PixelGlyphName;
  readonly label: string;
  readonly value: string | null;
}) {
  return (
    <div className={styles.stat}>
      <dt>
        <PixelGlyph name={props.glyph} className={styles.pixel} />
        {props.label}
      </dt>
      <dd>{props.value}</dd>
    </div>
  );
}

function LevelUpEffects({ level }: { readonly level: number }) {
  return (
    <>
      <div className={styles.burst} aria-hidden>
        {LEVEL_UP_SPARKS.map(({ dx, dy, delay }) => (
          <span
            key={`${dx}/${dy}`}
            className={styles.spark}
            style={
              {
                "--dx": `${dx}px`,
                "--dy": `${dy}px`,
                animationDelay: `${delay}ms`,
              } as CSSProperties
            }
          >
            <PixelGlyph name="flash" className="size-full" />
          </span>
        ))}
      </div>
      <div className={styles.gained} aria-hidden>
        {levelName(level)}
      </div>
    </>
  );
}

/** The left page: the lakeside, the robot, its level and the three numbers. */
export function ProfileCard({
  robot,
  firstChoice,
  play,
  standing,
  knownDays,
  wordCount,
  robotLocked,
  portal,
  onSelectRobot,
}: {
  readonly robot: SuperAgentRobot;
  readonly firstChoice: boolean;
  readonly play: RobotPlay;
  readonly standing: ReturnType<typeof useLevelUp>;
  readonly knownDays: number | null;
  readonly wordCount: number | null;
  readonly robotLocked: boolean;
  readonly portal: HTMLElement | null;
  readonly onSelectRobot: (robot: SuperAgentRobot) => void;
}) {
  const gt = useGT();
  const [scene, setScene] = useState<HTMLElement | null>(null);
  const { level, fill, finishedCards, step } = standing;
  return (
    <section className={styles.card} aria-labelledby="super-agent-profile-name">
      <div ref={setScene} className={styles.scene}>
        <LakeScene className={styles.landscape} />
        <Dresser
          robot={robot}
          firstChoice={firstChoice}
          play={play}
          disabled={robotLocked}
          portal={portal}
          scene={scene}
          onSelect={onSelectRobot}
          effects={
            step === "burst" && level !== null ? <LevelUpEffects level={level.level} /> : null
          }
        />
      </div>
      <div className={styles.numbers}>
        <h2 id="super-agent-profile-name" className={styles.name}>
          {SUPER_AGENT_NAME}
        </h2>
        <div className={styles.experience}>
          <strong>
            <PixelGlyph name="star" className={styles.pixel} />
            <span aria-live="polite" className={step === "burst" ? styles.levelUp : undefined}>
              {level === null ? null : levelName(level.level)}
            </span>
          </strong>
          <output>{level === null ? null : `${level.points} / ${level.target}`}</output>
        </div>
        <div
          className={styles.meter}
          role="progressbar"
          aria-label={gt({ context: "experience points toward the next level" })`Experience`}
          aria-valuenow={level?.points}
          aria-valuemax={level?.target}
        >
          <div
            className={styles.bar}
            data-filling={step === "fill" ? "" : undefined}
            style={{ transform: `scaleX(${fill})` }}
          />
        </div>
        <dl className={styles.stats}>
          <Stat
            glyph="heart"
            label={gt({
              context: "how long the user and the Super Agent have known each other",
            })`Known`}
            value={
              knownDays === null
                ? null
                : knownDays === 1
                  ? gt`1 day`
                  : gt`${{ count: knownDays }} days`
            }
          />
          <Stat
            glyph="trophy"
            label={gt({ context: "tasks the user and the Super Agent finished" })`Done together`}
            value={
              finishedCards === null
                ? null
                : finishedCards === 1
                  ? gt({ context: "finished tasks" })`1 task`
                  : gt({ context: "finished tasks" })`${{ count: finishedCards }} tasks`
            }
          />
          <Stat
            glyph="chat"
            label={gt({ context: "how many of the user's own words it understands" })`Your words`}
            value={
              wordCount === null
                ? null
                : gt({
                    context: "how many of the user's own words it understands",
                  })`${{ count: wordCount }}`
            }
          />
        </dl>
      </div>
      <div className={styles.spine} aria-hidden>
        <i className={styles.ring} />
        <i className={styles.ring} />
        <i className={styles.ring} />
        <i className={styles.ring} />
        <i className={styles.ring} />
        <i className={styles.ring} />
      </div>
    </section>
  );
}
