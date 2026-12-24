import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { SQL } from "bun";
import type { ChannelKey } from "../domain/sessions.ts";
import { HostStoppingError } from "../kernel/errors.ts";
import type { ScheduleChange } from "../modules/schedules/schedule-store.ts";
import type { ChannelQueue } from "../routing/channel-queue.ts";
import { describeDb, requireDatabase } from "../testing/database.ts";
import {
	must,
	type TaskHost,
	taskHost,
} from "../testing/task-background-fixture.ts";

// The first host migrates an empty database, which takes a busy machine more than five seconds.
setDefaultTimeout(20_000);

const hosts: TaskHost[] = [];
async function boot() {
	const h = await taskHost();
	hosts.push(h);
	return h;
}
afterEach(async () => {
	for (const h of hosts.splice(0)) {
		await h.sql`DELETE FROM schedules`;
		await h.stop();
	}
});

type Withdraw = (h: TaskHost, channel: ChannelKey, id: number) => unknown;
const change =
	(...changes: ScheduleChange[]): Withdraw =>
	async (h, channel, id) => {
		for (const one of changes) await h.schedules.update(channel, id, one);
	};
/** What its owner does to a schedule while its run waits, and what the schedule then says. */
const WITHDRAWN: [string, string | undefined, Withdraw][] = [
	["cancelled", undefined, (h, channel, id) => h.schedules.remove(id, channel)],
	["paused", "it was paused", change({ paused: true })],
	["changed", "it was changed", change({ prompt: "Something else." })],
	[
		"changed and changed back",
		"it was changed",
		change({ title: "Other" }, { title: "Morning numbers" }),
	],
];

const once = {
	recurrence: { kind: "once", date: "2026-01-01", time: "08:00" },
} as const;

/** A place whose run waits behind something else until `release`. */
const PLACES: [
	string,
	(h: TaskHost) => Promise<{
		channel: ChannelKey;
		wait(): Promise<() => Promise<unknown>>;
	}>,
][] = [
	[
		"task conversation",
		async (h) => {
			const { id, channel } = await h.begin();
			return { channel, wait: async () => (await h.occupy(id)).release };
		},
	],
	[
		"room",
		async (h) => {
			const channel = must(h.server.team.roomsOf("scout")[0]);
			return {
				channel,
				async wait() {
					const gate = Promise.withResolvers<void>();
					const busy = h.queue.run(channel, () => gate.promise);
					return () => {
						gate.resolve();
						return busy;
					};
				},
			};
		},
	],
];

for (const [place, at] of PLACES)
	describeDb(`a run that waits in a ${place}`, () => {
		for (const [name, reason, withdraw] of WITHDRAWN)
			test(`does not start once its schedule is ${name}`, async () => {
				const h = await boot();
				const { channel, wait } = await at(h);
				const { id } = await h.store(channel);
				const release = await wait();
				const before = h.runtime.turns.length;
				await h.fire();
				await Bun.sleep(100);
				await withdraw(h, channel, id);
				await release();
				await h.clock.idle();
				expect(h.runtime.turns).toHaveLength(before);
				expect(await h.status(id)).toBe(
					reason && `skipped: ${reason} while this run waited`,
				);
			});

		test("starts although its one-time schedule is gone and its recurring one moved on", async () => {
			const h = await boot();
			const { channel, wait } = await at(h);
			await h.store(channel, once);
			const { id } = await h.store(channel);
			const release = await wait();
			const before = h.runtime.turns.length;
			await h.fire();
			expect((await h.schedules.all()).map((s) => s.id)).toEqual([id]);
			// Until both runs stand behind the one that has the place, a look may fall into the pause.
			while (h.queue.size(channel) < 3) await Bun.sleep(5);
			// Paused and resumed, it is the same schedule, as when nobody touched it.
			await change({ paused: true }, { paused: false })(h, channel, id);
			await release();
			await h.clock.idle();
			expect(h.runtime.turns).toHaveLength(before + 2);
			expect(await h.status(id)).toBe("ran");
		});

		test("is not stopped by a pause once it runs", async () => {
			const h = await boot();
			const { channel } = await at(h);
			const { id } = await h.store(channel);
			const before = h.runtime.turns.length;
			h.runtime.during = async () => {
				h.runtime.during = undefined;
				await h.schedules.update(channel, id, { paused: true });
			};
			await h.tick();
			expect(h.runtime.turns).toHaveLength(before + 1);
			expect(await h.status(id)).toBe("ran");
		});
	});

describeDb("a run that waits for another process", () => {
	test("gives up when its schedule is cancelled, without waiting for the task", async () => {
		const h = await boot();
		const { task, id, channel } = await h.begin();
		const { id: schedule } = await h.store(channel);
		const lease = crypto.randomUUID();
		const pool = new SQL(requireDatabase(), { max: 1 });
		try {
			await pool`SELECT pg_advisory_lock(hashtextextended(${lease}, 560))`;
			await h.sql`INSERT INTO ledger_turn_requests (conversation_id, request_id, lease, pending)
				VALUES (${id}, ${crypto.randomUUID()}, ${lease}, false)`;
			await h.sql`INSERT INTO ledger_task_mains (team_id,owner_id,task_id,lease,runner_scope,runner_pid)
				SELECT team_id, owner_id, id, ${lease}, NULL, 1 FROM ledger_tasks WHERE id=${task.id}`;
			const before = h.runtime.turns.length;
			await h.fire();
			await Bun.sleep(200);
			await h.schedules.remove(schedule);
			await h.clock.idle();
			expect(h.runtime.turns).toHaveLength(before);
		} finally {
			await pool.close();
		}
	});
});

describeDb("a run refused after its task shows it as running", () => {
	const PAUSED = "skipped: it was paused while this run waited";
	const REFUSALS: [
		string,
		string | undefined,
		"stopped" | "blocked",
		Withdraw,
	][] = [
		["its schedule is paused", PAUSED, "stopped", change({ paused: true })],
		[
			"its schedule is cancelled",
			undefined,
			"stopped",
			(h, channel, id) => h.schedules.remove(id, channel),
		],
		[
			"the host stops",
			`skipped: ${new HostStoppingError().message}`,
			"stopped",
			(h) => (h.queue as ChannelQueue).close(),
		],
		[
			"the check itself fails",
			"failed: the turn could not start (no database)",
			"blocked",
			() => {
				throw new Error("no database");
			},
		],
	];
	for (const [name, status, left, refuse] of REFUSALS)
		test(`leaves the task ${left} when ${name}`, async () => {
			const h = await boot();
			const { id, channel } = await h.begin();
			const { id: schedule } = await h.store(channel);
			const card = async () =>
				must((await h.book.statusCards()).find((c) => c.conversationId === id))
					.status;
			const before = h.runtime.turns.length;
			const read = h.schedules.get.bind(h.schedules);
			let seen = 0;
			// The last look before the dispatch comes after the task's card was published.
			const get = spyOn(h.schedules, "get").mockImplementation(async (one) => {
				if ((await card()) === "running") {
					seen += 1;
					await refuse(h, channel, schedule);
				}
				return read(one);
			});
			await h.tick();
			get.mockRestore();
			expect(seen).toBeGreaterThan(0);
			expect(h.runtime.turns).toHaveLength(before);
			expect(await h.status(schedule)).toBe(status);
			expect(await card()).toBe(left);
		});
});
