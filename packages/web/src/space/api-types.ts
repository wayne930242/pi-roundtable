import type { BuildSource, PlanState } from "./builder-types.ts";
import type { Id, Literal, QueryAnswer, QueryRow, SpaceDef } from "./types.ts";

export * from "./builder-types.ts";

/**
 * What the page asks of `<mount>/api/spaces` and what it gets. Every time is ISO; `when` is the
 * same time in words, in the host's zone.
 *
 * | Asked | Answered |
 * |---|---|
 * | `GET spaces`, `GET spaces?archived=1` | `SpacesView` |
 * | `GET spaces/:id` | `SpaceView` |
 * | `GET spaces/:id/data` | `SpaceData`, every query of the live definition |
 * | `GET spaces/:id/data?q=a,b` | `SpaceData`, those queries alone |
 * | `GET spaces/:id/data?q=a&days=30` | the one query over a day count that a Chart's `ranges` offers |
 * | `POST spaces/:id/records` `RecordAdd` | `RecordSaved` |
 * | `PATCH spaces/:id/records/:record` `RecordChange` | `RecordSaved`, or `RecordStale` |
 * | `DELETE spaces/:id/records/:record` `RecordTouch` | `RecordSaved`, or `RecordStale` |
 * | `POST spaces/:id/records/:record/restore` `RecordTouch` | `RecordSaved`, or `RecordStale` |
 * | `POST spaces/:id/press` `SpacePress` | `SpacePressed` |
 *
 * A Space that is not there and one that is not for this person answer the same 404, `{ error }`.
 * Any other refusal is a `SpaceRefusal`; `error` is English, so the page words it by `code`.
 *
 * The Builder, for owners alone (a refusal is a `BuilderRefusal`):
 *
 * | Asked | Answered |
 * |---|---|
 * | `GET spaces/talk`, `GET spaces/talk?space=:id`, `GET spaces/talk?draft=:id`, each with `before=:turn` | `TalkView`; a discarded draft answers its owner with 404 and `discarded: true` |
 * | `POST spaces/talk` `TalkAsk` | `TalkAsked`; also how to change a drawing or try another way |
 * | `POST spaces/talk/discard` `{ draft, last, state?, mark? }` | `{}`; put away an idle draft at its last turn, with `PlanSeen` for a plan, just the id for a question |
 * | `GET spaces/plans/:plan` | `TalkTurn`: a plan that was thinking may have become a `say` |
 * | `POST spaces/plans/:plan/build` `PlanPress` | `PlanTurn`: build it, try again, build it after all |
 * | `POST spaces/plans/:plan/stop` `PlanPress` | `PlanTurn` |
 * | `GET spaces/:id/versions` | `VersionsView` |
 * | `POST spaces/:id/versions/:n/use` `VersionUse` | `VersionUsed`: go back, and take that back |
 */

/** Offer alongside app v1 to receive `SpacesFrame`. */
export const SPACE_PROTOCOL = "roundtable.space.v1";

/** The page reads each of these Spaces again: its view, its data, or that it is gone. */
export interface SpacesFrame {
	type: "spaces";
	/** Empty when only a talk changed. */
	ids: string[];
	/** A Space id, `new` for the owner's new Space, or `new:<id>` for a knight's draft. */
	talk?: string[];
}

export const CLOTHS = ["pine", "wine", "ink", "bark"] as const;
export type Cloth = (typeof CLOTHS)[number];

