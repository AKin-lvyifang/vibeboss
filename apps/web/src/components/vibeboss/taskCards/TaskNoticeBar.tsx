import { T } from "gt-react";

import css from "./taskCards.module.css";

/** Says what was just done, with a way back while there is one. The next one takes its place. */
export function TaskNoticeBar(props: {
  readonly text: string;
  /** The middle and the width of the column it belongs to. */
  readonly center: number;
  readonly maxWidth: number;
  readonly onUndo?: (() => void) | undefined;
}) {
  return (
    <div
      className={css.noticeBar}
      role="status"
      style={{ left: props.center, maxWidth: props.maxWidth - 24 }}
    >
      <span dir="auto">{props.text}</span>
      {props.onUndo !== undefined && (
        <button type="button" onClick={props.onUndo}>
          <T context="take back what was just done">Undo</T>
        </button>
      )}
    </div>
  );
}
