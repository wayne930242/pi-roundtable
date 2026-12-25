import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	type BuilderHost,
	builderHost,
	onePageMore,
	seenOf,
	uuid,
} from "../../testing/builder-host.ts";
import { shelfOf } from "../../testing/shelf-host.ts";
import { OWNER, watch } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import type { PlanTurn } from "../api-types.ts";
import { health } from "../example/health.ts";
import type { GuestInvited } from "../share-types.ts";

describeDb("guests named before a press", () => {
	let host: BuilderHost;
	beforeAll(async () => {
		host = await builderHost({
			spaces: {
				sources: [watch],
				guests: {
					hostname: "shared.example.test",
					ownerName: "Host",
					owners: ["owner@gmail.com"],
					clientId: "test-client",
					clientSecret: "test-secret",
					listener: "guests",
				},
			},
		});
	}, 30_000);
	afterAll(async () => host?.stop());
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
	const invite = async (space: string, address: string) => {
		const { person } = await host.post<GuestInvited>(`/${space}/guests`, {
			requestId: uuid(),
			address,
		});
		return person.id;
	};
	const press = (plan: PlanTurn) =>
		host.request(`/plans/${plan.id}/build`, "POST", {
			requestId: uuid(),
			...seenOf(plan),
		});

	test("the notice counts waiting and lapsed grants, but not an ended guest even if the grant remains", async () => {
		const space = await seed();
		const active = await invite(space, "reader@example.test");
		await invite(space, "Tea.Time+Book@gmail.com");
		const lapsed = await invite(space, "past@example.test");
		const ended = await invite(space, "ended@example.test");
		await host.sql`UPDATE web_space_guests SET name='Lee', sub='reader', bound_at=now() WHERE id=${active}`;
		await host.sql`UPDATE web_space_guests SET lapses_at=now() WHERE id=${lapsed}`;
		await host.sql`UPDATE web_space_guests SET ended_at=now() WHERE id=${ended}`;
		const plan = await host.drawn("Weight", onePageMore(), space);
		const names = [
			"Lee (reader@example.test)",
			"Tea.Time+Book@gmail.com",
			"member",
			"past@example.test",
		];
		expect(plan.seenBy.people.toSorted()).toEqual(names);
		for (const name of names) expect(plan.also.here.join()).toContain(name);
		expect(plan.also.here.join()).not.toContain("ended@example.test");
	});

	test("inviting and ending refresh the open drawing for its owner alone before a press", async () => {
		const space = await seed();
		const plan = await host.drawn("Weight", onePageMore(), space);
		const owner = await host.page();
		const member = await host.page("member");
		const update = async () => {
			const next = (page: typeof owner) =>
				page.take(
					(frame) => frame.type === "spaces" && frame.ids.includes(space),
				);
			const frame = await next(owner);
			expect(await next(member)).toEqual({ type: "spaces", ids: [space] });
			return frame;
		};
		const address = "waiting@example.test";
		const id = await invite(space, address);
		const invited = await update();
		expect((await host.settled(plan.id, "open")).also.here.join()).toContain(
			address,
		);
		await host.ok(
			host.request(`/guests/${id}`, "DELETE", { requestId: uuid() }),
		);
		const ended = await update();
		expect(
			(await host.settled(plan.id, "open")).also.here.join(),
		).not.toContain(address);
		for (const frame of [invited, ended])
			expect(frame).toMatchObject({ ids: [space], talk: [space] });
	});

	test("a new guest share invalidates a press; ending it needs no further confirmation", async () => {
		const space = await seed();
		const plan = await host.drawn("Weight", onePageMore(), space);
		const id = await invite(space, "new@example.test");
		expect(await host.refusal(press(plan))).toEqual([409, "changed"]);
		expect((await host.view(space)).version).toBe(1);
		const told = await host.settled(plan.id, "open");
		expect(told.seenBy.people).toContain("new@example.test");
		await host.ok(
			host.request(`/guests/${id}`, "DELETE", { requestId: uuid() }),
		);
		expect((await press(told)).status).toBe(200);
		await host.settled(plan.id, "live");
	});
});
