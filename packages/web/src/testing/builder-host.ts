import { expect } from "bun:test";
import type { SQL } from "bun";
import type {
	BuilderRefusal,
	PlanState,
	PlanTurn,
	TalkAsked,
	TalkTurn,
	TalkView,
	VersionsView,
	VersionUsed,
} from "../space/api-types.ts";
import { health } from "../space/example/health.ts";
import type { SpaceDef } from "../space/types.ts";
import { until } from "./app-fixture.ts";
import { FakeModel } from "./fake-completions.ts";
import { type SpaceHost, spaceHost, watch } from "./space-host.ts";

export const uuid = (): string => crypto.randomUUID();

/** The example without its schedule, which no owner of these hosts has. */
export const starter: SpaceDef = {
	...health,
	pages: health.pages.map((page) => {
		const { recovery: _, ...els } = page.els;
		return { ...page, side: page.side.filter((id) => id !== "recovery"), els };
	}),
};

/** What a model answers for a whole new Space made of these pages. */
export const answerFor = (def: SpaceDef = starter, more: object = {}) => ({
	will: "You will have a page for today and one for each record.",
	did: "Made with its first pages",
	name: "Health",
	cloth: "wine",
	kinds: def.kinds,
	queries: def.queries,
	pages: def.pages,
	show: def.pages[0]?.id,
	notes: [],
	...more,
});
/** The answer that puts one new page behind those that are there. */
export const onePageMore = (more: object = {}) => ({
	will: "There will be a page with every weight.",
	did: "Has a page for weight now",
	queries: { kg_all: { from: "kg", pick: "rows" } },
	pages: [
		...health.pages.map(({ id }) => ({ keep: id })),
		{
			id: "weight",
			name: "Weight",
			main: ["kg_table"],
			side: [],
			els: {
				kg_table: {
					type: "Table",
					props: {
						title: "Every weight",
						queries: ["kg_all"],
						columns: ["when", "text"],
					},
				},
			},
		},
	],
	show: "weight",
	notes: [{ el: "kg_table", lines: ["All of", "them"] }],
	...more,
});

/** What a page that shows this plan says it saw when he presses. */
export const seenOf = (turn: TalkTurn): object =>
	turn.kind === "plan"
		? { state: turn.state, ...(turn.mark && { mark: turn.mark }) }
		: {};
export const lastPlan = ({ turns }: TalkView): PlanTurn | undefined =>
	turns.findLast((turn): turn is PlanTurn => turn.kind === "plan");

/** A host whose Builder asks a model that waits for the test. */
export async function builderHost(
	options: Parameters<typeof spaceHost>[0] = {},
	model = new FakeModel(),
) {
	const host = await spaceHost({
		spaces: { sources: [watch] },
		...options,
		plugins: [model.plugin, ...(options.plugins ?? [])],
	});
	return { ...host, model, ...hands(host, model) };
}
export type BuilderHost = Awaited<ReturnType<typeof builderHost>>;

function hands(host: SpaceHost, model: FakeModel) {
	async function ok<T>(asked: Promise<Response>): Promise<T> {
		const response = await asked;
		const text = await response.text();
		expect([response.status, response.status === 200 ? "" : text]).toEqual([
			200,
			"",
		]);
		return JSON.parse(text) as T;
	}
	const post = <T>(path: string, body: object, who = "owner") =>
		ok<T>(host.request(path, "POST", body, who));
	const talk = (space?: string, who = "owner", more = "") =>
		ok<TalkView>(
			host.request(
				`/talk${space ? `?space=${space}${more}` : ""}`,
				"GET",
				undefined,
				who,
			),
		);
	const turn = (id: string, who = "owner") =>
		ok<TalkTurn>(host.request(`/plans/${id}`, "GET", undefined, who));
	/** Says something as a page does that shows the talk as it is now. */
	const ask = async (text: string, space?: string, who = "owner") => {
		const plan = lastPlan(await talk(space, who));
		return post<TalkAsked>(
			"/talk",
			{
				requestId: uuid(),
				text,
				...(space && { space }),
				...(plan && { saw: { plan: plan.id, ...seenOf(plan) } }),
			},
			who,
		);
	};
	/** Presses on a plan as it is now. */
	const press = async (act: "build" | "stop", id: string, who = "owner") =>
		post<PlanTurn>(
			`/plans/${id}/${act}`,
			{ requestId: uuid(), ...seenOf(await turn(id, who)) },
			who,
		);
	/** The plan once it is in one of these states. */
	const settled = (id: string, ...states: PlanState[]) =>
		until(async () => {
			const now = await turn(id);
			return now.kind === "plan" && states.includes(now.state)
				? now
				: undefined;
		}, 8000);
	/** The turn once it is of this kind: a plan that thought may have become a `say`. */
	const settledAs = (id: string, kind: TalkTurn["kind"]) =>
		until(async () => {
			const now = await turn(id);
			return now.kind === kind ? now : undefined;
		}, 8000);
	/** Asks, lets the model answer, and gives the drawing. */
	async function drawn(
		text: string,
		answer: object,
		space?: string,
		who = "owner",
	): Promise<PlanTurn> {
		const asked = await ask(text, space, who);
		const call = await model.next();
		call.answer(JSON.stringify(answer));
		return until(async () => {
			const now = await turn(asked.turn.id, who);
			if (now.kind !== "plan" || now.state === "thinking") return undefined;
			expect([now.state, now.why]).toEqual(["open", null]);
			return now;
		}, 8000);
	}
	return {
		post,
		talk,
		turn,
		ask,
		press,
		settled,
		settledAs,
		drawn,
		/** Draws, builds, and gives the plan once it is live. */
		async made(text: string, answer: object, space?: string) {
			const { id } = await drawn(text, answer, space);
			await press("build", id);
			return settled(id, "live");
		},
		versions: (id: string) => ok<VersionsView>(host.request(`/${id}/versions`)),
		use: (id: string, n: number, from: number, requestId = uuid()) =>
			post<VersionUsed>(`/${id}/versions/${n}/use`, { requestId, from }),
		async refusal(asked: Promise<Response>) {
			const response = await asked;
			const { code } = (await response.json()) as BuilderRefusal;
			return [response.status, code];
		},
	};
}

/** Holds what an owner's asks, presses, drawings and swaps wait for, each in its turn. */
export async function heldTalk(sql: SQL, team: string, owner: string) {
	const held = Promise.withResolvers<void>();
	const ready = Promise.withResolvers<number>();
	const lock = sql.begin(async (tx) => {
		await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`web-space ${team} ${owner}`}, 0))`;
		const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid`;
		ready.resolve(pid);
		await held.promise;
	});
	const pid = await ready.promise;
	return {
		/** Someone waits for it by now. */
		awaited: () =>
			until(async () => {
				const [row] = await sql`SELECT 1 FROM pg_stat_activity
					WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
				return row;
			}),
		async free() {
			held.resolve();
			await lock;
		},
	};
}

/** Nobody reads a record until `free`: a build waits at the step that runs its queries. */
export async function heldRecords(sql: SQL) {
	const held = Promise.withResolvers<void>();
	const ready = Promise.withResolvers<void>();
	const lock = sql.begin(async (tx) => {
		await tx`LOCK TABLE web_space_records IN ACCESS EXCLUSIVE MODE`;
		ready.resolve();
		await held.promise;
	});
	await ready.promise;
	return async () => {
		held.resolve();
		await lock;
	};
}
