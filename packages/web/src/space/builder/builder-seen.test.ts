import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	type BuilderHost,
	builderHost,
	heldRecords,
	onePageMore,
	seenOf,
	uuid,
} from "../../testing/builder-host.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import type { PlanTurn, TalkAsked } from "../api-types.ts";
import { health } from "../example/health.ts";
import { BUILDER } from "./limits.ts";

/** A press is about what its page showed. Another device may have brought the plan further by then. */
describeDb("a press on a plan that is not what he saw", () => {
	let host: BuilderHost;
	const seeded = () =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [health] });
	const press = (act: "build" | "stop", id: string, saw: object) =>
		host.refusal(
			host.request(`/plans/${id}/${act}`, "POST", {
				requestId: uuid(),
				...saw,
			}),
		);
	const planOf = async (id: string) => (await host.turn(id)) as PlanTurn;
	/** Failed before anything was drawn. */
	const undrawn = async (space: string) => {
		const { turn } = await host.ask("Weight", space);
		(await host.model.next()).fail(new Error("away"));
		return host.settled(turn.id, "failed");
	};
	const CHANGED: [number, "changed"] = [409, "changed"];

	beforeAll(async () => {
		host = await builderHost();
	}, 30_000);
	afterAll(async () => host?.stop());
	afterEach(async () => {
		await host.sql`UPDATE web_space_turns SET at = at - interval '2 hours'`;
	});

	test("“try again” on a failure does not build the drawing that another device got meanwhile", async () => {
		const space = await seeded();
		const failed = await undrawn(space);
		expect(failed).not.toHaveProperty("mark");
		await host.press("build", failed.id);
		(await host.model.next()).answer(JSON.stringify(onePageMore()));
		const open = await host.settled(failed.id, "open");
		expect(open.mark).toBeTruthy();
		expect(await press("build", failed.id, seenOf(failed))).toEqual(CHANGED);
		expect((await planOf(failed.id)).state).toBe("open");

		// The very same state is not enough: this failure has a drawing, and that one had none.
		await host.sql`UPDATE web_space_turns SET state = 'failed', why = 'no_tester' WHERE id = ${failed.id}`;
		expect(await press("build", failed.id, seenOf(failed))).toEqual(CHANGED);
		expect((await planOf(failed.id)).state).toBe("failed");
		expect((await host.view(space)).version).toBe(1);
		const { requestId, ...saw } = {
			requestId: uuid(),
			state: "failed",
			mark: open.mark,
		};
		await host.post(`/plans/${failed.id}/build`, { requestId, ...saw });
		await host.settled(failed.id, "live");
	});

	test("each drawing has a mark of its own, also when it is drawn word for word again", async () => {
		const space = await seeded();
		const first = await host.drawn("Weight", onePageMore(), space);
		const second = await host.drawn("Again", onePageMore(), space);
		expect(second.drawing).toEqual(first.drawing as never);
		expect(second.mark).not.toBe(first.mark);
		expect(await planOf(first.id)).not.toHaveProperty("mark");
		expect(await press("build", second.id, seenOf(first))).toEqual(CHANGED);
	});

	test("“do not build it” and “build it after all” count for the state they stood at", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		const free = await heldRecords(host.sql);
		try {
			const building = await host.press("build", open.id);
			expect(await press("build", open.id, seenOf(open))).toEqual(CHANGED);
			expect(await press("stop", open.id, seenOf(open))).toEqual(CHANGED);
			expect((await planOf(open.id)).state).toBe("building");
			const stopped = await host.press("stop", open.id);
			expect(await press("stop", open.id, seenOf(building))).toEqual(CHANGED);
			// It is stopped, and a page that still shows the drawing cannot tell.
			expect(await press("build", open.id, seenOf(open))).toEqual(CHANGED);
			expect(stopped.mark).toBe(open.mark ?? "");
		} finally {
			await free();
		}
		expect((await planOf(open.id)).state).toBe("stopped");
	});

	test("a press says what it saw, and in no other form", async () => {
		const open = await host.drawn("Weight", onePageMore(), await seeded());
		for (const saw of [
			{},
			{ mark: open.mark },
			{ state: "gone", mark: open.mark },
			{ state: "open", mark: 1 },
			{ ...seenOf(open), more: 1 },
		])
			expect(await press("build", open.id, saw)).toEqual([400, "bad_request"]);
		expect((await planOf(open.id)).state).toBe("open");
	});

	test("other words, or another way, are asked about the plan that stood there", async () => {
		const space = await seeded();
		const first = await host.drawn("Weight", onePageMore(), space);
		const second = await host.drawn("Again", onePageMore(), space);
		const say = (saw?: object) =>
			host.refusal(
				host.request("/talk", "POST", {
					requestId: uuid(),
					space,
					text: "Put it first",
					...(saw && { saw }),
				}),
			);
		for (const saw of [
			undefined,
			{ plan: first.id, ...seenOf(first) },
			{ plan: second.id, ...seenOf(first) },
			{ plan: second.id, state: "failed", mark: second.mark },
		])
			expect(await say(saw)).toEqual(CHANGED);
		expect(await say({ plan: "x", ...seenOf(second) })).toEqual([
			400,
			"bad_request",
		]);
		expect((await host.talk(space)).turns).toHaveLength(4);
		expect(await host.model.quiet()).toBe(true);
		const asked = await host.ask("Put it first", space);
		(await host.model.next()).answer(JSON.stringify({ say: "Before what?" }));
		await host.settledAs(asked.turn.id, "say");
	});

	test("the talk tells what the last plan is, also when it is further back than its rows", async () => {
		const space = await seeded();
		const { last: none } = await host.talk(space);
		expect(none).toBeUndefined();
		const open = await host.drawn("Weight", onePageMore(), space);
		const real = { ...BUILDER };
		Object.assign(BUILDER, { turns: 3 });
		try {
			for (const text of ["One", "Two"]) {
				const { last } = await host.talk(space);
				expect(last).toEqual({ plan: open.id, ...seenOf(open) } as never);
				const { turn } = await host.post<TalkAsked>("/talk", {
					requestId: uuid(),
					space,
					text,
					saw: last,
				});
				(await host.model.next()).answer(JSON.stringify({ say: "Which?" }));
				await host.settledAs(turn.id, "say");
			}
			const { turns, last } = await host.talk(space);
			expect(turns.some(({ kind }) => kind === "plan")).toBe(false);
			expect(last?.plan).toBe(open.id);
			// The rows before those tell the same.
			const older = await host.talk(space, "owner", `&before=${turns[0]?.id}`);
			expect(older.last).toEqual(last as never);
		} finally {
			Object.assign(BUILDER, real);
		}
	});

	test("words can be said to a plan that was replaced, whose drawing is not shown any more", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		await host.sql`UPDATE web_space_turns SET state = 'replaced', why = 'moved' WHERE id = ${open.id}`;
		const { last } = await host.talk(space);
		expect(last).toEqual({ plan: open.id, state: "replaced" });
		const { turn } = await host.ask("Weight again", space);
		(await host.model.next()).answer(JSON.stringify({ say: "Which?" }));
		await host.settledAs(turn.id, "say");
	});

	test("a request is the same one only with the same words about the same plan", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		const saw = { plan: open.id, ...seenOf(open) };
		const said = { requestId: uuid(), space, text: "Put it first", saw };
		const { turn } = await host.post<TalkAsked>("/talk", said);
		const call = await host.model.next();
		const REUSED: [number, "reused"] = [409, "reused"];
		const again = (path: string, body: object) =>
			host.refusal(host.request(path, "POST", body));
		expect(
			await again("/talk", { ...said, saw: { ...saw, state: "failed" } }),
		).toEqual(REUSED);
		expect((await host.post<TalkAsked>("/talk", said)).turn.id).toBe(turn.id);
		call.answer(JSON.stringify(onePageMore()));
		const drawn = await host.settled(turn.id, "open");
		const press = { requestId: uuid(), ...seenOf(drawn) };
		await host.post(`/plans/${turn.id}/build`, press);
		expect(
			await again(`/plans/${turn.id}/build`, { ...press, state: "failed" }),
		).toEqual(REUSED);
		await host.settled(turn.id, "live");
	});
});
