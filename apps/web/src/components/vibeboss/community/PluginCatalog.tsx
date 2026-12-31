import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import type { ServiceListing } from "@t3tools/contracts/vibebossServicePlugins";
import { useGT } from "gt-react";
import { ChevronRightIcon, TagIcon } from "lucide-react";
import { use, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { isElectron } from "../../../env";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { PluginIcon } from "../plugins/PluginNavigation";
import {
  CatalogControls,
  Empty,
  Pager,
  Picker,
  SortPicker,
  Source,
  Metrics,
  Standings,
  SkillRow,
} from "./Catalog";
import { ServiceAction, SignInStatus } from "./ServiceAction";
import { ServiceIcon } from "./ServiceIcon";
import { isService, signInKind, type SignInKind } from "./services";
import { Warning } from "./SkillDialog";
import { FeedbackContext } from "./feedback";
import type { Rank, Sort } from "./community";
import type { CommunityPlugins } from "./useCommunityPlugins";
import css from "./Community.module.css";

type Listing = PluginListing | ServiceListing;
/** Always offered; the rest appear once the catalog has something in them. */
const classic = new Set(["project", "canvas", "data", "office", "video", "design"]);
const updatedAt = (plugin: Listing) => (isService(plugin) ? "" : plugin.updatedAt);
const labelOf = (plugin: Listing) => (isService(plugin) ? "official" : plugin.label);

export function useCategories() {
  const gt = useGT();
  return {
    know: gt`Search and reference`,
    office: gt`Documents and office`,
    project: gt`Project management`,
    dev: gt`Developer tools`,
    data: gt`Data analysis`,
    design: gt`Interface design`,
    video: gt`Video production`,
    canvas: gt`Graphics and canvas`,
    map: gt`Maps and travel`,
    biz: gt`Customers and payments`,
  };
}

export function PluginImage({
  src,
  fallback,
  alt = "",
}: {
  src: string;
  fallback?: ReactNode;
  alt?: string;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return fallback ?? null;
  return (
    <span
      className={css.image}
      ref={(el) => {
        if (!el || loaded) return;
        const observer = new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setLoaded(true);
            observer.disconnect();
          }
        });
        observer.observe(el);
        return () => observer.disconnect();
      }}
    >
      {loaded ? (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : null}
    </span>
  );
}
export function Artwork({ plugin, cover = false }: { plugin: Listing; cover?: boolean }) {
  const icon = <PluginIcon plugin={{ id: plugin.id }} />;
  if (isService(plugin))
    return (
      <span className={cover ? css.cover : css.art} aria-hidden="true">
        <span className={css.logo}>
          <ServiceIcon plugin={plugin} className="size-full" />
        </span>
      </span>
    );
  const fallback = plugin.icon ? (
    <PluginImage key={plugin.icon} src={plugin.icon} fallback={icon} />
  ) : (
    icon
  );
  return (
    <span className={cover ? css.cover : css.art} aria-hidden="true">
      {cover && plugin.cover ? (
        <PluginImage key={plugin.cover} src={plugin.cover} fallback={fallback} />
      ) : (
        fallback
      )}
    </span>
  );
}

export function Trust({ plugin }: { plugin: PluginListing }) {
  const gt = useGT();
  return (
    <>
      {plugin.label === "community" ? <Warning>{gt`Not verified by VibeBoss.`}</Warning> : null}
      {plugin.runtime === "process" ? (
        <Warning>{gt`Can run programs and read and write files as you.`}</Warning>
      ) : null}
    </>
  );
}

