// What is changed while a Space is archived, and what its undo and every answer make of that: the
// undo gives back only what nobody has changed since, and an answer tells how it is now.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ScheduleChange } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { personOf } from "../testing/shared-space.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import { pressing, type SpaceHost, spaceHost } from "../testing/space-host.ts";

const ROOM = "app:agent.health";

describeDb("while a Space is archived", () => {
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	const sees = async (space: string) =>
		(
			await host.sql`SELECT person_id AS id FROM web_space_shares WHERE space_id = ${space}`
		).map(({ id }: { id: string }) => id);
	const change = (id: number, what: ScheduleChange) =>
		shelf.store.update(ROOM, id, what);
	/** A Space with a schedule of its own, archived; `undo` is the request that did it. */
	const archived = async (title: string) => {
		const id = await shelf.scheduled(title);
		// Its next time is the one a resume gives it again, so that alone tells of no change.
		await change(id, { paused: true });
		await change(id, { paused: false });
		const space = await shelf.showing(id);
		const act = shelf.once();
		const undo = act.requestId;
		expect((await shelf.archive(space, act)).paused).toEqual([title]);
		return { id, space, undo };
	};

	beforeAll(async () => {
		host = await spaceHost();
		shelf = shelfOf(host);
	}, 30_000);
	afterAll(async () => host?.stop());

	test("whoever is stopped stays out, after the undo and after a later one", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		const guest = await personOf(host, "guest");
		await shelf.share(space, "member");
		await shelf.share(space, "guest");
		const act = shelf.once();
		await shelf.archive(space, act);
		await shelf.share(space, "member", "DELETE");
		const undo = shelf.once();
		const back = await shelf.restore(space, act.requestId, undo);
		expect(back).toMatchObject({ people: ["guest"], less: true });
		expect(await sees(space)).toEqual([guest]);
		expect(await shelf.reads(space, "member")).toBe(404);
		expect(await shelf.reads(space, "guest")).toBe(200);
		expect(await shelf.restore(space, act.requestId, undo)).toEqual(back);

		const later = shelf.once();
		await shelf.archive(space, later);
		const again = await shelf.restore(space, later.requestId);
		expect(again.people).toEqual(["guest"]);
		expect(again.less).toBeUndefined();
		expect(await shelf.reads(space, "member")).toBe(404);
	});

	test("one stopped before it comes back alone is not there again by any later undo", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		await shelf.share(space, "member");
		await shelf.archive(space);
		await shelf.share(space, "member", "DELETE");
		expect((await shelf.restore(space)).people).toEqual([]);
		const act = shelf.once();
		await shelf.archive(space, act);
		await shelf.restore(space, act.requestId);
		expect(await sees(space)).toEqual([]);
	});

	test("a schedule resumed by hand goes on, and one paused by hand stands still, whatever the undo gives back", async () => {
		const going = await archived("Goes");
		await change(going.id, { paused: false });
		expect(await shelf.restore(going.space, going.undo)).toMatchObject({
			paused: [],
		});
		expect(await shelf.paused(going.id)).toBe(false);

		const twice = await archived("Twice");
		await change(twice.id, { paused: false });
		await change(twice.id, { paused: true });
		const still = await archived("Still");
		await change(still.id, { paused: true });
		for (const [{ id, space, undo }, title] of [
			[twice, "Twice"],
			[still, "Still"],
		] as const) {
			expect((await shelf.restore(space, undo)).paused).toEqual([title]);
			expect(await shelf.paused(id)).toBe(true);
		}
	});

	test("one that is deleted by hand is not missed", async () => {
		const { id, space, undo } = await archived("Gone");
		await shelf.store.remove(id);
		expect((await shelf.restore(space, undo)).paused).toEqual([]);
	});

	test("what he presses in another Space that shows it holds as well", async () => {
		for (const [act, after] of [
			["resume", false],
			["pause", true],
		] as const) {
			const { id, space, undo } = await archived("Both");
			const other = await shelf.showing(id);
			await host.press(other, pressing("recovery", { act: "resume" }));
			if (act === "pause")
				await host.press(other, pressing("recovery", { act }));
			const back = await shelf.restore(space, undo);
			expect(back.paused).toEqual(after ? ["Both"] : []);
			expect(await shelf.paused(id)).toBe(after);
		}
	});

	test("of two Spaces that showed one schedule, the first one back tells that it still stands still", async () => {
		for (const undone of [true, false]) {
			const id = await shelf.scheduled("Shared look");
			const [first, second] = [
				await shelf.showing(id),
				await shelf.showing(id),
			];
			const [one, two] = [shelf.once(), shelf.once()];
			expect((await shelf.archive(first, one)).paused).toEqual([]);
			expect((await shelf.archive(second, two)).paused).toEqual([
				"Shared look",
			]);
			// The very same request tells how it is by now.
			expect((await shelf.archive(first, one)).paused).toEqual(["Shared look"]);
			const back = await shelf.restore(
				first,
				undone ? one.requestId : undefined,
			);
			expect(back.paused).toEqual(["Shared look"]);
			expect(await shelf.paused(id)).toBe(true);
			expect((await shelf.restore(second, two.requestId)).paused).toEqual([]);
			expect(await shelf.paused(id)).toBe(false);
		}
	});

	test("two archived at the same time leave no schedule running that both of them showed", async () => {
		const id = await shelf.scheduled("Shared look");
		const spaces = [await shelf.showing(id), await shelf.showing(id)];
		await Promise.all(spaces.map((space) => shelf.archive(space)));
		expect(await shelf.paused(id)).toBe(true);
	});

	test("a schedule changed while the archive waits for the Space is found as it is then", async () => {
		const [resumed, paused] = [
			await shelf.scheduled("Resumed"),
			await shelf.scheduled("Paused"),
		];
		await change(resumed, { paused: true });
		const act = shelf.once();
		const first = await shelf.showing(resumed);
		const answer = await shelf.meanwhile(
			first,
			() => host.request(`/${first}/archive`, "POST", act),
			() => change(resumed, { paused: false }),
		);
		expect(await answer.json()).toMatchObject({ paused: ["Resumed"] });
		expect(await shelf.paused(resumed)).toBe(true);
		await shelf.restore(first, act.requestId);
		expect(await shelf.paused(resumed)).toBe(false);

		const later = shelf.once();
		const second = await shelf.showing(paused);
		await shelf.meanwhile(
			second,
			() => host.request(`/${second}/archive`, "POST", later),
			() => change(paused, { paused: true }),
		);
		expect((await shelf.restore(second, later.requestId)).paused).toEqual([
			"Paused",
		]);
		expect(await shelf.paused(paused)).toBe(true);
	});
});
