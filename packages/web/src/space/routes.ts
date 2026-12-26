import type { Completions, HelperKind, TaskLedger } from "pi-roundtable";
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
import { type SpaceAccess, spaceAccess, spacesOf } from "./access.ts";
import { BuilderApi } from "./builder/routes.ts";
import { Definitions } from "./definitions.ts";
import { FrameTrials } from "./frame/trial-server.ts";
import { guestDesk } from "./guests/desk.ts";
import { spaceBuilder } from "./helper-kind.ts";
import {
	addInput,
	archivedInput,
	changeInput,
	dataInput,
	isUuid,
	pressInput,
	type RecordAct,
	touchInput,
} from "./input.ts";
import { SWEEP } from "./limits.ts";
import { OwnerRoutes } from "./owner-routes.ts";
import { partFrame } from "./part-frame.ts";
import { sourcesOf } from "./parts.ts";
import { restingFor } from "./people.ts";
import { type PressDesk, Presses } from "./press.ts";
import { RecordStore, type Telling } from "./records.ts";
import { SpaceError } from "./refusal.ts";
import { type Pressing, SpaceRuns } from "./runs.ts";
import { SpaceSchedules } from "./schedules.ts";
import { Shelving } from "./shelving.ts";
import { SpaceSources } from "./sources.ts";
import { SpaceSync } from "./sync.ts";
import { spaceTools } from "./tools.ts";
import type { Id } from "./types.ts";
import { SpaceViews } from "./views.ts";
import { wordsOf } from "./words.ts";

/** `api/spaces` and everything below it. */
export class SpaceApi {
	readonly sync: SpaceSync;
	readonly builder: BuilderApi;
	readonly helperKind?: HelperKind;
	readonly #linkOf: (id: string) => string;
	readonly #definitions: Definitions;
	readonly #telling: Telling;
	readonly #trials = new FrameTrials();
	readonly #desk: PressDesk;
	readonly #views: SpaceViews;
	readonly #owners: OwnerRoutes;
	#sweeper: ReturnType<typeof setInterval> | undefined;
	#sweeping: Promise<void> | undefined;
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
		const pages = `${host.origin}${host.mount}/${host.extras.routing === "path" ? "" : "#/"}space/`;
		this.#linkOf = (id) => pages + id;
		if (host.agents.team.helpersOn())
			this.helperKind = spaceBuilder(
				this.builder,
				this.#linkOf,
				host.presentation,
			);
		this.#telling = {
			zone: host.timeZone ?? "UTC",
			words: wordsOf(host.presentation),
		};
		const schedules = new SpaceSchedules(host);
		const shelving = new Shelving(
			host.database,
			this.#definitions,
			schedules,
			host.logger,
		);
		this.#desk = {
			sql: host.database,
			definitions: this.#definitions,
			shelving,
			sources: new SpaceSources(host, options.sources, (whose, source) => {
				this.#answered(whose, source).catch((error: unknown) =>
					host.logger.warn(errorKind(error), "a Space was not told"),
				);
			}),
			runs: new SpaceRuns(host, (owner, space) =>
				this.sync.changed([owner], space),
			),
			schedules,
			named: options.sources,
			presentation: host.presentation,
			knights: host,
		};
		this.#views = new SpaceViews(host, options, this.#desk, this.#telling);
		this.#owners = new OwnerRoutes({
			host,
			definitions: this.#definitions,
			views: this.#views,
			shelving,
			sync: this.sync,
		});
	}

	/** The guest listener receives this, never the general-purpose API. */
	guestDesk() {
		return guestDesk(
			{
				host: this.host,
				definitions: this.#definitions,
				views: this.#views,
				sync: this.sync,
			},
			this.#telling,
		);
	}

	/** Whether someone shares a Space with this person. */
	async seenBy(person: string): Promise<boolean> {
		const team = teamOf(this.host) ?? "";
		const resting = await restingFor(this.host, { team, me: person });
		const reach = { own: false, shared: { resting: () => resting } };
		const spaces = spacesOf(team, person, reach);
		return (await spaces.shared(this.host.database)).length > 0;
	}

	/** What knights work in the Spaces with. */
	tools() {
		return spaceTools({
			host: this.host,
			builder: this.helperKind?.name,
			definitions: this.#definitions,
			telling: this.#telling,
			sources: this.options.sources,
			linkOf: this.#linkOf,
			changed: (owner, space) => this.sync.changed([owner], space),
		});
	}

	/** What was begun goes on without a request, and after a restart. */
	start(): void {
		this.builder.runs.start();
		this.#sweep();
		this.#sweeper = setInterval(() => this.#sweep(), SWEEP.ms);
	}
	async stop(): Promise<void> {
		clearInterval(this.#sweeper);
		await Promise.all([
			this.#desk.sources.stop(),
			this.#sweeping,
			this.builder.runs.stop(),
		]);
	}
	/** Sees to what a request left undone, and to what nobody tells of; one look at a time. */
	#sweep(): void {
		if (this.#sweeping) return;
		const team = teamOf(this.host) ?? "";
		const looks = [this.#desk.shelving.finishAll(team), this.sync.rests(team)];
		this.#sweeping = Promise.all(
			looks.map((look) =>
				look.catch((error: unknown) =>
					this.host.logger.warn(
						errorKind(error),
						"a look at the Spaces failed",
					),
				),
			),
		).then(() => {
			this.#sweeping = undefined;
		});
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
			const pressing = {
				book: ownerBook(this.needs.ledger, admission),
				speaker: ownerSpeaker(admission),
				login: this.sync.login(request, admission),
			};
			const result =
				(await this.builder.route(request, parts, access, admission)) ??
				(await this.#owners.route(request, parts, access, pressing)) ??
				(await this.#route(request, parts, access, pressing));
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
		if (id === "frame-test") {
			// A custom part can stand in what others share with him as well.
			if (!access.owns && !(await access.shared(this.host.database)).length)
				throw missing();
			return this.#trial(method, [area, record, action], access);
		}
		if (id === undefined) {
			if (method !== "GET") throw missing();
			return json(await this.#views.shelf(access, archivedInput(url)));
		}
		if (method === "GET" && record === undefined) {
			if (area === undefined)
				return json(await this.#views.view(access, id, pressing));
			if (area === "data")
				return json(await this.#views.data(access, id, dataInput(url)));
		}
		if (method === "GET" && area === "frame" && record && !action)
			return partFrame(this.host.database, this.#definitions, access, {
				id,
				hash: record,
			});
		const pressed = area === "press" && method === "POST" && !record;
		if (area !== "records" && !pressed) throw missing();
		// The right comes before the form: a malformed request learns nothing of a Space it may not see.
		const space = await access.see(this.host.database, id);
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
		// Someone it is shared with adds, and does nothing else.
		if (space.right !== "owner" && (method !== "POST" || record))
			throw missing();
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
