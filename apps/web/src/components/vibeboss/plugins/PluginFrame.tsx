import { RegistryContext } from "@effect/atom-react";
import {
  makeMcpAppHost,
  McpAppHostRefusal,
  mcpAppStyleVariables,
  type McpAppHost,
} from "@t3tools/client-runtime/mcp-apps";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginOpen, PluginOutput, PluginView } from "@t3tools/contracts/vibebossPlugins";
import {
  clampMcpAppHeight,
  injectMcpAppDocumentBootstrap,
  injectMcpAppThemeBootstrap,
} from "@t3tools/shared/mcpApp";
import { useGT, useLocale, useMessages } from "gt-react";
import { use, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { APP_VERSION } from "~/branding";
import { isElectron } from "~/env";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentConnected } from "~/state/environments";
import { vibeBossEnvironment } from "~/state/vibeboss";
import { attachMcpAppDocumentLink } from "../../chat/mcpAppDocumentLink";
import { Alert, AlertAction, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { pluginDownloads, withPluginInteraction } from "./pluginDownloads";
import { createPluginMounts } from "./pluginMounts";
import { loadPluginPanel } from "./pluginPanelAsset";
import { Spinner } from "../../ui/spinner";

const { open, invoke, close } = vibeBossEnvironment.plugins;

function toolResult(output: PluginOutput) {
  return { content: [{ type: "text", text: output.text }], structuredContent: output.data };
}

const refuse = () => Promise.reject(new McpAppHostRefusal({ message: "Unavailable in plugins." }));

export interface ChartControls {
  mode: "bars" | "lines";
  snapshot: RefObject<(() => Promise<Blob>) | null>;
}

interface FrameProps {
  environmentId: EnvironmentId;
  name: string;
  input: PluginOpen;
  revision: number;
  fullscreen?: boolean;
  chart?: ChartControls | undefined;
  initialChartType?: ChartControls["mode"] | undefined;
  onHeight?: (height: number) => void;
}

export function PluginFrame(props: FrameProps) {
  const { id, surface, projectId, threadId, itemId } = props.input;
  return (
    <ConnectedPluginFrame
      key={JSON.stringify([props.environmentId, id, surface, projectId, threadId, itemId])}
      {...props}
    />
  );
}

function LoadingFrame() {
  return (
    <div className="grid min-h-20 place-items-center">
      <Spinner />
    </div>
  );
}

function ConnectedPluginFrame(props: FrameProps) {
  const { environmentId, revision, input } = props;
  const connected = useEnvironmentConnected(environmentId);
  const registry = use(RegistryContext);
  const gt = useGT();
  const [mounts] = useState(createPluginMounts);
  const [view, setView] = useState<PluginView | null>(null);
  const [status, setStatus] = useState<"waiting" | "ready" | "failed">("waiting");
  if (!connected && status !== "waiting") setStatus("waiting");
  const failed = status === "failed";
  const { id, surface, projectId, threadId, itemId } = input;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel waiting calls when this document leaves.
  useLayoutEffect(() => mounts.clear, [mounts]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hold the sandbox until a fresh mount is ready.
  useLayoutEffect(() => {
    if (!connected) mounts.suspend();
  }, [connected, mounts]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each storage revision opens a replacement server mount.
  useEffect(() => {
    if (!connected || failed) return;
    let disposed = false;
    let opening: string | undefined;
    const release = (mounted: string) =>
      void runAtomCommand(
        registry,
        close,
        { environmentId, input: { mountId: mounted } },
        { reportFailure: false },
      );
    void runAtomCommand(
      registry,
      open,
      {
        environmentId,
        input: {
          id,
          surface,
          ...(projectId ? { projectId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(itemId ? { itemId } : {}),
        },
      },
      { reportFailure: false },
    ).then(async (result) => {
      if (result._tag !== "Success") {
        if (!disposed) setStatus("failed");
        return;
      }
      const { mountId } = result.value;
      if (disposed) return release(mountId);
      opening = mountId;
      const value = result.value;
      const html = value.panelAsset
        ? await loadPluginPanel(environmentId, value.panelAsset).catch(() => null)
        : value.html;
      if (disposed) return;
      opening = undefined;
      if (!html) {
        release(mountId);
        setStatus("failed");
        return;
      }
      mounts.activate(mountId, value.plugin.digest, () => release(mountId));
      setView({ ...value, html });
      setStatus("ready");
    });
    return () => {
      disposed = true;
      if (opening) release(opening);
    };
  }, [
    mounts,
    registry,
    environmentId,
    connected,
    failed,
    id,
    surface,
    projectId,
    threadId,
    itemId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- reopen for a new storage revision.
    revision,
  ]);

  if (failed && !view)
    return (
      <div className="flex items-center justify-center gap-2 p-4 text-muted-foreground text-sm">
        {gt`Couldn't load the plugin.`}
        <Button
          variant="outline"
          size="sm"
          onClick={() => setStatus("waiting")}
        >{gt`Retry`}</Button>
      </div>
    );
  if (!view) return <LoadingFrame />;
  const paused = !connected || status !== "ready";
  return (
    <div className="flex size-full min-h-0 min-w-0 flex-1 flex-col outline-none" tabIndex={-1}>
      <PluginDocument
        key={view.plugin.digest}
        {...props}
        view={view}
        mounts={mounts}
        paused={paused}
        onFailure={() => {
          mounts.clear();
          setView(null);
          setStatus("failed");
        }}
      />
      {paused && (
        <div className="order-first flex shrink-0 justify-center p-2">
          <Alert variant="warning" size="compact" className="max-w-full" role="status">
            <AlertTitle>
              {failed && connected
                ? gt`Couldn't reconnect to the plugin.`
                : gt`Disconnected. Saving will resume when you reconnect.`}
            </AlertTitle>
            {failed && connected && (
              <AlertAction>
                <Button variant="outline" size="sm" onClick={() => setStatus("waiting")}>
                  {gt`Retry`}
                </Button>
              </AlertAction>
            )}
          </Alert>
        </div>
      )}
    </div>
  );
}

function PluginDocument(
  props: FrameProps & {
    view: PluginView;
    paused: boolean;
    mounts: ReturnType<typeof createPluginMounts>;
    onFailure: () => void;
  },
) {
  const { view, environmentId, fullscreen, chart, onHeight, onFailure, paused } = props;
  const registry = use(RegistryContext);
  const theme = useHtmlRenderTheme();
  const locale = useLocale();
  const [proof] = useState(randomUUID);
  const messages = useMessages();
  const hostRef = useRef<McpAppHost | null>(null);
  const setPaused = useRef<((value: boolean) => void) | null>(null);
  const updateResult = useRef<((view: PluginView) => void) | null>(null);
  const read = useStableCallback(() => ({
    view,
    messages,
    theme,
    locale,
    fullscreen,
    chart,
    onHeight,
    onFailure,
  }));
  // A new plugin digest mounts a new document. A replacement connection must not reload it.
  const [html] = useState(() =>
    withPluginInteraction(
      injectMcpAppDocumentBootstrap(injectMcpAppThemeBootstrap(view.html), proof),
      proof,
    ),
  );
  const attach = useStableCallback((frame: HTMLIFrameElement) => {
    let pending: ((blob: Blob | null) => void) | undefined;
    const save = pluginDownloads(frame, props.name, read().messages);
    const link = attachMcpAppDocumentLink(
      frame,
      proof,
      (message) => {
        if (message === proof) return save.activate();
        if (
          pending &&
          message instanceof Blob &&
          message.type === "image/png" &&
          message.size <= 16 * 1024 * 1024
        ) {
          pending(message);
          return;
        }
        host.receive(message);
      },
      () => read().onFailure(),
    );
    const host = makeMcpAppHost({
      app: {
        attachmentId: proof,
        server: "vibeboss_plugins",
        tool: "render",
        resourceUri: `ui://vibeboss-plugins/${view.plugin.id}/${view.plugin.digest}`,
      },
      hostVersion: APP_VERSION,
      post: link.post,
      hostContext: () => {
        const current = read();
        return {
          theme: current.theme.appearance,
          styles: {
            variables: {
              ...current.theme.variables,
              ...mcpAppStyleVariables(current.theme.variables),
            },
          },
          locale: current.locale,
          displayMode: current.fullscreen ? "fullscreen" : "inline",
          availableDisplayModes: ["inline"],
          platform: isElectron ? "desktop" : "web",
          containerDimensions: { width: frame.clientWidth, height: frame.clientHeight },
          surface: current.view.surface,
          chartType: current.chart?.mode ?? props.initialChartType,
        };
      },
      callTool: async ({ name, arguments: args }) => {
        const lease = await props.mounts.acquire(view.plugin.digest);
        if (!lease) throw new McpAppHostRefusal({ message: "stopped" });
        const result = await runAtomCommand(
          registry,
          invoke,
          { environmentId, input: { mountId: lease.mountId, tool: name, input: args } },
          { reportFailure: false },
        ).finally(lease.release);
        if (result._tag === "Success") return toolResult(result.value);
        const error = squashAtomCommandFailure(result);
        const reason =
          error instanceof Error && "reason" in error && typeof error.reason === "string"
            ? error.reason
            : "plugin_error";
        throw new McpAppHostRefusal({ message: reason });
      },
      onSizeChanged: ({ height }) => {
        if (height !== undefined && !read().fullscreen)
          read().onHeight?.(clampMcpAppHeight(height));
      },
      onRequestTeardown: () => read().onFailure(),
      requestDisplayMode: refuse,
      readResource: refuse,
      openLink: refuse,
      updateModelContext: refuse,
      sendMessage: refuse,
      downloadMessageLimit: save.limit,
      downloadFile: save.downloadFile,
    });
    hostRef.current = host;
    let restoreFocus = false;
    let inactive = false;
    setPaused.current = (value) => {
      if (inactive === value) return;
      inactive = value;
      // Inert alone still delivers keystrokes to a focused cross-origin frame in Chromium.
      if (value) {
        restoreFocus = document.activeElement === frame;
        if (restoreFocus) frame.parentElement?.focus({ preventScroll: true });
      }
      frame.inert = value;
      const refocus =
        !value &&
        restoreFocus &&
        (document.activeElement === document.body ||
          document.activeElement === frame.parentElement);
      if (refocus) frame.contentWindow?.focus();
      link.post({
        jsonrpc: "2.0",
        method: value
          ? "ui/notifications/vibeboss-disconnected"
          : "ui/notifications/vibeboss-reconnected",
        params: { restoreFocus: refocus },
      });
    };
    const stop = observeResize(frame, () => host.updateHostContext());
    const initial = read().view;
    host.setToolCall({
      arguments: { surface: initial.surface },
      result: initial.result && toolResult(initial.result),
    });
    // setToolCall is a one-shot provider call. A storage change refreshes the result in place.
    updateResult.current = (next) => {
      if (!props.input.itemId && next.mountId !== initial.mountId && next.result)
        link.post({
          jsonrpc: "2.0",
          method: "ui/notifications/tool-result",
          params: toolResult(next.result),
        });
    };
    const snapshot = read().chart?.snapshot;
    if (snapshot)
      snapshot.current = () =>
        new Promise<Blob>((resolve, reject) => {
          pending?.(null);
          const timer = setTimeout(() => pending?.(null), 5000);
          pending = (blob) => {
            clearTimeout(timer);
            pending = undefined;
            if (blob) resolve(blob);
            else reject(new Error("Chart unavailable"));
          };
          link.post({ jsonrpc: "2.0", method: "ui/notifications/vibeboss-chart-png" });
        });
    return () => {
      pending?.(null);
      if (snapshot) snapshot.current = null;
      stop();
      hostRef.current = null;
      setPaused.current = null;
      updateResult.current = null;
      host.dispose();
      link.dispose();
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- block input before paint and notify the same live sandbox.
  useLayoutEffect(() => setPaused.current?.(paused), [paused]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notify the running document without resetting its filters or chart.
  useEffect(() => {
    hostRef.current?.updateHostContext();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the host reads these values through read().
  }, [theme, locale, fullscreen, chart?.mode]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forward new server snapshots to the same sandbox.
  useEffect(() => {
    updateResult.current?.(view);
  }, [view]);
  return (
    <iframe
      ref={attach}
      title={props.name}
      srcDoc={html}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="block size-full min-h-0 min-w-0 flex-1 border-0"
      style={{ colorScheme: theme.appearance }}
    />
  );
}
