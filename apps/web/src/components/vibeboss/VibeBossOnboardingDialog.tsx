/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboarding.css, which mirrors the approved comic demo. */
/* oxlint-disable react/no-array-index-key -- Panels, bubbles and sound-effect letters are fixed per chapter and never reorder. */
import { Dialog as DialogPrimitive } from "@animate-ui/react/primitives/base-ui/dialog";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  BlocksIcon,
  BookMarkedIcon,
  BookOpenTextIcon,
  ChevronLeftIcon,
  ChevronsRightIcon,
  CircleCheckIcon,
  ListChecksIcon,
  ListIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Dialog, DialogPortal } from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  CHAPTER_COUNT,
  OFFER_ART_IDS,
  panelArtUrl,
  panelStyle,
  STAR_STYLES,
} from "./VibeBossOnboarding.layout";
import { useOnboardingChapters, type OnboardingChapter } from "./VibeBossOnboardingChapters";
import { OnboardingActionPage } from "./VibeBossOnboardingActions";
import { useSkipOnboardingTeam } from "./VibeBossOnboardingTeam";
import {
  bindOnboardingAgents,
  closeOnboarding,
  leaveOnboardingForSettings,
  useOnboardingStore,
  type OnboardingScreen,
} from "./VibeBossOnboardingStore";
import "./VibeBossOnboarding.css";
import "./VibeBossOnboardingActions.css";

const LAST_CHAPTER = CHAPTER_COUNT - 1;
const FIRST_ADVANCED = 4;
const isAdvanced = (chapter: number) => chapter >= FIRST_ADVANCED && chapter < LAST_CHAPTER;

interface ReaderState {
  readonly chapter: number;
  /** "offer" is the choice between the advanced chapters and the first project; "task" is a
   * chapter's action page. */
  readonly screen: OnboardingScreen;
  /** Whether the reader chose the advanced chapters; null until asked. */
  readonly advanced: boolean | null;
  readonly backwards: boolean;
  /** Bumped by Replay to rerun the panel animations. */
  readonly take: number;
}

const asStyle = (vars: Record<string, string>) => vars as CSSProperties;

