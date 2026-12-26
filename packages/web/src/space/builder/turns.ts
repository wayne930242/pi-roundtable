import type { SQL, TransactionSQL } from "bun";
import type { BuildStep, PlanFault, PlanState } from "../api-types.ts";
import { SpaceError } from "../refusal.ts";
import type { Grant, OwnerWay } from "./knight-way.ts";
import { BUILDER } from "./limits.ts";
import {
	type HeldLogin,
	type PlanBody,
	RowGone,
	type Scope,
	type TurnRow,
} from "./plan.ts";
import type { Said } from "./prompt.ts";

/** The statements about `web_space_turns`. A plan's row is what its run goes by, and what a later run goes on from. */

type Db = SQL | TransactionSQL;
/** One of an owner's talks: about a Space, or about the one not made yet. */
export type Talk = Scope & { space: string | null; draft?: string | null };
export const talkName = ({ space, draft }: Pick<Talk, "space" | "draft">) =>
	space ?? (draft ? `new:${draft}` : "new");

const json = (sql: Db, value: unknown) =>
	sql`${JSON.stringify(value)}::text::jsonb`;
const here = (sql: Db, { team, owner }: Scope) =>
	sql`team_id = ${team} AND owner_id = ${owner}`;
/** A pre-draft host may have assigned a Space without clearing draft. */
export const inTalk = (sql: Db, talk: Talk) =>
	talk.space === null
		? sql`${here(sql, talk)} AND space_id IS NULL AND draft IS NOT DISTINCT FROM ${talk.draft ?? null}::uuid`
		: sql`${here(sql, talk)} AND space_id = ${talk.space}::uuid`;
/** Only a run and a drawing that can still be built need its definition.
 * A finished check is private to the run that takes it up. */
const columns = (sql: Db, whole: boolean) =>
	sql`id::text, space_id::text AS space, draft::text, at, kind, state, base, step, why,
		${whole ? sql`body` : sql`CASE WHEN state IN ('open','failed','stopped','building') THEN body - 'ready' ELSE (body #- '{plan,def}') - 'ready' END AS body`},
		(SELECT cur FROM web_spaces s WHERE s.team_id = web_space_turns.team_id AND s.id = space_id) AS cur`;
/** What is left of a row's body when its run ends: nothing of the login that it went on under. */
const ended = (
	sql: Db,
	state: PlanState,
	why: PlanFault | null = null,
	waiting?: "button" | "readers",
	byOwner?: true,
) =>
	sql`((body - 'run' - 'login' - 'grant' - 'pressed') || CASE WHEN body ? 'grant' THEN ${json(sql, { outcome: { state, why, waiting, byOwner } })} ELSE '{}'::jsonb END)`;
const epoch = (sql: Db) => sql`extract(epoch from clock_timestamp())::float8`;
const leaseTo = (sql: Db) => sql`${epoch(sql)} + ${BUILDER.leaseMs / 1000}`;

/**
 * Nothing else is asked, pressed or put live for this owner or in this Space until the transaction
 * ends. Always in this order.
 */
export async function lockTalk(
	tx: TransactionSQL,
	access: OwnerWay,
	space: string | null,
) {
	const { team, owner } = access.scope;
	await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`web-space ${team} ${owner}`}, 0))`;
	return space === null ? undefined : access.lock(tx, space);
}

export async function turnOf(
	sql: Db,
	scope: Scope,
	id: string,
	/** Nothing else changes the row until the transaction ends. */
	lock = false,
): Promise<TurnRow | undefined> {
	const [row]: TurnRow[] = await sql`SELECT ${columns(sql, lock)}
		FROM web_space_turns WHERE ${here(sql, scope)} AND id = ${id} ${lock ? sql`FOR UPDATE` : sql``}`;
	return row;
}

/** The newest rows of a talk, or those before one of them; the newest first. */
export function turnsOf(
	sql: Db,
	talk: Talk,
	{ before, limit }: { before?: string; limit: number },
): Promise<TurnRow[]> {
	return sql`SELECT ${columns(sql, false)} FROM web_space_turns
		WHERE ${inTalk(sql, talk)} AND ${
			before === undefined
				? sql`true`
				: sql`seq < (SELECT seq FROM web_space_turns WHERE ${inTalk(sql, talk)} AND id = ${before})`
		}
		ORDER BY seq DESC LIMIT ${limit}`;
}

