import type {
  ClaudeEgressCheckResult,
  EgressIpv6Check,
  EgressRouteCheck,
} from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleXIcon,
  GlobeIcon,
  LaptopIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  ShieldIcon,
  ShieldOffIcon,
  ShieldXIcon,
  SplitIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { cn } from "~/lib/utils";
import { AnthropicIcon, AntigravityIcon, OpenAI } from "../Icons";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";

const UNSUPPORTED_REGIONS = new Set(["CN", "HK", "MO"]);

type HopState = "ok" | "bad" | "fail" | "gone" | "unknown";
interface Hop {
  readonly key: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string;
  readonly state: HopState;
  readonly dns: boolean;
  readonly mono?: boolean;
  /** Full text behind a shortened detail, shown on hover. */
  readonly full?: string;
  readonly tone?: "exit" | "service";
}

const GRID_COLS: Record<number, string> = {
  3: "@3xl:grid-cols-3",
  4: "@3xl:grid-cols-4",
  5: "@3xl:grid-cols-5",
  6: "@3xl:grid-cols-6",
};

const SERVICE_META = {
  anthropic: { name: "Anthropic", Icon: AnthropicIcon },
  openai: { name: "OpenAI", Icon: OpenAI },
  antigravity: { name: "Antigravity", Icon: AntigravityIcon },
} as const;

function useRegionName() {
  const locale = useLocale();
  return (code: string) => {
    if (code === "") return code;
    try {
      return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
    } catch {
      return code;
    }
  };
}

let englishRegions: Map<string, string> | null = null;
function englishRegionCode(name: string): string | null {
  if (englishRegions === null) {
    englishRegions = new Map();
    try {
      const names = new Intl.DisplayNames(["en"], { type: "region" });
      for (let a = 65; a <= 90; a++) {
        for (let b = 65; b <= 90; b++) {
          const code = String.fromCharCode(a, b);
          const english = names.of(code);
          if (english && english !== code) englishRegions.set(english.toLowerCase(), code);
        }
      }
    } catch {
      // Without Intl region names the English text is shown as is.
    }
  }
  return englishRegions.get(name.toLowerCase()) ?? null;
}

/** Where the lookup for this route happens: this machine, the local proxy, or the last proxy. */
const dnsHopIndex = (route: EgressRouteCheck): number =>
  route.proxies.length === 0 ? 0 : route.pacDirect ? 1 : route.proxies.length;

/** A proxy host's first label keeps the line short; the full address is in the tooltip. */
function shortAddress(address: string): string {
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/u.exec(address);
  if (!match) return address;
  const host = match[1]!;
  const port = match[2];
  const isIp = /^[\d.]+$/u.test(host) || host.startsWith("[");
  const name = isIp ? host : (host.split(".")[0] ?? host);
  return port && !(name !== host && (port === "80" || port === "443")) ? `${name}:${port}` : name;
}

function HopCell({ hop, last, rail }: { hop: Hop | null; last: boolean; rail: HopState }) {
  const railLine = last ? null : (
    <span
      className={cn(
        "hidden h-px min-w-2 flex-1 @3xl:block",
        rail === "gone" || rail === "fail" ? "border-t border-dashed" : "bg-muted-foreground/30",
        rail === "fail" ? "border-destructive/60" : "border-muted-foreground/40",
      )}
    />
  );
  if (hop === null) {
    return (
      <div className="hidden min-w-0 @3xl:block" aria-hidden>
        <div className="flex h-6 items-center">{railLine}</div>
      </div>
    );
  }
  const detail = (
    <div
      className={cn(
        "truncate pe-3 text-xs tabular-nums text-muted-foreground",
        hop.state === "fail" && "text-destructive",
      )}
    >
      {hop.detail}
    </div>
  );
  return (
    <div className={cn("flex min-w-0 gap-3 @3xl:block", hop.state === "gone" && "opacity-50")}>
      <div className="flex h-6 shrink-0 items-center gap-2 @3xl:pe-2">
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full border [&_svg]:size-3.5",
            hop.state === "ok" && "text-muted-foreground",
            hop.state === "ok" && hop.tone === "exit" && "border-primary/50 text-primary",
            hop.state === "ok" && hop.tone === "service" && "border-success/50 text-success",
            hop.state === "bad" && "border-destructive/50 text-destructive",
            hop.state === "fail" && "border-destructive/50 text-destructive",
            hop.state === "unknown" && "border-warning/50 text-warning",
            hop.state === "gone" && "border-dashed text-muted-foreground",
          )}
        >
          {hop.state === "fail" ? <XIcon /> : hop.icon}
        </span>
        {railLine}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 pe-3 @3xl:mt-2">
          <span
            className={cn(
              "truncate text-sm font-medium",
              hop.mono && "font-mono font-semibold tabular-nums",
              (hop.state === "bad" || hop.state === "fail") && "text-destructive",
              hop.state === "unknown" && "text-warning",
            )}
          >
            {hop.title}
          </span>
          {hop.dns ? (
            <span className="shrink-0 rounded bg-muted px-1 text-xs font-medium text-muted-foreground">
              DNS
            </span>
          ) : null}
        </div>
        {hop.full ? (
          <Tooltip>
            <TooltipTrigger render={detail} />
            <TooltipPopup side="bottom">{hop.full}</TooltipPopup>
          </Tooltip>
        ) : (
          detail
        )}
      </div>
    </div>
  );
}

