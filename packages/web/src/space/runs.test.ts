import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
	AGENTS,
	IDENTITY,
	type TaskLedgerView,
	type TurnRequest,
	type TurnResult,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import {
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import type { SpaceAccess } from "./access.ts";
import type { SpaceRun } from "./api-types.ts";
import { callKnight } from "./call-knight.ts";
import { health } from "./example/health.ts";

const EL = "ask_health";
type Start = TaskLedgerView["startDraft"];

/** Reserves the turn and then stops at this look at the login, as a host that goes away does. */
const stoppingAt =
	(look: number) =>
	(start: Start): Start =>
	(task, request) => {
		let looks = 0;
		return start(task, {
			...request,
			async recheck() {
				looks += 1;
				if (looks === look) throw new Error("the host stopped");
				await request.recheck();
			},
		});
	};

describeDb("a task whose knight never came", () => {
	let host: SpaceHost;
	let answer: (turn: TurnRequest) => Promise<TurnResult>;
	const seeded = () =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [health] });
	const press = async (space: string) =>
		(await host.press(space, pressing(EL))).task ?? "";
	const refused = (space: string) =>
		host.refused(host.request(`/${space}/press`, "POST", pressing(EL)));
	const runOf = async (space: string) => (await host.view(space)).runs?.[EL];
	const reaches = (space: string, state: SpaceRun["state"]) =>
		until(async () => {
			const run = await runOf(space);
			return run?.state === state ? run : undefined;
		});
	const tasks = async () => (await (await host.book()).list()).length;
	const taskOf = async (id: string) => {
		const task = await (await host.book()).get(id);
		if (!task) throw new Error("no such task");
		return task;
	};
	/** Makes the conversations of a task so many minutes older. */
	const age = (task: string, minutes: number) =>
		host.sql`UPDATE ledger_events SET at = at - make_interval(mins => ${minutes})
			WHERE task_id = ${task} AND conversation_id IS NOT NULL`;
	/** Another knight has the task, and a conversation with it. */
	async function handOn(id: string, agent: string) {
		const book = await host.book();
		await book.change(await taskOf(id), { kind: "assign", agent });
		return book.change(await taskOf(id), { kind: "newSession" });
	}

	beforeAll(async () => {
		host = await spaceHost({ runTurn: (turn) => answer(turn) });
	}, 30_000);
	beforeEach(() => {
		answer = async () => ({ ok: true, text: "Looks fine." });
	});
	afterAll(async () => host?.stop());

	test("it starts for two minutes, has stopped then, and the next press calls the knight for the same task", async () => {
		for (const look of [2, 3, 4]) {
			const space = await seeded();
			const before = { tasks: await tasks(), turns: host.turns.length };
			let task = "";
			await host.ledgerThrough("startDraft", stoppingAt(look), async () => {
				task = await press(space);
				await until(async () =>
					(await taskOf(task)).work?.initial ? true : undefined,
				);
				await Bun.sleep(50);
			});
			expect(await runOf(space)).toMatchObject({ task, state: "starting" });
			expect(await refused(space)).toMatchObject({ code: "running" });
			await age(task, 1);
			expect(await runOf(space)).toMatchObject({ state: "starting" });
			await age(task, 1);
			expect(await runOf(space)).toMatchObject({ task, state: "stopped" });
			expect(host.turns).toHaveLength(before.turns);

			const two = await Promise.all(
				[1, 2].map(() => host.request(`/${space}/press`, "POST", pressing(EL))),
			);
			const taken = two.filter(({ status }) => status === 200);
			expect(taken.length).toBeGreaterThan(0);
			for (const one of taken) expect(await one.json()).toEqual({ task });
			await reaches(space, "done");
			await Bun.sleep(50);
			expect({ tasks: await tasks(), turns: host.turns.length }).toEqual({
				tasks: before.tasks + 1,
				turns: before.turns + 1,
			});
			const turn = host.turns.at(-1);
			expect(turn?.agent?.name).toBe("health");
			expect(JSON.stringify(turn)).toContain("space_read");
			// It has had its turn: the next press is another task.
			expect(await press(space)).not.toBe(task);
			await reaches(space, "done");
		}
	});

	test("the very press that was lost calls the knight too, once nobody else can be on the way", async () => {
		const space = await seeded();
		const body = pressing(EL);
		const turns = host.turns.length;
		let task = "";
		await host.ledgerThrough("startDraft", stoppingAt(2), async () => {
			task = (await host.press(space, body)).task ?? "";
			await until(async () =>
				(await taskOf(task)).work?.initial ? true : undefined,
			);
			await Bun.sleep(50);
		});
		expect(await host.press(space, body)).toEqual({ task });
		await Bun.sleep(100);
		expect(host.turns).toHaveLength(turns);
		await age(task, 2);
		expect(await host.press(space, body)).toEqual({ task });
		await reaches(space, "done");
		expect(await host.press(space, body)).toEqual({ task });
		await Bun.sleep(100);
		expect(host.turns).toHaveLength(turns + 1);
	});

	test("while this process calls the knight it starts, however long that takes", async () => {
		const space = await seeded();
		let go = () => {};
		const held = new Promise<void>((resolve) => {
			go = resolve;
		});
		await host.ledgerThrough(
			"startDraft",
			(start) => (task, request) => {
				let looks = 0;
				return start(task, {
					...request,
					async recheck() {
						looks += 1;
						if (looks === 2) await held;
						await request.recheck();
					},
				});
			},
			async () => {
				const task = await press(space);
				await until(async () =>
					(await taskOf(task)).work?.initial ? true : undefined,
				);
				await age(task, 60);
				expect(await runOf(space)).toMatchObject({ task, state: "starting" });
				expect(await refused(space)).toMatchObject({ code: "running" });
				go();
				await reaches(space, "done");
			},
		);
	});

	test("a conversation nobody spoke in hides no turn that goes on, and holds the button no longer than that", async () => {
		const space = await seeded();
		const task = await press(space);
		await reaches(space, "done");
		const { sessions } = await handOn(task, "guide");
		expect(await runOf(space)).toMatchObject({ state: "starting" });
		await age(task, 2);
		expect(await runOf(space)).toMatchObject({ state: "stopped" });

		// The other knight is at work in it while he opens one more.
		const book = await host.book();
		const lease = await book.startRun(sessions.at(-1)?.conversationId ?? "");
		await book.change(await taskOf(task), { kind: "newSession" });
		await age(task, 2);
		expect(await runOf(space)).toMatchObject({ task, state: "running" });
		expect(await refused(space)).toMatchObject({ code: "running" });
		await lease.finish(1, "idle");

		// Somebody had a turn on it, so the button starts a task of its own.
		const before = await tasks();
		expect(await press(space)).not.toBe(task);
		expect(await tasks()).toBe(before + 1);
		await reaches(space, "done");
	});

	test("one that he gave to another knight stays with that one", async () => {
		const space = await seeded();
		let task = "";
		await host.ledgerThrough("startDraft", stoppingAt(2), async () => {
			task = await press(space);
			await until(async () =>
				(await taskOf(task)).work?.initial ? true : undefined,
			);
			await Bun.sleep(50);
		});
		await handOn(task, "guide");
		await age(task, 2);
		expect(await runOf(space)).toMatchObject({ state: "stopped" });
		expect(await press(space)).not.toBe(task);
		await reaches(space, "done");
		expect(host.turns.at(-1)?.agent?.name).toBe("health");
		expect((await taskOf(task)).assignee).toBe("guide");
	});

	test("two hosts that call for the same task at once start one turn, and none beside one that has begun", async () => {
		const speaker = await host.services.get(IDENTITY).speakerFor(OWNER);
		const { team } = host.services.get(AGENTS);
		// SAFETY: a call asks only these of a login.
		const login = {
			recheck: async () => undefined,
			check: async () => undefined,
			veto: () => false,
		} as unknown as SpaceAccess;
		const call = (id: string, book: TaskLedgerView) =>
			callKnight(id, { book, speaker }, login, team);
		const reserved = async () => {
			let task = "";
			await host.ledgerThrough("startDraft", stoppingAt(2), async () => {
				task = await press(await seeded());
				await until(async () =>
					(await taskOf(task)).work?.initial ? true : undefined,
				);
				await Bun.sleep(50);
			});
			return task;
		};
		const turns = host.turns.length;
		const book = await host.book();
		const task = await reserved();
		// It was reserved just now: whoever did that may be on the way.
		await call(task, book);
		expect(host.turns).toHaveLength(turns);
		await age(task, 2);
		await Promise.allSettled([call(task, book), call(task, book)]);
		expect(host.turns).toHaveLength(turns + 1);

		const late = await reserved();
		await age(late, 2);
		const { conversationId = "" } = (await taskOf(late)).sessions[0] ?? {};
		const begun: TaskLedgerView = {
			...book,
			async change(...args) {
				if (args[1].kind === "assign") await book.startRun(conversationId);
				return book.change(...args);
			},
		};
		await call(late, begun);
		expect(host.turns).toHaveLength(turns + 1);
	});
});
