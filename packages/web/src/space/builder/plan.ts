import type { ActorFacts } from "pi-roundtable";
import type {
	BuildStep,
	Cloth,
	PlanDrawing,
	PlanFault,
	PlanLive,
	PlanSeen,
	PlanState,
	PlanTurn,
	TalkTurn,
} from "../api-types.ts";
import { whenOf } from "../clock.ts";
import type { Id, SpaceDef } from "../types.ts";
import type { TriedPart } from "./custom-build.ts";
import { addressed, type Disclosure } from "./disclosure.ts";
import type { Grant } from "./knight-way.ts";
import type { Brief } from "./reply.ts";

/** What `web_space_turns` holds of a plan, and what the page gets of it. */

/** Whose rows: every statement about a turn names both. */
export interface Scope {
	team: string;
	owner: string;
}

/** The login that asked or pressed last, as an open socket holds it, to be asked about again. */
export interface HeldLogin {
	actor?: ActorFacts;
	session?: string;
	/** When the login itself ends. */
	until?: string;
}

/** Which run of which host process has the row, and until when unless it says more. */
export interface Lease {
	by: string;
	/** Seconds since 1970 on the clock of the database. */
	until: number;
	/** How often a run of it was cut off. */
	cuts: number;
}

/** A plan that has passed the checks and was drawn: a press builds this and nothing else. */
export interface Planned {
	will: string;
	did: string;
	name: string;
	/** What the Space was called when it was drawn; absent for a new one. */
	was?: string;
	cloth: Cloth;
	def: SpaceDef;
	show: Id;
	fresh: Id[];
	sketched?: NonNullable<PlanTurn["custom"]>;
	/** The custom parts whose code his press has written, by their ids. */
	custom?: Record<Id, Brief>;
	drawing: PlanDrawing;
	/** Of this drawing alone: a press says which one it is about. */
	mark: string;
	drops: string[];
	also: PlanTurn["also"];
	/** Only the changed buttons that would speak for him, in the drawing's words. */
	buttons?: string[];
	/** No names are kept with the plan: its current readers are known at delivery. */
	disclosure?: Disclosure;
	/** Someone it is shared with can add an entry on the page of the drawing. */
	entry: boolean;
	/** The version that was shown when it was drawn. */
	from: number | null;
}
export interface PlanBody {
	discarded?: true;
	asked?: { knight: string; name: string; job: string };
	/** The job's first answer survives a later press on this same row. */
	outcome?: {
		state: PlanState;
		why: PlanFault | null;
		waiting?: PlanTurn["waiting"];
		byOwner?: true;
	};
	grant?: Grant;
	/** Only as long as a run goes on: its end takes both away. */
	login?: HeldLogin;
	run?: Lease;
	/** When it was let think again, in seconds since 1970. */
	again?: number[];
	steps?: BuildStep[];
	/** The mark seen when this build began, across a restart too. */
	pressed?: string;
	/** Only a swap that verified every part can leave this. */
	ready?: { stamp: string; tried: readonly TriedPart[] };
	plan?: Planned;
	live?: PlanLive;
}

export interface TurnRow {
	id: string;
	space: string | null;
	draft: string | null;
	at: Date;
	kind: "me" | "say" | "plan";
	state: PlanState | null;
	/** The live version it was drawn on; null for a new Space. */
	base: number | null;
	step: BuildStep | null;
	why: PlanFault | null;
	/** The live version now; null as long as there is no Space. */
	cur: number | null;
	/** `text` of a `me` or `say`; the rest is of a `plan`. */
	body: { text: string } & PlanBody;
}

/** The steps that a build of this plan takes on a host with an isolated browser, or without one. */
export const stepsOf = (
	{ custom }: Pick<Planned, "custom">,
	checker: boolean,
): BuildStep[] => [
	...(custom && checker ? ["write" as const] : []),
	"join",
	...(checker ? ["try" as const] : []),
	"swap",
];

/** Another version is live than the one it was drawn on, so what it would put live is out of date. */
export const outdated = ({ base, cur }: Pick<TurnRow, "base" | "cur">) =>
	base !== cur;

/** What a page can tell of a plan it saw. A drawing that is replaced is not shown any more. */
export function seenOf({ state, body: { plan } }: TurnRow): PlanSeen {
	if (!state) throw new Error("only a plan is at a state");
	return {
		state,
		...(plan && state !== "replaced" && { mark: plan.mark }),
	};
}
/** Whether a plan still is what stood on the page. */
export function isAs(row: TurnRow, saw: PlanSeen): boolean {
	const { state, mark } = seenOf(row);
	// Asking and stopping care only about the drawing. Building also checks
	// its reader and disclosure tokens under the Space lock.
	return state === saw.state && mark === saw.mark?.split(".", 1)[0];
}

function mayOf(row: TurnRow): PlanTurn["may"] {
	const { state, step, body } = row;
	if (state === "open") return "build";
	if (state === "thinking" && body.grant) return "stop";
	if (state === "building") return step === "swap" ? undefined : "stop";
	if (state !== "failed" && state !== "stopped") return undefined;
	return body.plan && outdated(row) ? undefined : "build";
}

/** A row as the page gets it. `people`: who else sees the Space, by name. */
export function toldTurn(
	row: TurnRow,
	{ zone, people }: { zone: string; people: readonly string[] },
): TalkTurn {
	const at = row.at.toISOString();
	const head = { id: row.id, at, when: whenOf(at, zone) };
	const { state, body } = row;
	if (row.kind !== "plan" || !state)
		return {
			...head,
			kind: row.kind === "me" ? "me" : "say",
			text: body.text,
			...(row.kind === "me" &&
				body.asked && {
					from: { agent: body.asked.knight, name: body.asked.name },
				}),
		};
	const { plan, live, steps = [] } = body;
	const may = mayOf(row);
	const first = state === "replaced" ? [] : addressed(plan?.disclosure, people);
	return {
		...head,
		kind: "plan",
		state,
		...(may && { may }),
		...(state === "open" &&
			body.outcome?.waiting && { waiting: body.outcome.waiting }),
		...(plan && {
			will: plan.will,
			did: plan.did,
			...(state !== "replaced" && {
				drawing: plan.drawing,
				mark: plan.mark,
			}),
		}),
		...(plan?.sketched && { custom: plan.sketched }),
		drops: plan?.drops ?? [],
		also: {
			pages: [],
			added: [],
			kinds: [],
			...plan?.also,
			...(first.length && { disclosures: first.length }),
			here: [...first, ...(plan?.also?.here ?? [])],
		},
		seenBy: plan
			? { people: [...people], entry: plan.entry }
			: { people: [], entry: false },
		steps,
		step: row.step,
		why: row.why,
		...(live && { live }),
	};
}

/** Why a plan came to nothing, in a word that the page knows. */
export class PlanError extends Error {
	constructor(readonly why: PlanFault) {
		super(`the plan failed: ${why}`);
	}
}
/** The row is not this run's any more: it was stopped, or another run has it. */
export class RowGone extends Error {}
