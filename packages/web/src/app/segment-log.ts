import type { SQL } from "bun";
import type {
	ArchivedHistoryView,
	ArchivedMessagesView,
	ArchivedSegment,
	RoomKind,
} from "../api-types.ts";
import { START_OVER_TEXT } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { notFound } from "./api-http.ts";
import type { RoomLog, RoomMessageRow } from "./room-log.ts";
import {
	SearchCursors,
	type SearchPosition,
	searchContext,
	searchScope,
} from "./search-cursor.ts";

export interface SegmentRoom {
	kind?: RoomKind;
	origin?: string | null;
	/** Threads keep their exact creation timestamp separate from the rounded log bound. */
	opened?: string;
	name: string;
	room: string;
	displayName: string;
	helper: boolean;
	generation: string;
	/** PostgreSQL's timestamp text, not a Date rounded to milliseconds. */
	born: string;
}

interface Hit {
	room: string;
	segment: string;
	id: string;
	created_at: Date;
	preview: string;
	pending: string;
	updating: string;
	cutoff: string;
}

export interface Search {
	query: string;
	before: number | undefined;
	cursor: string | null;
	limit: number;
}

export interface Selection {
	generation: string;
	segment: number;
	limit: number;
	cursor: "message" | "before" | "after";
	id: number | undefined;
}

function messageId(id: string | number | bigint): number {
	const n = Number(id);
	if (!Number.isSafeInteger(n) || n < 1) throw notFound();
	return n;
}

/** Reads only the room generations already authorized by the caller. */
export class SegmentLog {
	readonly #cursors = new SearchCursors();

	constructor(
		private readonly sql: SQL,
		private readonly log: Pick<RoomLog, "decodePage">,
	) {}

