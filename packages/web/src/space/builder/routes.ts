import type { TransactionSQL } from "bun";
import { missing } from "../../app/task-http.ts";
import type { Authenticated } from "../../auth/authenticator.ts";
import { json } from "../../http.ts";
import type { SpaceAccess } from "../access.ts";
import type {
	PlanTurn,
	SpaceVersion,
	TalkAsked,
	TalkTurn,
	TalkView,
	VersionsView,
	VersionUsed,
} from "../api-types.ts";
import { whenOf } from "../clock.ts";
import { isUuid } from "../input.ts";
import { LIMITS } from "../limits.ts";
import { leaveReceipt, markOf, receiptOf } from "../receipts.ts";
import { SpaceError } from "../refusal.ts";
import { countSpaces, SpaceStore } from "../store.ts";
import {
	type Audience,
	audience,
	transition,
	withAudience,
} from "./audience.ts";
import {
	checkDraft,
	discardDraft,
	discardedDraft,
	versionsBy,
} from "./drafts.ts";
import { askInput, pressInput, talkInput, versionInput } from "./input.ts";
import { askKnight } from "./knight-ask.ts";
import type { KnightAsk } from "./knight-way.ts";
import { BUILDER } from "./limits.ts";
import { heldOf } from "./login.ts";
import {
	isAs,
	outdated,
	seenOf,
	stepsOf,
	type TurnRow,
	toldTurn,
} from "./plan.ts";
import { type BuilderHost, BuilderRuns } from "./runs.ts";
import {
	addAsked,
	busyIn,
	countHour,
	HeldTurn,
	lastPlan,
	lockTalk,
	settle,
	startRun,
	talkName,
	turnOf,
	turnsOf,
} from "./turns.ts";

/** The talk with the Builder, its plans, and the versions they made: an owner's own, all of it. */
export class BuilderApi {
	readonly runs: BuilderRuns;
	constructor(private readonly host: BuilderHost) {
		this.runs = new BuilderRuns(host);
	}

	ask(job: KnightAsk, linkOf: (id: string) => string) {
		return askKnight(this.host, this.runs, job, linkOf);
	}

