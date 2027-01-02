import { Tabs } from "@base-ui/react/tabs";
import type { TaskCardRef } from "@t3tools/contracts/vibebossTaskCards";
import {
  SUPER_AGENT_CHAPTERS,
  type SuperAgentChapter,
  type SuperAgentPassage,
} from "@t3tools/contracts/vibebossSuperAgent";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, PencilIcon, UsersRoundIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { LakeScene, PixelGlyph } from "./PixelPictures";
import {
  editedIndex,
  groupPassages,
  layoutPassage,
  type PassageEdit,
  type ProfileChapters,
  restoreMarks,
  storyDate,
  stripMarks,
  type TextPiece,
} from "./profile.logic";
import { useChapterLabels } from "./profileLabels";
import { StoryChapter, type TaskArchive } from "./StoryChapter";
import styles from "./SuperAgentProfile.module.css";

export interface PassageSave {
  readonly chapter: SuperAgentChapter;
  readonly passageId: string;
  readonly text: string;
}

function Pieces({ pieces }: { readonly pieces: readonly TextPiece[] }) {
  let offset = 0;
  return pieces.map((piece) => {
    const key = offset;
    offset += piece.text.length;
    if (piece.marked) return <mark key={key}>{piece.text}</mark>;
    if (piece.strong) return <strong key={key}>{piece.text}</strong>;
    return (
      <span key={key} className={piece.unbroken ? "whitespace-nowrap" : undefined}>
        {piece.text}
      </span>
    );
  });
}

function PassageText({
  text,
  words,
}: {
  readonly text: string;
  readonly words: readonly string[];
}) {
  const layout = layoutPassage(text, words);
  if (layout.kind === "terms") {
    return (
      <>
        <strong className={styles.termsLead}>{layout.lead}</strong>
        {layout.terms.map((term) => (
          <span key={term} className={styles.term}>
            {term}
          </span>
        ))}
      </>
    );
  }
  return <Pieces pieces={layout.pieces} />;
}

function StoryHeading({
  card,
  onOpenTask,
}: {
  readonly card: NonNullable<SuperAgentPassage["card"]>;
  readonly onOpenTask: (ref: TaskCardRef) => void;
}) {
  const { ref: task } = card;
  return (
    <div className={styles.story}>
      <time>{storyDate(card.date)}</time>
      {task === undefined ? (
        <span className={styles.storyTitle} dir={textDirection(card.title)}>
          {card.title}
        </span>
      ) : (
        <button
          type="button"
          className={styles.storyLink}
          dir={textDirection(card.title)}
          aria-haspopup="dialog"
          onClick={() => onOpenTask(task)}
        >
          {card.title}
          <ArrowUpRightIcon aria-hidden />
        </button>
      )}
    </div>
  );
}

function focusAtEnd(area: HTMLTextAreaElement | null) {
  if (area === null) return;
  area.focus({ preventScroll: true });
  area.setSelectionRange(area.value.length, area.value.length);
  area.closest("[data-passage-editor]")?.scrollIntoView({ block: "nearest" });
}

function PassageEditor({
  number,
  value,
  saving,
  onChange,
  onCancel,
  onSave,
}: {
  readonly number: number;
  readonly value: string;
  readonly saving: boolean;
  readonly onChange: (value: string) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const gt = useGT();
  const canSave = !saving && value.trim() !== "";
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!saving) onCancel();
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (canSave) onSave();
    }
  };
  return (
    <div className={styles.editor} data-passage-editor="" onKeyDown={onKeyDown}>
      <Textarea
        ref={focusAtEnd}
        unstyled
        fill
        aria-label={gt`Edit passage ${{ number }}`}
        value={value}
        readOnly={saving}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <div className={styles.actions}>
        <Button variant="ghost" disabled={saving} onClick={onCancel}>
          {gt({ context: "button, drops the edit" })`Cancel`}
        </Button>
        <Button disabled={!canSave} onClick={onSave}>
          {gt({ context: "button, keeps the edit" })`Save`}
        </Button>
      </div>
    </div>
  );
}

