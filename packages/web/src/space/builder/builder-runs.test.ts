import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { ConfigError } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	heldRecords,
	onePageMore,
	seenOf,
	uuid,
} from "../../testing/builder-host.ts";
import { FakeModel } from "../../testing/fake-completions.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import type { PlanTurn } from "../api-types.ts";
import { health } from "../example/health.ts";
import { BUILDER } from "./limits.ts";
import { addAsked, settle, takeCut, turnsOf } from "./turns.ts";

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
				host.request(`/plans/${open.id}/stop`, "POST", {
					requestId: uuid(),
					...seenOf(open),
				}),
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
			const body = { requestId: uuid(), ...seenOf(building) };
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
		const { turn } = await host.ask("Weight", space);
		const call = await model.next();
		const [{ login }] =
			await host.sql`SELECT body->'login' AS login FROM web_space_turns WHERE id = ${turn.id}`;
		call.answer(JSON.stringify(onePageMore()));
		const open = await host.settled(turn.id, "open");
		// As a process leaves it that dies in the middle of a build.
		const dead = async (until: number, cuts: number) => {
			await host.sql`UPDATE web_space_turns SET state = 'building', step = 'swap',
				body = body || jsonb_build_object('steps', '["join","swap"]'::jsonb,
					'login', ${JSON.stringify(login)}::text::jsonb, 'run',
					jsonb_build_object('by', ${uuid()}::text, 'until', extract(epoch from clock_timestamp()) + ${until}::float8,
						'cuts', ${cuts}::int))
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
		// It was at the swap when it was cut off, and is there again at its end.
		expect((await host.settled(open.id, "live")).step).toBe("swap");
		expect((await host.versions(space)).versions.map(({ n }) => n)).toEqual([
			2, 1,
		]);
	});

	test("a row holds the login only as long as a run of it goes on", async () => {
		const space = await seeded();
		const held = async (id: string) => {
			const [row] =
				await host.sql`SELECT state, body ? 'login' AS login, body ? 'run' AS run
				FROM web_space_turns WHERE id = ${id}`;
			return [row.state, row.login, row.run];
		};
		const first = await host.ask("Weight", space);
		const call = await model.next();
		expect(await held(first.turn.id)).toEqual(["thinking", true, true]);
		call.answer(JSON.stringify(onePageMore()));
		await host.settled(first.turn.id, "open");
		expect(await held(first.turn.id)).toEqual(["open", false, false]);
		const { id } = await host.drawn("Weight, again", onePageMore(), space);
		expect(await held(first.turn.id)).toEqual(["replaced", false, false]);
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", id);
			expect(await held(id)).toEqual(["building", true, true]);
			await host.press("stop", id);
			expect(await held(id)).toEqual(["stopped", false, false]);
		} finally {
			await free();
		}
		await host.press("build", id);
		await host.settled(id, "live");
		expect(await held(id)).toEqual(["live", false, false]);

		const failing = await host.ask("Other", space);
		(await model.next()).fail(new Error("away"));
		await host.settled(failing.turn.id, "failed");
		expect(await held(failing.turn.id)).toEqual(["failed", false, false]);
		const cut = await host.ask("Other", space);
		await model.next();
		await host.sql`UPDATE web_space_turns SET body =
			jsonb_set(jsonb_set(body, '{run,until}', '0'), '{run,cuts}', '1') WHERE id = ${cut.turn.id}`;
		expect(await host.settled(cut.turn.id, "failed")).toMatchObject({
			why: "cut",
		});
		expect(await held(cut.turn.id)).toEqual(["failed", false, false]);
	});

	test("an older version that this host cannot read is no hindrance, and one that it can still binds", async () => {
		const odd = [
			{ parts: [] },
			{ kinds: { bp: {} } },
			{ kinds: [{ id: "bp" }] },
		];
		const mood = (type: string) => ({
			id: "mood",
			name: "Mood",
			show: "{how}",
			fields: [{ id: "how", name: "How", type }],
		});
		const space = await seedSpace(host.sql, {
			team,
			owner: OWNER,
			defs: [
				...odd.map((def) => ({ v: 9, ...def }) as never),
				{ ...health, kinds: [...health.kinds, mood("number")] } as never,
				health,
			],
		});
		await host.drawn("Weight", onePageMore(), space);
		await host.ask("My mood", space);
		(await model.next()).answer(
			JSON.stringify(onePageMore({ kinds: [mood("text")] })),
		);
		const again = await model.next();
		expect(JSON.parse(again.text).wrong.join()).toContain("mood.how");
		again.answer(JSON.stringify({ say: "Which one?" }));
	});

	test("however many host processes look for work, one gets a row", async () => {
		// Another team, so that this host leaves the row alone.
		const other = { team: uuid(), owner: OWNER, space: null };
		const { plan } = await host.sql.begin((tx) =>
			addAsked(tx, other, { text: "Weight", login: {}, by: uuid() }),
		);
		const look = async () => {
			const found = await Promise.all(
				Array.from({ length: 6 }, () => takeCut(host.sql, other.team)),
			);
			return {
				taken: found.flatMap(({ taken }) => taken.map(({ id }) => id)),
				failed: found.flatMap(({ failed }) => failed.map(({ id }) => id)),
			};
		};
		const over = () =>
			host.sql`UPDATE web_space_turns SET body = jsonb_set(body, '{run,until}', '1') WHERE id = ${plan}`;
		expect(await look()).toEqual({ taken: [], failed: [] });
		await over();
		expect(await look()).toEqual({ taken: [plan], failed: [] });
		expect(await look()).toEqual({ taken: [], failed: [] });
		await over();
		expect(await look()).toEqual({ taken: [], failed: [plan] });
		expect(await look()).toEqual({ taken: [], failed: [] });
	});

	test("the rows of a talk stand in the order they were written, also from the ninth to the tenth", async () => {
		const talk = { team: uuid(), owner: OWNER, space: null };
		const ids = new Map([8, 9, 10, 11, 99, 100].map((n) => [n, uuid()]));
		for (const [n, id] of ids)
			await host.sql`INSERT INTO web_space_turns (team_id, owner_id, id, seq, kind, body)
				OVERRIDING SYSTEM VALUE VALUES (${talk.team}, ${OWNER}, ${id}, ${n}, 'me', '{"text":"x"}')`;
		const read = async (limit: number, before?: number) => {
			const from = before === undefined ? undefined : ids.get(before);
			const rows = await turnsOf(host.sql, talk, {
				limit,
				...(from !== undefined && { before: from }),
			});
			return rows.map(({ id }) => [...ids].find(([, one]) => one === id)?.[0]);
		};
		expect(await read(9)).toEqual([100, 99, 11, 10, 9, 8]);
		expect(await read(2)).toEqual([100, 99]);
		expect(await read(1, 100)).toEqual([99]);
		expect(await read(2, 11)).toEqual([10, 9]);
	});

	test("a build that was stopped through another host process does not go live", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", open.id);
			// That one changes the row, and cannot reach the run in this process.
			await settle(host.sql, { team, owner: OWNER }, open.id, {
				state: "stopped",
			});
		} finally {
			await free();
		}
		await Bun.sleep(300);
		expect(((await host.turn(open.id)) as PlanTurn).state).toBe("stopped");
		expect((await host.view(space)).version).toBe(1);
	});

	test("a run that was held up for longer than its lease has lost its row", async () => {
		const space = await seeded();
		// Its next sign of life is far off, and its lease is over now.
		Object.assign(BUILDER, { beatMs: 60_000 });
		const slow = await host.ask("Weight", space);
		const first = await model.next(8000);
		await host.sql`UPDATE web_space_turns SET body = jsonb_set(body, '{run,until}', '1') WHERE id = ${slow.turn.id}`;
		const next = await model.next(8000);
		first.answer(JSON.stringify(onePageMore({ will: "From the first." })));
		await Bun.sleep(100);
		next.answer(JSON.stringify(onePageMore({ will: "From the second." })));
		expect(await host.settled(slow.turn.id, "open", "failed")).toMatchObject({
			state: "open",
			will: "From the second.",
		});
	});

	test("a run gives signs of life, and so keeps its row", async () => {
		const space = await seeded();
		Object.assign(BUILDER, { leaseMs: 400, beatMs: 50 });
		const asked = await host.ask("Weight", space);
		const call = await model.next();
		expect(await model.quiet(1000)).toBe(true);
		call.answer(JSON.stringify(onePageMore()));
		await host.settled(asked.turn.id, "open");
	});

	test("a model that fails, is not there, or takes too long says so", async () => {
		const space = await seeded();
		const failing = await host.ask("Weight", space);
		(await model.next()).fail(new Error("MARK-PROVIDER"));
		expect(await host.settled(failing.turn.id, "failed")).toMatchObject({
			why: "no_answer",
			may: "build",
		});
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

	test("a build over its time, of an archived Space, or of one Space too many changes nothing", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		Object.assign(BUILDER, { runMs: 100 });
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", open.id);
			await Bun.sleep(200);
		} finally {
			await free();
		}
		expect(await host.settled(open.id, "failed")).toMatchObject({
			why: "too_slow",
			step: "join",
			may: "build",
		});
		Object.assign(BUILDER, { runMs: real.runMs });
		const held = await heldRecords(host.sql);
		try {
			await host.press("build", open.id);
			await Bun.sleep(100);
			await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${space}`;
		} finally {
			await held();
		}
		expect(await host.settled(open.id, "failed")).toMatchObject({
			why: "archived",
			step: "swap",
		});
		const [{ cur }] =
			await host.sql`SELECT cur FROM web_spaces WHERE id = ${space}`;
		expect(cur).toBe(1);

		const fresh = await host.drawn("Log my weight", answerFor());
		const more = await Promise.all(Array.from({ length: 30 }, seeded));
		try {
			await host.press("build", fresh.id);
			expect(await host.settled(fresh.id, "failed")).toMatchObject({
				why: "too_many",
				step: "swap",
			});
		} finally {
			await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ANY(${host.sql.array(more, "UUID")})`;
		}
	});

	test("thinking again counts among the requests of an hour", async () => {
		const space = await seeded();
		const { turn } = await host.ask("Weight", space);
		(await model.next()).fail(new Error("away"));
		await host.settled(turn.id, "failed");
		await host.press("build", turn.id);
		(await model.next()).fail(new Error("away"));
		await host.settled(turn.id, "failed");
		// Two so far. The next one is one too many.
		Object.assign(BUILDER, { hourly: 2 });
		await host.sql`UPDATE web_space_turns SET body = body - 'again'
			WHERE team_id = ${team} AND id <> ${turn.id}`;
		expect(
			await host.refusal(
				host.request(`/plans/${turn.id}/build`, "POST", {
					requestId: uuid(),
					...seenOf(await host.turn(turn.id)),
				}),
			),
		).toEqual([429, "too_often"]);
	});

	test("a version that does not open on this host is listed as such, and is not used", async () => {
		const space = await seedSpace(host.sql, {
			team,
			owner: OWNER,
			defs: [{ ...health, v: 9 } as never, health],
		});
		const { versions } = await host.versions(space);
		expect(versions).toMatchObject([{ n: 2 }, { n: 1, shut: true }]);
		expect(versions[0]).not.toHaveProperty("shut");
		const use = (n: number) =>
			host.refusal(
				host.request(`/${space}/versions/${n}/use`, "POST", {
					requestId: uuid(),
					from: 2,
				}),
			);
		expect(await use(1)).toEqual([409, "shut"]);
		expect(await use(2)).toEqual([409, "changed"]);
		expect((await use(3))[0]).toBe(404);
	});
});
