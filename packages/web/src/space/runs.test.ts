import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
	AGENTS,
	IDENTITY,
	TASK_LEDGER,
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
import { addVersion, seedSpace } from "../testing/space-seed.ts";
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

	/** The host goes away once the turn of this press is reserved; `minutes` go by after it. */
	async function neverCame(
		space: string,
		{ body = pressing(EL), minutes = 0 } = {},
	): Promise<string> {
		let task = "";
		await host.ledgerThrough("startDraft", stoppingAt(2), async () => {
			task = (await host.press(space, body)).task ?? "";
			await until(async () =>
				(await taskOf(task)).work?.initial ? true : undefined,
			);
			await Bun.sleep(50);
		});
		if (minutes) await age(task, minutes);
		return task;
	}

	beforeAll(async () => {
		host = await spaceHost({ runTurn: (turn) => answer(turn) });
	}, 30_000);
	beforeEach(() => {
		answer = async () => ({ ok: true, text: "Looks fine." });
	});
	afterAll(async () => host?.stop());

	test("the button's draft and automatic start never count as an owner's assignment", async () => {
		const space = await seeded();
		const task = await press(space);
		await reaches(space, "done");
		const input = host.turns.find((turn) => turn.agent?.task?.taskId === task);
		const own = host.services.get(TASK_LEDGER).ownWork;
		if (!input || !own) throw new Error("missing turn or work lookup");
		expect((await taskOf(task)).work?.initial).toBeDefined();
		expect(await own({ ...input, agent: input.agent })).toBeUndefined();
	});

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
		const task = await neverCame(space, { body });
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
		const body = pressing(EL);
		const task = await neverCame(space, { body });
		await handOn(task, "guide");
		await age(task, 2);
		expect(await runOf(space)).toMatchObject({ state: "stopped" });
		// The lost press calls nobody either: that knight is his to start.
		const turns = host.turns.length;
		expect(await host.press(space, body)).toEqual({ task });
		await Bun.sleep(100);
		expect(host.turns).toHaveLength(turns);
		expect(await press(space)).not.toBe(task);
		await reaches(space, "done");
		expect(host.turns.at(-1)?.agent?.name).toBe("health");
		expect((await taskOf(task)).assignee).toBe("guide");
	});

	test("a button that says something else by now starts a task of its own, and the lost press none beside it", async () => {
		const space = await seeded();
		const body = pressing(EL);
		const old = await neverCame(space, { body, minutes: 2 });
		const newer = structuredClone(health);
		const does = newer.pages[0]?.els[EL]?.on?.press;
		if (does?.do !== "task") throw new Error("no such press");
		does.title = "Another look";
		await addVersion(host.sql, space, newer);

		let go = () => {};
		const held = new Promise<void>((resolve) => {
			go = resolve;
		});
		answer = async () => {
			await held;
			return { ok: true, text: "Looks fine." };
		};
		const turns = host.turns.length;
		try {
			const next = pressing(EL, { version: 2 });
			const { task = "" } = await host.press(space, next);
			expect(task).not.toBe(old);
			expect((await taskOf(task)).title).toBe("Another look");
			await reaches(space, "running");
			expect(await host.press(space, body)).toEqual({ task: old });
			await Bun.sleep(100);
			expect(host.turns).toHaveLength(turns + 1);
		} finally {
			go();
		}
		await reaches(space, "done");
	});

	test("a lost press of a Space that is archived by now calls nobody", async () => {
		const space = await seeded();
		const body = pressing(EL);
		const task = await neverCame(space, { body, minutes: 2 });
		const archived = (at: Date | null) =>
			host.sql`UPDATE web_spaces SET archived_at = ${at} WHERE id = ${space}`;
		await archived(new Date());
		const turns = host.turns.length;
		expect(await host.press(space, body)).toEqual({ task });
		await Bun.sleep(100);
		expect(host.turns).toHaveLength(turns);
		await archived(null);
		expect(await host.press(space, body)).toEqual({ task });
		await reaches(space, "done");
		expect(host.turns).toHaveLength(turns + 1);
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
		const turns = host.turns.length;
		const book = await host.book();
		const task = await neverCame(await seeded());
		// It was reserved just now: whoever did that may be on the way.
		await call(task, book);
		expect(host.turns).toHaveLength(turns);
		await age(task, 2);
		await Promise.allSettled([call(task, book), call(task, book)]);
		expect(host.turns).toHaveLength(turns + 1);

		// The first host begins after the second one looked, and right before it gives the task anew.
		const space = await seeded();
		const late = await neverCame(space, { minutes: 2 });
		const before = await taskOf(late);
		const { conversationId = "" } = before.sessions[0] ?? {};
		const begun: TaskLedgerView = {
			...book,
			async change(...args) {
				if (args[1].kind === "assign") await book.startRun(conversationId);
				return book.change(...args);
			},
		};
		await call(late, begun);
		expect(host.turns).toHaveLength(turns + 1);
		// Its turn goes on as it was, and is told as such.
		expect(await taskOf(late)).toMatchObject({
			version: before.version,
			sessions: before.sessions,
		});
		expect(await runOf(space)).toMatchObject({ task: late, state: "running" });
		expect(await refused(space)).toMatchObject({ code: "running" });
	});

	test("a login that ends as the task is given anew leaves it as it was, and calls nobody", async () => {
		const speaker = await host.services.get(IDENTITY).speakerFor(OWNER);
		const { team } = host.services.get(AGENTS);
		const task = await neverCame(await seeded(), { minutes: 2 });
		const { version, sessions } = await taskOf(task);
		const turns = host.turns.length;
		// SAFETY: a call asks only these of a login. It holds when it is looked at, and no more once
		// the task is locked.
		const ended = {
			recheck: async () => undefined,
			check: async () => {
				throw new Error("the login has ended");
			},
			veto: () => false,
		} as unknown as SpaceAccess;
		const caller = { book: await host.book(), speaker };
		await expect(callKnight(task, caller, ended, team)).rejects.toThrow(
			"the login has ended",
		);
		expect(await taskOf(task)).toMatchObject({ version, sessions });
		expect(host.turns).toHaveLength(turns);
	});
});
