import type { SQL, TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import type { OpenSpace } from "./access.ts";
import type { PlanLive, VersionUsed } from "./api-types.ts";
import { type Audience, transition, withAudience } from "./builder/audience.ts";
import { type TriedPart, wasTried, withCode } from "./builder/custom-build.ts";
import type { VersionAct } from "./builder/input.ts";
import type { OwnerWay } from "./builder/knight-way.ts";
import { BUILDER } from "./builder/limits.ts";
import { PlanError, type Planned } from "./builder/plan.ts";
import {
	type HeldTurn,
	lockTalk,
	moveTalk,
	replaceOthers,
} from "./builder/turns.ts";
import { waitsFor } from "./builder/unseen.ts";
import { untried } from "./builder/untried.ts";
import type { Definitions } from "./definitions.ts";
import { LIMITS } from "./limits.ts";
import { stable } from "./part-input.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { SpaceError } from "./refusal.ts";
import type { NameAsk, SpaceChanged } from "./share-types.ts";

/** How many Spaces an owner has that are not archived. */
export async function countSpaces(
	sql: SQL | TransactionSQL,
	{ team, me }: OwnerWay,
): Promise<number> {
	const [{ n }]: [{ n: number }] = await sql`SELECT count(*)::int AS n
		FROM web_spaces WHERE team_id = ${team} AND owner_id = ${me} AND archived_at IS NULL`;
	return n;
}

/** What is done to a Space itself: a plan goes live, a version that was there does again, or he names it. */
export type SpaceCommand =
	| { do: "swap"; turn: HeldTurn; tried?: readonly TriedPart[] }
	| ({ do: "use" } & VersionAct)
	| ({ do: "name" } & NameAsk);
export interface SpaceDone {
	swap: PlanLive | null;
	use: VersionUsed & { again: boolean };
	name: SpaceChanged & { again: boolean };
}

/**
 * The only writer of Spaces and their versions, but for what an archive stops (`shelving.ts`). A version is put behind all others and never
 * changed; which one is live moves in one transaction, that asks the login again and counts `rev`
 * up. No record is touched.
 */
export class SpaceStore {
	constructor(
		private readonly app: OwnerAppOptions,
		private readonly access: OwnerWay,
		private readonly definitions: Definitions,
	) {}

	/** `id`: null for a Space that this makes. */
	async save<C extends SpaceCommand>(
		id: string | null,
		command: C,
	): Promise<SpaceDone[C["do"]]> {
		return withAudience(
			this.app,
			this.access,
			command.do === "name" ? null : id,
			async (tx, check) => {
				const space = await lockTalk(tx, this.access, id);
				const done =
					command.do === "swap"
						? await this.#swap(tx, space, command, check)
						: command.do === "use"
							? await this.#use(tx, space, command, check)
							: await this.#name(tx, space, command);
				await this.access.check(tx);
				return done as SpaceDone[C["do"]];
			},
		);
	}

	async #swap(
		tx: TransactionSQL,
		space: OpenSpace | undefined,
		{ turn, tried: fresh = [] }: Extract<SpaceCommand, { do: "swap" }>,
		check: () => Promise<Audience | undefined>,
	): Promise<PlanLive | null> {
		const { base, body, draft } = await turn.read(tx, true);
		const drawn = body.plan;
		if (!drawn) throw new Error("a plan without a drawing cannot go live");
		if (space?.archivedAt) throw new PlanError("archived");
		if (space && space.cur !== base) throw new PlanError("moved");
		if (
			!space &&
			(await countSpaces(tx, this.access)) >=
				(body.grant ? BUILDER.knightSpaces : LIMITS.spaces)
		)
			throw new PlanError("too_many");
		const live = space && (await this.definitions.live(tx, space)).def;
		// The one place where a version goes live, so whatever else went wrong ends here.
		const required = untried(drawn.def, live);
		const tried = body.ready?.tried ?? fresh;
		// Only this transaction, after wasTried, can save a completed check.
		// Bind it to this exact plan and code, including across a restart.
		const stamp = markOf(turn.id, base, drawn.mark, stable([drawn.def, tried]));
		if (
			(body.ready && body.ready.stamp !== stamp) ||
			tried.length !== required.length ||
			!required.every(({ el }) =>
				tried.some(
					(one) => one.el === el && (body.ready || wasTried(one, drawn.def)),
				),
			)
		)
			throw new PlanError("no_tester");
		const plan = { ...drawn, def: withCode(drawn.def, tried) };
		if (body.grant) {
			const waiting = waitsFor(plan, space, live, await check());
			if (waiting) {
				await turn.pause(tx, { stamp, tried }, waiting);
				return null;
			}
		} else if (live) {
			const readers = await check();
			const needed = readers?.compare(live)(plan.def, drawn.mark, true);
			if (
				!readers ||
				!needed ||
				!(await readers.covers(tx, body.pressed ?? drawn.mark, needed.mark))
			) {
				await turn.pause(tx, { stamp, tried });
				return null;
			}
		}
		await this.#keepCode(tx, tried);
		const made = space
			? await this.#append(tx, space, plan, turn.id)
			: await this.#create(tx, plan, turn.id, draft);
		const done = {
			...made,
			before: plan.from,
			page: plan.show,
			fresh: plan.fresh,
		};
		await turn.reach(tx, "live", { live: done });
		await replaceOthers(tx, { ...turn.scope, space: made.space }, turn.id);
		return done;
	}

	async #keepCode(tx: TransactionSQL, tried: readonly TriedPart[]) {
		const { team, me } = this.access;
		for (const { hash, code, tests } of tried)
			await tx`INSERT INTO web_space_code (team_id, owner_id, hash, html, css, js, tests)
				VALUES (${team}, ${me}, ${hash}, ${code.html}, ${code.css}, ${code.js}, ${JSON.stringify(tests)}::text::jsonb)
				ON CONFLICT (team_id, owner_id, hash) DO UPDATE SET tests = excluded.tests`;
	}

	async #append(
		tx: TransactionSQL,
		{ id, name: now }: OpenSpace,
		{ name: planned, was = now, cloth, def, did }: Planned,
		plan: string,
	) {
		const { team, me } = this.access;
		// He named it by hand since the Builder looked at it, and that is what it is called.
		const name = was === now ? planned : now;
		const [{ n }]: [{ n: number }] = await tx`INSERT INTO web_space_versions
			(team_id, owner_id, space_id, n, name, cloth, def, say, plan_id)
			SELECT ${team}, ${me}, ${id}, max(n) + 1, ${name}, ${cloth}, ${JSON.stringify(def)}::text::jsonb, ${did}, ${plan}
			FROM web_space_versions WHERE team_id = ${team} AND owner_id = ${me} AND space_id = ${id}
			RETURNING n`;
		await tx`UPDATE web_spaces SET cur = ${n}, name = ${name}, cloth = ${cloth},
			rev = rev + 1, updated_at = clock_timestamp()
			WHERE team_id = ${team} AND owner_id = ${me} AND id = ${id}`;
		return { space: id, version: n };
	}

	async #create(
		tx: TransactionSQL,
		{ name, cloth, def, did }: Planned,
		plan: string,
		draft: string | null,
	) {
		const { team, me } = this.access;
		const id = crypto.randomUUID() as string;
		await tx`INSERT INTO web_spaces (team_id, owner_id, id, name, cloth, cur)
			VALUES (${team}, ${me}, ${id}, ${name}, ${cloth}, 1)`;
		await tx`INSERT INTO web_space_versions (team_id, owner_id, space_id, n, name, cloth, def, say, plan_id)
			VALUES (${team}, ${me}, ${id}, 1, ${name}, ${cloth}, ${JSON.stringify(def)}::text::jsonb, ${did}, ${plan})`;
		await moveTalk(tx, this.access.scope, id, draft);
		return { space: id, version: 1 };
	}

	async #use(
		tx: TransactionSQL,
		space: OpenSpace | undefined,
		{ requestId, n, from, mark }: VersionAct,
		check: () => Promise<Audience | undefined>,
	): Promise<VersionUsed & { again: boolean }> {
		if (!space) throw missing();
		const asked = markOf(space.id, "use", n, from, mark);
		const before = await receiptOf<VersionUsed>(
			tx,
			this.access,
			requestId,
			asked,
		);
		if (before) return { ...before, again: true };
		const def = await this.definitions.at(tx, space, n);
		if (def === undefined) throw missing();
		if (space.archivedAt) throw new SpaceError("archived");
		if (def === null) throw new SpaceError("shut");
		const { version, def: live } = await this.definitions.live(tx, space);
		if (version !== from || version === n) throw new SpaceError("changed");
		const readers = await check();
		const needed = readers?.compare(live)(def, transition(space.id, from, n));
		if (!readers || !needed || !(await readers.covers(tx, mark, needed.mark)))
			throw new SpaceError("changed");
		// The name he gave it by hand counts for every version that was there by then.
		const [{ rev }]: [{ rev: string }] =
			await tx`UPDATE web_spaces s SET cur = v.n, cloth = v.cloth,
				name = CASE WHEN (s.named->>'after')::int >= v.n THEN s.named->>'name' ELSE v.name END,
				rev = s.rev + 1, updated_at = clock_timestamp()
			FROM web_space_versions v
			WHERE s.team_id = ${this.access.team} AND s.owner_id = ${space.owner} AND s.id = ${space.id}
				AND v.team_id = s.team_id AND v.owner_id = s.owner_id AND v.space_id = s.id AND v.n = ${n}
			RETURNING s.rev::text`;
		const used = { version: n, before: from, rev: Number(rev) };
		await leaveReceipt(tx, this.access, requestId, asked, used);
		return { ...used, again: false };
	}

	/** A name of his own. A plan drawn before it still has the old one in its picture, so it goes. */
	async #name(
		tx: TransactionSQL,
		space: OpenSpace | undefined,
		{ requestId, name }: NameAsk,
	): Promise<SpaceChanged & { again: boolean }> {
		if (!space) throw missing();
		const { id } = space;
		const { scope } = this.access;
		const asked = markOf(id, "name", name);
		const before = await receiptOf<SpaceChanged>(
			tx,
			this.access,
			requestId,
			asked,
		);
		if (before) return { ...before, again: true };
		if (space.archivedAt) throw new SpaceError("archived");
		const [{ rev }]: [{ rev: string }] = await tx`UPDATE web_spaces s SET
			name = ${name}, rev = s.rev + 1, updated_at = clock_timestamp(),
			named = jsonb_build_object('name', ${name}::text, 'after', (SELECT max(v.n) FROM web_space_versions v
				WHERE v.team_id = s.team_id AND v.owner_id = s.owner_id AND v.space_id = s.id))
			WHERE s.team_id = ${scope.team} AND s.owner_id = ${scope.owner} AND s.id = ${id}
			RETURNING s.rev::text`;
		await replaceOthers(tx, { ...scope, space: id }, requestId);
		const named = { rev: Number(rev) };
		await leaveReceipt(tx, this.access, requestId, asked, named);
		return { ...named, again: false };
	}
}