/** The last plan of a talk, whatever became of it. */
export async function lastPlan(
	sql: Db,
	talk: Talk,
): Promise<TurnRow | undefined> {
	const [row]: TurnRow[] = await sql`SELECT ${columns(sql, false)}
		FROM web_space_turns WHERE ${inTalk(sql, talk)} AND kind = 'plan'
		ORDER BY seq DESC LIMIT 1`;
	return row;
}

export async function busyIn(sql: Db, talk: Talk): Promise<boolean> {
	const rows = await sql`SELECT 1 FROM web_space_turns
		WHERE ${inTalk(sql, talk)} AND state IN ('thinking','building') LIMIT 1`;
	return rows.length > 0;
}

/** Refuses when the owner has let the model think as often as an hour takes. */
export async function countHour(
	tx: TransactionSQL,
	scope: Scope,
	knight = false,
): Promise<void> {
	const [{ n }]: [{ n: number }] = await tx`SELECT
		(SELECT count(*) FROM web_space_turns
			WHERE ${here(tx, scope)} AND kind = 'me' AND (body ? 'asked') = ${knight} AND at > clock_timestamp() - interval '1 hour')::int
		+ (SELECT count(*) FROM web_space_turns, jsonb_array_elements(body->'again') again
			WHERE ${here(tx, scope)} AND kind = 'plan' AND NOT ${knight} AND again::float8 > ${epoch(tx)} - 3600)::int AS n`;
	if (n >= (knight ? BUILDER.knightHourly : BUILDER.hourly))
		throw new SpaceError("too_often");
}

/** His words, and the plan that thinks about them, held by the run `by`. */
export async function addAsked(
	tx: TransactionSQL,
	talk: Talk,
	input: { text: string; by: string } & (
		| { login: HeldLogin }
		| { asked: NonNullable<PlanBody["asked"]>; grant: Grant }
	),
): Promise<{ me: string; plan: string }> {
	const { team, owner, space, draft = null } = talk;
	const { text, by, ...authority } = input;
	const asked = "asked" in authority ? authority.asked : undefined;
	const [me, plan] = [crypto.randomUUID(), crypto.randomUUID()];
	await tx`INSERT INTO web_space_turns (team_id, owner_id, id, space_id, draft, kind, body)
		VALUES (${team}, ${owner}, ${me}, ${space}, ${draft}, 'me', ${json(tx, { text, asked })})`;
	await tx`INSERT INTO web_space_turns (team_id, owner_id, id, space_id, draft, kind, state, body)
		VALUES (${team}, ${owner}, ${plan}, ${space}, ${draft}, 'plan', 'thinking',
			${json(tx, authority)} || ${held(tx, by)})`;
	return { me, plan };
}
const held = (sql: Db, by: string) =>
	sql`jsonb_build_object('run', jsonb_build_object('by', ${by}::text, 'until', ${leaseTo(sql)}, 'cuts', 0))`;

/** A press puts the row to work again, under the login that pressed. */
export async function startRun(
	tx: TransactionSQL,
	scope: Scope,
	id: string,
	run: { by: string; login: HeldLogin } & (
		| { state: "thinking" }
		| { state: "building"; steps: readonly BuildStep[]; pressed: string }
	),
): Promise<void> {
	const { state, by, login } = run;
	const [step = null] = state === "building" ? run.steps : [];
	await tx`UPDATE web_space_turns SET state = ${state}, why = NULL, step = ${step},
		body = (body - 'grant') || ${held(tx, by)} || ${
			state === "building"
				? json(tx, { login, steps: run.steps, pressed: run.pressed })
				: tx`${json(tx, { login })} || jsonb_build_object('again',
					coalesce(body->'again', '[]') || to_jsonb(${epoch(tx)}))`
		}
		WHERE ${here(tx, scope)} AND id = ${id}`;
}

/** Ends what a row is at, whoever has it. */
export async function settle(
	sql: Db,
	scope: Scope,
	id: string,
	{
		state,
		why = null,
		byOwner,
	}: { state: PlanState; why?: PlanFault | null; byOwner?: true },
): Promise<void> {
	await sql`UPDATE web_space_turns SET state = ${state}, why = ${why}, body = ${ended(sql, state, why, undefined, byOwner)}
		WHERE ${here(sql, scope)} AND id = ${id}`;
}

/** A drawing or a new version takes the place of what else could still be built in the talk. */
export async function replaceOthers(
	tx: TransactionSQL,
	talk: Talk,
	id: string,
	knightOnly = false,
): Promise<void> {
	await tx`UPDATE web_space_turns SET state = 'replaced', why = NULL, body = body - 'ready'
		WHERE ${inTalk(tx, talk)} AND id <> ${id} AND state IN ('open','failed','stopped') AND (NOT ${knightOnly} OR (body ? 'asked' AND NOT body ? 'again'))`;
}