export function PluginAction({
  store,
  plugin,
  detail = false,
  origin,
}: {
  store: CommunityPlugins;
  plugin: PluginListing;
  detail?: boolean;
  origin?: string;
}) {
  const gt = useGT();
  const { installed, canWrite, canOpen, offline, busy, run } = store;
  const entry = installed(plugin.id);
  const size = detail ? "default" : "sm";
  if (entry?.blockedReason) return <Warning>{gt`This plugin has been blocked.`}</Warning>;
  if (entry && entry.plugin.digest === plugin.digest && entry.enabled)
    return (
      <Button
        size={size}
        variant={detail ? "default" : "outline"}
        disabled={!canOpen}
        onClick={() => store.open(entry.plugin)}
      >{gt`Open`}</Button>
    );
  if (plugin.runtime === "process" && !isElectron)
    return <span className="text-xs text-muted-foreground">{gt`Desktop only`}</span>;
  const action = !entry ? "install" : entry.plugin.digest !== plugin.digest ? "prepare" : "enable";
  return (
    <Button
      size={size}
      disabled={!!busy || offline || !canWrite}
      onClick={() => void run(plugin, action, origin)}
    >
      {action === "install" ? gt`Install` : action === "prepare" ? gt`Update` : gt`Enable`}
    </Button>
  );
}

function CatalogAction({
  store,
  plugin,
  origin,
}: {
  store: CommunityPlugins;
  plugin: Listing;
  origin: string;
}) {
  return isService(plugin) ? (
    <ServiceAction store={store.services} plugin={plugin} offline={store.offline} />
  ) : (
    <PluginAction store={store} plugin={plugin} origin={origin} />
  );
}

function PluginCard({
  plugin,
  store,
  recent,
  number,
}: {
  plugin: Listing;
  store: CommunityPlugins;
  recent: boolean;
  number: number;
}) {
  const gt = useGT();
  const { text } = store;
  const origin = number ? "trending" : "catalog";
  const stat = use(FeedbackContext).stats["plugin:" + plugin.id];
  const name = text(plugin.name);
  const service = isService(plugin);
  const entry = service ? store.services.installed(plugin.id) : undefined;
  const local = service ? undefined : store.installed(plugin.id);
  return (
    <article className={cn(css.card, css.plugin)}>
      <Artwork plugin={plugin} cover />
      <div className={css.cardBody}>
        <div className={css.name}>
          {number > 0 ? <b className={css.ordinal}>{number}</b> : null}
          <span>{name}</span>
          <Source label={labelOf(plugin)} />
        </div>
        <p>{text(plugin.summary)}</p>
        {!service && plugin.tags?.length ? (
          <div className={css.tags}>
            <TagIcon size={13} />
            {plugin.tags.map(text).join(" · ")}
          </div>
        ) : null}
        {service ? null : <Trust plugin={plugin} />}
        <button
          className={css.hit}
          type="button"
          aria-label={gt`View details for ${{ name }}`}
          onClick={() => store.show(plugin.id)}
        />
        <div className={css.between}>
          <span className={cn(css.tags, css.cardStatus)}>
            <SignInStatus plugin={plugin} entry={entry ?? (local && "plugin")} />
            <Metrics count={number ? stat?.week : stat?.total} score={stat?.score} />
            {recent ? updatedAt(plugin).slice(5) : null}
          </span>
          <div className={css.action}>
            <CatalogAction store={store} plugin={plugin} origin={origin} />
          </div>
        </div>
        {store.feedback(local, origin)}
      </div>
    </article>
  );
}

