import type { PluginListing, PluginInstalled } from "@t3tools/contracts/vibebossPlugins";
import { useGT } from "gt-react";
import { use, useState } from "react";
import { observeResize } from "../../../lib/observeResize";
import { Button } from "../../ui/button";
import { usePluginText } from "../plugins/usePlugins";
import { Source } from "./Catalog";
import { Artwork, PluginAction, PluginImage, Trust, useCategories } from "./PluginCatalog";
import { MarketDialog, Section, Warning } from "./SkillDialog";
import type { CommunityPlugins } from "./useCommunityPlugins";
import { FeedbackContext } from "./feedback";
import { Reviews } from "./Reviews";
import { Recommendation } from "./Highlights";
import { StarIcon } from "lucide-react";
import css from "./Community.module.css";

type Props = { plugin: PluginListing; store: CommunityPlugins };
function PluginPermissions({
  plugin,
  text,
}: {
  plugin: PluginListing;
  text: CommunityPlugins["text"];
}) {
  const gt = useGT();
  return (
    <div className={css.permissions}>
      {plugin.runtime === "process" ? (
        <Warning>{gt`Can run programs and read and write files as you.`}</Warning>
      ) : null}
      {!plugin.permissions.length ? <p>{gt`No permissions requested`}</p> : null}
      {plugin.permissions.map((p) => (
        <div key={p.kind}>
          <b>
            {p.kind === "storage"
              ? gt`Local storage`
              : p.kind === "project.read"
                ? gt`Read files in the current project`
                : p.kind === "network"
                  ? gt`Network access`
                  : gt`Run programs`}
          </b>
          {p.kind === "storage"
            ? null
            : " · " +
              (p.kind === "network"
                ? p.hosts
                : p.kind === "project.read"
                  ? p.extensions
                  : p.programs
              ).join(", ")}
          <p>{text(p.reason)}</p>
        </div>
      ))}
    </div>
  );
}

function Locations({ plugin }: { plugin: PluginListing }) {
  const gt = useGT();
  const { places } = plugin;
  return (
    <>
      <div className={css.where}>
        <span data-added={places.includes("side")}>
          {places.includes("side") ? gt`+ Entry` : gt`Icon bar`}
        </span>
        <span>{gt`Thread sidebar`}</span>
        <span>{gt`Title bar`}</span>
        <span data-added={places.includes("chat")}>
          {places.includes("chat") ? gt`+ Card` : gt`Conversation`}
        </span>
        <span>{gt`Message box`}</span>
        <span data-added={places.includes("panel")}>
          {places.includes("panel") ? gt`+ Panel` : gt`Right panel`}
        </span>
      </div>
      <div className={css.extra}>
        <span>{gt`Terminal`}</span>
        <span>{gt`Git`}</span>
        <span>{gt`Browser`}</span>
        {places.includes("tool") ? <span data-added="true">{gt`+ Tool`}</span> : null}
      </div>
    </>
  );
}

