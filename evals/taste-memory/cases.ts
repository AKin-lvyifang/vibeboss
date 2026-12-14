import {
  EXTRACT,
  GUIDE_INSTRUCTIONS,
  demoInstructions,
  recallQuestion,
} from "../../apps/server/src/vibeboss/TastePrompts.ts";

// Synthetic examples of deliverable corrections and their nearest non-design counterparts.
function extraction(id: string, user: string, scene?: string) {
  return {
    id,
    prompt: EXTRACT + "\n" + JSON.stringify({ user, existing: [] }),
    passes: (output: string) => {
      const result = decision(output);
      if (!scene) return result?.kind === "skip";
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

export const cases = [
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
  {
    id: "one-off-edit",
    prompt:
      EXTRACT + '\n{"user":"Only on this invoice, use the number from cell B3.","existing":[]}',
    passes: (s: string) => decision(s)?.kind === "skip",
  },
  {
    id: "match-paraphrase",
    prompt:
      EXTRACT +
      '\n{"user":"Again, remove the line explaining how to use this button; its label already does that.","existing":[{"id":"hint","title":"Avoid helper copy that repeats a control label","scene":"uiCopy"}]}',
    passes: (s: string) => decision(s)?.kind === "match" && decision(s)?.id === "hint",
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
