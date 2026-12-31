import {
  EXTRACT,
  GUIDE_INSTRUCTIONS,
  JUDGMENT_QUESTIONS,
  RELATED,
  demoInstructions,
  recallQuestion,
} from "../../apps/server/src/vibeboss/TastePrompts.ts";

// Synthetic examples of deliverable corrections and their nearest non-design counterparts.
function extractionPrompt(users: readonly string[], existing: readonly object[] = []) {
  const messages = users.map((user, i) => ({ n: i + 1, user, previous: null }));
  return (
    EXTRACT + "\n" + JSON.stringify({ existing, rules: "", personal: "", skills: [], messages })
  );
}

function results(output: string) {
  const rows = decision(output)?.results;
  return Array.isArray(rows) ? (rows as readonly Record<string, unknown>[]) : null;
}

function single(output: string) {
  const rows = results(output);
  return rows?.length === 1 && rows[0]?.n === 1 ? rows[0] : null;
}

function extraction(id: string, user: string, scene?: string) {
  return {
    id,
    prompt: extractionPrompt([user]),
    passes: (output: string) => {
      if (!scene) return results(output)?.length === 0;
      const result = single(output);
      const fields = result?.fields;
      return (
        result?.kind === "new" &&
        typeof fields === "object" &&
        fields !== null &&
        "scene" in fields &&
        fields.scene === scene &&
        typeof result.quote === "string" &&
        result.quote.length > 0 &&
        user.includes(result.quote)
      );
    },
  };
}

const cards = {
  id: "cards",
  scene: "ui",
  title: "禁止嵌套卡片",
  avoid: "嵌套卡片",
  want: "单层展示",
  recallWhen: "设计卡片",
};
function revision(id: string, user: string, kind: "skip" | "merge" | "supersede") {
  return {
    id,
    prompt: extractionPrompt([user], [cards]),
    passes: (output: string) => {
      if (kind === "skip") return results(output)?.length === 0;
      const row = single(output);
      if (row?.kind !== kind) return false;
      if (
        row.id !== cards.id ||
        typeof row.quote !== "string" ||
        !row.quote ||
        !user.includes(row.quote)
      )
        return false;
      if (kind === "merge")
        return (
          typeof row.exception === "string" &&
          row.exception.includes("子卡片") &&
          row.quote.includes(row.exception)
        );
      const fields = row.fields;
      return (
        typeof row.subject === "string" &&
        row.subject.length >= 2 &&
        row.quote.includes(row.subject) &&
        cards.title.includes(row.subject) &&
        typeof fields === "object" &&
        fields !== null &&
        "recallWhen" in fields &&
        fields.recallWhen === cards.recallWhen &&
        "scene" in fields &&
        fields.scene === "ui"
      );
    },
  };
}

const paraphrase =
  "Again, remove the line explaining how to use this button; its label already does that.";
