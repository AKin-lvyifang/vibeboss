import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SUPER_AGENT_AUTO_START,
  type SuperAgentState,
} from "@t3tools/contracts/vibebossSuperAgent";
import { DEFAULT_TASK_CARD_SETTINGS } from "@t3tools/contracts/vibebossTaskCards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  openSuperAgent,
  autoStartHours,
  chooseSuperAgentHost,
  createSuperAgentReach,
  findSuperAgentHost,
  patchTaskCardSettings,
  superAgentTakeover,
  taskCardGate,
  taskCardGateDifferences,
  taskCardGateStops,
  waitingCountLabel,
  type SuperAgentMachine,
} from "./vibebossSuperAgent.ts";

const home = EnvironmentId.make("env-home");
const office = EnvironmentId.make("env-office");
const project = ProjectId.make("project-1");

const state = (host: SuperAgentState["host"]): SuperAgentState => ({
  revision: 1,
  host,
  projectId: null,
  threadId: null,
  modelSelection: null,
  drivers: [],
  robot: "crown",
  robotChosen: false,
  autoStart: DEFAULT_SUPER_AGENT_AUTO_START,
  level: { level: 1, points: 0, target: 100 },
});
const claim = (environmentId: EnvironmentId, epoch: number) => ({
  environmentId,
  epoch,
  label: environmentId,
  claimedAt: "2027-01-01T00:00:00.000Z",
});
const machine = (
  environmentId: EnvironmentId,
  host: SuperAgentState["host"],
  status: SuperAgentMachine["status"] = "online",
): SuperAgentMachine => ({ environmentId, label: environmentId, status, state: state(host) });

describe("chooseSuperAgentHost", () => {
  it("takes the newest claim, even one only an offline machine reported", () => {
    const machines = [machine(home, claim(home, 1)), machine(office, claim(office, 2), "offline")];
    expect(chooseSuperAgentHost(machines)?.environmentId).toBe(office);
  });

  it("settles equal claims by the lower environment id, whatever the order", () => {
    const machines = [machine(office, claim(office, 3)), machine(home, claim(home, 3))];
    expect(chooseSuperAgentHost(machines)?.environmentId).toBe(home);
    expect(chooseSuperAgentHost(machines.toReversed())?.environmentId).toBe(home);
  });

  it("has no host before the first use", () => {
    expect(chooseSuperAgentHost([machine(home, null)])).toBeNull();
    expect(chooseSuperAgentHost([])).toBeNull();
  });
});

describe("superAgentTakeover", () => {
  const offlineHome = machine(home, claim(home, 1), "offline");

  it("names the machine in use when the host is offline", () => {
    const other = machine(EnvironmentId.make("env-a"), null);
    expect(
      superAgentTakeover([offlineHome, other, machine(office, claim(home, 1))], office),
    ).toMatchObject({ from: { environmentId: home }, to: { environmentId: office } });
  });

  it("falls back to another connected machine, and to none", () => {
    expect(superAgentTakeover([offlineHome, machine(office, null)], home)?.to?.environmentId).toBe(
      office,
    );
    expect(
      superAgentTakeover([offlineHome, machine(office, null, "offline")], home)?.to,
    ).toBeNull();
  });

  it("stays quiet while the host is online, still connecting or unknown here", () => {
    expect(superAgentTakeover([machine(home, claim(home, 1))], home)).toBeNull();
    expect(superAgentTakeover([machine(home, claim(home, 1), "connecting")], home)).toBeNull();
    expect(superAgentTakeover([machine(office, claim(home, 1))], office)).toBeNull();
  });
});

