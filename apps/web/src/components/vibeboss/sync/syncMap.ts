import {
  fleetEnvironmentNodeId,
  type FleetEdge,
  type FleetGraph,
  type FleetLayout,
  type FleetNode,
  isRouteEdge,
} from "@t3tools/client-runtime/environments-map";
import type { SyncState } from "@t3tools/contracts/vibebossSync";
import * as DateTime from "effect/DateTime";

import type { SyncDevice } from "./syncState";

const EPOCH = DateTime.makeUnsafe(0);

/** A link that only keeps a lane free between two machines; the sync lines are drawn over it. */
function lane(from: SyncDevice, to: SyncDevice): FleetEdge {
  const ids = {
    from: fleetEnvironmentNodeId(from.environmentId),
    to: fleetEnvironmentNodeId(to.environmentId),
  };
  return {
    id: `link:${ids.from}>${ids.to}`,
    kind: "link",
    ...ids,
    sourceEnvironmentId: from.environmentId,
    health: { kind: "reachable", expiresInDays: null },
    link: {
      environmentId: to.environmentId,
      label: to.label,
      urls: [],
      access: "full-access",
      linkedAt: EPOCH,
      expiresAt: EPOCH,
      lastReachedAt: null,
      lastError: null,
      status: "reachable",
    },
  };
}

/**
 * The machines and their routes with one lane down the group in place of the links. A computer in
 * the group that this app only knows through a link stands with the others.
 */
export function syncGraph(graph: FleetGraph, state: SyncState | null): FleetGraph {
  const devices = state?.devices ?? [];
  const byNode = new Map(
    devices.map((device) => [fleetEnvironmentNodeId(device.environmentId), device]),
  );
  const nodes = graph.nodes.flatMap((node): ReadonlyArray<FleetNode> => {
    if (node.kind === "client" || node.kind === "environment") return [node];
    const device = byNode.get(node.id);
    if (device === undefined) return node.kind === "connect" ? [node] : [];
    return [
      {
        id: node.id,
        kind: "environment",
        environmentId: node.environmentId,
        label: node.label,
        machine: node.kind === "connect" ? node.machine : null,
        phase: device.online ? "connected" : "offline",
        enabled: true,
        routeCount: 0,
        outgoing: "unknown",
        outgoingError: null,
        linking: "disconnected",
        mintable: false,
        canWriteAccess: false,
        hasLinkAddress: false,
      },
    ];
  });
  const order = nodes.flatMap((node) => byNode.get(node.id) ?? []);
  const lanes = order.slice(1).flatMap((device, index) => {
    const above = order[index]!;
    return [lane(above, device), lane(device, above)];
  });
  return { nodes, edges: [...graph.edges.filter(isRouteEdge), ...lanes], phone: true };
}

interface SyncLine {
  readonly key: string;
  readonly d: string;
  readonly active: boolean;
  /** Where a branch leaves the trunk. */
  readonly joint?: { readonly x: number; readonly y: number };
  readonly arrows: ReadonlyArray<string>;
}
export interface SyncControlPlace {
  readonly devices: ReadonlyArray<SyncDevice>;
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

const HEIGHT = 22;
const rightArrow = (x: number, y: number) => `M${x - 8} ${y - 4.5}L${x} ${y}L${x - 8} ${y + 4.5}Z`;
const upArrow = (x: number, y: number) => `M${x - 4.5} ${y + 8}L${x} ${y}L${x + 4.5} ${y + 8}Z`;

/**
 * Two computers share one line with one control. More of them hang off a trunk, each on its own
 * branch with its own control, below the names of its routes.
 */
export function syncLines(
  layout: FleetLayout,
  state: SyncState,
): { readonly lines: ReadonlyArray<SyncLine>; readonly controls: ReadonlyArray<SyncControlPlace> } {
  const placed = state.devices
    .flatMap((device) => {
      const id = fleetEnvironmentNodeId(device.environmentId);
      const rect = layout.nodes.get(id);
      return rect === undefined ? [] : [{ device, id, rect }];
    })
    .toSorted((a, b) => a.rect.y - b.rect.y);
  const joined = (device: SyncDevice) => state.enabled && device.included;
  const [first, second] = placed;
  if (placed.length === 2 && first !== undefined && second !== undefined) {
    const link = layout.links.get(`link:${first.id}>${second.id}`);
    if (link === undefined || link.badge === null) return { lines: [], controls: [] };
    const active = joined(first.device) && joined(second.device);
    const back = link.twoWay?.backArrow;
    const width = Math.min(108, link.badge.width);
    return {
      lines: [
        {
          key: "pair",
          d: link.d,
          active,
          arrows: active
            ? [link.arrow, ...(back === undefined ? [] : [back])].map((arrow) =>
                rightArrow(arrow.x, arrow.y),
              )
            : [],
        },
      ],
      controls: [
        {
          devices: [first.device, second.device],
          left: link.badge.side === 1 ? link.badge.x : link.badge.x + link.badge.width - width,
          top: link.badge.y + (link.badge.height - HEIGHT) / 2,
          width,
        },
      ],
    };
  }
  if (placed.length < 2) return { lines: [], controls: [] };

  const pillsOf = (id: string) =>
    [...layout.routes].flatMap(([edge, route]) =>
      edge.startsWith(`route:${id}:`) ? [route.pill] : [],
    );
  const pills = placed.flatMap(({ id }) => pillsOf(id));
  const trunk =
    pills.length === 0 ? first!.rect.x - 112 : Math.min(...pills.map((pill) => pill.x)) - 10;
  const branches = placed.map(({ device, id, rect }) => {
    const names = pillsOf(id).map((pill) => pill.y + pill.height);
    const y = Math.max(rect.y + rect.height / 2 + 22, ...names.map((bottom) => bottom + 14));
    return { device, rect, y, active: joined(device) };
  });
  const active = branches.filter((branch) => branch.active).map((branch) => branch.y);
  const lines = branches.map(({ device, rect, y, active: on }): SyncLine => {
    const straight = y <= rect.y + rect.height - 5;
    const enter = rect.x + 18;
    return {
      key: device.environmentId,
      d: straight
        ? `M${trunk} ${y}H${rect.x - 1}`
        : `M${trunk} ${y}H${enter - 6}Q${enter} ${y} ${enter} ${y - 6}V${rect.y + rect.height + 1}`,
      active: on,
      joint: { x: trunk, y },
      arrows: on ? [straight ? rightArrow(rect.x, y) : upArrow(enter, rect.y + rect.height)] : [],
    };
  });
  const segments = branches.slice(1).map((branch, index): SyncLine => {
    const from = branches[index]!.y;
    return {
      key: `trunk:${branch.device.environmentId}`,
      d: `M${trunk} ${from}V${branch.y}`,
      active: active.length > 1 && from >= Math.min(...active) && branch.y <= Math.max(...active),
      arrows: [],
    };
  });
  return {
    lines: [...segments, ...lines],
    controls: branches.map(({ device, rect, y }) => {
      const room = rect.x - trunk;
      const width = Math.min(108, room - 14);
      return {
        devices: [device],
        left: trunk + (room - width) / 2 - 2,
        top: y - HEIGHT / 2,
        width,
      };
    }),
  };
}

export const CONTROL_HEIGHT = HEIGHT;
