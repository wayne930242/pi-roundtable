// An archive that fell over half way: who finishes it, and what is told until then.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { ScheduleStore } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { ofType } from "../testing/e-host.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import { type SpaceHost, spaceHost } from "../testing/space-host.ts";
import { SWEEP } from "./limits.ts";
import { Shelving } from "./shelving.ts";

const ROOM = "app:agent.health";

describeDb("a half-done archive", () => {
	const real = { ...SWEEP };
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	let update: ScheduleStore["update"];
	const archive = (space: string, body: object) =>
		host.refused(host.request(`/${space}/archive`, "POST", body));
	/** From now on the schedules cannot be written: `after`, their writer falls over once it has written. */
	const breaks = ({
		after = false,
		only,
	}: {
		after?: boolean;
		only?: number;
	} = {}) => {
		shelf.store.update = async (...args) => {
			if (only !== undefined && args[1] !== only)
				return update.apply(shelf.store, args);
			if (after) await update.apply(shelf.store, args);
			throw new Error("the store fell over");
		};
	};
	const mended = () => {
		shelf.store.update = update;
	};
	beforeAll(async () => {
		// Long enough that nothing here is done by it, but for the test that shortens it.
		SWEEP.ms = 3_600_000;
		host = await spaceHost();
		shelf = shelfOf(host);
		({ update } = shelf.store);
	}, 30_000);
	afterEach(() => mended());
	afterAll(async () => {
		Object.assign(SWEEP, real);
		await host?.stop();
	});

	test("is finished by the next press, which hears that it is archived only then", async () => {
		const id = await shelf.scheduled("Late look");
		const space = await shelf.showing(id);
		const first = shelf.once();
		breaks();
		expect((await archive(space, first)).status).toBe(500);
		expect((await archive(space, shelf.once())).status).toBe(500);
		expect(await shelf.paused(id)).toBe(false);
		mended();
		expect(await archive(space, shelf.once())).toMatchObject({
			status: 409,
			code: "archived",
		});
		expect(await shelf.paused(id)).toBe(true);
		expect((await shelf.restore(space, first.requestId)).paused).toEqual([]);
		expect(await shelf.paused(id)).toBe(false);
	});

	test("is finished by the same press again, also where only the word of it was lost", async () => {
		for (const after of [false, true]) {
			const id = await shelf.scheduled("Late look");
			const space = await shelf.showing(id);
			const act = shelf.once();
			breaks({ after });
			expect((await archive(space, act)).status).toBe(500);
			mended();
			expect((await shelf.archive(space, act)).paused).toEqual(["Late look"]);
			expect((await shelf.restore(space, act.requestId)).paused).toEqual([]);
			expect(await shelf.paused(id)).toBe(false);
		}
	});

	test("shuts out at once those who saw it, and tells their pages, whatever its schedules do", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		await shelf.share(space, "member");
		const page = await host.page("member");
		breaks();
		expect((await archive(space, shelf.once())).status).toBe(500);
		expect(await page.take(ofType("spaces"))).toMatchObject({ ids: [space] });
		expect(await shelf.reads(space, "member")).toBe(404);
	});

	test("one schedule that cannot be paused keeps none of the others going", async () => {
		const [bad, good] = [
			await shelf.scheduled("Bad"),
			await shelf.scheduled("Good"),
		];
		const space = await shelf.showing([bad, good]);
		const act = shelf.once();
		breaks({ only: bad });
		expect((await archive(space, act)).status).toBe(500);
		expect(await shelf.paused(good)).toBe(true);
		mended();
		expect((await shelf.archive(space, act)).paused.toSorted()).toEqual([
			"Bad",
			"Good",
		]);
		await shelf.restore(space, act.requestId);
		expect([await shelf.paused(bad), await shelf.paused(good)]).toEqual([
			false,
			false,
		]);
	});

	test("a store that keeps no word of what a pause was for leaves every one in doubt standing still, and that is told", async () => {
		const id = await shelf.scheduled("Plain");
		// Its next time is the one a resume gives it again, so that alone tells of no change.
		await update.call(shelf.store, ROOM, id, { paused: true });
		await update.call(shelf.store, ROOM, id, { paused: false });
		shelf.store.update = (room, id, { pausedFor: _, ...change }) =>
			update.call(shelf.store, room, id, change);
		const byHand = async () => {
			await shelf.store.update(ROOM, id, { paused: false });
			await shelf.store.update(ROOM, id, { paused: true });
		};
		for (const meanwhile of [async () => undefined, byHand]) {
			const space = await shelf.showing(id);
			const act = shelf.once();
			await shelf.archive(space, act);
			await meanwhile();
			expect((await shelf.restore(space, act.requestId)).paused).toEqual([
				"Plain",
			]);
			expect(await shelf.paused(id)).toBe(true);
			await shelf.store.update(ROOM, id, { paused: false });
			await shelf.archive(space);
		}
	});
});

describeDb("a host that looks for half-done archives", () => {
	const real = { ...SWEEP };
	let host: SpaceHost;
	beforeAll(async () => {
		SWEEP.ms = 50;
		host = await spaceHost();
	}, 30_000);
	afterAll(async () => {
		Object.assign(SWEEP, real);
		await host?.stop();
	});

	test("finishes one with no further press and no restart, and so an undo", async () => {
		const shelf = shelfOf(host);
		const { update } = shelf.store;
		const id = await shelf.scheduled("Late look");
		const space = await shelf.showing(id);
		const act = shelf.once();
		const fails = async (path: string, body: object) => {
			shelf.store.update = async () => {
				throw new Error("the store fell over");
			};
			try {
				const answer = await host.request(`/${space}/${path}`, "POST", body);
				expect(answer.status).toBe(500);
			} finally {
				shelf.store.update = update;
			}
		};
		await fails("archive", act);
		await until(async () => ((await shelf.paused(id)) ? true : undefined));
		await fails("restore", { ...shelf.once(), undo: act.requestId });
		await until(async () => ((await shelf.paused(id)) ? undefined : true));
	});

	test("looks once at a time, however long one look takes", async () => {
		const reached = Promise.withResolvers<void>();
		const go = Promise.withResolvers<void>();
		const look = spyOn(Shelving.prototype, "finishAll").mockImplementation(
			() => {
				reached.resolve();
				return go.promise;
			},
		);
		try {
			await reached.promise;
			await Bun.sleep(6 * SWEEP.ms);
			expect(look).toHaveBeenCalledTimes(1);
			go.resolve();
			await until(async () => look.mock.calls.length > 1 || undefined);
		} finally {
			go.resolve();
			look.mockRestore();
		}
	});
});
