// The Builder's side of the contract in memory, over the server of `space-fixture.ts`. It does
// nothing by itself: a test says when a drawing comes, which step it is at and how it ends.
import type {
	BuilderRefusalCode,
	BuildStep,
	PlanFault,
	PlanSeen,
	PlanTurn,
	SpaceVersion,
	TalkAsk,
	TalkTurn,
} from "../../../src/api-types.ts";
import { health } from "../../../src/space/example/health.ts";
import type { SpaceDef } from "../../../src/space/types.ts";
import { type SpaceServer, spaceServer, uuid } from "../space-fixture.ts";
import { seenOf } from "./plan-state.ts";

/** What a plan of these tests makes of a Space: one page more, with one part. */
export const withWalks = (def: SpaceDef): SpaceDef => ({
	...def,
	pages: [
		...def.pages,
		{
			id: "walks",
			name: "Walks",
			main: ["walktext"],
			side: [],
			els: {
				walktext: { type: "Text", props: { text: "Every walk you took" } },
			},
		},
	],
});

export const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 300"><text>Walks & more # 100%</text><script>window.ran=1</script></svg>`;

type Version = SpaceVersion & { def: SpaceDef };
const NEW = "new";

export function builderServer(
	seeds: Parameters<typeof spaceServer>[0] = [{ name: "Health" }],
) {
	const server: SpaceServer = spaceServer(seeds);
	const talks = new Map<string, TalkTurn[]>();
	const versions = new Map<string, Version[]>();
	const receipts = new Map<string, () => object>();
	let made = 500;
	let refused: BuilderRefusalCode | undefined;

	const rows = (space: string) => {
		const found = talks.get(space) ?? [];
		talks.set(space, found);
		return found;
	};
	const head = () => {
		made += 1;
		return { id: uuid(made), at: "2026-02-01T08:00:00Z", when: "2/1 08:00" };
	};
	const refuse = (code: BuilderRefusalCode, status = 409) =>
		Response.json({ error: "Refused.", code }, { status });
	const missing = () => Response.json({ error: "Not found." }, { status: 404 });
	const history = (id: string): Version[] => {
		const kept = versions.get(id) ?? [
			{
				n: 1,
				say: "Just made",
				at: "2026-01-01T08:00:00Z",
				when: "1/1 08:00",
				def: server.space(id).view.def,
			},
		];
		versions.set(id, kept);
		return kept;
	};
	const place = (id: string): [TalkTurn[], number, string] => {
		for (const [space, turns] of talks) {
			const at = turns.findIndex((turn) => turn.id === id);
			if (at >= 0) return [turns, at, space];
		}
		throw new Error(`no turn ${id}`);
	};
	const put = (id: string, change: Partial<PlanTurn>): PlanTurn => {
		const [turns, at] = place(id);
		const { may: _may, ...turn } = turns[at] as PlanTurn;
		const next: PlanTurn = { ...turn, ...change };
		turns[at] = next;
		return next;
	};
	const thinking = (): PlanTurn => ({
		...head(),
		kind: "plan",
		state: "thinking",
		drops: [],
		also: { pages: [], kinds: [], added: [], here: [] },
		seenBy: { people: [], entry: false },
		steps: [],
		step: null,
		why: null,
	});
	const once = (
		body: Record<string, unknown>,
		act: () => object | Response,
	) => {
		const id = String(body.requestId);
		const again = receipts.get(id);
		if (again) return Response.json(again());
		if (refused) {
			const code = refused;
			refused = undefined;
			return refuse(code);
		}
		const answer = act();
		if (answer instanceof Response) return answer;
		receipts.set(id, () => answer);
		return Response.json(answer);
	};
	const atWork = (space: string) =>
		rows(space).some(
			(turn) =>
				turn.kind === "plan" &&
				(turn.state === "thinking" || turn.state === "building"),
		);

	/** The plan is what stood on the page that was pressed or spoken at. */
	const isAs = (turn: PlanTurn, { state, mark }: Partial<PlanSeen>) =>
		turn.state === state && turn.mark === mark;

	const b = {
		server,
		/** How many rows a page of the talk has. */
		page: 40,
		/** The next request is refused so. */
		refuse(code: BuilderRefusalCode) {
			refused = code;
		},
		rows,
		/** The newest plan of a talk. */
		plan(space = uuid(1)): PlanTurn {
			const found = rows(space).findLast((turn) => turn.kind === "plan");
			if (found?.kind !== "plan") throw new Error("no plan");
			return found;
		},
		asks: () =>
			server
				.writes()
				.filter(({ path }) => path === "spaces/talk")
				.map(({ body }) => body as unknown as TalkAsk),
		presses: () =>
			server.writes().filter(({ path }) => path.startsWith("spaces/plans/")),
		/** Puts a request and its plan there, as another page of this login would. */
		ask(text: string, space = uuid(1)): PlanTurn {
			const plan = thinking();
			rows(space).push({ ...head(), kind: "me", text }, plan);
			return plan;
		},
		put,
		draw(change: Partial<PlanTurn> = {}, space = uuid(1)): PlanTurn {
			const { id } = b.plan(space);
			for (const turn of rows(space))
				if (
					turn.kind === "plan" &&
					turn.id !== id &&
					["open", "failed", "stopped"].includes(turn.state)
				) {
					const {
						drawing: _drawing,
						mark: _mark,
						...old
					} = put(turn.id, {
						state: "replaced",
					});
					const [turns, at] = place(turn.id);
					turns[at] = old;
				}
			return put(id, {
				state: "open",
				may: "build",
				will: "There will be a page for your walks.",
				did: "Has a page for walks now",
				mark: `drawing ${++made}`,
				drawing: {
					svg: SVG,
					width: 340,
					height: 300,
					space: "Health",
					page: "Walks",
					parts: ["Every walk", "Record a walk"],
				},
				...change,
			});
		},
		/** The Builder had a question: the plan becomes a `say` under its id. */
		say(text: string, space = uuid(1)): void {
			const { id, at, when } = b.plan(space);
			const [turns, index] = place(id);
			turns[index] = { id, at, when, kind: "say", text };
		},
		step(step: BuildStep, space = uuid(1)): PlanTurn {
			return put(b.plan(space).id, {
				state: "building",
				step,
				...(step !== "swap" && { may: "stop" as const }),
			});
		},
		fail(why: PlanFault, change: Partial<PlanTurn> = {}, space = uuid(1)) {
			return put(b.plan(space).id, {
				state: "failed",
				why,
				may: "build",
				...change,
			});
		},
		/** The new version goes live, with the rows of the talk where they belong then. */
		live(space = uuid(1)): string {
			const plan = b.plan(space);
			let id = space;
			let before: number | null = null;
			if (space === NEW || space.startsWith("new:")) {
				id = server.put({ name: "Walks", def: withWalks(health) });
				history(id);
				talks.set(id, rows(space));
				talks.delete(space);
			} else {
				const kept = server.space(id);
				before = kept.view.version;
				const all = history(id);
				const def = withWalks(kept.view.def);
				all.unshift({
					n: all.length + 1,
					say: plan.did ?? "",
					at: "2026-02-01T08:05:00Z",
					when: "2/1 08:05",
					def,
				});
				kept.view = {
					...kept.view,
					def,
					version: all.length,
					rev: kept.view.rev + 1,
				};
			}
			put(plan.id, {
				state: "live",
				step: "swap",
				live: {
					space: id,
					version: server.space(id).view.version,
					before,
					page: "walks",
					fresh: ["walktext"],
				},
			});
			return id;
		},
		history,
	};

	server.more = (method, [area = "", item, act, use], query, body) => {
		if (area === "talk") {
			const draft =
				method === "GET"
					? query.get("draft")
					: (body.draft as string | undefined);
			const space = draft
				? `new:${draft}`
				: ((method === "GET" ? query.get("space") : (body.space as string)) ??
					NEW);
			if (draft && !talks.has(space)) return missing();
			if (method === "POST" && item === "discard" && draft) {
				if (atWork(space)) return refuse("busy");
				const last = rows(space).at(-1);
				if (
					!last ||
					body.last !== last.id ||
					(last.kind === "plan" ? !isAs(last, body) : body.state !== undefined)
				)
					return refuse("changed");
				talks.delete(space);
				return Response.json({});
			}
			if (method === "GET") {
				const all = rows(space);
				const before = query.get("before");
				const end = before
					? all.findIndex(({ id }) => id === before)
					: all.length;
				const from = Math.max(0, end - b.page);
				const last = all.findLast((turn) => turn.kind === "plan");
				return Response.json({
					space: space === NEW || draft ? null : space,
					...(draft && { draft }),
					turns: all.slice(from, end),
					earlier: from > 0,
					busy: atWork(space),
					...(last && { last: { plan: last.id, ...seenOf(last) } }),
				});
			}
			return once(body, () => {
				if (atWork(space)) return refuse("busy");
				const last = rows(space).findLast((turn) => turn.kind === "plan");
				const saw = body.saw as TalkAsk["saw"];
				if (last?.id !== saw?.plan || (last && saw && !isAs(last, saw)))
					return refuse("changed");
				const turn = b.ask(String(body.text), space);
				return { me: rows(space).at(-2), turn };
			});
		}
		if (area === "plans") {
			let found: ReturnType<typeof place>;
			try {
				found = place(item ?? "");
			} catch {
				return missing();
			}
			const [turns, at, space] = found;
			const turn = turns[at] as PlanTurn;
			if (method === "GET") return Response.json(turn);
			return once(body, () => {
				if (turn.kind !== "plan" || !isAs(turn, body) || turn.may !== act)
					return refuse("changed");
				if (act === "stop")
					return put(turn.id, { state: "stopped", may: "build" });
				if (atWork(space)) return refuse("busy");
				return turn.drawing
					? put(turn.id, {
							state: "building",
							why: null,
							steps: ["join", "swap"],
							step: "join",
							may: "stop",
						})
					: put(turn.id, { state: "thinking", why: null });
			});
		}
		if (item === "versions") {
			const kept = server.spaces.get(area);
			if (!kept) return missing();
			const all = history(area);
			if (method === "GET")
				return Response.json({
					version: kept.view.version,
					versions: all.map(({ def: _def, ...one }) => one),
				});
			return once(body, () => {
				const one = all.find(({ n }) => n === Number(act));
				if (use !== "use" || !one) return missing();
				if (body.from !== kept.view.version) return refuse("changed");
				if (one.shut) return refuse("shut");
				const { version: before, rev } = kept.view;
				kept.view = {
					...kept.view,
					def: one.def,
					version: one.n,
					rev: rev + 1,
				};
				return { version: one.n, before, rev: rev + 1 };
			});
		}
		return undefined;
	};
	return b;
}
export type BuilderServer = ReturnType<typeof builderServer>;
