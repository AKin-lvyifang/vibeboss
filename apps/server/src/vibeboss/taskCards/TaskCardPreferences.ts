import { EnvironmentId, IsoDateTime } from "@t3tools/contracts/baseSchemas";
import { TaskCardSettingsPatch, type TaskCardSettings } from "@t3tools/contracts/vibebossTaskCards";
import * as Schema from "effect/Schema";
import { projectFor, type Pair } from "../SyncModel.ts";
import { patchSettings } from "./TaskCardModel.ts";

export const Edits = Schema.Array(
  Schema.Struct({
    patch: TaskCardSettingsPatch,
    at: IsoDateTime,
    writer: Schema.NullOr(EnvironmentId),
  }),
);
type Edit = (typeof Edits.Type)[number];
export const decode = Schema.decodeEffect(Schema.fromJsonString(Edits));
const key = ({ patch }: Edit) =>
  patch.kind === "gate"
    ? JSON.stringify([patch.projectId, patch.gate, patch.size])
    : patch.kind === "resetProject"
      ? JSON.stringify([patch.projectId])
      : patch.kind;

export function receive(
  edits: typeof Edits.Type,
  pairs: readonly Pair[],
  from: EnvironmentId,
  self: EnvironmentId,
) {
  return edits.flatMap((edit): Edit[] => {
    const { patch } = edit;
    const writer = edit.writer ?? from;
    if (!("projectId" in patch) || !patch.projectId) return [{ ...edit, writer }];
    const pair = pairs.find((p) => p.enabled && projectFor(p, from) === patch.projectId);
    const projectId = pair && projectFor(pair, self);
    return projectId ? [{ ...edit, writer, patch: { ...patch, projectId } }] : [];
  });
}

// Keep one timestamp per edited field. A project reset also supersedes older cells
// that were last edited on the other computer.
export function merge(
  settings: TaskCardSettings,
  edits: typeof Edits.Type,
  incoming: typeof Edits.Type,
  self?: EnvironmentId,
) {
  const cells = new Map(edits.map((e) => [key(e), e]));
  const compare = (a: Edit, b: Edit) =>
    a.at.localeCompare(b.at) || (b.writer ?? self ?? "").localeCompare(a.writer ?? self ?? "");
  let changed = false;
  for (const entry of incoming) {
    const old = cells.get(key(entry));
    if (!old || !self || compare(entry, old) > 0) {
      cells.set(key(entry), entry);
      changed = true;
    }
  }
  if (!changed) return null;
  const latest = [...cells.values()]
    .filter((e) => {
      const p = e.patch;
      if (p.kind !== "gate" || !p.projectId) return true;
      const reset = cells.get(JSON.stringify([p.projectId]));
      return !reset || compare(e, reset) > 0;
    })
    .sort(compare);
  let next = settings;
  for (const e of latest) next = patchSettings(next, e.patch);
  return { next, edits: latest };
}
