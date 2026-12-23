import type { SQL } from "bun";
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

	/** Changes a note, and tells the knight that reads along and the open pages of it. */
	async save(
		scope: Scope,
		check: Check,
		id: string,
		command: Save,
	): Promise<Saved> {
		const store = new PocketStore(this.sql, scope, check);
		const saved = await store.save(id, command);
		if (command.kind === "archive") this.reader.shut(scope, id);
		else if (saved.reworded) this.reader.reworded(scope, id);
		if (saved.changed) this.sync.changed(scope, [id]);
		return saved;
	}
}
