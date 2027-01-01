import { memoryTextLines } from "./memoryProposal.logic";

/** A memory's words as the user would read them: headings, points, and taken-out lines struck through. */
export function MemoryText(props: {
  readonly text: string;
  /** The text lists changes, each line starting with its sign. */
  readonly signed: boolean;
}) {
  return memoryTextLines(props.text, props.signed).map((line, index) => (
    <div
      // oxlint-disable-next-line react/no-array-index-key -- lines have no identity besides their place
      key={index}
      className={
        line.kind === "heading" ? "font-medium" : line.kind === "bullet" ? "flex gap-2" : undefined
      }
    >
      {line.kind === "bullet" ? (
        <span className="select-none text-muted-foreground" aria-hidden>
          •
        </span>
      ) : null}
      {line.removed ? (
        <del className="min-w-0 text-muted-foreground">{line.text}</del>
      ) : (
        <span className="min-w-0">{line.text}</span>
      )}
    </div>
  ));
}
