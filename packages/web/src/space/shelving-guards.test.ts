// The guards of putting a Space away and bringing it back: each of these fails without its own.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ScheduleStore } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { ofType } from "../testing/e-host.ts";
import { personOf } from "../testing/shared-space.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import { pressing, type SpaceHost, spaceHost } from "../testing/space-host.ts";
import { SWEEP } from "./limits.ts";
import type { SpaceShelved } from "./share-types.ts";

const real = { ...SWEEP };
/** Nothing here is done by the next look of the host. */
const noSweep = () => {
	SWEEP.ms = 3_600_000;
};

describeDb("what guards an archive and its undo", () => {
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	let update: ScheduleStore["update"];
	const ask = (space: string, path: string, body: object, method = "POST") =>
		host.request(`/${space}/${path}`, method, body);
	const archivedAt = async (space: string) =>
		(await host.view(space)).archivedAt;
	const failing = async () => {
		throw new Error("the store fell over");
	};
	/** The next change of a schedule waits until it is let go; those after it do not. */
	const holds = () => {
		const reached = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		shelf.store.update = async (...args) => {
			shelf.store.update = update;
			reached.resolve();
			await go.promise;
			return update.apply(shelf.store, args);
		};
		return { reached: reached.promise, go: go.resolve };
	};

	beforeAll(async () => {
		noSweep();
		host = await spaceHost();
		shelf = shelfOf(host);
		({ update } = shelf.store);
	}, 30_000);
	afterEach(() => {
		shelf.store.update = update;
	});
	afterAll(async () => {
		Object.assign(SWEEP, real);
		await host?.stop();
	});

	test("the undo of an older archive does not undo a later one", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		await shelf.share(space, "member");
		const [older, later] = [shelf.once(), shelf.once()];
		await shelf.archive(space, older);
		await shelf.restore(space, older.requestId);
		await shelf.archive(space, later);
		const body = { ...shelf.once(), undo: older.requestId };
		expect(await host.refused(ask(space, "restore", body))).toMatchObject({
			status: 409,
			code: "changed",
		});
		expect(await archivedAt(space)).not.toBeNull();
		expect(await shelf.reads(space, "member")).toBe(404);
	});

	test("an undo waits for a pause that is still under way, which does not come after it", async () => {
		const id = await shelf.scheduled();
		const space = await shelf.showing(id);
		const act = shelf.once();
		const held = holds();
		const archived = ask(space, "archive", act);
		await held.reached;
		const undone = ask(space, "restore", {
			...shelf.once(),
			undo: act.requestId,
		});
		await Promise.race([undone, Bun.sleep(300)]);
		held.go();
		expect((await archived).status).toBe(200);
		expect(await (await undone).json()).toMatchObject({ paused: [] });
		expect(await shelf.paused(id)).toBe(false);
	});

	test("one that comes back while another Space pauses its schedule tells of that pause", async () => {
		const id = await shelf.scheduled("Shared look");
		const [first, second] = [await shelf.showing(id), await shelf.showing(id)];
		const act = shelf.once();
		await shelf.archive(first, act);
		const held = holds();
		const archived = ask(second, "archive", shelf.once());
		await held.reached;
		const undone = ask(first, "restore", {
			...shelf.once(),
			undo: act.requestId,
		});
		await Promise.race([undone, Bun.sleep(300)]);
		held.go();
		await archived;
		expect(await shelf.paused(id)).toBe(true);
		const told = (await (await undone).json()) as SpaceShelved;
		expect(told.paused).toEqual(["Shared look"]);
	});

	test("one put away again before its undo let the schedule go on has that schedule back with its own undo", async () => {
		const id = await shelf.scheduled("Late look");
		const space = await shelf.showing(id);
		const [first, second] = [shelf.once(), shelf.once()];
		await shelf.archive(space, first);
		shelf.store.update = failing;
		const body = { ...shelf.once(), undo: first.requestId };
		expect((await ask(space, "restore", body)).status).toBe(500);
		shelf.store.update = update;
		expect((await shelf.archive(space, second)).paused).toEqual(["Late look"]);
		expect((await shelf.restore(space, second.requestId)).paused).toEqual([]);
		expect(await shelf.paused(id)).toBe(false);
	});

	test("a schedule that this host cannot pause is told of as one that goes on, however often it is asked", async () => {
		const space = await shelf.showing(await shelf.scheduled("Stubborn look"));
		shelf.store.update = async (_, id) => shelf.store.get(id);
		const act = shelf.once();
		for (const _ of [1, 2])
			expect(await shelf.archive(space, act)).toMatchObject({
				paused: [],
				going: ["Stubborn look"],
			});
	});

	test("a schedule paused by hand in the very moment of the undo stands still", async () => {
		const id = await shelf.scheduled("Steady look");
		const space = await shelf.showing(id);
		const act = shelf.once();
		await shelf.archive(space, act);
		// The undo has found it as the archive left it, and is about to let it go on.
		shelf.store.update = async (room, one, change) => {
			for (const paused of [false, true])
				await update.call(shelf.store, room, one, { paused });
			return update.call(shelf.store, room, one, change);
		};
		expect((await shelf.restore(space, act.requestId)).paused).toEqual([
			"Steady look",
		]);
		expect(await shelf.paused(id)).toBe(true);
	});

	test("a schedule that a press resumes after the archive has paused it, and before that is noted, is paused again", async () => {
		const id = await shelf.scheduled("Late press");
		const space = await shelf.showing(id);
		const [resuming, pausing] = [
			Promise.withResolvers<void>(),
			Promise.withResolvers<void>(),
		];
		const [asked, paused] = [
			Promise.withResolvers<void>(),
			Promise.withResolvers<void>(),
		];
		shelf.store.update = async (room, one, change) => {
			if (change.pausedFor === undefined) {
				asked.resolve();
				await resuming.promise;
				return update.call(shelf.store, room, one, change);
			}
			const after = await update.call(shelf.store, room, one, change);
			paused.resolve();
			await pausing.promise;
			return after;
		};
		const pressed = host.press(space, pressing("recovery", { act: "resume" }));
		await asked.promise;
		const archived = shelf.archive(space);
		await paused.promise;
		resuming.resolve();
		// The press is noted, and waits for the archive to be done with the schedules.
		await until(async () => {
			const [{ stopped }] =
				await host.sql`SELECT stopped FROM web_spaces WHERE id = ${space}`;
			return stopped.schedules[0]?.anew || undefined;
		});
		pausing.resolve();
		await Promise.all([archived, pressed]);
		expect(await shelf.paused(id)).toBe(true);
	});

	test("an archive whose schedules fail keeps the next one from nothing", async () => {
		const [bad, good] = [
			await shelf.scheduled(),
			await shelf.scheduled("Good"),
		];
		const [first, second] = [
			await shelf.showing(bad),
			await shelf.showing(good),
		];
		const reached = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		shelf.store.update = async () => {
			shelf.store.update = update;
			reached.resolve();
			await go.promise;
			return failing();
		};
		const fails = ask(first, "archive", shelf.once());
		await reached.promise;
		const waits = ask(second, "archive", shelf.once());
		// It is off the shelf, and its schedules wait for those of the first one.
		await until(async () => (await archivedAt(second)) ?? undefined);
		await Bun.sleep(50);
		go.resolve();
		expect((await fails).status).toBe(500);
		expect(await (await waits).json()).toMatchObject({ paused: ["Good"] });
		expect(await shelf.paused(good)).toBe(true);
	});

	test("his open pages hear of an archive at once, and once more when its schedules stand still", async () => {
		const id = await shelf.scheduled();
		const space = await shelf.showing(id);
		const page = await host.page();
		const held = holds();
		const archived = ask(space, "archive", shelf.once());
		await held.reached;
		expect(await page.take(ofType("spaces"))).toMatchObject({ ids: [space] });
		expect(await page.sees(ofType("spaces"), 150)).toBe(false);
		held.go();
		expect((await archived).status).toBe(200);
		expect(await page.take(ofType("spaces"))).toMatchObject({ ids: [space] });
	});

	test("nothing is shared, put away or brought back by a login that ends while it waits", async () => {
		const id = await shelf.scheduled();
		const space = await shelf.showing(id);
		const person = await personOf(host, "guest");
		/** The host is told that something about the owner changed, which ends what is under way. */
		const ends = async (path: string, method = "POST") =>
			(
				await shelf.meanwhile(
					space,
					() => ask(space, path, shelf.once(), method),
					async () => host.gate(false),
				)
			).status;
		expect(await ends(`shares/${person}`, "PUT")).toBe(404);
		expect(await shelf.reads(space, "guest")).toBe(404);
		expect(await ends("archive")).toBe(404);
		expect(await archivedAt(space)).toBeNull();
		expect(await shelf.paused(id)).toBe(false);
		await shelf.archive(space);
		expect(await ends("restore")).toBe(404);
		expect(await archivedAt(space)).not.toBeNull();
	});
});

describeDb("a host that starts again", () => {
	let host: SpaceHost | undefined;
	afterAll(async () => {
		Object.assign(SWEEP, real);
		await host?.stop();
	});

	test("finishes what the one before left half done, before its first look by the clock", async () => {
		noSweep();
		const before = await spaceHost();
		const shelf = shelfOf(before);
		const id = await shelf.scheduled("Late look");
		const space = await shelf.showing(id);
		shelf.store.update = async () => {
			throw new Error("the host stopped");
		};
		const answer = await before.request(
			`/${space}/archive`,
			"POST",
			shelf.once(),
		);
		expect(answer.status).toBe(500);
		expect(await shelf.paused(id)).toBe(false);
		await before.stop();

		host = await spaceHost({ team: before.team });
		const { paused } = shelfOf(host);
		await until(async () => (await paused(id)) || undefined);
	}, 30_000);
});
