import type { CommunityVoice } from "@t3tools/contracts/vibebossCommunity";
import type { MarketSkill } from "@t3tools/contracts/vibebossMarket";
import type { PluginListing } from "@t3tools/contracts/vibebossPlugins";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { use } from "react";
import { cn } from "../../../lib/utils";
import { getSourceControlPresentationForKind } from "../../../sourceControlPresentation";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { usePluginText } from "../plugins/usePlugins";
import { FeedbackContext } from "./feedback";
import css from "./Community.module.css";

const GitHubIcon = getSourceControlPresentationForKind("github").Icon;

/** Same rounding as GitHub: 987, 21.1k, 214k. */
function compactStars(stars: number): string {
  return stars
    .toLocaleString("en-US", {
      notation: "compact",
      maximumFractionDigits: stars < 100_000 ? 1 : 0,
    })
    .toLowerCase();
}

/** GitHub's own star-fill icon, as shown on a starred repository. */
function GitHubStar() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z" />
    </svg>
  );
}

export function SkillRepository({
  skill,
  link = false,
}: {
  skill: Pick<MarketSkill, "label" | "source">;
  link?: boolean;
}) {
  const gt = useGT();
  const { highlights } = use(FeedbackContext);
  const repo = skill.source
    .replace(/^https:\/\/github\.com\//u, "")
    .split("/", 2)
    .join("/");
  const stars =
    skill.label === "official" ? undefined : highlights?.repos[repo.toLowerCase()]?.stars;
  if (stars === undefined) {
    return link ? (
      <a
        className={css.jump}
        href={skill.source.startsWith("https://") ? skill.source : undefined}
        target="_blank"
        rel="noopener noreferrer"
      >
        {repo}
      </a>
    ) : null;
  }
  const count = stars.toLocaleString("en-US");
  const title = gt`${{ repo }} · ${{ count }} GitHub stars`;
  const badge = (
    <SharedTooltipTrigger
      render={<span className={css.repoCount} aria-label={title} />}
      label={title}
    >
      <GitHubIcon />
      <b>{compactStars(stars)}</b>
      <GitHubStar />
    </SharedTooltipTrigger>
  );
  return link ? (
    <a
      className={css.repoLink}
      href={"https://github.com/" + repo}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={title}
    >
      <span>{repo}</span>
      {badge}
    </a>
  ) : (
    badge
  );
}

function Wheat() {
  return (
    <svg viewBox="0 0 18 24" aria-hidden="true">
      <path
        d="M16.4 22.8C7 19.9 2.4 11.7 7 5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
      />
      <path
        d="M6.4 6.2C6.2 3.4 8.2 1 11.7.5c-.6 2.9-2 4.8-5.3 5.7ZM4.8 9.1C2.6 7.6 2.5 4.7 3.1 2.6c2 1.6 2.9 3.9 1.7 6.5ZM5.6 10.1c.7-2.7 3.1-4.2 6-4.5-.9 2.6-3.1 4-6 4.5ZM4.9 13.5C2.2 12.8.7 10.4.4 7.6c2.6.9 4.2 2.7 4.5 5.9ZM5.8 14.1c.2-2.7 2.1-4.7 4.9-5.5-.2 2.9-2.2 4.8-4.9 5.5ZM7.4 17.7C4 17.7 1.9 16 1 13.6c2.8.3 5.3 1.6 6.4 4.1ZM8.2 17.4c-.7-2.6.6-5 3.1-6.6.7 2.8-.6 5.1-3.1 6.6ZM11.3 20.9c-2.8 1.1-5.7.1-7.7-2.3 3-.6 5.7.1 7.7 2.3ZM11.7 20.1c-1.5-2.1-.9-5 1-7.1 1.6 2.7.7 5.6-1 7.1Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

export function Recommendation({ item, label }: { item: string; label: PluginListing["label"] }) {
  const text = usePluginText();
  const reason = use(FeedbackContext).highlights?.items[item]?.reason;
  if (!reason || (label !== "official" && label !== "verified")) return null;
  return (
    <section className={cn(css.detailSection, css.reason)}>
      <h3>
        <Wheat />
        <T>Why we recommend it</T>
        <Wheat />
      </h3>
      <p>{text(reason)}</p>
    </section>
  );
}

export function Voices({ voices }: { voices: readonly CommunityVoice[] }) {
  const gt = useGT();
  const text = usePluginText();
  return (
    <section className={css.readings}>
      <h3>
        <T>What people are saying</T>
      </h3>
      {voices.slice(0, 5).map(({ source, date, url, text: quote }) => (
        <article key={url}>
          <div className={css.origin}>
            <b>{source}</b>
            <time dateTime={date}>{date}</time>
          </div>
          <p>{text(quote)}</p>
          <a
            className={css.jump}
            aria-label={gt`View original post on ${{ source }}, ${{ date }}`}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <T>Original post</T>
            <ExternalLinkIcon />
          </a>
        </article>
      ))}
    </section>
  );
}
