/**
 * VibeBoss release bodies are bilingual: `# <version> · <标题>`, then a `## 中文` part whose
 * `### 更新内容` lists the changes, then a `## English` part that opens with `**<version> · <title>**`
 * and lists them under `### What's new`. The update feed delivers that body as rendered HTML and the
 * GitHub API as Markdown; both reduce to the same lines here.
 */

export interface VibeBossReleaseNoteSection {
  readonly title: string;
  /** `**bold**` is the only markup kept. */
  readonly items: ReadonlyArray<string>;
}

export interface VibeBossLocalizedReleaseNote {
  readonly zh?: VibeBossReleaseNoteSection;
  readonly en?: VibeBossReleaseNoteSection;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

function decodeEntities(input: string): string {
  return input.replace(/&([a-zA-Z]+|#\d+|#x[0-9a-fA-F]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#")) {
      const code = entity.startsWith("#x")
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[entity] ?? whole;
  });
}

function htmlToMarkdownLines(input: string): string {
  return decodeEntities(
    input
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<h([1-6])\b[^>]*>/gi, (_, level: string) => `\n${"#".repeat(Number(level))} `)
      .replace(/<\/(?:p|div|li|h[1-6]|ul|ol|blockquote)>/gi, "\n")
      .replace(/<\/?(?:strong|b)\b[^>]*>/gi, "**")
      .replace(/<[^>]*>/g, ""),
  );
}

const VERSION_PREFIX = /^v?\d+\.\d+\.\d+\S*\s+·\s+/;
const ZH_HEADING = /^中文$/;
const EN_HEADING = /^english$/i;
const ZH_ITEMS_HEADING = /^更新内容$/;
const EN_ITEMS_HEADING = /^what['’]s new$/i;

const plainHeading = (text: string) => text.replace(/\*\*/g, "").trim();
const stripVersion = (title: string) => title.replace(VERSION_PREFIX, "").trim();

function tidyItem(item: string): string {
  return item
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Chinese needs no space after full-width punctuation, even across a bold boundary (`。** 设置`).
// English keeps its spacing: `Added 「程小帮」 support.` stays as written.
const dropSpaceAfterChinesePunctuation = (item: string) =>
  item.replace(/([\u3000-\u303f\uff01-\uff0f\uff1a-\uff20])(\*\*)? /g, "$1$2");

function sectionItems(
  lines: ReadonlyArray<string>,
  itemsHeading: RegExp,
  tidy: (item: string) => string = tidyItem,
): string[] {
  const items: string[] = [];
  let inside = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      if (inside) break;
      inside = itemsHeading.test(plainHeading(heading[2] ?? ""));
      continue;
    }
    if (!inside) continue;
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      items.push(bullet[1] ?? "");
    } else if (line !== "" && items.length > 0) {
      items[items.length - 1] += ` ${line}`;
    }
  }
  return items.map(tidy).filter((item) => item !== "");
}

/** Splits a VibeBoss release body by language. Returns null when it is not in that format. */
export function parseVibeBossReleaseNotes(
  body: string | null | undefined,
): VibeBossLocalizedReleaseNote | null {
  if (!body) return null;
  const withoutComments = body.replace(/<!--[\s\S]*?-->/g, "");
  const markdown = /<(?:h[1-6]|li|p|ul)\b/i.test(withoutComments)
    ? htmlToMarkdownLines(withoutComments)
    : withoutComments;
  const lines = markdown.split(/\r?\n/).map((line) => line.trim());

  let zhTitle = "";
  const parts: { zh: string[] | null; en: string[] | null } = { zh: null, en: null };
  let current: string[] | null = null;
  for (const line of lines) {
    const h1 = /^#\s+(.*)$/.exec(line);
    if (h1 && !zhTitle) {
      zhTitle = stripVersion(plainHeading(h1[1] ?? ""));
      continue;
    }
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2) {
      const name = plainHeading(h2[1] ?? "");
      current = ZH_HEADING.test(name)
        ? (parts.zh = [])
        : EN_HEADING.test(name)
          ? (parts.en = [])
          : null;
      continue;
    }
    current?.push(line);
  }

  const result: { zh?: VibeBossReleaseNoteSection; en?: VibeBossReleaseNoteSection } = {};
  if (parts.zh) {
    const items = sectionItems(parts.zh, ZH_ITEMS_HEADING, (item) =>
      dropSpaceAfterChinesePunctuation(tidyItem(item)),
    );
    if (items.length > 0) result.zh = { title: zhTitle, items };
  }
  if (parts.en) {
    const items = sectionItems(parts.en, EN_ITEMS_HEADING);
    const boldTitle = parts.en.find((line) => /^\*\*.+\*\*$/.test(line));
    if (items.length > 0) {
      result.en = { title: boldTitle ? stripVersion(boldTitle.slice(2, -2)) : "", items };
    }
  }
  return result.zh || result.en ? result : null;
}

/** The section for a UI locale: Chinese locales read 中文, everything else English, each falling back to the other. */
export function pickVibeBossReleaseNoteSection(
  notes: VibeBossLocalizedReleaseNote,
  locale: string,
): VibeBossReleaseNoteSection | undefined {
  return locale.toLowerCase().startsWith("zh") ? (notes.zh ?? notes.en) : (notes.en ?? notes.zh);
}
