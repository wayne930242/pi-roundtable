import type { OnceInput } from "./api-types.ts";
import type { Id } from "./types.ts";

/** What the page asks of the Builder and what it gets: `api-types.ts` has the table of its routes. */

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
/** The knight that asked, by stable agent name and display name at the time. */
export interface BuildSource {
	agent: string;
	name: string;
}
export interface MeTurn extends TurnHead {
	from?: BuildSource;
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
export const PLAN_STATES = [
	"thinking",
	"open",
	"building",
	"live",
	"failed",
	"stopped",
	"replaced",
] as const;
export type PlanState = (typeof PLAN_STATES)[number];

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
	/** Checked, but the owner needs to see the new readers or readings first. */
	| "changed"
	/** No drawing came of it, or no code for a part of it. Trying again seldom helps: other words do. */
	| "no_idea"
	/** The model gave no answer, or not in time. */
	| "no_answer"
	/** The host does not have the model it is set to. */
	| "no_model"
	/** It was cut off twice, as when the host starts again. */
	| "cut"
	/** The whole build took too long. */
	| "too_slow"
	/** Half an hour elapsed including waits for the checker. */
	| "queue_timeout"
	/** Another version went live since it was drawn, so it can only be asked for anew. */
	| "moved"
	/** The Space was archived meanwhile. */
	| "archived"
	/** The login that pressed has ended, or its person is no owner now. */
	| "signed_out"
	/** The knight who asked is no longer active. */
	| "knight_off"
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
	/** Why a knight's drawing needs the owner's press. */
	waiting?: "readers" | "button";
	/** What `POST plans/:plan/…` it takes now; none is left out. */
	may?: "build" | "stop";
	/** Opaque: which drawing and what was disclosed. Absent without a drawing. */
	mark?: string;
	/** One sentence: what will be true. Absent as long as there is no drawing, and when none came. */
	will?: string;
	/** Of the page that changes most. Absent with `will`, and once it is `replaced`. */
	drawing?: PlanDrawing;
	/**
	 * Custom parts: what a model wrote, in a box of its own. `drawn`: the drawing has one, dashed, for
	 * it only shows roughly what will be in it. `parts`: the names of those that are new or change with
	 * this plan, which do not show on an iPhone. Absent where there is neither.
	 */
	custom?: { drawn: boolean; parts: string[] };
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
		 * Of a live page that is not drawn it tells everything that differs, and of a new one what it
		 * can start and what its forms record; such a sentence begins with the name of its page.
		 * Sentences in the host's language, written by the server, the most telling first. One that
		 * holds what a button sends can be as long as that is.
		 */
		here: string[];
		/** The first lines name new shared readings and must stay in full view. */
		disclosures?: number;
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
	undoMark?: string;
	/** Additional shared readings if he undoes this build. */
	undoDisclosure?: string[];
	space: string;
	version: number;
	/** The version that was live before, for going back; null for a new Space. */
	before: number | null;
	/** The page to look at, and what is new or changed on it. */
	page: Id;
	fresh: Id[];
}

/**
 * What of a plan stood on the page he pressed or spoke at, taken from the `PlanTurn` it showed. If
 * the plan is at another state by then, or has another drawing, nothing is done: `changed`.
 */
export interface PlanSeen {
	state: PlanState;
	mark?: string;
}
export interface PlanPress extends OnceInput, PlanSeen {}

export interface TalkView {
	/** A knight's new Space has a talk of its own until it is made. */
	draft?: string;
	/** Null for the Space not made yet. */
	space: string | null;
	/** The oldest first, at most the newest 40 before the turn asked for. */
	turns: TalkTurn[];
	/** There are older ones: ask with `before` and the id of the first. */
	earlier: boolean;
	/** A plan is `thinking` or `building`: words sent now are refused as `busy`. */
	busy: boolean;
	/** The last plan of the talk, also when it is not among `turns`. Absent without one. */
	last?: PlanSeen & { plan: string };
}
export interface TalkAsk extends OnceInput {
	/** Instead of `space`, to answer in a knight's draft. */
	draft?: string;
	/** Which Space it is about; without it, one not made yet. */
	space?: string;
	/** His words, at most `LIMITS.talk` characters. With a drawing still open they are about that. */
	text: string;
	/** The last plan of the talk as he saw it, or as `last` told of it; left out where there was none. */
	saw?: PlanSeen & { plan: string };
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
	from?: BuildSource;
	/** Echo this opaque mark when returning to this version. */
	mark?: string;
	/** Additional shared readings if he returns to this version. */
	disclosure?: string[];
	n: number;
	/** What it brought, such as "Has a page for blood pressure now". */
	say: string;
	at: string;
	when: string;
	/** This host cannot open it any more, so it cannot be used. */
	shut?: true;
}
export interface VersionUse extends OnceInput {
	mark?: string;
	/** The version that was live on the page. */
	from: number;
}
/**
 * The name and the cover the Space had with that version come back with it. A name he gave the
 * Space by hand stays with every version that was there by then. Read the Space again for both.
 */
export interface VersionUsed {
	undoMark?: string;
	/** Additional shared readings if he takes the return back. */
	undoDisclosure?: string[];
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
	/** 409: the plan is not what he saw, or takes no such press now, or another version is live: read it again. */
	| "changed"
	/** 409: that version does not open on this host. */
	| "shut"
	/** 409: this request id has already done something else. */
	| "reused"
	/** 500 */
	| "unavailable";
