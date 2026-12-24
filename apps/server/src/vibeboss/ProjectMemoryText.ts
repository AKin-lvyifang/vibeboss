const CURRENT_IN_PROMPT = 4000;

export function overview(content: string | null) {
  const text = content?.trim() ?? "";
  const visible = text.slice(0, CURRENT_IN_PROMPT);
  return { text, visible, truncated: visible.length < text.length };
}

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

// Label, then the target with balanced parentheses, then an optional hover title.
const LINK =
  /(\[[^\]\n]*\]\(\s*)(<[^>\n]*>|(?:[^()\n]|\([^()\n]*\))*?)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/gu;

// Keep offsets in the original text so a name cut in half is never a visible reference.
export function taskReferences(content: string, names: readonly string[]) {
  const { text, visible } = overview(content);
  const explicit = new Set<string>();
  const mentioned = new Set<string>();
  const shown = new Set<string>();
  const record = (name: string, end: number) => {
    mentioned.add(name);
    if (end <= visible.length) shown.add(name);
  };
  const ordered = [...new Set(names)].sort((a, b) => b.length - a.length);
  // A memory link names only the file it opens: its label and hover title are never other tasks.
  const masked = text.replace(LINK, (link: string, label: string, target: string, at: number) => {
    const file = target.replace(/^<|>$/gu, "").replace(/#[^/]*$/u, "");
    const [, folder, name] = /(?:^|\/)(archive|tasks)\/(.+)\.md$/u.exec(file) ?? [];
    if (folder === undefined || name === undefined) return link;
    const task = ordered.find((n) => n === name || n === decoded(name));
    if (folder === "tasks" && task !== undefined) {
      explicit.add(task);
      record(task, at + label.length + target.length);
    }
    return " ".repeat(link.length);
  });
  for (const match of masked.matchAll(/(?<![a-zA-Z0-9_-])tasks\//gu)) {
    const start = match.index + match[0].length;
    const raw = ordered.find((n) => masked.startsWith(n + ".md", start));
    const token = /^\S*/u.exec(masked.slice(start))![0];
    const encoded = [...token.matchAll(/\.md/gu)]
      .map(({ index }) => ({ name: decoded(token.slice(0, index)), end: start + index + 3 }))
      .findLast(({ name }) => ordered.includes(name));
    const found =
      raw !== undefined && raw.length >= (encoded?.name.length ?? 0)
        ? { name: raw, end: start + raw.length + 3 }
        : encoded;
    if (found !== undefined) {
      explicit.add(found.name);
      record(found.name, found.end);
    }
  }
  // Old overviews also have list labels, headings and quoted titles without a path.
  const labels = ordered
    .map((name) => ({ name, key: name.replace(/\s/gu, "") }))
    .sort((a, b) => b.key.length - a.key.length);
  for (const m of masked.matchAll(
    /^[ \t]*(?:#{1,6}|[-*+]|\d+[.)、])[ \t]+|\*\*|__|[“「『"'‘`]/gmu,
  )) {
    const start = m.index + m[0].length;
    const line = masked.slice(start).split("\n", 1)[0]!;
    const compact = line.replace(/\s/gu, "");
    const label = labels.find(({ key }) => compact.startsWith(key));
    if (!label) continue;
    let end = start;
    let remaining = label.key.length;
    while (remaining > 0 && end < masked.length) {
      if (!/\s/u.test(masked[end]!)) remaining--;
      end++;
    }
    if (end === masked.length || /[\s\p{P}`]/u.test(masked[end]!)) record(label.name, end);
  }
  return { explicit, mentioned, shown };
}

export function specIntro(content: string) {
  const lines: string[] = [];
  let fence = "";
  for (const raw of content.split(/\r?\n/u)) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/u.exec(line)?.[0];
    if (fence) {
      if (marker?.startsWith(fence)) fence = "";
    } else if (marker) {
      fence = marker;
    } else if (line) lines.push(line);
  }
  const heading = lines.findIndex((line) => /^#\s/u.test(line));
  const title = heading < 0 ? "" : lines[heading]!.slice(1).trim();
  const body = lines.slice(heading + 1);
  const first = body[0]?.replace(/^>\s*/u, "");
  const intro = title ? /^介绍[：:]\s*(.+)$/u.exec(first ?? "")?.[1]?.trim() : undefined;
  const prose = body
    .find((line) => line && !/^(?:#{1,6}(?:\s|$)|(?:>\s*)?介绍[：:]\s*$)/u.test(line))
    ?.replace(/^(?:[-*+>]|\d+[.)])\s*/u, "")
    .split(/(?<=[。！？!?]|\.\s)/u, 1)[0];
  return {
    hasIntro: !!intro,
    description: (intro || [title, prose].filter(Boolean).join(" · ")).slice(0, 120),
  };
}

export function specList(specs: readonly { path: string; description: string }[]) {
  const total = specs.reduce((n, s) => n + s.description.length, 0);
  const ratio = total > 4000 ? 4000 / total : 1;
  return specs.map(({ path, description }) => {
    const intro = description.slice(0, Math.floor(description.length * ratio)).toWellFormed();
    return intro ? `${path}：${intro}` : path;
  });
}

/** What an older memory still lacks, a few files at a time so catching up never takes over a turn. */
export function memoryGaps(
  current: string,
  tasks: readonly string[],
  specsWithoutIntro: readonly string[],
) {
  const some = (items: readonly string[]) =>
    items.slice(0, 5).join("、") + (items.length > 5 ? ` 等 ${items.length} 份` : "");
  const { shown } = taskReferences(current, tasks);
  const missing = tasks.filter((name) => !shown.has(name)).map((name) => `tasks/${name}.md`);
  const gaps = [
    missing.length > 0 &&
      `- 新会话在总览里看不到这些任务：${some(missing)}。没做完的（含暂停）补到 current.md 前面，确认已结束的归档。`,
    specsWithoutIntro.length > 0 &&
      `- 这些规范没有介绍：${some(specsWithoutIntro)}。读过后在一级标题下补一行「介绍：管什么，什么时候要读」，正文不动。`,
    overviewHint(current) && `- ${overviewHint(current)}`,
  ].filter((line) => typeof line === "string");
  return gaps.length > 0
    ? ["记忆待补齐。先做用户的事，收尾时补下面列出的，剩下的以后再补：", ...gaps]
    : [];
}

export function overviewHint(content: string) {
  const { text, truncated } = overview(content);
  return truncated
    ? `current.md 共 ${text.length} 字，新会话只看到前 ${CURRENT_IN_PROMPT} 字。把在做的事放最前，移除已结束的任务，长期规则移到 spec/。`
    : undefined;
}

export function taskHint(
  content: string,
  names: readonly string[],
  name: string,
  archive: boolean,
) {
  const { mentioned, shown } = taskReferences(content, [...names, name]);
  if (archive)
    return mentioned.has(name) ? `请从 current.md 移除已归档的任务“${name}”。` : undefined;
  if (shown.has(name)) return undefined;
  const action = mentioned.has(name)
    ? `新会话只看到 current.md 前 ${CURRENT_IN_PROMPT} 字，请把“${name}”挪到最前面`
    : `请在 current.md 补上目标、进度、下一步，指向 tasks/${name}.md`;
  return `还在做的话，${action}。已结束就不要补，用 project_memory_archive 归档并从总览移除。`;
}
