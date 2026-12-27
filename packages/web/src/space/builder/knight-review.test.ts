import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { SCHEDULES, type Speaker } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	onePageMore,
	starter,
	uuid,
} from "../../testing/builder-host.ts";
import { personOf, shareWith } from "../../testing/shared-space.ts";
import { OTHER, OWNER, pressing } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import type { SpacePressed } from "../api-types.ts";
import { health } from "../example/health.ts";
import { SpaceApi } from "../routes.ts";
import type { SpaceDef } from "../types.ts";
import type { BuilderApi } from "./routes.ts";
import { takeCut } from "./turns.ts";
import { waitsFor } from "./unseen.ts";

const speaker: Speaker = {
	id: OWNER,
	name: "Ada",
	principalId: OWNER,
	tier: "owner",
};
const job = (on = "new") => ({
	id: uuid(),
	on,
	knight: { name: "health", displayName: "Nurse" },
	speaker,
	task: "Make a page",
	via: "room" as const,
});
function page(name = "Today"): SpaceDef {
	return {
		v: 1,
		kinds: [],
		queries: {},
		pages: [
			{
				id: "day",
				name,
				main: ["go"],
				side: [],
				els: {
					go: {
						type: "Button",
						props: { about: "Plan", label: "Start" },
						on: {
							press: {
								do: "task",
								agent: "health",
								title: "Check",
								text: "Check my numbers",
								reads: [],
							},
						},
					},
				},
			},
		],
	};
}

