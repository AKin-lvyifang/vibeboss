import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SyncDeviceLimitError, SyncError, type SyncState } from "@t3tools/contracts/vibebossSync";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { toastManager } from "../../ui/toast";
import { startingDevices, type SyncPair, type SyncSelection } from "./syncState";
import { issueText } from "./syncText";

const isDeviceLimit = Schema.is(SyncDeviceLimitError);
const isSyncError = Schema.is(SyncError);
const QUIET = { reportFailure: false } as const;

/** Keeps the last value on screen while the next version of it loads. */
export function useHeld<A>(value: A | null): A | null {
  const [held, setHeld] = useState(value);
  if (value !== null && value !== held) setHeld(value);
  return value ?? held;
}

/** The sync group as `environmentId` sees it, and every change the page can make to it. */
export function useSync(environmentId: EnvironmentId) {
  const gt = useGT();
  const messages = useMessages();
  const atoms = vibeBossEnvironment.sync;
  const live = useEnvironmentQuery(atoms.subscribe({ environmentId, input: {} }));
  // An answer shows until the stream moves on from what the change was made against.
  const [answer, setAnswer] = useState<{ basis: SyncState | null; state: SyncState } | null>(null);
  const [selection, setSelection] = useState<SyncSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const state = answer !== null && answer.basis === live.data ? answer.state : live.data;
  const catalog = useHeld(
    useEnvironmentQuery(
      state === null
        ? null
        : atoms.catalog({ environmentId, input: { version: state.catalogVersion } }),
    ).data,
  );
  const allowed = useAtomValue(atoms.setEnabled.permissionAtom(environmentId));
  const setEnabled = useAtomCommand(atoms.setEnabled, QUIET);
  const setContent = useAtomCommand(atoms.setContent, QUIET);
  const setMember = useAtomCommand(atoms.setMember, QUIET);
  const saveProject = useAtomCommand(atoms.saveProject, QUIET);
  const restore = useAtomCommand(atoms.restore, QUIET);

  const explain = (failure: unknown) => {
    if (isDeviceLimit(failure)) {
      return gt`The VibeBoss connection syncs up to ${{ limit: failure.limit }} computers. Disconnect one first, or use your own Cloudflare tunnel.`;
    }
    if (isSyncError(failure)) {
      const issue = failure.issues?.[0];
      if (issue !== undefined && state !== null) return issueText(gt, state, catalog, issue);
      if (failure.reason === "version_conflict") {
        return gt`This was updated elsewhere. The latest is loaded, try again.`;
      }
      if (failure.reason === "unavailable") {
        return gt`Sync is not available on this environment right now.`;
      }
      if (failure.reason === "not_restorable") return gt`This version can no longer be restored.`;
    }
    return failure instanceof Error
      ? (errorDisplayMessage(failure, messages) ?? undefined)
      : undefined;
  };

  /** One change at a time: each is made against the version the one before it brought back. */
  const send = async <E>(
    change: (expectedVersion: string) => Promise<AtomCommandResult<SyncState, E>>,
  ) => {
    if (state === null || sending.current) return false;
    sending.current = true;
    setBusy(true);
    const result = await change(state.version).finally(() => {
      sending.current = false;
      setBusy(false);
      setSelection(null);
    });
    if (result._tag === "Success") {
      setAnswer({ basis: live.data, state: result.value });
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    live.refresh();
    toastManager.add({
      type: "error",
      title: gt`Not saved`,
      description: explain(squashAtomCommandFailure(result)),
    });
    return false;
  };

  return {
    environmentId,
    state: state === null || selection === null ? state : { ...state, selection },
    catalog,
    error: live.error,
    retry: live.refresh,
    locked: busy || !allowed,
    setEnabled: (
      enabled: boolean,
      titles?: ReadonlyArray<{ readonly pairId: string; readonly title: string }>,
    ) =>
      send(async (current) => {
        let expectedVersion = current;
        // Turning on needs everyone in the group online, so those that cannot join step out first.
        if (enabled && state !== null) {
          const starting = startingDevices(state);
          for (const device of state.devices) {
            const included = starting.includes(device);
            if (included === device.included) continue;
            const changed = await setMember({
              environmentId,
              input: { expectedVersion, environmentId: device.environmentId, included },
            });
            if (changed._tag !== "Success") return changed;
            expectedVersion = changed.value.version;
          }
        }
        return setEnabled({
          environmentId,
          input: {
            expectedVersion,
            enabled,
            ...(titles === undefined || titles.length === 0 ? {} : { titles }),
          },
        });
      }),
    setContent: (next: SyncSelection) => {
      setSelection(next);
      return send((expectedVersion) =>
        setContent({ environmentId, input: { expectedVersion, selection: next } }),
      );
    },
    setMember: (member: EnvironmentId, included: boolean) =>
      send((expectedVersion) =>
        setMember({
          environmentId,
          input: { expectedVersion, environmentId: member, included },
        }),
      ),
    saveProject: (pair: Omit<SyncPair, "pairId"> & { readonly pairId?: string }) =>
      send((expectedVersion) =>
        saveProject({ environmentId, input: { expectedVersion, ...pair } }),
      ),
    restore: (recordId: string, expectedItemVersion: string) =>
      send((expectedVersion) =>
        restore({ environmentId, input: { expectedVersion, recordId, expectedItemVersion } }),
      ),
  };
}

export type Sync = ReturnType<typeof useSync>;
/** The page's data once it has arrived. */
export type LoadedSync = Sync & { readonly state: SyncState };
