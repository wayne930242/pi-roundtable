// A name given by hand, and how the Builder's work ends when its Space is named or put away meanwhile.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	type BuilderHost,
	builderHost,
	heldRecords,
	onePageMore,
	seenOf,
	uuid,
} from "../testing/builder-host.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import { OWNER } from "../testing/space-host.ts";
import { addVersion, seedSpace } from "../testing/space-seed.ts";
import type { PlanTurn } from "./api-types.ts";
import { health } from "./example/health.ts";
import type { SpaceChanged } from "./share-types.ts";

describeDb("the name of a Space", () => {
	let host: BuilderHost;
	const seeded = () =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [health] });
	const rename = (space: string, name: unknown, requestId = uuid()) =>
		host.request(`/${space}/name`, "PATCH", { requestId, name });
	const named = (space: string, name: string, requestId?: string) =>
		host.ok<SpaceChanged>(rename(space, name, requestId));
	const nameOf = async (space: string) => (await host.view(space)).name;
	/** Presses on a plan as he saw it. */
	const build = (plan: PlanTurn) =>
		host.request(`/plans/${plan.id}/build`, "POST", {
			requestId: uuid(),
			...seenOf(plan),
		});

	beforeAll(async () => {
		host = await builderHost();
	}, 30_000);
	afterAll(async () => host?.stop());

	test("is what he says, on one line, and is changed once for a request", async () => {
		const space = await seeded();
		const id = uuid();
		const first = await named(space, "  Morning log ", id);
		expect(await nameOf(space)).toBe("Morning log");
		await named(space, "Evening log");
		expect(await named(space, "Morning log", id)).toEqual(first);
		expect(await nameOf(space)).toBe("Evening log");
		for (const [name, code] of [
			["", "bad_request"],
			["  ", "bad_request"],
			["two\nlines", "bad_request"],
			[7, "bad_request"],
			["x".repeat(500), "too_long"],
		])
			expect(await host.refused(rename(space, name))).toMatchObject({
				status: 400,
				code,
			});
		expect((await rename(space, "Mine now")).status).toBe(200);
	});

	test("stays when an older version is taken up again", async () => {
		const space = await seeded();
		await addVersion(host.sql, space, health);
		await named(space, "By hand");
		await host.use(space, 1, 2);
		expect(await nameOf(space)).toBe("By hand");
	});

	test("a drawing with the old name goes, and one drawn after has the new one", async () => {
		const space = await seeded();
		const old = await host.drawn("Weight", onePageMore(), space);
		await named(space, "By hand");
		expect((await host.settled(old.id, "replaced")).state).toBe("replaced");
		expect((await build(old)).status).toBe(409);
		await host.made("Weight", onePageMore(), space);
		expect(await nameOf(space)).toBe("By hand");
	});

	test("a build that is under way does not write the old one back", async () => {
		const space = await seeded();
		const { id } = await host.drawn(
			"Call it Weights",
			onePageMore({ name: "Weights" }),
			space,
		);
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", id);
			await host.settled(id, "building");
			await named(space, "By hand");
		} finally {
			await free();
		}
		await host.settled(id, "live");
		expect(await nameOf(space)).toBe("By hand");
		expect((await host.view(space)).version).toBe(2);
	});

	test("a drawing that is made while the Space is archived waits for its return", async () => {
		const shelf = shelfOf(host);
		const space = await seeded();
		const { turn } = await host.ask("Weight", space);
		const call = await host.model.next();
		const act = shelf.once();
		await shelf.archive(space, act);
		call.answer(JSON.stringify(onePageMore()));
		const open = await host.settled(turn.id, "open");
		expect(await host.refusal(build(open))).toEqual([409, "archived"]);
		await shelf.restore(space, act.requestId);
		expect((await build(open)).status).toBe(200);
		await host.settled(turn.id, "live");
	});

	test("a build whose Space is archived before its swap leaves everything as it was", async () => {
		const shelf = shelfOf(host);
		const space = await seeded();
		const { id } = await host.drawn("Weight", onePageMore(), space);
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", id);
			await host.settled(id, "building");
			await shelf.archive(space);
		} finally {
			await free();
		}
		expect(await host.settled(id, "failed")).toMatchObject({ why: "archived" });
		expect((await host.view(space)).version).toBe(1);
	});
});
