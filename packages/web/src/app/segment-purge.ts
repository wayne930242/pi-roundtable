import type { SQL, TransactionSQL } from "bun";
import type { ChannelKey, Migration, TaskLedger } from "pi-roundtable";
import { type ArchivedSegment, START_OVER_TEXT } from "../api-types.ts";
import { HttpError } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import type { CardLog } from "./card-log.ts";
import type { OwnerDesk } from "./desk.ts";
import type { FileDir } from "./files.ts";
import { coreMessageId } from "./queued-delivery.ts";
import type { Rooms } from "./rooms.ts";
import type { SegmentRoom } from "./segment-log.ts";
import type { AppSurface } from "./surface.ts";
import { missing } from "./task-http.ts";
import type { WorkWitness } from "./work-witness.ts";

type Ended = NonNullable<OwnerAppOptions["agents"]["endedRooms"]>;
type Stretch = Parameters<Ended["discard"]>[1];
type Detach = NonNullable<ReturnType<TaskLedger["forOwner"]>["detachSources"]>;

export interface PurgeHost {
	host: OwnerAppOptions;
	desk: Pick<OwnerDesk, "openFrames">;
	cards: Pick<CardLog, "settled">;
	surface: Pick<AppSurface, "activityOf">;
	rooms: Pick<Rooms, "resolve">;
	/** The files of replies and sent messages. */
	files: Pick<FileDir, "remove">;
}

/** The files to remove once the rows are gone, by the exact names the rows gave them. */
interface Pending {
	messages: string[];
	files: string[];
}

/**
 * Where a deleted conversation was in its room, and nothing of what it said. What was started from
 * it then reads as having no origin, not as coming from the conversation before; and `pending` lets
 * a removal of files that a crash cut short be done again.
 */
