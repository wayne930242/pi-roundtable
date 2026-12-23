import type { SQL } from "bun";
import type { Act } from "./acts.ts";
import type { PageAsked, Save } from "./input.ts";
import type { KnightReader } from "./reader.ts";
import { type Check, PocketStore, type Saved, type Scope } from "./store.ts";
import type { PocketSync } from "./sync.ts";

/**
 * The notebooks as the host's own code uses them, a person's page and a knight's tool alike. `scope`
 * is whose notebook it is; `check` runs in the transaction, after it read or wrote, and throws to undo it.
 */
export class Notebook {
	constructor(
		private readonly sql: SQL,
		private readonly reader: Pick<KnightReader, "shut" | "reworded">,
		private readonly sync: Pick<PocketSync, "changed">,
	) {}

	/** A page of a wall, as `pageOf` checked what is asked for. */
	search(scope: Scope, check: Check, asked: PageAsked) {
		return this.sql.begin(async (tx) => {
			const page = await new PocketStore(this.sql, scope, check).page(
				asked,
				tx,
			);
			await check(tx);
			return page;
		});
	}

	read(scope: Scope, check: Check, id: string) {
		return this.sql.begin(async (tx) => {
			const note = await new PocketStore(this.sql, scope, check).get(id, tx);
			await check(tx);
			return note;
		});
	}

	/**
	 * Changes a note, and tells the knight that reads along and the open pages of it. A knight's change
	 * comes with its `act`, which is written with it or not at all; a person's own has none.
	 */
	async save(
		scope: Scope,
		check: Check,
		id: string,
		command: Save,
		act?: Act,
	): Promise<Saved> {
		const store = new PocketStore(this.sql, scope, check);
		const saved = await store.save(id, command, act);
		if (command.kind === "archive") this.reader.shut(scope, id);
		else if (saved.reworded) this.reader.reworded(scope, id);
		if (saved.changed) this.sync.changed(scope, [id], act !== undefined);
		return saved;
	}

	/** Puts notes before the person, all of them or none. */
	async show(
		scope: Scope,
		check: Check,
		ids: readonly string[],
		by: Omit<Act, "id">,
	) {
		const rows = await new PocketStore(this.sql, scope, check).show(ids, by);
		this.sync.changed(
			scope,
			rows.map((row) => row.id),
			true,
		);
		return rows;
	}
}