function Passage({
  index,
  passage,
  words,
  onEdit,
}: {
  readonly index: number;
  readonly passage: SuperAgentPassage;
  readonly words: readonly string[];
  /** Left out where this connection may only read. */
  readonly onEdit?: (() => void) | undefined;
}) {
  const text = <PassageText text={passage.text} words={words} />;
  if (onEdit === undefined) {
    return (
      <div className={styles.prose} dir="auto">
        {text}
      </div>
    );
  }
  // Selecting text to copy ends in a click too.
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (
      event.detail > 0 &&
      selection?.isCollapsed === false &&
      selection.containsNode(event.currentTarget, true)
    ) {
      return;
    }
    onEdit();
  };
  return (
    <button
      type="button"
      className={styles.prose}
      dir="auto"
      data-passage={index}
      onClick={onClick}
    >
      {text}
      <PencilIcon aria-hidden className={styles.pencil} />
    </button>
  );
}

function Footer({
  chapter,
  turned,
}: {
  readonly chapter: SuperAgentChapter;
  readonly turned: boolean;
}) {
  const index = SUPER_AGENT_CHAPTERS.indexOf(chapter) as 0 | 1 | 2;
  return (
    <footer className={styles.foot} aria-hidden>
      <span className={styles.folio}>{`0${index + 1}`}</span>
      <div key={chapter} className={styles.imprint} data-turned={turned ? "" : undefined}>
        <div className={styles.stamp}>
          <div className={styles.print} />
          <LakeScene stamp={index} className={styles.stampPicture} />
        </div>
        <svg className={styles.postmark} viewBox="0 0 118 68">
          <circle cx="82" cy="33" r="29" />
          <circle cx="82" cy="33" r="24" strokeDasharray="2 2" />
          <path d="M66 41h32M68 45h28M65 36l10-12 5 5 8-10 12 17M75 36l5-7m4-4 4 3 3-3" />
          <circle cx="76" cy="18" r="2.4" fill="currentColor" stroke="none" />
          <path d="M2 23q8-5 17 0t17 0 17 0M2 30q8-5 17 0t17 0 17 0M2 37q8-5 17 0t17 0 17 0M2 44q8-5 17 0t17 0 17 0" />
        </svg>
      </div>
    </footer>
  );
}

const draftKey = (chapter: SuperAgentChapter, id: string) => `${chapter}/${id}`;

