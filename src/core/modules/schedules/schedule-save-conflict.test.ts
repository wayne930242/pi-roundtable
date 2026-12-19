import { afterAll, beforeAll, expect, test } from "bun:test";
import { migrate } from "../../db/migrations.ts";
import { ScheduleError } from "../../domain/errors.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb } from "../../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../../testing/fixture-database.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import { PgScheduleStore, type Schedule } from "./schedule-store.ts";
import {
	callScheduleTool,
	type ScheduleToolContext,
} from "./schedule-tools.ts";

const due = new Date("2026-06-01T09:00:00Z");
const next = new Date("2026-06-02T09:00:00Z");
const channel = "desk:home";
const author = {
	id: "ada",
	principalId: "ada",
	tier: "owner",
	name: "Ada",
} as const;

describeDb("ordinary schedule_update at the write boundary", () => {
	let db: ScratchDatabase;
	let other: PgScheduleStore;
	beforeAll(async () => {
		db = await scratchDatabase();
		await migrate(db.sql, PgScheduleStore.migrations());
		other = await PgScheduleStore.attach(db.sql);
	});
	afterAll(async () => {
		await db.drop();
	});

	async function fixture() {
		const store = await PgScheduleStore.attach(db.sql);
		const original = await other.create({
			channel,
			target: PERSONAL_TARGET.name,
			title: "original",
			prompt: "report",
			createdById: author.principalId,
			createdByName: author.name,
			createdTier: author.tier,
			nextRun: due,
			recurrence: {
				kind: "every",
				time: "09:00",
				everyDays: 1,
				startDate: "2026-06-01",
			},
		});
		expect(revisionOf(original)).toBeDefined();
		const ctx: ScheduleToolContext = {
			store,
			author,
			channel,
			target: PERSONAL_TARGET,
			visibility: "private",
			now: due,
		};
		const { id } = original;
		const get = store.get.bind(store);
		const update = store.update.bind(store);
		let reads = 0,
			attempts = 0;
		store.update = (...args) => {
			attempts++;
			return update(...args);
		};
		async function save(interpose?: () => Promise<void>) {
			let interposed = 0;
			store.get = async (key) => {
				const snapshot = await get(key);
				reads++;
				// Leave the tool's scope check alone. Commit the competing write
				// after update() has read its snapshot, before it can use it.
				if (attempts && interpose && !interposed) {
					expect(snapshot).toEqual(original);
					await interpose();
					interposed++;
				}
				return snapshot;
			};
			const result = await callScheduleTool(ctx, "schedule_update", {
				id,
				title: "mine",
			}).catch((error: unknown) => {
				if (!(error instanceof ScheduleError)) throw error;
				return error;
			});
			expect(interposed).toBe(interpose ? 1 : 0);
			return { result, after: await other.get(id), reads, attempts };
		}
		return { original, id, ctx, save };
	}

	for (const race of ["recurring claim", "edit", "edit and restore"] as const)
		test(`${race}: report a conflict and keep the winner intact`, async () => {
			const { original, id, save } = await fixture();
			let winner: Schedule | undefined;
			const { result, after, attempts } = await save(async () => {
				if (race === "recurring claim") {
					expect(await other.take(original, next, due)).toEqual(original);
					winner = await other.get(id);
					expect(winner).toEqual({
						...original,
						nextRun: next,
						lastRun: due,
						lastStatus: "running",
					});
					expect(winner && revisionOf(winner)).toBe(revisionOf(original));
				} else {
					winner = await other.update(channel, id, { title: "theirs" });
					expect(winner).toEqual({ ...original, title: "theirs" });
					if (race === "edit and restore") {
						winner = await other.update(channel, id, { title: original.title });
						expect(winner).toEqual(original);
					}
					expect(winner && revisionOf(winner)).not.toBe(revisionOf(original));
				}
			});
			expect(attempts).toBe(1);
			expect(after).toEqual(winner);
			expect(after && revisionOf(after)).toBeDefined();
			expect(after && revisionOf(after)).toBe(winner && revisionOf(winner));
			expect(result).toBeInstanceOf(ScheduleError);
			expect(result).toHaveProperty(
				"message",
				`schedule #${id} changed; check schedule_list before trying again`,
			);
		});

	for (const status of [undefined, "done"])
		test(`the edit succeeds with ${status ? "a status update" : "no competing write"}`, async () => {
			const { original, id, save } = await fixture();
			const { result, after, attempts } = await save(
				status ? () => other.recordStatus(id, status) : undefined,
			);
			expect(attempts).toBe(1);
			expect(after).toEqual({
				...original,
				title: "mine",
				...(status ? { lastStatus: status } : {}),
			});
			expect(after && revisionOf(after)).toBeDefined();
			expect(after && revisionOf(after)).not.toBe(revisionOf(original));
			expect(result).toContain(`Updated #${id} "mine"`);
		});

	test("a competing deletion still reports the schedule gone", async () => {
		const { original, id, save } = await fixture();
		const { result, after } = await save(async () => {
			expect(await other.remove(id, channel)).toEqual(original);
		});
		expect(after).toBeUndefined();
		expect(result).toHaveProperty("message", `schedule #${id} is gone`);
	});

	for (const reason of ["absent", "another channel", "another creator"])
		test(`${reason}: stop at the scope check`, async () => {
			const { original, id, ctx, save } = await fixture();
			if (reason === "absent") await other.remove(id, channel);
			if (reason === "another channel") ctx.channel = "desk:away";
			if (reason === "another creator")
				ctx.author = { ...author, id: "sam", principalId: "sam" };
			const { result, after, reads, attempts } = await save();
			expect(reads).toBe(1);
			expect(attempts).toBe(0);
			expect(after).toEqual(reason === "absent" ? undefined : original);
			if (after) expect(revisionOf(after)).toBe(revisionOf(original));
			expect(result).toHaveProperty(
				"message",
				`this channel has no schedule #${id}`,
			);
		});

	for (const moved of ["channel", "creator"])
		test(`the conflict check does not reveal a different ${moved}`, async () => {
			const { original, id, save } = await fixture();
			const newChannel = moved === "channel" ? "desk:away" : channel;
			const creator = moved === "creator" ? "sam" : original.createdById;
			const { result, after } = await save(async () => {
				await db.sql`UPDATE schedules SET channel_key=${newChannel}, created_by_id=${creator} WHERE id=${id}`;
			});
			expect(after).toEqual({
				...original,
				channel: newChannel,
				createdById: creator,
			});
			expect(result).toHaveProperty("message", `schedule #${id} is gone`);
		});
});