const LINE_TAG = "w-9 shrink-0 rounded bg-muted px-1 text-center font-medium text-muted-foreground";

/** The card's IPv6 row: red with a fix when IPv6 leaves around the proxy or its egress can't be read. */
export function EgressIpv6Line({ ipv6 }: { ipv6: EgressIpv6Check }) {
  const gt = useGT();
  const regionName = useRegionName();
  const bad =
    (ipv6.status === "ok" && ipv6.risk !== "none") ||
    (ipv6.status === "unknown" && ipv6.stage === "echo");
  const text: ReactNode =
    ipv6.status === "proxied" ? (
      gt`Uses the proxy; this computer's IPv6 is not checked separately`
    ) : ipv6.status === "none" ? (
      gt`This computer has no public IPv6`
    ) : ipv6.status === "unreachable" ? (
      gt`This computer has IPv6, but it can't connect out`
    ) : ipv6.status === "unknown" ? (
      ipv6.stage === "route" ? (
        gt`This computer has IPv6; the route can't be confirmed`
      ) : (
        gt`This computer has IPv6; the egress can't be confirmed`
      )
    ) : (
      <>
        <span className="font-mono font-semibold">{ipv6.data.ip}</span>
        {ipv6.data.loc ? ` · ${regionName(ipv6.data.loc)}` : null}
        {bad ? ` · ${gt`Bypasses the proxy`}` : null}
      </>
    );
  return (
    <div data-testid="egress-ipv6" data-bad={bad || undefined}>
      <div className="mt-1.5 flex min-w-0 items-center gap-2 text-xs">
        <span className={cn(LINE_TAG, bad && "bg-destructive/10 text-destructive")}>
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- protocol name, same in every language. */}
          IPv6
        </span>
        {bad ? <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" /> : null}
        <span
          className={cn(
            "truncate tabular-nums",
            bad ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {text}
        </span>
      </div>
      {bad ? (
        <p className="mt-1.5 ps-11 text-xs text-muted-foreground">
          {gt`Let your proxy app take over IPv6 (for example in Clash Verge: turn on IPv6 and use TUN mode, or turn on the system proxy and choose “Follow system” under Network egress), or set Configure IPv6 to Link-local only in System Settings → Network → Wi‑Fi → Details → TCP/IP.`}
        </p>
      ) : null}
    </div>
  );
}

function SkeletonCard({ name, icon, hops }: { name: string; icon: ReactNode; hops: number }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <div className="mb-3 flex items-center gap-2">
        {icon}
        <span className="text-sm font-medium">{name}</span>
        <span className="ms-auto">
          <Spinner size="sm" />
        </span>
      </div>
      <div className={cn("grid grid-cols-1 gap-y-3", GRID_COLS[hops + 1])}>
        {Array.from({ length: hops }, (_, index) => {
          const last = index === hops - 1;
          return (
            <div
              key={index}
              className={cn("flex min-w-0 gap-3 @3xl:block", last && "@3xl:col-span-2")}
            >
              <div className="flex h-6 shrink-0 items-center gap-2 @3xl:pe-2">
                <span className="block size-6 shrink-0 rounded-full border border-dashed" />
                {last ? null : (
                  <span className="hidden h-px flex-1 bg-muted-foreground/20 @3xl:block" />
                )}
              </div>
              <div className="min-w-0 flex-1 pe-3 @3xl:mt-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="mt-1 h-4 w-1/2" />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 border-t pt-2.5">
        <Skeleton className="h-4 w-1/3" />
      </div>
    </div>
  );
}

export function ClaudeEgressSettings() {
  const gt = useGT();
  const regionName = useRegionName();
  /** ip-api answers "Germany - Cloudflare, Inc."; show the country in the UI language. */
  const dnsGeo = (geo: string) => {
    const [country = "", ...operator] = geo.split(" - ");
    const code = englishRegionCode(country.trim());
    return [code ? regionName(code) : country.trim(), operator.join(" - ").trim()]
      .filter(Boolean)
      .join(" · ");
  };
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentId = useSettingsScope().target?.environmentId ?? null;
  const timestampFormat = useClientSettings((client) => client.timestampFormat);
  const runCheck = useAtomCommand(vibeBossEnvironment.claudeEgressCheck, { reportFailure: false });
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ClaudeEgressCheckResult | null>(null);
  const [failed, setFailed] = useState(false);
  const guardOn = settings.claudeEgressGuardEnabled;

  const check = async () => {
    if (environmentId === null) return;
    setBusy(true);
    const next = await runCheck({ environmentId, input: {} });
    setBusy(false);
    setFailed(next._tag !== "Success");
    if (next._tag === "Success") setResult(next.value);
  };

  const checkOnOpen = useEffectEvent((target: string | null) => {
    if (target !== null) void check();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the page measures this machine's network once.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- shows the check as running until its answer arrives.
    checkOnOpen(environmentId);
  }, [environmentId]);

  const checkedAt = result ? formatDateTimeTimestamp(result.checkedAt, timestampFormat) : "";
  const firstBlocked = result?.verdicts?.find((item) => !item.verdict.allowed);
  const verdict = firstBlocked?.verdict ?? result?.verdict ?? null;
  const isBlocked = (route: EgressRouteCheck) =>
    guardOn &&
    (result?.verdicts?.find((item) => item.service === route.service)?.verdict.allowed === false ||
      (!result?.verdicts && route.service === "anthropic" && verdict?.allowed === false));

  const strip = (() => {
    if (!guardOn) {
      return {
        tone: "muted",
        icon: <ShieldOffIcon className="size-4 text-muted-foreground" />,
        title: gt`Blocking is off`,
        detail: gt`The egress is not checked; messages send as usual`,
      } as const;
    }
    if (busy) {
      return {
        tone: "muted",
        icon: <Spinner size="md" />,
        title: gt`Checking`,
        detail: gt`Checking the three provider routes`,
      } as const;
    }
    if (failed) {
      return {
        tone: "bad",
        icon: <ShieldXIcon className="size-4 text-destructive" />,
        title: gt`Check failed`,
        detail: gt`Could not reach the server. Try again.`,
      } as const;
    }
    if (verdict === null) {
      return {
        tone: "muted",
        icon: <ShieldIcon className="size-4 text-muted-foreground" />,
        title: gt`Not checked yet`,
        detail: gt`Run a check to see each provider’s egress`,
      } as const;
    }
    if (verdict.allowed) {
      return {
        tone: "ok",
        icon: <ShieldCheckIcon className="size-4 text-success" />,
        title: gt({ context: "Claude egress verdict" })`Allowed`,
        detail: gt`The checked routes meet your region rules`,
      } as const;
    }
    return {
      tone: "bad",
      icon: <ShieldXIcon className="size-4 text-destructive" />,
      title: gt({ context: "Claude egress verdict" })`Blocked`,
      detail: firstBlocked
        ? SERVICE_META[firstBlocked.service].name +
          " · " +
          (verdict.region ? regionName(verdict.region) : gt`Egress unknown`)
        : verdict.message,
    } as const;
  })();

  const modeLabel =
    settings.networkEgressMode === "direct"
      ? gt({ context: "network egress option: no proxy" })`Direct`
      : settings.networkEgressMode === "proxy"
        ? gt({ context: "network egress option" })`Custom proxy`
        : gt({ context: "network egress option" })`Follow system`;

  const failureText = (error: string | null) => {
    const code = /Proxy response \((\d+)\)/u.exec(error ?? "")?.[1];
    if (code) return gt`Returned ${{ code }}`;
    if (error?.includes("ECONNREFUSED")) return gt`Can't connect`;
    if (error?.includes("timeout")) return gt`Timed out`;
    return gt({ context: "egress route hop" })`Failed`;
  };

  const buildHops = (route: EgressRouteCheck): Array<Hop> => {
    const failedAt = route.reach.failedAt;
    const brokeAtProxy = typeof failedAt === "number";
    const dnsAt = dnsHopIndex(route);
    const hops: Array<Hop> = [
      {
        key: "local",
        icon: <LaptopIcon />,
        title: gt`This computer`,
        detail:
          route.proxies.length === 0
            ? gt({ context: "network egress option: no proxy" })`Direct`
            : modeLabel,
        state: "ok",
        dns: dnsAt === 0,
      },
    ];
    route.proxies.forEach((proxy, index) => {
      const state: HopState =
        brokeAtProxy && index === failedAt
          ? "fail"
          : brokeAtProxy && index > failedAt
            ? "gone"
            : "ok";
      hops.push({
        key: `proxy-${index}`,
        icon: proxy.local ? <SplitIcon /> : <ServerIcon />,
        title: proxy.local ? gt`Local proxy` : gt`Remote proxy`,
        detail: state === "fail" ? failureText(route.reach.error) : shortAddress(proxy.address),
        ...(state !== "fail" && shortAddress(proxy.address) !== proxy.address
          ? { full: proxy.address }
          : {}),
        state,
        dns: dnsAt === index + 1,
      });
    });
    const exit = route.exit;
    hops.push(
      brokeAtProxy
        ? {
            key: "exit",
            icon: <GlobeIcon />,
            title: gt({ context: "egress route hop" })`Egress`,
            detail: gt`Not reached`,
            state: "gone",
            dns: false,
          }
        : exit.status === "ok"
          ? {
              key: "exit",
              icon: <GlobeIcon />,
              title: exit.data.ip,
              detail: [regionName(exit.data.loc), exit.data.colo].filter(Boolean).join(" · "),
              state: UNSUPPORTED_REGIONS.has(exit.data.loc) ? "bad" : "ok",
              dns: false,
              mono: true,
              tone: "exit",
            }
          : {
              key: "exit",
              icon: <CircleAlertIcon />,
              title: gt`Egress IP unknown`,
              detail:
                exit.status === "skipped"
                  ? gt`Echo leaves by another route`
                  : route.service === "antigravity"
                    ? gt`Echo failed`
                    : gt`Can't confirm`,
              state: "unknown",
              dns: false,
            },
    );
    const serviceBlocked = isBlocked(route) && route.reach.ok;
    hops.push({
      key: "service",
      icon: serviceBlocked ? <ShieldXIcon /> : <CheckIcon />,
      title: route.host,
      detail: serviceBlocked
        ? gt({ context: "Claude egress verdict" })`Blocked`
        : route.reach.ok
          ? `${route.reach.elapsedMs} ms`
          : brokeAtProxy
            ? gt`Not reached`
            : failureText(route.reach.error),
      state: serviceBlocked ? "bad" : route.reach.ok ? "ok" : brokeAtProxy ? "gone" : "fail",
      dns: false,
      tone: "service",
    });
    return hops;
  };

  const dnsLine = (route: EgressRouteCheck): { text: string; bad: boolean } => {
    if (typeof route.reach.failedAt === "number") return { text: gt`Not resolved`, bad: false };
    const echo =
      route.dns.status === "ok"
        ? [dnsGeo(route.dns.data.geo), route.dns.data.ip].filter(Boolean).join(" · ")
        : route.dns.status === "skipped"
          ? gt`Can't tell: the echo would leave by another route`
          : route.dns.error.startsWith("HTTP 4")
            ? gt`Can't tell: the proxy refused the echo`
            : gt`Can't tell: the echo failed`;
    const bad = route.dns.status === "ok" && /^China\b/u.test(route.dns.data.geo);
    if (route.localDns.length === 0) return { text: echo, bad };
    const servers = route.localDns.join(", ");
    return { text: gt`This computer's DNS ${{ servers }} · ${{ echo }}`, bad };
  };

  const routes = result?.routes ?? [];
  const built = routes.map((route) => ({ route, hops: buildHops(route) }));
  // Every card shares one set of columns; shorter routes pad before the egress.
  const columns = Math.max(3, ...built.map(({ hops }) => hops.length));
  const gridCols = GRID_COLS[columns + 1] ?? "@3xl:grid-cols-6";
  const skeletonHops = result ? columns : 5;

  const routeCard = ({ route, hops }: (typeof built)[number]) => {
    const meta = SERVICE_META[route.service];
    const padded: Array<Hop | null> = [
      ...hops.slice(0, -2),
      ...Array.from({ length: columns - hops.length }, () => null),
      ...hops.slice(-2),
    ];
    const serviceBlocked = isBlocked(route);
    const dns = dnsLine(route);
    return (
      <div key={route.service} className="rounded-lg border bg-card px-4 py-3">
        <div className="mb-3 flex items-center gap-2">
          <meta.Icon className="size-4" />
          <span className="text-sm font-medium">{meta.name}</span>
          <span
            className={cn(
              "ms-auto flex items-center gap-1 text-xs font-medium [&_svg]:size-3.5",
              serviceBlocked || !route.reach.ok ? "text-destructive" : "text-success",
            )}
          >
            {serviceBlocked ? (
              <>
                <ShieldXIcon />
                {gt({ context: "Claude egress verdict" })`Blocked`}
              </>
            ) : route.reach.ok ? (
              <>
                <CheckIcon />
                {gt({ context: "egress route status" })`Connected`}
              </>
            ) : (
              <>
                <CircleXIcon />
                {gt({ context: "egress route status" })`Unreachable`}
              </>
            )}
          </span>
        </div>
        <div className={cn("grid grid-cols-1 gap-y-3 sm:gap-x-0", gridCols)}>
          {padded.map((hop, index) => {
            const last = index === padded.length - 1;
            const next = padded.slice(index + 1).find((candidate) => candidate !== null);
            const rail: HopState =
              hop?.state === "fail" || next?.state === "gone"
                ? "gone"
                : next?.state === "fail"
                  ? "fail"
                  : "ok";
            return (
              <div key={hop?.key ?? `pad-${index}`} className={cn(last && "@3xl:col-span-2")}>
                <HopCell hop={hop} last={last} rail={rail} />
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex min-w-0 items-center gap-2 border-t pt-2.5 text-xs">
          <span className={LINE_TAG}>DNS</span>
          {dns.bad ? <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" /> : null}
          <span
            className={cn(
              "truncate tabular-nums",
              dns.bad ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {dns.text}
          </span>
        </div>
        {route.ipv6 ? <EgressIpv6Line ipv6={route.ipv6} /> : null}
      </div>
    );
  };

  return (
    <>
      <SettingsSection id="claude-egress-section" title={gt`Provider egress guard`}>
        <SettingsRow
          serverScoped
          settingKeys={["claudeEgressGuardEnabled"]}
          {...searchableSetting("claude-egress-guard")}
          description={gt`Claude, Codex, and Antigravity are blocked when the egress is in mainland China, Hong Kong, Macau, or cannot be verified.`}
          control={
            <Switch
              checked={guardOn}
              onCheckedChange={(checked) => {
                if (checked) {
                  setConfirmOff(false);
                  updateSettings({ claudeEgressGuardEnabled: true });
                } else setConfirmOff(true);
              }}
              aria-label={gt`Block unsafe egress`}
            />
          }
        />
        {confirmOff && guardOn ? (
          <SettingsRow
            title={
              <span className="flex items-start gap-2">
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                {gt`With blocking off, Claude, Codex, and Antigravity can connect from any region.`}
              </span>
            }
            control={
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setConfirmOff(false)}>
                  {gt`Cancel`}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    setConfirmOff(false);
                    updateSettings({ claudeEgressGuardEnabled: false });
                  }}
                >
                  {gt`Turn off blocking`}
                </Button>
              </div>
            }
          />
        ) : null}
        <SettingsRow
          serverScoped
          settingKeys={["claudeEgressAllowedRegions"]}
          {...searchableSetting("claude-egress-regions")}
          description={gt`Country codes, comma separated. Leave empty for no limit.`}
          control={
            <DraftInput
              size="sm"
              className="w-full sm:w-44"
              value={settings.claudeEgressAllowedRegions}
              disabled={!guardOn}
              onCommit={(next) =>
                updateSettings({ claudeEgressAllowedRegions: next.trim().toUpperCase() })
              }
              placeholder={gt`e.g. DE`}
              spellCheck={false}
              aria-label={gt`Allowed regions only`}
            />
          }
        />
        <div
          className={cn(
            "flex items-center gap-3 px-3 py-3 sm:px-4",
            strip.tone === "bad" && "bg-destructive/5",
          )}
        >
          {strip.icon}
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{strip.title}</div>
            <div className="truncate text-xs tabular-nums text-muted-foreground">
              {strip.detail}
            </div>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        id="egress-route-section"
        title={gt`Route check`}
        variant="plain"
        headerAction={
          <div className="flex items-center gap-3">
            {checkedAt && !busy ? (
              <span className="text-xs tabular-nums text-muted-foreground">{checkedAt}</span>
            ) : null}
            <Button size="sm" variant="outline" disabled={busy} onClick={check}>
              <RefreshCwIcon aria-hidden />
              {gt({ context: "run the Claude egress check" })`Check`}
            </Button>
          </div>
        }
      >
        <div className="@container flex flex-col gap-3">
          {busy || (result === null && !failed)
            ? (["anthropic", "openai", "antigravity"] as const).map((service) => {
                const meta = SERVICE_META[service];
                return (
                  <SkeletonCard
                    key={service}
                    name={meta.name}
                    icon={<meta.Icon className="size-4" />}
                    hops={skeletonHops}
                  />
                );
              })
            : built.map(routeCard)}
        </div>
      </SettingsSection>
    </>
  );
}
