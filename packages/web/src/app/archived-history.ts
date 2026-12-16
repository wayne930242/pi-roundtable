import type { ChannelKey, ConversationRegistry } from "pi-roundtable";
import type {
	ArchivedHistoryView,
	ArchivedMessagesView,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import type { ConsoleFeatures } from "../features.ts";
import { withExpiredFiles } from "../host/room-views.ts";
import { json } from "../http.ts";
import type { ResolvedOptions } from "../options.ts";
import { bad, notFound } from "./api-http.ts";
import {
	type ArchiveHost,
	type ArchivePolicy,
	archiveAccess,
} from "./archive-access.ts";
import type { FileDir } from "./files.ts";
import { PAGE_LIMIT, type RoomLog } from "./room-log.ts";
import { type Search, SegmentLog, type Selection } from "./segment-log.ts";

export function sourceOptions(
	settings: ResolvedOptions,
	features: ConsoleFeatures | undefined,
	registry: Pick<ConversationRegistry, "get"> | undefined,
) {
	const { archivedHistoryOwnerId: owner, exclude } = settings;
	const excluded = async (key: ChannelKey) =>
		!!features?.party?.contains(key) ||
		!!exclude?.(key, await registry?.get(key));
	return {
		archivedHistory: owner ? { owner, excluded } : undefined,
		excluded,
	};
}

export function segmentParameters(
	request: Request,
	room?: string,
	invalid = () => bad("Invalid archive request."),
): Search | (Selection & { room: string }) {
	const params = new URL(request.url).searchParams;
	const allowed =
		room !== undefined
			? ["generation", "segment", "message", "before", "after", "limit"]
			: ["query", "before", "cursor", "limit"];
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
		return { query, before: id("before"), cursor, limit };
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
		private readonly host: ArchiveHost,
		private readonly policy: ArchivePolicy,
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
		try {
			const input = segmentParameters(request, room);
			const rooms = await access.scope(room, false);
			let result: ArchivedHistoryView | ArchivedMessagesView;
			if ("room" in input) {
				const source = rooms.get(input.room);
				if (!source) throw notFound();
				result = await this.#log.page(source, input);
			} else result = await this.#log.search(rooms, input, admission);
			const current = await access.scope(room, true);
			for (const original of rooms.values()) {
				if (current.get(original.room)?.generation !== original.generation)
					throw notFound();
			}
			access.veto();
			if ("messages" in result)
				result.messages = withExpiredFiles(result.messages, this.files);
			return json(result);
		} finally {
			access.close();
		}
	}
}
