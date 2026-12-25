// While an owner is disabled, what he shares rests: nobody reaches it, and it counts again after.
import {
	afterAll,
	afterEach,
	beforeAll,
	expect,
	type Mock,
	spyOn,
	test,
} from "bun:test";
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
import { SWEEP } from "./limits.ts";

describeDb("an owner who is disabled", () => {
	const real = { ...SWEEP };
	let host: SpaceHost;
	let shelf: ReturnType<typeof shelfOf>;
	let ahead = 0;
	let clock: Mock<typeof Date.now>;
	const disabled = async (is: boolean) => {
		await host.sql`UPDATE principals SET disabled_at = ${is ? new Date() : null} WHERE id = ${OWNER}`;
		// The identity service reads a person again after 30 seconds.
		ahead += 31_000;
	};
	const seeded = (owner = OWNER) =>
		seedSpace(host.sql, { team: host.team, owner, defs: [health] });
	/** What the member gets of everything he reaches with a share. */
	const reached = async (space: string, who = "member") => {
		const answers: [string, number, string][] = [];
		for (const [method, path, body] of [
			["GET", `/${space}`],
			["GET", `/${space}/data`],
			["GET", ""],
			["POST", `/${space}/records`, entry({ kg: 80 }, "kg")],
		] as const) {
			const answer = await host.request(path, method, body, who);
			answers.push([path, answer.status, await answer.text()]);
		}
		return answers;
	};
	const codes = async (space: string) =>
		(await reached(space)).map(([, status]) => status);

	beforeAll(async () => {
		SWEEP.ms = 50;
		const now = Date.now.bind(Date);
		clock = spyOn(Date, "now").mockImplementation(() => now() + ahead);
		host = await spaceHost();
		shelf = shelfOf(host);
		await personOf(host, "guest");
	}, 30_000);
	afterEach(() => disabled(false));
	afterAll(async () => {
		Object.assign(SWEEP, real);
		await host?.stop();
		clock.mockRestore();
	});

	test("shares nothing until he is enabled again, and the shares are kept", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		expect(await codes(space)).toEqual([200, 200, 200, 200]);
		expect((await host.config("member"))?.spaces).toBe(true);
		await disabled(true);
		// As one who never had a share.
		expect(await reached(space)).toEqual(await reached(space, "guest"));
		expect(await codes(space)).toEqual([404, 404, 404, 404]);
		expect((await host.config("member"))?.spaces).toBeUndefined();
		const [kept] =
			await host.sql`SELECT count(*)::int AS n FROM web_space_shares WHERE space_id = ${space}`;
		expect(kept.n).toBe(1);
		await disabled(false);
		expect(await codes(space)).toEqual([200, 200, 200, 200]);
	});

	test("keeps nobody from what another owner shares", async () => {
		const [his, theirs] = [await seeded(), await seeded(OTHER)];
		await shelf.share(his, "member");
		const member = await personOf(host, "member");
		await host.sql`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
			VALUES (${host.team}, ${OTHER}, ${theirs}, ${member})`;
		await disabled(true);
		expect(await codes(theirs)).toEqual([200, 200, 200, 200]);
		const { spaces } = await host.shelf("", "member");
		expect(spaces.map(({ id }) => id)).toEqual([theirs]);
	});

	test("an open page hears that it is over, and that it is there again", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		const page = await host.page("member");
		// What is told of the share itself comes first.
		while (await page.sees(ofType("spaces"), 200))
			await page.take(ofType("spaces"));
		for (const is of [true, false]) {
			await disabled(is);
			const told = async (): Promise<unknown> => {
				const frame = await page.take(ofType("spaces"));
				return frame.ids.includes(space) ? frame : told();
			};
			expect(await told()).toBeDefined();
			expect(await shelf.reads(space, "member")).toBe(is ? 404 : 200);
		}
	});
});
