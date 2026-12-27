import { createHash } from "node:crypto";
import type { SQL, TransactionSQL } from "bun";
import { bad } from "../app/api-http.ts";
import { missing } from "../app/task-http.ts";
import { follow, replaced } from "./paragraphs.ts";
import { MAX_WAITING, type Proposal } from "./reading.ts";
import type { Check, Scope } from "./store.ts";
import type { PocketWords } from "./types.ts";

/** How many decided suggestions of a note are remembered, newest first. */
const MAX_DECIDED = 100;

/** The invited knight, by the birth it was invited under. */
export interface Guest {
	agent: string;
	born: string;
}

/** What one run reads, and the invitation it reads under. */
export interface Reading extends Guest {
	invite: string;
	title: string;
	body: string;
	declined: Pick<Proposal, "before" | "after">[];
}

const hash = (title: string, body: string) =>
	createHash("sha256")
		.update(JSON.stringify([title, body]))
		.digest("hex");

export interface LockedNote extends PocketWords {
	kind: "text" | "vault";
	version: number;
	archived: boolean;
}

/** Lock the note first in every writer, so a save and a run's answer take turns. */
export async function lockNote(tx: TransactionSQL, scope: Scope, id: string) {
	const { team, owner } = scope;
	const [note]: LockedNote[] =
		await tx`SELECT kind, version, title, body, color, pinned, archived_at IS NOT NULL AS archived FROM web_pocket_notes
		WHERE team_id=${team} AND owner_id=${owner} AND id=${id} FOR UPDATE`;
	if (!note) throw missing();
	return note;
}

/** The body with one waiting suggestion taken, or undefined when it no longer waits on that text. */
export async function takeSuggestion(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	id: string,
	suggestion: string,
	body: string,
) {
	const [row]: Proposal[] =
		await tx`SELECT place AS at, old_text AS before, new_text AS after, reason FROM web_pocket_suggestions
		WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} AND id=${suggestion} AND state='waiting'`;
	const taken = row && replaced(body, row);
	if (taken !== undefined)
		await tx`UPDATE web_pocket_suggestions SET state='taken' WHERE team_id=${team} AND owner_id=${owner} AND id=${suggestion}`;
	return taken;
}

/** After a save, a suggestion follows its paragraph, and goes when that paragraph was edited. */
export async function moveSuggestions(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	id: string,
	from: string,
	to: string,
) {
	if (from === to) return;
	const rows: { id: string; place: number }[] =
		await tx`SELECT id::text, place FROM web_pocket_suggestions
		WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} AND state='waiting'`;
	if (!rows.length) return;
	const places = follow(from, to);
	for (const row of rows) {
		const place = places.get(row.place);
		if (place === undefined)
			await tx`DELETE FROM web_pocket_suggestions WHERE team_id=${team} AND owner_id=${owner} AND id=${row.id}`;
		else if (place !== row.place)
			await tx`UPDATE web_pocket_suggestions SET place=${place} WHERE team_id=${team} AND owner_id=${owner} AND id=${row.id}`;
	}
}

/** The invitation of a note and its suggestions, within the admitted book. */
export class KnightStore {
	constructor(
		private readonly sql: SQL,
		private readonly scope: Scope,
		private readonly check: Check,
	) {}