export interface SpaceCard {
	/** Only on the owner's shelf: who asked for the live version, and whether a drawing waits. */
	from?: BuildSource;
	waiting?: true;
	id: string;
	name: string;
	cloth: Cloth;
	/** Whose it is, by name; null when it is your own. */
	by: string | null;
	/** Who else sees it, by name. */
	people: string[];
	archivedAt: string | null;
	/** On the guest shelf, only what the shared page shows. Null for other readers or on a failed read. */
	cover: SpaceCover | null;
}
/** What the cover is drawn from: the Space's own first page. */
export interface SpaceCover {
	/** The leading number of its first `Numbers`. */
	lead: Pick<QueryAnswer, "name" | "unit" | "text" | "when"> | null;
	/** The newest numbers of its first `Chart`, at most 7, the oldest first. */
	bars: number[];
	/** Its first `List`: the first 4 rows, ticked or not, and how many of all its rows are not. */
	list: { ticks: boolean[]; left: number; total?: number } | null;
}
export interface SpaceDraft {
	id: string;
	/** The first knight's request, even after someone answers a question. */
	topic: string;
	question?: string;
	title?: string;
	from: BuildSource;
	state: PlanState | "say";
}
export interface SpacesView {
	/** Only on the owner's active shelf, newest first. */
	drafts?: SpaceDraft[];
	/** The one changed last comes first. */
	spaces: SpaceCard[];
	/** How many are archived, whichever were asked for. */
	archived: number;
}

export interface SpaceView {
	id: string;
	name: string;
	cloth: Cloth;
	/** Null when it is your own, which is what `/me/owner` says on the page. */
	by: string | null;
	people: string[];
	archivedAt: string | null;
	/** Which version `def` is. A press sends it back; any other write is checked against the live one. */
	version: number;
	/** `def` is an earlier version, since the newest one no longer opens on this host. */
	older?: true;
	/**
	 * Goes up with every change of the Space or its records; an answer with a lower one is old. It
	 * stays 0 for someone it is shared with. His pages are told to read again whenever something of
	 * the Space changes, also what he does not see; what that was he is not told.
	 */
	rev: number;
	def: SpaceDef;
	/** What `Schedule` parts name, by the id they name it with; null for one that is gone. */
	schedules: Record<string, SpaceSchedule | null>;
	/** The names of the knights that `Button` parts start a task with; null for one that is gone. */
	knights: Record<string, string | null>;
	/** The last task each `Button` started, by the id of its element; an element that started none is not in it. */
	runs?: Record<Id, SpaceRun>;
}
/** A task that a button started, as it is now. */
export interface SpaceRun {
	/** The page shows it at `tasks/task:<task>`. */
	task: string;
	/**
	 * - `starting`: it is made, and its knight is being called, which takes two minutes at most
	 *   unless this very host still waits for it.
	 * - `checking`: the coordinator looks over the task first; no knight is called.
	 * - `running`: the knight is at it.
	 * - `waiting`: the knight waits for the owner, for an answer or an approval, or the coordinator
	 *   looked over the task and the owner has to decide it on the task's page.
	 * - `stopped`: it ended without an answer, or its knight never came. Then another press calls it
	 *   for this same task.
	 * - `done`: the knight has answered.
	 * - `unstarted`: its knight was never called. Another press starts this same task.
	 */
	state:
		| "starting"
		| "checking"
		| "running"
		| "waiting"
		| "stopped"
		| "done"
		| "unstarted";
	/** When it was pressed. */
	at: string;
	when: string;
	/** What the knight last reported on it, at most 600 characters. */
	progress?: string;
}
export interface SpaceSchedule {
	title: string;
	/** Null while it is paused. */
	nextRun: string | null;
	paused?: true;
	lastRun?: string;
	/** What the host keeps of how the last run ended. */
	lastStatus?: string;
	/**
	 * The run last asked for here: it waits for the scheduler, goes on, or did not start after all.
	 * Absent once it ended, which `lastRun` and `lastStatus` tell.
	 */
	asked?: "waiting" | "running" | "dropped";
}

