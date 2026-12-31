import { useGT } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  BadgeCheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TrophyIcon,
  StarIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { use, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { MarketListResult, MarketSkill } from "@t3tools/contracts/vibebossMarket";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { cn } from "../../../lib/utils";
import { catalogResults, type Rank, type Sort, type Translate } from "./community";
import { FeedbackContext } from "./feedback";
import { SkillRepository } from "./Highlights";
import css from "./Community.module.css";

export function Source({ label }: { label: MarketSkill["label"] | "trial" }) {
  const gt = useGT();
  if (label === "trial") return <span className={css.source}>{gt`Local trial`}</span>;
  const Mark =
    label === "official" ? BadgeCheckIcon : label === "verified" ? ShieldCheckIcon : UsersIcon;
  return (
    <span className={css.source} data-source={label}>
      <Mark />
      {label === "official"
        ? gt`Official`
        : label === "verified"
          ? gt`Verified source`
          : gt`Community`}
    </span>
  );
}

export function Empty({
  title,
  body,
  children,
}: {
  title: string;
  body?: string;
  children?: ReactNode;
}) {
  return (
    <div className={css.empty}>
      <SearchIcon size={16} />
      <h3>{title}</h3>
      {body ? <p>{body}</p> : null}
      <div className="flex flex-wrap justify-center gap-2">{children}</div>
    </div>
  );
}

export function CatalogControls({
  query,
  setQuery,
  source,
  setSource,
  categories,
  group,
  setGroup,
  children,
  plugins,
  updates,
  showUpdates,
}: {
  query: string;
  setQuery: (value: string) => void;
  source: string;
  setSource: (value: string) => void;
  categories: readonly { id: string; label: string }[];
  group: string;
  setGroup: (value: string) => void;
  children: ReactNode;
  plugins?: boolean;
  updates?: number;
  showUpdates?: () => void;
}) {
  const gt = useGT();
  const field = useRef<HTMLInputElement>(null);
  const sources = [
    ["", gt`All sources`],
    ["official", gt`Official`],
    ["verified", gt`Verified source`],
    ["community", gt`Community`],
  ] as const;
  return (
    <div className={css.controls}>
      <div className={css.toolbar}>
        {children}
        <div className={css.search}>
          <SearchIcon size={16} />
          <Input
            ref={field}
            unstyled
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={gt`Search community`}
            placeholder={plugins ? gt`Search plugins or use cases` : gt`Search skills or use cases`}
          />
          {query ? (
            <button
              type="button"
              aria-label={gt`Clear search`}
              onClick={() => {
                setQuery("");
                field.current?.focus();
              }}
            >
              <XIcon size={14} />
            </button>
          ) : null}
        </div>
        <div role="group" aria-label={gt`Filter by source`} className={css.segment}>
          {sources.map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={source === value}
              onClick={() => setSource(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className={css.categories} data-slide={!!plugins}>
        {[{ id: "", label: gt`All` }, ...categories].map(({ id, label }) => (
          <button type="button" key={id} aria-pressed={group === id} onClick={() => setGroup(id)}>
            {label}
          </button>
        ))}
        {updates ? (
          <button type="button" className={css.jump} onClick={showUpdates}>
            <RefreshCwIcon />
            {gt`Skill updates (${{ count: updates }})`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function Pager({
  page,
  size,
  total,
  turn,
  end = false,
}: {
  page: number;
  size: number;
  total: number;
  turn: (page: number) => void;
  end?: boolean;
}) {
  const gt = useGT();
  if (total <= size) return null;
  const start = page * size;
  return (
    <nav
      aria-label={end ? gt`Bottom pagination` : gt`Pagination`}
      className={cn(css.pager, end && css.end)}
    >
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={gt`Previous page`}
        disabled={!page}
        onClick={() => turn(page - 1)}
      >
        <ChevronLeftIcon />
      </Button>
      <span
        aria-live={end ? undefined : "polite"}
      >{gt`${{ first: start + 1 }}–${{ last: Math.min(total, start + size) }} of ${{ total }}`}</span>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={gt`Next page`}
        disabled={start + size >= total}
        onClick={() => turn(page + 1)}
      >
        <ChevronRightIcon />
      </Button>
    </nav>
  );
}

export function Picker<Value extends string>({
  label,
  value,
  options,
  icon,
  onChange,
}: {
  label: string;
  value: Value;
  options: Partial<Record<Value, string>>;
  icon?: ReactNode;
  onChange: (value: Value) => void;
}) {
  return (
    <label className={css.sort}>
      {icon}
      {options[value]}
      <ChevronDownIcon size={14} />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Value)}>
        {Object.entries(options).map(([key, name]) => (
          <option value={key} key={key}>
            {name as string}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SortPicker({
  sort,
  setSort,
  downloads,
  ratings,
}: {
  sort: Sort;
  setSort: (value: Sort) => void;
  downloads: boolean;
  ratings: boolean;
}) {
  const gt = useGT();
  const options: Partial<Record<Sort, string>> = {
    default: gt`Default order`,
    ...(downloads ? { total: gt`Most downloads` } : {}),
    updated: gt`Recently updated`,
    ...(ratings ? { score: gt`Highest rated` } : {}),
  };
  return (
    <Picker
      label={gt`Sort`}
      value={sort}
      options={options}
      icon={<ArrowDownWideNarrowIcon size={14} />}
      onChange={setSort}
    />
  );
}

export function Metrics({
  score,
  count,
}: {
  score?: number | null | undefined;
  count?: number | undefined;
}) {
  if (score == null && count === undefined) return null;
  return (
    <span className={css.metric}>
      {score != null ? (
        <span className={css.rating}>
          <StarIcon />
          {score.toFixed(1)}
        </span>
      ) : null}
      {count !== undefined ? (
        <span className={css.downloads}>
          <DownloadIcon size={13} />
          {count.toLocaleString("en-US")}
        </span>
      ) : null}
    </span>
  );
}

export function Standings({
  period,
  plugins = false,
  ratings,
  children,
}: {
  period: Rank;
  plugins?: boolean;
  ratings: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className={cn(css.card, css.standings)} data-period={period} data-rated={ratings}>
      <div className={css.columnHead}>
        <span>{gt`Rank`}</span>
        <span>{plugins ? gt`Plugins` : gt`Skills`}</span>
        <span className={css.reviewHead}>
          {ratings ? <span>{gt`Rating`}</span> : null}
          <span>{period === "week" ? gt`7-day downloads` : gt`Total downloads`}</span>
        </span>
      </div>
      {children}
    </div>
  );
}

export function SkillRow({
  skill,
  text,
  open,
  action,
  feedback,
  kind = "all",
  count,
  score,
  art,
  repository,
  number = 0,
}: {
  skill: Pick<MarketSkill, "name" | "summary" | "updatedAt"> & {
    label: MarketSkill["label"] | "trial";
  };
  score?: number | null | undefined;
  art?: ReactNode;
  repository?: ReactNode;
  text: Translate;
  open: () => void;
  feedback?: ReactNode;
  action: ReactNode;
  kind?: "all" | "starter" | "recent" | "hot" | Rank;
  count?: number | undefined;
  number?: number;
}) {
  const gt = useGT();
  const name = text(skill.name);
  const ranking = kind === "week" || kind === "total";
  const title = (
    <div className={css.name}>
      <span>{name}</span>
      <Source label={skill.label} />
    </div>
  );
  const summary = (
    <p className={css.description}>
      {repository}
      <span className={css.summaryText}>{text(skill.summary)}</span>
    </p>
  );
  const downloads = <Metrics score={score} count={count} />;
  const controls = <div className={css.action}>{action}</div>;
  return (
    <article
      data-kind={kind}
      data-rank={number}
      className={kind === "starter" ? css.starter : ranking ? css.standing : css.row}
    >
      <button
        type="button"
        className={css.hit}
        aria-label={gt`View details for ${{ name }}`}
        onClick={open}
      />
      {kind === "starter" ? (
        <>
          <div className={css.starterTop}>
            {title}
            {controls}
          </div>
          {summary}
          {downloads}
        </>
      ) : (
        <>
          {kind === "recent" ? <time>{skill.updatedAt}</time> : null}
          {number > 0 ? (
            <span className={css.ordinal}>
              {kind === "total" && number <= 3 ? <TrophyIcon /> : null}
              {number}
            </span>
          ) : null}
          <div className={css.info} data-art={!!art}>
            {art}
            {title}
            {summary}
          </div>
          {kind === "recent" ? (
            <div className={css.between}>
              {downloads}
              {controls}
            </div>
          ) : (
            <>
              {downloads}
              {controls}
            </>
          )}
        </>
      )}
      {feedback}
    </article>
  );
}

export function SkillCatalog({
  data,
  text,
  open,
  renderAction,
  rank,
  onRank,
  updates,
  showUpdates,
  children,
  header,
}: {
  data: MarketListResult;
  text: Translate;
  open: (skill: MarketSkill) => void;
  renderAction: (skill: MarketSkill) => ReactNode;
  rank: Rank | null;
  onRank: (rank: Rank) => void;
  updates: number;
  showUpdates: () => void;
  children: ReactNode;
  header: ReactNode;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [source, setSource] = useState("");
  const [sort, setSort] = useState<Sort>("default");
  const [page, setPage] = useState(0);
  const [rankPage, setRankPage] = useState(0);
  const list = useRef<HTMLElement>(null);
  const { stats } = use(FeedbackContext);
  const catalog = catalogResults(data, query, group, source, sort, stats);
  const metrics = (id: string) => stats["skill:" + id] ?? data.downloads?.[id];
  const ratings = data.index.skills.some((s) => stats["skill:" + s.id]?.score != null);
  const home = !rank && !query.trim() && !source && !group;
  const shown = rank ? catalog[rank] : catalog.filtered;
  const current = Math.max(0, Math.min(rank ? rankPage : page, Math.ceil(shown.length / 10) - 1));
  const turn = (next: number) => {
    flushSync(() => {
      if (rank) setRankPage(next);
      else setPage(next);
    });
    const scroller = list.current?.closest("[data-community-scroll]");
    if (scroller && list.current)
      scroller.scrollTop = home
        ? scroller.scrollTop +
          list.current.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          16
        : 0;
  };
  const pager = { page: current, size: 10, total: shown.length, turn };
  const full = shown.slice(current * 10, current * 10 + 10);
  const period = (key: Rank) => (key === "week" ? gt`Last 7 days` : gt`All time`);
  const more = (key: Rank) => (
    <button
      type="button"
      className={css.jump}
      onClick={() => {
        setRankPage(0);
        onRank(key);
      }}
    >
      {gt`View more`}
      <ChevronRightIcon />
    </button>
  );
  const row = (
    skill: MarketSkill,
    kind: "all" | "starter" | "recent" | "hot" | Rank = "all",
    number = 0,
  ) => (
    <SkillRow
      key={skill.id}
      skill={skill}
      repository={<SkillRepository skill={skill} />}
      kind={kind}
      number={number}
      text={text}
      open={() => open(skill)}
      action={renderAction(skill)}
      score={stats["skill:" + skill.id]?.score}
      count={metrics(skill.id)?.[kind === "hot" || kind === "week" ? "week" : "total"]}
    />
  );
  const standings = (skills: readonly MarketSkill[], key: Rank, offset: number) => (
    <Standings period={key} ratings={ratings}>
      {skills.map((skill, i) => row(skill, key, offset + i + 1))}
    </Standings>
  );
  const hotMid = Math.ceil(catalog.hot.length / 2);
  const allTitle = query.trim()
    ? gt`Search results`
    : catalog.group
      ? text(catalog.group.name)
      : source === "official"
        ? gt`Official skills`
        : source === "verified"
          ? gt`Verified skills`
          : source === "community"
            ? gt`Community skills`
            : gt`All skills`;
  return (
    <>
      {!rank ? (
        <>
          <CatalogControls
            query={query}
            group={group}
            source={source}
            setQuery={(q) => {
              setQuery(q);
              setPage(0);
            }}
            setGroup={(g) => {
              setGroup(g);
              setPage(0);
            }}
            setSource={(s) => {
              setSource(s);
              setGroup("");
              setPage(0);
            }}
            categories={data.index.groups.map((g) => ({ id: g.id, label: text(g.name) }))}
            updates={updates}
            showUpdates={showUpdates}
          >
            {children}
          </CatalogControls>
          {header}
        </>
      ) : null}
      <div className={css.shelves}>
        {home && catalog.starter.length ? (
          <section className={css.section}>
            <div className={css.heading}>
              <h2>{gt`Recommended for beginners`}</h2>
            </div>
            <div className={cn(css.card, css.starters)}>
              {catalog.starter.map((s) => row(s, "starter"))}
            </div>
          </section>
        ) : null}
        {home && catalog.hot.length ? (
          <section className={css.section}>
            <div className={css.heading}>
              <h2>
                {gt`Trending downloads`}
                <small>{period("week")}</small>
              </h2>
              {more("week")}
            </div>
            <div className={css.hot}>
              {[catalog.hot.slice(0, hotMid), catalog.hot.slice(hotMid)].map((items, col) =>
                items.length ? (
                  <div key={items[0]!.id}>
                    {items.map((s, i) => row(s, "hot", hotMid * col + i + 1))}
                  </div>
                ) : null,
              )}
            </div>
          </section>
        ) : null}
        {home && catalog.most.length ? (
          <section className={css.section}>
            <div className={css.heading}>
              <h2>
                {gt`Most downloads`}
                <small>{period("total")}</small>
              </h2>
              {more("total")}
            </div>
            {standings(catalog.most, "total", 0)}
          </section>
        ) : null}
        {home && catalog.recent.length ? (
          <section className={css.section}>
            <div className={css.heading}>
              <h2>{gt`Recently updated`}</h2>
            </div>
            <div className={css.recent}>{catalog.recent.map((s) => row(s, "recent"))}</div>
          </section>
        ) : null}
        {shown.length ? (
          <section ref={list} className={cn(css.section, home && css.all)}>
            <div className={cn(css.heading, shown.length > 10 && css.paging)}>
              <h2>
                {rank ? gt`Skills` : allTitle}
                <small>{rank ? period(rank) : shown.length}</small>
              </h2>
              {!rank ? (
                <SortPicker
                  sort={sort}
                  setSort={(s) => {
                    setPage(0);
                    setSort(s);
                  }}
                  downloads={!!catalog.total.length}
                  ratings={ratings}
                />
              ) : null}
              <Pager {...pager} />
            </div>
            {rank ? (
              standings(full, rank, current * 10)
            ) : (
              <div className={css.card}>{full.map((s) => row(s))}</div>
            )}
            <Pager {...pager} end />
          </section>
        ) : (
          <Empty
            title={gt`No matching skills`}
            body={gt`Try another keyword or clear the filters.`}
          >
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuery("");
                setGroup("");
                setSource("");
                setPage(0);
              }}
            >{gt`Browse all skills`}</Button>
          </Empty>
        )}
      </div>
    </>
  );
}
