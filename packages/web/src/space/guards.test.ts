// What a press may still do once its login ends, or its owner's rights change, while it is under way.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { AGENTS, SCHEDULES, type TaskLedgerView } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { createOnce } from "../app/task-requests.ts";
import { until } from "../testing/app-fixture.ts";
import {
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
	watch,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import type { SpaceRun } from "./api-types.ts";
import { health } from "./example/health.ts";

const EL = "ask_health";
type Start = TaskLedgerView["startDraft"];

describeDb("a press whose login ends on the way", () => {
	let host: SpaceHost;
	let asked = 0;
	const seeded = (def = health) =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [def] });
	const post = (space: string, body: object) =>
		host.request(`/${space}/press`, "POST", body);
	const runOf = async (space: string) => (await host.view(space)).runs?.[EL];
	const reaches = (space: string, state: SpaceRun["state"]) =>
		until(async () => {
			const run = await runOf(space);
			return run?.state === state ? run : undefined;
		});
	const taskOf = async (id = "") => (await host.book()).get(id);
	/** All that a press can leave behind. */
	const left = async () => {
		const [rows] = await host.sql`SELECT
			(SELECT count(*)::int FROM web_space_receipts WHERE team_id = ${host.team}) AS receipts,
			(SELECT count(*)::int FROM web_space_runs WHERE team_id = ${host.team}) AS runs,
			(SELECT count(*)::int FROM web_space_sources WHERE team_id = ${host.team}) AS sources`;
		const tasks = (await (await host.book()).list()).length;
		return { ...rows, tasks, turns: host.turns.length, asked };
	};
	/** The verifier takes the login no more: whoever asks it again hears so. */
	const refuse = () => {
		host.state.refused = true;
	};
	/** The host is told that something about the owner changed, which ends what is under way at once. */
	const change = () => host.gate(false);

	/** Presses, and lets `then` happen while the first transaction of the press waits for its Space. */
	async function meanwhile(space: string, body: object, then: () => void) {
		let answer: Promise<Response> | undefined;
		await host.sql.begin(async (tx) => {
			await tx`SELECT 1 FROM web_spaces WHERE id = ${space} FOR UPDATE`;
			answer = post(space, body);
			await until(async () => {
				const [waits] =
					await host.sql`SELECT 1 FROM pg_locks WHERE NOT granted LIMIT 1`;
				return waits;
			});
			then();
		});
		const response = await answer;
		host.state.refused = false;
		return response?.status;
	}

	beforeAll(async () => {
		const source = {
			...watch,
			read: async () => {
				asked += 1;
				return {};
			},
		};
		host = await spaceHost({ spaces: { sources: [source] } });
	}, 30_000);
	afterEach(() => {
		host.state.refused = false;
	});
	afterAll(async () => host?.stop());

	test("nothing of the press is kept when it ends before the first commit", async () => {
		const space = await seeded();
		const before = await left();
		expect(await meanwhile(space, pressing("nums"), change)).toBe(404);
		await Bun.sleep(50);
		expect(await left()).toEqual(before);
	});

	test("no task is made and no schedule changed when the login is refused after it", async () => {
		const store = host.services.get(SCHEDULES);
		const { id } = await store.create({
			channel: "app:agent.health",
			target: "owner",
			title: "Morning look",
			prompt: "Look at the night.",
			createdById: OWNER,
			createdByName: "Owner",
			createdTier: "owner",
			nextRun: new Date(Date.now() + 86_400_000),
			recurrence: { kind: "weekly", weekdays: ["mon"], time: "07:00" },
		});
		const def = structuredClone(health);
		const part = def.pages[0]?.els.recovery;
		if (part) part.props = { schedule: String(id) };
		const space = await seeded(def);
		const before = await left();
		expect(await meanwhile(space, pressing(EL), refuse)).toBe(404);
		const pause = pressing("recovery", { act: "pause" });
		expect(await meanwhile(space, pause, refuse)).toBe(404);
		expect(await left()).toEqual(before);
		expect((await store.get(id))?.paused).toBeFalsy();
	});

	test("a task is not made when it ends in the last moment before that", async () => {
		const space = await seeded();
		const before = await left();
		const { directory } = host.services.get(AGENTS);
		const { isFixedEntry } = directory;
		directory.isFixedEntry = () => {
			change();
			return false;
		};
		try {
			expect((await post(space, pressing(EL))).status).toBe(404);
		} finally {
			if (isFixedEntry) directory.isFixedEntry = isFixedEntry;
		}
		expect(await left()).toEqual(before);
	});

	test("a knight that is being called has no turn, however late the login ends", async () => {
		const turns = host.turns.length;
		for (const ends of [refuse, change])
			for (const look of [1, 2, 3, 4]) {
				const space = await seeded();
				const through =
					(start: Start): Start =>
					async (task, request) => {
						let looks = 0;
						return start(task, {
							...request,
							async recheck() {
								looks += 1;
								if (looks === look && ends === refuse) refuse();
								await request.recheck();
								if (looks === look) ends();
							},
						});
					};
				let task: string | undefined;
				await host.ledgerThrough("startDraft", through, async () => {
					({ task } = await host.press(space, pressing(EL)));
					await Bun.sleep(150);
				});
				host.state.refused = false;
				expect([ends.name, look, host.turns.length]).toEqual([
					ends.name,
					look,
					turns,
				]);
				expect((await taskOf(task))?.status).toBe("open");
			}
	});

	test("nor has one that is called again for a task nobody came for", async () => {
		for (const ends of [refuse, change]) {
			const space = await seeded();
			let looks = 0;
			let task: string | undefined;
			await host.ledgerThrough(
				"startDraft",
				(start) => (draft, request) =>
					start(draft, {
						...request,
						recheck: async () => {
							looks += 1;
							if (looks === 2) throw new Error("the host stopped");
						},
					}),
				async () => {
					({ task } = await host.press(space, pressing(EL)));
					await until(async () =>
						(await taskOf(task))?.work?.initial ? true : undefined,
					);
					await Bun.sleep(50);
				},
			);
			await host.sql`UPDATE ledger_events SET at = at - interval '3 minutes'
				WHERE task_id = ${task} AND conversation_id IS NOT NULL`;
			expect((await runOf(space))?.state).toBe("stopped");
			const before = await taskOf(task);
			const turns = host.turns.length;
			await host.ledgerThrough(
				"change",
				(call) => (one, act, guard) => {
					ends();
					return call(one, act, guard);
				},
				async () => {
					expect(await host.press(space, pressing(EL))).toEqual({ task });
					await Bun.sleep(150);
				},
			);
			host.state.refused = false;
			expect(host.turns).toHaveLength(turns);
			if (ends === change)
				expect((await taskOf(task))?.version).toBe(before?.version);
		}
	});

	test("an id that made a task on the board starts none here", async () => {
		const space = await seeded();
		const body = pressing(EL);
		const make = createOnce(await host.book(), OWNER, body.requestId);
		await make({ title: "Tidy up", description: "", assignee: "health" });
		const before = await left();
		expect(await host.refused(post(space, body))).toMatchObject({
			status: 409,
			code: "reused",
		});
		expect(await left()).toEqual(before);
	});

	test("a task that he put away is no longer told of, and the next press starts another", async () => {
		const space = await seeded();
		const { task } = await host.press(space, pressing(EL));
		await reaches(space, "done");
		const found = await taskOf(task);
		if (!found) throw new Error("no task");
		await (await host.book()).change(found, { kind: "archive" });
		expect(await runOf(space)).toBeUndefined();
		const next = await host.press(space, pressing(EL));
		expect(next.task).not.toBe(task);
		expect(await reaches(space, "done")).toMatchObject(next);
	});
});
