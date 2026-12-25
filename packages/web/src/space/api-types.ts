import type { Id, Literal, QueryAnswer, QueryRow, SpaceDef } from "./types.ts";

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
 * | `GET spaces/talk`, `GET spaces/talk?space=:id`, either with `before=:turn` | `TalkView` |
 * | `POST spaces/talk` `TalkAsk` | `TalkAsked`; also how to change a drawing or try another way |
 * | `GET spaces/plans/:plan` | `TalkTurn`: a plan that was thinking may have become a `say` |
 * | `POST spaces/plans/:plan/build` `OnceInput` | `PlanTurn`: build it, try again, build it after all |
 * | `POST spaces/plans/:plan/stop` `OnceInput` | `PlanTurn` |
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
	/** The talks to read again, by their Space; `new` is the one about a Space not made yet. */
	talk?: string[];
}

export const CLOTHS = ["pine", "wine", "ink", "bark"] as const;
export type Cloth = (typeof CLOTHS)[number];

export interface SpaceCard {
	id: string;
	name: string;
	cloth: Cloth;
	/** Whose it is, by name; null when it is your own. */
	by: string | null;
	/** Who else sees it, by name. */
	people: string[];
	archivedAt: string | null;
	/** Null for a Space of someone else, and when its records cannot be read. */
	cover: SpaceCover | null;
}
/** What the cover is drawn from: the Space's own first page. */
export interface SpaceCover {
	/** The leading number of its first `Numbers`. */
	lead: Pick<QueryAnswer, "name" | "unit" | "text" | "when"> | null;
	/** The newest numbers of its first `Chart`, at most 7, the oldest first. */
	bars: number[];
	/** Its first `List`: the first 4 rows, ticked or not, and how many of all its rows are not. */
	list: { ticks: boolean[]; left: number } | null;
}
export interface SpacesView {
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
	 * - `running`: the knight is at it.
	 * - `waiting`: the knight waits for the owner, for an answer or an approval.
	 * - `stopped`: it ended without an answer, or its knight never came. Then another press calls it
	 *   for this same task.
	 * - `done`: the knight has answered.
	 * - `unstarted`: its knight was never called. Another press starts this same task.
	 */
	state: "starting" | "running" | "waiting" | "stopped" | "done" | "unstarted";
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
	/** When the source last answered; null before the first time. */
	at: string | null;
	when: string;
	/** It is being asked now. A `spaces` frame tells when that is over. */
	busy?: true;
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

/**
 * What an owner says to the Builder and what comes of it, a row each. There is one talk for each
 * Space, and one about the Space not made yet; its rows move to that Space when it is made.
 *
 * A request makes a `me` and a `plan` that is `thinking`. That plan opens, fails, or becomes a
 * `say` under the same id, when the Builder has a question. While a plan of a talk is `thinking`
 * or `building`, the talk takes no other request (`busy`).
 */
export type TalkTurn = MeTurn | SayTurn | PlanTurn;
interface TurnHead {
	id: string;
	at: string;
	when: string;
}
export interface MeTurn extends TurnHead {
	kind: "me";
	text: string;
}
export interface SayTurn extends TurnHead {
	kind: "say";
	text: string;
}

/**
 * | From | To | By |
 * |---|---|---|
 * | `thinking` | `open`, `failed`, or a `say` | itself |
 * | `open` | `building` | build |
 * | `building` | `live`, `failed` | itself |
 * | `building` | `stopped` | stop |
 * | `failed` | `thinking` when it has no drawing; else as `stopped` | build: try again |
 * | `stopped` | `building`, or `replaced` when another version is live by now | build |
 * | `open`, `failed`, `stopped` | `replaced` | another plan of the talk that opened or went live |
 */
export type PlanState =
	| "thinking"
	| "open"
	| "building"
	| "live"
	| "failed"
	| "stopped"
	| "replaced";

/** The steps of a build, in order. A build lists those it takes: `steps` of its plan. */
export const BUILD_STEPS = ["write", "join", "try", "swap"] as const;
/**
 * - `write`: the code of a custom part is written. Only with one.
 * - `join`: everything it names is looked up again and every query is run.
 * - `try`: every control is pressed in an isolated browser. Only where the host has one.
 * - `swap`: the new version goes live. It cannot be stopped any more.
 */
export type BuildStep = (typeof BUILD_STEPS)[number];

/** Why a plan `failed`, or was `replaced` without another one (`moved`). Nothing was changed by it. */
export type PlanFault =
	/** No drawing came of it. Trying again seldom helps: other words do. */
	| "no_idea"
	/** The model gave no answer, or not in time. */
	| "no_answer"
	/** The host does not have the model it is set to. */
	| "no_model"
	/** It was cut off twice, as when the host starts again. */
	| "cut"
	/** The whole build took too long. */
	| "too_slow"
	/** Another version went live since it was drawn, so it can only be asked for anew. */
	| "moved"
	/** The Space was archived meanwhile. */
	| "archived"
	/** The login that pressed has ended, or its person is no owner now. */
	| "signed_out"
	/** Something it names is gone since it was drawn. */
	| "knight_gone"
	| "schedule_gone"
	| "source_gone"
	/** It does not pass this host's checks any more. */
	| "unfit"
	/** A press did not do what it should, also after repairs. Only with `try`. */
	| "not_working"
	/** The isolated browser cannot be reached. Only with `try`. */
	| "no_tester"
	/** The owner has as many Spaces as he can. */
	| "too_many"
	/** The host itself failed. */
	| "unavailable";

export interface PlanTurn extends TurnHead {
	kind: "plan";
	state: PlanState;
	/** What `POST plans/:plan/…` it takes now; none is left out. */
	may?: "build" | "stop";
	/** One sentence: what will be true. Absent as long as there is no drawing, and when none came. */
	will?: string;
	/** Of the page that changes most. Absent with `will`, and once it is `replaced`. */
	drawing?: PlanDrawing;
	/** What it did, as the list of versions says it. */
	did?: string;
	/** Pages that are there now and would be gone, by name. Their records stay. */
	drops: string[];
	/**
	 * What else is built with the press, to be told before it, by name. The server compares the two
	 * definitions place by place, so whatever differs is told; the model has no say in it. All are
	 * empty for a plan without a drawing.
	 */
	also: {
		/** Live pages besides the one drawn that would look or act differently, also when only what they read changes. By the names they have now. */
		pages: string[];
		/** New pages besides the one drawn: for a new Space every other page. */
		added: string[];
		/** Live kinds that change, by the names they have now. */
		kinds: string[];
		/**
		 * What neither the drawing nor a name above tells: a part that goes or comes and goes, what a
		 * press sends or starts, another name, cover or order, what is further down than the drawing.
		 * Sentences in the host's language, written by the server, the most telling first.
		 */
		here: string[];
	};
	/** Who else sees the page of the drawing, by name, and whether they can add an entry on it. */
	seenBy: { people: string[]; entry: boolean };
	/** Empty until it is built the first time. */
	steps: BuildStep[];
	/** The one at work; for `failed` and `stopped` the one it ended at. */
	step: BuildStep | null;
	why: PlanFault | null;
	/** What it made, once it is `live`. */
	live?: PlanLive;
}
export interface PlanDrawing {
	/** A whole SVG document, to be shown as an image from a `data:` address and never as markup. */
	svg: string;
	/** Its own size; it is drawn to be read at 340 wide. */
	width: number;
	height: number;
	/** The Space and the page it shows, by name, and the parts from top to bottom: its description. */
	space: string;
	page: string;
	parts: string[];
}
export interface PlanLive {
	space: string;
	version: number;
	/** The version that was live before, for going back; null for a new Space. */
	before: number | null;
	/** The page to look at, and what is new or changed on it. */
	page: Id;
	fresh: Id[];
}

export interface TalkView {
	/** Null for the Space not made yet. */
	space: string | null;
	/** The oldest first, at most the newest 40 before the turn asked for. */
	turns: TalkTurn[];
	/** There are older ones: ask with `before` and the id of the first. */
	earlier: boolean;
	/** A plan is `thinking` or `building`: words sent now are refused as `busy`. */
	busy: boolean;
}
export interface TalkAsk extends OnceInput {
	/** Which Space it is about; without it, one not made yet. */
	space?: string;
	/** His words, at most `LIMITS.talk` characters. With a drawing still open they are about that. */
	text: string;
}
/** Asked again with the same id, it answers with the same rows as they are by then. */
export interface TalkAsked {
	me: MeTurn;
	/** The `plan`, or the `say` it became. */
	turn: TalkTurn;
}

export interface VersionsView {
	/** The live one. */
	version: number;
	/** The newest first. */
	versions: SpaceVersion[];
}
export interface SpaceVersion {
	n: number;
	/** What it brought, such as "Has a page for blood pressure now". */
	say: string;
	at: string;
	when: string;
	/** This host cannot open it any more, so it cannot be used. */
	shut?: true;
}
export interface VersionUse extends OnceInput {
	/** The version that was live on the page. */
	from: number;
}
/**
 * The name and the cover the Space had with that version come back with it. A name he gave the
 * Space by hand stays with every version that was there by then. Read the Space again for both.
 */
export interface VersionUsed {
	version: number;
	/** The one live before: use it to take this back. */
	before: number;
	rev: number;
}

export interface BuilderRefusal {
	error: string;
	code: BuilderRefusalCode;
}
export type BuilderRefusalCode =
	/** 400: the request itself is malformed. */
	| "bad_request"
	/** 400: the words are over the limit. */
	| "too_long"
	/** 409: it is still at work; the words stay with the page. */
	| "busy"
	/** 429: as many requests as an owner has in an hour. */
	| "too_often"
	/** 409: the owner has as many Spaces as he can. */
	| "too_many"
	/** 409: an archived Space is not changed. */
	| "archived"
	/** 409: the plan takes no such press now, or another version is live: read it again. */
	| "changed"
	/** 409: that version does not open on this host. */
	| "shut"
	/** 409: this request id has already done something else. */
	| "reused"
	/** 500 */
	| "unavailable";
