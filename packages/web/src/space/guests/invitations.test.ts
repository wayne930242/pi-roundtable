import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import { until } from "../../testing/app-fixture.ts";
import { shelfOf } from "../../testing/shelf-host.ts";
import {
	OWNER,
	type SpaceHost,
	spaceHost,
	watch,
} from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import { spacesOf } from "../access.ts";
import { Definitions } from "../definitions.ts";
import { health } from "../example/health.ts";
import { RecordStore } from "../records.ts";
import type { GuestInvited, SharesView, SpaceShared } from "../share-types.ts";
import { wordsOf } from "../words.ts";

const guests = {
	hostname: "shared.example.test",
	ownerName: "Host",
	owners: ["owner@gmail.com"],
	clientId: "test-client",
	clientSecret: "test-secret",
	listener: "guests",
};
const once = () => ({ requestId: crypto.randomUUID() });

describeDb("the owner's guest list", () => {
	let host: SpaceHost;
	beforeAll(async () => {
		host = await spaceHost({ spaces: { sources: [watch], guests } });
	}, 30_000);
	afterAll(async () => host?.stop());
	const seed = (name: string) =>
		seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			name,
			defs: [health],
		});
	const ask = (id: string, address: string, request = once()) =>
		host.request(`/${id}/guests`, "POST", { ...request, address });
	const invite = async (id: string, address: string, request = once()) =>
		(await host.ok<GuestInvited>(ask(id, address, request))).person;
	const list = (id: string) =>
		host.ok<SharesView>(host.request(`/${id}/shares`));
	const end = (guest: string, request = once()) =>
		host.ok(host.request(`/guests/${guest}`, "DELETE", request));
	const share = (space: string, guest: string, method = "PUT") =>
		host.ok<SpaceShared>(
			host.request(`/${space}/shares/${guest}`, method, once()),
		);

	test("a request repeated on a lost answer makes one waiting guest, not a reader; undo cannot bring an ended one back", async () => {
		const id = await seed("Book");
		const other = await seed("Walks");
		const request = once();
		const first = await invite(id, "Tea.Time+book@googlemail.com", request);
		expect(first.id).toStartWith("guest:");
		expect(first.sees).toBeUndefined();
		expect(first.guest.state).toBe("waiting");
		expect(first.guest).toMatchObject({
			spaces: ["Book"],
			cloths: [(await host.view(id)).cloth],
		});
		expect(first.guest.link).toBe(
			"https://shared.example.test/?openExternalBrowser=1",
		);
		expect(
			Date.parse(first.guest.lapsesAt) - Date.parse(first.guest.invitedAt),
		).toBe(14 * 86400000);
		expect((await invite(id, "Tea.Time+book@googlemail.com", request)).id).toBe(
			first.id,
		);
		expect((await invite(id, "teatime@gmail.com")).id).toBe(first.id);
		expect((await list(id)).guests?.count).toBe(1);
		expect((await host.view(id)).people).toEqual([]);
		expect(await share(other, first.id)).toMatchObject({
			sees: false,
			shared: true,
		});
		expect(
			(await list(other)).people
				.find((p) => p.id === first.id)
				?.guest?.spaces.sort(),
		).toEqual(["Book", "Walks"]);
		await share(other, first.id, "DELETE");
		const shelf = shelfOf(host);
		const archive = once();
		await shelf.archive(id, archive);
		const stop = once();
		await end(first.id, stop);
		await end(first.id, stop);
		await shelf.restore(id, archive.requestId);
		expect((await list(id)).people.some((p) => p.id === first.id)).toBeFalse();
		expect(
			(
				await host.sql`SELECT 1 FROM web_space_shares WHERE person_id=${first.id}`
			).length,
		).toBe(0);
		expect(
			(await ask(id, "Tea.Time+book@googlemail.com", request)).status,
		).toBe(409);
	});

	test("an owner, an invalid address and another person's Space are refused", async () => {
		const id = await seed("Addresses");
		for (const address of [
			"a@b",
			"@example.test",
			"a@@example.test",
			"K@example.test",
			"a\n@example.test",
		])
			expect((await ask(id, address)).status).toBe(400);
		expect((await ask(id, "o.wner+notes@googlemail.com")).status).toBe(409);
		for (const who of ["other", "member"])
			expect(
				(
					await host.request(
						`/${id}/guests`,
						"POST",
						{ ...once(), address: "no@example.test" },
						who,
					)
				).status,
			).toBe(404);
	});

	test("competing bindings, an unproven address, a changed address and End", async () => {
		const id = await seed("First");
		const first = await invite(id, "tea@example.test");
		const { bindGuest } = await import("./store.ts");
		const bind = (sub: string, email = "tea@example.test", hd?: string) =>
			host.sql.begin((tx) =>
				bindGuest(tx, host.team, guests, {
					sub,
					email,
					email_verified: true,
					name: "A\nReader",
					...(hd && { hd }),
				}),
			);
		expect(await bind("a")).toBeUndefined();
		const won = await Promise.all(
			["a", "b"].map(async (sub) => ({
				sub,
				guest: await bind(sub, undefined, "example.test"),
			})),
		);
		expect(won.filter((w) => w.guest?.id === first.id).length).toBe(1);
		const winner = won.find((w) => w.guest)?.sub ?? "";
		expect((await bind(winner, "different@example.test"))?.id).toBe(first.id);
		expect((await host.view(id)).people).toEqual(["AReader"]);
		const second = await seed("Second");
		const waiting = await invite(second, "new@example.test");
		await share(id, waiting.id);
		expect((await bind(winner, "new@example.test", "example.test"))?.id).toBe(
			first.id,
		);
		expect(
			(await list(id)).people
				.find((p) => p.id === first.id)
				?.guest?.spaces.sort(),
		).toEqual(["First", "Second"]);
		expect(
			(await list(id)).people.some((p) => p.id === waiting.id),
		).toBeFalse();
		await end(first.id);
		expect(await bind(winner, undefined, "example.test")).toBeUndefined();
	});

	test("End and an entry commit in one order or the other; no partial receipt or lost writer", async () => {
		const id = await seed("Race");
		for (const first of ["end", "write"]) {
			const email = `${first}@gmail.com`;
			const guest = await invite(id, email);
			const { bindGuest, lockGuest } = await import("./store.ts");
			await host.sql.begin((tx) =>
				bindGuest(tx, host.team, guests, {
					sub: first,
					email,
					email_verified: true,
					name: "Writer",
				}),
			);
			const { sql, team } = host;
			const atCheck = Promise.withResolvers<number>();
			const release = Promise.withResolvers<void>();
			const reach = spacesOf(team, guest.id, {
				own: false,
				shared: { resting: () => [] },
			});
			const writer = new RecordStore(
				sql,
				{
					...reach,
					async check(tx) {
						if (first === "write")
							expect(await lockGuest(tx, team, guest.id, "active")).toBeTrue();
						const [row] = await tx`SELECT pg_backend_pid() AS pid`;
						atCheck.resolve(row.pid);
						await release.promise;
						if (!(await lockGuest(tx, team, guest.id, "active")))
							throw new Error("ended");
					},
				},
				{ id: guest.id, name: "Writer", via: "page" },
				new Definitions(() => team, silentLogger()),
				{ zone: "UTC", words: wordsOf(undefined) },
			);
			const act = {
				...once(),
				do: "add" as const,
				kind: "kg",
				vals: { kg: 80 },
				at: undefined,
			};
			const wrote = writer.write(id, act).then(
				() => true,
				() => false,
			);
			const pid = await atCheck.promise;
			const ending = end(guest.id);
			try {
				if (first === "end") await ending;
				else
					await until(
						async () =>
							(
								await sql`SELECT 1 FROM pg_stat_activity WHERE ${pid}=ANY(pg_blocking_pids(pid))`
							)[0],
					);
			} finally {
				release.resolve();
			}
			await ending;
			expect(await wrote).toBe(first === "write");
			expect(
				(
					await sql`SELECT 1 FROM web_space_records WHERE by_id=${guest.id} AND by_name='Writer'`
				).length,
			).toBe(first === "write" ? 1 : 0);
			expect(
				(
					await sql`SELECT 1 FROM web_space_receipts WHERE person_id=${guest.id}`
				).length,
			).toBe(first === "write" ? 1 : 0);
		}
	});

	test("a lapsed invitation still counts, can end, and gives a new invitation no old grant", async () => {
		const id = await seed("Old");
		const other = await seed("New");
		const first = await invite(id, "late@gmail.com");
		await host.sql`UPDATE web_space_guests SET lapses_at=now() WHERE id=${first.id}`;
		const { bindGuest } = await import("./store.ts");
		expect(
			await host.sql.begin((tx) =>
				bindGuest(tx, host.team, guests, {
					sub: "late",
					email: "late@gmail.com",
					email_verified: true,
				}),
			),
		).toBeUndefined();
		expect(
			(await list(id)).people.find((p) => p.id === first.id)?.guest?.state,
		).toBe("lapsed");
		const renewed = await invite(other, "l.a.te@gmail.com");
		expect(renewed.id).not.toBe(first.id);
		expect(renewed.guest.spaces).toEqual(["New"]);
		await host.sql`UPDATE web_space_guests SET lapses_at=now() WHERE id=${renewed.id}`;
		expect((await list(id)).guests?.count).toBe(1);
		await end(renewed.id);
		expect((await list(id)).guests?.count).toBe(0);
	});

	test("two simultaneous invitations cannot exceed the team cap, including lapsed ones", async () => {
		const id = await seed("Last place");
		const other = await seed("Another book");
		const { sql, team } = host;
		await sql`INSERT INTO web_space_guests(team_id,id,address,canonical,invited_by,lapses_at)
			SELECT ${team},'guest:'||gen_random_uuid()::text,'user'||i||'@example.test','user'||i||'@example.test',${OWNER},now()
			FROM generate_series(1,19) i`;
		const replies = await Promise.all([
			ask(id, "one@example.test"),
			ask(other, "two@example.test"),
		]);
		expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
		const refused = replies.find((r) => r.status !== 200);
		expect(await refused?.json()).toMatchObject({ code: "full" });
		expect((await list(id)).guests?.count).toBe(20);
	});
});
