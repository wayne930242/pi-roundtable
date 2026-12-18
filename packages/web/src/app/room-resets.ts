import type { SQL } from "bun";
import {
	type ChannelKey,
	type Logger,
	type Migration,
	PluginError,
} from "pi-roundtable";
import { type RoomMessage, START_OVER_TEXT } from "../api-types.ts";
import type { RoomLog } from "./room-log.ts";

/** A reservation IS a divider, even if the host never returns to publish it. Both
 * sources draw from the same sequence, so pending and published pages agree on ids. */
export const roomResetsMigration: Migration = {
	name: "web-room-reset-boundaries",
	up: async (sql) => {
		await sql`CREATE TABLE IF NOT EXISTS web_room_resets (
			id bigint PRIMARY KEY DEFAULT nextval('web_room_messages_id_seq'),
			room text NOT NULL, author_name text NOT NULL, text text NOT NULL,
			pending boolean NOT NULL DEFAULT true,
			created_at timestamptz NOT NULL DEFAULT now()
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_room_resets_room_id ON web_room_resets (room, id)`;
		await sql`CREATE OR REPLACE VIEW web_room_history AS
			SELECT id, room, kind, principal_id, agent, author_name, text, files, created_at,
				author_kind, author_label, picture, edited_at, note, intercom, delivery
			FROM web_room_messages
			UNION ALL
			SELECT id, room, 'system', NULL, NULL, author_name, text, '[]'::jsonb, created_at,
				NULL, NULL, NULL, NULL, false, NULL, NULL
			FROM web_room_resets`;
	},
};

export async function reserveReset(
	sql: SQL,
	room: string,
	author: string,
	reason: "restart" | "restore",
) {
	// Restore runs while hidden. Don't invent a history for an empty room or a
	// second divider for an already closed segment (including a retried restore).
	if (reason === "restore") {
		const [latest] =
			await sql`SELECT kind='system' AND text=${START_OVER_TEXT} AS closed
			FROM web_room_history WHERE room=${room} ORDER BY id DESC LIMIT 1`;
		if (!latest || latest.closed) return;
	}
	const [row] = await sql`INSERT INTO web_room_resets (room, author_name, text)
		VALUES (${room}, ${author}, ${START_OVER_TEXT}) RETURNING id, created_at`;
	if (!row) throw new PluginError("The room log did not reserve the reset.");
	const message: RoomMessage = {
		id: Number(row.id),
		room,
		kind: "system",
		author,
		text: START_OVER_TEXT,
		files: [],
		at: row.created_at.toISOString(),
	};
	return {
		message,
		async complete() {
			await sql`UPDATE web_room_resets SET pending=false WHERE room=${room} AND pending AND id<=${row.id}`;
		},
		async publish() {
			// One statement, preserving both position and timestamp. A rejected
			// insert leaves the reservation visible to every history reader.
			await sql`WITH published AS (
				INSERT INTO web_room_messages (id, room, kind, author_name, text, created_at)
				SELECT id, room, 'system', author_name, text, created_at
				FROM web_room_resets WHERE room=${room} AND id=${row.id}
				RETURNING id
			) DELETE FROM web_room_resets WHERE id IN (SELECT id FROM published)`;
		},
	};
}

/** Serialize only publication and admission, never wait for a reply in this lane. */
export class RoomRestarts {
	readonly #tail = new Map<ChannelKey, Promise<unknown>>();
	constructor(
		private readonly log: RoomLog,
		private readonly logger: Logger,
		private readonly show: (message: RoomMessage) => void,
	) {}

	readonly order = async <T>(
		room: ChannelKey,
		run: () => Promise<T>,
	): Promise<T> => {
		const prior = this.#tail.get(room) ?? Promise.resolve();
		const next = prior.then(run);
		const tail = next.catch(() => undefined);
		this.#tail.set(room, tail);
		try {
			return await next;
		} finally {
			if (this.#tail.get(room) === tail) this.#tail.delete(room);
		}
	};

	readonly prepare = async (
		room: ChannelKey,
		reason: "restart" | "restore",
	) => {
		const line = await this.log.reserveReset(room, "Knight", reason);
		return async () => {
			if (!line) return;
			// Only publication is best-effort. Until completion is durable no new turn may run.
			await line.complete();
			try {
				await line.publish();
			} catch (error) {
				this.logger.warn(`could not mark the restart of ${room}: ${error}`);
			}
			if (reason === "restart") this.show(line.message);
		};
	};
}
