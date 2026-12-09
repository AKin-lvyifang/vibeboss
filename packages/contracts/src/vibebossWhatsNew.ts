import * as Schema from "effect/Schema";

/** One language's part of a bilingual VibeBoss release: the headline and its "What's new" items. */
export const VibeBossReleaseNoteSection = Schema.Struct({
  title: Schema.String,
  /** Markdown-light: `**bold**` is the only markup kept. */
  items: Schema.Array(Schema.String),
});
export type VibeBossReleaseNoteSection = typeof VibeBossReleaseNoteSection.Type;

export const VibeBossLocalizedReleaseNote = Schema.Struct({
  zh: Schema.optionalKey(VibeBossReleaseNoteSection),
  en: Schema.optionalKey(VibeBossReleaseNoteSection),
});
export type VibeBossLocalizedReleaseNote = typeof VibeBossLocalizedReleaseNote.Type;

/** What the desktop shell hands the renderer the first time a newly installed version opens. */
export const VibeBossWhatsNew = Schema.Struct({
  version: Schema.String,
  releasedAt: Schema.optionalKey(Schema.String),
  /** Public releases between the last version the user saw and this one, when known. */
  skippedReleaseCount: Schema.optionalKey(Schema.Number),
  notes: VibeBossLocalizedReleaseNote,
});
export type VibeBossWhatsNew = typeof VibeBossWhatsNew.Type;
