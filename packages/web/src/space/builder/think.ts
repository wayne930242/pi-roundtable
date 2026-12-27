import type { SQL } from "bun";
import { type ConsolePresentation, message } from "../../features.ts";
import type { Cloth } from "../api-types.ts";
import type { Definitions } from "../definitions.ts";
import { entryKinds } from "../parts.ts";
import { readKinds } from "../rules/kinds.ts";
import { Reader } from "../rules/reader.ts";
import { sharedView } from "../shared-view.ts";
import type { Id, SpaceDef } from "../types.ts";
import { buttonWords } from "./acts.ts";
import { askModel, type ModelHost } from "./ask-model.ts";
import { asLive, changesOf } from "./changes.ts";
import { comparedWith } from "./disclosure.ts";
import { draw } from "./draw.ts";
import { drawingState } from "./draw-samples.ts";
import { fitting, runQueries } from "./fitness.ts";
import { hereOf } from "./here.ts";
import { instructionsFor } from "./instructions.ts";
import type { OwnerWay } from "./knight-way.ts";
import { BUILDER } from "./limits.ts";
import { bothIn } from "./on-page.ts";
import { PlanError, type Planned } from "./plan.ts";
import { type Asked, messageOf, type Retry } from "./prompt.ts";
import { type Plan, readReply } from "./reply.ts";
import { drawnIn, saidBefore, type Talk, wordsBefore } from "./turns.ts";
import { customIn, untried } from "./untried.ts";
import type { World } from "./world.ts";

/** The cover of a new Space whose plan names none. */
const CLOTH: Cloth = "pine";

/** The Space a plan starts from, as it was at one moment. */
export interface Base {
	/** Its live version, and the one that is shown, which is older when the live one does not open. */
	cur: number;
	from: number;
	name: string;
	cloth: Cloth;
	def: SpaceDef;
	past: SpaceDef[];
}
export async function baseOf(
	sql: SQL,
	access: OwnerWay,
	definitions: Definitions,
	id: string | null,
): Promise<Base | undefined> {
	if (id === null) return undefined;
	const space = await access.open(sql, id);
	if (space.archivedAt) throw new PlanError("archived");
	const { version, def } = await definitions.live(sql, space);
	// Only the kinds of an older version bind a new one, and none that this host cannot read.
	const past: SpaceDef[] = (
		await sql`SELECT def->'kinds' AS kinds FROM web_space_versions
			WHERE team_id = ${access.team} AND owner_id = ${space.owner} AND space_id = ${id} AND n <> ${version}`
	).flatMap(({ kinds }: { kinds: unknown }): SpaceDef[] => {
		const r = new Reader();
		const read = readKinds(r, { kinds });
		return r.faults.length
			? []
			: [{ v: 1, kinds: read, queries: {}, pages: [] }];
	});
	const { cur, name, cloth } = space;
	return { cur, from: version, name, cloth, def, past };
}

/** What the model is asked. Everything a prompt may hold is read here, and nothing else of him. */
export async function askedOf(
	sql: SQL,
	talk: Talk,
	id: string,
	base: Base | undefined,
	world: World,
	knight = false,
): Promise<Asked> {
	const me = await wordsBefore(sql, talk, id);
	const drawn = await drawnIn(sql, talk, knight);
	return {
		request: me.text,
		...(knight && { asked_by: "knight" as const }),
		talk: await saidBefore(sql, talk, me.id, knight),
		...(base && { space: base }),
		...(drawn && { drawn }),
		world,
	};
}

export type Thought = { say: string } | { plan: Planned };
interface Thinking extends ModelHost {
	sql: SQL;
	presentation: ConsolePresentation | undefined;
}

