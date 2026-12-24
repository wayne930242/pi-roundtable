import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	onePageMore,
	uuid,
} from "../../testing/builder-host.ts";
import { FakeModel } from "../../testing/fake-completions.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import type { PlanTurn } from "../api-types.ts";
import { health } from "../example/health.ts";
import { BUILDER } from "./limits.ts";

/** Nobody reads a record until `free`: a build waits at the step that runs its queries. */
async function heldRecords(sql: SQL) {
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

describeDb("a run of the Builder that does not come to its end", () => {
	const team = uuid();
	const model = new FakeModel();
	const real = { ...BUILDER };
	let host: BuilderHost;
	const start = async () => {
		host = await builderHost({ team }, model);
	};
	const seeded = () =>
		seedSpace(host.sql, { team, owner: OWNER, defs: [health] });

	beforeAll(async () => {
		Object.assign(BUILDER, { sweepMs: 100 });
		await start();
	}, 30_000);
	afterEach(async () => {
		Object.assign(BUILDER, real, { sweepMs: 100 });
		await host.sql`UPDATE web_space_turns SET at = at - interval '2 hours'`;
	});
	afterAll(async () => {
		Object.assign(BUILDER, real);
		await host?.stop();
	});

	test("a build is stopped, changes nothing, and can be done after all", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		expect(
			await host.refusal(
				host.request(`/plans/${open.id}/stop`, "POST", { requestId: uuid() }),
			),
		).toEqual([409, "changed"]);
		const free = await heldRecords(host.sql);
		try {
			const building = await host.press("build", open.id);
			expect(building).toMatchObject({
				state: "building",
				may: "stop",
				steps: ["join", "swap"],
				step: "join",
			});
			const body = { requestId: uuid() };
			const stopped = await host.post(`/plans/${open.id}/stop`, body);
			expect(stopped).toMatchObject({
				state: "stopped",
				step: "join",
				may: "build",
				will: open.will,
			});
			expect(await host.post(`/plans/${open.id}/stop`, body)).toEqual(stopped);
		} finally {
			await free();
		}
		await Bun.sleep(150);
		expect((await host.view(space)).version).toBe(1);
		expect(((await host.turn(open.id)) as PlanTurn).state).toBe("stopped");
		await host.press("build", open.id);
		await host.settled(open.id, "live");
		expect((await host.view(space)).version).toBe(2);
	});

	test("a stopped build whose Space has another version by now is replaced", async () => {
		const space = await seeded();
		const [first, second] = [
			await host.made("Weight", onePageMore(), space),
			await host.drawn(
				"Names",
				{
					...onePageMore({ queries: {} }),
					pages: health.pages.map(({ id }) => ({ keep: id })),
					drop: ["weight"],
					show: "today",
					notes: [],
				},
				space,
			),
		];
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", second.id);
			await host.press("stop", second.id);
		} finally {
			await free();
		}
		await host.use(space, 1, first.live?.version ?? 0);
		expect((await host.turn(second.id)) as PlanTurn).not.toHaveProperty("may");
		expect(await host.press("build", second.id)).toMatchObject({
			state: "replaced",
			why: "moved",
		});
		expect((await host.view(space)).version).toBe(1);
	});

	test("a run cut off by a restart is done once more, and a second cut ends it", async () => {
		const space = await seeded();
		const made = await host.ask("Weight", space);
		const lost = await host.ask("Log my weight");
		const words = (call: { text: string }) => JSON.parse(call.text).request;
		await model.next();
		await model.next();
		await host.stop();
		await start();
		const calls = [await model.next(), await model.next()];
		calls
			.find((call) => words(call) === "Weight")
			?.answer(JSON.stringify(onePageMore()));
		await host.settled(made.turn.id, "open");
		await host.stop();
		await start();
		expect(await host.settled(lost.turn.id, "failed")).toMatchObject({
			why: "cut",
			step: null,
			may: "build",
		});
		expect(await model.quiet()).toBe(true);
		expect((await host.shelf()).spaces.map(({ id }) => id)).toContain(space);
		// What he asks for again is a run of its own, with a cut of its own to spare.
		await host.press("build", lost.turn.id);
		(await model.next()).answer(JSON.stringify(answerFor()));
		await host.settled(lost.turn.id, "open");
	}, 60_000);

	test("a killed build is taken up when its lease is over, and swaps once", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		// As a process leaves it that dies in the middle of a build.
		const dead = async (until: number, cuts: number) => {
			await host.sql`UPDATE web_space_turns SET state = 'building', step = 'swap',
				body = body || jsonb_build_object('steps', '["join","swap"]'::jsonb, 'run',
					jsonb_build_object('by', ${uuid()}::text, 'until', extract(epoch from clock_timestamp()) + ${until}::float8,
						'cuts', ${cuts}::int, 'login', body #> '{login}'))
				WHERE id = ${open.id}`;
		};
		await dead(60, 0);
		await Bun.sleep(400);
		expect(((await host.turn(open.id)) as PlanTurn).state).toBe("building");
		await dead(-1, 1);
		expect(await host.settled(open.id, "failed")).toMatchObject({
			why: "cut",
			may: "build",
		});
		await dead(-1, 0);
		await host.settled(open.id, "live");
		expect((await host.versions(space)).versions.map(({ n }) => n)).toEqual([
			2, 1,
		]);
	});

	test("two host processes never run the same row", async () => {
		const beside = await builderHost({ team }, new FakeModel());
		try {
			const space = await seeded();
			const asked = await host.ask("Weight", space);
			const call = await model.next();
			expect(await beside.model.quiet(400)).toBe(true);
			call.answer(JSON.stringify(onePageMore()));
			await host.settled(asked.turn.id, "open");

			// The other process may be the one he reaches to stop a build of this one.
			const free = await heldRecords(host.sql);
			try {
				await host.press("build", asked.turn.id);
				await beside.press("stop", asked.turn.id);
			} finally {
				await free();
			}
			await Bun.sleep(300);
			expect((await host.view(space)).version).toBe(1);

			// A process that was held up for longer than its lease has lost the row.
			Object.assign(BUILDER, { leaseMs: 200, beatMs: 60_000 });
			const slow = await host.ask("Again", space);
			const first = await Promise.race([
				model.next(8000),
				beside.model.next(8000),
			]);
			const next = await Promise.race([
				model.next(8000),
				beside.model.next(8000),
			]);
			first.answer(JSON.stringify(onePageMore({ will: "From the first." })));
			await Bun.sleep(100);
			next.answer(JSON.stringify(onePageMore({ will: "From the second." })));
			expect(
				await host.settled(slow.turn.id, "open", "failed"),
			).not.toMatchObject({ will: "From the first." });
		} finally {
			await beside.stop();
		}
	}, 60_000);

	test("a model that fails, is not there, or takes too long says so", async () => {
		const space = await seeded();
		const failing = await host.ask("Weight", space);
		(await model.next()).fail(new Error("MARK-PROVIDER"));
		expect(await host.settled(failing.turn.id, "failed")).toMatchObject({
			why: "no_answer",
			may: "build",
		});
		const { ConfigError } = await import("pi-roundtable");
		const without = await host.ask("Weight", space);
		(await model.next()).fail(new ConfigError("no such model"));
		expect(await host.settled(without.turn.id, "failed")).toMatchObject({
			why: "no_model",
		});
		Object.assign(BUILDER, { callMs: 100 });
		const slow = await host.ask("Weight", space);
		const call = await model.next();
		expect(await host.settled(slow.turn.id, "failed")).toMatchObject({
			why: "no_answer",
		});
		expect(call.signal.aborted).toBe(true);
	});

	test("a login that has ended by then puts nothing live", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", open.id);
			host.gate(true);
		} finally {
			await free();
		}
		await Bun.sleep(300);
		host.gate(false);
		expect(await host.settled(open.id, "failed")).toMatchObject({
			why: "signed_out",
		});
		expect((await host.view(space)).version).toBe(1);
	});
});