/** The talk about a Space not made yet becomes the talk about this one. */
export async function moveTalk(
	tx: TransactionSQL,
	scope: Scope,
	space: string,
	draft: string | null,
): Promise<void> {
	await tx`UPDATE web_space_turns SET space_id = ${space}, draft = NULL
		WHERE ${inTalk(tx, { ...scope, space: null, draft })}`;
}

/** What a run does to its row, as long as the row is its own. */
export class HeldTurn {
	constructor(
		readonly scope: Scope,
		readonly id: string,
		readonly by: string,
	) {}
	#mine(sql: Db) {
		return sql`${here(sql, this.scope)} AND id = ${this.id} AND body #>> '{run,by}' = ${this.by}`;
	}

	/** The row with its whole plan; locked until the end when read in a transaction that will change it. */
	async read(sql: Db, lock = false): Promise<TurnRow> {
		const [row]: TurnRow[] = await sql`SELECT ${columns(sql, true)}
			FROM web_space_turns WHERE ${this.#mine(sql)} ${lock ? sql`FOR UPDATE` : sql``}`;
		if (!row) throw new RowGone();
		return row;
	}
	/** Gives a sign of life: the row stays with this run for another while. */
	async beat(sql: Db): Promise<void> {
		this.#hit(
			await sql`UPDATE web_space_turns
				SET body = jsonb_set(body, '{run,until}', to_jsonb(${leaseTo(sql)}))
				WHERE ${this.#mine(sql)} RETURNING 1`,
		);
	}
	/** Lets go of the row, so that the next host takes it up at once. */
	async release(sql: Db): Promise<void> {
		await sql`UPDATE web_space_turns SET body = jsonb_set(body, '{run,until}', '0')
			WHERE ${this.#mine(sql)}`;
	}
	async step(sql: Db, step: BuildStep): Promise<void> {
		this.#hit(
			await sql`UPDATE web_space_turns SET step = ${step} WHERE ${this.#mine(sql)} RETURNING 1`,
		);
	}
	/** Whether it was still this run's to fail. */
	async fail(sql: Db, why: PlanFault): Promise<boolean> {
		const rows =
			await sql`UPDATE web_space_turns SET state = 'failed', why = ${why}, body = ${ended(sql, "failed", why)}
			WHERE ${this.#mine(sql)} RETURNING 1`;
		return rows.length > 0;
	}
	/** The Builder has a question instead of a drawing. */
	async say(tx: TransactionSQL, text: string): Promise<void> {
		this.#hit(
			await tx`UPDATE web_space_turns SET kind = 'say', state = NULL, base = NULL, body = (body - 'grant' - 'login' - 'run' - 'pressed') || ${json(tx, { text })}
				WHERE ${this.#mine(tx)} RETURNING 1`,
		);
	}
	/** Finished work awaiting the owner's renewed press. */
	async pause(
		tx: TransactionSQL,
		ready: NonNullable<PlanBody["ready"]>,
		waiting?: "button" | "readers",
	): Promise<void> {
		this.#hit(
			await tx`UPDATE web_space_turns SET state='open', why='changed', step=NULL,
			body = (${ended(tx, "open", "changed", waiting)} - 'steps') || ${json(tx, { ready })}
			WHERE ${this.#mine(tx)} RETURNING 1`,
		);
	}
	/** Keep the same lease and grant across thinking and building, including a restart. */
	async build(
		tx: TransactionSQL,
		plan: NonNullable<PlanBody["plan"]>,
		base: number | null,
		steps: BuildStep[],
	) {
		this.#hit(
			await tx`UPDATE web_space_turns SET state='building', base=${base}, step=${steps[0]},
			body = body || ${json(tx, { plan, steps })} WHERE ${this.#mine(tx)} AND body ? 'grant' RETURNING 1`,
		);
	}
	/** It is drawn (`open`) or made (`live`), and holds this from now on. */
	async reach(
		tx: TransactionSQL,
		state: "open" | "live",
		more: Pick<PlanBody, "plan"> | Pick<PlanBody, "live">,
		base?: number | null,
		waiting?: "button" | "readers",
	): Promise<void> {
		this.#hit(
			await tx`UPDATE web_space_turns SET state = ${state}, why = NULL,
				base = ${base === undefined ? tx`base` : base}, body = (${ended(tx, state, null, waiting)} - 'ready') || ${json(tx, more)}
				WHERE ${this.#mine(tx)} RETURNING 1`,
		);
	}
	#hit(rows: unknown[]) {
		if (!rows.length) throw new RowGone();
	}
}