	/** The initial segment has no start line. Both it and later segments keep a stable id
	 * without using the next divider (which does not yet exist for the last segment). */
	#segments(rooms: SegmentRoom[], position?: SearchPosition) {
		const scope = JSON.stringify(
			rooms.map(({ room, born, name, displayName, kind }) => ({
				room,
				born,
				name: kind === "thread" ? null : name,
				label: displayName,
			})),
		);
		return this.sql`WITH marked AS NOT MATERIALIZED (
			SELECT m.id, m.room, m.created_at, m.text, m.xmax AS changing, a.name, a.label,
				(m.kind = 'system' AND m.text = ${START_OVER_TEXT}) AS divider
			FROM jsonb_to_recordset(${scope}::text::jsonb) AS a(room text, born timestamptz, name text, label text)
			JOIN web_room_messages m ON m.room = a.room AND m.created_at >= a.born
			${
				position
					? this.sql`AND m.id <= ${position.high} AND
				(m.xmin <> ALL(${position.pending}::xid[]) OR m.id = ANY(${position.updating}::bigint[]))`
					: this.sql``
			}
		), divided AS (
			SELECT *, count(*) FILTER (WHERE divider) OVER (PARTITION BY room ORDER BY id) AS part
			FROM marked
		), segments AS (
			SELECT *, min(id) OVER same AS segment, max(id) OVER same AS last_id
			FROM divided WHERE NOT divider WINDOW same AS (PARTITION BY room, part)
		)`;
	}

	/** Check all links on a board in one read. Never fetch file metadata, other messages
	 * or even the selected body for a branch. A message id is unique across rooms. */
	async linked(
		rooms: ReadonlyMap<string, SegmentRoom>,
		links: ArchivedSegment[],
		selection?: { message: number; text: string },
	) {
		const used = new Map<string, SegmentRoom>();
		for (const { room, generation } of links) {
			const source = rooms.get(room);
			if (source?.generation === generation) used.set(room, source);
		}
		const found = new Map<number, string>();
		if (!used.size) return found;
		const rows: { room: string; segment: string }[] = await this.sql`
			${this.#segments([...used.values()])}
			SELECT room, segment FROM segments
			WHERE segment IN ${this.sql(links.map((link) => link.segment))}
			AND ${selection ? this.sql`id=${selection.message} AND strpos(text,${selection.text})>0` : this.sql`id=segment`}`;
		for (const row of rows) found.set(messageId(row.segment), row.room);
		return found;
	}

	async search(
		rooms: ReadonlyMap<string, SegmentRoom>,
		{ query, before: legacy, cursor, limit }: Search,
		admission: Authenticated,
	): Promise<ArchivedHistoryView> {
		const context = searchContext(admission, query);
		const position =
			cursor === null ? undefined : this.#cursors.read(context, cursor);
		const { sources, scope } = searchScope(rooms, position);
		const before = position?.before ?? legacy;
		// Apply the original high-water mark before segmentation and DISTINCT. Also
		// exclude pending inserts with lower sequence ids. A visible row being updated
		// by such a transaction has its xid in xmax; keep that row even when its new
		// version acquires the pending xmin. Sequence reservations without an assigned
		// xid yet are not visible to pg_snapshot_xip. This is not a snapshot of edits.
		const rows: Hit[] = await this.sql`
			${this.#segments(sources, position)}, hits AS (
				SELECT *, strpos(lower(text), lower(${query})) AS pos FROM segments
			), newest AS (
				SELECT DISTINCT ON (segment) room, segment, id, created_at,
					substr(text, greatest(1, pos - 60), 240) AS preview
				FROM hits WHERE pos > 0 OR strpos(lower(name), lower(${query})) > 0
					OR strpos(lower(label), lower(${query})) > 0
				ORDER BY segment, id DESC
			), pending AS (
				SELECT (x::text::bigint % 4294967296)::text::xid AS xid
				FROM pg_snapshot_xip(pg_current_snapshot()) x WHERE ${before === undefined}
			)
			SELECT *, to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff,
				ARRAY(SELECT xid FROM pending)::text AS pending,
				CASE WHEN EXISTS (SELECT 1 FROM pending) THEN
					ARRAY(SELECT m.id FROM marked m JOIN pending p ON p.xid = m.changing)::text
				ELSE '{}' END AS updating
			FROM newest WHERE (${before ?? null}::bigint IS NULL OR id <= ${before ?? null})
			ORDER BY id DESC LIMIT ${limit + 2}`;
		// A cursor must itself be a hit in this authorized search, not an arbitrary id.
		if (before !== undefined && Number(rows.shift()?.id) !== before)
			throw notFound();
		const first = rows[0];
		const last = rows[limit - 1];
		const more = rows.length > limit;
		// A bare legacy before has no first-page bound. Never silently switch that walk
		// to a different snapshot halfway through it.
		const next =
			legacy === undefined && more && first && last
				? this.#cursors.issue(context, {
						before: messageId(last.id),
						high: position?.high ?? messageId(first.id),
						pending: position?.pending ?? first.pending,
						updating: position?.updating ?? first.updating,
						cutoff: position?.cutoff ?? first.cutoff,
						scope,
						expires:
							position?.expires ??
							Math.min(
								Date.now() + 15 * 60_000,
								admission.expiresAt?.getTime() ?? Infinity,
							),
					})
				: undefined;
		return {
			entries: rows.slice(0, limit).map((row) => {
				const source = rooms.get(row.room);
				if (!source) throw notFound();
				return {
					room: row.room,
					name: source.name,
					displayName: source.displayName,
					helper: source.helper,
					readOnly: true,
					generation: source.generation,
					segment: messageId(row.segment),
					message: messageId(row.id),
					preview: row.preview,
					at: row.created_at.toISOString(),
				};
			}),
			more,
			...(next && { cursor: next }),
		};
	}

	async page(
		source: SegmentRoom,
		{ generation, segment, cursor, id, limit }: Selection,
	): Promise<ArchivedMessagesView> {
		if (generation !== source.generation) throw notFound();
		const forward = cursor === "after";
		// Include the anchor in the same snapshot as the page to prove it belongs to this segment.
		const rows: (RoomMessageRow & { last_id: string })[] = await this.sql`
			${this.#segments([source])}
			SELECT m.*, s.last_id FROM segments s JOIN web_room_messages m USING (room, id)
			WHERE s.segment = ${segment} AND (${id ?? null}::bigint IS NULL OR
				${forward ? this.sql`s.id >= ${id ?? null}` : this.sql`s.id <= ${id ?? null}`})
			ORDER BY ${forward ? this.sql`s.id ASC` : this.sql`s.id DESC`} LIMIT ${limit + 1}`;
		const anchor = rows[0];
		if (!anchor || (id !== undefined && messageId(anchor.id) !== id))
			throw notFound();
		if (cursor !== "message") rows.shift();
		const page = rows.slice(0, limit);
		if (!forward) page.reverse();
		return {
			room: source.room,
			generation,
			segment,
			readOnly: true,
			messages: await this.log.decodePage(page),
			more:
				messageId(page[0]?.id ?? anchor.id) > segment ||
				(forward && !page.length),
			newer:
				messageId(page.at(-1)?.id ?? anchor.id) < messageId(anchor.last_id) ||
				(cursor === "before" && !page.length),
		};
	}
}
