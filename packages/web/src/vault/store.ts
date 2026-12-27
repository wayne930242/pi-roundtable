import type { SQL, TransactionSQL } from "bun";
import { missing } from "../app/task-http.ts";
import { lockNote } from "../pocket/knight-store.ts";
import { titleKey } from "../pocket/order.ts";
import type { Check, Scope } from "../pocket/store.ts";
import { vaultChecks } from "./checks.ts";
import type { VaultCustody } from "./custody.ts";
import type { VaultChange } from "./input.ts";
import {
	type VaultDestination,
	VaultError,
	type VaultPlace,
	type VaultSeal,
} from "./types.ts";

interface Content extends VaultPlace, VaultSeal {
	revoked: boolean;
	sendable: boolean;
}

/** Only the vault reads these columns, after locking the parent note. Revocation
 * is effective even if the separate transaction that erases the bytes failed. */
export async function contentOf(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	id: string,
) {
	const [row]: Content[] =
		await tx`SELECT owner_id AS owner, note_id::text AS note, content_version AS "contentVersion",
		host, place, header, write, key_id AS "keyId", nonce, sealed, revoked_at IS NOT NULL AS revoked,
		'sendable'=ANY(checks) AS sendable FROM web_vault_contents
		WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} FOR UPDATE`;
	if (!row) throw missing();
	return row;
}

export async function dropWaiting(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	id: string,
	why: "archived" | "changed" | "revoked",
) {
	await tx`UPDATE web_vault_uses SET state='dropped', why=${why}, ended_at=clock_timestamp()
		WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} AND state='waiting'`;
}

export async function eraseRevoked(
	sql: SQL,
	team: string,
	note?: { owner: string; id: string },
) {
	await sql`UPDATE web_vault_contents SET sealed=NULL, nonce=NULL, key_id=NULL
		WHERE team_id=${team} AND revoked_at IS NOT NULL AND sealed IS NOT NULL
		${note ? sql`AND owner_id=${note.owner} AND note_id=${note.id}` : sql``}`;
}

interface Outcome {
	changed?: true;
	stale?: boolean;
	content?: string;
}

export class VaultStore {
	constructor(
		private readonly sql: SQL,
		private readonly custody: VaultCustody,
		private readonly scope: Scope,
	) {}

	async #seal(
		tx: TransactionSQL,
		note: string,
		contentVersion: number,
		content: string,
		destination: VaultDestination,
	) {
		const { team, owner } = this.scope;
		const { host, place, header, write } = destination;
		const { length, lines, checks } = vaultChecks(content);
		const { keyId, nonce, sealed } = this.custody.seal(
			{ owner, note, contentVersion, host, place, header, write },
			content,
		);
		await tx`INSERT INTO web_vault_contents (team_id,owner_id,note_id,content_version,host,place,header,write,key_id,nonce,sealed,length,lines,checks)
			VALUES (${team},${owner},${note},${contentVersion},${host},${place},${header},${write},${keyId},${nonce},${sealed},${length},${lines},${tx.array(checks, "TEXT")})
			ON CONFLICT (team_id,owner_id,note_id) DO UPDATE SET content_version=excluded.content_version,
			host=excluded.host, place=excluded.place, header=excluded.header, write=excluded.write,
			key_id=excluded.key_id, nonce=excluded.nonce, sealed=excluded.sealed, length=excluded.length,
			lines=excluded.lines, checks=excluded.checks, sealed_at=excluded.sealed_at, revoked_at=NULL`;
	}

	async #create(
		tx: TransactionSQL,
		id: string,
		change: Extract<VaultChange, { kind: "create" }>,
	): Promise<Outcome> {
		const { team, owner } = this.scope;
		const { title = "", color = "vellum", pinned = false } = change.fields;
		const rows =
			await tx`INSERT INTO web_pocket_notes (team_id,owner_id,id,kind,title,title_key,color,pinned)
			VALUES (${team},${owner},${id},'vault',${title},${titleKey({ title, body: "" })},${color},${pinned}) ON CONFLICT DO NOTHING RETURNING id`;
		if (rows.length) {
			await this.#seal(tx, id, 1, change.content, change.destination);
			return { changed: true };
		}
		const note = await lockNote(tx, this.scope, id);
		if (note.kind !== "vault") return { stale: true };
		const old = await contentOf(tx, this.scope, id);
		const { host, place, header, write } = change.destination;
		if (
			old.revoked ||
			old.host !== host ||
			old.place !== place ||
			old.header !== header ||
			old.write !== write
		)
			return { stale: true };
		try {
			return { stale: this.custody.open(old, old) !== change.content };
		} catch (error) {
			if (error instanceof VaultError) return { stale: true };
			throw error;
		}
	}

	apply(id: string, change: VaultChange, check: Check): Promise<Outcome> {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx): Promise<Outcome> => {
			await check(tx);
			if (change.kind === "create") return this.#create(tx, id, change);
			const note = await lockNote(tx, this.scope, id);
			if (note.kind !== "vault") throw missing();
			const old = await contentOf(tx, this.scope, id);
			if (change.kind === "revoke") {
				if (old.revoked) return {};
				await tx`UPDATE web_vault_contents SET revoked_at=clock_timestamp() WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id}`;
			} else {
				if (old.contentVersion !== change.contentVersion)
					return { stale: true };
				if (old.revoked && change.kind !== "replace")
					throw new VaultError("locked");
				if (change.kind === "open")
					return { content: this.custody.open(old, old) };
				const content =
					change.kind === "replace"
						? change.content
						: this.custody.open(old, old);
				const destination =
					change.kind === "replace"
						? change.destination
						: { ...old, write: change.write };
				await this.#seal(tx, id, old.contentVersion + 1, content, destination);
			}
			await tx`UPDATE web_pocket_notes SET version=version+1, updated_at=clock_timestamp() WHERE team_id=${team} AND owner_id=${owner} AND id=${id}`;
			await dropWaiting(
				tx,
				this.scope,
				id,
				change.kind === "revoke" ? "revoked" : "changed",
			);
			return { changed: true };
		});
	}
}
