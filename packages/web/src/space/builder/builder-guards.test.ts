import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	heldRecords,
	heldTalk,
	onePageMore,
	seenOf,
	uuid,
} from "../../testing/builder-host.ts";
import { FakeModel } from "../../testing/fake-completions.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import { health } from "../example/health.ts";
import { BUILDER } from "./limits.ts";

/** What holds when things happen at the same time, or a login is not what it was. */
describeDb("the guards of the Builder", () => {
	const team = uuid();
	const model = new FakeModel();
	const real = { ...BUILDER };
	let host: BuilderHost;
	const seeded = () =>
		seedSpace(host.sql, { team, owner: OWNER, defs: [health] });
	const rowOf = async (id: string) => {
		const [row] =
			await host.sql`SELECT state, why, space_id::text AS space, body->'login' AS login, body ? 'plan' AS drawn
			FROM web_space_turns WHERE id = ${id}`;
		return row;
	};
	const build = async (id: string) =>
		host.request(`/plans/${id}/build`, "POST", {
			requestId: uuid(),
			...seenOf(await host.turn(id)),
		});
	/** As a host process leaves a row that dies while it has it. */
	const cutOff = (id: string, login: object) =>
		host.sql`UPDATE web_space_turns SET body = jsonb_set(body, '{run,until}', '0')
			|| jsonb_build_object('login', ${JSON.stringify(login)}::text::jsonb) WHERE id = ${id}`;

	beforeAll(async () => {
		Object.assign(BUILDER, { sweepMs: 100 });
		host = await builderHost({ team }, model);
	}, 30_000);
	afterEach(async () => {
		Object.assign(BUILDER, real, { sweepMs: 100 });
		await host.sql`UPDATE web_space_turns SET at = at - interval '2 hours'`;
	});
	afterAll(async () => {
		Object.assign(BUILDER, real);
		await host?.stop();
	});

	test("a run goes on under no login but one of its own owner", async () => {
		const mine = await host.ask("Log my weight");
		await model.next();
		const theirs = await host.ask("Theirs", undefined, "other");
		const other = await model.next();
		const { login } = await rowOf(theirs.turn.id);
		expect(login.actor.subject).toBe("other");
		other.answer(JSON.stringify({ say: "Which one?" }));
		await cutOff(mine.turn.id, login);
		expect(await host.settled(mine.turn.id, "failed")).toMatchObject({
			why: "signed_out",
		});
		expect(await model.quiet()).toBe(true);
	});

	test("a login that ends while the model thinks gets no drawing", async () => {
		const space = await seeded();
		const { turn } = await host.ask("Weight", space);
		const call = await model.next();
		host.gate(true);
		call.answer(JSON.stringify(onePageMore()));
		await Bun.sleep(300);
		host.gate(false);
		expect(await host.settled(turn.id, "open", "failed")).toMatchObject({
			state: "failed",
			why: "signed_out",
		});
		expect((await rowOf(turn.id)).drawn).toBe(false);
	});

	test("a login that ends while its ask or its press waits has done neither", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		for (const [path, body] of [
			[
				"/talk",
				{
					requestId: uuid(),
					text: "More",
					space,
					saw: { plan: open.id, ...seenOf(open) },
				},
			],
			[`/plans/${open.id}/build`, { requestId: uuid(), ...seenOf(open) }],
		] as const) {
			const talk = await heldTalk(host.sql, team, OWNER);
			const asked = host.request(path, "POST", body);
			try {
				await talk.awaited();
				host.gate(true);
			} finally {
				await talk.free();
			}
			expect([path, (await asked).status]).toEqual([path, 404]);
			host.gate(false);
		}
		expect((await host.talk(space)).turns).toHaveLength(2);
		expect((await rowOf(open.id)).state).toBe("open");
		expect(await model.quiet()).toBe(true);
	});

	test("a drawing waits for what else is written in the talk, and comes to nothing when its time is over by then", async () => {
		const space = await seeded();
		const { turn } = await host.ask("Weight", space);
		const call = await model.next();
		const talk = await heldTalk(host.sql, team, OWNER);
		try {
			call.answer(JSON.stringify(onePageMore()));
			await Bun.sleep(300);
			expect((await rowOf(turn.id)).state).toBe("thinking");
		} finally {
			await talk.free();
		}
		await host.settled(turn.id, "open");

		Object.assign(BUILDER, { runMs: 2000 });
		const slow = await host.ask("Weight", space);
		const next = await model.next();
		const again = await heldTalk(host.sql, team, OWNER);
		try {
			next.answer(JSON.stringify(onePageMore()));
			await again.awaited();
			await Bun.sleep(2100);
		} finally {
			await again.free();
		}
		expect(await host.settled(slow.turn.id, "open", "failed")).toMatchObject({
			state: "failed",
			why: "too_slow",
		});
		// The one before it still stands.
		expect((await rowOf(turn.id)).state).toBe("open");
	}, 20_000);

	test("nothing is drawn before the database has worked out every query", async () => {
		const space = await seeded();
		const { turn } = await host.ask("Weight", space);
		const call = await model.next();
		const free = await heldRecords(host.sql);
		try {
			call.answer(JSON.stringify(onePageMore()));
			await Bun.sleep(300);
			expect((await rowOf(turn.id)).state).toBe("thinking");
		} finally {
			await free();
		}
		await host.settled(turn.id, "open");
	});

	test("no press while the talk is at work, and none for an archived Space", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		await host.ask("Another one", space);
		const call = await model.next();
		expect(await host.refusal(build(open.id))).toEqual([409, "busy"]);
		call.fail(new Error("away"));
		const { turns } = await host.talk(space);
		await host.settled(turns.at(-1)?.id ?? "", "failed");
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${space}`;
		expect(await host.refusal(build(open.id))).toEqual([409, "archived"]);
		expect((await rowOf(open.id)).state).toBe("open");
	});

	test("a press on a plan whose Space was made while it waited does nothing", async () => {
		const open = await host.drawn("Log my weight", answerFor());
		const made = await seeded();
		const talk = await heldTalk(host.sql, team, OWNER);
		const pressed = host.refusal(build(open.id));
		try {
			await talk.awaited();
			await host.sql`UPDATE web_space_turns SET space_id = ${made} WHERE id = ${open.id}`;
		} finally {
			await talk.free();
		}
		expect(await pressed).toEqual([409, "changed"]);
		expect((await rowOf(open.id)).state).toBe("open");
	});

	test("a build that is at the swap is not stopped any more", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		// Another host process has it, and is about to swap.
		await host.sql`UPDATE web_space_turns SET state = 'building', step = 'swap',
			body = body || jsonb_build_object('steps', '["join","swap"]'::jsonb, 'run',
				jsonb_build_object('by', ${uuid()}::text, 'cuts', 0, 'until', 1e12)) WHERE id = ${open.id}`;
		expect(
			await host.refusal(
				host.request(`/plans/${open.id}/stop`, "POST", {
					requestId: uuid(),
					...seenOf({ ...open, state: "building" }),
				}),
			),
		).toEqual([409, "changed"]);
		expect((await rowOf(open.id)).state).toBe("building");
	});

	test("what could still be built is replaced once another plan of the talk is live", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		const { turn } = await host.ask("Another one", space);
		(await model.next()).fail(new Error("away"));
		expect(await host.settled(turn.id, "failed")).toMatchObject({
			may: "build",
		});
		await host.press("build", open.id);
		await host.settled(open.id, "live");
		const after = await host.settled(turn.id, "replaced");
		expect(after).not.toHaveProperty("may");
	});

	test("no answer tells of the login that a run goes on under", async () => {
		const space = await seeded();
		const told: string[] = [];
		const tell = async (path: string, method = "GET", body?: object) =>
			told.push(await (await host.request(path, method, body)).text());
		await tell("/talk", "POST", { requestId: uuid(), text: "Weight", space });
		const call = await model.next();
		const id = JSON.parse(told[0] ?? "").turn.id;
		await tell(`/talk?space=${space}`);
		await tell(`/plans/${id}`);
		call.answer(JSON.stringify(onePageMore()));
		await host.settled(id, "open");
		const free = await heldRecords(host.sql);
		try {
			await tell(`/plans/${id}/build`, "POST", {
				requestId: uuid(),
				...seenOf(await host.turn(id)),
			});
			await tell(`/plans/${id}`);
			await tell(`/talk?space=${space}`);
			expect((await rowOf(id)).login.actor.subject).toBe("owner");
		} finally {
			await free();
		}
		await host.settled(id, "live");
		for (const text of told) {
			expect(text).toContain(id);
			expect(text).not.toMatch(/"(login|actor|subject|session|run)"/);
		}
	});
});
