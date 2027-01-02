import { VibeBossTaskState, type VibeBossMemoryFile } from "@t3tools/contracts/vibebossMemory";
const CURRENT_IN_PROMPT = 4000;

export function overview(content: string | null) {
  const text = content?.trim() ?? "";
  const visible = Array.from(text).slice(0, CURRENT_IN_PROMPT).join("");
  return { text, visible, truncated: visible.length < text.length };
}

export const taskStates = VibeBossTaskState.literals;
export const MAX_SUMMARY = 80;
export const MAX_INTRO = 60;
export const chars = (text: string) => Array.from(text).length;
const clip = (text: string, max: number) =>
  chars(text) > max
    ? Array.from(text)
        .slice(0, Math.max(0, max - 1))
        .join("") + "…"
    : text;
// People also edit this line by hand, so its length or punctuation never hides the state.
const PROGRESS = new RegExp(`^进度[：:]\\s*(${taskStates.join("|")})\\s*(?:[｜|](.*))?$`, "u");

export function currentError(content: string) {
  const size = chars(content);
  if (size > CURRENT_IN_PROMPT)
    return `现状共 ${size} 字，上限 ${CURRENT_IN_PROMPT} 字。请精简跨任务事项后重试。`;
}

// Only the first nonblank line after the title is managed. Never match examples in fenced code.
function header(content: string) {
  let fence = "";
  let title = -1;
  let first = -1;
  const lines = content.split(/\r?\n/u);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/u.exec(line)?.[0];
    if (fence) {
      if (marker?.startsWith(fence)) fence = "";
    } else if (marker) {
      if (title >= 0) break;
      fence = marker;
    } else if (title < 0) {
      if (/^#\s+\S/u.test(line)) title = index;
    } else if (line) {
      first = index;
      break;
    }
  }
  return { lines, title, first, line: lines[first]?.trim().replace(/^>\s*/u, "") ?? "" };
}

export function withHeader(content: string, title: string, kind: "task" | "spec", value: string) {
  const h = header(content);
  // An older "进度：" line without a state is the user's text and stays.
  const marker = kind === "task" ? PROGRESS : /^介绍[：:]/u;
  if (h.title < 0) {
    if (marker.test(h.lines[0]?.trim() ?? "")) h.lines.shift();
    h.lines.unshift("# " + title);
  } else if (marker.test(h.line)) h.lines.splice(h.first, 1);
  h.lines.splice(Math.max(0, h.title) + 1, 0, value);
  return h.lines.join(content.includes("\r\n") ? "\r\n" : "\n");
}

