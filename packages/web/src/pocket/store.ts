import type { SQL, TransactionSQL } from "bun";
import { bad } from "../app/api-http.ts";
import { missing } from "../app/task-http.ts";
import { dropWaiting } from "../vault/store.ts";
import { type Act, changeOf, isMade, recordAct } from "./acts.ts";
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
	type LockedNote,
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
	/** The words it changed of a note that was there. */
	fields: (keyof Fields)[];
}
const UNCHANGED = { changed: false, reworded: false, stale: false, fields: [] };
export class DuplicateRequest extends Error {}

export type Check = (tx: TransactionSQL) => Promise<void>;

function columns(sql: SQL | TransactionSQL) {
	return sql`id::text, kind, version, title, body, color, pinned,
		CASE WHEN kind='vault' THEN (SELECT json_build_object(
			'keyId',key_id,'state',CASE WHEN revoked_at IS NULL THEN 'ready' WHEN sealed IS NULL THEN 'revoked' ELSE 'erasing' END,
			'contentVersion',content_version,'host',host,'place',place,'header',header,'write',write,
			'length',length,'lines',lines,'checks',checks,'sealedAt',
			to_char(sealed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
			FROM web_vault_contents v WHERE (v.team_id,v.owner_id,v.note_id)=(n.team_id,n.owner_id,n.id)) END AS vault,
		to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "archivedAt",
		to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
		to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt",
		ARRAY(SELECT task_id FROM web_pocket_links l WHERE l.team_id=n.team_id AND l.owner_id=n.owner_id
			AND l.note_id=n.id ORDER BY linked_at, request_id) AS links,
		(SELECT json_build_object('agent', agent, 'born', born) FROM web_pocket_knights k
			WHERE k.team_id=n.team_id AND k.owner_id=n.owner_id AND k.note_id=n.id) AS guest,
		(SELECT agent FROM web_pocket_acts a WHERE a.team_id=n.team_id AND a.owner_id=n.owner_id
			AND a.note_id=n.id AND a.to_version=n.version AND kind<>'show' LIMIT 1) AS "changedBy",
		(SELECT coalesce(json_agg(json_build_object('id', id, 'at', place, 'before', old_text, 'after', new_text, 'reason', reason)
			ORDER BY place), '[]') FROM web_pocket_suggestions s
			WHERE s.team_id=n.team_id AND s.owner_id=n.owner_id AND s.note_id=n.id AND state='waiting') AS suggestions`;
}

interface Stored extends Paper {
	vault: (NonNullable<Paper["vault"]> & { keyId: string | null }) | null;
}

/** Bind every lookup, conflict and retry to the admitted book. A client UUID is never global. */
export class PocketStore {
	constructor(
		private readonly sql: SQL,
		private readonly scope: Scope,
		private readonly check: Check,
		private readonly hasKey?: (keyId: string) => boolean,
	) {}

