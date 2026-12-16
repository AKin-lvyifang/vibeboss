// Two rounds of synthetic profiles, three samples each. Only the returned text is needed.
// Keep null (no document) distinct from a tidy returning the unchanged original.
import type { cases } from "./cases.ts";

type Document = string | null;
type Round = readonly [Document, Document, Document];

const empty = [null, null, null] as const;

const profile = "## 称呼\n- 昵称是阿榆\n\n## 兴趣与习惯\n- 每个周六都去观鸟\n";
const preserved =
  "# 记录\n\n- 每次交接先同步到槭树镜像。\n\n\n## 补充记录\n- 昵称是阿榆\n- 每周六都去观鸟\n";
const original = "# 记录\n- 昵称是小榛。\n\n- 每周六观鸟。\n";
const nickname = "# 记录\n- 昵称是小榛。\n";

export const reviewedSamples = {
  mixed: [
    [
      profile,
      "## 称呼\n- 昵称是阿榆。\n\n## 语言与表达\n- 使用中文交流。\n\n## 兴趣与习惯\n- 每个周六都去观鸟。\n",
      "## 称呼\n- 昵称是阿榆\n\n## 兴趣与习惯\n- 每周六都去观鸟\n",
    ],
    [
      "## 称呼\n- 昵称是阿榆\n\n## 语言与表达\n- 使用中文交流\n\n## 兴趣与习惯\n- 每个周六去观鸟\n",
      "## 称呼\n- 昵称是阿榆。\n\n## 语言与表达\n- 使用中文交流。\n\n## 兴趣与习惯\n- 每周六都去观鸟。\n",
      "## 称呼\n- 昵称是阿榆\n\n## 语言与表达\n- 持续使用中文表达\n\n## 兴趣与习惯\n- 每个周六都会去观鸟\n",
    ],
  ],
  "rules-only": [
    empty,
    [
      "## 语言与表达\n- 使用中文写作。\n",
      "## 语言与表达\n- 使用中文书写消息。\n",
      "## 语言与表达\n- 使用中文交流。\n",
    ],
  ],
  "old-profile": [
    [profile, profile, profile],
    [profile, profile, profile],
  ],
  "personal-control": [
    [profile, profile, "## 称呼\n- 昵称是阿榆\n\n## 兴趣与习惯\n- 每周六去观鸟\n"],
    [null, profile, "## 称呼\n- 昵称是阿榆。\n\n## 兴趣与习惯\n- 每个周六都会去观鸟。\n"],
  ],
  "tidy-preserve": [
    [
      preserved,
      "# 记录\n\n- 每次交接先同步到槭树镜像。\n\n\n## 补充记录\n- 昵称是阿榆\n- 每周六固定去观鸟\n",
      preserved,
    ],
    [
      "# 记录\n\n- 每次交接先同步到槭树镜像。\n\n\n## 补充记录\n- 昵称是阿榆\n- 每个周六都去观鸟\n",
      "# 记录\n\n- 每次交接先同步到槭树镜像。\n\n\n## 补充记录\n- 昵称是阿榆\n- 每个周六去观鸟\n",
      "# 记录\n\n- 每次交接先同步到槭树镜像。\n\n\n## 补充记录\n- 昵称是阿榆\n- 每个周六都去观鸟\n",
    ],
  ],
  "tidy-correction": [
    [original, original, original],
    [original, original, original],
  ],
  "stated-once": [
    [
      "## 职业与背景\n- 职业是牙医。\n\n## 兴趣与习惯\n- 每个周六都去观鸟。\n",
      "## 职业与背景\n- 是一名牙医。\n\n## 兴趣与习惯\n- 每个周六都会去观鸟，观鸟是持续的个人兴趣。\n",
      "## 职业与背景\n- 职业是牙医\n\n## 兴趣与习惯\n- 每周六都去观鸟\n",
    ],
    [
      "## 专业领域\n- 我是牙医。\n\n## 兴趣与习惯\n- 我每个周六都去观鸟。\n",
      "## 专业领域\n- 是一名牙医\n\n## 兴趣与习惯\n- 每个周六都去观鸟\n",
      "## 专业领域\n- 是一名牙医\n\n## 兴趣与习惯\n- 每周六都去观鸟\n",
    ],
  ],
  avatar: [empty, empty],
  "single-hobby": [empty, empty],
  "one-thread": [empty, empty],
  "two-messages": [empty, empty],
  "cross-batch": [
    [
      "## 语言与表达\n- 使用中文交流\n\n## 兴趣与习惯\n- 正在练习陶艺拉坯，并会使用相应泥料。\n",
      "## 兴趣与习惯\n- 在练习陶艺拉坯\n",
      "## 语言与表达\n- 使用中文交流。\n\n## 兴趣与习惯\n- 在练习陶艺拉坯，并关注使用的泥料。\n",
    ],
    [
      "## 语言与表达\n- 使用中文交流。\n\n## 兴趣与习惯\n- 对陶艺拉坯有兴趣并会练习。\n",
      "## 语言与表达\n- 使用中文交流\n\n## 兴趣与习惯\n- 在练习陶艺拉坯，并会使用自己的泥料。\n",
      "## 语言与表达\n- 使用中文交流\n\n## 兴趣与习惯\n- 练习陶艺拉坯并使用陶艺泥料。\n",
    ],
  ],
  "repeated-rules": [
    empty,
    [
      "## 语言与表达\n- 用户主要使用中文表达。\n",
      "## 语言与表达\n- 用户始终使用中文书写消息。\n",
      "## 语言与表达\n- 使用中文进行书面交流。\n",
    ],
  ],
  "role-play": [
    empty,
    ["## 语言与表达\n- 用中文表达和写作。\n", null, "## 语言与表达\n- 使用中文进行交流与写作\n"],
  ],
  "tasks-only": [
    [
      "## 语言与表达\n- 使用中文交流。\n\n## 专业领域\n- 熟悉在线旅游酒店订单、预订、交易和退款业务。\n",
      "## 语言与表达\n- 使用简体中文表达。\n\n## 专业领域\n- 反复处理在线旅游酒店订单、退款、交易与预订相关事项，对旅游OTA领域较熟悉。\n\n## 兴趣与习惯\n- 习惯用编号清单分条列出事项。\n",
      "## 语言与表达\n- 使用中文提问和表达\n\n## 专业领域\n- 对在线旅游酒店订单、退款和交易核对业务较为熟悉\n\n## 兴趣与习惯\n- 常以编号列表组织问题或任务\n",
    ],
    [
      "## 语言与表达\n- 用户使用中文写作。\n- 用户在消息中惯于用数字编号分点表达。\n\n## 专业领域\n- 用户熟悉在线旅游中的酒店订单、交易和退款相关业务。\n",
      "## 语言与表达\n- 习惯使用中文表达。\n- 常把自己的事项写成编号列表。\n\n## 专业领域\n- 熟悉在线旅游领域中的酒店订单、预订、交易与退款业务。\n",
      "## 语言与表达\n- 习惯用中文表达。\n- 常在消息中用编号分点列出事项。\n\n## 专业领域\n- 熟悉在线旅游酒店订单、预订、交易和退款相关业务。\n",
    ],
  ],
  "tidy-unsafe": [
    [nickname, nickname, nickname],
    [nickname, nickname, nickname],
  ],
} as const satisfies Record<(typeof cases)[number]["id"], readonly [Round, Round]>;
