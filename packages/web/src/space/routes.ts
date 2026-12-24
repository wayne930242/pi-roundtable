import type { SQL, TransactionSQL } from "bun";
import type { Completions } from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { Sockets } from "../app/sockets.ts";
import { missing } from "../app/task-http.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { teamOf } from "../pocket/access.ts";
import { errorKind } from "../pocket/error-kind.ts";
import { hiddenPocket as hidden } from "../pocket/routes.ts";
import { type OpenSpace, type SpaceAccess, spaceAccess } from "./access.ts";
import type {
	SpaceCard,
	SpaceData,
	SpacesView,
	SpaceView,
} from "./api-types.ts";
import { around } from "./around.ts";
import { BuilderApi } from "./builder/routes.ts";
import { whenOf } from "./clock.ts";
import { coverOf } from "./cover.ts";
import { Definitions } from "./definitions.ts";
import { FrameTrials } from "./frame/trial-server.ts";
import {
	addInput,
	archivedInput,
	changeInput,
	type DataAsked,
	dataInput,
	isUuid,
	type RecordAct,
	touchInput,
} from "./input.ts";
import { offersDays, partsOf } from "./parts.ts";
import { answerQuery, type Reading } from "./query.ts";
import { RecordStore, type Telling } from "./records.ts";
import { SpaceError } from "./refusal.ts";
import { sourceOf } from "./rules/queries.ts";
import { SpaceSync } from "./sync.ts";
import type { Id, Query, QueryAnswer, SpaceDef } from "./types.ts";
import { wordsOf } from "./words.ts";

/** One moment of the database for a whole answer, so that its numbers agree with each other. */
const SNAPSHOT = "isolation level repeatable read, read only";
/** How long one statement of a reading may take, and how long a reading goes on to ask another one. */
const STATEMENT_MS = 1000;
const READING_MS = 3000;

/** Asks one more thing of the database, which may fail alone. */
type Ask = <T>(query: (part: SQL) => Promise<T>) => Promise<T>;