describe("findSuperAgentHost", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const connection = () => {
    let online = false;
    const listeners = new Set<() => void>();
    return {
      isOnline: () => online,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      connect: () => {
        online = true;
        for (const listener of listeners) listener();
      },
      listeners,
    };
  };

  it("tries twice and gives up within 25 seconds", async () => {
    const host = connection();
    const retry = vi.fn();
    const result = findSuperAgentHost({ ...host, retry, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(24_999);
    expect(retry).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("lost");
    expect(host.listeners.size).toBe(0);
  });

  it("stops as soon as the host answers", async () => {
    const host = connection();
    const retry = vi.fn();
    const result = findSuperAgentHost({ ...host, retry, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(3_000);
    host.connect();
    expect(await result).toBe("found");
    expect(retry).toHaveBeenCalledTimes(1);
    expect(host.listeners.size).toBe(0);
  });

  it("stops at once when the conversation is closed", async () => {
    const host = connection();
    const stop = new AbortController();
    const result = findSuperAgentHost({ ...host, retry: () => {}, signal: stop.signal });
    await vi.advanceTimersByTimeAsync(1_000);
    stop.abort();
    expect(await result).toBe("stopped");
    expect(host.listeners.size).toBe(0);
  });
});

it("opens by itself once the agents are checked, however early the first try was", async () => {
  const answers = [Promise.resolve("noAgent"), Promise.resolve("opened")];
  const results: string[] = [];
  let agentsChanged = () => {};
  let listening = true;
  const stop = openSuperAgent({
    open: () => answers.shift()!,
    subscribe: (retry) => {
      agentsChanged = retry;
      return () => void (listening = false);
    },
    onResult: (result) => results.push(result),
  });
  await Promise.resolve();
  expect(results).toEqual(["noAgent"]);
  agentsChanged();
  await Promise.resolve();
  expect(results).toEqual(["noAgent", "opened"]);
  stop();
  expect(listening).toBe(false);
});
describe("createSuperAgentReach", () => {
  const setup = (outcome: "found" | "lost" | "stopped") => {
    const find = vi.fn(async () => outcome);
    const takeOver = vi.fn(async () => office);
    return { find, takeOver, input: { host: home, find, takeOver } };
  };

  it("takes over once when the button and a message ask together", async () => {
    const { find, takeOver, input } = setup("lost");
    const { reach } = createSuperAgentReach();
    const both = Promise.all([reach(input), reach(input)]);
    expect(takeOver).not.toHaveBeenCalled();
    expect(await both).toEqual([office, office]);
    expect(find).toHaveBeenCalledTimes(1);
    expect(takeOver).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["found", home],
    ["stopped", null],
  ] as const)("leaves the host alone when the search ends as %s", async (outcome, expected) => {
    const { takeOver, input } = setup(outcome);
    expect(await createSuperAgentReach().reach(input)).toBe(expected);
    expect(takeOver).not.toHaveBeenCalled();
  });
});

describe("task card gates", () => {
  const all = DEFAULT_TASK_CARD_SETTINGS;
  const merge = { kind: "gate", gate: "merge", size: "medium" } as const;

  it("counts how often each size stops", () => {
    expect(
      (["small", "medium", "large"] as const).map((size) => taskCardGateStops(all, null, size)),
    ).toEqual([1, 4, 6]);
  });

  it("keeps only what a project changes and drops a cell set back by hand", () => {
    const changed = patchTaskCardSettings(all, { ...merge, projectId: project, ask: false });
    expect(taskCardGate(changed, project, "merge", "medium")).toBe(false);
    expect(taskCardGate(changed, null, "merge", "medium")).toBe(true);
    expect(taskCardGateDifferences(changed, project)).toBe(1);
    expect(taskCardGateStops(changed, project, "medium")).toBe(3);
    expect(
      patchTaskCardSettings(changed, { ...merge, projectId: project, ask: true }).projects,
    ).toEqual([]);
    expect(
      patchTaskCardSettings(changed, { kind: "resetProject", projectId: project }).projects,
    ).toEqual([]);
  });

  it("passes a change for every project on to cells a project has not set", () => {
    const own = patchTaskCardSettings(all, { ...merge, projectId: project, ask: false });
    const next = patchTaskCardSettings(own, {
      kind: "gate",
      projectId: null,
      gate: "check",
      size: "small",
      ask: true,
    });
    expect(taskCardGate(next, project, "check", "small")).toBe(true);
    expect(taskCardGate(next, project, "merge", "medium")).toBe(false);
    // Everyone now matches the project, so nothing of its own is left.
    expect(patchTaskCardSettings(own, { ...merge, projectId: null, ask: false }).projects).toEqual(
      [],
    );
  });

  it("leaves a step that a size does not have alone", () => {
    const next = patchTaskCardSettings(all, {
      kind: "gate",
      projectId: null,
      gate: "plan",
      size: "small",
      ask: true,
    });
    expect(taskCardGate(next, null, "plan", "small")).toBeNull();
  });
});

it("writes hours and counts the way the pages show them", () => {
  expect(autoStartHours(DEFAULT_SUPER_AGENT_AUTO_START)).toBe("23:00–07:00");
  expect([0, 4, 99, 100].map(waitingCountLabel)).toEqual([null, "4", "99", "99+"]);
});
