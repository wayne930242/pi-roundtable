import type { SQL, TransactionSQL } from "bun";
import { missing } from "../app/task-http.ts";
import {
	bodyField,
	cursorOf,
	type Fields,
	type PageAsked,
	type Save,
	taskBrief,
} from "./input.ts";
import {
	type Guest,
	lockNote,
	moveSuggestions,
	takeSuggestion,
} from "./knight-store.ts";
import { titleKey } from "./order.ts";
import type { PocketNote } from "./types.ts";

export interface Scope {
	team: string;
	owner: string;
}
export interface Paper
	extends Omit<PocketNote, "tasks" | "knight" | "looking" | "unable"> {
	links: string[];
	guest: Guest | null;
}
export interface Receipt {
	note: string;
	task: string;
	fromTask: boolean;
}
/** What came of a save, and the note as it is now. */
export interface Saved {
	row: Paper;
	changed: boolean;
	/** Its title or body reads otherwise. */
	reworded: boolean;
	/** It was refused, for the note is another by now. */
	stale: boolean;
}
export class DuplicateRequest extends Error {}

export type Check = (tx: TransactionSQL) => Promise<void>;

function columns(sql: SQL | TransactionSQL) {
	return sql`id::text, version, title, body, color, pinned,
		to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "archivedAt",
		to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
		to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
		ARRAY(SELECT task_id FROM web_pocket_links l WHERE l.team_id=n.team_id AND l.owner_id=n.owner_id
			AND l.note_id=n.id ORDER BY linked_at, request_id) AS links,
		(SELECT json_build_object('agent', agent, 'born', born) FROM web_pocket_knights k
			WHERE k.team_id=n.team_id AND k.owner_id=n.owner_id AND k.note_id=n.id) AS guest,
		(SELECT coalesce(json_agg(json_build_object('id', id, 'at', place, 'before', old_text, 'after', new_text, 'reason', reason)
			ORDER BY place), '[]') FROM web_pocket_suggestions s
			WHERE s.team_id=n.team_id AND s.owner_id=n.owner_id AND s.note_id=n.id AND state='waiting') AS suggestions`;
}

/** Bind every lookup, conflict and retry to the admitted book. A client UUID is never global. */
export class PocketStore {
	constructor(
		private readonly sql: SQL,
		private readonly scope: Scope,
		private readonly check: Check,
	) {}

	/**
	 * Notes named by ID or by a linked task come wherever they are filed. The order names the column n.id:
	 * a bare "id" is the text that is selected, which the wall's index does not hold.
	 */
	async page(asked: PageAsked, sql: SQL | TransactionSQL = this.sql) {
		const { archived, ids, task, q, limit, order, after } = asked;
		const { team, owner } = this.scope;
		const { column, key } = {
			edited: { column: sql`updated_at`, key: "updatedAt" as const },
			created: { column: sql`created_at`, key: "createdAt" as const },
			title: { column: sql`title_key`, key: "titleKey" as const },
		}[order];
		const up = order === "title";
		const rows: (Paper & { titleKey: string })[] =
			await sql`SELECT ${columns(sql)}, title_key AS "titleKey" FROM web_pocket_notes n
			WHERE team_id=${team} AND owner_id=${owner}
			${ids || task ? sql`` : archived ? sql`AND archived_at IS NOT NULL` : sql`AND archived_at IS NULL`}
			${ids ? sql`AND id=ANY(${sql.array(ids, "UUID")})` : sql``}
			${
				task
					? sql`AND EXISTS (SELECT 1 FROM web_pocket_links l WHERE l.team_id=n.team_id AND l.owner_id=n.owner_id
				AND l.note_id=n.id AND l.task_id=${task})`
					: sql``
			}
			${q ? sql`AND (strpos(lower(title), lower(${q}))>0 OR strpos(lower(body), lower(${q}))>0)` : sql``}
			${
				!after
					? sql``
					: up
						? sql`AND (pinned<${after.pinned} OR pinned=${after.pinned} AND (${column}, id)>(${after.key}, ${after.id}::uuid))`
						: sql`AND (pinned, ${column}, id)<(${after.pinned}, ${after.key}::timestamptz, ${after.id}::uuid)`
			}
			ORDER BY pinned DESC, ${up ? sql`${column}, n.id` : sql`${column} DESC, n.id DESC`} LIMIT ${limit + 1}`;
		const last = rows.length > limit ? rows[limit - 1] : undefined;
		return {
			// The title's key stays in the store: a page makes its own from the words.
			rows: rows
				.slice(0, limit)
				.map(({ titleKey: _key, ...row }): Paper => row),
			next: last ? cursorOf(order, { ...last, key: last[key] }) : null,
		};
	}

