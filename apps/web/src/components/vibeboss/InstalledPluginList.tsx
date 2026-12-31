import { useAtomValue } from "@effect/atom-react";
import { offersMcpSignIn } from "@t3tools/client-runtime/tools-settings";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { McpGatewayServer } from "@t3tools/contracts/provider";
import type { PluginInstalled } from "@t3tools/contracts/vibebossPlugins";
import type { ServiceInstalled } from "@t3tools/contracts/vibebossServicePlugins";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleCheckIcon,
  EllipsisIcon,
  LogOutIcon,
  PencilIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { isElectron } from "../../env";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { useMcpSignInDialog } from "../chat/McpSignInDialog";
import { McpServerIcon } from "../McpServerIcon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { Source } from "./community/Catalog";
import { InstalledPluginDetails, RemovePluginDialog } from "./community/PluginDialog";
import { SignInStatus } from "./community/ServiceAction";
import { ServiceConfirmation, ServiceDialog } from "./community/ServiceDialog";
import { ServiceIcon } from "./community/ServiceIcon";
import { desktopOnly, hasSignIn, pendingSignIn, signInKind } from "./community/services";
import { useRemovePlugin } from "./community/useCommunityPlugins";
import { useOpenDraft } from "./community/useOpenDraft";
import { useServicePlugins, type ServicePlugins } from "./community/useServicePlugins";
import type { ShownMcpFailure } from "./McpFailureMarks";
import { usePluginActivation } from "./plugins/PluginActivation";
import { PluginIcon } from "./plugins/PluginNavigation";
import { usePluginText } from "./plugins/usePlugins";
import css from "./InstalledPluginList.module.css";

/** A server the user added by hand; the page keeps its editing, switching and removal. */
export interface AddedServer {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly failures: ReadonlyArray<ShownMcpFailure> | undefined;
  readonly control: ReactNode;
  readonly edit: () => void;
  readonly remove: () => void;
}

