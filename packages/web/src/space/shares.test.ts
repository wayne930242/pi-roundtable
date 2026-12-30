// What a person a Space is shared with reaches: the answers of section "Sharing" and no other.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SCHEDULES } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { POCKET_RULES, ROUTES, type Rule, SPACE_RULES } from "../authz.ts";
import {
	diaryOf,
	HIDDEN,
	personOf,
	seedDiary,
	shareWith,
} from "../testing/shared-space.ts";
import {
	entry,
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
	watch,
} from "../testing/space-host.ts";
import { seedRecords, seedSpace } from "../testing/space-seed.ts";
import { WEB_APP } from "../web-app.ts";
import type { RecordSaved, SpaceData, SpaceView } from "./api-types.ts";

/** Below `api/spaces`, what each row lets in: `V` with a share, `O` his own Spaces alone. */
const SPACES = `
V POST api/spaces/frame-test
V DELETE api/spaces/frame-test/:test
V GET api/spaces/frame-test/:test/:frame
V GET api/spaces/frame-test/:test/:frame/arrived
V GET api/spaces
O GET,POST api/spaces/talk
O POST api/spaces/talk/discard
O GET api/spaces/plans/:plan
O POST api/spaces/plans/:plan/build
O POST api/spaces/plans/:plan/stop
O GET api/spaces/:id/versions
O POST api/spaces/:id/versions/:n/use
O GET api/spaces/:id/seen
O GET api/spaces/:id/seen/data
O POST api/spaces/:id/guests
O DELETE api/spaces/guests/:guest
O GET api/spaces/:id/shares
O PUT,DELETE api/spaces/:id/shares/:person
O POST api/spaces/:id/archive
O POST api/spaces/:id/restore
O PATCH api/spaces/:id/name
V GET api/spaces/:id
V GET api/spaces/:id/data
V GET api/spaces/:id/frame/:hash
O POST api/spaces/:id/press
V POST api/spaces/:id/records
O PATCH,DELETE api/spaces/:id/records/:record
O POST api/spaces/:id/records/:record/restore`;

/** What any member reached before there were Spaces: his own things, and nothing of a Space. */
const ELSEWHERE = `
G GET api/config
G GET api/session
V * api/conversations
V * api/conversations/:id
V * api/notes
V * api/notes/:id
V * api/principals
V GET api/approvals
V GET api/approvals/:ref
V POST api/approvals/:ref/decision
V POST api/approvals/:ref/stop
V GET,HEAD avatars/:file
V * api/uploads
V * api/uploads/:id
V * api/files/:id
V GET api/diagram
V * api/schedules
V * api/schedules/:id
V GET api/host/:kind
V GET api/host/:kind/:id
V GET api/host/:kind/:id/messages
V POST api/host/:kind/:id/act
V GET api/pages/:id
V POST api/pages/:id/act
G GET api/notices
G POST api/notices/:tag/ack
G GET api/push/key
G * api/push/subscriptions
G * api/push/subscriptions/:id
G POST api/push/test
G POST api/push/receipts
G GET,PUT api/push/prefs
G GET api/profile
G PUT api/profile/source
G PUT,DELETE api/profile/character
G GET api/people/:id/picture
G GET api/people/:id/character
G GET api/links
G POST api/links/:provider/:step
G DELETE api/links/:provider
G GET api/onboarding
G POST api/onboarding/:step/waive`;

const listed = (text: string) => text.trim().split("\n");
const told = ({ methods, path, who }: Rule) =>
	`${who} ${methods === "*" ? "*" : methods.join(",")} ${path}`;
const ALL = ["GET", "POST", "PUT", "PATCH", "DELETE"];

describe("the table of who reaches what", () => {
	test("has no row of the Spaces that is not listed here, and hides each", () => {
		expect(SPACE_RULES.map(told)).toEqual(listed(SPACES));
		expect(SPACE_RULES.every(({ hide }) => hide)).toBe(true);
	});
	test("lets a member in nowhere else than is listed here", () => {
		const open = [...ROUTES, ...POCKET_RULES].filter(({ who }) => who !== "O");
		expect(open.map(told)).toEqual(listed(ELSEWHERE));
	});
});

