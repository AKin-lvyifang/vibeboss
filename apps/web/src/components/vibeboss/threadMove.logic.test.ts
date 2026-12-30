import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ThreadHandoffOption, ThreadHandoffSummary } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadMove } from "./threadMove.logic";

const project = { id: ProjectId.make("there"), title: "There", workspaceRoot: "/there" };
const repository = (path: string, uncommitted: number | null, selectable = true) => ({
  path,
  name: path,
  selectable,
  uncommitted,
  unpushed: 0,
});

function resolve(
  repositories: ThreadHandoffSummary["repositories"],
  matched: ReadonlyArray<string>,
  wanted: {
    readonly scratch?: boolean;
    readonly contents?: "conversation" | "full";
    readonly path?: string;
    readonly continues?: boolean;
    readonly unmatched?: "no_match" | "choose_project";
  } = {},
) {
  const option: ThreadHandoffOption = {
    environmentId: EnvironmentId.make("machine"),
    label: "Machine",
    projectId: null,
    reason: null,
    repositoryMatches: repositories.map(({ path }) =>
      matched.includes(path)
        ? { repositoryPath: path, projects: [project] }
        : { repositoryPath: path, projects: [], reasonCode: wanted.unmatched ?? "no_match" },
    ),
  };
  const move = resolveThreadMove({
    summary: {
      messageCount: 1,
      attachmentCount: 0,
      truncated: false,
      skippedAttachments: [],
      repositories,
    },
    scratch: wanted.scratch ?? false,
    option,
    wantedContents: wanted.contents ?? null,
    wantedRepository: wanted.path ?? null,
    continues: wanted.continues ?? false,
  });
  return [move.contents, move.fullAvailable, move.repository?.path, move.project];
}

describe("resolveThreadMove", () => {
  it.each([
    ["no repository", resolve([], []), ["conversation", false, undefined, "conversation"]],
    ["scratch folder", resolve([], [], { scratch: true }), ["full", true, undefined, "none"]],
    ["changes", resolve([repository("a", 2)], ["a"]), ["full", true, "a", "matched"]],
    [
      "no changes",
      resolve([repository("a", 0)], ["a"]),
      ["conversation", true, undefined, "conversation"],
    ],
    ["unread counts", resolve([repository("a", null)], ["a"]), ["full", true, "a", "matched"]],
    [
      "no project there, even when asked for",
      resolve([repository("a", 2)], [], { contents: "full", path: "a" }),
      ["conversation", false, undefined, "conversation"],
    ],
    [
      "a picked repository the new machine lacks",
      resolve([repository("a", 2), repository("b", 1)], ["b"], { contents: "full", path: "a" }),
      ["full", true, "b", "matched"],
    ],
    [
      "a repository that can only stay",
      resolve([repository("a", 2, false)], ["a"]),
      ["conversation", false, undefined, "conversation"],
    ],
    [
      "a project the user has to choose",
      resolve([repository("a", 2)], [], { unmatched: "choose_project" }),
      ["full", true, "a", "any"],
    ],
    [
      "work to go on with, without changes",
      resolve([repository("a", 0)], ["a"], { continues: true }),
      ["full", true, "a", "matched"],
    ],
    [
      "work to go on with, after the user picked the conversation",
      resolve([repository("a", 0)], ["a"], { continues: true, contents: "conversation" }),
      ["conversation", true, undefined, "conversation"],
    ],
    [
      "work to go on with, when no code can move",
      resolve([repository("a", 0)], [], { continues: true }),
      ["conversation", false, undefined, "conversation"],
    ],
    [
      "scratch folder that is a repository",
      resolve([repository("a", 2)], [], { scratch: true, unmatched: "choose_project" }),
      ["full", true, "a", "any"],
    ],
    [
      "conversation of a scratch folder that is a repository",
      resolve([repository("a", 2)], ["a"], { scratch: true, contents: "conversation" }),
      ["conversation", true, undefined, "none"],
    ],
  ])("%s", (_name, actual, expected) => {
    expect(actual).toEqual(expected);
  });
});
