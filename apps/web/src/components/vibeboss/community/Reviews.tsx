import type {
  CommunityCommand,
  CommunityReply,
  CommunityReview,
  CommunityReviews,
} from "@t3tools/contracts/vibebossCommunity";
import { useGT } from "gt-react";
import { StarIcon } from "lucide-react";
import { use, useEffect, useRef, useState } from "react";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { FeedbackContext } from "./feedback";
import { Voices } from "./Highlights";
import { MarketDialog, Warning } from "./SkillDialog";
import { Metrics } from "./Catalog";
import css from "./Community.module.css";

type Mine = Extract<CommunityReply, { type: "mine" }>;
type Form =
  | { type: "review"; revision: number }
  | { type: "remove"; revision: number }
  | { type: "item"; digest: string }
  | { type: "report"; row: CommunityReview };
type Category = Extract<CommunityCommand, { type: "report" }>["category"];
const stars = [1, 2, 3, 4, 5] as const;
type Rating = (typeof stars)[number];

function Editor({
  form,
  initial,
  name,
  close,
  post,
}: {
  form: Form;
  initial: CommunityReview | null;
  name: string;
  close: () => void;
  post: (values: { stars: Rating; category: Category; text: string }) => Promise<CommunityReply>;
}) {
  const gt = useGT();
  const review = form.type === "review";
  const remove = form.type === "remove";
  const [rating, setRating] = useState<Rating | null>(initial?.stars ?? null);
  const [value, setValue] = useState(initial?.text ?? "");
  const [category, setCategory] = useState<Category>("other");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const limit = review ? 300 : 500;
  const text = value.trim();
  const submit = async () => {
    if (busy || (!remove && (!text || Array.from(text).length > limit)) || (review && !rating))
      return;
    setBusy(true);
    const submitForm = async () => {
      const reply = await post({ stars: rating ?? 1, category, text });
      if (reply.type !== "error") return;
      const messages = {
        offline: gt`Unable to connect to the community right now.`,
        login: gt`Sign in to VibeBoss and try again.`,
        conflict: gt`The content changed. Reopen it before submitting.`,
        invalid: gt`Check your input and try again.`,
        forbidden: gt`This connection does not have permission to perform this action.`,
        not_found: gt`This content is no longer available.`,
        rate_limit: gt`Too many requests. Try again later.`,
      };
      setError(messages[reply.reason]);
    };
    return submitForm()
      .catch(() => {
        setError(gt`Unable to connect to the community right now.`);
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const title = review
    ? gt`Review ${{ name }}`
    : remove
      ? gt`Delete review`
      : form.type === "item"
        ? gt`Report item`
        : gt`Report review`;
  return (
    <MarketDialog
      title={title}
      small
      close={close}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={close}>{gt`Cancel`}</Button>
          <Button
            variant={remove ? "destructive" : "default"}
            disabled={
              busy || (!remove && (!text || Array.from(text).length > limit)) || (review && !rating)
            }
            onClick={() => void submit()}
          >
            {remove
              ? gt`Delete`
              : review
                ? initial
                  ? gt`Save changes`
                  : gt`Publish review`
                : gt`Submit report`}
          </Button>
        </>
      }
    >
      {remove ? (
        <p>{gt`Delete your review of “${{ name }}”?`}</p>
      ) : (
        <>
          {review ? (
            <div className={css.pick}>
              {stars.map((n) => (
                <button
                  key={n}
                  aria-label={gt`${{ n }} stars`}
                  aria-pressed={rating === n}
                  data-lit={n <= (rating ?? 0)}
                  type="button"
                  onClick={() => setRating(n)}
                >
                  <StarIcon size={18} />
                </button>
              ))}
            </div>
          ) : (
            <label className="grid gap-1">
              {gt`Report category`}
              <select
                className={css.select}
                value={category}
                onChange={(e) => setCategory(e.target.value as Category)}
              >
                <option value="security">{gt`Security risk`}</option>
                <option value="spam">{gt`Spam`}</option>
                <option value="abuse">{gt`Abuse`}</option>
                <option value="other">{gt`Other`}</option>
              </select>
            </label>
          )}
          <label className="grid gap-1">
            {review ? gt`Your experience` : gt`Reason for reporting`}
            <Textarea
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={review ? gt`Write your review` : gt`Describe the problem`}
              maxLength={limit}
            />
          </label>
        </>
      )}
      {error ? <Warning>{error}</Warning> : null}
    </MarketDialog>
  );
}

type ReviewsProps = {
  item: string;
  name: string;
  plugin?: boolean;
};

export function Reviews({
  showRatings = true,
  ...props
}: ReviewsProps & { showRatings?: boolean }) {
  const voices = use(FeedbackContext).highlights?.items[props.item]?.voices;
  const hasVoices = !!voices && voices.length >= 3;
  return (
    <>
      {hasVoices ? <Voices voices={voices} /> : null}
      {showRatings ? <UserReviews {...props} hasVoices={hasVoices} /> : null}
    </>
  );
}

function UserReviews({
  item,
  name,
  plugin = false,
  hasVoices,
}: ReviewsProps & { hasVoices: boolean }) {
  const gt = useGT();
  const { read, desktop, stats, update } = use(FeedbackContext);
  const [page, setPage] = useState<CommunityReviews>();
  const [mine, setMine] = useState<Mine | null>();
  const [form, setForm] = useState<Form>();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const stat = stats[item];
  const heading = useRef<HTMLElement>(null);
  const turn = (next: string[]) => {
    heading.current?.scrollIntoView({ block: "start" });
    setHistory(next);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the public page and its desktop account flags until the page changes or closes
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    const { signal } = controller;
    const cursor = history.at(-1);
    const load = async () => {
      setPending(true);
      setFailed(false);
      const result = await read({ item, limit: 20, ...(cursor ? { cursor } : {}) }, signal);
      if (signal.aborted) return;
      setPending(false);
      if (!result) {
        setFailed(true);
        return;
      }
      setPage(result);
      if (!desktop) return;
      setMine(undefined);
      const personal = await desktop({
        type: "mine",
        item,
        reviewIds: result.rows.map((r) => r.id),
      }).catch(() => undefined);
      if (!signal.aborted) setMine(personal?.type === "mine" ? personal : null);
    };
    void load();
    return () => controller.abort();
  }, [read, desktop, item, history]);
  if (!read) return null;
  if (!page && !failed) return null;
  const author = mine?.review;
  const post = async ({
    stars,
    category,
    text,
  }: {
    stars: Rating;
    category: Category;
    text: string;
  }) => {
    if (!desktop || !form) throw Error();
    const command: CommunityCommand =
      form.type === "review"
        ? { type: "review", item, expectedRevision: form.revision, stars, text }
        : form.type === "remove"
          ? { type: "remove", item, expectedRevision: form.revision }
          : form.type === "report"
            ? {
                type: "report",
                targetType: "review",
                item,
                reviewId: form.row.id,
                revision: form.row.rev,
                category,
                reason: text,
              }
            : {
                type: "report",
                targetType: "item",
                item,
                revision: form.digest,
                category,
                reason: text,
              };
    const reply = await desktop(command);
    if (reply.type === "error") return reply;
    setForm(undefined);
    if (reply.type === "report") {
      setNotice(gt`Report submitted for review.`);
      setHistory([...history]);
    } else if (reply.type === "remove" || reply.type === "review") {
      update?.(item, reply);
      setNotice(reply.type === "remove" ? gt`Review deleted.` : gt`Review published.`);
      setHistory([]);
    }
    return reply;
  };
  const write =
    desktop && mine !== undefined ? (
      <div className={css.reviewLinks}>
        <button
          className={css.jump}
          type="button"
          onClick={() => setForm({ type: "review", revision: mine?.revision ?? 0 })}
        >
          {author ? gt`Edit review` : gt`Write review`}
        </button>
        {author && mine ? (
          <button
            className={css.jump}
            type="button"
            onClick={() => setForm({ type: "remove", revision: mine.revision })}
          >{gt`Delete review`}</button>
        ) : null}
        {stat ? (
          mine?.reportedItem ? (
            <small>{gt`Reported`}</small>
          ) : (
            <button
              className={css.jump}
              type="button"
              onClick={() => setForm({ type: "item", digest: stat.digest })}
            >{gt`Report item`}</button>
          )
        ) : null}
      </div>
    ) : null;
  return (
    <section ref={heading} className={css.reviews} data-plugin={plugin}>
      <div className={css.reviewHead}>
        <h3>
          {plugin ? gt`Ratings and reviews` : hasVoices ? gt`VibeBoss user reviews` : gt`Reviews`}
        </h3>
        {plugin ? write : null}
      </div>
      {!plugin ? (
        <div className={css.reviewHead}>
          <Metrics count={stat?.total} score={page?.score} />
          {write}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="text-success-foreground">
          {notice}
        </p>
      ) : null}
      {failed ? (
        <div className={css.reviewHead}>
          <Warning>{gt`Could not load reviews.`}</Warning>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setHistory([...history])}
          >{gt`Retry connection`}</Button>
        </div>
      ) : null}
      {page && !page.count ? <p className="text-muted-foreground">{gt`No reviews yet.`}</p> : null}
      {page && plugin && page.count > 0 && page.score !== null ? (
        <div className={css.score}>
          <div>
            <strong>{page.score.toFixed(1)}</strong>
            <small>{gt`${{ count: page.count }} ratings`}</small>
          </div>
          <div className={css.bars}>
            {[...stars].reverse().map((n) => (
              <div key={n}>
                <span>{gt`${{ n }} stars`}</span>
                <progress max={page.count} value={page.stars[n - 1]} />
                <span>{page.stars[n - 1]}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {page ? (
        <div className={css.comments}>
          {page.rows.map((row) => {
            const own = row.id === author?.id;
            return (
              <article key={row.id}>
                <div className={css.reviewTop}>
                  <b>{own ? gt`Me` : row.alias}</b>
                  <span className={css.rating}>
                    <StarIcon />
                    {row.stars}
                  </span>
                  <time>{new Date(row.updated).toLocaleDateString()}</time>
                </div>
                <p className="whitespace-pre-wrap">{row.text}</p>
                {desktop && mine !== undefined && !own ? (
                  mine?.reportedReviews.includes(row.id) ? (
                    <small>{gt`Reported`}</small>
                  ) : (
                    <button
                      type="button"
                      className={css.jump}
                      onClick={() => setForm({ type: "report", row })}
                    >{gt`Report`}</button>
                  )
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
      {history.length || page?.nextCursor ? (
        <div className={css.pager}>
          <Button
            disabled={!history.length || pending}
            size="sm"
            variant="outline"
            onClick={() => turn(history.slice(0, -1))}
          >{gt`Previous page`}</Button>
          <Button
            disabled={!page?.nextCursor || pending}
            size="sm"
            variant="outline"
            onClick={() => {
              if (page?.nextCursor) turn([...history, page.nextCursor]);
            }}
          >{gt`Next page`}</Button>
        </div>
      ) : null}
      {form ? (
        <Editor
          form={form}
          name={name}
          initial={form.type === "review" && author ? author : null}
          close={() => setForm(undefined)}
          post={post}
        />
      ) : null}
    </section>
  );
}
