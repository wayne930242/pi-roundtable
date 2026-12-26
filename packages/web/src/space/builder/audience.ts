import type { SQL, TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { message } from "../../features.ts";
import { isGuest } from "../guests/store.ts";
import { LIMITS } from "../limits.ts";
import { nameOf } from "../people.ts";
import { markOf } from "../receipts.ts";
import { SpaceError } from "../refusal.ts";
import type { Query, SpaceDef } from "../types.ts";
import { addressed, comparedWith } from "./disclosure.ts";
import type { OwnerWay } from "./knight-way.ts";
import { fill } from "./say.ts";
import { worldOf } from "./world.ts";

/** One opaque mark per drawing or version transition. The remaining pieces
 * identify readers and facts independently so either set can shrink. */
function covered(
	mark: string | undefined,
	needed: string | undefined,
): boolean {
	if (!needed) return true;
	if (!mark) return false;
	const [was, ...tokens] = mark.split(".");
	const [now, ...required] = needed.split(".");
	if (was !== now) return false;
	const told = new Map<string, [number, number][]>();
	for (const token of tokens) {
		const [key = "", limit = "0", days = "0"] = token.split(":");
		const spans = told.get(key) ?? [];
		spans.push([Number(limit), Number(days)]);
		told.set(key, spans);
	}
	return required.every((token) => {
		const [key = "", limit = "0", days = "0"] = token.split(":");
		return told
			.get(key)
			?.some(([n, d]) => n >= Number(limit) && d >= Number(days));
	});
}

export const transition = (space: string, from: number, to: number) =>
	markOf(space, from, to);

/** Count grants, not successful sign-ins. Only an explicit disability or End
 * rules a holder out. Lock each set in id order, including those ruled out. */
async function holders(
	sql: SQL | TransactionSQL,
	team: string,
	space: string | null,
	lock = false,
) {
	if (!space) return [];
	const rows: {
		person: string;
		enabled: boolean;
		stamp: string | null;
		name: string | null;
		address: string | null;
	}[] = await sql`
		WITH grants AS (SELECT person_id, person_id LIKE 'guest:%' AS guest
			FROM web_space_shares WHERE team_id=${team} AND space_id=${space}),
		people AS (SELECT id, disabled_at, xmin::text AS stamp FROM principals
			WHERE id IN (SELECT person_id FROM grants WHERE NOT guest) ORDER BY id ${lock ? sql`FOR SHARE` : sql``}),
		guests AS (SELECT id, name, address, ended_at, xmin::text AS stamp FROM web_space_guests
			WHERE team_id=${team} AND id IN (SELECT person_id FROM grants WHERE guest)
			ORDER BY id ${lock ? sql`FOR SHARE` : sql``})
		SELECT s.person_id AS person, CASE WHEN s.guest THEN g.ended_at IS NULL ELSE p.disabled_at IS NULL END AS enabled,
			coalesce(p.stamp, g.stamp) AS stamp, g.name, g.address
		FROM grants s LEFT JOIN people p ON p.id=s.person_id LEFT JOIN guests g ON g.id=s.person_id
		ORDER BY s.person_id`;
	return rows;
}

/** The people and the wording come from the same reading. Nothing about a reader
 * is passed to the model, or stored on a drawing. */
export async function audience(
	app: OwnerAppOptions,
	access: OwnerWay,
	space: string | null,
	snapshot?: Awaited<ReturnType<typeof holders>>,
) {
	const grants = snapshot ?? (await holders(app.database, access.team, space));
	const enabled = grants.filter((r) => r.enabled);
	const ids = enabled.map((r) => r.person);
	const names = await Promise.all(
		enabled.map(async ({ person: id, name: guest, address }) => {
			if (isGuest(id)) {
				const name = guest?.trim();
				if (name && address)
					return fill(message(app.presentation, "{name} ({address})"), {
						name,
						address,
					});
				return name || address || message(app.presentation, "Someone");
			}
			const name = await nameOf(app, id);
			return name.trim() && name !== id
				? name
				: message(app.presentation, "Someone");
		}),
	);
	const world = grants.length ? await worldOf(app, access.me) : undefined;
	return {
		granted: grants.length > 0,
		names,
		// Keep small marks self-contained. For a large disclosure only the drawing
		// key and the digest travel. The set still has to support subset checks.
		async send(mark: string): Promise<string> {
			if (mark.length < 4096) return mark;
			if (!space) throw new SpaceError("changed");
			const digest = markOf(mark);
			await app.database`INSERT INTO web_space_marks (team_id, owner_id, space_id, digest, facts)
				VALUES (${access.team}, ${access.me}, ${space}, ${digest}, ${mark}) ON CONFLICT DO NOTHING`;
			return `${mark.split(".", 1)[0]}.@${digest}`;
		},
		async covers(
			tx: TransactionSQL,
			mark: string | undefined,
			needed: string | undefined,
		) {
			if (!mark?.includes(".@")) return covered(mark, needed);
			const [key, digest] = mark.split(".@");
			if (!space || !digest || mark !== `${key}.@${digest}`) return false;
			const [row]: { facts: string }[] =
				await tx`SELECT facts FROM web_space_marks
				WHERE team_id=${access.team} AND owner_id=${access.me} AND space_id=${space} AND digest=${digest}`;
			return (
				!!row && row.facts.startsWith(`${key}.`) && covered(row.facts, needed)
			);
		},
		compare(live: SpaceDef, forWhom: "press" | "grant" = "press") {
			// The page gets no disclosure mark for disabled holders. A knight,
			// unlike a press, must still leave their readings unchanged.
			const shown = forWhom === "grant" || ids.length ? world : undefined;
			const compare =
				shown &&
				comparedWith(
					live,
					shown,
					(words) => message(app.presentation, words),
					app.presentation?.locale,
				);
			return (def: SpaceDef, key: string, drawing = false) => {
				const bits = new Set<string>();
				const add = (fact: unknown, rows?: Query) => {
					const hash = markOf(key, fact).slice(0, 32);
					bits.add(
						rows
							? `${hash}:${rows.limit ?? LIMITS.rows}:${rows.days ?? 0}`
							: hash,
					);
				};
				const info = compare?.(def, add);
				// A drawing also explicitly says who sees the page, even if no
				// additional fields are sent. Versions disclose only new readings.
				if (info || drawing)
					for (const [i, id] of ids.entries()) add(["reader", id, names[i]]);
				const mark =
					bits.size || drawing
						? [key, ...[...bits].sort()].join(".")
						: undefined;
				return { info, mark, lines: addressed(info, names) };
			};
		},
	};
}
export type Audience = Awaited<ReturnType<typeof audience>>;
class ReadAgain extends Error {}

/** Identity and schedule services use connections of their own. Never wait
 * for one with a pool connection held. Validate their readers under the same
 * Space lock as a share, pinning even the disabled accounts until commit. */
export async function withAudience<T>(
	app: OwnerAppOptions,
	access: OwnerWay,
	space: string | null,
	work: (
		tx: TransactionSQL,
		check: () => Promise<Audience | undefined>,
	) => Promise<T>,
): Promise<T> {
	for (let tries = 0; ; tries++) {
		const before = await holders(app.database, access.team, space);
		const readers = await audience(app, access, space, before);
		try {
			return (await app.database.begin((tx) =>
				work(tx, async () => {
					const locked = await holders(tx, access.team, space, true);
					if (JSON.stringify(before) !== JSON.stringify(locked)) {
						// A stream of changes must not discard an already checked build.
						if (tries >= 3) return undefined;
						throw new ReadAgain();
					}
					return readers;
				}),
			)) as T;
		} catch (error) {
			if (!(error instanceof ReadAgain)) throw error;
			if (access.veto()) throw new SpaceError("changed");
		}
	}
}