export const taskCardLine = /^<!-- vibeboss-task-card [^\r\n]+ #\d+ -->$/mu;
export const isCardTask = (content: string) => taskCardLine.test(content);
export function taskProgressLine(content: string) {
  const { lines, first } = header(content);
  return lines[first] ?? "";
}
export function taskProgress(content: string) {
  const h = header(content);
  const match = PROGRESS.exec(h.line);
  const state = taskStates.find((s) => s === match?.[1]);
  if (state) return { state, summary: clip(match?.[2]?.trim() ?? "", MAX_SUMMARY) };
  const opening = h.lines.slice(h.title + 1);
  const section = opening.findIndex((line) => /^#{1,6}\s/u.test(line));
  const topic = proseLines(opening.slice(0, section < 0 ? undefined : section));
  const status = topic.find((l) => /^状态[：:]/u.test(l));
  const fallback = (status ?? topic[0] ?? proseLines(opening)[0] ?? "")
    .replace(/^状态[：:]\s*/u, "")
    .split(/(?<=[。！？!?]|\.\s)/u, 1)[0]!;
  return { state: null, summary: clip(fallback, MAX_SUMMARY) };
}

function proseLines(lines: readonly string[]) {
  let fence = "";
  return lines.flatMap((raw) => {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/u.exec(line)?.[0];
    if (fence) {
      if (marker?.startsWith(fence)) fence = "";
    } else if (marker) fence = marker;
    else if (line && !/^(?:#{1,6}(?:\s|$)|(?:>\s*)?介绍[：:]\s*$)/u.test(line))
      return [line.replace(/^(?:[-*+>]|\d+[.)])\s*/u, "")];
    return [];
  });
}

export function specIntro(content: string) {
  const h = header(content);
  const title = h.lines[h.title]?.slice(1).trim();
  const intro = /^介绍[：:]\s*(.+)$/u.exec(h.line)?.[1]?.trim() ?? "";
  const prose = intro
    ? undefined
    : proseLines(h.lines.slice(h.title + 1))[0]?.split(/(?<=[。！？!?]|\.\s)/u, 1)[0];
  return {
    intro,
    hasIntro: !!intro && chars(intro) <= MAX_INTRO,
    description: (intro || [title, prose].filter(Boolean).join(" · ")).slice(0, 120).toWellFormed(),
  };
}

export function specList(specs: readonly { path: string; description: string }[]) {
  const total = specs.reduce((n, s) => n + s.description.length, 0);
  const ratio = total > 4000 ? 4000 / total : 1;
  return specs.map(({ path, description }) => {
    const intro = clip(description, Math.floor(description.length * ratio)).toWellFormed();
    return intro ? `${path}：${intro}` : path;
  });
}

/** What an older memory still lacks, a few files at a time so catching up never takes over a turn. */
export function memoryGaps(
  missing: readonly string[],
  specsWithoutIntro: readonly string[],
  truncated: boolean,
) {
  const gaps = [
    missing.length &&
      `- 任务缺进度，读后补 state 和 summary：${missing.slice(0, 5).join("、")}（共 ${missing.length} 份）。`,
    specsWithoutIntro.length &&
      `- 规范缺合格介绍，读后补 intro：${specsWithoutIntro.slice(0, 5).join("、")}。`,
    truncated && "- 现状超出 4000 字，请读完再精简。",
  ].filter(Boolean);
  return gaps.length ? ["记忆待补齐。先做用户的事，收尾时再补：", ...gaps.map(String)] : [];
}

const localDate = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function taskList(files: readonly VibeBossMemoryFile[], limit = true) {
  const groups = [...taskStates, null]
    .map((state) => ({
      label: state ?? "没写进度",
      rows: files
        .filter((f) => f.progress?.state === state)
        .map((f) => ({
          path: f.path,
          date: f.modifiedAt,
          detail: ` ${localDate.format(Date.parse(f.modifiedAt))} ${f.progress!.summary}`.trimEnd(),
        }))
        .sort((a, b) => b.date.localeCompare(a.date)),
    }))
    .filter((group) => group.rows.length);
  const rows = groups.flatMap((g) => g.rows);
  const render = () =>
    groups.flatMap((g) => [g.label, ...g.rows.map((r) => r.path + r.detail)]).join("\n");
  const text = render();
  if (!limit || chars(text) <= CURRENT_IN_PROMPT) return text;
  const notice = (n: number) =>
    `\n共 ${rows.length} 个任务，省略 ${n} 个任务的日期和进度，用 project_memory_read 看。`;
  let size = chars(text);
  let count = 0;
  const priority = groups
    .filter((g) => g.label === "暂停" || g.label === "等实测")
    .flatMap((g) => g.rows);
  const rest = groups
    .filter((g) => g.label !== "暂停" && g.label !== "等实测")
    .flatMap((g) => g.rows);
  for (const set of [priority, rest]) {
    for (const row of set.sort((a, b) => a.date.localeCompare(b.date))) {
      size -= chars(row.detail);
      row.detail = "";
      if (size + chars(notice(++count)) <= CURRENT_IN_PROMPT) return render() + notice(count);
    }
  }
  // Even the paths can exceed the budget. Drop their common prefix and suffix first.
  for (const row of rows) row.path = row.path.slice("tasks/".length, -3);
  const names = render();
  if (chars(names + notice(count)) <= CURRENT_IN_PROMPT) return names + notice(count);
  const hint = `\n共 ${count} 个任务，仅任务名已超限，未送全。用 project_memory_read 看。`;
  return (
    Array.from(names)
      .slice(0, CURRENT_IN_PROMPT - chars(hint))
      .join("")
      .split("\n")
      .slice(0, -1)
      .join("\n") + hint
  );
}
