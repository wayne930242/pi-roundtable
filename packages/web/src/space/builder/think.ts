import type { SQL } from "bun";
import {
	type Completions,
	ConfigError,
	type ThinkingLevel,
} from "pi-roundtable";
import { type ConsolePresentation, message } from "../../features.ts";
import { errorKind } from "../../pocket/error-kind.ts";
import type { SpaceAccess } from "../access.ts";
import type { Cloth } from "../api-types.ts";
import type { Definitions } from "../definitions.ts";
import { placed } from "../parts.ts";
import { readKinds } from "../rules/kinds.ts";
import { Reader } from "../rules/reader.ts";
import { sampleState } from "../sample.ts";
import { sharedView } from "../shared-view.ts";
import type { SpaceDef } from "../types.ts";
import { changesOf } from "./changes.ts";
import { draw } from "./draw.ts";
import { fitting, runQueries, same } from "./fitness.ts";
import { bothIn, hereOf } from "./here.ts";
import { INSTRUCTIONS } from "./instructions.ts";
import { BUILDER } from "./limits.ts";
import { PlanError, type Planned } from "./plan.ts";
import { type Asked, messageOf, type Retry } from "./prompt.ts";
import { type Plan, readReply } from "./reply.ts";
import { drawnIn, saidBefore, type Talk, wordsBefore } from "./turns.ts";
import type { World } from "./world.ts";

const THINKING: ThinkingLevel = "medium";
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
	access: SpaceAccess,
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
): Promise<Asked> {
	const me = await wordsBefore(sql, talk, id);
	const drawn = await drawnIn(sql, talk);
	return {
		request: me.text,
		talk: await saidBefore(sql, talk, me.id),
		...(base && { space: base }),
		...(drawn && { drawn }),
		world,
	};
}

export type Thought = { say: string } | { plan: Planned };
interface Thinking {
	sql: SQL;
	completions: Completions;
	model: string;
	presentation: ConsolePresentation | undefined;
	signal: AbortSignal;
	/** A call ended without an answer: what kind of error it was. */
	failed(kind: ReturnType<typeof errorKind>): void;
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
		const answer = await complete(messageOf(asked, retry), host);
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
	same(def, base.def);

async function complete(
	text: string,
	{ completions, model, signal, failed }: Thinking,
): Promise<string> {
	const late = AbortSignal.timeout(BUILDER.callMs);
	try {
		return await completions.complete({
			system: INSTRUCTIONS,
			text,
			model,
			thinking: THINKING,
			signal: AbortSignal.any([signal, late]),
		});
	} catch (error) {
		signal.throwIfAborted();
		failed(errorKind(error));
		throw new PlanError(
			error instanceof ConfigError ? "no_model" : "no_answer",
		);
	}
}

function planned(
	{
		will,
		did,
		show,
		notes,
		drops,
		also,
		...named
	}: Plan & Pick<ReturnType<typeof changesOf>, "also">,
	def: SpaceDef,
	{ world }: Asked,
	base: Base | undefined,
	{ presentation }: Thinking,
): Planned {
	const { name = base?.name ?? "", cloth = base?.cloth ?? CLOTH } = named;
	const say = (words: string) => message(presentation, words);
	const state = sampleState(bothIn(def, base?.def), {
		sources: world.sources,
	});
	const { fresh, ...drawing } = draw({
		name,
		def,
		show,
		notes,
		...(base && { base: base.def, renamed: name !== base.name }),
		world,
		state,
		say,
	});
	const page = sharedView(def).def.pages.find(({ id }) => id === show);
	return {
		will,
		did,
		name,
		...(base && { was: base.name }),
		cloth,
		def,
		show,
		fresh,
		drawing,
		drops,
		also: {
			...also,
			here: hereOf({
				def,
				name,
				cloth,
				show,
				...(base && { base }),
				state,
				world,
				say,
			}),
		},
		entry: !!page && placed(page).some(({ type }) => type === "Entry"),
		from: base?.from ?? null,
	};
}
