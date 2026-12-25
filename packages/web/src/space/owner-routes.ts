import type { SQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import { json } from "../http.ts";
import type { SpaceAccess } from "./access.ts";
import type { Definitions } from "./definitions.ts";
import { guestList, guestRoute } from "./guests/routes.ts";
import { isGuest } from "./guests/store.ts";
import { dataInput, isUuid, read, requestId } from "./input.ts";
import { LIMITS } from "./limits.ts";
import {
	grantsOf,
	nameOf,
	restingShare,
	sharedWith,
	whoSignsIn,
} from "./people.ts";
import { badRequest, SpaceError } from "./refusal.ts";
import type { Pressing } from "./runs.ts";
import type {
	NameAsk,
	SharePerson,
	SharesView,
	SpaceNow,
	SpaceShared,
} from "./share-types.ts";
import { ShareStore } from "./shares.ts";
import type { Shelving } from "./shelving.ts";
import { SpaceStore } from "./store.ts";
import type { SpaceSync } from "./sync.ts";
import type { SpaceViews } from "./views.ts";

/** What these routes work with. */
export interface OwnerDesk {
	host: OwnerAppOptions;
	definitions: Definitions;
	views: SpaceViews;
	shelving: Shelving;
	sync: SpaceSync;
}

const AREAS: ReadonlySet<unknown> = new Set([
	"seen",
	"shares",
	"archive",
	"restore",
	"name",
]);

/** What an owner does with a Space as a whole: who sees it, what it is called, and putting it away. */
export class OwnerRoutes {
	constructor(private readonly desk: OwnerDesk) {}

	get #sql(): SQL {
		return this.desk.host.database;
	}

	/** Undefined for a path that is not one of these. */
	async route(
		request: Request,
		parts: readonly (string | undefined)[],
		access: SpaceAccess,
		pressing: Pressing,
	): Promise<Response | undefined> {
		const [id, area, item, ...rest] = parts;
		if (id === "guests" || area === "guests")
			return guestRoute(this.desk, request, parts, access);
		if (!AREAS.has(area)) return undefined;
		// The right comes before the form, as everywhere below a Space.
		if (!access.owns || !isUuid(id) || rest.length) throw missing();
		await access.open(this.#sql, id);
		const { method } = request;
		if (area === "seen" && method === "GET")
			return this.#seen(request, access, id, { item, pressing });
		if (area === "shares") return this.#shares(request, access, id, item);
		if (item !== undefined) throw missing();
		if (area === "name" && method === "PATCH")
			return this.#name(request, access, id);
		if (area === "archive" && method === "POST")
			return this.#archive(request, access, id);
		if (area === "restore" && method === "POST")
			return this.#restore(request, access, id);
		throw missing();
	}

	async #seen(
		request: Request,
		access: SpaceAccess,
		id: string,
		{ item, pressing }: { item: string | undefined; pressing: Pressing },
	): Promise<Response> {
		const { views } = this.desk;
		if (item === undefined)
			return json(await views.view(access, id, pressing, true));
		if (item !== "data") throw missing();
		return json(await views.data(access, id, dataInput(request.url), true));
	}

	async #shares(
		request: Request,
		access: SpaceAccess,
		id: string,
		person: string | undefined,
	): Promise<Response> {
		const { method } = request;
		if (person === undefined) {
			if (method !== "GET") throw missing();
			return json(await this.#people(access, id));
		}
		const sees = method === "PUT";
		if (!sees && method !== "DELETE") throw missing();
		const act = await onceInput(request);
		if (person.includes("\0") || !person.isWellFormed()) throw missing();
		if (sees) {
			const known = await whoSignsIn(this.desk.host, access);
			if (!known.some((one) => one.id === person)) throw new SpaceError("gone");
		}
		await access.recheck();
		const store = new ShareStore(this.#sql, access);
		const { again, ended, ...now } = await store.set(id, { person, sees }, act);
		// One who never saw it hears nothing, not even that there is such a Space.
		if (ended) this.desk.sync.stopped([person], id);
		if (!again) this.desk.sync.changed([access.me], id);
		const people = await sharedWith(this.desk.host, access, now.people);
		const told: SpaceShared = {
			...(await this.#named({ ...now, people })),
			sees: people.includes(person),
			...(isGuest(person) && { shared: now.people.includes(person) }),
		};
		return json(told);
	}
	async #standing<T extends SpaceNow>(access: SpaceAccess, now: T): Promise<T> {
		const people = await sharedWith(this.desk.host, access, now.people);
		return this.#named({ ...now, people });
	}
	/** The same answer with who sees the Space by name. */
	async #named<T extends SpaceNow>(now: T): Promise<T> {
		const names = now.people.map((one) => nameOf(this.desk.host, one));
		return { ...now, people: await Promise.all(names) };
	}

	/** One who sees it stays in the list when he cannot sign in any more: it can still be stopped. */
	async #people(access: SpaceAccess, id: string): Promise<SharesView> {
		const { host } = this.desk;
		const invited = host.spaces?.guests
			? await guestList(this.#sql, access, host.spaces.guests, id)
			: undefined;
		const grants = (
			await grantsOf(this.#sql, access.team, id, "revoke")
		).filter((person) => !isGuest(person));
		// list() reads current account status. A single principal lookup may be cached.
		const all = await host.identity.list();
		const known = await whoSignsIn(host, access, all);
		const others = known.filter(
			(one) => !isGuest(one.id) && !grants.includes(one.id),
		);
		const granted = async (id: string): Promise<SharePerson> => {
			const resting = await restingShare(
				host,
				access,
				all.find((p) => p.id === id),
			);
			return {
				id,
				name: await nameOf(host, id),
				...(resting ? { resting } : { sees: true as const }),
			};
		};
		return {
			...(invited && { guests: invited.guests }),
			people: await Promise.all([
				...grants.map(granted),
				...(invited?.people.filter((one) => one.guest.shared) ?? []),
				...(invited?.people.filter((one) => !one.guest.shared) ?? []),
				...others.map(async ({ id }) => ({ id, name: await nameOf(host, id) })),
			]),
		};
	}

	async #name(
		request: Request,
		access: SpaceAccess,
		id: string,
	): Promise<Response> {
		const { host, definitions, sync } = this.desk;
		const act = await nameInput(request);
		await access.recheck();
		const store = new SpaceStore(host.database, access, definitions);
		const { again, ...done } = await store.save(id, { do: "name", ...act });
		if (!again) {
			sync.changed([access.me], id);
			// A plan that was open went with the old name.
			sync.talked(access.me, id);
		}
		return json(done);
	}

	async #archive(
		request: Request,
		access: SpaceAccess,
		id: string,
	): Promise<Response> {
		const { shelving, sync } = this.desk;
		const act = await onceInput(request);
		await access.recheck();
		const now = await shelving.archive(access, id, act, (people) => {
			sync.stopped(people, id);
			sync.changed([access.me], id);
		});
		// By now its schedules stand as they are told of.
		sync.changed([access.me], id);
		return json(await this.#standing(access, now));
	}

	async #restore(
		request: Request,
		access: SpaceAccess,
		id: string,
	): Promise<Response> {
		const { shelving, sync } = this.desk;
		const body = await read(request, "requestId", "undo");
		const act = {
			requestId: requestId(body.requestId),
			undo: body.undo === undefined ? undefined : requestId(body.undo),
		};
		await access.recheck();
		const now = await shelving.restore(access, id, act);
		sync.changed([access.me], id);
		return json(await this.#standing(access, now));
	}
}

const onceInput = async (request: Request): Promise<string> =>
	requestId((await read(request, "requestId")).requestId);

const CONTROL = /\p{Cc}/u;
/** A name on one line, without the spaces around it. */
async function nameInput(request: Request): Promise<NameAsk> {
	const body = await read(request, "requestId", "name");
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (name === "" || !name.isWellFormed() || CONTROL.test(name))
		throw badRequest();
	if ([...name].length > LIMITS.name) throw new SpaceError("too_long");
	return { requestId: requestId(body.requestId), name };
}
