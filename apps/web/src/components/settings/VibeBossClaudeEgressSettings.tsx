import type { ClaudeEgressCheckResult, ClaudeEgressVerdict } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import {
  RefreshCwIcon,
  ShieldCheckIcon,
  ShieldIcon,
  ShieldOffIcon,
  ShieldXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";

type Tone = "ok" | "warn" | "bad";
type Item<A> =
  | { readonly status: "ok"; readonly data: A }
  | { readonly status: "failed"; readonly error: string };
interface Row {
  readonly label: string;
  readonly value: ReactNode;
  readonly tone?: Tone;
}

const TONE_DOT: Record<Tone, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  bad: "bg-destructive",
};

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

function Rows({ rows }: { readonly rows: ReadonlyArray<Row> }) {
  return (
    <div className="divide-y">
      {rows.map((row) => (
        <div key={row.label} className="flex min-h-8 items-center justify-between gap-3 text-sm">
          <span className="shrink-0 text-muted-foreground">{row.label}</span>
          <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
            {row.tone ? (
              <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[row.tone])} />
            ) : null}
            <span className="truncate">{row.value}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function Card({
  title,
  loading,
  children,
}: {
  readonly title: string;
  readonly loading: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-lg border bg-card px-3.5 py-3">
      <h3 className="mb-1.5 font-medium text-sm">{title}</h3>
      {loading ? (
        <div className="flex flex-col gap-2.5 py-1.5">
          <Skeleton className="h-3.5 w-2/3" />
          <Skeleton className="h-3.5 w-1/2" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      ) : (
        children
      )}
    </div>
  );
}

function ItemBody<A>({
  item,
  children,
}: {
  readonly item: Item<A>;
  readonly children: (data: A) => ReactNode;
}) {
  const gt = useGT();
  if (item.status === "ok") return children(item.data);
  const error = item.error;
  return (
    <p className="flex items-start gap-1.5 py-1.5 text-destructive text-sm">
      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive" />
      {gt`Check failed: ${{ error }}`}
    </p>
  );
}

function IpBlock({
  label,
  item,
}: {
  readonly label: string;
  readonly item: ClaudeEgressCheckResult["claude"];
}) {
  const regionName = useRegionName();
  return (
    <div className="py-1.5 not-first:border-t">
      <span className="text-muted-foreground text-xs">{label}</span>
      <ItemBody item={item}>
        {(trace) => (
          <>
            <div className="font-semibold text-xl tabular-nums">{trace.ip}</div>
            <div className="text-muted-foreground text-xs">
              {[regionName(trace.loc), trace.colo].filter(Boolean).join(" · ")}
            </div>
          </>
        )}
      </ItemBody>
    </div>
  );
}

export function ClaudeEgressSettings() {
  const gt = useGT();
  const regionName = useRegionName();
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

  const checkedAt = result ? formatDateTimeTimestamp(result.checkedAt, timestampFormat) : "";
  const verdict: ClaudeEgressVerdict | null = result?.verdict ?? null;

  const checkButton = (
    <Button size="sm" variant="outline" disabled={busy} onClick={check}>
      <RefreshCwIcon aria-hidden />
      {gt({ context: "run the Claude egress check" })`Check`}
    </Button>
  );

  const blockedLine = (blocked: ClaudeEgressVerdict) => {
    const ip = blocked.ip ?? "";
    const region = regionName(blocked.region ?? "");
    if (blocked.reason === "unreachable")
      return gt`Could not detect the Claude egress · ${{ checkedAt }}`;
    if (blocked.reason === "not_in_allowed_regions") {
      return gt`Claude egress in ${{ region }}, outside the allowed regions · ${{ ip }} · ${{ checkedAt }}`;
    }
    return gt`Claude egress in ${{ region }} · ${{ ip }} · ${{ checkedAt }}`;
  };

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
        detail: gt`Asking claude.ai where this machine connects from`,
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
        detail: gt`Run a check to see where Claude connects from`,
      } as const;
    }
    if (verdict.allowed) {
      const trace = result?.claude.status === "ok" ? result.claude.data : null;
      const region = regionName(verdict.region ?? "");
      const colo = trace?.colo ?? "";
      const ip = verdict.ip ?? "";
      return {
        tone: "ok",
        icon: <ShieldCheckIcon className="size-4 text-success" />,
        title: gt({ context: "Claude egress verdict" })`Allowed`,
        detail: gt`Claude connects from ${{ region }} ${{ colo }} · ${{ ip }} · ${{ checkedAt }}`,
      } as const;
    }
    return {
      tone: "bad",
      icon: <ShieldXIcon className="size-4 text-destructive" />,
      title: gt({ context: "Claude egress verdict" })`Blocked`,
      detail: blockedLine(verdict),
    } as const;
  })();

  const yesNo = (value: boolean, risky: boolean): Tone => (value === risky ? "warn" : "ok");
  const yes = gt({ context: "egress check answer" })`Yes`;
  const no = gt({ context: "egress check answer" })`No`;

  return (
    <>
      <SettingsSection id="claude-egress-section" title={gt`Claude`}>
        <SettingsRow
          serverScoped
          settingKeys={["claudeEgressGuardEnabled"]}
          {...searchableSetting("claude-egress-guard")}
          description={gt`Messages are not sent when the egress is in mainland China, Hong Kong, Macau, or cannot be detected.`}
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
                {gt`With blocking off, Claude connects from any egress. The risk of the account being banned is yours.`}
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
      </SettingsSection>

      <div className="flex flex-col gap-3">
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card py-2.5 ps-3.5 pe-2.5",
            strip.tone === "bad" && "border-destructive/40",
          )}
        >
          {strip.icon}
          <div className="min-w-0 flex-1">
            <div className="font-medium text-sm">{strip.title}</div>
            <div className="text-muted-foreground text-xs tabular-nums">{strip.detail}</div>
          </div>
          {checkButton}
        </div>

        {result || busy ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Card title={gt`Egress IP`} loading={busy || result === null}>
              {result ? (
                <>
                  <IpBlock label="Claude" item={result.claude} />
                  <IpBlock label={gt`Cloudflare`} item={result.cloudflare} />
                </>
              ) : null}
            </Card>
            <Card title={gt`Claude egress IP details`} loading={busy || result === null}>
              {result ? (
                <ItemBody item={result.ipInfo}>
                  {(info) => (
                    <Rows
                      rows={[
                        { label: gt`Region`, value: regionName(info.countryCode) || info.country },
                        { label: gt`City`, value: info.city },
                        {
                          label: gt`IP type`,
                          value:
                            info.kind === "hosting"
                              ? gt`Data center`
                              : info.kind === "mobile"
                                ? gt`Mobile`
                                : gt`Residential`,
                        },
                        { label: "ASN", value: info.asn.split(" ")[0] ?? "" },
                        { label: gt`ISP`, value: info.isp },
                      ]}
                    />
                  )}
                </ItemBody>
              ) : null}
            </Card>
            <Card title={gt`Claude egress IP security`} loading={busy || result === null}>
              {result ? (
                <ItemBody item={result.ipSecurity}>
                  {(security) => (
                    <Rows
                      rows={[
                        {
                          label: "VPN",
                          value: security.vpn ? yes : no,
                          tone: yesNo(security.vpn, true),
                        },
                        {
                          label: gt`Proxy`,
                          value: security.proxy ? yes : no,
                          tone: yesNo(security.proxy, true),
                        },
                        {
                          label: gt`Tor`,
                          value: security.tor ? yes : no,
                          tone: security.tor ? "bad" : "ok",
                        },
                        {
                          label: gt`Risk score`,
                          value: security.risk === null ? "-" : `${security.risk} / 100`,
                          ...(security.risk === null
                            ? {}
                            : {
                                tone:
                                  security.risk >= 67 ? "bad" : security.risk >= 34 ? "warn" : "ok",
                              }),
                        },
                      ]}
                    />
                  )}
                </ItemBody>
              ) : null}
            </Card>
            <Card title={gt`Claude availability`} loading={busy || result === null}>
              {result ? (
                <Rows
                  rows={result.availability.map((host) => {
                    const ms = host.elapsedMs;
                    const error = host.error ?? "";
                    return {
                      label: host.host,
                      value: host.reachable
                        ? gt`Reachable · ${{ ms }} ms`
                        : gt`Unreachable · ${{ error }}`,
                      tone: host.reachable ? "ok" : "bad",
                    };
                  })}
                />
              ) : null}
            </Card>
            <Card title={gt`DNS leak`} loading={busy || result === null}>
              {result ? (
                <ItemBody item={result.dnsLeak}>
                  {(dns) => (
                    <Rows
                      rows={[
                        {
                          label: gt`Status`,
                          value: dns.inChina ? gt`Resolves through China` : gt`None found`,
                          tone: dns.inChina ? "warn" : "ok",
                        },
                        { label: gt`DNS egress IP`, value: dns.ip },
                        { label: gt`Location`, value: dns.geo },
                      ]}
                    />
                  )}
                </ItemBody>
              ) : null}
            </Card>
          </div>
        ) : null}
      </div>
    </>
  );
}
