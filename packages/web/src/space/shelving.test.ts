// Archiving a Space, with what that stops, its undo, and a return later on.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import { personOf } from "../testing/shared-space.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import {
	entry,
	OTHER,
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { Definitions } from "./definitions.ts";
import { SpaceSchedules } from "./schedules.ts";
import { Shelving } from "./shelving.ts";

describeDb("an archived Space", () => {
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	const sharesOf = async (space: string) =>
		(await host.sql`SELECT person_id AS id, since FROM web_space_shares
			WHERE space_id = ${space} ORDER BY person_id`) as {
			id: string;
			since: Date;
		}[];
	const refused = (path: string, body: object) =>
		host.refused(host.request(path, "POST", body));

	beforeAll(async () => {
		host = await spaceHost();
		shelf = shelfOf(host);
	}, 30_000);
	afterAll(async () => host?.stop());

	test("stops its schedules and its shares, and the undo brings back exactly those", async () => {
		const id = await shelf.scheduled("Evening look");
		const space = await shelf.showing(id);
		await shelf.share(space, "member");
		await shelf.share(space, "guest");
		const before = await sharesOf(space);
		const { version } = await host.view(space);

		const act = shelf.once();
		const done = await shelf.archive(space, act);
		expect(done).toEqual({
			rev: expect.any(Number),
			archived: true,
			people: [],
			paused: ["Evening look"],
			going: [],
		});
		expect(await shelf.paused(id)).toBe(true);
		expect(await sharesOf(space)).toEqual([]);
		expect(await shelf.reads(space, "member")).toBe(404);
		expect((await host.config("member"))?.spaces).toBeUndefined();
		// The very same request again does nothing more, and has the same answer.
		expect(await shelf.archive(space, act)).toEqual(done);
		expect(await refused(`/${space}/archive`, shelf.once())).toMatchObject({
			code: "archived",
		});

		const undo = shelf.once();
		const back = await shelf.restore(space, act.requestId, undo);
		expect(back).toMatchObject({ archived: false, paused: [] });
		expect(back.people.toSorted()).toEqual(["guest", "member"]);
		expect(await shelf.paused(id)).toBe(false);
		expect(await sharesOf(space)).toEqual(before);
		expect(await shelf.reads(space, "member")).toBe(200);
		expect(await host.view(space)).toMatchObject({ version, archivedAt: null });
		expect(await shelf.restore(space, act.requestId, undo)).toEqual(back);
	});

	test("is undone once, also when two ask for it at the same time", async () => {
		const id = await shelf.scheduled();
		const space = await shelf.showing(id);
		await shelf.share(space, "member");
		const act = shelf.once();
		await shelf.archive(space, act);
		const answers = await Promise.all(
			[shelf.once(), shelf.once()].map((one) =>
				host.request(`/${space}/restore`, "POST", {
					...one,
					undo: act.requestId,
				}),
			),
		);
		expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409]);
		expect(await shelf.paused(id)).toBe(false);
		// What he does next stays, whoever still asks for the undo.
		await shelf.share(space, "member", "DELETE");
		expect(
			await refused(`/${space}/restore`, {
				...shelf.once(),
				undo: act.requestId,
			}),
		).toMatchObject({ code: "changed" });
		expect(await sharesOf(space)).toEqual([]);
	});

	test("asked for again when it is long back, or put away once more, tells how it stands by then", async () => {
		const id = await shelf.scheduled("Evening look");
		const space = await shelf.showing(id);
		await shelf.share(space, "member");
		const [act, undo, later] = [shelf.once(), shelf.once(), shelf.once()];
		await shelf.archive(space, act);
		await shelf.restore(space, act.requestId, undo);
		expect(await shelf.archive(space, act)).toMatchObject({
			archived: false,
			people: ["member"],
			paused: [],
		});
		expect(await shelf.reads(space, "member")).toBe(200);
		await shelf.archive(space, later);
		expect(await shelf.restore(space, act.requestId, undo)).toMatchObject({
			archived: true,
			people: [],
			paused: ["Evening look"],
		});
		expect(await shelf.reads(space, "member")).toBe(404);
		await shelf.restore(space, later.requestId);
		await shelf.share(space, "guest");
		expect(await shelf.restore(space, act.requestId, undo)).toMatchObject({
			archived: false,
			people: ["member", "guest"],
		});
	});

	test("tells after the undo which schedules still stand still, and no other", async () => {
		const [runs, still] = [
			await shelf.scheduled("Runs again"),
			await shelf.scheduled("Paused long before"),
		];
		await shelf.store.update("app:agent.health", still, { paused: true });
		const space = await shelf.showing([runs, still]);
		const act = shelf.once();
		await shelf.archive(space, act);
		expect((await shelf.restore(space, act.requestId)).paused).toEqual([
			"Paused long before",
		]);
		expect(await shelf.paused(runs)).toBe(false);
	});

	test("leaves alone a schedule that he changed since, and one that was paused before", async () => {
		const ids = [await shelf.scheduled("New"), await shelf.scheduled("Old")];
		const [changed = 0, quiet = 0] = ids;
		await shelf.store.update("app:agent.health", quiet, { paused: true });
		const [first = "", second = ""] = [
			await shelf.showing(changed),
			await shelf.showing(quiet),
		];
		const act = shelf.once();
		await shelf.archive(first, act);
		await shelf.store.update("app:agent.health", changed, { prompt: "Other" });
		expect((await shelf.restore(first, act.requestId)).paused).toEqual(["New"]);
		expect(await shelf.paused(changed)).toBe(true);

		const again = shelf.once();
		// It stands still, though not by this.
		expect((await shelf.archive(second, again)).paused).toEqual(["Old"]);
		await shelf.restore(second, again.requestId);
		expect(await shelf.paused(quiet)).toBe(true);
	});

	test("does not stop a schedule that another Space of his shows, nor one of another person", async () => {
		const shown = await shelf.scheduled();
		const [first, second] = [
			await shelf.showing(shown),
			await shelf.showing(shown),
		];
		expect((await shelf.archive(first)).paused).toEqual([]);
		expect(await shelf.paused(shown)).toBe(false);
		// The other one is the last that shows it.
		expect((await shelf.archive(second)).paused).toEqual(["Morning look"]);
		expect(await shelf.paused(shown)).toBe(true);

		const theirs = await shelf.scheduled("Theirs", {
			createdById: OTHER,
			createdByName: "Other",
		});
		const space = await shelf.showing(theirs);
		expect((await shelf.archive(space)).paused).toEqual([]);
		expect(await shelf.paused(theirs)).toBe(false);
	});

	test("comes back alone later on: its schedules stay paused and nobody else sees it", async () => {
		const id = await shelf.scheduled("Weekly look");
		const space = await shelf.showing(id);
		await shelf.share(space, "member");
		const act = shelf.once();
		await shelf.archive(space, act);
		expect(await shelf.restore(space)).toMatchObject({
			paused: ["Weekly look"],
		});
		expect(await shelf.paused(id)).toBe(true);
		expect(await sharesOf(space)).toEqual([]);
		expect(await shelf.reads(space, "member")).toBe(404);
		expect(
			await refused(`/${space}/restore`, {
				...shelf.once(),
				undo: act.requestId,
			}),
		).toMatchObject({ code: "changed" });
		expect(await shelf.paused(id)).toBe(true);
	});

	test("takes no entry, press or new share", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		await shelf.archive(space);
		const member = await personOf(host, "member");
		for (const [path, method, body] of [
			["records", "POST", entry({ sys: 120, dia: 80 })],
			["press", "POST", pressing("ask_health")],
			[`shares/${member}`, "PUT", shelf.once()],
			["name", "PATCH", { ...shelf.once(), name: "Other" }],
		] as const)
			expect([
				path,
				(await host.refused(host.request(`/${space}/${path}`, method, body)))
					.code,
			]).toEqual([path, "archived"]);
	});

	test("is nobody's to put away or bring back but its owner's", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		await shelf.share(space, "member");
		for (const who of ["other", "member", "guest"])
			for (const path of ["archive", "restore"])
				expect(
					(await host.request(`/${space}/${path}`, "POST", shelf.once(), who))
						.status,
				).toBe(404);
		expect((await host.view(space)).archivedAt).toBeNull();
	});

	/** A second look at the same rows, as the host has after it started again. */
	const restarted = () =>
		new Shelving(
			host.sql,
			new Definitions(() => host.team, silentLogger()),
			new SpaceSchedules({
				schedules: shelf.store,
				identity: { principal: async () => undefined },
				changed: () => undefined,
				database: host.sql,
				taskLedger: { team: host.team },
			} as unknown as ConstructorParameters<typeof SpaceSchedules>[0]),
			silentLogger(),
		);

	test("has its schedules paused or going on after the host fell over in between", async () => {
		const id = await shelf.scheduled("Late look");
		const space = await shelf.showing(id);
		const { update } = shelf.store;
		const act = shelf.once();
		shelf.store.update = async () => {
			throw new Error("the host stopped");
		};
		try {
			expect(await refused(`/${space}/archive`, act)).toMatchObject({
				status: 500,
			});
		} finally {
			shelf.store.update = update;
		}
		expect((await host.view(space)).archivedAt).not.toBeNull();
		expect(await shelf.paused(id)).toBe(false);
		await restarted().finishAll(host.team);
		expect(await shelf.paused(id)).toBe(true);
		// The page asks again with the same id, and hears what became of it.
		expect((await shelf.archive(space, act)).paused).toEqual(["Late look"]);

		const undo = shelf.once();
		const body = { ...undo, undo: act.requestId };
		shelf.store.update = async () => {
			throw new Error("the host stopped");
		};
		try {
			expect(await refused(`/${space}/restore`, body)).toMatchObject({
				status: 500,
			});
		} finally {
			shelf.store.update = update;
		}
		expect(await shelf.paused(id)).toBe(true);
		expect((await shelf.restore(space, act.requestId, undo)).paused).toEqual(
			[],
		);
		expect(await shelf.paused(id)).toBe(false);
	});

	test("an undo that comes while the archive still pauses leaves the schedule going", async () => {
		const id = await shelf.scheduled();
		const space = await shelf.showing(id);
		const { update } = shelf.store;
		const held = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		shelf.store.update = async (...args) => {
			reached.resolve();
			await held.promise;
			return update.apply(shelf.store, args);
		};
		const act = shelf.once();
		const archived = host.request(`/${space}/archive`, "POST", act);
		await reached.promise;
		const undone = host.request(`/${space}/restore`, "POST", {
			...shelf.once(),
			undo: act.requestId,
		});
		await Bun.sleep(50);
		held.resolve();
		await Promise.all([archived, undone]);
		shelf.store.update = update;
		expect((await undone).status).toBe(200);
		expect(await shelf.paused(id)).toBe(false);
	});

	test("a schedule that resumes while its Space is archived is paused again", async () => {
		const id = await shelf.scheduled();
		await shelf.store.update("app:agent.health", id, { paused: true });
		const space = await shelf.showing(id);
		const { update } = shelf.store;
		const held = Promise.withResolvers<void>();
		const reached = Promise.withResolvers<void>();
		shelf.store.update = async (...args) => {
			reached.resolve();
			await held.promise;
			return update.apply(shelf.store, args);
		};
		const pressed = host.press(space, pressing("recovery", { act: "resume" }));
		await reached.promise;
		shelf.store.update = update;
		await shelf.archive(space);
		held.resolve();
		await pressed;
		expect(await shelf.paused(id)).toBe(true);
	});

	test("a run that has begun goes to its end, and no other follows", async () => {
		const id = await shelf.scheduled("Due look", {
			nextRun: new Date(Date.now() - 1000),
		});
		const space = await shelf.showing(id);
		const due = await shelf.store.get(id);
		if (!due) throw new Error("no schedule");
		const now = new Date();
		const next = new Date(Date.now() + 86_400_000);
		const [taken] = await Promise.all([
			shelf.store.claim(due, next, now),
			shelf.archive(space),
		]);
		expect(typeof taken).toBe("boolean");
		expect(await shelf.paused(id)).toBe(true);
		const later = new Date(Date.now() + 9 * 86_400_000);
		expect((await shelf.store.due(later)).map((one) => one.id)).not.toContain(
			id,
		);
	});

	test("does not come back over the most he can have", async () => {
		const space = await shelf.showing(await shelf.scheduled());
		await shelf.archive(space);
		await host.sql`INSERT INTO web_spaces (team_id, owner_id, id, name, cloth, cur)
			SELECT ${host.team}, ${OWNER}, gen_random_uuid(), 'More', 'pine', 1 FROM generate_series(1, 200)`;
		try {
			expect(await refused(`/${space}/restore`, shelf.once())).toMatchObject({
				status: 409,
				code: "too_many",
			});
		} finally {
			await host.sql`DELETE FROM web_spaces WHERE team_id = ${host.team} AND name = 'More'`;
		}
	});
});