	async get(id: string, tx: SQL | TransactionSQL = this.sql): Promise<Paper> {
		const { team, owner } = this.scope;
		const [row]: Paper[] =
			await tx`SELECT ${columns(tx)} FROM web_pocket_notes n
			WHERE team_id=${team} AND owner_id=${owner} AND id=${id}`;
		if (!row) throw missing();
		return row;
	}

	async #insert(tx: TransactionSQL, id: string, fields: Fields) {
		const { team, owner } = this.scope;
		const { title = "", body = "", color = "vellum", pinned = false } = fields;
		const rows =
			await tx`INSERT INTO web_pocket_notes (team_id, owner_id, id, title, body, title_key, color, pinned)
			VALUES (${team},${owner},${id},${title},${body},${titleKey({ title, body })},${color},${pinned}) ON CONFLICT DO NOTHING RETURNING id`;
		return rows.length === 1;
	}

	async save(id: string, command: Save): Promise<Saved> {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx) => {
			let changed: boolean;
			let reworded = false;
			if (command.kind === "create")
				changed = await this.#insert(tx, id, command.fields);
			else {
				const old = await lockNote(tx, this.scope, id);
				const edit =
					command.kind === "take"
						? await this.#taken(tx, id, command, old)
						: command.kind === "edit"
							? command
							: undefined;
				const fields = edit?.fields;
				const { title = old.title, body = old.body } = fields ?? {};
				const archive = command.kind === "archive";
				const rows =
					await tx`UPDATE web_pocket_notes SET version=version+1, updated_at=clock_timestamp(),
					title=${title}, body=${body}, title_key=${titleKey({ title, body })},
					color=coalesce(${fields?.color ?? null}, color), pinned=coalesce(${fields?.pinned ?? null}, pinned),
					archived_at=${edit ? tx`archived_at` : archive ? tx`clock_timestamp()` : tx`NULL`}
					WHERE team_id=${team} AND owner_id=${owner} AND id=${id}
					AND ${edit ? tx`version=${edit.version}` : tx`(archived_at IS NULL)=${archive}`} RETURNING id`;
				changed = rows.length === 1;
				if (changed && fields) {
					reworded = title !== old.title || body !== old.body;
					await moveSuggestions(tx, this.scope, id, old.body, body);
				}
			}
			const row = await this.get(id, tx);
			await this.check(tx);
			return {
				row,
				changed,
				reworded,
				stale: !changed && (command.kind === "edit" || command.kind === "take"),
			};
		});
	}

	/** A taken suggestion is an edit of the body. One that no longer waits on this text is a stale edit. */
	async #taken(
		tx: TransactionSQL,
		id: string,
		{ version, suggestion }: Extract<Save, { kind: "take" }>,
		old: { version: number; body: string },
	): Promise<{ version: number; fields: Fields }> {
		const body =
			version === old.version
				? await takeSuggestion(tx, this.scope, id, suggestion, old.body)
				: undefined;
		return body === undefined
			? { version: 0, fields: {} } // no note has version 0
			: { version, fields: bodyField(body) };
	}

	async receipt(requestId: string): Promise<Receipt | undefined> {
		const {
			sql,
			scope: { team, owner },
		} = this;
		const [row]: Receipt[] =
			await sql`SELECT note_id::text AS note, task_id AS task, from_task AS "fromTask"
			FROM web_pocket_links WHERE team_id=${team} AND owner_id=${owner} AND request_id=${requestId}`;
		return row;
	}

	async #record(
		tx: TransactionSQL,
		requestId: string,
		link: Receipt,
		version: number,
	) {
		const { team, owner } = this.scope;
		const rows =
			await tx`INSERT INTO web_pocket_links (team_id, owner_id, request_id, note_id, task_id, task_version, from_task)
			VALUES (${team},${owner},${requestId},${link.note},${link.task},${version},${link.fromTask})
			ON CONFLICT DO NOTHING RETURNING request_id`;
		// Roll back the losing task (or paper), then read the winner in a fresh transaction.
		if (!rows.length) throw new DuplicateRequest();
		await this.check(tx);
	}

	async fromTask(
		requestId: string,
		task: { id: string; version: number; title: string; description: string },
		checkSource: Check,
	) {
		const note = crypto.randomUUID();
		return this.sql.begin(async (tx) => {
			await checkSource(tx);
			const fields = taskBrief(task.title, task.description);
			if (!(await this.#insert(tx, note, fields))) throw new DuplicateRequest();
			await this.#record(
				tx,
				requestId,
				{ note, task: task.id, fromTask: true },
				task.version,
			);
		});
	}

	async recordCreated(
		tx: TransactionSQL,
		requestId: string,
		note: string,
		task?: string,
	) {
		if (!task) throw missing();
		await this.#record(tx, requestId, { note, task, fromTask: false }, 1);
		return true;
	}
}