	#paper(row: Stored): Paper {
		if (!row.vault) return row;
		const { keyId, ...vault } = row.vault;
		if (vault.state === "ready" && !(keyId && this.hasKey?.(keyId)))
			vault.state = "locked";
		return { ...row, vault };
	}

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
		const rows: (Stored & { titleKey: string })[] =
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
			${q ? sql`AND (strpos(lower(title), lower(${q}))>0 OR (kind='text' AND strpos(lower(body), lower(${q}))>0))` : sql``}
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
				.map(({ titleKey: _key, ...row }) => this.#paper(row)),
			next: last ? cursorOf(order, { ...last, key: last[key] }) : null,
		};
	}

	async get(id: string, tx: SQL | TransactionSQL = this.sql): Promise<Paper> {
		const { team, owner } = this.scope;
		const [row]: Stored[] =
			await tx`SELECT ${columns(tx)} FROM web_pocket_notes n
			WHERE team_id=${team} AND owner_id=${owner} AND id=${id}`;
		if (!row) throw missing();
		return this.#paper(row);
	}

	async #insert(tx: TransactionSQL, id: string, fields: Fields) {
		const { team, owner } = this.scope;
		const { title = "", body = "", color = "vellum", pinned = false } = fields;
		const rows =
			await tx`INSERT INTO web_pocket_notes (team_id, owner_id, id, title, body, title_key, color, pinned)
			VALUES (${team},${owner},${id},${title},${body},${titleKey({ title, body })},${color},${pinned}) ON CONFLICT DO NOTHING RETURNING id`;
		return rows.length === 1;
	}

	/** Makes a change and, for a knight, writes its act: both or neither. One that changes nothing writes no act. */
	async save(id: string, command: Save, act: Act | null): Promise<Saved> {
		return this.sql.begin(async (tx) => {
			const outcome =
				command.kind === "create"
					? await this.#create(tx, id, command.fields, act)
					: await this.#change(tx, id, command, act);
			const row = await this.get(id, tx);
			if (row.kind === "vault" && command.kind === "create")
				throw bad("Use the vault route for this note.");
			await this.check(tx);
			return { row, ...outcome };
		});
	}

	async #create(
		tx: TransactionSQL,
		id: string,
		fields: Fields,
		act: Act | null,
	) {
		const changed = await this.#insert(tx, id, fields);
		if (changed && act)
			await recordAct(tx, this.scope, act, {
				kind: "create",
				note: id,
				fromVersion: 0,
				toVersion: 1,
			});
		return { ...UNCHANGED, changed };
	}

	async #change(
		tx: TransactionSQL,
		id: string,
		command: Exclude<Save, { kind: "create" }>,
		act: Act | null,
	) {
		const { team, owner } = this.scope;
		const old = await lockNote(tx, this.scope, id);
		if (old.kind === "vault") {
			if (act || command.kind === "revise")
				throw bad("Only its owner changes a vault note.");
			if (
				command.kind === "take" ||
				(command.kind === "edit" && command.fields.body !== undefined)
			)
				throw bad("Vault notes have no editable body.");
		}
		if (act && (await isMade(tx, this.scope, act, id))) return UNCHANGED;
		let fields: Fields | undefined = {};
		let { archived } = old;
		if (command.kind === "archive" || command.kind === "restore") {
			archived = command.kind === "archive";
			if (archived === old.archived) return UNCHANGED;
		} else {
			fields = await this.#fields(tx, id, command, old);
			if (!fields) return { ...UNCHANGED, stale: true };
		}
		const { fields: named, before, after } = changeOf(old, fields);
		if (command.kind === "revise" && !named.length) return UNCHANGED;
		const { title, body, color, pinned } = { ...old, ...after };
		await tx`UPDATE web_pocket_notes SET version=version+1, updated_at=clock_timestamp(),
			title=${title}, body=${body}, title_key=${titleKey({ title, body })}, color=${color}, pinned=${pinned},
			archived_at=${archived === old.archived ? tx`archived_at` : archived ? tx`clock_timestamp()` : tx`NULL`}
			WHERE team_id=${team} AND owner_id=${owner} AND id=${id}`;
		if (old.kind === "vault" && command.kind === "archive")
			await dropWaiting(tx, this.scope, id, "archived");
		await moveSuggestions(tx, this.scope, id, old.body, body);
		if (act)
			await recordAct(tx, this.scope, act, {
				...(command.kind === "archive" || command.kind === "restore"
					? { kind: command.kind }
					: { kind: "edit", before, after }),
				note: id,
				fromVersion: old.version,
				toVersion: old.version + 1,
			});
		return {
			changed: true,
			reworded: title !== old.title || body !== old.body,
			stale: false,
			fields: named,
		};
	}

	/** What an edit asks of the locked note; undefined when it was made for another version. A taken suggestion is an edit of the body. */
	async #fields(
		tx: TransactionSQL,
		id: string,
		command: Extract<Save, { kind: "edit" | "take" | "revise" }>,
		old: LockedNote,
	): Promise<Fields | undefined> {
		const { version = old.version } = command;
		if (version !== old.version) return undefined;
		if (command.kind === "revise") return command.apply(old);
		if (command.kind === "edit") return command.fields;
		const body = await takeSuggestion(
			tx,
			this.scope,
			id,
			command.suggestion,
			old.body,
		);
		return body === undefined ? undefined : bodyField(body);
	}

	/** Puts notes before the person: an act for each, as `by` names it, and no change. */
	async show(
		ids: readonly string[],
		by: (note: string) => Act,
	): Promise<Paper[]> {
		return this.sql.begin(async (tx) => {
			const rows: Paper[] = [];
			for (const id of new Set(ids)) {
				const row = await this.get(id, tx);
				const act = by(id);
				if (!(await isMade(tx, this.scope, act, id)))
					await recordAct(tx, this.scope, act, {
						kind: "show",
						note: id,
						fromVersion: row.version,
						toVersion: row.version,
					});
				rows.push(row);
			}
			await this.check(tx);
			return rows;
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