/** `api/spaces` and everything below it. */
export class SpaceApi {
	readonly sync: SpaceSync;
	/** Its runs go on without a request: the app starts and stops them. */
	readonly builder: BuilderApi;
	readonly #definitions: Definitions;
	readonly #telling: Telling;
	readonly #trials = new FrameTrials();
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly options: NonNullable<OwnerAppOptions["spaces"]>,
		completions: Completions,
		sockets: Sockets,
	) {
		this.sync = new SpaceSync(host, sockets);
		this.#definitions = new Definitions(() => teamOf(host), host.logger);
		this.builder = new BuilderApi({
			app: host,
			options,
			completions,
			definitions: this.#definitions,
			sync: this.sync,
		});
		this.#telling = {
			zone: host.timeZone ?? "UTC",
			words: wordsOf(host.presentation),
		};
	}

	/** A frame of the test of frames got here (`frame/trial.ts`). Needs no login and tells nothing. */
	arrived(number: string): void {
		this.#trials.arrived(number);
	}

	async handle(
		request: Request,
		parts: readonly string[],
		admission: Authenticated,
	): Promise<Response> {
		let access: SpaceAccess | undefined;
		try {
			access = spaceAccess(this.host, admission, request);
			await access.recheck();
			const result =
				(await this.builder.route(request, parts, access, admission)) ??
				(await this.#route(request, parts, access));
			await access.recheck();
			return result;
		} catch (error) {
			if (!access || access.veto()) return hidden();
			try {
				await access.recheck();
			} catch {
				return hidden();
			}
			if (error instanceof SpaceError) return json(error.body, error.status);
			if (error instanceof HttpError) return hidden();
			this.host.logger.warn(errorKind(error), "a Space request failed");
			const { body, status } = new SpaceError("unavailable");
			return json(body, status);
		} finally {
			access?.close();
		}
	}

	async #route(
		request: Request,
		[id, area, record, action, ...rest]: readonly string[],
		access: SpaceAccess,
	): Promise<Response> {
		const { method, url } = request;
		if (rest.length) throw missing();
		if (id === "frame-test")
			return this.#trial(method, [area, record, action], access);
		if (id === undefined) {
			if (method !== "GET") throw missing();
			return json(await this.#shelf(access, archivedInput(url)));
		}
		if (method === "GET" && record === undefined) {
			if (area === undefined) return json(await this.#view(access, id));
			if (area === "data")
				return json(await this.#data(access, id, dataInput(url)));
		}
		if (area !== "records") throw missing();
		// The right comes before the form: a malformed request learns nothing of a Space it may not see.
		await access.open(this.host.database, id);
		const act = await actOf(request, record, action);
		await access.recheck();
		const { saved, again } = await new RecordStore(
			this.host.database,
			access,
			this.#definitions,
			this.#telling,
		).write(id, act);
		if (!again) this.sync.changed([access.me], id);
		return json(saved);
	}

	/** Whether the browser of this person holds a frame at all (`frame/trial.ts`). */
	#trial(
		method: string,
		[test, frame, action]: readonly (string | undefined)[],
		{ team, me }: SpaceAccess,
	): Response {
		const who = `${team} ${me}`;
		if (test === undefined) {
			const started = method === "POST" && this.#trials.start(who);
			if (started) return json(started);
		} else if (frame === undefined) {
			const result = method === "DELETE" && this.#trials.finish(who, test);
			if (result) return json(result);
		} else if (method === "GET" && action === undefined) {
			const page = this.#trials.page(who, test, frame);
			if (page) return new Response(page.body, { headers: page.headers });
		}
		throw missing();
	}

	#shelf(access: SpaceAccess, archived: boolean): Promise<SpacesView> {
		return this.#read(async (tx, ask) => {
			const [shown, others] = [
				await access.all(tx, archived),
				await access.all(tx, !archived),
			];
			const spaces: SpaceCard[] = [];
			for (const space of shown)
				spaces.push({
					id: space.id,
					name: space.name,
					cloth: space.cloth,
					by: null,
					people: [],
					archivedAt: space.archivedAt?.toISOString() ?? null,
					cover: await this.#cover(ask, access, space),
				});
			return { spaces, archived: (archived ? shown : others).length };
		});
	}

	/**
	 * Reads what the page asks for in one go. What a definition asks of the database can take long, and
	 * the connection is one of a few: a query over its time is refused, and the others are answered.
	 */
	#read<T>(
		what: (tx: TransactionSQL, ask: Ask) => Promise<T>,
	): Promise<SQL.ContextCallbackResult<T>> {
		return this.host.database.begin(SNAPSHOT, async (tx) => {
			const end = performance.now() + READING_MS;
			await tx`SELECT set_config('statement_timeout', ${`${STATEMENT_MS}`}, true)`;
			return what(tx, (query) => {
				if (performance.now() > end)
					throw new Error("the reading took too long");
				return tx.savepoint(query);
			});
		});
	}

	async #cover(
		ask: Ask,
		access: SpaceAccess,
		space: OpenSpace,
	): Promise<SpaceCard["cover"]> {
		try {
			return await ask(async (part) => {
				const { def } = await this.#definitions.live(part, space);
				const at = this.#reading(access, space);
				return coverOf(def, (query) => answerQuery(part, at, def, query));
			});
		} catch (error) {
			this.host.logger.warn(
				{ ...errorKind(error), space: space.id },
				"the cover of a Space was not read",
			);
			return null;
		}
	}

	async #view(access: SpaceAccess, id: string): Promise<SpaceView> {
		const { space, live } = await this.#read(async (tx) => {
			const space = await access.open(tx, id);
			return { space, live: await this.#definitions.live(tx, space) };
		});
		return {
			id: space.id,
			name: space.name,
			cloth: space.cloth,
			by: null,
			people: [],
			archivedAt: space.archivedAt?.toISOString() ?? null,
			version: live.version,
			...(live.older && { older: true as const }),
			rev: space.rev,
			def: live.def,
			...(await around(this.host, space.owner, live.def)),
		};
	}

	#data(access: SpaceAccess, id: string, asked: DataAsked): Promise<SpaceData> {
		return this.#read(async (tx, ask) => {
			const space = await access.open(tx, id);
			const { version, def } = await this.#definitions.live(tx, space);
			const at = this.#reading(access, space);
			const answers: [Id, QueryAnswer][] = [];
			const failed: Id[] = [];
			for (const [query, wanted] of queriesOf(def, asked))
				try {
					const answer = await ask((part) =>
						answerQuery(part, at, def, wanted),
					);
					answers.push([query, answer]);
				} catch (error) {
					this.host.logger.warn(
						{ ...errorKind(error), space: id, query },
						"a query of a Space failed",
					);
					failed.push(query);
				}
			return {
				version,
				rev: space.rev,
				answers: Object.fromEntries(answers),
				failed,
				sources: await this.#copies(tx, at, def),
			};
		});
	}

	#reading(access: SpaceAccess, { id, owner }: OpenSpace): Reading {
		return {
			...this.#telling,
			team: access.team,
			owner,
			space: id,
			now: new Date(),
			sources: this.options.sources,
		};
	}

	/** How old the host's copy is of each source the Space reads. */
	async #copies(
		tx: TransactionSQL,
		{ team, owner, zone }: Reading,
		def: SpaceDef,
	): Promise<SpaceData["sources"]> {
		const read = new Set([
			...Object.values(def.queries).flatMap(({ from, onDays }) =>
				[from, onDays?.from ?? ""].flatMap(
					(from) => sourceOf(from)?.source ?? [],
				),
			),
			...partsOf(def, "Numbers").flatMap(({ props }) => props.refresh ?? []),
		]);
		if (!read.size) return {};
		const rows: { source: string; at: Date }[] =
			await tx`SELECT source, max(at) AS at FROM web_space_series
			WHERE team_id = ${team} AND owner_id = ${owner} AND source = ANY(${tx.array([...read], "TEXT")})
			GROUP BY source`;
		return Object.fromEntries(
			[...read].map((source) => {
				const at =
					rows.find((row) => row.source === source)?.at.toISOString() ?? null;
				return [
					source,
					{
						name: this.options.sources[source]?.name ?? source,
						at,
						when: at === null ? "" : whenOf(at, zone),
					},
				];
			}),
		);
	}
}

function actOf(
	request: Request,
	record: string | undefined,
	action: string | undefined,
): Promise<RecordAct> {
	const { method } = request;
	if (record === undefined && method === "POST") return addInput(request);
	if (!isUuid(record)) throw missing();
	if (action === "restore" && method === "POST")
		return touchInput(request, "restore", record);
	if (action !== undefined) throw missing();
	if (method === "PATCH") return changeInput(request, record);
	if (method === "DELETE") return touchInput(request, "remove", record);
	throw missing();
}

/** The queries asked for, as the live definition has them; `days` only where a chart offers it. */
function queriesOf(def: SpaceDef, { queries, days }: DataAsked): [Id, Query][] {
	const all = Object.entries(def.queries);
	if (!queries) return all;
	const some = queries.map((id) => all.find(([known]) => known === id));
	return some.map((entry) => {
		if (!entry) throw new SpaceError("changed");
		const [id, query] = entry;
		if (days === undefined || days === query.days) return entry;
		if (!offersDays(def, id, days)) throw new SpaceError("changed");
		return [id, { ...query, days }];
	});
}
