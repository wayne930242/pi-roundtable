import type { SQL } from "bun";
import { type Act, endActs } from "./acts.ts";
import { type PageAsked, type Save, uuid } from "./input.ts";
import type { KnightReader } from "./reader.ts";
import { type Check, PocketStore, type Saved, type Scope } from "./store.ts";
import type { PocketSync } from "./sync.ts";

/**
 * The notebooks as the host's own code uses them, a person's page and a knight's tool alike. `scope`
 * is whose notebook it is; `check` runs in the transaction, after it read or wrote, and throws to undo it.
 * Every note's id is checked here, and written as the notebook writes it.
 */
export class Notebook {
	constructor(
		private readonly sql: SQL,
		private readonly reader: Pick<KnightReader, "shut" | "reworded">,
		private readonly sync: Pick<PocketSync, "changed">,
		private readonly hasKey?: (keyId: string) => boolean,
	) {}

	#store(scope: Scope, check: Check) {
		return new PocketStore(this.sql, scope, check, this.hasKey);
	}

	/** A page of a wall, as `pageOf` checked what is asked for. */
	search(scope: Scope, check: Check, asked: PageAsked) {
		return this.sql.begin(async (tx) => {
			const page = await this.#store(scope, check).page(asked, tx);
			await check(tx);
			return page;
		});
	}

	async read(scope: Scope, check: Check, named: string) {
		const id = uuid(named);
		return this.sql.begin(async (tx) => {
			const note = await this.#store(scope, check).get(id, tx);
			await check(tx);
			return note;
		});
	}

	/**
	 * Changes a note, and tells the knight that reads along and the open pages of it. A knight's change
	 * comes with its `act`, which is written with it or not at all; a person's own is null, for it has none.
	 */
	async save(
		scope: Scope,
		check: Check,
		named: string,
		command: Save,
		act: Act | null,
	): Promise<Saved> {
		const id = uuid(named);
		const store = this.#store(scope, check);
		const saved = await store.save(id, command, act);
		if (command.kind === "archive") this.reader.shut(scope, id);
		else if (saved.reworded) this.reader.reworded(scope, id);
		if (saved.changed) this.sync.changed(scope, [id], act !== null);
		return saved;
	}

	/** Puts notes before the person, all of them or none; `by` gives the act for each. */
	async show(
		scope: Scope,
		check: Check,
		ids: readonly string[],
		by: (note: string) => Act,
	) {
		const rows = await this.#store(scope, check).show(ids.map(uuid), by);
		this.sync.changed(
			scope,
			rows.map((row) => row.id),
			true,
		);
		return rows;
	}

	/** Keeps that the turn of these acts has ended, and with which room message, null for none; tells the open pages. */
	async ended(scope: Scope, acts: readonly string[], reply: number | null) {
		const notes = await endActs(this.sql, scope, acts, reply);
		if (notes.length) this.sync.changed(scope, notes, true);
	}
}
