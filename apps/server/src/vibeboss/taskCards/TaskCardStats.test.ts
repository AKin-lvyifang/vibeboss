import { expect, it } from "@effect/vitest";
import { TaskCardStats } from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { layerMemory } from "../../persistence/Sqlite.ts";
import * as Stats from "./TaskCardStats.ts";

const week = { days: 7, utcOffsetMinutes: 480 } as const;
const isStats = Schema.is(TaskCardStats);
const now = "2026-03-08T16:30:00.000Z";
const start = "2026-03-02T16:00:00.000Z";
const earlier = "2026-03-02T15:40:00.000Z";
const midnight = "2026-03-08T16:00:00.000Z";
const millis = (at: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(at));
const minute = (at: string) => millis(at) / 60000;

const setup = Effect.gen(function* () {
  yield* TestClock.setTime(millis(now));
  const sql = yield* SqlClient.SqlClient;
  const stats = yield* Stats.make;
  const thread = (id: string, payload = "{}", deleted: string | null = null) =>
    sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,deleted_at,payload_json)
      VALUES (${id},'project','test','driver','default','default',${earlier},${now},${deleted},${payload})`;
  const message = (
    id: string,
    at: string,
    body = '{"createdBy":"user","creationSource":"web"}',
    owner = "lead",
  ) =>
    sql`INSERT INTO orchestration_v2_projection_messages
      (message_id,thread_id,role,streaming,created_at,updated_at,payload_json)
      VALUES (${id},${owner},'user',0,${at},${at},${body})`;
  return { sql, stats, thread, message };
});

it.effect(
  "shares one snapshot across ranges, isolates viewer offsets and expires after five minutes",
  () =>
    Effect.gen(function* () {
      const { sql, stats, thread, message } = yield* setup;
      const empty = yield* stats(week);
      expect(empty).toEqual({
        days: 7,
        computedAt: now,
        finished: [],
        finishedBefore: 0,
        touches: 0,
        mergedPullRequests: [],
        agentSpans: [],
        messages: [],
        roles: [],
        models: [],
        trail: [],
      });
      yield* thread("lead");
      yield* message("hello", now);
      yield* TestClock.adjust("4 minutes");
      expect(yield* stats(week)).toEqual(empty);
      expect(yield* stats({ ...week, days: 30 })).toEqual({ ...empty, days: 30 });
      expect((yield* stats({ ...week, utcOffsetMinutes: -300 })).trail.at(-1)?.date).toBe(
        "2026-03-08",
      );
      yield* TestClock.adjust("61 seconds");
      expect((yield* stats(week)).messages).toEqual([minute(now)]);
      yield* sql`DELETE FROM orchestration_v2_projection_messages`;
      const next = yield* Stats.make;
      expect((yield* next(week)).messages).toEqual([]);
    }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "clips every run separately, splits days at the viewer's midnight and ignores automated messages",
  () =>
    Effect.gen(function* () {
      const { sql, stats, thread, message } = yield* setup;
      yield* thread("lead");
      yield* thread("child", '{"lineage":{"relationshipToParent":"subagent"}}');
      yield* thread("deleted", "{}", now);
      const run = (
        id: string,
        owner: string,
        ordinal: number,
        at: string,
        end: string | null,
        status: string,
      ) =>
        sql`INSERT INTO orchestration_v2_projection_runs
        (run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
        VALUES (${id},${owner},${ordinal},'driver',${status},${earlier},${end},json_object('startedAt',${at}))`;
      yield* run("cross", "lead", 1, earlier, "2026-03-02T16:10:00.000Z", "completed");
      yield* run("ongoing", "lead", 2, "2026-03-08T15:50:00.000Z", null, "running");
      yield* run("overlap", "child", 1, midnight, "2026-03-08T16:15:00.000Z", "completed");
      yield* run("ignored", "deleted", 1, start, null, "running");
      yield* run("queued", "lead", 3, start, null, "queued");
      yield* message("old", earlier);
      yield* message("mine", start);
      yield* message("today", midnight);
      yield* message("gone", now, undefined, "deleted");
      yield* message("member", now, undefined, "child");
      yield* message("agent", now, '{"createdBy":"agent"}');
      yield* message("auto", now, '{"createdBy":"user","scheduledTaskId":"job"}');
      yield* message("server", now, '{"createdBy":"user","creationSource":"server"}');
      yield* message("guest", now, '{"createdBy":"user","context":{"guest":{}}}');
      const result = yield* stats(week);
      expect(isStats(result)).toBe(true);
      expect(result.messages).toEqual([minute(start), minute(midnight)]);
      expect(result.agentSpans).toEqual([
        [minute(start), minute(start) + 10],
        [minute(midnight) - 10, minute(now)],
        [minute(midnight), minute(midnight) + 15],
      ]);
      expect(result.trail).toHaveLength(8);
      expect(result.trail[0]).toEqual({
        date: "2026-03-02",
        messages: 1,
        assigned: 0,
        agentMinutes: 20,
      });
      expect(result.trail[1]?.agentMinutes).toBe(10);
      expect(result.trail[2]?.agentMinutes).toBe(0);
      expect(result.trail.slice(-2)).toEqual([
        { date: "2026-03-08", messages: 0, assigned: 0, agentMinutes: 10 },
        { date: "2026-03-09", messages: 1, assigned: 0, agentMinutes: 45 },
      ]);
      expect((yield* stats({ ...week, days: 30 })).trail).toEqual(result.trail);
    }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "counts the first finish once across periods and only the owner's actions up to that finish",
  () =>
    Effect.gen(function* () {
      const { sql, stats, thread, message } = yield* setup;
      yield* thread("lead");
      yield* sql`INSERT INTO vibeboss_task_cards(id,number,lead_thread_id,stage,updated_at,revision,body) VALUES
      ('old',1,'lead','done',${now},4,json_object('kind','doc','startedAt',${earlier})),
      ('new',2,'lead','done',${now},7,json_object('kind','bug','startedAt',${start})),
      ('older',3,'lead','done',${now},8,json_object('kind','feature','startedAt',${earlier}))`;
      yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES
      ('older','2026-02-20T08:00:00.000Z','done','done','{}'),
      ('old',${earlier},'done','done','{}'), ('old',${start},'rework','done','{}'), ('old',${now},'done','done','{}'),
      ('new',${earlier},'comment','done','{"by":"user"}'),
      ('new',${start},'dispatch','done','{"by":"user"}'), ('new',${start},'answer','done','{}'),
      ('new',${start},'tell','done','{"by":"agent"}'), ('new',${start},'rework','done','{"by":"server"}'),
      ('new',${start},'forward','done','{"by":"user"}'), ('new',${start},'forward','done','{"by":"agent"}'),
      ('new',${start},'markRead','done','{"by":"user"}'), ('new',${start},'move','failed','{"by":"user"}'),
      ('new',${midnight},'done','done','{}'), ('new',${now},'rework','done','{"by":"user"}'),
      ('new',${now},'done','done','{}')`;
      yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,request_id,state,body) VALUES
        ('new',${start},'answer','rpc','done','{"by":"user"}'),
        ('new',${start},'apply-answer','apply:rpc','done','{"by":"user"}'),
        ('new',${start},'apply-answer','apply:verified','done','{"by":"user"}'),
        ('new',${start},'later','pause','done','{"by":"user"}'),
        ('new',${start},'stop','apply:pause','done','{"by":"user"}'),
        ('new',${start},'resume','resume','done','{"by":"user"}'),
        ('new',${start},'resume','apply:resume','done','{"by":"user"}')`;
      yield* message("before", earlier);
      yield* message("inside", start);
      yield* message("after", now);
      yield* message("forward", start, '{"createdBy":"user","senderThreadId":"another"}');
      const result = yield* stats(week);
      expect(result.finishedBefore).toBe(1);
      expect(result.finished).toHaveLength(7);
      expect(result.finished[0]?.date).toBe("2026-03-03");
      expect(result.finished.at(-1)).toEqual({
        date: "2026-03-09",
        counts: { bug: 1, feature: 0, doc: 0, improve: 0, research: 0 },
      });
      expect(result.touches).toBe(8);
    }).pipe(Effect.provide(layerMemory)),
);

it.effect("keeps a finish older than both weeks out of the empty weekly series", () =>
  Effect.gen(function* () {
    const { sql, stats } = yield* setup;
    yield* sql`INSERT INTO vibeboss_task_cards(id,number,stage,updated_at,revision,body)
        VALUES ('old',1,'done',${earlier},2,'{"kind":"feature"}')`;
    yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body)
        VALUES ('old','2026-02-20T08:00:00.000Z','done','done','{}')`;
    expect(yield* stats(week)).toMatchObject({ finished: [], finishedBefore: 0 });
    const month = yield* stats({ ...week, days: 30 });
    expect(month.finished).toHaveLength(30);
    expect(month.finished.find((d) => d.date === "2026-02-20")?.counts.feature).toBe(1);
  }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "attributes rework only to a member assigned again on that card before the next finish",
  () =>
    Effect.gen(function* () {
      const { sql, stats, thread } = yield* setup;
      yield* thread("lead");
      yield* thread("dev");
      yield* thread("designer");
      yield* sql`INSERT INTO vibeboss_task_cards(id,number,lead_thread_id,stage,updated_at,revision,body)
      VALUES ('card',1,'lead','done',${now},4,json_object('kind','doc','startedAt',${start}))`;
      yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES
      ('card','2026-03-08T15:00:00.000Z','rework','done','{"by":"agent"}'),
      ('card','2026-03-08T16:15:00.000Z','done','done','{}')`;
      const assign = (
        id: string,
        child: string,
        role: string,
        at: string,
      ) => sql`INSERT INTO vibeboss_task_card_threads
      (card_id,task_id,thread_id,role,created_at) VALUES ('card',${id},${child},${role},${at})`;
      yield* assign("lead:card", "lead", "lead", start);
      yield* assign("a", "dev", "backend", start);
      yield* assign("b", "designer", "design", start);
      yield* assign("c", "dev", "backend", midnight);
      yield* assign("d", "dev", "backend", "2026-03-08T16:03:00.000Z");
      yield* assign("e", "designer", "design", now);
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,parent_node_id,provider,driver,child_thread_id,origin,status,started_at,updated_at,payload_json)
      SELECT task_id,'lead','node','driver','driver',thread_id,'app_owned','completed',created_at,${now},
        json_object('title','@'||role||'：任务','model','requested','executedModel','actual') FROM vibeboss_task_card_threads WHERE role!='lead'`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,parent_node_id,provider,driver,child_thread_id,origin,status,started_at,updated_at,payload_json)
      VALUES ('f','lead','node','driver','driver',NULL,'app_owned','completed',${start},${now},
        '{"title":"@qa: verify","model":"check","remoteChild":{"threadId":"remote"}}')`;
      yield* sql`UPDATE vibeboss_task_card_threads SET role='@backend：实现' WHERE task_id='a'`;
      const result = yield* stats(week);
      expect(result.roles).toEqual([
        expect.objectContaining({ name: "backend", assigned: 3, threads: 1, reworked: 1 }),
        expect.objectContaining({ name: "design", assigned: 2, threads: 1, reworked: 0 }),
        expect.objectContaining({ name: "qa", assigned: 1, threads: 1, reworked: 0 }),
      ]);
      expect(result.models[0]).toEqual({
        driver: "driver",
        name: "actual",
        assigned: 5,
        threads: 2,
        reworked: 1,
      });
      expect(result.trail.at(-1)?.assigned).toBe(3);
    }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "keeps assignments from before the selected range on the calendar even when only the card remains",
  () =>
    Effect.gen(function* () {
      const { sql, stats, thread, message } = yield* setup;
      yield* thread("lead");
      yield* sql`INSERT INTO vibeboss_task_cards(id,number,lead_thread_id,stage,updated_at,revision,body)
        VALUES ('card',1,'lead','done',${now},5,json_object('kind','doc','startedAt',${earlier},'roles',
        json('[{"taskId":"old","name":"writer","model":"small","driver":"driver"}]')))`;
      yield* sql`INSERT INTO vibeboss_task_card_threads(card_id,task_id,thread_id,role,created_at)
        VALUES ('card','old','child','writer',${earlier})`;
      yield* sql`INSERT INTO vibeboss_task_card_log(card_id,at,kind,state,body) VALUES
        ('card',${start},'start','done','{"by":"user"}'),
        ('card',${midnight},'done','done','{}')`;
      yield* message("before-resume", earlier);
      const seven = yield* stats(week);
      const thirty = yield* stats({ ...week, days: 30 });
      expect(seven.trail).toEqual(thirty.trail);
      expect(seven.trail[0]?.assigned).toBe(1);
      expect(seven.roles).toEqual([]);
      expect(thirty.models[0]?.name).toBe("small");
      expect(seven.touches).toBe(2);
    }).pipe(Effect.provide(layerMemory)),
);

it.effect(
  "identifies local authors per host even from earlier PRs and deduplicates linked merges",
  () =>
    Effect.gen(function* () {
      const { stats, thread } = yield* setup;
      const link = (
        number: number,
        author: string,
        mergedAt: string | null,
        source = "manual",
        host = "example.org",
      ) => ({
        host,
        repository: "Team/App",
        number,
        source,
        snapshot: { author: { login: author }, state: mergedAt ? "merged" : "open", mergedAt },
      });
      yield* thread(
        "created",
        JSON.stringify({ pullRequests: [link(1, "Me", earlier, "created")] }),
      );
      yield* thread(
        "linked",
        JSON.stringify({
          pullRequests: [
            link(2, "me", start),
            link(3, "other", start),
            link(4, "me", start, "manual", "elsewhere.org"),
            link(5, "me", null),
            link(6, "me", start, "stack-dismissed"),
            link(7, "me", start),
          ],
        }),
      );
      yield* thread("copy", JSON.stringify({ pullRequests: [link(2, "Me", start)] }));
      const result = yield* stats(week);
      expect(result.mergedPullRequests).toEqual([
        "example.org/team/app#2",
        "example.org/team/app#7",
      ]);
    }).pipe(Effect.provide(layerMemory)),
);