/** Asks until an answer is a question, or a plan that passes the checks and can be drawn. */
export async function think(
	asked: Asked,
	base: Base | undefined,
	host: Thinking,
): Promise<Thought> {
	let retry: Retry | undefined;
	let left = { shape: BUILDER.reshapes, repair: BUILDER.repairs };
	let empty = false;
	for (;;) {
		const answer = await askModel(
			{
				system: instructionsFor(asked.world.checker === true),
				text: messageOf(asked, retry, host.presentation),
			},
			host,
		);
		const again = (wrong: string[]): Retry => {
			if (!left.shape) throw new PlanError("no_idea");
			left = { ...left, shape: left.shape - 1 };
			return { answer, wrong };
		};
		const read = readReply(answer, base?.def);
		if (read.is === "say") return { say: read.say };
		if (read.is === "wrong") {
			retry = again(read.wrong);
			continue;
		}
		const checked = fitting(read.plan.def, {
			...(base && { base: base.def }),
			past: base?.past ?? [],
			world: asked.world,
		});
		if (checked.ok) {
			if (base && changesNothing(read.plan, checked.def, base)) {
				// Once more, and then he hears of it: a press on it would do nothing either.
				if (empty || !left.shape)
					return {
						say: message(
							host.presentation,
							"Nothing would change by that, so I drew nothing. What should be different?",
						),
					};
				empty = true;
				retry = again([
					"nothing would change: this is what is live already. Change what was asked for, or say with `say` why it cannot be",
				]);
				continue;
			}
			const { show, pages, also } = changesOf(
				checked.def,
				base?.def,
				read.plan.show,
			);
			if (show === undefined) {
				retry = again([
					`\`show\` is \`${read.plan.show}\`, which stays as it is, while these change: ${pages.map((id) => `\`${id}\``).join(", ")}. Leave them as they are, or show the one that changes most`,
				]);
				continue;
			}
			await runQueries(host.sql, checked.def, {
				sources: asked.world.sources,
				ms: BUILDER.queryMs,
				signal: host.signal,
			});
			const plan = { ...read.plan, show, also };
			return { plan: planned(plan, checked.def, asked, base, host) };
		}
		if (!left.repair) throw new PlanError("no_idea");
		left = { ...left, repair: left.repair - 1 };
		retry = {
			answer,
			wrong: checked.faults.map(({ path, say }) => `${path}: ${say}`),
		};
	}
}

const changesNothing = (
	{ name, cloth }: Plan,
	def: SpaceDef,
	base: Base,
): boolean =>
	(name ?? base.name) === base.name &&
	(cloth ?? base.cloth) === base.cloth &&
	asLive(def, base.def);

function planned(
	{
		will,
		did,
		show,
		notes,
		drops,
		also,
		custom,
		...named
	}: Plan & Pick<ReturnType<typeof changesOf>, "also">,
	def: SpaceDef,
	{ world, asked_by }: Asked,
	base: Base | undefined,
	{ presentation }: Thinking,
): Planned {
	const { name = base?.name ?? "", cloth = base?.cloth ?? CLOTH } = named;
	const say = (words: string) => message(presentation, words);
	const state = drawingState(bothIn(def, base?.def), world);
	const { fresh, ...drawing } = draw({
		name,
		def,
		show,
		notes,
		custom,
		...(base && { base: base.def, renamed: name !== base.name }),
		world,
		state,
		say,
	});
	const page = sharedView(def).def.pages.find(({ id }) => id === show);
	const disclosure =
		base && comparedWith(base.def, world, say, presentation?.locale)(def);
	const compared = {
		def,
		name,
		cloth,
		show,
		...(base && { base }),
		state,
		world,
		say,
	};
	const here = hereOf(compared);
	const buttons: string[] = [];
	if (asked_by === "knight") {
		for (const { words, changed } of buttonWords(compared)) {
			// He reviews every affected button. The knight need not hear an unchanged message.
			if (!here.includes(words)) here.push(words);
			if (changed) buttons.push(words);
		}
	}
	return {
		...(disclosure && { disclosure }),
		will,
		did,
		name,
		...(base && { was: base.name }),
		cloth,
		def,
		show,
		fresh,
		drawing,
		...sketchedIn(def, show, base?.def),
		mark: crypto.randomUUID(),
		drops,
		...(Object.keys(custom).length && { custom }),
		...(buttons.length && { buttons }),
		also: { ...also, here },
		entry: !!page && entryKinds(page).length > 0,
		from: base?.from ?? null,
	};
}

/** Which custom parts he has to know of before he presses; nothing for a plan without one. */
function sketchedIn(
	def: SpaceDef,
	show: Id,
	live: SpaceDef | undefined,
): Pick<Planned, "sketched"> {
	const drawn = customIn(def).some(({ page }) => page === show);
	const parts = untried(def, live).map(({ props }) => props.title);
	return drawn || parts.length ? { sketched: { drawn, parts } } : {};
}