export interface SpaceData {
	/** As in `SpaceView`: read the Space again when `version` is not the one on the page. */
	version: number;
	rev: number;
	answers: Record<Id, QueryAnswer>;
	/** Queries that could not be read this time; the others stand. */
	failed: Id[];
	/** The host's own copies that the Space reads. */
	sources: Record<Id, SourceCopy>;
}
export interface SourceCopy {
	name: string;
	/** Last successful refresh of the newest days, not a batch of older days. */
	at: string | null;
	when: string;
	/** It is being asked now. A `spaces` frame tells when that is over. */
	busy?: true;
	/** Older days of a range the page reads are still missing. */
	filling?: true;
	/** Some days could not be read even on their own. */
	incomplete?: true;
	/** It gave no answer the last time, so the numbers are still those of `at`. */
	failed?: true;
}

/**
 * Made by the page when the finger lifts, and sent again with the very same body when no answer
 * came: a request is done once, and answers the same each time. A new act takes a new id.
 */
export interface OnceInput {
	/** A version 4 UUID. */
	requestId: string;
}
export interface RecordAdd extends OnceInput {
	kind: Id;
	/** When it happened; now unless given. */
	at?: string;
	/** An empty text is the same as none. */
	vals: Record<Id, Literal>;
}
export interface RecordTouch extends OnceInput {
	/** The version of the record that the person saw. */
	version: number;
}
/** Only what is named changes; null empties an optional field. */
export interface RecordChange extends RecordTouch {
	at?: string;
	vals?: Record<Id, Literal | null>;
}

/**
 * A press names its element and nothing of what it does: that the server reads from the live
 * definition. Anything else in the body is ignored.
 */
export interface SpacePress extends OnceInput {
	/** The `version` of the `SpaceView` it was pressed on. */
	version: number;
	el: Id;
	/** For a `Schedule`, and for nothing else. */
	act?: ScheduleAct;
}
export type ScheduleAct = "pause" | "resume" | "run";
/** It was done, or is under way: `SpaceView` and `SpaceData` tell how it goes. */
export interface SpacePressed {
	/** The task a button started. */
	task?: string;
}

/** A record on its own: `value` is the first number of its kind. */
export interface SpaceRecord extends QueryRow {
	kind: Id;
	version: number;
	/** It is removed, and can be put back. */
	gone?: true;
}
export interface RecordSaved {
	record: SpaceRecord;
	rev: number;
}
/** 409: the record is another by now, and nothing was changed. */
export interface RecordStale extends SpaceRefusal {
	code: "stale";
	current: SpaceRecord;
}

export interface SpaceRefusal {
	error: string;
	code: SpaceRefusalCode;
	/** With `values`: what is wrong with which field. */
	fields?: Record<Id, ValueFault>;
}
export type SpaceRefusalCode =
	/** 400: the request itself is malformed. */
	| "bad_request"
	/** 400: see `fields`. */
	| "values"
	/** 400: the record as a whole is over the limit. */
	| "too_long"
	/** 409: the Space takes no such kind, field, query or day count now: read it again. */
	| "changed"
	/** 409 */
	| "stale"
	/** 409: this request id has already done something else. */
	| "reused"
	/** 409: the Space holds as many records as it can. */
	| "full"
	/** 409: someone it is shared with has added as many entries as he can today. */
	| "enough"
	/** 409: an archived Space takes no entry and no press. */
	| "archived"
	/** 409, as all below: nothing came of the press, for the knight or the schedule it names is not there. */
	| "gone"
	/** The task of this button, or this schedule, runs at the moment. */
	| "running"
	/** A run of this schedule is asked for already and starts soon. */
	| "asked"
	/** The schedule is paused, so it does not run now. */
	| "paused"
	/** The schedule runs a single time, at its own time. */
	| "once"
	/** The task the schedule belongs to is over. */
	| "closed"
	/** The time of the schedule has passed, so it needs a new one before it can go on. */
	| "passed"
	/** This host's schedules cannot be paused. */
	| "no_pause"
	/** 500 */
	| "unavailable";
export type ValueFault =
	| "missing"
	| "wrong_type"
	| "too_small"
	| "too_large"
	| "off_step"
	| "no_choice"
	| "bad_text";