/** The right page: three chapters, each passage editable in place. */
export function ProfileJournal({
  chapters,
  words,
  problem,
  onRetry,
  onSavePassage,
  onStartEdit,
  onSaved,
  onOpenTask,
  archive,
}: {
  /** Null until they arrive. */
  readonly chapters: ProfileChapters | null;
  readonly words: readonly string[];
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** Resolves to false when it was not saved; the draft then stays open. */
  readonly onSavePassage: ((save: PassageSave) => Promise<boolean>) | null;
  readonly onStartEdit: () => void;
  readonly onSaved: () => void;
  readonly onOpenTask: (ref: TaskCardRef) => void;
  readonly archive: TaskArchive;
}) {
  const gt = useGT();
  const labels = useChapterLabels();
  const entryRef = useRef<HTMLDivElement>(null);
  const [chapter, setChapter] = useState<SuperAgentChapter>("manner");
  const [turned, setTurned] = useState(false);
  const [edit, setEdit] = useState<PassageEdit | null>(null);
  const [saving, setSaving] = useState(false);
  // What was typed, by passage, so turning to another chapter and back loses nothing.
  const [drafts, setDrafts] = useState<Readonly<Record<string, PassageEdit & { text: string }>>>(
    {},
  );
  const passages = chapters?.[chapter] ?? [];
  const editing = editedIndex(passages, edit);

  const openChapter = (next: SuperAgentChapter) => {
    if (next === chapter) return;
    setChapter(next);
    setTurned(true);
    const draft = Object.entries(drafts).find(([key]) => key.startsWith(`${next}/`));
    setEdit(draft === undefined ? null : { id: draft[1].id, index: draft[1].index });
  };

  const closeEditor = (key: string, index: number) => {
    const others = Object.fromEntries(Object.entries(drafts).filter(([id]) => id !== key));
    flushSync(() => {
      setDrafts(others);
      setEdit(null);
    });
    entryRef.current
      ?.querySelector<HTMLElement>(`[data-passage="${index}"]`)
      ?.focus({ preventScroll: true });
  };

  const save = async (key: string, index: number, passage: SuperAgentPassage, typed: string) => {
    if (onSavePassage === null || saving) return;
    const text = typed.trim();
    if (text === "") return;
    if (text === stripMarks(passage.text).trim()) {
      closeEditor(key, index);
      return;
    }
    setSaving(true);
    const saved = await onSavePassage({
      chapter,
      passageId: passage.id,
      text: restoreMarks(text, passage.text),
    });
    setSaving(false);
    if (!saved) return;
    closeEditor(key, index);
    onSaved();
  };

  const renderPassage = (passage: SuperAgentPassage, index: number): ReactNode => {
    if (index !== editing || edit === null) {
      return (
        <Passage
          index={index}
          passage={passage}
          words={chapter === "about" ? words : []}
          onEdit={
            onSavePassage === null || saving
              ? undefined
              : () => {
                  setEdit({ id: passage.id, index });
                  onStartEdit();
                }
          }
        />
      );
    }
    const key = draftKey(chapter, edit.id);
    const value = drafts[key]?.text ?? stripMarks(passage.text);
    return (
      <PassageEditor
        number={index + 1}
        value={value}
        saving={saving}
        onChange={(text) => setDrafts({ ...drafts, [key]: { ...edit, text } })}
        onCancel={() => closeEditor(key, index)}
        onSave={() => void save(key, index, passage, value)}
      />
    );
  };

  const emptyText = {
    manner: gt`Nothing here yet. Tell it how you like things done and it writes that down here.`,
    about: gt`Nothing here yet. What it learns about you goes here.`,
    story: null,
  }[chapter];

  let body: ReactNode;
  if (problem !== null) {
    body = (
      <div className={styles.notice} role="alert">
        <div className={cn(styles.prose, "cursor-auto")}>{problem}</div>
        <Button variant="outline" onClick={onRetry}>
          {gt({ context: "button, reads the page again" })`Retry`}
        </Button>
      </div>
    );
  } else if (chapters === null) {
    body = [0, 1, 2, 3].map((line) => (
      <div key={line} aria-hidden className={cn(styles.prose, styles.blank)} />
    ));
  } else if (passages.length === 0) {
    body =
      emptyText === null ? null : <p className={cn(styles.prose, "cursor-auto")}>{emptyText}</p>;
  } else {
    body = groupPassages(passages).map((group) => (
      <section key={group.at} className={styles.group}>
        {group.heading === undefined ? null : <h3 dir="auto">{group.heading}</h3>}
        <ul>
          {group.passages.map((passage, offset) => (
            // Passages have no state of their own, and keeping their place keeps the focus on it.
            // oxlint-disable-next-line react/no-array-index-key
            <li key={offset} className={styles.passage}>
              {passage.card === undefined ? null : (
                <StoryHeading card={passage.card} onOpenTask={onOpenTask} />
              )}
              {renderPassage(passage, group.at + offset)}
            </li>
          ))}
        </ul>
      </section>
    ));
  }

  return (
    <Tabs.Root
      render={<section className={styles.journal} />}
      value={chapter}
      onValueChange={(next: SuperAgentChapter) => {
        // The draft being sent belongs to this chapter.
        if (!saving) openChapter(next);
      }}
    >
      <div className={styles.ribbon} aria-hidden>
        <PixelGlyph name="crown" className={styles.crown} />
      </div>
      <Tabs.List
        className={styles.chapters}
        activateOnFocus
        aria-label={gt({ context: "the tabs of the Super Agent's notebook" })`Chapters`}
      >
        {SUPER_AGENT_CHAPTERS.map((id) => (
          <Tabs.Tab key={id} value={id} className={styles.chapter}>
            {labels[id]}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <Tabs.Panel
        key={chapter}
        ref={entryRef}
        value={chapter}
        tabIndex={-1}
        className={styles.entry}
        data-turned={turned ? "" : undefined}
        aria-busy={
          chapter === "story" ? archive.status === "loading" : chapters === null && problem === null
        }
        data-touch-controls
      >
        {chapter === "about" && passages.length > 0 && problem === null ? (
          <div className={styles.share}>
            <UsersRoundIcon aria-hidden />
            {gt`All agents can read this`}
          </div>
        ) : null}
        {chapter === "story" ? (
          <StoryChapter
            archive={archive}
            passages={body}
            onShow={(month) => {
              entryRef.current?.scrollTo({ top: 0 });
              archive.onShow(month);
            }}
          />
        ) : (
          body
        )}
      </Tabs.Panel>
      <Footer chapter={chapter} turned={turned} />
    </Tabs.Root>
  );
}
