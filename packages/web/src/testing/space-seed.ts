import type { SQL } from "bun";
import type { Cloth } from "../space/api-types.ts";
import { hashOfCode } from "../space/code.ts";
import type { FrameCode } from "../space/frame/document.ts";
import { sampleOf, sampleSeries } from "../space/sample.ts";
import type { Id, SourceInfo, SpaceDef, Vals } from "../space/types.ts";

/** Puts Spaces into a fixture's database. A product has no way to do so: there the Builder makes them. */

export interface SpaceSeed {
	team: string;
	owner: string;
	/** Its versions, the oldest first; the last one is live unless `cur` says otherwise. */
	defs: SpaceDef[];
	cur?: number;
	name?: string;
	cloth?: Cloth;
}

const DAY = 86_400_000;

export async function seedSpace(
	sql: SQL,
	{ team, owner, defs, cur, name = "Health", cloth = "pine" }: SpaceSeed,
): Promise<string> {
	const id = crypto.randomUUID() as string;
	await sql.begin(async (tx) => {
		await tx`INSERT INTO web_spaces (team_id, owner_id, id, name, cloth, cur)
			VALUES (${team}, ${owner}, ${id}, ${name}, ${cloth}, ${cur ?? defs.length})`;
		for (const [index, def] of defs.entries())
			await tx`INSERT INTO web_space_versions (team_id, owner_id, space_id, n, name, cloth, def, say)
				VALUES (${team}, ${owner}, ${id}, ${index + 1}, ${name}, ${cloth}, ${JSON.stringify(def)}::text::jsonb, 'Seeded')`;
	});
	return id;
}

/** One more version of a Space, which is live from then on. */
export async function addVersion(
	sql: SQL,
	space: string,
	def: SpaceDef,
): Promise<void> {
	await sql.begin(async (tx) => {
		const [row]: { n: number }[] =
			await tx`UPDATE web_spaces SET cur = cur + 1, rev = rev + 1 WHERE id = ${space} RETURNING cur AS n`;
		await tx`INSERT INTO web_space_versions (team_id, owner_id, space_id, n, name, cloth, def, say)
			SELECT team_id, owner_id, id, ${row?.n ?? 0}, name, cloth, ${JSON.stringify(def)}::text::jsonb, 'Seeded'
			FROM web_spaces WHERE id = ${space}`;
	});
}

/** The code of a custom part of this owner; answers what a definition names it by. */
export async function seedCode(
	sql: SQL,
	{ team, owner }: { team: string; owner: string },
	code: FrameCode,
): Promise<string> {
	const hash = hashOfCode(code);
	await sql`INSERT INTO web_space_code (team_id, owner_id, hash, html, css, js, tests)
		VALUES (${team}, ${owner}, ${hash}, ${code.html}, ${code.css}, ${code.js}, '[]'::jsonb)
		ON CONFLICT DO NOTHING`;
	return hash;
}

export interface SeedRecord {
	id?: string;
	kind: Id;
	at: string;
	vals: Vals;
	by?: { id: string; name: string };
	gone?: true;
}
export async function seedRecords(
	sql: SQL,
	{ team, owner, space }: { team: string; owner: string; space: string },
	records: readonly SeedRecord[],
): Promise<string[]> {
	const ids: string[] = [];
	await sql.begin(async (tx) => {
		for (const {
			id = crypto.randomUUID(),
			kind,
			at,
			vals,
			by,
			gone,
		} of records) {
			await tx`INSERT INTO web_space_records
				(team_id, owner_id, space_id, id, kind, at, vals, by_id, by_name, via, gone_at)
				VALUES (${team}, ${owner}, ${space}, ${id}, ${kind}, ${at}, ${JSON.stringify(vals)}::text::jsonb,
					${by?.id ?? owner}, ${by?.name ?? "Owner"}, 'page', ${gone ? at : null})`;
			ids.push(id);
		}
	});
	return ids;
}

export async function seedSeries(
	sql: SQL,
	{ team, owner }: { team: string; owner: string },
	from: string,
	numbers: readonly { day: string; value: number }[],
	at = new Date(),
): Promise<void> {
	const [source, series] = from.slice("source:".length).split(".");
	for (const { day, value } of numbers)
		await sql`INSERT INTO web_space_series (team_id, owner_id, source, series, day, value, at)
			VALUES (${team}, ${owner}, ${source}, ${series}, ${day}::text::date, ${value}, ${at.toISOString()}::text::timestamptz)
			ON CONFLICT (team_id, owner_id, source, series, day) DO UPDATE SET value = excluded.value, at = excluded.at`;
}

/** The numbers the samples of a definition hold, as the host's own copy of its sources. */
export async function seedSources(
	sql: SQL,
	whose: { team: string; owner: string },
	sources: Readonly<Record<Id, SourceInfo>>,
	{ count = 14, until = new Date() } = {},
): Promise<void> {
	for (const [source, { series }] of Object.entries(sources))
		for (const [id, { as }] of Object.entries(series)) {
			const from = `source:${source}.${id}`;
			await seedSeries(
				sql,
				whose,
				from,
				sampleSeries(from, { count, until, ...(as && { as }) }),
				until,
			);
		}
}

/** The records the samples of a definition hold; none in the last minutes, so that a new one is the newest. */
export const sampleRecords = (
	def: SpaceDef,
	{ count = 14, until = new Date(Date.now() - DAY / 24) } = {},
): SeedRecord[] =>
	def.kinds
		.filter((kind) => !kind.retired)
		.flatMap((kind) => sampleOf(kind, { count, until }));