/** The quick-start comic: one page per chapter, with a fork after the basics. */
export function VibeBossOnboardingDialog({ startChapter }: { readonly startChapter: number }) {
  const gt = useGT();
  const chapters = useOnboardingChapters();
  const startScreen = useOnboardingStore((store) => store.startScreen);
  const keptAdvanced = useOnboardingStore((store) => store.advanced);
  const [state, setState] = useState<ReaderState>({
    chapter: startChapter,
    screen: startScreen,
    advanced: isAdvanced(startChapter) ? true : keptAdvanced,
    backwards: false,
    take: 0,
  });
  const skipTeam = useSkipOnboardingTeam();
  const coreRef = useRef<HTMLDivElement>(null);
  const paused = useWindowInactive();

  const show = (next: Partial<ReaderState>) => {
    // Moving past the team chapter without confirming it keeps the recommended team.
    if ((next.chapter ?? 0) > 2 || next.screen === "offer") skipTeam();
    setState((current) => ({ ...current, backwards: false, ...next, take: current.take + 1 }));
    coreRef.current?.scrollTo({ top: 0 });
  };
  const close = () => {
    skipTeam();
    closeOnboarding();
  };
  const goToChapter = (chapter: number, backwards = false) => {
    if (chapter === 1) bindOnboardingAgents();
    show({
      chapter,
      screen: "book",
      backwards,
      ...(isAdvanced(chapter) ? { advanced: true } : {}),
    });
  };
  // The first chapter's button turns the page; every other one opens the chapter's action page.
  const openAction = () => {
    if (state.chapter === 0) goToChapter(1);
    else show({ screen: "task" });
  };
  const finishAction = () => {
    const { chapter } = state;
    if (chapter === LAST_CHAPTER) close();
    else if (chapter === FIRST_ADVANCED - 1) show({ screen: "offer" });
    else goToChapter(chapter + 1);
  };
  const back = () => {
    const { chapter, screen, advanced } = state;
    if (screen === "task") goToChapter(chapter, true);
    else if (screen === "offer") goToChapter(FIRST_ADVANCED - 1, true);
    else if (chapter === FIRST_ADVANCED || (chapter === LAST_CHAPTER && advanced === false))
      show({ screen: "offer", backwards: true });
    else if (chapter > 0) goToChapter(chapter - 1, true);
  };
  const skipAdvanced = () => show({ chapter: LAST_CHAPTER, screen: "book", advanced: false });
  const chapter = chapters[state.chapter]!;

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPortal>
        <DialogPrimitive.Viewport className="vb-onb" data-paused={paused ? "" : undefined}>
          <div className="vb-onb-rays" aria-hidden="true" />
          <div className="vb-onb-stars" aria-hidden="true">
            {STAR_STYLES.map((style, index) => (
              <i key={index} style={asStyle(style)} />
            ))}
          </div>
          <DialogPrimitive.Popup className="vb-onb-reader" initialFocus={coreRef}>
            {/* Focus starts on the page, not a header button, so no tooltip opens with the comic. */}
            <div ref={coreRef} className="vb-onb-core" tabIndex={-1}>
              {state.screen === "task" ? (
                <OnboardingActionPage
                  key={state.chapter}
                  chapter={state.chapter}
                  onBack={back}
                  onDone={finishAction}
                  onSkipInstall={() => goToChapter(2)}
                  onLeaveForSettings={() =>
                    leaveOnboardingForSettings(state.chapter, "task", state.advanced)
                  }
                />
              ) : state.screen === "offer" ? (
                <OfferPage
                  onLearn={() => goToChapter(FIRST_ADVANCED)}
                  onSkip={skipAdvanced}
                  onBack={back}
                />
              ) : (
                <>
                  <header className="bookhead">
                    <span className="slashes" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    <DialogPrimitive.Title render={<h1 />}>{chapter.title}</DialogPrimitive.Title>
                    <span className="grow min-w-0 flex-1" />
                    <span className="kicker">
                      <BookOpenTextIcon aria-hidden="true" />
                      <T>Quick start</T>
                    </span>
                    <ContentsMenu
                      chapters={chapters}
                      current={state.chapter}
                      onPick={(picked) =>
                        picked === "offer" ? show({ screen: "offer" }) : goToChapter(picked)
                      }
                    />
                    <IconButton label={gt`Replay this chapter`} onClick={() => show({})}>
                      <RotateCcwIcon />
                    </IconButton>
                    <CloseButton onClose={close} />
                  </header>
                  <ChapterPanels
                    key={state.take}
                    chapterIndex={state.chapter}
                    chapter={chapter}
                    backwards={state.backwards}
                    onAction={openAction}
                  />
                  <footer className="bookfoot">
                    {state.chapter > 0 ? (
                      <button type="button" className="prev" onClick={back}>
                        <ChevronLeftIcon aria-hidden="true" />
                        <T>Previous</T>
                      </button>
                    ) : (
                      <span className="prev" />
                    )}
                    <ChapterProgress chapter={state.chapter} />
                    <span className="nextref">
                      {state.chapter === 1 ? (
                        <button type="button" onClick={() => goToChapter(2)}>
                          <T>Skip install</T>
                          <ChevronsRightIcon aria-hidden="true" />
                        </button>
                      ) : isAdvanced(state.chapter) ? (
                        <button type="button" onClick={skipAdvanced}>
                          <T>Skip advanced</T>
                          <ChevronsRightIcon aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  </footer>
                  {state.chapter === 6 ? (
                    <p className="welcome-note">
                      <T>
                        Doubao Work is optional. It helps if you use Feishu; everything else works
                        without it.
                      </T>
                    </p>
                  ) : null}
                </>
              )}
            </div>
            {state.screen === "book" ? null : <CloseButton exit onClose={close} />}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPortal>
    </Dialog>
  );
}

function ChapterPanels({
  chapterIndex,
  chapter,
  backwards,
  onAction,
}: {
  readonly chapterIndex: number;
  readonly chapter: OnboardingChapter;
  readonly backwards: boolean;
  readonly onAction: () => void;
}) {
  const count = chapter.panels.length;
  return (
    <div className={cn("panes", backwards && "rev")}>
      {chapter.panels.map((bubbles, index) => {
        const last = index === count - 1;
        const { artId, style, outline, viewBox, sfx } = panelStyle(chapterIndex, index, count);
        const sound = chapter.sounds[index] ?? "";
        return (
          <article
            key={index}
            className={cn("pane", last && "last")}
            data-frame={artId}
            style={asStyle(style)}
          >
            <div className="scene">
              <img className="art" src={panelArtUrl(artId)} alt="" decoding="async" />
              {last ? <i className="glint" /> : null}
            </div>
            <div className="no">
              <span>{index + 1}</span>
            </div>
            {sfx !== null && sound !== "" ? (
              <div className="sfx" aria-hidden="true" style={asStyle(sfx.style)}>
                {Array.from(sound).map((character, position) => (
                  <span key={position}>{character}</span>
                ))}
              </div>
            ) : null}
            <div className="caption">
              {bubbles.map((bubble, position) => (
                <div key={position} className="say">
                  {bubble}
                </div>
              ))}
              {last ? (
                <button type="button" className="go" onClick={onAction}>
                  <span>{chapter.cta}</span>
                  <ArrowRightIcon aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <svg aria-hidden="true" className="stroke" viewBox={viewBox} preserveAspectRatio="none">
              <polygon points={outline} />
            </svg>
          </article>
        );
      })}
    </div>
  );
}

function ChapterProgress({ chapter }: { readonly chapter: number }) {
  const gt = useGT();
  const basics = chapter < FIRST_ADVANCED;
  const group =
    chapter === LAST_CHAPTER
      ? gt`Last step`
      : basics
        ? gt({ context: "onboarding chapter group" })`Basics`
        : gt({ context: "onboarding chapter group" })`Advanced`;
  const position = basics ? chapter + 1 : chapter - FIRST_ADVANCED + 1;
  const total = basics ? FIRST_ADVANCED : LAST_CHAPTER - FIRST_ADVANCED;
  return (
    <div className="count">
      <strong>{group}</strong>
      {chapter === LAST_CHAPTER ? null : (
        <>
          <div className="steps" aria-hidden="true">
            {Array.from({ length: total }, (_, step) => (
              <i
                key={step}
                className={step === position - 1 ? "now" : step < position - 1 ? "past" : ""}
              />
            ))}
          </div>
          <span>
            <strong>{position}</strong> / {total}
          </span>
        </>
      )}
    </div>
  );
}

// The demo's contents list: the fork page sits between the basics and the advanced chapters.
const CONTENTS: ReadonlyArray<readonly [mark: string, target: number | "offer"]> = [
  ["0", 0],
  ["1", 1],
  ["2", 2],
  ["3", 3],
  ["?", "offer"],
  ["A", 4],
  ["B", 5],
  ["C", 6],
  ["终", 7],
];

function ContentsMenu({
  chapters,
  current,
  onPick,
}: {
  readonly chapters: ReadonlyArray<OnboardingChapter>;
  readonly current: number;
  readonly onPick: (target: number | "offer") => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={<MenuTrigger render={<button type="button" className="ib" />} />}
          aria-label={gt`Contents`}
        >
          <ListIcon aria-hidden="true" />
        </TooltipTrigger>
        <TooltipPopup>{gt`Contents`}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        {CONTENTS.map(([mark, target]) => (
          <MenuItem key={mark} onClick={() => onPick(target)}>
            <span className="min-w-5.5 text-muted-foreground tabular-nums">{mark}</span>
            <span className={cn("flex-1", target === current && "font-semibold")}>
              {target === "offer" ? gt`Advanced choice` : chapters[target]!.label}
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function CloseButton({
  exit = false,
  onClose,
}: {
  readonly exit?: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  return (
    <IconButton label={gt`Close the onboarding guide`} exit={exit} onClick={onClose}>
      <XIcon />
    </IconButton>
  );
}

function IconButton({
  label,
  exit = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly exit?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" className={cn("ib", exit && "exit")} onClick={onClick} />}
        aria-label={label}
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function OfferPage({
  onLearn,
  onSkip,
  onBack,
}: {
  readonly onLearn: () => void;
  readonly onSkip: () => void;
  readonly onBack: () => void;
}) {
  return (
    <div className="optionpage">
      <div className="stack" aria-hidden="true">
        {OFFER_ART_IDS.map((id, index) => (
          <div key={id} style={asStyle({ "--delay": `${index * 0.11}s` })}>
            <img src={panelArtUrl(id)} alt="" decoding="async" />
          </div>
        ))}
      </div>
      <div className="task">
        <div className="picked">
          <CircleCheckIcon aria-hidden="true" />
          <T>Basics complete</T>
        </div>
        <DialogPrimitive.Title render={<h2 />}>
          <T>Keep going with advanced features</T>
        </DialogPrimitive.Title>
        <div className="summary">
          <OfferRow icon={<BlocksIcon />} title={<T>Install built-in skills</T>}>
            <T>Interface design, document writing, PRDs and Feishu teamwork</T>
          </OfferRow>
          <OfferRow
            icon={<BookMarkedIcon />}
            title={<T context="onboarding offer row">Meet memory and the knowledge base</T>}
          >
            <T>Remember your habits and keep project conclusions</T>
          </OfferRow>
          <OfferRow icon={<ListChecksIcon />} title={<T>Set up the Today page</T>}>
            <T>Collect Feishu message to-dos and your Mac schedule</T>
          </OfferRow>
        </div>
        <div className="taskfoot">
          <button type="button" className="textbtn" onClick={onSkip}>
            <T>Skip and create a project</T>
          </button>
          <button type="button" className="go" onClick={onLearn}>
            <span>
              <T>Keep learning</T>
            </span>
            <ArrowRightIcon aria-hidden="true" />
          </button>
        </div>
        <button type="button" className="textbtn" onClick={onBack}>
          <ChevronLeftIcon aria-hidden="true" />
          <T>Previous</T>
        </button>
      </div>
    </div>
  );
}

function OfferRow({
  icon,
  title,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="row">
      <span className="mark" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <strong>{title}</strong>
        <div className="mut">{children}</div>
      </div>
    </div>
  );
}

/** True while the window is in the background, so the looping background stops repainting. */
function useWindowInactive() {
  const [inactive, setInactive] = useState(
    () => document.visibilityState === "hidden" || !document.hasFocus(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows window focus and visibility to pause the looping background animations
  useEffect(() => {
    const update = () => setInactive(document.visibilityState === "hidden" || !document.hasFocus());
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return inactive;
}
