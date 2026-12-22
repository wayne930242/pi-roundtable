import type { TransactionSQL } from "bun";
import type { ChannelKey, ConversationRegistry } from "pi-roundtable";
import type { Authenticated } from "../auth/authenticator.ts";
import type { ConsoleFeatures } from "../features.ts";
import { withExpiredFiles } from "../host/room-views.ts";
import { json } from "../http.ts";
import type { ResolvedOptions } from "../options.ts";
import { bad, notFound } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { type ArchivePolicy, archiveAccess } from "./archive-access.ts";
import type { FileDir } from "./files.ts";
import { PAGE_LIMIT, type RoomLog } from "./room-log.ts";
import type { Rooms } from "./rooms.ts";
import { type Search, SegmentLog, type Selection } from "./segment-log.ts";
import { workAccess } from "./work-access.ts";
import { originsOf, workPositions } from "./work-origins.ts";

export function sourceOptions(
	settings: ResolvedOptions,
	features: ConsoleFeatures | undefined,
	registry: Pick<ConversationRegistry, "get" | "lock"> | undefined,
) {
	const { archivedHistoryOwnerId: owner, exclude } = settings;
	const sourceVeto = async (key: ChannelKey, tx?: TransactionSQL) => {
		if (features?.party?.contains(key)) return () => true;
		if (tx && exclude && registry && !registry.lock) return () => true;
		const record =
			exclude &&
			(tx ? await registry?.lock?.(tx, key) : await registry?.get(key));
		return () => !!features?.party?.contains(key) || !!exclude?.(key, record);
	};
	const excluded = async (key: ChannelKey) => (await sourceVeto(key))();
	return {
		archivedHistory: owner ? { owner, excluded } : undefined,
		excluded,
		sourceVeto,
	};
}

export function segmentParameters(
	request: Request,
	room?: string,
	invalid = () => bad("Invalid archive request."),
	filters: readonly "current"[] = [],
): Search | (Selection & { room: string }) {
	const params = new URL(request.url).searchParams;
	const allowed =
		room !== undefined
			? ["generation", "segment", "message", "before", "after", "limit"]
			: ["query", "before", "cursor", "limit", ...filters];
	for (const key of params.keys()) {
		if (!allowed.includes(key) || params.getAll(key).length !== 1)
			throw invalid();
	}
	function id(key: string) {
		const value = params.get(key);
		if (value === null) return undefined;
		if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))
			throw invalid();
		return Number(value);
	}
	const limit = id("limit") ?? PAGE_LIMIT;
	if (limit > PAGE_LIMIT) throw invalid();
	if (room === undefined) {
		const query = params.get("query") ?? "";
		if (query.length > 1000 || query.includes("\0")) throw invalid();
		const cursor = params.get("cursor");
		if (cursor !== null && (!cursor || params.has("before"))) throw invalid();
		const current = params.get("current");
		if (current !== null && current !== "1") throw invalid();
		return {
			query,
			before: id("before"),
			cursor,
			limit,
			...(current && { current: true as const }),
		};
	}
	const generation = params.get("generation");
	const segment = id("segment");
	const cursors = (["message", "before", "after"] as const).filter((key) =>
		params.has(key),
	);
	if (
		!generation ||
		!/^[a-f0-9]{64}$/.test(generation) ||
		!segment ||
		cursors.length > 1
	)
		throw invalid();
	const cursor = cursors[0] ?? "message";
	return {
		room,
		generation,
		segment,
		cursor,
		id: id(cursor),
		limit,
	};
}

/** A read-only alternative to room resolution, never a room a socket can join or write. */
export class ArchivedHistory {
	readonly #log: SegmentLog;
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly policy: ArchivePolicy,
		private readonly activeRooms: Rooms,
		log: RoomLog,
		private readonly files: FileDir,
	) {
		this.#log = new SegmentLog(host.database, log);
	}

	async read(
		request: Request,
		admission: Authenticated,
		room?: string,
	): Promise<Response> {
		const access = archiveAccess(this.host, this.policy, request, admission);
		let work: ReturnType<typeof workAccess> | undefined;
		try {
			const input = segmentParameters(request, room);
			const { rooms, result, finish } = await this.#log.read(
				input,
				admission,
				(excluded) => access.scope(room, false, excluded),
			);
			const entries = "entries" in result ? result.entries : [result];
			const keys = [...new Set(entries.map((entry) => entry.room))];
			const origins = originsOf(rooms, keys);
			let current: typeof rooms;
			if (origins.size) {
				// A direct read initially authorized just the child. Resolve its origin
				// separately; it need not be a search hit or even on this endpoint.
				const scope = new Map(rooms);
				if (room !== undefined) {
					for (const [key, source] of await access.scope(origins, false))
						scope.set(key, source);
				}
				if (
					this.host.taskLedger &&
					this.host.agents.workSources &&
					[...origins].some((key) => !scope.has(key))
				) {
					work = workAccess(this.host, this.activeRooms, request, admission);
					for (const [key, source] of await work.scope()) {
						if (origins.has(key) && !scope.has(key)) scope.set(key, source);
					}
				}
				const state = await workPositions(
					scope,
					keys,
					work,
					access,
					room === undefined ? undefined : new Set([room, ...origins]),
				);
				current = state.archived;
				for (const entry of entries) {
					const { parent } = state.position(entry.room);
					if (parent) entry.parent = parent;
				}
			} else current = await access.scope(room, true);
			for (const original of rooms.values()) {
				if (current.get(original.room)?.generation !== original.generation)
					throw notFound();
			}
			finish?.(current);
			if ("messages" in result)
				result.messages = withExpiredFiles(result.messages, this.files);
			work?.veto();
			access.veto();
			return json(result);
		} finally {
			work?.close();
			access.close();
		}
	}
}
