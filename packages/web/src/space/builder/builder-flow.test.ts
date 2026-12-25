import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { AGENTS, SCHEDULES } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	answerFor,
	type BuilderHost,
	builderHost,
	onePageMore,
	seenOf,
	starter,
	uuid,
} from "../../testing/builder-host.ts";
import { ofType } from "../../testing/e-host.ts";
import { entry, OTHER, OWNER } from "../../testing/space-host.ts";
import {
	sampleRecords,
	seedRecords,
	seedSpace,
} from "../../testing/space-seed.ts";
import type { PlanTurn } from "../api-types.ts";
import { health } from "../example/health.ts";
import type { SpaceDef } from "../types.ts";

describeDb("a Space through its Builder", () => {
	let host: BuilderHost;
	const seeded = (defs: SpaceDef[] = [health], more = {}) =>
		seedSpace(host.sql, { team: host.team, owner: OWNER, defs, ...more });

	beforeAll(async () => {
		host = await builderHost();
	}, 30_000);
	afterAll(async () => host?.stop());
	// The hour's requests of one test are not the next one's.
	afterEach(async () => {
		await host.sql`UPDATE web_space_turns SET at = at - interval '2 hours'`;
	});

	test("one sentence, one drawing, one press: a new Space is live", async () => {
		const page = await host.page();
		const asked = await host.ask("Log my blood pressure and weight");
		expect(asked.me).toMatchObject({
			kind: "me",
			text: "Log my blood pressure and weight",
		});
		expect(asked.turn).toMatchObject({
			kind: "plan",
			state: "thinking",
			drops: [],
			also: { pages: [], added: [], kinds: [], here: [] },
			seenBy: { people: [], entry: false },
			steps: [],
			step: null,
			why: null,
		});
		expect(asked.turn).not.toHaveProperty("may");
		expect(asked.turn).not.toHaveProperty("drawing");
		expect(await page.take(ofType("spaces"))).toEqual({
			type: "spaces",
			ids: [],
			talk: ["new"],
		});
		expect(await host.talk()).toMatchObject({
			space: null,
			busy: true,
			earlier: false,
			turns: [{ kind: "me" }, { id: asked.turn.id }],
		});
		const call = await host.model.next();
		expect(call.thinking).toBe("medium");
		expect((await host.shelf()).spaces).toEqual([]);
		call.answer(`\`\`\`json\n${JSON.stringify(answerFor())}\n\`\`\``);

		const open = await host.settled(asked.turn.id, "open");
		expect(open).toMatchObject({
			may: "build",
			will: "You will have a page for today and one for each record.",
			drawing: { space: "Health", page: starter.pages[0]?.name },
			seenBy: { people: [], entry: true },
		});
		expect(open.drawing?.svg).toStartWith("<svg ");
		// Nothing is there before he says so.
		expect((await host.shelf()).spaces).toEqual([]);

		const pressed = await host.press("build", open.id);
		expect(["building", "live"]).toContain(pressed.state);
		const live = await host.settled(open.id, "live");
		expect(live).toMatchObject({
			steps: ["join", "swap"],
			live: { version: 1, before: null, page: "today" },
			did: "Made with its first pages",
		});
		expect(live).not.toHaveProperty("may");
		const { spaces } = await host.shelf();
		expect(spaces).toMatchObject([
			{ id: live.live?.space, name: "Health", cloth: "wine" },
		]);
		const id = live.live?.space ?? "";
		expect(await host.view(id)).toMatchObject({ version: 1, def: starter });
		await host.add(id, entry({ sys: 121, dia: 78 }));

		// The talk went with it, and the next new Space begins with none.
		expect(await host.talk()).toMatchObject({ turns: [], busy: false });
		expect((await host.talk(id)).turns).toMatchObject([
			{ kind: "me" },
			{ kind: "plan", state: "live" },
		]);
		expect(await host.versions(id)).toMatchObject({
			version: 1,
			versions: [{ n: 1, say: "Made with its first pages" }],
		});
	});

	test("a change keeps the other pages and the records, and can be taken back and made again", async () => {
		const space = await seeded();
		await host.add(space, entry({ sys: 121, dia: 78 }));
		const plan = await host.made("A page for weight", onePageMore(), space);
		expect(plan).toMatchObject({
			drops: [],
			live: {
				space,
				version: 2,
				before: 1,
				page: "weight",
				fresh: ["kg_table"],
			},
		});
		const view = await host.view(space);
		expect(view.version).toBe(2);
		expect(view.def.pages.map(({ id }) => id)).toEqual([
			"today",
			"trend",
			"bp",
			"log",
			"weight",
		]);
		expect(view.def.pages.slice(0, 4)).toEqual(health.pages);
		expect(view.name).toBe("Health");

		const back = { requestId: uuid(), from: 2 };
		const path = `/${space}/versions/1/use`;
		const used = await host.post(path, back);
		expect(used).toMatchObject({ version: 1, before: 2 });
		expect(await host.post(path, back)).toEqual(used);
		expect((await host.view(space)).def).toEqual(health);
		expect(
			(await host.data(space, "?q=bp_count")).answers.bp_count?.value,
		).toBe(1);
		// The page still showed version 2.
		expect(
			await host.refusal(
				host.request(path, "POST", { requestId: uuid(), from: 2 }),
			),
		).toEqual([409, "changed"]);
		expect(
			await host.refusal(
				host.request(`/${space}/versions/2/use`, "POST", back),
			),
		).toEqual([409, "reused"]);
		await host.use(space, 2, 1);
		expect((await host.view(space)).version).toBe(2);

		// A new version is put behind all of them, whichever one is live.
		await host.use(space, 1, 2);
		const third = await host.made(
			"Weight again",
			onePageMore({ did: "Again" }),
			space,
		);
		expect(third.live).toMatchObject({ version: 3, before: 1 });
		expect((await host.versions(space)).versions.map(({ n }) => n)).toEqual([
			3, 2, 1,
		]);
		const [first] =
			await host.sql`SELECT def FROM web_space_versions WHERE space_id = ${space} AND n = 1`;
		expect(first.def).toEqual(health);
	});

	test("undo and the versions sheet compare with the live version for current readers only", async () => {
		const space = await seeded();
		const share = () =>
			host.sql`INSERT INTO web_space_shares (team_id,owner_id,space_id,person_id) VALUES (${host.team},${OWNER},${space},${OTHER})`;
		await share();
		const plan = await host.made(
			"A page for weight and another mark",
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
		const name = plan.seenBy.people[0]!;
		expect(name).toBeTruthy();
		const earlier = async () =>
			(await host.versions(space)).versions.find((v) => v.n === 1);
		const warning = expect.arrayContaining([
			expect.stringContaining(health.kinds[0]!.name),
		]);
		expect(plan.live).toMatchObject({ undoDisclosure: warning });
		expect(await earlier()).toMatchObject({ disclosure: warning });
		expect(JSON.stringify(await earlier())).toContain(name);
		await host.sql`DELETE FROM web_space_shares WHERE team_id=${host.team} AND space_id=${space}`;
		expect(await earlier()).not.toHaveProperty("disclosure");
		expect(((await host.turn(plan.id)) as PlanTurn).live).not.toHaveProperty(
			"undoDisclosure",
		);
		await share();
		await host.post(`/${space}/versions/1/use`, {
			from: 2,
			requestId: uuid(),
			mark: (await earlier())?.mark,
		});
		expect(await earlier()).not.toHaveProperty("disclosure");
		expect(
			await host.post(`/${space}/versions/2/use`, {
				from: 1,
				mark: (await host.versions(space)).versions.find((v) => v.n === 2)
					?.mark,
				requestId: uuid(),
			}),
		).toMatchObject({ undoDisclosure: warning });
	});

	test("the versions sheet compares a full list against today's shorter log", async () => {
		const shorter = structuredClone(health);
		shorter.queries.all_bp!.limit = 1;
		const space = await seeded([
			...Array.from({ length: 99 }, () => health),
			shorter,
		]);
		await host.sql`INSERT INTO web_space_shares (team_id,owner_id,space_id,person_id) VALUES (${host.team},${OWNER},${space},${OTHER})`;
		const start = performance.now();
		const list = await host.versions(space);
		console.log(
			"versions, ms",
			list.versions.length,
			performance.now() - start,
		);
		expect(list.versions).toHaveLength(100);
		expect(list.versions[0]).not.toHaveProperty("disclosure");
		expect(
			list.versions
				.slice(1)
				.every((item) => JSON.stringify(item).includes(health.kinds[0]!.name)),
		).toBe(true);
	});

	test("going back brings the name and the cover of that version too, unless he named it himself since", async () => {
		const space = await seeded();
		const named = async () => {
			const { version, name, cloth } = await host.view(space);
			return [version, name, cloth];
		};
		await host.made(
			"Another name",
			onePageMore({ name: "Renamed", cloth: "bark" }),
			space,
		);
		expect(await named()).toEqual([2, "Renamed", "bark"]);
		await host.use(space, 1, 2);
		expect(await named()).toEqual([1, "Health", "pine"]);
		await host.use(space, 2, 1);
		expect(await named()).toEqual([2, "Renamed", "bark"]);

		// As a rename by hand leaves it: the name, and behind which version it was given.
		await host.sql`UPDATE web_spaces SET name = 'By hand',
			named = '{"name":"By hand","after":2}' WHERE id = ${space}`;
		await host.use(space, 1, 2);
		expect(await named()).toEqual([1, "By hand", "pine"]);
		await host.made("A third", onePageMore({ name: "Third" }), space);
		expect(await named()).toEqual([3, "Third", "pine"]);
		await host.use(space, 2, 3);
		expect(await named()).toEqual([2, "By hand", "bark"]);
		await host.use(space, 3, 2);
		expect(await named()).toEqual([3, "Third", "pine"]);
	});

	test("a drawing says which pages would go, and only a page that is named goes", async () => {
		const space = await seeded();
		const { requestId, ...ask } = {
			requestId: uuid(),
			text: "No trends",
			space,
		};
		const asked = await host.post<{ turn: PlanTurn }>("/talk", {
			requestId,
			...ask,
		});
		const rest = ["today", "bp", "log"].map((keep) => ({ keep }));
		const answer = {
			will: "The page for trends is gone.",
			did: "No page for trends",
			pages: rest,
			show: "today",
			notes: [],
		};
		(await host.model.next()).answer(JSON.stringify(answer));
		const again = await host.model.next();
		expect(JSON.parse(again.text).wrong.join()).toContain("trend");
		again.answer(JSON.stringify({ ...answer, drop: ["trend"] }));
		const open = await host.settled(asked.turn.id, "open");
		expect(open.drops).toEqual([health.pages[1]?.name ?? ""]);
	});

	test("an answer that is no plan, or one that fails the checks, changes nothing", async () => {
		const space = await seeded();
		const before = await host.view(space);
		const bad = [
			"I cannot do that.",
			JSON.stringify({ will: "x" }),
			JSON.stringify([onePageMore()]),
		];
		const shapeless = await host.ask("Weight", space);
		for (const answer of bad) (await host.model.next()).answer(answer);
		expect(await host.settled(shapeless.turn.id, "failed")).toMatchObject({
			why: "no_idea",
			may: "build",
			step: null,
		});
		expect(await host.model.quiet()).toBe(true);

		const wrong = onePageMore({ queries: {} });
		const unfit = await host.ask("Weight", space);
		(await host.model.next()).answer(JSON.stringify(wrong));
		const second = await host.model.next();
		const told = JSON.parse(second.text);
		expect(told.wrong.join()).toContain("/pages/4/els/kg_table/props/queries");
		expect(told.your_answer).toEqual(wrong);
		second.answer(JSON.stringify(wrong));
		(await host.model.next()).answer(JSON.stringify(wrong));
		expect(await host.settled(unfit.turn.id, "failed")).toMatchObject({
			why: "no_idea",
		});
		expect(await host.model.quiet()).toBe(true);
		expect(await host.view(space)).toEqual(before);

		// He may let it think again about the same words.
		await host.press("build", unfit.turn.id);
		expect((await host.turn(unfit.turn.id)) as PlanTurn).toMatchObject({
			state: "thinking",
		});
		(await host.model.next()).answer(JSON.stringify(wrong));
		(await host.model.next()).answer(JSON.stringify(onePageMore()));
		await host.settled(unfit.turn.id, "open");
		expect(await host.view(space)).toEqual(before);
	});

	test("a question of the Builder stands in place of a plan, and an open drawing stays", async () => {
		const space = await seeded();
		const open = await host.drawn("Weight", onePageMore(), space);
		const asked = await host.ask("Make it nicer", space);
		const call = await host.model.next();
		const read = JSON.parse(call.text);
		expect(read.request).toBe("Make it nicer");
		expect(read.drawn.definition.pages.at(-1).id).toBe("weight");
		expect(read.talk).toEqual([
			{ who: "owner", said: "Weight" },
			{ who: "you", drew: open.will, became: "open" },
		]);
		call.answer(JSON.stringify({ say: "Larger numbers, or fewer?" }));
		const { turns } = await host.talk(space);
		expect(turns.at(-1)).toMatchObject({ id: asked.turn.id });
		const say = await host.turn(asked.turn.id);
		expect(say).toMatchObject({
			kind: "say",
			text: "Larger numbers, or fewer?",
		});
		expect(((await host.turn(open.id)) as PlanTurn).may).toBe("build");

		const later = await host.drawn(
			"Larger",
			onePageMore({ will: "Larger." }),
			space,
		);
		const replaced = (await host.turn(open.id)) as PlanTurn;
		expect(replaced.state).toBe("replaced");
		expect(replaced).not.toHaveProperty("drawing");
		expect(replaced).not.toHaveProperty("may");
		expect(
			await host.refusal(
				host.request(`/plans/${open.id}/build`, "POST", {
					requestId: uuid(),
					state: "replaced",
				}),
			),
		).toEqual([409, "changed"]);
		await host.press("build", later.id);
		await host.settled(later.id, "live");
	});

	test("a version that went live meanwhile is not written over", async () => {
		const space = await seeded([health, starter]);
		const open = await host.drawn("Weight", onePageMore(), space);
		await host.use(space, 1, 2);
		await host.press("build", open.id);
		const failed = await host.settled(open.id, "failed");
		expect(failed).toMatchObject({ why: "moved", step: "swap" });
		expect(failed).not.toHaveProperty("may");
		expect((await host.view(space)).version).toBe(1);
		expect((await host.versions(space)).versions).toHaveLength(2);
	});

	test("one request at a time in one talk, once for each id", async () => {
		const [space, other] = [await seeded(), await seeded()];
		const body = { requestId: uuid(), text: "Weight", space };
		const [first, second] = await Promise.all([
			host.post("/talk", body),
			host.post("/talk", body),
		]);
		expect(second).toEqual(first);
		const call = await host.model.next();
		expect(await host.model.quiet()).toBe(true);
		const refused = (path: string, sent: object) =>
			host.refusal(host.request(path, "POST", sent));
		expect(await refused("/talk", { ...body, requestId: uuid() })).toEqual([
			409,
			"busy",
		]);
		expect(await refused("/talk", { ...body, text: "Other" })).toEqual([
			409,
			"reused",
		]);
		expect(await refused("/talk", { ...body, space: other })).toEqual([
			409,
			"reused",
		]);
		// Another Space has a talk of its own.
		const beside = await host.ask("Weight", other);
		(await host.model.next()).answer(JSON.stringify({ say: "Which one?" }));
		await host.turn(beside.turn.id);
		call.answer(JSON.stringify(onePageMore()));
		const { turns } = await host.talk(space);
		const plan = await host.settled(turns.at(-1)?.id ?? "", "open");
		const build = { requestId: uuid(), ...seenOf(plan) };
		await host.post(`/plans/${plan.id}/build`, build);
		await host.settled(plan.id, "live");
		expect(await host.post(`/plans/${plan.id}/build`, build)).toMatchObject({
			state: "live",
		});
		expect((await host.versions(space)).version).toBe(2);

		for (const [sent, status, code] of [
			[{ requestId: uuid(), text: " " }, 400, "bad_request"],
			[{ requestId: "1", text: "x" }, 400, "bad_request"],
			[{ requestId: uuid(), text: "x", to: "y" }, 400, "bad_request"],
			[{ requestId: uuid(), text: "x".repeat(2001) }, 400, "too_long"],
		] as const)
			expect(await refused("/talk", sent)).toEqual([status, code]);
	});

	test("an owner has so many requests in an hour, so many Spaces, and none for an archived one", async () => {
		const space = await seeded();
		await host.sql`INSERT INTO web_space_turns (team_id, owner_id, id, space_id, kind, body)
			SELECT ${host.team}, ${OWNER}, gen_random_uuid(), ${space}, 'me', '{"text":"x"}' FROM generate_series(1, 20)`;
		const ask = (body: object) =>
			host.refusal(
				host.request("/talk", "POST", {
					requestId: uuid(),
					text: "x",
					...body,
				}),
			);
		expect(await ask({ space })).toEqual([429, "too_often"]);
		await host.sql`UPDATE web_space_turns SET at = at - interval '2 hours'`;
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${space}`;
		expect(await ask({ space })).toEqual([409, "archived"]);
		expect(
			await host.refusal(
				host.request(`/${space}/versions/1/use`, "POST", {
					requestId: uuid(),
					from: 1,
				}),
			),
		).toEqual([409, "archived"]);
		const ids = await Promise.all(
			Array.from({ length: 30 }, () =>
				seedSpace(host.sql, { team: host.team, owner: OTHER, defs: [health] }),
			),
		);
		expect(
			await host.refusal(
				host.request(
					"/talk",
					"POST",
					{ requestId: uuid(), text: "x" },
					"other",
				),
			),
		).toEqual([409, "too_many"]);
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ANY(${host.sql.array(ids, "UUID")})`;
	});

	test("two owners: neither reaches the talk, the plans or the versions of the other", async () => {
		const space = await seeded();
		const plan = await host.drawn("Weight", onePageMore(), space);
		const mine = await host.drawn("Mine", answerFor());
		const theirs = await host.drawn("Theirs", answerFor(), undefined, "other");
		expect((await host.talk()).turns.map(({ id }) => id)).toContain(mine.id);
		expect((await host.talk(undefined, "other")).turns.at(-1)?.id).toBe(
			theirs.id,
		);
		const missing = await (await host.request(`/${uuid()}`)).text();
		const routes = (
			plan: string,
			space: string,
		): [string, string, object?][] => [
			[`/talk?space=${space}`, "GET"],
			["/talk", "POST", { requestId: uuid(), text: "x", space }],
			[`/plans/${plan}`, "GET"],
			[`/plans/${plan}/build`, "POST", { requestId: uuid() }],
			[`/plans/${plan}/stop`, "POST", { requestId: uuid() }],
			[`/${space}/versions`, "GET"],
			[`/${space}/versions/1/use`, "POST", { requestId: uuid(), from: 1 }],
		];
		for (const [who, asked] of [
			["other", routes(plan.id, space)],
			["member", routes(plan.id, space)],
			["member", [["/talk", "GET"]]],
			["member", [["/talk", "POST", { requestId: uuid(), text: "x" }]]],
			["owner", routes(theirs.id, uuid())],
			["owner", routes("not-an-id", "not-an-id")],
		] as [string, [string, string, object?][]][])
			for (const [path, method, body] of asked) {
				const response = await host.request(path, method, body, who);
				expect([who, path, response.status, await response.text()]).toEqual([
					who,
					path,
					404,
					missing,
				]);
			}
		expect(((await host.turn(plan.id)) as PlanTurn).state).toBe("open");
	});

	test("a button starts a task for a knight who is there, and a schedule is his own", async () => {
		const space = await seeded();
		const schedules = host.services.get(SCHEDULES);
		const made = async (title: string, createdById: string) =>
			`${
				(
					await schedules.create({
						channel: "app:agent-guide",
						target: "",
						title,
						prompt: "SCHEDULE-PROMPT",
						recurrence: { kind: "weekly", time: "09:30", weekdays: ["mon"] },
						nextRun: new Date(Date.now() + 86_400_000),
						createdById,
						createdByName: "Someone",
						createdTier: "owner",
					})
				).id
			}`;
		const [own, others] = [
			await made("Morning check", OWNER),
			await made("OTHERS-SCHEDULE", OTHER),
		];
		const withParts = (schedule: string, agent: string) => {
			const answer = onePageMore();
			const [page] = answer.pages.slice(-1) as unknown as [
				SpaceDef["pages"][number],
			];
			page.side = ["plan", "go"];
			page.els.plan = { type: "Schedule", props: { schedule } };
			page.els.go = {
				type: "Button",
				props: { about: "Weight", label: "Look" },
				on: {
					press: { do: "task", agent, title: "Look", text: "Look.", reads: [] },
				},
			};
			return answer;
		};
		const asked = await host.ask("With a check", space);
		const call = await host.model.next();
		// Test files may share a database, so another one's schedules of this owner can be there too.
		const told: { id: string; title: string }[] = JSON.parse(
			call.text,
		).schedules;
		expect(told.filter(({ id }) => id === own || id === others)).toEqual([
			{ id: own, title: "Morning check" },
		]);
		expect(call.text).not.toContain("SCHEDULE");
		call.answer(JSON.stringify(withParts(others, "nobody")));
		const again = await host.model.next();
		expect(JSON.parse(again.text).wrong.join()).toMatch(/schedule.*agent/s);
		again.answer(JSON.stringify(withParts(own, "health")));
		const open = await host.settled(asked.turn.id, "open");

		// The knight leaves between the drawing and the press.
		const { team } = host.services.get(AGENTS);
		await team.archive(undefined, "health");
		try {
			await host.press("build", open.id);
			expect(await host.settled(open.id, "failed")).toMatchObject({
				why: "knight_gone",
				step: "join",
				may: "build",
			});
			// A button that was there already may stay as it is: it is off, and he did not ask about it.
			const plain = await host.made("Weight", onePageMore(), space);
			expect(plain.live?.version).toBe(2);
		} finally {
			await team.restore("health");
		}
	});

	test("no prompt and no drawing holds anything he recorded, read, or shared", async () => {
		const space = await seeded();
		const at = new Date().toISOString();
		await seedRecords(host.sql, { team: host.team, owner: OWNER, space }, [
			...sampleRecords(health),
			{
				kind: "bp",
				at,
				vals: { sys: 173.25, dia: 99.75, note: "MARK-RECORD" },
				by: { id: "someone", name: "MARK-WRITER" },
			},
		]);
		await host.sql`INSERT INTO web_space_series (team_id, owner_id, source, series, day, value)
			VALUES (${host.team}, ${OWNER}, 'watch', 'sleep', now()::date, 417.625)`;
		await host.sql`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
			VALUES (${host.team}, ${OWNER}, ${space}, ${OTHER})`;
		const asked = await host.ask("Weight", space);
		const calls = [await host.model.next()];
		calls[0]?.answer("no");
		const second = await host.model.next();
		calls.push(second);
		second.answer(JSON.stringify(onePageMore({ queries: {} })));
		const third = await host.model.next();
		calls.push(third);
		third.answer(JSON.stringify(onePageMore()));
		const open = await host.settled(asked.turn.id, "open");
		for (const { system, text } of calls)
			for (const hidden of [
				"MARK",
				"173.25",
				"99.75",
				"417.625",
				OTHER,
				OWNER,
				"SPACE",
				space,
				host.team,
				"someone",
				"other",
			]) {
				if (hidden !== "other") expect(system).not.toContain(hidden);
				expect({ hidden, found: text.includes(`"${hidden}`) }).toEqual({
					hidden,
					found: false,
				});
				if (/\d|MARK/.test(hidden)) expect(text).not.toContain(hidden);
			}
		expect(open.drawing?.svg).not.toMatch(/MARK|173|417/);
		// The server says who sees it, since the model cannot know.
		expect(open.seenBy.people).toHaveLength(1);
	});

	test("the log tells of plans, times and reasons, and nothing of what was said", async () => {
		const space = await seeded();
		host.log.length = 0;
		const { id } = await host.made(
			"MARK-ASKED",
			onePageMore({ will: "MARK-WILL", did: "MARK-DID", name: "MARK-NAME" }),
			space,
		);
		const failing = await host.ask("MARK-AGAIN", space);
		(await host.model.next()).fail(new Error("MARK-PROVIDER"));
		await host.settled(failing.turn.id, "failed");
		const shapeless = await host.ask("MARK-MORE", space);
		for (let n = 0; n < 3; n++) (await host.model.next()).answer("MARK-ANSWER");
		await host.settled(shapeless.turn.id, "failed");
		const ms = expect.any(Number);
		expect(
			host.log.flatMap(({ message, fields }) =>
				message === "a run of the Builder ended" ? [fields] : [],
			),
		).toEqual([
			{ plan: id, state: "open", ms },
			{ plan: id, state: "live", ms },
			{ plan: failing.turn.id, state: "failed", why: "no_answer", ms },
			{ plan: shapeless.turn.id, state: "failed", why: "no_idea", ms },
		] as never);
		expect(JSON.stringify(host.log)).not.toContain("MARK");
	});
});
