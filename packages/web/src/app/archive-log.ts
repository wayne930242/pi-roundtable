import type { SQL } from "bun";
import type {
	ArchivedHistoryView,
	ArchivedMessagesView,
} from "../api-types.ts";
import { START_OVER_TEXT } from "../api-types.ts";
import { notFound } from "./api-http.ts";
import type { RoomLog, RoomMessageRow } from "./room-log.ts";

export interface ArchiveRoom {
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
}

export interface Search {
	query: string;
	before: number | undefined;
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

/** Only owner-visible, archived definitions enter these reads. Never resolve a live room. */
export class ArchiveLog {
	constructor(
		private readonly sql: SQL,
		private readonly log: Pick<RoomLog, "decodePage">,
	) {}

	/** The initial segment has no start line. Both it and later segments keep a stable id
	 * without using the next divider (which does not yet exist for the last segment). */
	#segments(rooms: ArchiveRoom[]) {
		const scope = JSON.stringify(
			rooms.map(({ room, born, name, displayName }) => ({
				room,
				born,
				name,
				label: displayName,
			})),
		);
		return this.sql`WITH marked AS (
			SELECT m.id, m.room, m.created_at, m.text, a.name, a.label,
				(m.kind = 'system' AND m.text = ${START_OVER_TEXT}) AS divider
			FROM jsonb_to_recordset(${scope}::text::jsonb) AS a(room text, born timestamptz, name text, label text)
			JOIN web_room_messages m ON m.room = a.room AND m.created_at >= a.born
		), divided AS (
			SELECT *, count(*) FILTER (WHERE divider) OVER (PARTITION BY room ORDER BY id) AS part
			FROM marked
		), segments AS (
			SELECT *, min(id) OVER same AS segment, max(id) OVER same AS last_id
			FROM divided WHERE NOT divider WINDOW same AS (PARTITION BY room, part)
		)`;
	}

	async search(
		rooms: Map<string, ArchiveRoom>,
		{ query, before, limit }: Search,
	): Promise<ArchivedHistoryView> {
		const rows: Hit[] = await this.sql`
			${this.#segments([...rooms.values()])}, hits AS (
				SELECT *, strpos(lower(text), lower(${query})) AS pos FROM segments
			), newest AS (
				SELECT DISTINCT ON (segment) room, segment, id, created_at,
					substr(text, greatest(1, pos - 60), 240) AS preview
				FROM hits WHERE pos > 0 OR strpos(lower(name), lower(${query})) > 0
					OR strpos(lower(label), lower(${query})) > 0
				ORDER BY segment, id DESC
			)
			SELECT * FROM newest WHERE (${before ?? null}::bigint IS NULL OR id <= ${before ?? null})
			ORDER BY id DESC LIMIT ${limit + 2}`;
		// A cursor must itself be a hit in this authorized search, not an arbitrary id.
		if (before !== undefined && Number(rows.shift()?.id) !== before)
			throw notFound();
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
			more: rows.length > limit,
		};
	}

	async page(
		source: ArchiveRoom,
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
