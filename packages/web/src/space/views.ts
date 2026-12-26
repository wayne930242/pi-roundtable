import type { SQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import { errorKind } from "../pocket/error-kind.ts";
import { type OpenSpace, revFor, type SpaceReader } from "./access.ts";
import type {
	SpaceCard,
	SpaceData,
	SpacesView,
	SpaceView,
} from "./api-types.ts";
import { around } from "./around.ts";
import { bylines, draftsOf } from "./builder/drafts.ts";
import { coverOf } from "./cover.ts";
import { isGuest } from "./guests/store.ts";
import type { DataAsked } from "./input.ts";
import { offersDays, sourcesOf } from "./parts.ts";
import { grantsOf, nameOf, sharedWith } from "./people.ts";
import type { PressDesk } from "./press.ts";
import { answerQuery, type Reading } from "./query.ts";
import { type Ask, readAtOnce } from "./reading.ts";
import type { Telling } from "./records.ts";
import { SpaceError } from "./refusal.ts";
import type { Pressing } from "./runs.ts";
import { sharedView, shownSchedule } from "./shared-view.ts";
import type { Id, Query, QueryAnswer, SpaceDef } from "./types.ts";

/**
 * What is read of the Spaces. Whom one is shared with gets the answers that `shared-view.ts` leaves,
 * and with `seen` its owner looks at the same ones: they are made in one place, for both.
 */
export class SpaceViews {
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly options: NonNullable<OwnerAppOptions["spaces"]>,
		private readonly desk: PressDesk,
		private readonly telling: Telling,
	) {}

	/** His own, and those of others that he may see; refused where there is none for one without any of his own. */
	async shelf(access: SpaceReader, archived: boolean): Promise<SpacesView> {
		const { team, me } = access;
		const found = await readAtOnce(this.host.database, async (tx, ask) => {
			const [shown, others] = [
				await access.all(tx, archived),
				await access.all(tx, !archived),
			];
			const shared = await access.shared(tx);
			if (!access.owns && !shared.length && !isGuest(me)) throw missing();
			const seen: { space: string; person: string }[] = !access.owns
				? []
				: await tx`SELECT space_id::text AS space, person_id AS person FROM web_space_shares
				WHERE team_id = ${team} AND owner_id = ${me}
				AND (person_id LIKE 'guest:%' OR EXISTS (SELECT 1 FROM principals p WHERE p.id=person_id AND p.disabled_at IS NULL))
				ORDER BY since, person_id`;
			const covers: SpaceCard["cover"][] = [];
			for (const space of shown)
				covers.push(await this.#cover(ask, access, space));
			const guestCovers: SpaceCard["cover"][] = [];
			if (isGuest(me) && !archived)
				for (const space of shared)
					guestCovers.push(await this.#cover(ask, access, space));
			const scope = { team, owner: me };
			return {
				byline: access.owns ? await bylines(tx, scope, archived) : undefined,
				drafts: access.owns && !archived ? await draftsOf(tx, scope) : [],
				shown,
				covers,
				guestCovers,
				seen,
				shared: archived ? [] : shared,
				archived: (archived ? shown : others).length,
			};
		});
		const { shown, covers, seen, shared } = found;
		const active = new Set(
			await sharedWith(this.host, access, [
				...new Set(seen.map(({ person }) => person)),
			]),
		);
		const own = shown.map(
			async (space, at): Promise<SpaceCard> => ({
				...cardOf(space),
				...found.byline?.get(space.id),
				people: await this.#names(
					seen.flatMap((one) =>
						one.space === space.id && active.has(one.person) ? one.person : [],
					),
				),
				cover: covers[at] ?? null,
			}),
		);
		const theirs = shared.map(
			async (space, at): Promise<SpaceCard> => ({
				...cardOf(space),
				cover: found.guestCovers[at] ?? null,
				by:
					isGuest(me) && this.options.guests
						? this.options.guests.ownerName
						: await nameOf(this.host, space.owner),
			}),
		);
		return {
			spaces: await Promise.all([...own, ...theirs]),
			...(found.drafts.length && { drafts: found.drafts }),
			archived: found.archived,
		};
	}
	#names = (people: readonly string[]) =>
		Promise.all(people.map((id) => nameOf(this.host, id)));

	async #cover(
		ask: Ask,
		access: SpaceReader,
		space: OpenSpace,
	): Promise<SpaceCard["cover"]> {
		try {
			return await ask(async (part) => {
				const { def } = await this.desk.definitions.live(part, space);
				const at = this.#reading(access, space);
				return coverOf(
					def,
					(query) => answerQuery(part, at, def, query),
					space.right === "shared" ? sharedView(def) : undefined,
				);
			});
		} catch (error) {
			this.host.logger.warn(
				{ ...errorKind(error), space: space.id },
				"the cover of a Space was not read",
			);
			return null;
		}
	}

	/** `seen`: its owner looks at it as someone it is shared with. */
	async #find(
		sql: SQL,
		access: SpaceReader,
		id: string,
		seen: boolean,
	): Promise<OpenSpace> {
		if (!seen) return access.see(sql, id);
		return { ...(await access.open(sql, id)), right: "shared" };
	}

	async view(
		access: SpaceReader,
		id: string,
		pressing: Pressing | undefined,
		seen = false,
	): Promise<SpaceView> {
		const { definitions, schedules, runs } = this.desk;
		const { space, live } = await readAtOnce(this.host.database, async (tx) => {
			const space = await this.#find(tx, access, id, seen);
			return { space, live: await definitions.live(tx, space) };
		});
		const head = {
			...cardOf(space),
			version: live.version,
			rev: revFor(space),
		};
		const { cover: _, ...told } = head;
		if (space.right === "shared") {
			const { def } = sharedView(live.def);
			const named = await around(
				this.host,
				schedules,
				space.owner,
				def,
				isGuest(access.me),
			);
			return {
				...told,
				by:
					(seen || isGuest(access.me)) && this.options.guests
						? this.options.guests.ownerName
						: await nameOf(this.host, space.owner),
				def,
				knights: named.knights,
				schedules: Object.fromEntries(
					Object.entries(named.schedules).map(([name, one]) => [
						name,
						shownSchedule(one),
					]),
				),
			};
		}
		if (!pressing) throw missing();
		const { book } = pressing;
		const whose = { team: access.team, owner: space.owner };
		const people = await sharedWith(
			this.host,
			access,
			await grantsOf(this.host.database, access.team, id),
		);
		return {
			...told,
			people: await this.#names(people),
			...(live.older && { older: true as const }),
			def: live.def,
			...(await around(this.host, schedules, space.owner, live.def)),
			// A task is on its owner's board, and nobody else hears of it.
			runs: Object.fromEntries(
				[...(await runs.follow(whose, id, book))].map(([el, { run }]) => [
					el,
					run,
				]),
			),
		};
	}

	async data(
		access: SpaceReader,
		id: string,
		asked: DataAsked,
		seen = false,
	): Promise<SpaceData> {
		const { sources, definitions } = this.desk;
		const whose = { team: access.team, owner: access.me };
		const { data, mine, chosen } = await readAtOnce(
			this.host.database,
			async (tx, ask) => {
				const space = await this.#find(tx, access, id, seen);
				const { version, def, older } = await definitions.live(tx, space);
				const own = space.right === "owner";
				const shown = own ? undefined : sharedView(def);
				const at = this.#reading(access, space);
				const answers: [Id, QueryAnswer][] = [];
				const failed: Id[] = [];
				const queries = queriesOf(def, shown?.def ?? def, asked);
				for (const [query, wanted] of queries)
					try {
						const answer = await ask((part) =>
							answerQuery(part, at, def, wanted),
						);
						answers.push([query, shown?.tell(query, answer) ?? answer]);
					} catch (error) {
						this.host.logger.warn(
							{ ...errorKind(error), space: id, query },
							"a query of a Space failed",
						);
						failed.push(query);
					}
				const data: SpaceData = {
					version,
					rev: revFor(space),
					answers: Object.fromEntries(answers),
					failed,
					sources: own
						? await sources.copies(
								tx,
								whose,
								sourcesOf(def),
								space.archivedAt || older ? [] : queries.map(([, q]) => q),
							)
						: {},
				};
				const chosen =
					asked.days === undefined
						? undefined
						: { space: id, version, queries };
				return { data, mine: own && !space.archivedAt, chosen };
			},
		);
		// Only its owner's visit asks a source, and he has his answer before the source has.
		return mine
			? {
					...data,
					sources: await sources.refreshOld(whose, data.sources, chosen),
				}
			: data;
	}

	#reading(access: SpaceReader, { id, owner }: OpenSpace): Reading {
		return {
			...this.telling,
			team: access.team,
			owner,
			space: id,
			now: new Date(),
			sources: this.options.sources,
		};
	}
}

const cardOf = ({ id, name, cloth, archivedAt }: OpenSpace) => ({
	id,
	name,
	cloth,
	by: null,
	people: [],
	archivedAt: archivedAt?.toISOString() ?? null,
	cover: null,
});

/**
 * The queries asked for, among those the person gets, as the live definition has them; `days` only
 * where a chart he sees offers it.
 */
function queriesOf(
	def: SpaceDef,
	shown: SpaceDef,
	{ queries, days }: DataAsked,
): [Id, Query][] {
	return (queries ?? Object.keys(shown.queries)).map((id) => {
		const query = Object.hasOwn(shown.queries, id) && def.queries[id];
		if (!query) throw new SpaceError("changed");
		if (days === undefined || days === query.days) return [id, query];
		if (!offersDays(shown, id, days)) throw new SpaceError("changed");
		return [id, { ...query, days }];
	});
}