export interface Taken extends Scope {
	draft: string | null;
	id: string;
	space: string | null;
	by: string;
}
/**
 * The rows whose run gave no sign of life in time. One that was cut off for the first time is
 * taken up; after a second cut it has failed.
 */
export async function takeCut(
	sql: SQL,
	team: string,
): Promise<{ taken: Taken[]; failed: Taken[]; stopped: Taken[] }> {
	// Pre-grant hosts finish a row without knowing which authority to drop.
	await sql`UPDATE web_space_turns SET body=body-'grant' WHERE team_id=${team}
		AND body ? 'grant' AND (state IS NULL OR state NOT IN ('thinking','building'))`;
	const over = () => sql`team_id = ${team} AND state IN ('thinking','building')
		AND (body #>> '{run,until}')::float8 < ${epoch(sql)}`;
	// A lease might expire between statements: never resume a lost task call.
	const resumes = () =>
		sql`(body #>> '{grant,via}' IS DISTINCT FROM 'task' OR step='swap')`;
	const cuts = () => sql`(body #>> '{run,cuts}')::int`;
	const told = () =>
		sql`team_id AS team, owner_id AS owner, id::text, space_id::text AS space, draft::text`;
	const stopped: Taken[] =
		await sql`UPDATE web_space_turns SET state='stopped', body=${ended(sql, "stopped")}
		WHERE ${over()} AND body #>> '{grant,via}'='task' AND step IS DISTINCT FROM 'swap' RETURNING ${told()}, '' AS by`;
	const failed: Taken[] =
		await sql`UPDATE web_space_turns SET state = 'failed', why = 'cut', body = ${ended(sql, "failed", "cut")}
		WHERE ${over()} AND ${resumes()} AND ${cuts()} > 0 RETURNING ${told()}, '' AS by`;
	const taken: Taken[] = await sql`UPDATE web_space_turns
		SET body = jsonb_set(body, '{run}', jsonb_build_object(
			'by', gen_random_uuid(), 'until', ${leaseTo(sql)}, 'cuts', ${cuts()} + 1))
		WHERE ${over()} AND ${resumes()} AND ${cuts()} = 0 RETURNING ${told()}, body #>> '{run,by}' AS by`;
	return { taken, failed, stopped };
}

/** The last rows before one of them, as the model reads them, the oldest first. */
export async function saidBefore(
	sql: Db,
	talk: Talk,
	id: string,
	knight = false,
): Promise<Said[]> {
	const rows = await turnsOf(sql, talk, { before: id, limit: BUILDER.log });
	// Newest first. A drawing covers the owner's whole exchange back to the
	// previous drawing, including questions. A knight's work approves none of it.
	let approved = false;
	return rows
		.flatMap(({ kind, state, body }): Said[] => {
			if (knight && (!body.asked || body.again)) {
				if (kind === "plan") approved = state === "live";
				if (!approved) return [];
			}
			if (kind === "me")
				return [{ who: body.asked ? "knight" : "owner", said: body.text }];
			if (kind === "say") return [{ who: "you", said: body.text }];
			return body.plan && state
				? [{ who: "you", drew: body.plan.will, became: state }]
				: [];
		})
		.reverse();
}
/** The drawing that still stands in the talk, whole. */
export async function drawnIn(
	sql: Db,
	talk: Talk,
	knight = false,
): Promise<PlanBody["plan"] | undefined> {
	const [row]: Pick<TurnRow, "body">[] =
		await sql`SELECT body FROM web_space_turns
		WHERE ${inTalk(sql, talk)} AND state IN ('open','failed','stopped') AND body ? 'plan'
		AND (NOT ${knight} OR (body ? 'asked' AND NOT body ? 'again')) ORDER BY seq DESC LIMIT 1`;
	return row?.body.plan;
}
/** His words that a plan is about: the row right before it. */
export async function wordsBefore(
	sql: Db,
	talk: Talk,
	id: string,
): Promise<{ id: string; text: string }> {
	const [me] = await turnsOf(sql, talk, { before: id, limit: 1 });
	if (me?.kind !== "me")
		throw new Error("a plan stands without the words it is about");
	return { id: me.id, text: me.body.text };
}