export function PluginDialog({ plugin, store }: Props) {
  const gt = useGT();
  const { text, busy } = store;
  const { id, author, version, updatedAt, license, screenshots, places } = plugin;
  const entry = store.installed(id);
  const stat = use(FeedbackContext).stats["plugin:" + id];
  const [shot, setShot] = useState<number>();
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const name = text(plugin.name);
  const category = useCategories()[plugin.category];
  const size =
    plugin.bytes >= 1048576
      ? (plugin.bytes / 1048576).toFixed(1) + " MB"
      : Math.ceil(plugin.bytes / 1024) + " KB";
  const network = plugin.permissions.find((p) => p.kind === "network");
  const info = [
    [gt`Author`, author],
    [gt`Version`, version],
    [gt`Updated`, updatedAt],
    [gt`Size`, size],
    [gt`Category`, category],
    [gt`License`, license],
    [
      gt`Network access`,
      network
        ? network.hosts.join(", ")
        : plugin.runtime === "process"
          ? null
          : gt`No network access`,
    ],
  ];
  const close = () => store.show();
  const screenshot = shot !== undefined ? screenshots[shot] : undefined;
  if (shot !== undefined && screenshot) {
    return (
      <MarketDialog
        title={name}
        close={() => setShot(undefined)}
        mark={
          <span>
            {shot + 1} / {screenshots.length}
          </span>
        }
        footer={
          screenshots.length > 1 ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={shot === 0}
                onClick={() => setShot(shot - 1)}
              >{gt`Previous image`}</Button>
              <Button
                size="sm"
                variant="outline"
                disabled={shot === screenshots.length - 1}
                onClick={() => setShot(shot + 1)}
              >{gt`Next image`}</Button>
            </>
          ) : null
        }
      >
        <div className={css.viewer}>
          <PluginImage key={screenshot.url} src={screenshot.url} alt={name} />
        </div>
        {screenshot.caption ? <p>{text(screenshot.caption)}</p> : null}
      </MarketDialog>
    );
  }
  const action = <PluginAction store={store} plugin={plugin} detail />;
  return (
    <MarketDialog
      title={name}
      close={close}
      mini={
        <>
          <Artwork plugin={plugin} />
          <b>{name}</b>
          {action}
        </>
      }
    >
      <div className={css.hero}>
        <Artwork plugin={plugin} />
        <div>
          <div className={css.name}>
            <h2>{name}</h2>
            <Source label={plugin.label} />
          </div>
          <p>{text(plugin.summary)}</p>
          <small>{author}</small>
        </div>
        <div className={css.actions}>
          {entry && store.canWrite ? (
            <>
              <Button
                size="sm"
                variant="ghost-destructive"
                disabled={!!busy}
                onClick={() => store.setRemoving(entry.plugin)}
              >{gt`Uninstall`}</Button>
              {entry.enabled ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => void store.run(entry.plugin, "disable")}
                >{gt`Disable`}</Button>
              ) : null}
            </>
          ) : null}
          {action}
        </div>
      </div>
      {store.feedback(entry)}
      {store.notice ? (
        <p role="status" className="mt-3 text-success-foreground">
          {store.notice}
        </p>
      ) : null}
      <Trust plugin={plugin} />
      <div className={css.facts}>
        {stat ? (
          <>
            <div>
              <span>{stat.count ? gt`${{ count: stat.count }} ratings` : gt`Rating`}</span>
              <b>
                {stat.score === null ? (
                  gt`Not yet rated`
                ) : (
                  <>
                    {stat.score.toFixed(1)}
                    <StarIcon />
                  </>
                )}
              </b>
            </div>
            <div>
              <span>{gt`Downloads`}</span>
              <b>{stat.total.toLocaleString("en-US")}</b>
            </div>
          </>
        ) : null}
        <div>
          <span>{gt`Category`}</span>
          <b>{category}</b>
        </div>
        <div>
          <span>{gt`Size`}</span>
          <b>{size}</b>
        </div>
      </div>
      <Recommendation item={"plugin:" + id} label={plugin.label} />
      {screenshots.length ? (
        <div className={css.shots}>
          {screenshots.map(({ url, caption }, i) => (
            <figure key={url}>
              <button
                type="button"
                aria-label={gt`Enlarge screenshot ${{ number: i + 1 }}`}
                onClick={() => setShot(i)}
              >
                <PluginImage src={url} />
              </button>
              {caption ? <figcaption>{text(caption)}</figcaption> : null}
            </figure>
          ))}
        </div>
      ) : null}
      {text(plugin.detail) || plugin.features?.length ? (
        <section className={css.about}>
          <h3>{gt`Introduction`}</h3>
          <div
            data-expanded={expanded || !long}
            ref={(el) => {
              if (!el) return;
              return observeResize(el, () =>
                setLong(el.scrollHeight > 4.9 * parseFloat(getComputedStyle(el).fontSize)),
              );
            }}
          >
            {text(plugin.detail) ? <p>{text(plugin.detail)}</p> : null}
            {plugin.features?.length ? (
              <ul className="list-disc pl-5">
                {plugin.features.map((f) => (
                  <li key={f.en}>{text(f)}</li>
                ))}
              </ul>
            ) : null}
          </div>
          {long && !expanded ? (
            <button
              type="button"
              className={css.jump}
              onClick={() => setExpanded(true)}
            >{gt`More`}</button>
          ) : null}
        </section>
      ) : null}
      {plugin.changes && text(plugin.changes) ? (
        <Section title={gt`What’s new`}>
          <small>
            {version} · {updatedAt}
          </small>
          <p className="whitespace-pre-line">{text(plugin.changes)}</p>
        </Section>
      ) : null}
      <div className={css.two}>
        <Section title={gt`Where to find it`}>
          <Locations plugin={plugin} />
        </Section>
        <Section title={gt`How to open it`}>
          <ol className="grid list-decimal gap-2 pl-5">
            <li>
              {gt`Ask directly`}
              <p className="text-muted-foreground">“{text(plugin.example)}”</p>
            </li>
            <li>{gt`Type / and choose “${{ name }}” under Plugins.`}</li>
            {places.includes("panel") ? (
              <li>{gt`Click + in the right panel and choose “${{ name }}”.`}</li>
            ) : null}
            {places.includes("side") ? (
              <li>{gt`Click “${{ name }}” on the left icon bar.`}</li>
            ) : null}
          </ol>
        </Section>
      </div>
      {plugin.permissions.length ? (
        <Section title={gt`Permissions`}>
          <PluginPermissions plugin={plugin} text={text} />
        </Section>
      ) : null}
      <Reviews plugin item={"plugin:" + id} name={name} />
      <Section title={gt`Information`}>
        <dl className={css.information}>
          {info.map(([key, value]) =>
            value ? (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
      </Section>
    </MarketDialog>
  );
}

export function PluginConfirmation({ store }: { store: CommunityPlugins }) {
  const gt = useGT();
  const { preview, removing, busy, cancel, text } = store;
  const back = <Button variant="outline" disabled={!!busy} onClick={cancel}>{gt`Cancel`}</Button>;
  if (removing)
    return (
      <RemovePluginDialog
        name={text(removing.name)}
        busy={!!busy}
        cancel={cancel}
        confirm={() => void store.run(removing, "remove")}
      />
    );
  if (!preview) return null;
  const { current, target, changedFiles } = preview;
  return (
    <MarketDialog
      title={gt`Update plugin`}
      close={cancel}
      footer={
        <>
          {back}
          <Button
            disabled={!!busy || !store.canWrite || store.offline}
            onClick={() => void store.run(target, "update")}
          >{gt`Agree and update`}</Button>
        </>
      }
    >
      <h3>
        {text(target.name)} · {current.version} → {target.version}
      </h3>
      {target.changes ? <p>{text(target.changes)}</p> : null}
      {changedFiles.length ? (
        <Section title={gt`Changed files`}>
          <ul className="font-mono text-xs">
            {changedFiles.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </Section>
      ) : null}
      <div className={css.columns}>
        <Section title={gt`Current permissions`}>
          <PluginPermissions plugin={current} text={text} />
        </Section>
        <Section title={gt`New permissions`}>
          <PluginPermissions plugin={target} text={text} />
        </Section>
      </div>
    </MarketDialog>
  );
}

export function RemovePluginDialog({
  name,
  busy,
  cancel,
  confirm,
}: {
  name: string;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const gt = useGT();
  return (
    <MarketDialog
      small
      title={gt`Uninstall plugin`}
      close={cancel}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={cancel}>{gt`Cancel`}</Button>
          <Button
            disabled={busy}
            variant="destructive"
            onClick={confirm}
          >{gt`Confirm removal`}</Button>
        </>
      }
    >
      <p>{gt`Remove “${{ name }}”? Its local data will be kept.`}</p>
    </MarketDialog>
  );
}

export function InstalledPluginDetails({
  entry,
  close,
}: {
  entry: PluginInstalled;
  close: () => void;
}) {
  const gt = useGT();
  const text = usePluginText();
  const { plugin } = entry;
  const summary = text(plugin.summary);
  const detail = text(plugin.detail);
  return (
    <MarketDialog title={text(plugin.name)} close={close} mark={<Source label={plugin.label} />}>
      <p>{summary}</p>
      {entry.blockedReason ? <Warning>{entry.blockedReason}</Warning> : null}
      {detail && detail !== summary ? <p className="whitespace-pre-line">{detail}</p> : null}
      {plugin.features?.length ? (
        <ul className="list-disc pl-5">
          {plugin.features.map((feature) => (
            <li key={feature.en}>{text(feature)}</li>
          ))}
        </ul>
      ) : null}
      <Section title={gt`Permissions`}>
        <PluginPermissions plugin={plugin} text={text} />
      </Section>
    </MarketDialog>
  );
}
