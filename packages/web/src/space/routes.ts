import type { Completions, TaskLedger } from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { ownerBook, ownerSpeaker } from "../app/owner-task.ts";
import type { Sockets } from "../app/sockets.ts";
import { missing } from "../app/task-http.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { teamOf } from "../pocket/access.ts";
import { errorKind } from "../pocket/error-kind.ts";
import { hiddenPocket as hidden } from "../pocket/routes.ts";
import type { Scope } from "../pocket/store.ts";
import {
	type OpenSpace,
	type SpaceAccess,
	spaceAccess,
	spacesOf,
} from "./access.ts";
import type {
	SpaceCard,
	SpaceData,
	SpacesView,
	SpaceView,
} from "./api-types.ts";
import { around } from "./around.ts";
import { BuilderApi } from "./builder/routes.ts";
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
	pressInput,
	type RecordAct,
	touchInput,
} from "./input.ts";
import { offersDays, sourcesOf } from "./parts.ts";
import { type PressDesk, Presses } from "./press.ts";
import { answerQuery, type Reading } from "./query.ts";
import { type Ask, readAtOnce } from "./reading.ts";
import { RecordStore, type Telling } from "./records.ts";
import { SpaceError } from "./refusal.ts";
import { type Pressing, SpaceRuns } from "./runs.ts";
import { SpaceSchedules } from "./schedules.ts";
import { SpaceSources } from "./sources.ts";
import { SpaceSync } from "./sync.ts";
import { spaceTools } from "./tools.ts";
import type { Id, Query, QueryAnswer, SpaceDef } from "./types.ts";
import { wordsOf } from "./words.ts";

/** `api/spaces` and everything below it. */
export class SpaceApi {
	readonly sync: SpaceSync;
	readonly builder: BuilderApi;
	readonly #definitions: Definitions;
	readonly #telling: Telling;
	readonly #trials = new FrameTrials();
	readonly #desk: PressDesk;
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly options: NonNullable<OwnerAppOptions["spaces"]>,
		private readonly needs: { ledger: TaskLedger; completions: Completions },
		sockets: Sockets,
	) {
		this.sync = new SpaceSync(host, sockets);
		this.#definitions = new Definitions(() => teamOf(host), host.logger);
		this.builder = new BuilderApi({
			app: host,
			options,
			completions: needs.completions,
			definitions: this.#definitions,
			sync: this.sync,
		});
		this.#telling = {
			zone: host.timeZone ?? "UTC",
			words: wordsOf(host.presentation),
		};
		this.#desk = {
			sql: host.database,
			definitions: this.#definitions,
			sources: new SpaceSources(host, options.sources, (whose, source) => {
				this.#answered(whose, source).catch((error: unknown) =>
					host.logger.warn(errorKind(error), "a Space was not told"),
				);
			}),
			runs: new SpaceRuns(host, (owner, space) =>
				this.sync.changed([owner], space),
			),
			schedules: new SpaceSchedules(host),
			named: options.sources,
			presentation: host.presentation,
			knights: host,
		};
	}

	/** What knights work in the Spaces with. */
	tools() {
		const { host } = this;
		const pages = `${host.origin}${host.mount}/${host.extras.routing === "path" ? "" : "#/"}space/`;
		return spaceTools({
			host,
			definitions: this.#definitions,
			telling: this.#telling,
			sources: this.options.sources,
			linkOf: (id) => pages + id,
			changed: (owner, space) => this.sync.changed([owner], space),
		});
	}

	/** What the Builder does goes on without a request, and after a restart. */
	start(): void {
		this.builder.runs.start();
	}
	stop(): Promise<void> {
		this.#desk.sources.stop();
		return this.builder.runs.stop();
	}

	/** Tells every Space of this person that shows numbers of the source. */
	async #answered({ team, owner }: Scope, source: Id): Promise<void> {
		const { database } = this.host;
		for (const space of await spacesOf(team, owner).all(database, false)) {
			const live = await this.#definitions
				.live(database, space)
				.catch(() => undefined);
			if (live && sourcesOf(live.def).has(source))
				this.sync.changed([owner], space.id);
		}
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
				(await this.#route(request, parts, access, {
					book: ownerBook(this.needs.ledger, admission),
					speaker: ownerSpeaker(admission),
					login: this.sync.login(request, admission),
				}));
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
		pressing: Pressing,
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
			if (area === undefined)
				return json(await this.#view(access, id, pressing));
			if (area === "data")
				return json(await this.#data(access, id, dataInput(url)));
		}
		const pressed = area === "press" && method === "POST" && !record;
		if (area !== "records" && !pressed) throw missing();
		// The right comes before the form: a malformed request learns nothing of a Space it may not see.
		const space = await access.open(this.host.database, id);
		if (pressed) {
			if (space.right !== "owner") throw missing();
			const ask = await pressInput(request);
			await access.recheck();
			const done = await new Presses(this.#desk, access, pressing).press(
				id,
				ask,
			);
			this.sync.changed([access.me], id);
			return json(done);
		}
		const act = await actOf(request, record, action);
		await access.recheck();
		const { saved, again } = await new RecordStore(
			this.host.database,
			access,
			{ id: access.me, name: access.name, via: "page" },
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
		return readAtOnce(this.host.database, async (tx, ask) => {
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

	async #view(
		access: SpaceAccess,
		id: string,
		{ book }: Pressing,
	): Promise<SpaceView> {
		const { space, live } = await readAtOnce(this.host.database, async (tx) => {
			const space = await access.open(tx, id);
			return { space, live: await this.#definitions.live(tx, space) };
		});
		const { schedules, runs } = this.#desk;
		const whose = { team: access.team, owner: space.owner };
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
			...(await around(this.host, schedules, space.owner, live.def)),
			// A task is on its owner's board, and nobody else hears of it.
			...(space.right === "owner" && {
				runs: Object.fromEntries(
					[...(await runs.follow(whose, id, book))].map(([el, { run }]) => [
						el,
						run,
					]),
				),
			}),
		};
	}

	async #data(
		access: SpaceAccess,
		id: string,
		asked: DataAsked,
	): Promise<SpaceData> {
		const { sources } = this.#desk;
		const whose = { team: access.team, owner: access.me };
		const { data, mine } = await readAtOnce(
			this.host.database,
			async (tx, ask) => {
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
				const data: SpaceData = {
					version,
					rev: space.rev,
					answers: Object.fromEntries(answers),
					failed,
					sources: await sources.copies(
						tx,
						{ team: access.team, owner: space.owner },
						sourcesOf(def),
					),
				};
				return { data, mine: space.right === "owner" && !space.archivedAt };
			},
		);
		// Only its owner's visit asks a source, and he has his answer before the source has.
		return mine
			? { ...data, sources: await sources.refreshOld(whose, data.sources) }
			: data;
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
