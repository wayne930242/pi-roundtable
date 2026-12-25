import type { SQL, TransactionSQL } from "bun";
import type { Logger } from "pi-roundtable";
import type { OpenSpace } from "./access.ts";
import { checkDef } from "./definition.ts";
import { SpaceError } from "./refusal.ts";
import type { SpaceDef } from "./types.ts";

/** The version of a Space that is shown and written to. */
export interface Live {
	version: number;
	def: SpaceDef;
	/** The newest one does not open on this host. */
	older: boolean;
}

/** How many checked versions are kept. */
const KEPT = 200;

/**
 * Stored definitions, each checked by this host before it is used: one written before an upgrade
 * may no longer open, and then the newest version that does stands in for it. A version never
 * changes, so it is checked once.
 */
export class Definitions {
	readonly #checked = new Map<string, SpaceDef | null>();
	constructor(
		private readonly team: () => string | undefined,
		private readonly logger: Pick<Logger, "warn">,
	) {}

	async live(
		sql: SQL | TransactionSQL,
		{ id, owner, cur }: Pick<OpenSpace, "id" | "owner" | "cur">,
	): Promise<Live> {
		const team = this.team() ?? "";
		for (let below = cur + 1; ; ) {
			const [next]: { n: number }[] = await sql`SELECT n FROM web_space_versions
				WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${id} AND n < ${below}
				ORDER BY n DESC LIMIT 1`;
			if (!next) throw new SpaceError("unavailable");
			const def = await this.at(sql, { id, owner }, next.n);
			if (def) return { version: next.n, def, older: next.n !== cur };
			below = next.n;
		}
	}

	/** One version; null when this host cannot open it, undefined when there is none. */
	async at(
		sql: SQL | TransactionSQL,
		{ id, owner }: Pick<OpenSpace, "id" | "owner">,
		n: number,
	): Promise<SpaceDef | null | undefined> {
		const team = this.team() ?? "";
		const key = JSON.stringify([team, owner, id, n]);
		const known = this.#checked.get(key);
		if (known !== undefined) return known;
		const [row]: { def: unknown }[] =
			await sql`SELECT def FROM web_space_versions
			WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${id} AND n = ${n}`;
		if (!row) return undefined;
		const def = this.#check(row.def, { space: id, version: n });
		this.#keep(key, def);
		return def;
	}

	/** Fetch a sheet in one round trip. The caller already checked the live definition. */
	async recent(
		sql: SQL,
		{ id, owner }: Pick<OpenSpace, "id" | "owner">,
		live: Live,
		limit: number,
	) {
		const team = this.team() ?? "";
		const same = new Map<string, SpaceDef | null>();
		const rows: { n: number; at: Date; say: string; def: string }[] =
			await sql`SELECT n, at, say, CASE WHEN n <> ${live.version} THEN def::text END AS def
 FROM web_space_versions WHERE team_id=${team} AND owner_id=${owner} AND space_id=${id} ORDER BY n DESC LIMIT ${limit}`;
		return rows.map(({ n, at, say, def }) => {
			if (n === live.version) return { n, at, say, def: live.def };
			const key = JSON.stringify([team, owner, id, n]);
			let known = this.#checked.get(key);
			if (known === undefined) {
				known = same.get(def);
				if (known === undefined)
					known = this.#check(JSON.parse(def), { space: id, version: n });
				this.#keep(key, known);
			}
			same.set(def, known);
			return { n, at, say, def: known };
		});
	}

	#check(stored: unknown, place: { space: string; version: number }) {
		// It is its own forerunner: what is live already stays, also a part this host cannot test.
		let faults: string[];
		try {
			const checked = checkDef(stored, stored as SpaceDef, { runner: false });
			if (checked.ok) return checked.def;
			faults = checked.faults.map(({ code }) => code);
		} catch {
			// Not even the shape that a forerunner has.
			faults = ["not_a_definition"];
		}
		this.logger.warn(
			{ ...place, faults },
			"a version of a Space does not open on this host",
		);
		return null;
	}

	#keep(key: string, def: SpaceDef | null) {
		this.#checked.set(key, def);
		const [oldest] = this.#checked.keys();
		if (this.#checked.size > KEPT && oldest !== undefined)
			this.#checked.delete(oldest);
	}
}