export function PluginCatalog({
  store,
  children,
  rank,
  onRank,
}: {
  store: CommunityPlugins;
  children: ReactNode;
  rank: Rank | null;
  onRank: (value: Rank) => void;
}) {
  const gt = useGT();
  const categories = useCategories();
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [group, setGroup] = useState("");
  const [sort, setSort] = useState<Sort>("default");
  const [signIn, setSignIn] = useState<SignInKind | "">("");
  const [page, setPage] = useState(0);
  const [capacity, setSize] = useState(9);
  const size = rank ? 9 : capacity;
  const term = query.trim().toLowerCase();
  const home = !rank && !term && !group && !source && !signIn;
  const [rankPage, setRankPage] = useState(0);
  const { stats } = use(FeedbackContext);
  const all: readonly Listing[] = [...store.serviceItems, ...store.items];
  const metric = (p: Listing) => stats["plugin:" + p.id];
  const rating = all.some((p) => metric(p)?.score != null);
  const by = (key: Rank | "score") => (a: Listing, b: Listing) =>
    (metric(b)?.[key] ?? 0) - (metric(a)?.[key] ?? 0);
  const ordered = (key: Rank) => all.filter((p) => (metric(p)?.[key] ?? 0) > 0).sort(by(key));
  const week = ordered("week");
  const total = ordered("total");
  const hot = week.slice(0, 3);
  const filtered = all.filter((p) => {
    if (
      (source && labelOf(p) !== source) ||
      (group && p.category !== group) ||
      (signIn && signInKind(p) !== signIn)
    )
      return false;
    const values = [
      p.name,
      p.summary,
      p.example,
      ...(isService(p) ? [p.about] : [p.detail, ...(p.tags ?? []), ...(p.features ?? [])]),
    ];
    return (
      !term ||
      [p.id, p.author, categories[p.category], ...values.flatMap((v) => [v.zh, v.en])].some((v) =>
        v.toLowerCase().includes(term),
      )
    );
  });
  const newest = [...filtered].sort((a, b) => updatedAt(b).localeCompare(updatedAt(a)));
  const items =
    rank === "week"
      ? week
      : rank === "total"
        ? total
        : sort === "updated"
          ? newest
          : sort === "default"
            ? filtered
            : filtered.sort(by(sort));
  const recent = newest.filter((p) => updatedAt(p) && !hot.includes(p)).slice(0, 3);
  const current = Math.max(0, Math.min(rank ? rankPage : page, Math.ceil(items.length / size) - 1));
  const ref = useRef<HTMLElement>(null);
  const pager = {
    page: current,
    size,
    total: items.length,
    turn: (next: number) => {
      flushSync(() => (rank ? setRankPage(next) : setPage(next)));
      const list = ref.current;
      const scroller = list?.closest("[data-community-scroll]");
      if (scroller && list)
        scroller.scrollTop = home
          ? scroller.scrollTop +
            list.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top -
            16
          : 0;
    },
  };
  const grid = (plugins: readonly Listing[], recent = false, numbered = false) => (
    <div className={css.grid}>
      {plugins.map((plugin, i) => (
        <PluginCard
          key={plugin.id}
          plugin={plugin}
          store={store}
          recent={recent}
          number={numbered ? i + 1 : 0}
        />
      ))}
    </div>
  );
  const standings = (list: readonly Listing[], period: Rank, offset = 0) => (
    <Standings period={period} plugins ratings={rating}>
      {list.map((plugin, index) => (
        <SkillRow
          key={plugin.id}
          skill={{ ...plugin, label: labelOf(plugin), updatedAt: updatedAt(plugin) }}
          kind={period}
          number={offset + index + 1}
          text={store.text}
          open={() => store.show(plugin.id)}
          action={<CatalogAction store={store} plugin={plugin} origin={period} />}
          feedback={isService(plugin) ? null : store.feedback(store.installed(plugin.id), period)}
          art={<Artwork plugin={plugin} />}
          score={metric(plugin)?.score}
          count={metric(plugin)?.[period]}
        />
      ))}
    </Standings>
  );
  const period = (value: Rank) => (value === "week" ? gt`Last 7 days` : gt`All time`);
  const heading = (value: Rank) => (
    <div className={css.heading}>
      <h2>
        {value === "week" ? gt`Trending downloads` : gt`Most downloads`}
        <small>{period(value)}</small>
      </h2>
      <button
        type="button"
        className={css.jump}
        onClick={() => {
          setRankPage(0);
          onRank(value);
        }}
      >
        {gt`View more`}
        <ChevronRightIcon />
      </button>
    </div>
  );
  const title = term
    ? gt`Search results`
    : group
      ? categories[group as Listing["category"]]
      : source === "official"
        ? gt`Official plugins`
        : source === "verified"
          ? gt`Verified plugins`
          : source === "community"
            ? gt`Community plugins`
            : gt`All plugins`;
  return (
    <>
      {!rank ? (
        <>
          {" "}
          <CatalogControls
            plugins
            query={query}
            setQuery={(value) => {
              setQuery(value);
              setPage(0);
            }}
            source={source}
            setSource={(value) => {
              setSource(value);
              setSignIn("");
              setGroup("");
              setPage(0);
            }}
            group={group}
            setGroup={(value) => {
              setGroup(value);
              setPage(0);
            }}
            categories={Object.entries(categories)
              .filter(([id]) => classic.has(id) || all.some((p) => p.category === id))
              .map(([id, label]) => ({ id, label }))}
          >
            {children}
          </CatalogControls>
          {store.offline ? (
            <div className={css.message}>
              <Warning>{gt`Unable to connect to the community right now.`}</Warning>
              <Button size="sm" onClick={store.retry}>{gt`Retry connection`}</Button>
            </div>
          ) : null}
          {!store.loading && !store.canWrite ? (
            <Warning>{gt`This connection cannot change settings.`}</Warning>
          ) : null}
        </>
      ) : null}
      <div
        className={css.shelves}
        ref={(node) => {
          const target = node?.closest("[data-community-scroll]");
          if (!target) return;
          return observeResize(target, (entries) => {
            const width = entries[0]?.contentRect.width ?? 0;
            setSize(width > 710 && width <= 860 ? 8 : 9);
          });
        }}
      >
        {home && hot.length ? (
          <section className={css.section}>
            {heading("week")}
            {grid(hot, false, true)}
          </section>
        ) : null}
        {home && total.length ? (
          <section className={css.section}>
            {heading("total")}
            {standings(total.slice(0, 4), "total")}
          </section>
        ) : null}
        {home && recent.length > 0 ? (
          <section className={css.section}>
            <div className={css.heading}>
              <h2>{gt`Recently updated`}</h2>
            </div>
            {grid(recent, true)}
          </section>
        ) : null}
        {items.length ? (
          <section ref={ref} className={cn(css.section, home && css.all)}>
            <div className={cn(css.heading, items.length > size && css.paging)}>
              <h2>
                {rank ? gt`Plugins` : title}
                <small>{rank ? period(rank) : items.length}</small>
              </h2>
              {!rank && store.serviceItems.length ? (
                <Picker
                  label={gt`Sign-in method`}
                  value={signIn}
                  options={{
                    "": gt`All sign-in methods`,
                    none: gt`No sign-in needed`,
                    login: gt`Sign-in required`,
                    key: gt`Key required`,
                  }}
                  onChange={(value) => {
                    setSignIn(value);
                    setPage(0);
                  }}
                />
              ) : null}
              {!rank ? (
                <SortPicker
                  sort={sort}
                  setSort={(s) => {
                    setSort(s);
                    setPage(0);
                  }}
                  downloads={!!total.length}
                  ratings={rating}
                />
              ) : null}
              <Pager {...pager} />
            </div>
            {rank
              ? standings(items.slice(current * size, (current + 1) * size), rank, current * size)
              : grid(items.slice(current * size, (current + 1) * size))}
            <Pager {...pager} end />
          </section>
        ) : store.loading ? (
          <p role="status">{gt`Loading…`}</p>
        ) : home ? (
          <Empty title={gt`No plugins available`} />
        ) : (
          <Empty
            title={gt`No matching plugins`}
            body={gt`Try another keyword or clear the filters.`}
          >
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSource("");
                setSignIn("");
                setGroup("");
                setQuery("");
                setPage(0);
              }}
            >{gt`Browse all plugins`}</Button>
          </Empty>
        )}
      </div>
    </>
  );
}
