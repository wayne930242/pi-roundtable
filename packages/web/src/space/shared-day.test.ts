// How many entries a day the one a Space is shared with can add to it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import { personOf } from "../testing/shared-space.ts";
import { shelfOf } from "../testing/shelf-host.ts";
import {
	entry,
	OWNER,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import { spacesOf } from "./access.ts";
import type { RecordSaved } from "./api-types.ts";
import { Definitions } from "./definitions.ts";
import { health } from "./example/health.ts";
import { LIMITS } from "./limits.ts";
import { RecordStore } from "./records.ts";
import { wordsOf } from "./words.ts";

const DAY_MS = 86_400_000;

describeDb("the entries of one a Space is shared with", () => {
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	let member = "";
	const kg = () => entry({ kg: 80 }, "kg");
	const add = (space: string, who = "member", body: object = kg()) =>
		host.request(`/${space}/records`, "POST", body, who);
	const statuses = async (asked: Promise<Response>[]) =>
		(await Promise.all(asked)).map(({ status }) => status);
	/** Entries of his that are there already: half of them removed, made at `at` or now. */
	const made = (space: string, count: number, at = new Date(), by = member) =>
		host.sql`INSERT INTO web_space_records
			(team_id, owner_id, space_id, id, kind, at, vals, by_id, by_name, via, gone_at, made_at)
			SELECT ${host.team}, ${OWNER}, ${space}, gen_random_uuid(), 'kg', now() - interval '9 days',
				'{"kg": 80}'::jsonb, ${by}, 'someone', 'page', CASE WHEN n % 2 = 0 THEN now() END,
				${at.toISOString()}::text::timestamptz
			FROM generate_series(1, ${count}::int) n`;
	const shared = async () => {
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [health],
		});
		for (const who of ["member", "guest"]) await shelf.share(space, who);
		return space;
	};
	/** Not in the first or last moments of a day, or the day of the test would change under it. */
	const calm = async () => {
		const left = DAY_MS - (Date.now() % DAY_MS);
		if (left < 5000) await Bun.sleep(left);
	};

	beforeAll(async () => {
		host = await spaceHost();
		shelf = shelfOf(host);
		member = await personOf(host, "member");
	}, 30_000);
	afterAll(async () => host?.stop());

	test("are so many a day and no more, those that were removed among them", async () => {
		await calm();
		const space = await shared();
		expect(LIMITS.sharedDay).toBe(200);
		await made(space, LIMITS.sharedDay - 1);
		const last = kg();
		const first = await host.ok<RecordSaved>(add(space, "member", last));
		expect(await host.refused(add(space))).toMatchObject({
			status: 409,
			code: "enough",
		});
		// The very same entry once more is the one that is there.
		expect(await host.ok<RecordSaved>(add(space, "member", last))).toEqual(
			first,
		);
		// It is his own number, of this Space; and its owner has none.
		await made(space, LIMITS.sharedDay, new Date(), OWNER);
		expect(await statuses([add(space, "guest"), add(space, "owner")])).toEqual([
			200, 200,
		]);
		expect(await statuses([add(await shared())])).toEqual([200]);
	});

	test("are counted one after the other, however many come at once", async () => {
		await calm();
		const space = await shared();
		await made(space, LIMITS.sharedDay - 3);
		const answers = await statuses(Array.from({ length: 8 }, () => add(space)));
		expect(answers.toSorted()).toEqual([
			...Array(3).fill(200),
			...Array(5).fill(409),
		]);
	});

	test("are counted by the day of the host, and by when they came, whatever time he gives them", async () => {
		const ahead = 9 * 3_600_000;
		const midnight = Math.floor((Date.now() + ahead) / DAY_MS) * DAY_MS - ahead;
		/** What he hears where it is Tokyo's day, after so many entries at that time. */
		const after = async (at: number) => {
			const space = await shared();
			await made(space, LIMITS.sharedDay, new Date(at));
			const reach = { own: false, shared: { resting: () => [] } };
			return new RecordStore(
				host.sql,
				{
					...spacesOf(host.team, member, reach),
					check: async () => undefined,
				},
				{ id: member, name: "member", via: "page" },
				new Definitions(() => host.team, silentLogger()),
				{ zone: "Asia/Tokyo", words: wordsOf(undefined) },
			)
				.write(space, {
					do: "add",
					requestId: crypto.randomUUID(),
					kind: "kg",
					at: undefined,
					vals: { kg: 80 },
				})
				.then(
					() => "added",
					(error: { code?: string }) => error.code,
				);
		};
		expect(await after(midnight - 1)).toBe("added");
		expect(await after(midnight)).toBe("enough");
	});
});