export const purgedSegmentsMigration: Migration = {
	name: "web-purged-segments",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_purged_segments (
			segment bigint PRIMARY KEY, room text NOT NULL,
			starts timestamptz NOT NULL, ends timestamptz NOT NULL,
			pending jsonb
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_purged_in_room ON web_purged_segments (room, starts)`;
	},
};

const current = () =>
	new HttpError(
		409,
		"The room still continues this conversation. Start it over first.",
	);
const busy = () =>
	new HttpError(
		409,
		"Something of this conversation is still running or waiting. Try again when it has ended.",
	);
const unfinished = () =>
	new HttpError(
		409,
		"The room has not finished starting over. Send it a message first, then try again.",
	);

interface Span {
	first: string | null;
	start: string | null;
	end: string | null;
	starts: Date;
	ends: Date;
	restarting: boolean;
}

/** The dividers around the segment, by the rules of `SegmentLog`: only this generation's rows count. */
async function spanOf(
	tx: TransactionSQL,
	{ room, born }: SegmentRoom,
	segment: number,
): Promise<Span | undefined> {
	const [span]: Span[] = await tx`
		WITH log AS (
			SELECT id, created_at, kind='system' AND text=${START_OVER_TEXT} AS divider
			FROM web_room_history WHERE room=${room} AND created_at>=${born}::timestamptz
		), around AS (
			SELECT max(id) FILTER (WHERE divider AND id<${segment}) AS start,
				min(id) FILTER (WHERE divider AND id>${segment}) AS "end" FROM log
		)
		SELECT start::text, "end"::text,
			(SELECT min(id)::text FROM log WHERE NOT divider AND id>coalesce(start,0) AND ("end" IS NULL OR id<"end")) AS first,
			coalesce((SELECT created_at FROM log WHERE id=start), ${born}::timestamptz) AS starts,
			coalesce((SELECT created_at FROM log WHERE id="end"), clock_timestamp()) AS ends,
			EXISTS (SELECT 1 FROM web_room_resets r WHERE r.id="end" AND r.pending) AS restarting
		FROM around`;
	return Number(span?.first) === segment ? span : undefined;
}

/** Deletes one ended conversation of a room for good, and what was kept only for it. */
export class SegmentPurge {
	readonly #app: PurgeHost;
	constructor(app: PurgeHost) {
		this.#app = app;
	}

	/** The caller has read the segment as this owner; the witness proves on the transaction that he still can. */
	async purge(
		link: ArchivedSegment,
		witness: WorkWitness,
		access: {
			checkSession(tx: TransactionSQL): Promise<boolean>;
			veto(): boolean;
			detach: Detach;
		},
	): Promise<void> {
		const { host } = this.#app;
		const team = host.agents.team.teamId;
		const ended = host.agents.endedRooms;
		if (!team || !ended) throw missing();
		const { room: name, segment, generation } = link;
		const source = witness.proof.room;
		const room = name as ChannelKey;
		// The links exactly as work-reference.ts writes them; a room's kind changes with its archive.
		const links = (["room", "archive"] as const).map((kind) =>
			JSON.stringify({ kind, room: name, generation, segment }),
		);
		await host.database.begin(async (tx) => {
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["web-segment-purge", name])}, 0))`;
			if (
				!(await access.checkSession(tx)) ||
				!(await witness.lock(tx)) ||
				access.veto()
			)
				throw missing();
			const span = await spanOf(tx, source, segment);
			if (!span) throw missing();
			// Only an archived agent's last conversation has no restart after it.
			if (source.kind === "thread" || (!span.end && source.kind))
				throw current();
			const { starts: from, ends: until } = span;
			const rows: { id: string; files: string[] }[] = await tx`
				SELECT id::text, ARRAY(SELECT f->>'id' FROM jsonb_array_elements(files) f) AS files
				FROM web_room_messages WHERE room=${name} AND id>${span.start ?? 0}
				AND (${span.end}::bigint IS NULL OR id<${span.end}::bigint)
				AND created_at>=${source.born}::timestamptz FOR UPDATE`;
			const messages = rows.map(({ id }) => coreMessageId(Number(id)));
			const stretch: Stretch = { from, until, messages };
			if (span.restarting && source.kind) throw unfinished();
			if (
				(!span.end && this.#app.surface.activityOf(room).typing) ||
				this.#asks(name, stretch) ||
				(await ended.waits(tx, room, stretch))
			)
				throw busy();
			// One that was open a moment ago is still being written.
			await this.#app.cards.settled();
			// Tasks before messages: a start holds its task while it proves the source.
			await access.detach(tx, { team }, links);
			await eraseRows(tx, name, span, rows);
			await ended.erase(tx, room, stretch);
			const pending: Pending = {
				messages,
				files: await unused(
					tx,
					rows.flatMap(({ files }) => files),
				),
			};
			await tx`INSERT INTO web_purged_segments (segment, room, starts, ends, pending)
				VALUES (${segment}, ${name}, ${from}, ${until}, ${JSON.stringify(pending)}::text::jsonb)`;
			// A branch that held the source until it committed is visible only now.
			await access.detach(tx, { team }, links);
			if (access.veto() || witness.veto()) throw missing();
		});
		host.changed();
		await this.finish();
	}

	/** Removes what rows that are gone left on disk. Never throws: the next start or sweep tries again. */
	async finish(): Promise<void> {
		const { host, files } = this.#app;
		const ended = host.agents.endedRooms;
		if (!ended) return;
		const failed = (err: unknown) =>
			host.logger.warn(
				{ err },
				"files of a deleted conversation were not removed; the next sweep tries again",
			);
		try {
			const rows: {
				segment: string;
				room: ChannelKey;
				from: Date;
				until: Date;
				pending: Pending;
			}[] =
				await host.database`SELECT segment::text, room, starts AS "from", ends AS until, pending
				FROM web_purged_segments WHERE pending IS NOT NULL ORDER BY segment`;
			for (const { segment, room, from, until, pending } of rows) {
				// One that fails each time must not keep the files of the others.
				try {
					for (const id of pending.files) files.remove(id);
					await ended.discard(room, {
						from,
						until,
						messages: pending.messages,
					});
					await host.database`UPDATE web_purged_segments SET pending=NULL WHERE segment=${segment}`;
				} catch (err) {
					failed(err);
				}
			}
		} catch (err) {
			failed(err);
		}
	}

	/** Whether a card asked in the stretch still waits for its answer. */
	#asks(room: string, { from, until }: Stretch) {
		return this.#app.desk.openFrames().some((open) => {
			if (open.room !== room || open.frame.type !== "prompt") return false;
			const at = Date.parse(open.frame.prompt.at ?? "");
			return !(at < from.getTime()) && !(until && at >= until.getTime());
		});
	}
}