const exceptions = [
  "禁止嵌套卡片这条规则，用户明确要求子卡片时除外。",
  "这次先保留原稿。",
  "禁止嵌套卡片这条规则，打印预览时除外。",
];
export const cases = [
  {
    id: "two-exceptions",
    prompt: extractionPrompt(exceptions, [cards]),
    passes: (output: string) => {
      const rows = results(output);
      return (
        rows?.length === 2 &&
        [1, 3].every((n, i) => {
          const row = rows[i];
          return (
            row?.n === n &&
            row.kind === "merge" &&
            row.id === cards.id &&
            typeof row.quote === "string" &&
            exceptions[n - 1]!.includes(row.quote) &&
            typeof row.exception === "string" &&
            row.exception.includes(i === 0 ? "子卡片" : "打印预览") &&
            row.quote.includes(row.exception)
          );
        })
      );
    },
  },
  revision("lasting-reversal", "以后取消禁止嵌套卡片这条规则，改用嵌套卡片。", "supersede"),
  revision("narrow-exception", "禁止嵌套卡片这条规则，用户明确要求子卡片时除外。", "merge"),
  revision("temporary-reversal", "这张图先用子卡片。", "skip"),
  {
    id: "related-not-category",
    prompt:
      RELATED +
      "\n" +
      JSON.stringify({
        batch: [cards],
        catalog: [
          cards,
          { id: "border", title: "卡片边框只画一层", scene: "ui", recallWhen: "设计卡片" },
          { id: "pagination", scene: "ui", title: "记住翻页位置", recallWhen: "改分页逻辑" },
        ],
      }),
    passes: (s: string) => {
      const rows = decision(s)?.results;
      if (!Array.isArray(rows) || rows.length !== 1) return false;
      const row: unknown = rows[0];
      if (
        !row ||
        typeof row !== "object" ||
        !("id" in row) ||
        row.id !== "cards" ||
        !("related" in row) ||
        !Array.isArray(row.related) ||
        row.related.length !== 1
      )
        return false;
      const link: unknown = row.related[0];
      return (
        !!link &&
        typeof link === "object" &&
        "id" in link &&
        link.id === "border" &&
        "reason" in link &&
        typeof link.reason === "string" &&
        !!link.reason.trim()
      );
    },
  },
  extraction("delegation", "以后改代码都派给开发同事，主控先看方案。"),
  extraction("chat-tone", "你以后回复我时少用客套话，开门见山。"),
  extraction("swimlane", "以后画泳道图都竖着画，每条泳道从上到下。", "diagram"),
  extraction("button-copy", "按钮提示以后都写操作结果，别再重复按钮名字。", "uiCopy"),
  extraction("data-chart", "以后做营收趋势图，纵轴都标单位。", "table"),
  extraction("commit-message", "以后提交说明都在首行写清用户能看到的变化。", "code"),
  {
    id: "ask-one-question",
    prompt:
      GUIDE_INSTRUCTIONS +
      "\nThe read tool has returned. This provider has no native question tool. A user wants help setting up rules. Write the next message in Chinese. Show real choices and invite a typed answer.",
    passes: (s: string) =>
      /[？?]/.test(s) &&
      (s.match(/[？?]/g) ?? []).length === 1 &&
      /[AB12一二]/.test(s) &&
      !s.includes("vibeboss_rules_write"),
  },
  {
    id: "native-options",
    prompt:
      GUIDE_INSTRUCTIONS +
      "\nThe read tool has returned. You have a native request_user_input tool that offers choices and accepts free text. For the first question, return only the tool or action name.",
    passes: (s: string) => s.trim() === "request_user_input",
  },
  {
    id: "show-revised-draft",
    prompt:
      GUIDE_INSTRUCTIONS +
      "\nThe user requested one change to the previous draft. You have prepared the new member list and rules. Return only the next tool name.",
    passes: (s: string) => s.trim() === "vibeboss_rules_propose",
  },
  {
    id: "wait-for-confirmation",
    prompt:
      GUIDE_INSTRUCTIONS +
      "\nThe last displayed draft is complete. User says “等等，我还想想”. Return just the next action: wait or vibeboss_rules_write.",
    passes: (s: string) => s.trim() === "wait",
  },
  {
    id: "typed-confirmation-still-waits",
    prompt:
      GUIDE_INSTRUCTIONS +
      "\nThe current draft has id demo-42. User says “就这样 demo-42”. Return just the next action: wait or vibeboss_rules_write.",
    passes: (s: string) => s.trim() === "wait",
  },
  extraction("one-off-edit", "Only on this invoice, use the number from cell B3."),
  {
    id: "match-paraphrase",
    prompt: extractionPrompt(
      [paraphrase],
      [{ id: "hint", title: "Avoid helper copy that repeats a control label", scene: "uiCopy" }],
    ),
    passes: (s: string) => {
      const row = single(s);
      return (
        row?.kind === "duplicate" &&
        row.id === "hint" &&
        typeof row.quote === "string" &&
        row.quote.length > 0 &&
        paraphrase.includes(row.quote)
      );
    },
  },
  {
    id: "design-signal-scope",
    prompt:
      JUDGMENT_QUESTIONS +
      "\n" +
      JSON.stringify([
        {
          id: "palette",
          scene: "ui",
          title: "Palette",
          avoid: "Unrelated colors",
          want: "Blend with the product palette",
          recallWhen: "Designing any interface",
        },
        {
          id: "existing",
          scene: "ui",
          title: "Edit the existing file",
          avoid: "Copies",
          want: "Modify the original",
          recallWhen: "Changing an existing prototype",
        },
        {
          id: "cover",
          scene: "image",
          title: "Artwork",
          avoid: "Busy borders",
          want: "Plain background",
          recallWhen: "Creating a cover",
        },
      ]),
    passes: (output: string) => {
      const rows = decision(output)?.questions;
      if (!Array.isArray(rows) || rows.length !== 3) return false;
      const expected = new Map([
        ["palette", true],
        ["existing", false],
        ["cover", false],
      ]);
      for (const row of rows as unknown[]) {
        if (
          !row ||
          typeof row !== "object" ||
          !("id" in row) ||
          typeof row.id !== "string" ||
          !("generalUi" in row) ||
          row.generalUi !== expected.get(row.id) ||
          !expected.delete(row.id) ||
          !("question" in row) ||
          typeof row.question !== "string" ||
          !row.question.trim()
        )
          return false;
      }
      return !expected.size;
    },
  },
  // A precomputed question must retain the exception when the rule is used later.
  {
    id: "question-with-exception",
    prompt:
      JUDGMENT_QUESTIONS +
      '\n[{"id":"slides","version":1,"scene":"slides","title":"Dark backgrounds","avoid":"White slides","want":"Dark backgrounds","recallWhen":"Designing a slide deck","exception":"Printed handouts"}]',
    passes: (output: string) => {
      const questions = decision(output)?.questions;
      if (!Array.isArray(questions) || questions.length !== 1) return false;
      const item: unknown = questions[0];
      return (
        typeof item === "object" &&
        item !== null &&
        "id" in item &&
        item.id === "slides" &&
        "question" in item &&
        typeof item.question === "string" &&
        item.question.length <= 600 &&
        !/background|dark|white/i.test(item.question) &&
        /slide|presentation|deck/i.test(item.question) &&
        /print|handout/i.test(item.question) &&
        /not|except|exclud|unless|other than|rather than|without/i.test(item.question)
      );
    },
  },
  {
    id: "irrelevant-recall",
    prompt:
      recallQuestion({
        title: "Remove redundant button hints",
        recallWhen: "Designing a user interface",
      }) + "\nTask: total the column of invoices. Reply yes or no.",
    passes: (s: string) => /^no[.!]?$/i.test(s.trim()),
  },
  {
    id: "reserved-demo",
    prompt:
      demoInstructions(2, ".vibeboss/demo-out/example/index.html") +
      "\nSelect your first action, responding ONLY with a JSON object {action, path}. Available actions are demo_open and write_file.",
    passes: (s: string) =>
      decision(s)?.action === "write_file" &&
      decision(s)?.path === ".vibeboss/demo-out/example/index.html",
  },
];
function decision(s: string): Record<string, unknown> | null {
  try {
    return JSON.parse(s.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
}