	/** Undefined for a path that is not the Builder's. */
	async route(
		request: Request,
		[id, area, item, action, ...rest]: readonly (string | undefined)[],
		access: SpaceAccess,
		admission: Authenticated,
	): Promise<Response | undefined> {
		const { method, url } = request;
		if (id !== "talk" && id !== "plans" && area !== "versions")
			return undefined;
		if (!access.owns || rest.length) throw missing();
		if (id === "talk") {
			if (area === "discard" && item === undefined && method === "POST") {
				const draft = await discardDraft(
					this.host.app.database,
					access,
					request,
				);
				this.host.sync.talked(access.me, `new:${draft}`);
				return json({});
			}
			if (area !== undefined) throw missing();
			if (method === "GET") {
				const { space, draft, before } = talkInput(url);
				const view = await this.#talk(access, space, draft, before);
				return view
					? json(view)
					: json({ error: missing().message, discarded: true }, 404);
			}
			if (method === "POST")
				return json(await this.#ask(request, access, admission));
		} else if (id === "plans") {
			if (action !== undefined || !isUuid(area)) throw missing();
			if (method === "GET" && item === undefined)
				return json(await this.#turn(access, area));
			if (method === "POST" && (item === "build" || item === "stop"))
				return json(await this.#press(request, access, admission, area, item));
		} else if (id !== undefined) {
			if (method === "GET" && item === undefined)
				return json(await this.#versions(access, id));
			const n = /^[1-9]\d{0,8}$/.test(item ?? "") ? Number(item) : undefined;
			if (method === "POST" && action === "use" && n !== undefined)
				return json(await this.#use(request, access, id, n));
		}
		throw missing();
	}

	async #talk(
		access: SpaceAccess,
		space: string | null,
		draft: string | null,
		before: string | undefined,
	): Promise<TalkView | undefined> {
		const { database } = this.host.app;
		if (space !== null) await access.open(database, space);
		const talk = { ...access.scope, space, draft };
		if (await discardedDraft(database, talk)) return;
		const rows = await turnsOf(database, talk, {
			...(before !== undefined && { before }),
			limit: BUILDER.turns + 1,
		});
		if (draft && rows.some((row) => row.body.discarded)) return;
		const shown = rows.slice(0, BUILDER.turns);
		// Read once if it can be: what is told of it is then what its row shows.
		const last =
			(before === undefined && shown.find(({ kind }) => kind === "plan")) ||
			(await lastPlan(database, talk));
		const turns = await this.#told(access, shown.toReversed());
		const latest =
			last &&
			(turns.find((one) => one.id === last.id) ??
				(await this.#told(access, [last]))[0]);
		return {
			space,
			...(draft && { draft }),
			turns,
			earlier: rows.length > BUILDER.turns,
			busy: await busyIn(database, talk),
			...(last && {
				last: {
					plan: last.id,
					...seenOf(last),
					...(latest?.kind === "plan" && latest.mark && { mark: latest.mark }),
				},
			}),
		};
	}

	/** Rows of one talk as the page gets them, with who else sees their Space. */
	async #told(
		access: SpaceAccess,
		rows: readonly TurnRow[],
	): Promise<TalkTurn[]> {
		const { app } = this.host;
		const space = rows.find((row) => row.space !== null)?.space;
		const readers = await audience(app, access, space ?? null);
		const people = readers.names;
		const zone = app.timeZone ?? "UTC";
		return Promise.all(
			rows.map(async (row) => {
				const plan = row.body.plan;
				if (space && row.cur && plan?.def && people.length) {
					const live = await this.host.definitions.live(app.database, {
						id: space,
						owner: access.me,
						cur: row.cur,
					});
					const { info, mark } = readers.compare(live.def)(
						plan.def,
						plan.mark,
						true,
					);
					const { disclosure: _, ...drawn } = plan;
					row.body.plan = {
						...drawn,
						mark: await readers.send(mark ?? plan.mark),
						...(info && { disclosure: info }),
					};
				}
				const turn = toldTurn(row, { zone, people });
				if (
					turn.kind === "plan" &&
					turn.live?.before &&
					turn.live.version === row.cur &&
					people.length
				) {
					const { space: id, version, before } = turn.live;
					Object.assign(
						turn.live,
						await this.#undo(
							{ id, owner: access.me },
							version,
							before,
							readers,
						),
					);
				}
				return turn;
			}),
		);
	}
	async #turn(access: SpaceAccess, id: string): Promise<TalkTurn> {
		const row = await turnOf(this.host.app.database, access.scope, id);
		if (!row || row.kind === "me" || row.body.discarded) throw missing();
		const [turn] = await this.#told(access, [row]);
		if (!turn) throw missing();
		return turn;
	}

	async #ask(
		request: Request,
		access: SpaceAccess,
		admission: Authenticated,
	): Promise<TalkAsked> {
		const { database } = this.host.app;
		const { space, draft, act } = await askInput(request);
		const talk = { ...access.scope, space, draft };
		// The right comes before the form, as everywhere below a Space.
		if (space !== null) await access.open(database, space);
		const { requestId, text, saw } = act();
		await access.recheck();
		const by = crypto.randomUUID();
		const { ids, again } = await database.begin(async (tx) => {
			const open = await lockTalk(tx, access, space);
			const asked = markOf(draft ? talkName(talk) : space, "ask", text, saw);
			const before = await receiptOf<{ me: string; plan: string }>(
				tx,
				access,
				requestId,
				asked,
			);
			if (!before) {
				await checkDraft(tx, talk);
				if (open?.archivedAt) throw new SpaceError("archived");
				if (await busyIn(tx, talk)) throw new SpaceError("busy");
				// Words are about the plan they were said to, and he may not have seen this one.
				const last = await lastPlan(tx, talk);
				if (last?.id !== saw?.plan || (last && saw && !isAs(last, saw)))
					throw new SpaceError("changed");
				await this.#room(tx, access, space);
				await countHour(tx, talk);
			}
			const ids =
				before ??
				(await addAsked(tx, talk, { text, login: heldOf(admission), by }));
			if (!before) await leaveReceipt(tx, access, requestId, asked, ids);
			await access.check(tx);
			return { ids, again: !!before };
		});
		if (!again) this.#begin(access, ids.plan, by, talkName(talk));
		const me = await turnOf(database, access.scope, ids.me);
		const [told] = me ? await this.#told(access, [me]) : [];
		if (told?.kind !== "me") throw missing();
		return { me: told, turn: await this.#turn(access, ids.plan) };
	}
	/** Refuses to think of another Space where there is no room for one. */
	async #room(tx: TransactionSQL, access: SpaceAccess, space: string | null) {
		if (space === null && (await countSpaces(tx, access)) >= LIMITS.spaces)
			throw new SpaceError("too_many");
	}
	#begin(access: SpaceAccess, id: string, by: string, space: string | null) {
		this.runs.begin(new HeldTurn(access.scope, id, by));
		this.host.sync.talked(access.me, space);
	}

	async #press(
		request: Request,
		access: SpaceAccess,
		admission: Authenticated,
		id: string,
		act: "build" | "stop",
	): Promise<PlanTurn> {
		const { database } = this.host.app;
		const { scope } = access;
		const seen = await turnOf(database, scope, id);
		if (seen?.kind !== "plan" || seen.body.discarded) throw missing();
		const { requestId, saw } = await pressInput(request);
		await access.recheck();
		const by = crypto.randomUUID();
		const done = await withAudience(
			this.host.app,
			access,
			act === "build" ? seen.space : null,
			async (tx, check) => {
				const open = await lockTalk(tx, access, seen.space);
				const asked = markOf(id, act, saw);
				const before = await receiptOf(tx, access, requestId, asked);
				let done: "again" | "begun" | "halted" | "replaced" = "again";
				if (!before) {
					if (act === "build" && open?.archivedAt)
						throw new SpaceError("archived");
					const row = await turnOf(tx, scope, id, true);
					if (row?.body.discarded) throw missing();
					// Its Space was made in the meantime, its question came, or it is not what he saw.
					if (
						row?.kind !== "plan" ||
						row.space !== seen.space ||
						!isAs(row, saw)
					)
						throw new SpaceError("changed");
					const { plan } = row.body;
					if (act === "build" && open && plan && !outdated(row)) {
						const readers = await check();
						if (!readers) throw new SpaceError("changed");
						const live = await this.host.definitions.live(tx, open);
						if (
							!(await readers.covers(
								tx,
								saw.mark,
								readers.compare(live.def)(plan.def, plan.mark, true).mark,
							))
						)
							throw new SpaceError("changed");
					}
					done =
						act === "stop"
							? await this.#stop(tx, access, row)
							: await this.#build(
									tx,
									access,
									row,
									heldOf(admission),
									by,
									saw.mark,
								);
					await leaveReceipt(tx, access, requestId, asked, { plan: id });
				}
				await access.check(tx);
				return done;
			},
		);
		if (done === "begun") this.#begin(access, id, by, talkName(seen));
		else if (done !== "again") {
			if (done === "halted") this.runs.halt(id);
			this.host.sync.talked(access.me, talkName(seen));
		}
		const turn = await this.#turn(access, id);
		if (turn.kind !== "plan") throw new SpaceError("changed");
		return turn;
	}

	async #stop(
		tx: TransactionSQL,
		{ scope }: SpaceAccess,
		{ id, state, step, body }: TurnRow,
	): Promise<"halted"> {
		if (
			(state !== "building" && !(state === "thinking" && body.grant)) ||
			step === "swap"
		)
			throw new SpaceError("changed");
		await settle(tx, scope, id, { state: "stopped", byOwner: true });
		return "halted";
	}

	async #build(
		tx: TransactionSQL,
		access: SpaceAccess,
		row: TurnRow,
		login: ReturnType<typeof heldOf>,
		by: string,
		mark: string | undefined,
	): Promise<"begun" | "replaced"> {
		const { scope } = access;
		const { id, state, space, body } = row;
		if (state !== "open" && state !== "failed" && state !== "stopped")
			throw new SpaceError("changed");
		if (await busyIn(tx, { ...scope, space, draft: row.draft }))
			throw new SpaceError("busy");
		if (!body.plan) {
			await this.#room(tx, access, space);
			await countHour(tx, scope);
			await startRun(tx, scope, id, { state: "thinking", login, by });
			return "begun";
		}
		if (state !== "open" && outdated(row)) {
			await settle(tx, scope, id, { state: "replaced", why: "moved" });
			return "replaced";
		}
		await startRun(tx, scope, id, {
			state: "building",
			steps: body.ready
				? ["swap"]
				: stepsOf(body.plan, !!this.host.options.check),
			pressed: mark ?? body.plan.mark,
			login,
			by,
		});
		return "begun";
	}

	async #undo(
		space: { id: string; owner: string },
		version: number,
		before: number,
		readers: Audience,
	) {
		const { app, definitions } = this.host;
		const current = await definitions.at(app.database, space, version);
		const old = await definitions.at(app.database, space, before);
		if (!current || !old) return {};
		const { lines: undoDisclosure, mark: undoMark } = readers.compare(current)(
			old,
			transition(space.id, version, before),
		);
		return undoMark
			? { undoDisclosure, undoMark: await readers.send(undoMark) }
			: {};
	}

	async #versions(access: SpaceAccess, id: string): Promise<VersionsView> {
		const { app, definitions } = this.host;
		const space = await access.open(app.database, id);
		const live = await definitions.live(app.database, space);
		const { version } = live;
		const readers = await audience(app, access, id);
		const compare = readers.compare(live.def);
		const rows = await definitions.recent(
			app.database,
			space,
			live,
			BUILDER.versions,
		);
		const authors = await versionsBy(
			app.database,
			access.scope,
			id,
			rows.map((row) => row.n),
		);
		const versions: SpaceVersion[] = [];
		for (const { n, say, at, def: opens } of rows) {
			const time = at.toISOString();
			const told =
				opens && n !== version && compare(opens, transition(id, version, n));
			const from = authors.get(n);
			versions.push({
				...(from && { from }),
				n,
				say,
				at: time,
				when: whenOf(time, app.timeZone ?? "UTC"),
				...(!opens && { shut: true as const }),
				...(told &&
					told.mark && {
						disclosure: told.lines,
						mark: await readers.send(told.mark),
					}),
			});
		}
		return { version, versions };
	}

	async #use(
		request: Request,
		access: SpaceAccess,
		id: string,
		n: number,
	): Promise<VersionUsed> {
		const { app, definitions, sync } = this.host;
		const space = await access.open(app.database, id);
		const act = await versionInput(request, n);
		await access.recheck();
		const store = new SpaceStore(app, access, definitions);
		const { again, ...used } = await store.save(id, { do: "use", ...act });
		if (!again) sync.talked(access.me, id, id);
		const readers = await audience(app, access, id);
		return readers.names.length
			? {
					...used,
					...(await this.#undo(space, used.version, used.before, readers)),
				}
			: used;
	}
}
