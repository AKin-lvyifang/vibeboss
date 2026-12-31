import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServiceInstalled, ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { useGT } from "gt-react";
import { useState } from "react";
import { useAtomCommand } from "../../../state/use-atom-command";
import { vibeBossEnvironment } from "../../../state/vibeboss";
import { toastManager } from "../../ui/toast";
import { usePluginText } from "../plugins/usePlugins";
import { pendingSignIn, reasonOf, serviceErrorText, signInKind, usesGitHub } from "./services";
import { unwrap } from "./useCommunityApi";
import { useServiceSignIn } from "./useServiceSignIn";

const { services: commands, list: listCommand } = vibeBossEnvironment.plugins;
type Preview = { current: ServiceListing; target: ServiceListing; consentRef: string };

/** Everything the community and the settings list do to services; `page` owns where details open. */
export function useServicePlugins(
  environmentId: EnvironmentId,
  entries: readonly ServiceInstalled[],
  page: {
    show: (id?: string) => void;
    open: (prompt: string) => void;
    /** The listing the caller holds is out of date. */
    reload?: () => void;
  },
) {
  const gt = useGT();
  const text = usePluginText();
  const options = { reportFailure: false };
  const install = useAtomCommand(commands.install, options);
  const prepare = useAtomCommand(commands.prepare, options);
  const setEnabled = useAtomCommand(commands.setEnabled, options);
  const remove = useAtomCommand(commands.remove, options);
  const signOut = useAtomCommand(commands.signOut, options);
  const saveKey = useAtomCommand(commands.saveKey, options);
  const removeKey = useAtomCommand(commands.removeKey, options);
  const list = useAtomCommand(listCommand, options);
  const canWrite = useAtomValue(commands.install.permissionAtom(environmentId));
  const signIn = useServiceSignIn(environmentId);
  const [busy, setBusy] = useState<string>();
  const [preview, setPreview] = useState<Preview>();
  const [removing, setRemoving] = useState<string>();
  const [leaving, setLeaving] = useState<string>();
  const installed = (id: string) => entries.find((entry) => entry.plugin.id === id);
  const success = (title: string) => toastManager.add({ type: "success", title });

  /** Runs one change at a time; resolves to whether it took. */
  const change = async (id: string, apply: () => Promise<void>) => {
    if (busy || !canWrite) return false;
    setBusy(id);
    const done = await apply().then(
      () => true,
      (error: unknown) => {
        if (reasonOf(error) === "changed") {
          setPreview(undefined);
          page.reload?.();
        }
        toastManager.add({ type: "error", title: serviceErrorText(error, gt) });
        return false;
      },
    );
    setBusy(undefined);
    return done;
  };
  const request = ({ id, digest }: ServiceListing) => ({ environmentId, input: { id, digest } });

  const leave = ({ plugin }: ServiceInstalled) =>
    change(plugin.id, async () => {
      const login = signInKind(plugin) === "login";
      const name = text(plugin.name);
      if (usesGitHub(plugin)) {
        // A failure already has its own toast.
        if (!(await signIn.signOutOfGitHub())) return;
      } else unwrap(await (login ? signOut : removeKey)(request(plugin)));
      signIn.clear();
      setLeaving(undefined);
      success(login ? gt`Signed out of ${{ name }}.` : gt`Key removed.`);
    });
  const beginSignIn = (plugin: ServiceListing) => {
    page.show(plugin.id);
    void signIn.begin(plugin);
  };
  return {
    text,
    canWrite,
    busy,
    installed,
    signIn,
    preview,
    removing: removing === undefined ? undefined : installed(removing),
    leaving: leaving === undefined ? undefined : installed(leaving),
    show: page.show,
    use: (plugin: ServiceListing) => page.open(text(plugin.example)),
    askRemove: (plugin: ServiceListing) => setRemoving(plugin.id),
    dismiss: () => {
      setPreview(undefined);
      setRemoving(undefined);
      setLeaving(undefined);
    },
    beginSignIn,
    install: async (plugin: ServiceListing) => {
      let entry: ServiceInstalled | undefined;
      const done = await change(plugin.id, async () => {
        const result = unwrap(await install(request(plugin)));
        entry = result.installedServices?.find((item) => item.plugin.id === plugin.id);
      });
      if (!done) return;
      // GitHub may be signed in from source control settings already.
      const kind = entry ? pendingSignIn(entry) : signInKind(plugin);
      const name = text(plugin.name);
      if (kind === "login") beginSignIn(plugin);
      else if (kind === "key") page.show(plugin.id);
      else success(gt`${{ name }} is installed.`);
    },
    prepare: (plugin: ServiceListing) =>
      change(plugin.id, async () => setPreview(unwrap(await prepare(request(plugin))))),
    update: () => {
      if (!preview) return;
      const { target, consentRef } = preview;
      const name = text(target.name);
      return change(target.id, async () => {
        const { environmentId, input } = request(target);
        unwrap(await install({ environmentId, input: { ...input, consentRef } }));
        setPreview(undefined);
        success(gt`Updated “${{ name }}”.`);
      });
    },
    setEnabled: ({ plugin }: ServiceInstalled, enabled: boolean) =>
      change(plugin.id, async () => {
        const { environmentId, input } = request(plugin);
        unwrap(await setEnabled({ environmentId, input: { ...input, enabled } }));
      }),
    remove: ({ plugin }: ServiceInstalled) =>
      change(plugin.id, async () => {
        unwrap(await remove(request(plugin)));
        signIn.clear();
        setRemoving(undefined);
        page.show();
        success(gt`Plugin uninstalled.`);
      }),
    /** Signs out, or removes the saved key. GitHub asks first, as it signs out elsewhere too. */
    askLeave: (entry: ServiceInstalled) =>
      usesGitHub(entry.plugin) ? setLeaving(entry.plugin.id) : void leave(entry),
    leave,
    /** Resolves to what to tell the user beside the field, or undefined once saved. */
    saveKey: async (plugin: ServiceListing, values: Record<string, string>) => {
      const { environmentId, input } = request(plugin);
      const result = await saveKey({ environmentId, input: { ...input, values } });
      if (result._tag === "Failure") return serviceErrorText(squashAtomCommandFailure(result), gt);
      success(gt`Key saved.`);
      return;
    },
    recheck: (plugin: ServiceListing) =>
      change(plugin.id, async () => {
        unwrap(await list({ environmentId, input: { refresh: true } }));
      }),
  };
}
export type ServicePlugins = ReturnType<typeof useServicePlugins>;
