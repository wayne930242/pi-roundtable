import { afterAll, beforeAll, expect, test } from "bun:test";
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
import type { PlanTurn, VersionUsed } from "../api-types.ts";
import { health } from "../example/health.ts";
import { SWEEP } from "../limits.ts";

describeDb("what the owner was told at the press", () => {
	let host: BuilderHost;
	let shelf: ReturnType<typeof shelfOf>;
	let member: string;
	const interval = SWEEP.ms;
	const seeded = () => {
		const def = structuredClone(health);
		def.queries.all_kg!.limit = 1;
		return seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [def] });
	};
	const press = (plan: PlanTurn) =>
		host.request(`/plans/${plan.id}/build`, "POST", {
			requestId: uuid(),
			...seenOf(plan),
		});
	const changed = async (response: Response) => {
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ code: "changed" });
	};
	const disabled = (yes: boolean) =>
		host.sql`UPDATE principals SET disabled_at=${yes ? new Date() : null} WHERE id=${member}`;
	beforeAll(async () => {
		SWEEP.ms = 75;
		host = await builderHost();
		shelf = shelfOf(host);
		member = await personOf(host, "member");
	}, 30_000);
	afterAll(async () => {
		SWEEP.ms = interval;
		await host?.stop();
	});

	test("a second connection shares while the drawing's press waits on the Space", async () => {
		const space = await seeded();
		const plan = await host.drawn("Weight", onePageMore(), space);
		const response = await shelf.meanwhile(
			space,
			() => press(plan),
			(tx) =>
				tx`INSERT INTO web_space_shares (team_id,owner_id,space_id,person_id) VALUES (${host.team},${OWNER},${space},${member})`,
		);
		await changed(response);
		expect((await host.view(space)).version).toBe(1);
		const now = await host.settled(plan.id, "open");
		expect(now.also.here[0]).toContain("member");
		expect(now.mark).not.toBe(plan.mark);
		expect(now.mark).not.toContain("member");
		expect((await press(now)).status).toBe(200);
		await host.settled(plan.id, "live");
	});

	test("a stopped build cannot restart on a drawing that omitted a newly enabled reader", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		const plan = await host.drawn("Weight", onePageMore(), space);
		const free = await heldRecords(host.sql);
		try {
			await host.press("build", plan.id);
			await host.press("stop", plan.id);
		} finally {
			await free();
		}
		await disabled(true);
		const stopped = await host
			.settled(plan.id, "stopped")
			.finally(() => disabled(false));
		expect(stopped.seenBy.people).toEqual([]);
		await changed(await press(stopped));
		const ready = await host.settled(plan.id, "stopped");
		expect(ready.seenBy.people).toEqual(["member"]);
		await disabled(true);
		try {
			expect((await press(ready)).status).toBe(200);
			await host.settled(plan.id, "live");
		} finally {
			await disabled(false);
		}
	});

	test("a wider reading with the same readers needs a fresh press", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		const plan = await host.drawn(
			"Weight",
			onePageMore({
				queries: { kg_all: { from: "kg", pick: "rows", limit: 20 } },
			}),
			space,
		);
		expect(plan.also.here.slice(0, plan.also.disclosures).join()).toContain(
			"more records",
		);
		// The swap must derive this from what would go live, not a saved sentence.
		await host.sql`UPDATE web_space_turns SET body=jsonb_set(body, '{plan,def,queries,kg_all,limit}', '100') WHERE id=${plan.id}`;
		await changed(await press(plan));
		const now = await host.settled(plan.id, "open");
		// The wording is unchanged, but the number behind it grew.
		expect(now.mark).not.toBe(plan.mark);
		expect(now.also.here.slice(0, now.also.disclosures).join()).toContain(
			"more records",
		);
		await host.sql`UPDATE web_space_turns SET body=jsonb_set(body, '{plan,def,queries,kg_all,limit}', '1') WHERE id=${plan.id}`;
		expect((await press(now)).status).toBe(200);
		await host.settled(plan.id, "live");
	});

	test("stopping one of two shares takes nothing more to press", async () => {
		const space = await seeded();
		await shelf.share(space, "member");
		await shelf.share(space, "guest");
		const plan = await host.drawn("Weight", onePageMore(), space);
		await shelf.share(space, "member", "DELETE");
		expect((await press(plan)).status).toBe(200);
		await host.settled(plan.id, "live");
	});

	test("undo, return and undoing a return compare the readers and the disclosed version", async () => {
		const space = await seeded();
		const made = await host.made(
			"Change the warning",
			onePageMore({
				kinds: [
					{
						...health.kinds[0],
						flag: { label: "High", any: [{ f: "sys", op: "gt", v: 250 }] },
					},
				],
			}),
			space,
		);
		const use = (n: number, from: number, mark?: string) =>
			host.request(`/${space}/versions/${n}/use`, "POST", {
				requestId: uuid(),
				from,
				mark,
			});
		const earlier = async () =>
			(await host.versions(space)).versions.find((v) => v.n === 1)!;
		const sheet = await earlier();
		await shelf.share(space, "member");
		await changed(await use(1, 2, made.live?.undoMark));
		await changed(await use(1, 2, sheet.mark));
		const warning = await earlier();
		expect(warning.disclosure?.join()).toContain("member");
		const undo = await host.settled(made.id, "live");
		const answer = await host.ok<VersionUsed>(use(1, 2, undo.live?.undoMark));
		expect(answer.undoDisclosure?.join()).toContain("member");
		await changed(await use(2, 1, warning.mark));
		await shelf.share(space, "guest");
		await changed(await use(2, 1, answer.undoMark));
		expect((await host.view(space)).version).toBe(1);
		await shelf.share(space, "guest", "DELETE");
		expect((await use(2, 1, answer.undoMark)).status).toBe(200);
		expect((await use(1, 2, warning.mark)).status).toBe(200);
	});

	test("sharing, changes of sign-in and a return reach the owner's open talk", async () => {
		const space = await seeded();
		await host.made("Weight", onePageMore(), space);
		const page = await host.page();
		const heard = async () => {
			const frame = await page.take(
				(frame) => frame.type === "spaces" && !!frame.talk?.includes(space),
			);
			expect(frame).toMatchObject({ talk: [space] });
		};
		await shelf.share(space, "member");
		// The share and the first sweep both notify. Wait for both so that
		// neither can pass for the sweep that sees the disabled account.
		await heard();
		await heard();
		await disabled(true);
		try {
			await heard();
		} finally {
			await disabled(false);
		}
		await heard();
		await host.use(space, 1, 2);
		await heard();
		await shelf.share(space, "member", "DELETE");
		await heard();
	});
});
