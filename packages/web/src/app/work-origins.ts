import type { TransactionSQL } from "bun";
import { type ArchivedSegment, START_OVER_TEXT } from "../api-types.ts";
import { notFound } from "./api-http.ts";
import type { archiveAccess } from "./archive-access.ts";
import type { SegmentRoom } from "./segment-log.ts";
import type { WorkRoom, workAccess } from "./work-access.ts";

type Scope = ReadonlyMap<string, SegmentRoom>;
type ArchiveAccess = ReturnType<typeof archiveAccess>;

export function originsOf(scope: Scope, keys: string[]) {
	const origins = new Set<string>();
	for (const key of keys) {
		const origin = scope.get(key)?.origin;
		if (origin && origin !== key) origins.add(origin);
	}
	return origins;
}

interface Position {
	room: string;
	divider: string | null;
	parent_segment: string | null;
}

/** A segment is its first message by id, NOT the first message whose clock is early
 * enough. A reset simultaneous with creation, crossed boundaries or an empty segment
 * gives no evidence. Never pass a newer generation or a guessed room to this query. */
async function positions(tx: TransactionSQL, scope: Scope, keys: string[]) {
	const selected = keys.map((room) => {
		const source = scope.get(room);
		if (!source) throw notFound();
		const born = source.opened ?? source.born;
		const parent = source.origin ? scope.get(source.origin) : undefined;
		return {
			room,
			born,
			log_born: source.born,
			...(parent &&
				(parent.opened ?? parent.born) < born && {
					parent: parent.room,
					parent_born: parent.born,
				}),
		};
	});
	const rows: Position[] = await tx`
		SELECT s.room,
			(SELECT max(id) FROM web_room_history WHERE room=s.room AND kind='system'
				AND created_at >= s.log_born AND text=${START_OVER_TEXT}) AS divider,
			CASE WHEN first.created_at < s.born AND NOT bounds.tied AND NOT EXISTS (
				SELECT 1 FROM web_purged_segments p
				WHERE p.room=s.parent AND p.starts<=s.born AND s.born<p.ends
			) THEN first.id END AS parent_segment
		FROM jsonb_to_recordset(${JSON.stringify(selected)}::text::jsonb)
			AS s(room text, born timestamptz, log_born timestamptz, parent text, parent_born timestamptz)
		CROSS JOIN LATERAL (
			SELECT max(id) FILTER (WHERE created_at < s.born) AS start_id,
				min(id) FILTER (WHERE created_at > s.born) AS end_id,
				coalesce(bool_or(created_at = s.born), false) AS tied
			FROM web_room_history WHERE room=s.parent AND created_at >= s.parent_born
				AND kind='system' AND text=${START_OVER_TEXT}
		) bounds
		LEFT JOIN LATERAL (
			SELECT id, created_at FROM web_room_messages WHERE room=s.parent AND created_at >= s.parent_born
				AND id > coalesce(bounds.start_id,0) AND (bounds.end_id IS NULL OR id < bounds.end_id)
			ORDER BY id LIMIT 1
		) first ON true`;
	return new Map(rows.map((row) => [row.room, row]));
}

/** Keep the two read grants separate. Only the position lookup sees their union;
 * it never affects search hits, paging, room resolution or the ability to post. */
export async function workPositions(
	scope: Scope,
	keys: string[],
	work: ReturnType<typeof workAccess> | undefined,
	archive?: ArchiveAccess,
	archiveKeys?: ReadonlySet<string>,
) {
	let archived = new Map<string, SegmentRoom>();
	let active = new Map<string, WorkRoom>();
	let state = new Map<string, Position>();
	async function locate(tx: TransactionSQL) {
		state = await positions(tx, scope, keys);
	}
	if (work) {
		let read: Awaited<ReturnType<ArchiveAccess["prepare"]>> | undefined;
		active = await work.scope(
			async (tx) => {
				if (read) archived = await read(tx);
				await locate(tx);
			},
			{
				beforeSnapshot: async () => {
					read = await archive?.prepare(archiveKeys);
				},
			},
		);
	} else if (archive) archived = await archive.scope(archiveKeys, locate);
	work?.veto();
	archive?.veto();
	function position(room: string) {
		const row = state.get(room);
		const source = scope.get(room);
		if (!row || !source) throw notFound();
		const current = active.get(room) ?? archived.get(room);
		const origin = source.origin;
		const segment = Number(row.parent_segment);
		let parent: ArchivedSegment | undefined;
		if (
			origin &&
			current?.origin === origin &&
			Number.isSafeInteger(segment) &&
			segment > 0
		) {
			const target = active.get(origin) ?? archived.get(origin);
			if (target && scope.get(origin)?.generation === target.generation)
				parent = { room: origin, generation: target.generation, segment };
		}
		return { divider: Number(row.divider), parent };
	}
	return { active, archived, position };
}