function Row({
  icon,
  name,
  source,
  status,
  control,
  menu,
  off,
  open,
  feedback,
}: {
  icon: ReactNode;
  name: string;
  source: ReactNode;
  status: ReactNode;
  control: ReactNode;
  menu: ReactNode;
  off: boolean;
  open: () => void;
  feedback?: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className={css.row} data-off={off}>
      <span className={css.icon}>{icon}</span>
      <div className={css.name}>
        <button type="button" onClick={open}>
          {name}
        </button>
        {source}
      </div>
      <div className={css.status}>{status}</div>
      <div className={css.switch}>{control}</div>
      <div className={css.more}>
        <Menu>
          <MenuTrigger
            render={<Button size="icon-sm" variant="ghost" aria-label={gt`More for ${{ name }}`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">{menu}</MenuPopup>
        </Menu>
      </div>
      {feedback ? <div className={css.feedback}>{feedback}</div> : null}
    </div>
  );
}

function Note({ tone, label }: { tone?: "ok" | "warn"; label: string }) {
  const Icon = tone === "ok" ? CircleCheckIcon : tone === "warn" ? TriangleAlertIcon : CheckIcon;
  return (
    <span className={css.note} data-tone={tone}>
      <Icon />
      <span>{label}</span>
    </span>
  );
}

function Fix({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={css.fix} disabled={disabled} onClick={onClick}>
      <TriangleAlertIcon />
      <span>{label}</span>
    </button>
  );
}

function ServiceRow({ entry, store }: { entry: ServiceInstalled; store: ServicePlugins }) {
  const gt = useGT();
  const { plugin, enabled, blockedReason, delisted, status } = entry;
  const { busy, canWrite } = store;
  const name = store.text(plugin.name);
  const login = signInKind(plugin) === "login";
  const locked = !!busy || !canWrite;
  const pending = pendingSignIn(entry);
  return (
    <Row
      icon={<ServiceIcon plugin={plugin} className="size-5.5" />}
      name={name}
      source={<Source label="official" />}
      off={!enabled}
      open={() => store.show(plugin.id)}
      status={
        blockedReason ? (
          <Note tone="warn" label={gt`Blocked`} />
        ) : pending === "login" ? (
          <Fix
            label={status === "expired" ? gt`Sign in again` : gt`Sign in`}
            disabled={locked}
            onClick={() => store.beginSignIn(plugin)}
          />
        ) : pending === "key" ? (
          <Fix label={gt`Enter key`} disabled={locked} onClick={() => store.show(plugin.id)} />
        ) : delisted ? (
          <Note tone="warn" label={gt`Delisted`} />
        ) : (
          <SignInStatus plugin={plugin} entry={entry} always />
        )
      }
      control={
        <Switch
          size="sm"
          aria-label={name}
          checked={enabled}
          disabled={locked || !!blockedReason || (!enabled && desktopOnly(plugin))}
          onCheckedChange={(value) => void store.setEnabled(entry, value)}
        />
      }
      menu={
        <>
          {hasSignIn(entry) ? (
            <MenuItem disabled={locked} onClick={() => store.askLeave(entry)}>
              <LogOutIcon />
              {login ? gt`Sign out` : gt`Remove key`}
            </MenuItem>
          ) : null}
          <MenuItem variant="destructive" disabled={locked} onClick={() => store.askRemove(plugin)}>
            <Trash2Icon />
            {gt`Uninstall`}
          </MenuItem>
        </>
      }
    />
  );
}

function AddedServerRow({
  environmentId,
  server,
  listed,
}: {
  environmentId: EnvironmentId;
  server: AddedServer;
  listed: McpGatewayServer | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, config, failures, control, edit, remove } = server;
  const { transport } = config;
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, { reportFailure: false });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const input = { server: name };
  const canSignIn = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const { begin, dialog } = useMcpSignInDialog({
    server: name,
    start: async () => {
      const result = await start({ environmentId, input });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await complete({ environmentId, input: { ...input, callbackUrl } });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });
  const leave = async () => {
    const result = await signOut({ environmentId, input });
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Couldn't sign out of ${{ server: name }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : { type: "success", title: gt`Signed out of ${{ server: name }}` },
    );
  };
  const variables = transport.type === "stdio" ? transport.env : transport.headers;
  const failed = config.enabled && failures?.length;
  return (
    <>
      <Row
        icon={
          <McpServerIcon
            icon={listed?.icon}
            command={transport.type === "stdio"}
            className="size-5"
          />
        }
        name={name}
        source={<span className={css.own}>{gt`Added by you`}</span>}
        off={!config.enabled}
        open={edit}
        status={
          listed && offersMcpSignIn(listed) && config.enabled ? (
            <Fix label={gt`Sign in`} disabled={!canSignIn} onClick={() => void begin()} />
          ) : failed ? (
            <SharedTooltipTrigger
              label={gt`${{ agent: [...new Set(failures.map((f) => f.agent))].join(", ") }} couldn't start it`}
              render={<span className="flex min-w-0" />}
            >
              <Note
                tone="warn"
                label={gt({
                  context: "badge: an agent failed to start this MCP server",
                })`Not started`}
              />
            </SharedTooltipTrigger>
          ) : listed?.signIn === "signed-in" ? (
            <Note tone="ok" label={gt`Signed in`} />
          ) : variables.some((variable) => variable.valueRedacted === true) ? (
            <Note tone="ok" label={gt`Key saved`} />
          ) : listed?.signIn === "unreachable" && config.enabled ? (
            <Note tone="warn" label={gt`Unavailable`} />
          ) : (
            <Note label={gt`No sign-in needed`} />
          )
        }
        control={control}
        menu={
          <>
            <MenuItem onClick={edit}>
              <PencilIcon />
              {gt`Edit`}
            </MenuItem>
            {listed?.signIn === "signed-in" ? (
              <MenuItem disabled={!canSignIn} onClick={() => void leave()}>
                <LogOutIcon />
                {gt`Sign out`}
              </MenuItem>
            ) : null}
            <MenuItem variant="destructive" onClick={remove}>
              <Trash2Icon />
              {gt`Remove`}
            </MenuItem>
          </>
        }
      />
      {dialog}
    </>
  );
}

/** Community plugins and servers the user added, in one list with the same columns. */
export function InstalledPluginList({
  environmentId,
  services,
  plugins,
  added,
}: {
  environmentId: EnvironmentId;
  services: readonly ServiceInstalled[];
  plugins: readonly PluginInstalled[];
  added: readonly AddedServer[];
}) {
  const gt = useGT();
  const text = usePluginText();
  const navigate = useNavigate();
  const { openDraft } = useOpenDraft(environmentId);
  const commands = vibeBossEnvironment.plugins;
  const canToggle = useAtomValue(commands.setEnabled.permissionAtom(environmentId));
  const canRemove = useAtomValue(commands.remove.permissionAtom(environmentId));
  const activation = usePluginActivation(environmentId);
  const removePlugin = useRemovePlugin(environmentId);
  const [service, showService] = useState<string>();
  const [dialog, setDialog] = useState<{ mode: "detail" | "remove"; id: string }>();
  const [busy, setBusy] = useState<string>();
  const gateway = useEnvironmentQuery(
    added.length ? serverEnvironment.mcpGatewayServers({ environmentId, input: {} }) : null,
  ).data;
  const store = useServicePlugins(environmentId, services, {
    show: showService,
    open: (prompt) => void openDraft(prompt),
  });
  const shown = service === undefined ? undefined : store.installed(service);
  const current = plugins.find((entry) => entry.plugin.id === dialog?.id);
  const close = () => setDialog(undefined);
  const change = async (entry: PluginInstalled, enabled?: boolean) => {
    if (busy) return;
    setBusy(entry.plugin.id);
    const applyChange = async () => {
      if (enabled === undefined) {
        await removePlugin(entry.plugin);
        close();
      } else {
        await activation.change(entry.plugin, enabled);
      }
    };
    await applyChange().catch(() => {
      toastManager.add({ type: "error", title: gt`Something went wrong. Please try again.` });
    });
    setBusy(undefined);
  };
  if (!services.length && !plugins.length && !added.length)
    return (
      <p className="rounded-xl border px-4 py-6 text-center text-muted-foreground text-sm">
        {gt`No plugins yet. Install one from the developer community, or add your own.`}
      </p>
    );
  return (
    <section className={css.list} aria-label={gt`Plugins`}>
      {services.map((entry) => (
        <ServiceRow key={entry.plugin.id} entry={entry} store={store} />
      ))}
      {plugins.map((entry) => {
        const { plugin, enabled, delisted, blockedReason } = entry;
        const { id, label } = plugin;
        const name = text(plugin.name);
        const local = delisted || label === "trial" || !!blockedReason;
        return (
          <Row
            key={id}
            icon={<PluginIcon plugin={{ id }} className="size-5" />}
            name={name}
            source={<Source label={label} />}
            off={!enabled}
            open={() =>
              local
                ? setDialog({ mode: "detail", id })
                : void navigate({
                    to: "/community",
                    search: { tab: "plugins", plugin: id, environmentId },
                  })
            }
            status={
              blockedReason ? (
                <Note tone="warn" label={gt`Blocked`} />
              ) : delisted ? (
                <Note tone="warn" label={gt`Delisted`} />
              ) : (
                <SignInStatus plugin={plugin} entry="plugin" always />
              )
            }
            control={
              <Switch
                size="sm"
                aria-label={name}
                checked={enabled}
                disabled={
                  !!busy ||
                  !canToggle ||
                  !!blockedReason ||
                  (!enabled && plugin.runtime === "process" && !isElectron)
                }
                onCheckedChange={(value) => void change(entry, value)}
              />
            }
            menu={
              <MenuItem
                variant="destructive"
                disabled={!!busy || !canRemove}
                onClick={() => setDialog({ mode: "remove", id })}
              >
                <Trash2Icon />
                {gt`Uninstall`}
              </MenuItem>
            }
            feedback={activation.feedback(entry)}
          />
        );
      })}
      {added.map((server) => (
        <AddedServerRow
          key={server.name}
          environmentId={environmentId}
          server={server}
          listed={gateway?.servers.find(({ name }) => name === server.name)}
        />
      ))}
      {store.preview || store.removing || store.leaving ? (
        <ServiceConfirmation store={store} />
      ) : shown ? (
        <ServiceDialog
          key={shown.plugin.id}
          plugin={shown.plugin}
          store={store}
          environmentId={environmentId}
        />
      ) : null}
      {current && dialog?.mode === "detail" ? (
        <InstalledPluginDetails entry={current} close={close} />
      ) : null}
      {current && dialog?.mode === "remove" ? (
        <RemovePluginDialog
          name={text(current.plugin.name)}
          busy={!!busy}
          cancel={close}
          confirm={() => void change(current)}
        />
      ) : null}
    </section>
  );
}
