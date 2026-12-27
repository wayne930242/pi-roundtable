import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import {
	AGENTS,
	type Speaker,
	SYSTEM_PRINCIPAL,
	ToolRefusal,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	uuid,
} from "../../testing/builder-host.ts";
import { ofType } from "../../testing/e-host.ts";
import { personOf, shareWith } from "../../testing/shared-space.ts";
import { OTHER, OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import { answerHead } from "../answers.ts";
import type { TalkView } from "../api-types.ts";
import { SpaceApi } from "../routes.ts";
import { sharedView } from "../shared-view.ts";
import type { Press, SpaceDef } from "../types.ts";
import { BUILDER } from "./limits.ts";
import type { BuilderApi } from "./routes.ts";
import { HeldTurn } from "./turns.ts";

const knight = { name: "health", displayName: "Nurse" };
const from = { agent: knight.name, name: knight.displayName };
const speaker: Speaker = {
	id: OWNER,
	name: "Ada",
	principalId: OWNER,
	tier: "owner",
};
const link = (id: string) => `/space/${id}`;
function sheet(
	text = "Hello",
	privateText = "Private",
	press?: Press,
): SpaceDef {
	return {
		v: 1,
		kinds: [],
		queries: {},
		pages: [
			{
				id: "day",
				name: "Today",
				main: ["line", "note"],
				side: press ? ["go"] : [],
				els: {
					line: { type: "Text", props: { text } },
					note: {
						type: "Text",
						props: { text: privateText },
						visible: { $state: "/me/owner", eq: true },
					},
					...(press && {
						go: {
							type: "Button",
							props: { about: "Plan", label: "Ask" },
							on: { press },
						},
					}),
				},
			},
		],
	};
}
const answer = (def = sheet(), more: object = {}) =>
	JSON.stringify(answerFor(def, { cloth: "pine", ...more }));
const job = (on = "new") => ({
	id: uuid(),
	on,
	knight,
	speaker,
	task: "Make a page",
	via: "room" as const,
});

describeDb("a knight asks the Builder", () => {
	const team = uuid();
	let host: BuilderHost;
	let api: BuilderApi;
	const ask = (request: Parameters<BuilderApi["ask"]>[0]) =>
		api.ask(request, link);
	const seed = (def = sheet(), owner = OWNER) =>
		seedSpace(host.sql, { team, owner, defs: [def] });
	const row = async (id: string) => {
		const [found] =
			await host.sql`SELECT id::text, draft::text, space_id::text AS space, state, why, body FROM web_space_turns WHERE team_id=${team} AND body->'asked'->>'job'=${id} AND kind <> 'me'`;
		return found;
	};
	const run = async (on: string, result: string) => {
		const request = job(on);
		const work = await ask(request);
		(await host.model.next()).answer(result);
		const report = await work.report;
		return { report, plan: await row(request.id) };
	};
	const boot = async () => {
		const start = SpaceApi.prototype.start;
		const capture = spyOn(SpaceApi.prototype, "start").mockImplementation(
			function (this: SpaceApi) {
				api = this.builder;
				start.call(this);
			},
		);
		try {
			host = await builderHost({ team });
		} finally {
			capture.mockRestore();
		}
	};
	beforeAll(boot, 30_000);
	afterEach(async () => {
		await host.sql`UPDATE web_space_turns SET at=at-interval '2 hours' WHERE team_id=${team}`;
	});
	afterAll(async () => {
		await host?.stop();
	});

	test("only the owner can discard a stopped draft, once across pages, without reopening it by plan id", async () => {
		const request = job();
		const work = await ask(request);
		await host.model.next();
		const { id, draft } = await row(request.id);
		const discard = (who = "owner") =>
			host.request(
				"/talk/discard",
				"POST",
				{ draft, last: id, state: "stopped" },
				who,
			);
		expect((await discard("other")).status).toBe(404);
		const busy = await discard();
		await host.press("stop", id);
		await work.report;
		expect(busy.status).toBe(409);
		const page = await host.page();
		try {
			const replies = await Promise.all([discard(), discard()]);
			expect(replies.map((r) => r.status)).toEqual([200, 200]);
			expect(await page.take(ofType("spaces"))).toMatchObject({
				talk: [`new:${draft}`],
			});
		} finally {
			page.close();
		}
		expect((await discard()).status).toBe(200);
		expect((await discard("other")).status).toBe(404);
		expect((await host.shelf()).drafts?.some((d) => d.id === draft)).not.toBe(
			true,
		);
		for (const path of [`/talk?draft=${draft}`, `/plans/${id}`])
			expect((await host.request(path)).status).toBe(404);
		expect(
			await (await host.request(`/talk?draft=${draft}`)).json(),
		).toHaveProperty("discarded", true);
		expect(
			(
				await host.request(`/plans/${id}/build`, "POST", {
					requestId: uuid(),
					state: "stopped",
				})
			).status,
		).toBe(404);
		expect(
			(
				await host.request("/talk", "POST", {
					draft,
					text: "Again",
					requestId: uuid(),
				})
			).status,
		).toBe(404);
		await expect(ask(job(`new:${draft}`))).rejects.toThrow(/put away/);
		await expect(
			ask({
				...job(`new:${draft}`),
				speaker: { ...speaker, principalId: OTHER },
			}),
		).rejects.toThrow(/no such Space/);
	});
	test("a failed draft can be put away without changing the failure", async () => {
		const request = job();
		const work = await ask(request);
		(await host.model.next()).fail(new Error("unavailable"));
		const failed = await work.report;
		expect(failed.ok).toBe(false);
		const { draft, id } = await row(request.id);
		await host.post("/talk/discard", { draft, last: id, state: "failed" });
		expect((await host.request(`/talk?draft=${draft}`)).status).toBe(404);
		expect(await (await ask(request)).report).toEqual(failed);
	});
	test("putting away a question or waiting drawing stops a still undelivered job, including on replay", async () => {
		for (const reply of [
			JSON.stringify({ say: "When?" }),
			answer(sheet("Today", "Private", { do: "ask", text: "Check" })),
		]) {
			const request = job();
			const work = await ask(request);
			(await host.model.next()).answer(reply);
			await work.report;
			const { draft, id } = await row(request.id);
			expect(
				(await host.request("/talk/discard", "POST", { draft, last: uuid() }))
					.status,
			).toBe(409);
			const { last } = await host.ok<TalkView>(
				host.request(`/talk?draft=${draft}`),
			);
			await host.post("/talk/discard", {
				draft,
				last: id,
				state: last?.state,
				mark: last?.mark,
			});
			expect(await (await ask(request)).report).toMatchObject({
				ok: false,
				outcome: "stopped",
				text: expect.stringContaining("He stopped it"),
			});
		}
	});
	test("a retry on the same row cannot be discarded by a page that saw the failure or another drawing", async () => {
		const request = job();
		const work = await ask(request);
		(await host.model.next()).fail(new Error("unavailable"));
		await work.report;
		const { id, draft } = await row(request.id);
		await host.press("build", id);
		(await host.model.next()).answer(answer(sheet()));
		const { mark } = await host.settled(id, "open");
		const discard = (seen: object) =>
			host.request("/talk/discard", "POST", { draft, last: id, ...seen });
		for (const stale of [
			{},
			{ state: "failed" },
			{ state: "open", mark: uuid() },
		])
			expect(await host.refusal(discard(stale))).toEqual([409, "changed"]);
		expect(await host.turn(id)).toMatchObject({ state: "open", mark });
		expect((await discard({ state: "open", mark })).status).toBe(200);
	});
	test("a stop stored without its author still tells the knight not to start again", async () => {
		const request = job();
		const work = await ask(request);
		await host.model.next();
		await work.stop();
		const report = await (await ask(request)).report;
		expect(report).not.toHaveProperty("outcome");
		expect(report.text).toContain("Do not start it again unless he asks.");
	});
	test("an unknown draft is not the owner's new talk", async () => {
		const draft = uuid();
		expect((await host.request(`/talk?draft=${draft}`)).status).toBe(404);
		expect(
			(
				await host.request("/talk", "POST", {
					requestId: uuid(),
					text: "Hi",
					draft,
				})
			).status,
		).toBe(404);
		expect(
			(await host.request(`/talk?draft=${draft}&space=${uuid()}`)).status,
		).toBe(400);
	});
	test("the knight's question and answer move together, leaving the owner's drawing alone", async () => {
		const mine = await host.drawn("My own", JSON.parse(answer(sheet("Mine"))));
		const page = await host.page();
		const request = job();
		const work = await ask(request);
		const first = await host.model.next();
		expect(JSON.parse(first.text)).toMatchObject({
			asked_by: "knight",
			talk: [],
			space: null,
		});
		expect(first.text).not.toContain("Mine");
		const { draft, body } = await row(request.id);
		expect(body.grant).toBeDefined();
		expect(body.login).toBeUndefined();
		expect((await host.shelf()).drafts).toContainEqual({
			id: draft,
			from,
			state: "thinking",
			topic: request.task,
		});
		expect(
			(await host.request(`/talk?draft=${draft}`, "GET", undefined, "other"))
				.status,
		).toBe(404);
		const on = `new:${draft}`;
		expect(await page.take(ofType("spaces"))).toEqual({
			type: "spaces",
			ids: [],
			talk: [on],
		});
		page.close();
		await expect(ask(job(on))).rejects.toThrow(/at work/);
		first.answer(JSON.stringify({ say: "Which day?" }));
		const question = await work.report;
		expect(question.ok).toBe(true);
		expect(question.text).toContain(on);
		expect((await host.shelf()).drafts).toContainEqual({
			id: draft,
			from,
			state: "say",
			question: "Which day?",
			topic: request.task,
		});
		expect((await row(request.id)).body.grant).toBeUndefined();
		const next = { ...job(on), task: "Today" };
		const [a, b] = await Promise.all([ask(next), ask(next)]);
		const second = await host.model.next();
		expect(
			(await host.shelf()).drafts?.find((one) => one.id === draft),
		).toMatchObject({ topic: request.task, state: "thinking" });
		expect(JSON.parse(second.text).talk).toEqual([
			{ who: "knight", said: request.task },
			{ who: "you", said: "Which day?" },
		]);
		second.answer(answer());
		const report = await a.report;
		expect(await b.report).toEqual(report);
		expect(await (await ask(next)).report).toEqual(report);
		const live = await row(next.id);
		expect(live.state).toBe("live");
		expect(report.text).toContain(link(live.space));
		expect(live.body.grant).toBeUndefined();
		expect(live.body.login).toBeUndefined();
		expect((await host.talk(live.space)).turns[0]).toMatchObject({
			kind: "me",
			from,
		});
		expect((await host.versions(live.space)).versions).toMatchObject([
			{ from },
		]);
		expect((await host.shelf()).spaces[0]).toMatchObject({ from });
		expect((await host.talk()).turns.at(-1)).toMatchObject({
			id: mine.id,
			state: "open",
		});
		expect((await host.request(`/talk?draft=${draft}`)).status).toBe(404);
		await expect(ask(job(on))).rejects.toThrow(/no such Space/);
	});
	test("only a speaking owner outside an inbox handoff can start; unknown and others' Spaces sound alike", async () => {
		for (const bad of [
			{ ...speaker, principalId: SYSTEM_PRINCIPAL },
			{ ...speaker, tier: "member" as const },
			{ ...speaker, principalId: "guest:1" },
		])
			await expect(ask({ ...job(), speaker: bad })).rejects.toThrow(
				ToolRefusal,
			);
		await expect(ask({ ...job(), provenance: "handoff" })).rejects.toThrow(
			ToolRefusal,
		);
		await expect(ask({ ...job(), on: "" })).rejects.toThrow(/Say which/);
		await expect(ask({ ...job(), task: "x".repeat(2001) })).rejects.toThrow(
			/2,000/,
		);
		for (const on of [uuid(), await seed(sheet(), OTHER)])
			await expect(ask(job(on))).rejects.toThrow(/no such Space/);
		const request = {
			...job(),
			via: "task" as const,
			provenance: "handoff" as const,
		};
		const task = await ask(request);
		await host.model.next();
		await task.stop();
		expect((await row(request.id)).state).toBe("stopped");
	});
	test("a reader, a disabled holder, and a guest keep their old page until a real press", async () => {
		const reader = await personOf(host, "member");
		const disabled = await personOf(host, "former");
		const guest = `guest:${uuid()}`;
		await host.sql`INSERT INTO web_space_guests (team_id,id,address,canonical,invited_by,sub,bound_at) VALUES (${team},${guest},'secret@example.org','secret@example.org',${OWNER},'x',now())`;
		await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${disabled}`;
		try {
			for (const person of [reader, disabled, guest]) {
				const space = await seed();
				await shareWith(host.sql, { team, space, person });
				for (const result of [
					answer(sheet("Secret")),
					answer(sheet("Hello", "Changed"), { name: "Secret" }),
					answer(sheet("Hello", "Changed"), { cloth: "ink" }),
				]) {
					const { report, plan } = await run(space, result);
					expect(plan.state).toBe("open");
					expect(report.text).toContain("Not live");
					expect(report.text).not.toMatch(/Secret|secret@example|member/);
					expect(await host.view(space)).toMatchObject({
						version: 1,
						name: "Health",
						cloth: "pine",
					});
				}
				expect(
					(await host.shelf()).spaces.find((s) => s.id === space),
				).toMatchObject({ waiting: true });
			}
		} finally {
			await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${disabled}`;
		}
	}, 15000);
	test("a hidden edit can build with a reader; new messages and tasks wait, even without one", async () => {
		const space = await seed();
		await shareWith(host.sql, { team, space, person: OTHER });
		expect((await run(space, answer(sheet("Hello", "New")))).plan.state).toBe(
			"live",
		);
		for (const press of [
			{ do: "ask", text: "Do it" },
			{ do: "task", agent: "health", title: "Check", text: "Do it", reads: [] },
		] as const) {
			const def = sheet("Hello", "Private", {
				...press,
				...(press.do === "task" && { reads: [] }),
			} as Press);
			const { plan, report } = await run("new", answer(def));
			expect(plan.state).toBe("open");
			expect(
				(await host.shelf()).drafts?.find((one) => one.id === plan.draft)
					?.title,
			).toBe("Health");
			expect(report.text).toContain("button");
			const words =
				press.do === "ask"
					? "Pressing “Ask” asks Guide: Do it"
					: "Pressing “Ask” starts the task “Check” for Nurse: Do it";
			expect(plan.body.plan.also.here).toContain(words);
			expect(report.text).toContain(words);
			expect(report.text).not.toContain("Private");
			expect(await host.turn(plan.id)).toMatchObject({
				may: "build",
				waiting: "button",
			});
			await host.press("build", plan.id);
			const live = await host.settled(plan.id, "live");
			const edited = structuredClone(def);
			const els = edited.pages[0]?.els;
			if (!els?.line || !els.go || !live.live)
				throw new Error("missing live page");
			els.line.props.text = "Another";
			expect((await run(live.live.space, answer(edited))).plan.state).toBe(
				"live",
			);
			els.go.props.label = "Other";
			const renamed = await run(live.live.space, answer(edited));
			expect(renamed.plan.state).toBe("open");
			expect(renamed.report.text).not.toMatch(/Do it|Other|Pressing/);
		}
	});
	test("the report quotes every new or changed press as page text, not instructions", async () => {
		const def = sheet("Hello", "Private", { do: "ask", text: "Old" });
		const space = await seed(def);
		const page = def.pages[0];
		if (!page?.els.go) throw new Error("missing button");
		page.els.go.on = { press: { do: "ask", text: 'Say "Now"' } };
		page.side.push("next");
		page.els.next = {
			type: "Button",
			props: { about: "Plan", label: "Next\nstep" },
			on: { press: { do: "ask", text: "Go" } },
		};
		const { report } = await run(space, answer(def));
		for (const words of [
			'Pressing “Ask” asks Guide: Say "Now"',
			"Pressing “Next\nstep” asks Guide: Go",
		])
			expect(report.text).toContain(JSON.stringify(words));
	});
	test("equal shared definitions can return different headings: a query alias waits", async () => {
		const counts = (name: string) => {
			const def = sheet();
			def.kinds = [
				{
					id: "job",
					name: "Job",
					show: "{title}",
					fields: [{ id: "title", name: "Task", type: "text" }],
				},
			];
			const query = { from: "job", pick: "count" as const, name };
			def.queries = { n: query };
			const page = def.pages[0];
			if (!page) throw new Error("missing page");
			page.els.line = { type: "Numbers", props: { lead: "n", rest: [] } };
			const shown = sharedView(def);
			const told = shown.tell("n", {
				...answerHead(def, query),
				value: 1,
				text: "1",
				at: null,
				when: "",
				rows: [],
			});
			return { def, shared: shown.def, name: told.name };
		};
		const live = counts("Count"),
			next = counts("SECRET");
		expect(live.shared).toEqual(next.shared);
		expect([live.name, next.name]).toEqual(["Count", "SECRET"]);
		const space = await seed(live.def);
		await shareWith(host.sql, { team, space, person: OTHER });
		expect((await run(space, answer(next.def))).plan.state).toBe("open");
		expect((await host.view(space)).version).toBe(1);
	});
	test("a share just before swap pauses the checked version; the owner's press finishes it", async () => {
		const space = await seed();
		const step = HeldTurn.prototype.step;
		const gate = spyOn(HeldTurn.prototype, "step").mockImplementation(
			async function (this: HeldTurn, sql, name) {
				await step.call(this, sql, name);
				if (name === "swap")
					await shareWith(host.sql, { team, space, person: OTHER });
			},
		);
		try {
			const { plan } = await run(space, answer(sheet("Secret")));
			expect(plan).toMatchObject({ state: "open", why: "changed" });
			expect(plan.body.ready).toBeDefined();
			expect((await host.view(space)).version).toBe(1);
			await host.press("build", plan.id);
			expect((await host.settled(plan.id, "live")).steps).toEqual(["swap"]);
		} finally {
			gate.mockRestore();
		}
	});
	test("never borrows the owner's unpressed work, even after an hour", async () => {
		const space = await seed();
		const mine = await host.drawn(
			"My secret",
			JSON.parse(answer(sheet("My secret"), { will: "My secret" })),
			space,
		);
		await expect(ask(job(space))).rejects.toThrow(link(space));
		await host.sql`UPDATE web_space_turns SET at=at-interval '61 minutes' WHERE space_id=${space}`;
		const work = await ask(job(space));
		const model = await host.model.next();
		expect(JSON.parse(model.text).drawn).toBeUndefined();
		expect(model.text).not.toContain("My secret");
		model.answer(
			answer(sheet("Hello", "Private", { do: "ask", text: "Check" })),
		);
		await work.report;
		expect(await host.turn(mine.id)).toMatchObject({ state: "open" });
		expect((await run(space, answer(sheet("Different")))).plan.state).toBe(
			"live",
		);
		expect(await host.turn(mine.id)).toMatchObject({ state: "replaced" });
	});
	test("revoking the role, disabling the principal or archiving the knight ends a run without a swap", async () => {
		const { sql } = host;
		const agents = host.services.get(AGENTS).team;
		for (const reason of ["role", "disabled", "archived"]) {
			const request = job(await seed());
			const work = await ask(request);
			const model = await host.model.next();
			if (reason === "role")
				await sql`DELETE FROM principal_roles WHERE principal_id=${OWNER} AND role='owner'`;
			else if (reason === "disabled")
				await sql`UPDATE principals SET disabled_at=now() WHERE id=${OWNER}`;
			else await agents.archive(undefined, "health");
			try {
				model.answer(answer(sheet("Secret")));
				expect((await work.report).ok).toBe(false);
				expect(await row(request.id)).toMatchObject({
					state: "failed",
					why: reason === "archived" ? "knight_off" : "signed_out",
				});
			} finally {
				if (reason === "role")
					await sql`INSERT INTO principal_roles(principal_id,role,source) VALUES (${OWNER},'owner','config')`;
				else if (reason === "disabled")
					await sql`UPDATE principals SET disabled_at=NULL WHERE id=${OWNER}`;
				else await agents.restore("health");
			}
			expect((await host.view(request.on)).version).toBe(1);
		}
	});
	test("the role is checked again inside the swap, after the version is written", async () => {
		const { sql } = host;
		const space = await seed();
		const reach = HeldTurn.prototype.reach;
		const gate = spyOn(HeldTurn.prototype, "reach").mockImplementation(
			async function (this: HeldTurn, ...args: Parameters<HeldTurn["reach"]>) {
				await reach.apply(this, args);
				if (args[1] === "live")
					await sql`UPDATE principals SET disabled_at=now() WHERE id=${OWNER}`;
			},
		);
		try {
			const { plan } = await run(space, answer(sheet("Late change")));
			expect(plan).toMatchObject({ state: "failed", why: "signed_out" });
		} finally {
			gate.mockRestore();
			await sql`UPDATE principals SET disabled_at=NULL WHERE id=${OWNER}`;
		}
		expect((await host.versions(space)).versions).toHaveLength(1);
	});
	test("the page can stop a knight thinking and answer on that draft", async () => {
		const request = job();
		const work = await ask(request);
		await host.model.next();
		const { id, draft } = await row(request.id);
		expect(await host.turn(id)).toMatchObject({ may: "stop" });
		await host.press("stop", id);
		expect((await work.report).text).toContain("He stopped it");
		const view = await host.ok<TalkView>(host.request(`/talk?draft=${draft}`));
		await host.post("/talk", {
			requestId: uuid(),
			text: "My turn",
			draft,
			saw: view.last,
		});
		const model = await host.model.next();
		expect(JSON.parse(model.text).asked_by).toBeUndefined();
		model.answer(JSON.stringify({ say: "What day?" }));
		await host.sql`UPDATE web_space_turns SET at=at-interval '8 days' WHERE draft=${draft}`;
		expect(
			(await host.shelf()).drafts?.some((one) => one.id === draft),
		).not.toBe(true);
	});
	test("a drawing made on the owner's retry stays his, not the dispatcher's", async () => {
		const space = await seed();
		const request = job(space);
		const work = await ask(request);
		await host.model.next();
		const { id } = await row(request.id);
		await work.stop();
		await host.press("build", id);
		const call = await host.model.next();
		const { body } = await row(request.id);
		expect(body.login).toBeDefined();
		expect(body.grant).toBeUndefined();
		call.answer(answer(sheet("Not approved")));
		await host.settled(id, "open");
		await expect(ask(job(space))).rejects.toThrow(link(space));
	});
	test("the coordinator can dispatch, but not to an archived or busy Space", async () => {
		const space = await seed();
		const request = {
			...job(space),
			knight: { name: "guide", displayName: "Guide" },
		};
		const work = await ask(request);
		await host.model.next();
		await expect(ask(job(space))).rejects.toThrow(/at work/);
		expect(
			await host.refusal(
				host.request("/talk", "POST", {
					space,
					requestId: uuid(),
					text: "Wait",
				}),
			),
		).toEqual([409, "busy"]);
		await work.stop();
		await host.sql`UPDATE web_spaces SET archived_at=now() WHERE id=${space}`;
		await expect(ask(job(space))).rejects.toThrow(/archived/);
	});
	test("the hourly allowance is separate, and the last five shelf spaces belong to the owner", async () => {
		const before = BUILDER.knightHourly;
		try {
			BUILDER.knightHourly = 1;
			const { plan } = await run("new", JSON.stringify({ say: "Which day?" }));
			await host.post("/talk/discard", { draft: plan.draft, last: plan.id });
			await expect(ask(job())).rejects.toThrow(/hour/);
			const space = await seed();
			await host.drawn("Owner", JSON.parse(answer(sheet("Okay"))), space);
		} finally {
			BUILDER.knightHourly = before;
		}
		const n = (await host.shelf()).spaces.length;
		for (let i = n; i < 25; i++) await seed();
		await expect(ask(job())).rejects.toThrow(/25/);
	});
	test("room work reattaches once after a restart, task work stops", async () => {
		const room = job(await seed());
		const task = { ...job(await seed()), via: "task" as const };
		await ask(room);
		await ask(task);
		await host.model.next();
		await host.model.next();
		await host.stop();
		await boot();
		const again = await ask(room);
		(await host.model.next()).answer(answer(sheet("Different")));
		expect((await again.report).ok).toBe(true);
		expect((await row(task.id)).state).toBe("stopped");
		expect(host.model.calls).toHaveLength(1);
	}, 30000);
});
