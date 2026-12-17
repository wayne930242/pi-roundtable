import type { TransactionSQL } from "bun";
import {
	START_OVER_TEXT,
	type WorkReceiver,
	type WorkReceiversView,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { notFound } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { segmentParameters } from "./archived-history.ts";
import { ReceiverSnapshots } from "./receiver-snapshots.ts";
import type { Rooms } from "./rooms.ts";
import { SearchCursors, searchContext, searchScope } from "./search-cursor.ts";
import { invalid } from "./task-http.ts";
import { type WorkRoom, workAccess } from "./work-access.ts";
import { workReports } from "./work-reports.ts";

interface ReceiverPosition {
	after: string;
	snapshot: string;
	scope: string;
	cutoff: string;
	expires: number;
}

function destinations(
	scope: ReadonlyMap<string, WorkRoom>,
	cutoff: string,
	generations?: ReadonlySet<string>,
) {
	return new Map(
		[...scope].filter(
			([, source]) =>
				source.kind !== "thread" &&
				source.born <= cutoff &&
				(!generations || generations.has(source.generation)),
		),
	);
}

interface EmptyRoom {
	room: string;
}

/** Check the latest row in this generation, not the last nonempty segment. Use the
 * final grant snapshot so a first report during reauthentication wins. A live keyset
 * still works if the previous page's last room has since received a message. */
async function emptyRooms(
	tx: TransactionSQL,
	candidates: { room: string; born: string }[],
	after: string,
	limit: number,
): Promise<EmptyRoom[]> {
	if (!candidates.length) return [];
	return tx`
		SELECT r.room
		FROM jsonb_to_recordset(${JSON.stringify(candidates)}::text::jsonb) AS r(room text, born timestamptz)
		WHERE r.room COLLATE "C" > ${after} AND COALESCE((
			SELECT m.kind='system' AND m.text=${START_OVER_TEXT}
			FROM web_room_messages m WHERE m.room=r.room AND m.created_at >= r.born
			ORDER BY m.id DESC LIMIT 1
		), true)
		ORDER BY r.room COLLATE "C" LIMIT ${limit + 1}`;
}

/** An empty report destination has no message id, bookmark, branch or send operation. */
export class WorkReceivers {
	readonly #cursors = new SearchCursors<ReceiverPosition>();
	readonly #snapshots = new ReceiverSnapshots();

	constructor(
		private readonly host: OwnerAppOptions,
		private readonly rooms: Rooms,
	) {}

	async read(request: Request, admission: Authenticated): Promise<Response> {
		const access = workAccess(this.host, this.rooms, request, admission);
		try {
			const input = segmentParameters(request, undefined, invalid);
			if ("room" in input || input.before !== undefined) throw invalid();
			const { query, cursor, limit } = input;
			const context = searchContext(admission, query);
			const position =
				cursor === null ? undefined : this.#cursors.read(context, cursor);
			// Pin room births before either grant read, even when no empty room is returned.
			const cutoff: string =
				position?.cutoff ??
				(
					await this.host.database`
				SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff`
				)[0].cutoff;
			// A transaction can start before the cutoff but commit after the first
			// grant read. Restrict both live reads to the generations seen then.
			const original = destinations(
				await access.scope(),
				cutoff,
				position && this.#snapshots.read(position.snapshot),
			);
			const { sources, scope } = searchScope(original, position);
			const schedules = await workReports(
				this.host,
				original,
				new Set(sources.map(({ room }) => room)),
			);
			const needle = query.toLowerCase();
			const matches = (value: string) => value.toLowerCase().includes(needle);
			const candidates = sources.flatMap(
				({ room, born, name, displayName }) => {
					const reports = schedules.get(room);
					if (
						!reports ||
						!(
							matches(name) ||
							matches(displayName) ||
							reports.some(({ title }) => matches(title))
						)
					)
						return [];
					return [{ room, born }];
				},
			);
			let rows: EmptyRoom[] = [];
			const live = await access.scope(async (tx) => {
				rows = await emptyRooms(tx, candidates, position?.after ?? "", limit);
			});
			// Re-read after the await: the walk may have expired or been evicted.
			const generations = position
				? this.#snapshots.read(position.snapshot)
				: new Set(sources.map(({ generation }) => generation));
			const fresh = destinations(live, cutoff, generations);
			// Even an unreturned room may have affected the continuation.
			if (searchScope(fresh).scope !== scope) throw notFound();
			const entries = rows.slice(0, limit).map(({ room }): WorkReceiver => {
				const source = fresh.get(room);
				const list = schedules.get(room);
				if (!source || source.kind === "thread" || !list) throw notFound();
				const { kind, generation, name, displayName, helper } = source;
				return {
					room,
					generation,
					name,
					displayName,
					kind,
					helper,
					readOnly: true,
					schedules: list,
				};
			});
			const last = rows[limit - 1];
			const more = rows.length > limit;
			let next: string | undefined;
			if (more && last) {
				const expires =
					position?.expires ??
					Math.min(
						Date.now() + 15 * 60_000,
						admission.expiresAt?.getTime() ?? Infinity,
					);
				const snapshot =
					position?.snapshot ?? this.#snapshots.save(generations, expires);
				next = this.#cursors.issue(context, {
					after: last.room,
					scope,
					cutoff,
					snapshot,
					expires,
				});
			}
			access.veto();
			return json({
				entries,
				more,
				...(next && { cursor: next }),
			} satisfies WorkReceiversView);
		} finally {
			access.close();
		}
	}
}
