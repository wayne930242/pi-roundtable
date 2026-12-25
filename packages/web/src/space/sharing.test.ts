// Giving a Space to someone and stopping it, while he reads, writes or has it open.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { ofType } from "../testing/e-host.ts";
import { personOf } from "../testing/shared-space.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import {
	entry,
	OTHER,
	OWNER,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import { health } from "./example/health.ts";
import { whoSignsIn } from "./people.ts";
import type { SharesView } from "./share-types.ts";

test("nobody is offered where only owners sign in, or where the host lets nobody else in", async () => {
	const owner = { id: OWNER, displayName: "Owner", disabled: false };
	const member = { id: "someone", displayName: "Someone", disabled: false };
	const host = (admission: string, list: object[]) =>
		({
			admission,
			surface: "app",
			identity: {
				owners: async () => [owner],
				list: async () => list,
				identities: async () => [{ provider: "app", subject: "someone" }],
				peek: async () => ({ tier: "member" }),
			},
		}) as unknown as Parameters<typeof whoSignsIn>[0];
	const login = {
		identity: { provider: "app", subject: "owner" },
	} as Parameters<typeof whoSignsIn>[1];
	const offered = async (admission: string, list: object[]) =>
		(await whoSignsIn(host(admission, list), login)).map(({ id }) => id);
	expect(await offered("access", [owner])).toEqual([]);
	expect(await offered("owners", [owner, member])).toEqual([]);
	expect(await offered("access", [owner, member])).toEqual(["someone"]);
});

