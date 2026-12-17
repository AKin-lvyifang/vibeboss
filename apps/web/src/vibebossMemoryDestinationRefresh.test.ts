import {
  EnvironmentId,
  type MemoryProposal,
  memoryProposalExamples,
  ProjectId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./state/vibeboss", () => ({ vibeBossEnvironment: {} }));

const { refreshMemoryDestinations } = await import("./vibebossMemoryDestinationRefresh");

const env = EnvironmentId.make("remote-box");
/** Each family hands back its name and target, so the test sees exactly which reads were redone. */
const families = new Proxy(
  {},
  {
    get: (_target, name: string) => (target: { environmentId: string; input: unknown }) =>
      `${name} ${target.environmentId} ${JSON.stringify(target.input)}`,
  },
) as never;

function refreshed(proposal: MemoryProposal, ok: ReadonlyArray<string>) {
  const registry = { refresh: vi.fn() };
  refreshMemoryDestinations(
    registry,
    env,
    {
      proposal,
      results: proposal.items.map((item) => ({
        itemId: item.itemId,
        ok: ok.includes(item.itemId),
      })),
    },
    families,
  );
  return registry.refresh.mock.calls.map(([atom]) => atom);
}

describe("refreshMemoryDestinations", () => {
  it("reads the lead rules again on the card's machine once a rule is written", () => {
    expect(refreshed(memoryProposalExamples.rules, ["release"])).toEqual([
      "state remote-box {}",
      "rulesHistory remote-box {}",
      'rulesHistory remote-box {"includeChanges":true}',
      "rulesWorkflow remote-box {}",
    ]);
  });

  it("reads personal and pitfall memory again with the inputs their pages use", () => {
    expect(refreshed(memoryProposalExamples.personal, ["background"])).toEqual([
      "state remote-box {}",
      "personalMemory remote-box {}",
    ]);
    expect(refreshed(memoryProposalExamples.pitfall, ["button"])).toEqual([
      'tasteList remote-box {"includeUnclassified":true}',
      "tasteList remote-box {}",
      'tasteList remote-box {"includeUnclassified":true,"filter":"superseded"}',
    ]);
    const pitfall = memoryProposalExamples.pitfall;
    const item = {
      ...pitfall.items[0]!,
      tasteResult: { kind: "supersede", entryId: "taste-new", title: "详情放右侧面板" },
    } satisfies MemoryProposal["items"][number];
    expect(refreshed({ ...pitfall, items: [item] }, [item.itemId])).toContain(
      'tasteDetail remote-box {"id":"taste-new"}',
    );
  });

  it("reads the project's memory and the written file again", () => {
    const projectId = ProjectId.make("example-project");
    const item = {
      ...memoryProposalExamples.personal.items[0]!,
      destination: { kind: "project_memory", label: "项目记忆", scope: "project", projectId },
      viewTarget: { id: "spec/卡片.md" },
    } satisfies MemoryProposal["items"][number];
    expect(
      refreshed({ ...memoryProposalExamples.personal, items: [item] }, ["background"]),
    ).toEqual([
      'memory remote-box {"projectId":"example-project"}',
      'memoryLog remote-box {"projectId":"example-project"}',
      'readMemory remote-box {"projectId":"example-project","path":"spec/卡片.md"}',
    ]);
  });

  it("leaves alone items the click did not change and registered files", () => {
    expect(refreshed(memoryProposalExamples.rules, [])).toEqual([]);
    expect(refreshed(memoryProposalExamples.standards, ["undo", "hud", "copy"])).toEqual([]);
  });
});
