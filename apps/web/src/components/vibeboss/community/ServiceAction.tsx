import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import type { ServiceInstalled, ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleCheckIcon,
  KeyRoundIcon,
  TriangleAlertIcon,
  UserRoundIcon,
} from "lucide-react";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { desktopOnly, pendingSignIn, programOf, signInKind } from "./services";
import { Warning } from "./SkillDialog";
import type { ServicePlugins } from "./useServicePlugins";
import css from "./Community.module.css";

/** What a plugin asks for before it is installed, and where its sign-in stands afterwards. */
export function SignInStatus({
  plugin,
  entry,
  always = false,
}: {
  plugin: PluginListing | ServiceListing;
  /** Unset until it is installed. */
  entry?: ServiceInstalled | "plugin" | undefined;
  /** Keep saying "No sign-in needed" once installed. */
  always?: boolean;
}) {
  const gt = useGT();
  const kind = signInKind(plugin);
  const service = entry === "plugin" ? undefined : entry;
  const status = (tone: "plain" | "ok" | "warn", Icon: typeof CheckIcon, label: string) => (
    <span className={css.signIn} data-tone={tone}>
      <Icon />
      <span>{label}</span>
    </span>
  );
  if (service?.missingProgram) {
    const program = programOf(service.missingProgram).name;
    return status("warn", TriangleAlertIcon, gt`${{ program }} missing`);
  }
  if (service?.status === "unavailable") return status("warn", TriangleAlertIcon, gt`Unavailable`);
  if (kind === "none")
    return entry && !always ? null : status("plain", CheckIcon, gt`No sign-in needed`);
  if (service && !pendingSignIn(service))
    return status("ok", CircleCheckIcon, kind === "login" ? gt`Signed in` : gt`Key saved`);
  if (service?.status === "expired" && kind === "login")
    return status("warn", TriangleAlertIcon, gt`Sign-in expired`);
  return kind === "login"
    ? status("plain", UserRoundIcon, gt`Sign-in required`)
    : status("plain", KeyRoundIcon, gt`Key required`);
}

export function ServiceAction({
  plugin,
  store,
  offline,
  detail = false,
  onEnterKey,
}: {
  plugin: ServiceListing;
  store: ServicePlugins;
  offline: boolean;
  detail?: boolean;
  /** Reach the key field when it is already on screen. */
  onEnterKey?: () => void;
}) {
  const gt = useGT();
  const { busy, canWrite, signIn } = store;
  const entry = store.installed(plugin.id);
  const size = detail ? "default" : "sm";
  const kind = signInKind(plugin);
  if (entry?.blockedReason)
    return detail ? null : <Warning>{gt`This plugin has been blocked.`}</Warning>;
  const button = (label: string, act: () => void, { outline = false, fetches = false } = {}) => (
    <Button
      size={size}
      variant={outline ? "outline" : "default"}
      disabled={!!busy || !canWrite || (fetches && offline)}
      onClick={act}
    >
      {busy === plugin.id ? <Spinner /> : null}
      {label}
    </Button>
  );
  const outdated = entry && entry.plugin.digest !== plugin.digest;
  if (desktopOnly(plugin) && (!entry?.enabled || (outdated && !pendingSignIn(entry))))
    return <span className="text-muted-foreground text-xs">{gt`Desktop only`}</span>;
  if (!entry)
    return button(
      detail && kind === "login" ? gt`Install and sign in` : gt`Install`,
      () => void store.install(plugin),
      { fetches: true },
    );
  if (!entry.enabled) return button(gt`Enable`, () => void store.setEnabled(entry, true));
  const pending = pendingSignIn(entry);
  if (signIn.attempt?.plugin.id === plugin.id)
    return detail ? (
      <Button size={size} disabled>
        {gt`Signing in`}
      </Button>
    ) : (
      button(gt`Sign in`, () => store.show(plugin.id))
    );
  if (pending === "login")
    return button(entry.status === "expired" ? gt`Sign in again` : gt`Sign in`, () =>
      store.beginSignIn(entry.plugin),
    );
  if (pending === "key") return button(gt`Enter key`, onEnterKey ?? (() => store.show(plugin.id)));
  if (outdated) return button(gt`Update`, () => void store.prepare(plugin), { fetches: true });
  if (entry.missingProgram || entry.status === "unavailable")
    return detail ? null : button(gt`View`, () => store.show(plugin.id), { outline: true });
  return (
    <Button
      size={size}
      variant={detail ? "default" : "outline"}
      onClick={() => store.use(entry.plugin)}
    >
      {gt`Open`}
    </Button>
  );
}