describeDb("sharing a Space", () => {
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	const seeded = (owner = OWNER, name = "Health") =>
		seedSpace(host.sql, { team: host.team, owner, defs: [health], name });
	const shares = (space: string) =>
		host.ok<SharesView>(host.request(`/${space}/shares`));
	const add = (
		space: string,
		who = "member",
		body: object = entry({ kg: 80 }, "kg"),
	) => host.request(`/${space}/records`, "POST", body, who);
	const records = async (space: string) => {
		const [row] =
			await host.sql`SELECT count(*)::int AS n FROM web_space_records WHERE space_id = ${space}`;
		return row.n as number;
	};

	beforeAll(async () => {
		host = await spaceHost();
		shelf = shelfOf(host);
	}, 30_000);
	afterAll(async () => host?.stop());

	test("offers those who can sign in here, and no owner", async () => {
		const space = await seeded();
		const [member, guest] = [
			await personOf(host, "member"),
			await personOf(host, "guest"),
		];
		// The database is shared with other hosts, whose people sign in here as well.
		const all = async () => {
			const { people } = await shares(space);
			for (const owner of [OWNER, OTHER])
				expect(people.map(({ id }) => id)).not.toContain(owner);
			return people
				.filter(({ id }) => id === member || id === guest)
				.toSorted((a, b) => (a.name < b.name ? 1 : -1));
		};
		expect(await all()).toEqual([
			{ id: member, name: "member" },
			{ id: guest, name: "guest" },
		]);
		await shelf.share(space, "member");
		expect(await all()).toEqual([
			{ id: member, name: "member", sees: true },
			{ id: guest, name: "guest" },
		]);
		// Whoever sees it comes first.
		expect((await shares(space)).people[0]?.id).toBe(member);
		expect((await host.view(space)).people).toEqual(["member"]);
		expect((await host.shelf()).spaces[0]).toMatchObject({
			people: ["member"],
		});
		// An owner, a knight, and one nobody knows.
		for (const person of [OTHER, OWNER, "knight:health", "nobody"])
			expect(
				await host.refused(
					host.request(`/${space}/shares/${person}`, "PUT", shelf.once()),
				),
			).toMatchObject({ status: 409, code: "gone" });
	});

	test("one request gives it or takes it once, and every answer to it tells who sees the Space by then", async () => {
		const space = await seeded();
		const [member, guest] = [
			await personOf(host, "member"),
			await personOf(host, "guest"),
		];
		const set = (method: string, body = shelf.once(), person = member) =>
			host.ok(host.request(`/${space}/shares/${person}`, method, body));
		const [give, stop] = [shelf.once(), shelf.once()];
		const now = (sees: boolean, people: string[]) => ({
			rev: expect.any(Number),
			archived: false,
			sees,
			people,
		});
		const first = await set("PUT", give);
		expect(first).toEqual(now(true, ["member"]));
		expect(await set("PUT", give)).toEqual(first);
		expect(await set("DELETE", stop)).toEqual(now(false, []));
		// He was stopped since, and stays so.
		expect(await set("PUT", give)).toEqual(now(false, []));
		expect(await shelf.reads(space, "member")).toBe(404);
		await set("PUT");
		expect(await set("PUT", shelf.once(), guest)).toEqual(
			now(true, ["member", "guest"]),
		);
		// He was let in again since, and stays so.
		expect(await set("DELETE", stop)).toEqual(now(true, ["member", "guest"]));
		expect(await shelf.reads(space, "member")).toBe(200);
		expect(
			await host.refused(
				host.request(`/${space}/shares/${member}`, "DELETE", give),
			),
		).toMatchObject({ code: "reused" });
		await shelf.archive(space);
		expect(await set("PUT", give)).toEqual({
			...now(false, []),
			archived: true,
		});
	});

	test("an answer that waited for the Space tells who sees it after that wait", async () => {
		const space = await seeded();
		const member = await personOf(host, "member");
		const path = `/${space}/shares/${member}`;
		const stop = shelf.once();
		await host.ok(host.request(path, "DELETE", stop));
		const answer = await shelf.meanwhile(
			space,
			() => host.request(path, "DELETE", stop),
			(
				tx,
			) => tx`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
				VALUES (${host.team}, ${OWNER}, ${space}, ${member})`,
		);
		expect(await answer.json()).toMatchObject({
			sees: true,
			people: ["member"],
		});
	});

	test("an entry under way when it is stopped is not kept", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		expect((await add(space)).status).toBe(200);
		const before = await records(space);
		const answer = await shelf.meanwhile(
			space,
			() => add(space),
			(tx) => tx`DELETE FROM web_space_shares WHERE space_id = ${space}`,
		);
		expect(answer.status).toBe(404);
		expect(await records(space)).toBe(before);
	});

	test("an entry that was kept has no second answer once it is stopped", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		const body = entry({ kg: 80 }, "kg");
		expect((await add(space, "member", body)).status).toBe(200);
		await shelf.share(space, "member", "DELETE");
		expect((await add(space, "member", body)).status).toBe(404);
		expect(await records(space)).toBe(1);
	});

	test("he changes, removes and brings back nothing, his own entry included", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		const { record } = await host.ok<{ record: { id: string } }>(add(space));
		const path = `/${space}/records/${record.id}`;
		for (const [method, where, more] of [
			["PATCH", path, { vals: { kg: 1 } }],
			["DELETE", path, {}],
			["POST", `${path}/restore`, {}],
		] as const) {
			const body = { ...shelf.once(), version: 1, ...more };
			expect((await host.request(where, method, body, "member")).status).toBe(
				404,
			);
		}
		expect(await records(space)).toBe(1);
	});

	test("an open page hears of it, and hears once more when it is stopped, and then nothing", async () => {
		const space = await seeded();
		const page = await host.page("member");
		const quiet = await host.page("guest");
		await shelf.share(space, "member");
		expect(await page.take(ofType("spaces"))).toMatchObject({ ids: [space] });
		await host.add(space, entry({ kg: 80 }, "kg"));
		expect(await page.take(ofType("spaces"))).toMatchObject({ ids: [space] });
		await shelf.share(space, "member", "DELETE");
		expect(await page.take(ofType("spaces"))).toMatchObject({ ids: [space] });
		await host.add(space, entry({ kg: 81 }, "kg"));
		expect(await page.sees(ofType("spaces"), 150)).toBe(false);
		expect(await quiet.sees(ofType("spaces"), 50)).toBe(false);
	});

	test("to stop one who never saw it tells him nothing, not even that there is such a Space", async () => {
		const space = await seeded();
		const page = await host.page("guest");
		await shelf.share(space, "guest", "DELETE");
		expect(await page.sees(ofType("spaces"), 200)).toBe(false);
	});

	test("an owner has his own Spaces first, and what is shared with him apart from them", async () => {
		const [mine, theirs] = [
			await seeded(OTHER, "Mine"),
			await seeded(OWNER, "Theirs"),
		];
		// He was no owner when it was shared with him.
		await host.sql`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
			VALUES (${host.team}, ${OWNER}, ${theirs}, ${OTHER})`;
		const { spaces } = await host.shelf("", "other");
		expect(spaces.map(({ id, by }) => [id, by])).toEqual([
			[mine, null],
			[theirs, "owner"],
		]);
		for (const [path, method] of [
			["archive", "POST"],
			["name", "PATCH"],
			["press", "POST"],
			["versions", "GET"],
			["shares", "GET"],
			["seen", "GET"],
		] as const) {
			const body = method === "GET" ? undefined : shelf.once();
			const answer = await host.request(
				`/${theirs}/${path}`,
				method,
				body,
				"other",
			);
			expect([path, answer.status]).toEqual([path, 404]);
		}
		expect(
			(await host.request(`/talk?space=${theirs}`, "GET", undefined, "other"))
				.status,
		).toBe(404);
	});

	test("one who can no longer sign in is offered to nobody anew, and can still be taken off", async () => {
		const [first, second] = [await seeded(), await seeded()];
		const away = crypto.randomUUID();
		await host.sql`INSERT INTO principals (id, display_name, disabled_at) VALUES (${away}, 'Away', now())`;
		await host.sql`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
			VALUES (${host.team}, ${OWNER}, ${first}, ${away})`;
		const there = async (space: string) =>
			(await shares(space)).people.find(({ id }) => id === away);
		expect(await there(first)).toMatchObject({ resting: "disabled" });
		expect(await there(second)).toBeUndefined();
		const path = `/shares/${away}`;
		expect(
			await host.refused(
				host.request(`/${second}${path}`, "PUT", shelf.once()),
			),
		).toMatchObject({ code: "gone" });
		await host.ok(host.request(`/${first}${path}`, "DELETE", shelf.once()));
		expect(await there(first)).toBeUndefined();
	});
});