describeDb("a person a Space is shared with", () => {
	let host: SpaceHost;
	let space = "";
	let walk = "";
	let schedule = 0;
	let reads = 0;
	const people = { member: "", guest: "", former: "" };
	type Name = keyof typeof people;

	const share = (method: "PUT" | "DELETE", who: Name) =>
		host.ok(
			host.request(`/${space}/shares/${people[who]}`, method, {
				requestId: crypto.randomUUID(),
			}),
		);
	const view = (who = "member") =>
		host.ok<SpaceView>(host.request(`/${space}`, "GET", undefined, who));
	const data = (who = "member", query = "") =>
		host.ok<SpaceData>(
			host.request(`/${space}/data${query}`, "GET", undefined, who),
		);

	/** The path of a row with real ids in it; a name that is not known here fails. */
	function filled(path: string): string {
		const known: Record<string, string> = {
			":id": path.startsWith("api/spaces") ? space : "1",
			":record": walk,
			":person": people.member,
			":n": "1",
			":kind": "none",
			":file": "health.png",
			...Object.fromEntries(
				[
					":guest",
					":plan",
					":test",
					":hash",
					":frame",
					":act",
					":session",
					":request",
					":use",
					":check",
				].map((name) => [name, crypto.randomUUID()]),
			),
			...Object.fromEntries(
				[
					":ref",
					":item",
					":hook",
					":slot",
					":room",
					":name",
					":action",
					":tag",
					":provider",
					":step",
					":suggestion",
				].map((name) => [name, "1"]),
			),
			"**": "health",
		};
		return path
			.split("/")
			.map((part) => {
				if (!part.startsWith(":") && part !== "**") return part;
				const value = known[part];
				if (value === undefined) throw new Error(`nobody listed ${part}`);
				return value;
			})
			.join("/");
	}
	/** Asks a row in each of its methods, with a body that would do something where it is let in. */
	async function ask({ methods, path }: Rule, who: Name) {
		const answers: { method: string; status: number; text: string }[] = [];
		for (const method of methods === "*" ? ALL : methods) {
			const body = path.endsWith("/records")
				? entry({ km: 1 }, "walk")
				: path.endsWith("/press")
					? pressing("fetch")
					: path.endsWith("/name")
						? { requestId: crypto.randomUUID(), name: "Taken" }
						: path.includes("/records/:record")
							? { requestId: crypto.randomUUID(), version: 1 }
							: { requestId: crypto.randomUUID() };
			const url = filled(path);
			const response = await host.call(
				url.startsWith("api/") ? url.slice(4) : `../${url}`,
				method,
				who,
				method === "GET" || method === "HEAD" ? undefined : body,
			);
			const { status } = response;
			answers.push({ method, status, text: await response.text() });
		}
		return answers;
	}

	beforeAll(async () => {
		const source = {
			...watch,
			read: async () => {
				reads += 1;
				return {};
			},
		};
		host = await spaceHost({ spaces: { sources: [source] }, pocket: true });
		const store = host.services.get(SCHEDULES);
		({ id: schedule } = await store.create({
			channel: "app:agent.health",
			target: "owner",
			title: "Evening look",
			prompt: HIDDEN,
			createdById: OWNER,
			createdByName: HIDDEN,
			createdTier: "owner",
			nextRun: new Date(Date.now() + 86_400_000),
			recurrence: { kind: "weekly", weekdays: ["mon"], time: "07:00" },
		}));
		await host.sql`UPDATE schedules SET last_run = now(), last_status = ${`failed: ${HIDDEN}`}
			WHERE id = ${schedule}`;
		({ space, walk } = await seedDiary(host, `${schedule}`));
		for (const name of ["member", "guest", "former"] as const)
			people[name] = await personOf(host, name);
		await share("PUT", "member");
		await share("PUT", "former");
		await share("DELETE", "former");
	}, 30_000);
	afterAll(async () => host?.stop());

	/** These name a test of his own or code of a part, neither of which is here: see `part-frame.test.ts`. */
	const NAMED = /\/(:test|:hash)/;
	test("reaches the rows of the Spaces that are for him, and one without a share, or whose share was stopped, none", async () => {
		const nothing = await (await host.call("spaces/no", "GET", "guest")).text();
		for (const rule of SPACE_RULES) {
			const mine = await ask(rule, "member");
			for (const { method, status } of mine)
				expect([method, rule.path, status]).toEqual([
					method,
					rule.path,
					rule.who === "V" && !NAMED.test(rule.path) ? 200 : 404,
				]);
			for (const who of ["guest", "former"] as const)
				for (const { method, status, text } of await ask(rule, who))
					expect([who, method, rule.path, status, text]).toEqual([
						who,
						method,
						rule.path,
						404,
						nothing,
					]);
			for (const { text } of mine) expect(text).not.toContain(HIDDEN);
		}
		expect((await host.view(space)).name).toBe("Diary");
		expect(reads).toBe(0);
	}, 30_000);

	test("gets of everything else what a member gets who has no share", async () => {
		for (const rule of [...ROUTES, ...POCKET_RULES]) {
			const [mine, theirs] = [
				await ask(rule, "member"),
				await ask(rule, "guest"),
			];
			expect([rule.path, ...mine.map(({ status }) => status)]).toEqual([
				rule.path,
				...theirs.map(({ status }) => status),
			]);
			if (rule.who === "O")
				for (const { status } of mine)
					expect([rule.path, status >= 400]).toEqual([rule.path, true]);
			for (const { text } of mine)
				for (const secret of [HIDDEN, space, walk, "Diary"])
					expect([rule.path, text.includes(secret)]).toEqual([
						rule.path,
						false,
					]);
		}
	}, 60_000);

	test("has the place in the navigation, and nobody else but the owners", async () => {
		expect((await host.config("member"))?.spaces).toBe(true);
		expect((await host.config("guest"))?.spaces).toBeUndefined();
		expect((await host.config("former"))?.spaces).toBeUndefined();
	});

	test("has no place there before he has done what the host asks of everyone first", async () => {
		const { onboarding } = host.services.get(WEB_APP);
		const owes = (gated: boolean) => {
			host.state.gated = gated;
			onboarding.changed(people.member);
		};
		owes(true);
		try {
			expect((await host.config("member"))?.spaces).toBeUndefined();
		} finally {
			owes(false);
		}
		expect((await host.config("member"))?.spaces).toBe(true);
	});

	test("sees on the shelf what it is called, how it looks and whose it is", async () => {
		expect(await host.shelf("", "member")).toEqual({
			spaces: [
				{
					id: space,
					name: "Diary",
					cloth: "pine",
					by: "owner",
					people: [],
					archivedAt: null,
					cover: null,
				},
			],
			archived: 0,
		});
		expect((await host.shelf("?archived=1", "member")).spaces).toEqual([]);
	});

	test("gets the definition with what its pages draw for him, and nothing else of it", async () => {
		const { def, schedules, ...rest } = await view();
		expect(rest).toEqual({
			id: space,
			name: "Diary",
			cloth: "pine",
			by: "owner",
			people: [],
			archivedAt: null,
			version: 1,
			rev: expect.any(Number),
			knights: {},
		});
		expect(schedules).toEqual({
			[schedule]: {
				title: "Evening look",
				nextRun: expect.any(String),
				lastRun: expect.any(String),
				lastStatus: "failed: ",
			},
		});
		expect(def.kinds).toEqual([
			{
				id: "walk",
				name: "Walk",
				show: "{km} km",
				flag: { label: "Far", any: [] },
				fields: [
					{ id: "km", name: "Distance", type: "number", unit: "km" },
					{ id: "place", name: "Place", type: "text", optional: true },
				],
			},
			{
				id: "night",
				name: "",
				show: "",
				fields: [{ id: "hours", name: "", type: "number" }],
			},
		]);
		expect(def.queries).toEqual({
			km_all: { from: "walk", pick: "sum" },
			km_far: { from: "walk", pick: "count" },
			walks: { from: "walk", pick: "rows" },
			nights: { from: "night", pick: "rows" },
			steps: { from: "source:watch.steps", days: 7, pick: "rows" },
		});
		const [today, log] = def.pages;
		expect([today?.main, today?.side]).toEqual([
			["nums", "far", "tabs"],
			["entry", "again"],
		]);
		expect(Object.keys(today?.els ?? {}).toSorted()).toEqual(
			[
				"nums",
				"far",
				"tabs",
				"tab_steps",
				"tab_theirs",
				"entry",
				"again",
			].toSorted(),
		);
		expect(today?.els.nums?.props).toEqual({ lead: "km_all", rest: [] });
		expect(today?.els.tabs).toEqual({
			type: "Tabs",
			props: { names: ["Steps", "Theirs"] },
			children: ["tab_steps", "tab_theirs"],
		});
		expect(today?.els.tab_theirs).toEqual({
			type: "Text",
			props: { text: "Shared with you" },
		});
		expect(log?.main).toEqual(["walk_table", "nights_list"]);
		for (const page of def.pages)
			for (const el of Object.values(page.els)) expect(el.on).toBeUndefined();
	});

	test("gets the answers his pages draw, with no name of a writer and no value they do not show", async () => {
		const { answers, sources, failed } = await data();
		expect([sources, failed]).toEqual([{}, []]);
		const none = { value: null, text: "", at: null, when: "", rows: [] };
		expect(answers.km_far).toEqual({
			...none,
			name: "",
			value: expect.any(Number),
		});
		expect(answers.nights).toEqual({
			...none,
			name: "",
			rows: [
				{
					id: expect.any(String),
					kind: "night",
					at: "",
					when: "",
					text: "",
					value: null,
					vals: { hours: 7 },
					version: null,
				},
			],
		});
		expect(answers.walks?.rows.at(-1)).toEqual({
			id: walk,
			kind: "walk",
			at: expect.any(String),
			when: expect.any(String),
			text: "12 km",
			value: null,
			vals: {},
			flag: true,
			version: null,
		});
		expect(answers.steps?.rows[0]).toMatchObject({ value: 7420, kind: null });
		expect(Object.keys(answers).toSorted()).toEqual(
			["km_all", "km_far", "walks", "nights", "steps"].toSorted(),
		);
	});

	test("cannot tell a query that is kept from him from one that is not there", async () => {
		const refusals = await Promise.all(
			["zz_hidden_mine", "nowhere"].map(async (query) => {
				const path = `/${space}/data?q=${query}`;
				const answer = await host.request(path, "GET", undefined, "member");
				return [answer.status, await answer.text()];
			}),
		);
		expect(refusals[0]).toEqual(refusals[1]);
		expect(refusals[0]?.[0]).toBe(409);
		const month = await data("member", "?q=steps&days=30");
		expect(Object.keys(month.answers)).toEqual(["steps"]);
	});

	test("has no more days of a query than a chart he sees offers", async () => {
		const longer = "?q=steps&days=90";
		expect(Object.keys((await host.data(space, longer)).answers)).toEqual([
			"steps",
		]);
		expect(
			await host.refused(
				host.request(`/${space}/data${longer}`, "GET", undefined, "member"),
			),
		).toMatchObject({ status: 409, code: "changed" });
	});

	test("adds an entry of a kind that a form offers him, under his own name", async () => {
		const { record } = await host.ok<RecordSaved>(
			host.request(
				`/${space}/records`,
				"POST",
				entry({ km: 3 }, "walk"),
				"member",
			),
		);
		expect(record).toMatchObject({ kind: "walk", vals: { km: 3 } });
		const [row] = await host.sql`SELECT by_id, by_name, owner_id
			FROM web_space_records WHERE id = ${record.id}`;
		expect(row).toEqual({
			by_id: people.member,
			by_name: "member",
			owner_id: OWNER,
		});
		const walks = (await host.data(space, "?q=walks")).answers.walks;
		expect(walks?.rows.find(({ id }) => id === record.id)?.by).toBe("member");
		const kept = [];
		for (const kind of ["worry", "nowhere"])
			kept.push(
				await host.refused(
					host.request(
						`/${space}/records`,
						"POST",
						entry({ what: "x" }, kind),
						"member",
					),
				),
			);
		expect(kept[0]).toEqual(kept[1] as (typeof kept)[0]);
		expect(kept[0]).toMatchObject({ status: 409, code: "changed" });
	});

	test("hears no number go up when something changes that he does not see", async () => {
		const [before, shown] = [await view(), await data()];
		await host.ok(
			host.request(
				`/${space}/records`,
				"POST",
				entry({ what: "zz_hidden" }, "worry"),
			),
		);
		expect((await host.view(space)).rev).toBeGreaterThan(0);
		expect(await view()).toEqual(before);
		expect(await data()).toEqual(shown);
		const saved = await host.ok<RecordSaved>(
			host.request(
				`/${space}/records`,
				"POST",
				entry({ km: 4 }, "walk"),
				"member",
			),
		);
		expect(saved.rev).toBe(before.rev);
	});

	test("the owner sees beforehand the very answer that the other one gets", async () => {
		const [hers, seen] = [
			await view(),
			await host.ok<SpaceView>(host.request(`/${space}/seen`)),
		];
		expect(seen).toEqual(hers);
		const theirs = await data();
		const shown = await host.ok<SpaceData>(host.request(`/${space}/seen/data`));
		expect(shown).toEqual(theirs);
	});

	test("gets no row, no form and no word of what only its owner can open, and his look at it is the same", async () => {
		const title = `Hidden ${HIDDEN}`;
		const behind = { $state: "/ui/more", eq: true } as const;
		const { kinds } = diaryOf("");
		const its = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [
				{
					v: 1,
					kinds,
					queries: { worries: { from: "worry", pick: "rows" } },
					pages: [
						{
							id: "now",
							name: "Now",
							main: ["show", "list", "form", "note"],
							side: [],
							els: {
								show: {
									type: "Button",
									props: { about: HIDDEN, label: HIDDEN },
									on: { press: { do: "set", at: "/ui/more", to: true } },
									visible: { $state: "/me/owner", eq: true },
								},
								list: {
									type: "Table",
									props: { title, queries: ["worries"], columns: ["text"] },
									visible: behind,
								},
								form: {
									type: "Entry",
									props: { title, kinds: ["worry"] },
									visible: behind,
								},
								note: { type: "Text", props: { text: "For both" } },
							},
						},
					],
				},
			],
		});
		await seedRecords(host.sql, { team: host.team, owner: OWNER, space: its }, [
			{ kind: "worry", at: "2026-12-01T09:00:00Z", vals: { what: HIDDEN } },
		]);
		await shareWith(host.sql, {
			team: host.team,
			space: its,
			person: people.member,
		});
		const get = async (path: string, who: string) => {
			const answer = await host.request(
				`/${its}${path}`,
				"GET",
				undefined,
				who,
			);
			return [answer.status, await answer.text()] as const;
		};
		for (const path of ["", "/data"]) {
			const hers = await get(path, "member");
			expect(hers[0]).toBe(200);
			expect(hers[1]).not.toContain(HIDDEN);
			expect(await get(`/seen${path}`, "owner")).toEqual(hers);
		}
		expect((await get("/data?q=worries", "member"))[0]).toBe(409);
		const add = (who: string) =>
			host.request(
				`/${its}/records`,
				"POST",
				entry({ what: "x" }, "worry"),
				who,
			);
		expect((await add("member")).status).toBe(409);
		expect((await add("owner")).status).toBe(200);
	});

	test("no source is asked because of him", () => {
		expect(reads).toBe(0);
	});
});