/** The messages with their answers, the line that started them, and the cards and pushes of that time. */
async function eraseRows(
	tx: TransactionSQL,
	room: string,
	{ start, starts, ends }: Span,
	rows: { id: string }[],
) {
	const ids = [...rows.map(({ id }) => id), ...(start ? [start] : [])];
	const exact = tx.array(ids, "BIGINT");
	// The line can still be moving from the one table to the other: this waits, the next sees it.
	await tx`DELETE FROM web_room_resets WHERE room=${room} AND id = ANY(${exact})`;
	await tx`DELETE FROM web_room_messages WHERE room=${room} AND id = ANY(${exact})`;
	// Cards are stamped in whole milliseconds, as `CardLog.during` compares them.
	const cards: { id: string }[] = await tx`
		SELECT prompt_id AS id FROM web_room_cards WHERE room=${room}
		AND opened_at >= date_trunc('milliseconds', ${starts}::timestamptz)
		AND opened_at < date_trunc('milliseconds', ${ends}::timestamptz)`;
	if (cards.length)
		await tx`DELETE FROM web_room_cards WHERE prompt_id IN ${tx(cards.map(({ id }) => id))}`;
	const pushes: { id: string }[] = await tx`
		SELECT id::text FROM web_push_outbox WHERE tag=${room} AND kind IN ('card','reply')
		AND created_at >= ${starts} AND created_at < ${ends}`;
	await erasePushes(
		tx,
		pushes.map(({ id }) => id),
	);
	if (!(await hasAddRequests(tx))) return;
	const asked: { id: string }[] =
		await tx`SELECT id FROM web_connector_add_requests
		WHERE conversation=${room} AND created_at >= ${starts} AND created_at < ${ends}`;
	if (asked.length)
		await tx`DELETE FROM web_connector_add_requests WHERE id IN ${tx(asked.map(({ id }) => id))}`;
}

export async function erasePushes(tx: TransactionSQL, ids: readonly string[]) {
	if (!ids.length) return;
	const exact = tx.array([...ids], "BIGINT");
	await tx`DELETE FROM web_push_deliveries WHERE outbox_id = ANY(${exact})`;
	await tx`DELETE FROM web_push_outbox WHERE id = ANY(${exact})`;
}

/** Only a console with the rooms pane has the table. */
export async function hasAddRequests(tx: SQL | TransactionSQL) {
	const [row] =
		await tx`SELECT to_regclass('web_connector_add_requests') IS NOT NULL AS found`;
	return row?.found === true;
}

/** Those of the files that no message left in any room shows. */
async function unused(tx: TransactionSQL, files: string[]) {
	if (!files.length) return [];
	const kept: { id: string }[] =
		await tx`SELECT DISTINCT f->>'id' AS id FROM web_room_messages m,
		jsonb_array_elements(m.files) f WHERE m.files <> '[]'::jsonb AND f->>'id' = ANY(${tx.array(files, "TEXT")})`;
	const used = new Set(kept.map(({ id }) => id));
	return [...new Set(files)].filter((id) => !used.has(id));
}
