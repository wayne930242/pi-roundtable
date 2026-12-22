import type { SQL, TransactionSQL } from "bun";
import { missing } from "../app/task-http.ts";
import type { Fields, query, Save } from "./input.ts";
import type { PocketNote } from "./types.ts";

export interface Scope {
	team: string;
	owner: string;
}
export interface Paper extends Omit<PocketNote, "tasks"> {
	links: string[];
}
export interface Receipt {
	note: string;
	task: string;
	fromTask: boolean;
}
export class DuplicateRequest extends Error {}

type Check = (tx: TransactionSQL) => Promise<void>;

function columns(sql: SQL | TransactionSQL) {
	return sql`id::text, version, title, body, color, pinned,
		to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "archivedAt",
		to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
		to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
		ARRAY(SELECT task_id FROM web_pocket_links l WHERE l.team_id=n.team_id AND l.owner_id=n.owner_id
			AND l.note_id=n.id ORDER BY linked_at, request_id) AS links`;
}

/** Bind every lookup, conflict and retry to the admitted book. A client UUID is never global. */
export class PocketStore {
	constructor(
		private readonly sql: SQL,
		private readonly scope: Scope,
		private readonly check: Check,
	) {}

	async page({ archived, q, limit, after }: ReturnType<typeof query>) {
		const {
			sql,
			scope: { team, owner },
		} = this;
		const rows: Paper[] =
			await sql`SELECT ${columns(sql)} FROM web_pocket_notes n
			WHERE team_id=${team} AND owner_id=${owner} AND (archived_at IS NOT NULL)=${archived}
			${q ? sql`AND (strpos(lower(title), lower(${q}))>0 OR strpos(lower(body), lower(${q}))>0)` : sql``}
			${after ? sql`AND (pinned, updated_at, id)<(${after.pinned}, ${after.stamp}::timestamptz, ${after.id}::uuid)` : sql``}
			ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ${limit + 1}`;
		const last = rows.length > limit ? rows[limit - 1] : undefined;
		return {
			rows: rows.slice(0, limit),
			next: last ? `${Number(last.pinned)}.${last.updatedAt}.${last.id}` : null,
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
			await tx`INSERT INTO web_pocket_notes (team_id, owner_id, id, title, body, color, pinned)
			VALUES (${team},${owner},${id},${title},${body},${color},${pinned}) ON CONFLICT DO NOTHING RETURNING id`;
		return rows.length === 1;
	}

	async save(id: string, command: Save) {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx) => {
			let changed: boolean;
			if (command.kind === "create")
				changed = await this.#insert(tx, id, command.fields);
			else {
				const edit = command.kind === "edit" ? command : undefined;
				const fields = edit?.fields;
				const archive = command.kind === "archive";
				const rows =
					await tx`UPDATE web_pocket_notes SET version=version+1, updated_at=clock_timestamp(),
					title=coalesce(${fields?.title ?? null}, title), body=coalesce(${fields?.body ?? null}, body),
					color=coalesce(${fields?.color ?? null}, color), pinned=coalesce(${fields?.pinned ?? null}, pinned),
					archived_at=${edit ? tx`archived_at` : archive ? tx`clock_timestamp()` : tx`NULL`}
					WHERE team_id=${team} AND owner_id=${owner} AND id=${id}
					AND ${edit ? tx`version=${edit.version}` : tx`(archived_at IS NULL)=${archive}`} RETURNING id`;
				changed = rows.length === 1;
			}
			const row = await this.get(id, tx);
			await this.check(tx);
			return { row, changed, stale: !changed && command.kind === "edit" };
		});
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
		task: { id: string; version: number },
		checkSource: Check,
	) {
		const note = crypto.randomUUID();
		return this.sql.begin(async (tx) => {
			if (!(await this.#insert(tx, note, {}))) throw new DuplicateRequest();
			await checkSource(tx);
			await this.#record(
				tx,
				requestId,
				{ note, task: task.id, fromTask: true },
				task.version,
			);
		});
	}

	/** TaskLedger.create calls its guard after inserting exactly one task but before commit.
	 * The callback receives the transaction, not the generated ID. Read only that transaction's
	 * new ID, never guess by title, time or sequence. Fail closed if the contract changes. */
	async recordCreated(tx: TransactionSQL, requestId: string, note: string) {
		const { team, owner } = this.scope;
		const rows: { id: string }[] =
			await tx`SELECT id FROM ledger_tasks WHERE team_id=${team} AND owner_id=${owner}
			AND xmin=pg_current_xact_id()::xid AND version=1 LIMIT 2`;
		const task = rows[0]?.id;
		if (!task || rows.length !== 1) throw missing();
		await this.#record(tx, requestId, { note, task, fromTask: false }, 1);
		return true;
	}
}
