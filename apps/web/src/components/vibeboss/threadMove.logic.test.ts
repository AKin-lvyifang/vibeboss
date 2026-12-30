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
        : { repositoryPath: path, projects: [], reasonCode: "no_match" as const },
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
  });
  return [move.contents, move.fullAvailable, move.repository?.path];
}

describe("resolveThreadMove", () => {
  it.each([
    ["no repository", resolve([], []), ["conversation", false, undefined]],
    ["scratch folder", resolve([], [], { scratch: true }), ["full", true, undefined]],
    ["changes", resolve([repository("a", 2)], ["a"]), ["full", true, "a"]],
    ["no changes", resolve([repository("a", 0)], ["a"]), ["conversation", true, undefined]],
    ["unread counts", resolve([repository("a", null)], ["a"]), ["full", true, "a"]],
    [
      "no project there, even when asked for",
      resolve([repository("a", 2)], [], { contents: "full", path: "a" }),
      ["conversation", false, undefined],
    ],
    [
      "a picked repository the new machine lacks",
      resolve([repository("a", 2), repository("b", 1)], ["b"], { contents: "full", path: "a" }),
      ["full", true, "b"],
    ],
    [
      "a repository that can only stay",
      resolve([repository("a", 2, false)], ["a"]),
      ["conversation", false, undefined],
    ],
  ])("%s", (_name, actual, expected) => {
    expect(actual).toEqual(expected);
  });
});
