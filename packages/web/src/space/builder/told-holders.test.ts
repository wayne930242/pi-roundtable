import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	type BuilderHost,
	builderHost,
	heldRecords,
	onePageMore,
	seenOf,
	uuid,
} from "../../testing/builder-host.ts";
import { personOf } from "../../testing/shared-space.ts";
import { shelfOf } from "../../testing/shelf-host.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import { health } from "../example/health.ts";
import { LIMITS } from "../limits.ts";
import type { Page, SpaceDef } from "../types.ts";

function large(): SpaceDef {
	const def: SpaceDef = {
		v: 1,
		kinds: [
			{
				id: "log",
				name: "Log",
				show: "{f0}",
				fields: Array.from({ length: LIMITS.fields }, (_, i) => ({
					id: `f${i}`,
					name: `Field ${i}`,
					type: i < 2 ? "text" : "number",
				})),
				flag: { label: "High", any: [{ f: "f3", op: "gt", v: 1 }] },
			},
		],
		queries: {},
		pages: [],
	};
	for (let p = 0; p < LIMITS.pages; p++) {
		const page: Page = {
			id: `p${p}`,
			name: `Page ${p}`,
			main: [],
			side: [],
			els: {},
		};
		def.pages.push(page);
		for (let i = p; i < LIMITS.queries; i += LIMITS.pages) {
			const query = `q${i}`;
			def.queries[query] = {
				from: "log",
				pick: "rows",
				days: 7,
				limit: 100 + i,
				all: [{ f: "f2", op: "gt", v: i }],
			};
			page.els[`c${i}`] = {
				type: "Chart",
				props: {
					title: "Chart",
					form: "line",
					query,
					ranges: [7, 30, 90, 366],
				},
			};
			for (const [key, columns] of Object.entries({
				t: ["f0", "f1", "f4", "f5"],
				u: ["f2", "f3", "f6", "f7"],
			}))
				page.els[key + i] = {
					type: "Table",
					props: { title: "Table", queries: [query], columns },
				};
		}
		page.main = Object.keys(page.els);
	}
	return def;
}

describeDb("holders named before a press", () => {
	let host: BuilderHost;
	let member: string;
	const seed = async () => {
		const def = structuredClone(health);
		def.queries.all_kg!.limit = 1;
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [def],
		});
		await shelfOf(host).share(space, "member");
		return space;
	};
	let ahead = 0;
	const now = Date.now.bind(Date);
	const clock = spyOn(Date, "now").mockImplementation(() => now() + ahead);
	beforeAll(async () => {
		host = await builderHost();
		member = await personOf(host, "member");
	}, 30000);
	afterAll(async () => {
		clock.mockRestore();
		await host?.stop();
	});
	test("a share still counts when sign-in no longer has a role to report", async () => {
		const space = await seed();
		await host.sql`INSERT INTO principals (id,display_name) VALUES ('p_walker','Walker')`;
		await host.sql`INSERT INTO principal_identities (provider,subject,principal_id,source) VALUES ('space','walker','p_walker','cli')`;
		await host.sql`INSERT INTO web_space_shares(team_id,owner_id,space_id,person_id) VALUES (${host.team},${OWNER},${space},'p_walker')`;
		const plan = await host.drawn("Weight", onePageMore(), space);
		expect(plan.seenBy.people).toContain("Walker");
		expect(plan.also.here.join()).toContain("Walker");
	});
	for (const swap of [false, true])
		test(`enabled with a cached refusal before ${swap ? "swap" : "press"}`, async () => {
			const space = await seed();
			ahead += 31_000;
			const disable = (yes: boolean) =>
				host.sql`UPDATE principals SET disabled_at=${yes ? new Date() : null} WHERE id=${member}`;
			try {
				await disable(true);
				const plan = await host.drawn("Weight", onePageMore(), space);
				expect(plan.seenBy.people).toEqual([]);
				const free = swap ? await heldRecords(host.sql) : undefined;
				try {
					if (swap) await host.press("build", plan.id);
					expect(
						(await host.request(`/${space}`, "GET", undefined, "member")).ok,
					).toBe(false);
					await disable(false);
				} finally {
					await free?.();
				}
				if (!swap)
					expect(
						(
							await host.request(`/plans/${plan.id}/build`, "POST", {
								requestId: uuid(),
								...seenOf(plan),
							})
						).status,
					).toBe(409);
				const turn = await host.settled(plan.id, "open", "live");
				expect(turn.state).toBe("open");
				expect(turn.seenBy.people).toEqual(["member"]);
				expect((await host.view(space)).version).toBe(1);
			} finally {
				ahead += 31_000;
				await disable(false);
			}
		});
	test("the largest set of charted queries fits a press even when a share stops", async () => {
		const before = large();
		const live: SpaceDef = {
			...before,
			queries: {},
			pages: [
				{
					id: "p0",
					name: "Page",
					main: ["x"],
					side: [],
					els: { x: { type: "Text", props: { text: "Hello" } } },
				},
			],
		};
		const space = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [before, live],
		});
		const shelf = shelfOf(host);
		await shelf.share(space, "member");
		await shelf.share(space, "guest");
		const mark = (await host.versions(space)).versions.find(
			(v) => v.n === 1,
		)?.mark;
		expect(mark).toBeDefined();
		expect(Buffer.byteLength(mark!)).toBeLessThan(4096);
		await shelf.share(space, "guest", "DELETE");
		const use = (mark: string) =>
			host.request(`/${space}/versions/1/use`, "POST", {
				requestId: uuid(),
				from: 2,
				mark,
			});
		expect((await use(`${mark}x`)).status).toBe(409);
		expect((await use(mark!)).status).toBe(200);
	});
});
