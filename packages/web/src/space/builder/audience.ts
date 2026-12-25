import type { TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { message } from "../../features.ts";
import type { SpaceAccess } from "../access.ts";
import { LIMITS } from "../limits.ts";
import { grantsOf, nameOf, readerStates, sharedWith } from "../people.ts";
import { markOf } from "../receipts.ts";
import { SpaceError } from "../refusal.ts";
import type { Query, SpaceDef } from "../types.ts";
import { addressed, comparedWith } from "./disclosure.ts";
import { worldOf } from "./world.ts";

/** One opaque mark per drawing or version transition. The remaining pieces
 * identify readers and facts independently so either set can shrink. */
export function covered(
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

/** The people and the wording come from the same reading. Nothing about a reader
 * is passed to the model, or stored on a drawing. */
export async function audience(
	app: OwnerAppOptions,
	access: SpaceAccess,
	space: string | null,
	active?: string[],
) {
	const grants =
		active ?? (space ? await grantsOf(app.database, access.team, space) : []);
	const ids = await sharedWith(app, access, grants);
	const names = await Promise.all(ids.map((id) => nameOf(app, id)));
	const world = ids.length ? await worldOf(app, access.me) : undefined;
	return {
		names,
		compare(live: SpaceDef) {
			const compare =
				world &&
				comparedWith(
					live,
					world,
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
					bits.size || drawing ? [key, ...bits].join(".") : undefined;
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
	access: SpaceAccess,
	space: string | null,
	work: (
		tx: TransactionSQL,
		check: () => Promise<Audience | undefined>,
	) => Promise<T>,
): Promise<T> {
	for (let tries = 0; ; tries++) {
		const before = space
			? await readerStates(app.database, access.team, space)
			: [];
		const readers = await audience(
			app,
			access,
			space,
			before.filter((r) => r.enabled).map((r) => r.person),
		);
		try {
			return (await app.database.begin((tx) =>
				work(tx, async () => {
					const locked = space
						? await readerStates(tx, access.team, space, true)
						: [];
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