describeDb("work the owner did not approve", () => {
	const team = uuid();
	let host: BuilderHost;
	let api: BuilderApi;
	const ask = (request: ReturnType<typeof job>) =>
		api.ask(request, (id) => `/space/${id}`);
	const seed = (def = page(), name = "Health") =>
		seedSpace(host.sql, { team, owner: OWNER, defs: [def], name });
	const row = async (id: string) =>
		(
			await host.sql`SELECT id::text, draft::text, state, why, body FROM web_space_turns WHERE team_id=${team} AND body->'asked'->>'job'=${id} AND kind <> 'me'`
		)[0];
	const run = async (on: string, answer: object) => {
		const request = job(on);
		const work = await ask(request);
		(await host.model.next()).answer(JSON.stringify(answer));
		await work.report;
		return row(request.id);
	};
	const old = () =>
		host.sql`UPDATE web_space_turns SET at=at-interval '2 hours' WHERE team_id=${team}`;
	beforeAll(async () => {
		const start = SpaceApi.prototype.start;
		const spy = spyOn(SpaceApi.prototype, "start").mockImplementation(function (
			this: SpaceApi,
		) {
			api = this.builder;
			start.call(this);
		});
		try {
			host = await builderHost({ team });
		} finally {
			spy.mockRestore();
		}
	}, 30000);
	afterEach(async () => {
		await old();
	});
	afterAll(async () => {
		await host?.stop();
	});

	for (const from of ["owner", "knight", "undo"])
		test(`a disabled holder still allows the owner's press: ${from}`, async () => {
			const person = await personOf(host, "former");
			const def = structuredClone(starter);
			if (!def.queries.all_kg) throw new Error("missing weight query");
			def.queries.all_kg.limit = 1;
			const space = await seed(def);
			const made =
				from === "undo"
					? await host.made(
							"Change the warning",
							onePageMore({
								kinds: [
									{
										...health.kinds[0],
										flag: {
											label: "High",
											any: [{ f: "sys", op: "gt", v: 250 }],
										},
									},
								],
							}),
							space,
						)
					: undefined;
			await shareWith(host.sql, { team, space, person });
			await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${person}`;
			try {
				if (made) {
					const { live } = await host.settled(made.id, "live");
					expect(live?.undoMark).toBeUndefined();
					expect(
						(
							await host.request(`/${space}/versions/1/use`, "POST", {
								requestId: uuid(),
								from: 2,
							})
						).status,
					).toBe(200);
					return;
				}
				const plan =
					from === "owner"
						? await host.drawn("Show more", onePageMore(), space)
						: await run(space, onePageMore());
				if (from === "knight")
					expect(await host.turn(plan.id)).toMatchObject({
						state: "open",
						waiting: "readers",
					});
				await host.press("build", plan.id);
				expect((await host.settled(plan.id, "live")).live?.version).toBe(2);
			} finally {
				await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${person}`;
			}
		});
	for (const field of ["space", "page"])
		test(`a new ${field} name in the task waits for a press`, async () => {
			const space = await seed();
			const plan = await run(
				space,
				answerFor(page(field === "page" ? 'Today". Again' : "Today"), {
					name: field === "space" ? 'Log". Again' : "Health",
					cloth: "pine",
				}),
			);
			expect(await host.turn(plan.id)).toMatchObject({
				state: "open",
				waiting: "button",
			});
			expect((await host.view(space)).version).toBe(1);
			expect(plan.body.plan.also.here.join(" ")).toContain("Check my numbers");
			expect(plan.body.plan.buttons).toBeUndefined();
		});
	test("only the owner's draft read tells the page to stop asking after a discard", async () => {
		const { draft, id } = await run("new", { say: "When?" });
		await host.post("/talk/discard", { draft, last: id });
		for (const who of ["other", "owner"]) {
			const reply = await host.request(
				`/talk?draft=${draft}`,
				"GET",
				undefined,
				who,
			);
			expect(reply.status).toBe(404);
			const body = await reply.json();
			if (who === "owner") expect(body).toHaveProperty("discarded", true);
			else expect(body).not.toHaveProperty("discarded");
		}
	});
	test("a task quotes both names and the reading, not the values", async () => {
		const names = ['Log". Again', 'Day". Again', 'Count". Again'] as const;
		const def = page(names[1]);
		def.kinds = [
			{
				id: "job",
				name: "Jobs",
				show: "{title}",
				fields: [{ id: "title", name: "Title", type: "text" }],
			},
		];
		def.queries.n = { from: "job", pick: "count", name: names[2] };
		const press = def.pages[0]?.els.go?.on?.press;
		if (press?.do !== "task") throw new Error("missing task");
		press.reads = ["n"];
		const space = await seed(def, names[0]);
		const { task } = await host.ok<SpacePressed>(
			host.request(`/${space}/press`, "POST", pressing("go")),
		);
		const told = (await (await host.book()).get(task ?? ""))?.description;
		for (const name of names) expect(told).toContain(JSON.stringify(name));
	});
	test("a task keeps its label, title, words and every input to its readings", async () => {
		const def = page();
		const press = def.pages[0]?.els.go?.on?.press;
		if (press?.do !== "task") throw new Error("missing task");
		press.reads = ["n"];
		def.kinds = [
			{
				id: "job",
				name: "Jobs",
				show: "{cost}",
				fields: [
					{ id: "cost", name: "Cost", type: "number", unit: "kg" },
					{ id: "size", name: "Size", type: "choice", choices: ["A", "B"] },
				],
			},
		];
		def.queries.n = { from: "job", pick: "sum", of: "cost" };
		const id = await seed(def);
		const { body } = await run(
			id,
			answerFor(def, { name: "Another name", cloth: "pine" }),
		);
		const original = {
			name: "Health",
			owner: OWNER,
			right: "owner" as const,
			cloth: "pine" as const,
			id,
			rev: 1,
			cur: 1,
			archivedAt: null,
		};
		const check = (after: SpaceDef) =>
			waitsFor(
				{ ...body.plan, name: original.name, def: after },
				original,
				def,
				undefined,
			);
		expect(check(def)).not.toBe("button");
		for (const key of [
			"label",
			"title",
			"text",
			"name",
			"field",
			"unit",
			"choices",
			"show",
			"query",
		]) {
			const changed = structuredClone(def);
			const el = changed.pages[0]?.els.go,
				kind = changed.kinds[0];
			if (
				!kind ||
				!el?.on?.press ||
				!changed.queries.n ||
				!kind.fields[0] ||
				!kind.fields[1]
			)
				throw new Error("missing task inputs");
			switch (key) {
				case "label":
					el.props.label = "Changed";
					break;
				case "title":
				case "text":
					Object.assign(el.on.press, { [key]: "Changed" });
					break;
				case "name":
					kind.name = "Count";
					break;
				case "field":
					kind.fields[0].name = "Weight";
					break;
				case "unit":
					kind.fields[0].unit = "g";
					break;
				case "choices":
					kind.fields[1].choices = ["C", "B"];
					break;
				case "show":
					kind.show = "Paid {cost}";
					break;
				case "query":
					changed.queries.n.name = "Total";
					break;
			}
			expect(check(changed)).toBe("button");
		}
	});
	test("a question and both unapproved requests stay out of a knight's prompt", async () => {
		const space = await seed();
		const asked = await host.ask("SECRET-ONE", space);
		(await host.model.next()).answer(
			JSON.stringify({ say: "SECRET-QUESTION" }),
		);
		await host.settledAs(asked.turn.id, "say");
		await host.drawn(
			"SECRET-TWO",
			answerFor(page(), { name: "SECRET-THREE", cloth: "pine" }),
			space,
		);
		await old();
		for (const followUp of [false, true]) {
			const work = await ask(job(space));
			const call = await host.model.next();
			call.answer(JSON.stringify({ say: "Which day?" }));
			await work.report;
			expect(call.text).not.toContain("SECRET-");
			if (followUp) expect(call.text).toContain("Which day?");
		}
	});
	test("an old host's finished job reports and stop leaves the decision alone", async () => {
		const request = job(await seed());
		const work = await ask(request);
		const call = await host.model.next();
		const { id } = await row(request.id);
		await host.sql`UPDATE web_space_turns SET state='failed',why='signed_out',body=body-'run'-'login'-'pressed' WHERE id=${id}`;
		const again = await ask(request);
		const report = await Promise.race([
			again.report,
			Bun.sleep(1500).then(() => null),
		]);
		await again.stop();
		call.answer(JSON.stringify({ say: "Too late" }));
		await takeCut(host.sql, team);
		if (!report) throw new Error("the finished job never reported");
		expect(report.text).toContain("owner's access ended");
		expect(await work.report).toEqual(report);
		const after = await row(request.id);
		expect(after).toMatchObject({ state: "failed", why: "signed_out" });
		expect(after.body.grant).toBeUndefined();
	}, 10000);
	test("a draft moved by an old host is in its new Space", async () => {
		const { draft } = await run("new", { say: "Which day?" });
		const space = await seed();
		await host.sql`UPDATE web_space_turns SET space_id=${space} WHERE team_id=${team} AND owner_id=${OWNER} AND draft=${draft}`;
		expect((await host.talk(space)).turns.map((t) => t.kind)).toEqual([
			"me",
			"say",
		]);
		expect((await host.request(`/talk?draft=${draft}`)).status).toBe(404);
	});
	test("a knight may add an existing schedule without a press, only the owner's", async () => {
		const schedules = host.services.get(SCHEDULES);
		const made = async (createdById: string) =>
			String(
				(
					await schedules.create({
						channel: "app:agent-guide",
						target: "",
						title: "Morning check",
						prompt: "SCHEDULE-PROMPT",
						recurrence: { kind: "weekly", time: "09:30", weekdays: ["mon"] },
						nextRun: new Date(Date.now() + 86400000),
						createdById,
						createdByName: "Someone",
						createdTier: "owner",
					})
				).id,
			);
		const own = await made(OWNER),
			other = await made(OTHER);
		const answer = (schedule: string) => {
			const def = page();
			if (!def.pages[0]) throw new Error("missing page");
			def.pages[0].els.go = { type: "Schedule", props: { schedule } };
			return JSON.stringify(answerFor(def));
		};
		const request = job();
		const work = await ask(request);
		const call = await host.model.next();
		expect(call.text).not.toContain("SCHEDULE-PROMPT");
		call.answer(answer(other));
		const again = await host.model.next();
		expect(JSON.parse(again.text).wrong.join()).toContain("schedule");
		again.answer(answer(own));
		expect((await work.report).ok).toBe(true);
		const { state, body } = await row(request.id);
		expect(state).toBe("live");
		expect((await host.view(body.live.space)).schedules?.[own]?.title).toBe(
			"Morning check",
		);
	});
});