	/** Invites `guest`, unless another knight is there. `gone` is one the caller found to have left the team. */
	invite(id: string, guest: Guest, gone: Guest | null, lockGuest: Check) {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx) => {
			if ((await lockNote(tx, this.scope, id)).kind === "vault")
				throw bad("Vault notes cannot invite a knight.");
			const [current]: Guest[] =
				await tx`SELECT agent, born FROM web_pocket_knights
				WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id}`;
			const is = (one: Guest | null) =>
				one?.agent === current?.agent && one?.born === current?.born;
			const free = !current || (is(gone) && !is(guest));
			if (free) {
				await this.#leave(tx, id);
				await tx`INSERT INTO web_pocket_knights (team_id, owner_id, note_id, invite, agent, born)
					VALUES (${team},${owner},${id},${crypto.randomUUID()},${guest.agent},${guest.born})`;
			}
			await this.check(tx);
			await lockGuest(tx);
			return { changed: free, stale: !free && !is(guest) };
		});
	}

	async #leave(tx: TransactionSQL, id: string) {
		const { team, owner } = this.scope;
		await tx`DELETE FROM web_pocket_suggestions WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} AND state='waiting'`;
		const rows =
			await tx`DELETE FROM web_pocket_knights WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} RETURNING note_id`;
		return rows.length > 0;
	}

	dismiss(id: string) {
		return this.sql.begin(async (tx) => {
			await lockNote(tx, this.scope, id);
			const changed = await this.#leave(tx, id);
			await this.check(tx);
			return changed;
		});
	}

	/** Declines a suggestion; one that no longer waits is left as it is. */
	skip(id: string, suggestion: string) {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx) => {
			await lockNote(tx, this.scope, id);
			const rows =
				await tx`UPDATE web_pocket_suggestions SET state='skipped' WHERE team_id=${team} AND owner_id=${owner}
				AND note_id=${id} AND id=${suggestion} AND state='waiting' RETURNING id`;
			await this.check(tx);
			return rows.length > 0;
		});
	}

	/** What the invited knight has not read yet; undefined when there is nothing to read or no room for a suggestion. */
	unread(id: string): Promise<Reading | undefined> {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx) => {
			const note = await lockNote(tx, this.scope, id);
			const [guest]: (Guest & {
				invite: string;
				read: string | null;
				waiting: number;
			})[] = await tx`SELECT agent, born, invite::text, read_hash AS read,
				(SELECT count(*)::int FROM web_pocket_suggestions s WHERE s.team_id=k.team_id AND s.owner_id=k.owner_id
					AND s.note_id=k.note_id AND state='waiting') AS waiting
				FROM web_pocket_knights k WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id}`;
			await this.check(tx);
			const { title, body } = note;
			if (
				note.kind === "vault" ||
				!guest ||
				note.archived ||
				guest.waiting >= MAX_WAITING ||
				guest.read === hash(title, body)
			)
				return undefined;
			const { agent, born, invite } = guest;
			const declined: Reading["declined"] =
				await tx`SELECT old_text AS before, new_text AS after FROM web_pocket_suggestions
				WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} AND invite=${invite} AND state='skipped'
				ORDER BY created_at DESC, id`;
			return { agent, born, invite, title, body, declined: [...declined] };
		});
	}

	/** Stores a run's proposals if the invitation and the text it read still stand. The login's check
	 * and `lockGuest` run last, in the same transaction, and throw to undo it. */
	propose(id: string, read: Reading, proposals: Proposal[], lockGuest: Check) {
		const { team, owner } = this.scope;
		const { invite, title, body } = read;
		return this.sql.begin(async (tx) => {
			const note = await lockNote(tx, this.scope, id);
			if (
				note.kind === "vault" ||
				note.archived ||
				note.title !== title ||
				note.body !== body
			)
				return;
			const read =
				await tx`UPDATE web_pocket_knights SET read_hash=${hash(title, body)}
				WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id} AND invite=${invite} RETURNING invite`;
			if (!read.length) return;
			await tx`DELETE FROM web_pocket_suggestions WHERE team_id=${team} AND owner_id=${owner} AND id IN (
				SELECT id FROM web_pocket_suggestions WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id}
				AND state<>'waiting' ORDER BY created_at DESC, id OFFSET ${MAX_DECIDED})`;
			const known: (Omit<Proposal, "reason"> & { waiting: boolean })[] =
				await tx`SELECT place AS at, old_text AS before, new_text AS after, state='waiting' AS waiting
				FROM web_pocket_suggestions WHERE team_id=${team} AND owner_id=${owner} AND note_id=${id}`;
			let room = MAX_WAITING - known.filter((one) => one.waiting).length;
			for (const { at, before, after, reason } of proposals) {
				if (room <= 0) break;
				if (
					known.some((one) =>
						one.waiting
							? one.at === at
							: one.before === before && one.after === after,
					)
				)
					continue;
				await tx`INSERT INTO web_pocket_suggestions (team_id, owner_id, id, note_id, invite, place, old_text, new_text, reason)
					VALUES (${team},${owner},${crypto.randomUUID()},${id},${invite},${at},${before},${after},${reason})`;
				known.push({ at, before, after, waiting: true });
				room--;
			}
			await this.check(tx);
			await lockGuest(tx);
		});
	}
}
