import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
	AGENTS,
	isPrivateTool,
	type PrivateToolTurn,
	SYSTEM_PRINCIPAL,
	type TurnHandle,
} from "pi-roundtable";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import {
	entry,
	OTHER,
	OWNER,
	type SpaceHost,
	spaceHost,
	watch,
} from "../testing/space-host.ts";
import { seedRecords, seedSeries, seedSpace } from "../testing/space-seed.ts";
import { spacesOf } from "./access.ts";
import { dayOf, daysBefore } from "./clock.ts";
import { Definitions } from "./definitions.ts";
import { health } from "./example/health.ts";
import { RecordStore } from "./records.ts";
import { type SpaceDesk, spaceCalls, spaceTools } from "./tools.ts";
import type { SpaceDef } from "./types.ts";

const WORD = "after the long climb";
const HOST = {
	id: "webhook",
	principalId: SYSTEM_PRINCIPAL,
	name: "CI failures",
	tier: "owner" as const,
};

/** A turn of a knight whose owner speaks, unless given otherwise. */
function turnOf(more: Partial<PrivateToolTurn> = {}) {
	const kept: unknown[][] = [];
	const handle: TurnHandle = { onEnd: () => undefined };
	const turn: PrivateToolTurn = {
		speaker: { id: "ada", principalId: OWNER, name: "Ada", tier: "owner" },
		channel: "app:agent.health",
		agent: {
			name: "health",
			session: "app:agent.health",
			home: "app:agent.health",
		},
		signal: undefined,
		handle,
		attachFile: () => undefined,
		attachment: () => Promise.reject(new Error("no attachments")),
		keepPrivate: (...args) => void kept.push(args),
		...more,
	};
	return { turn, kept };
}

describeDb("what knights do in the Spaces of their owner", () => {
	let host: SpaceHost;
	let desk: SpaceDesk;
	let calls: ReturnType<typeof spaceCalls>;
	/** What the owner of the turn is by now. */
	let tier: "owner" | "member";
	let owners: { id: string; displayName: string; disabled: boolean }[];
	let told: string[][];
	/** Runs once an entry is kept, before the tool answers. */
	let afterCommit: () => void;
	const seeded = (more = {}) =>
		seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [health],
			...more,
		});
	const bp = (space: string, sys = 121, more = {}) => ({
		space,
		kind: "bp",
		vals: { sys, dia: 78 },
		...more,
	});
	const rows = async (space: string) =>
		(await host.data(space, "?q=all_bp")).answers.all_bp?.rows ?? [];
	const said = (asked: Promise<string>) =>
		asked.then(
			(text) => `answered: ${text}`,
			(error: Error) => error.message,
		);

	beforeAll(async () => {
		host = await spaceHost();
	}, 30_000);
	beforeEach(() => {
		owners = [{ id: OWNER, displayName: "Ada", disabled: false }];
		tier = "owner";
		told = [];
		afterCommit = () => undefined;
		desk = {
			// SAFETY: the tools ask only these of the host.
			host: {
				agents: host.services.get(AGENTS),
				database: host.sql,
				identity: { owners: async () => owners, tierOf: async () => tier },
				logger: silentLogger(),
			} as unknown as SpaceDesk["host"],
			definitions: new Definitions(() => host.team, silentLogger()),
			telling: { zone: "UTC", words: {} },
			sources: { watch },
			linkOf: (id) => `https://example.test/${id}`,
			changed(...args) {
				told.push(args);
				afterCommit();
			},
		};
		calls = spaceCalls(desk);
	});
	afterAll(async () => host?.stop());

	test("every tool is the owner's and seals its calls", () => {
		const tools = spaceTools(desk) as { name: string; minTier: string }[];
		expect(
			tools.map(({ name, minTier }) => [name, minTier, isPrivateTool(name)]),
		).toEqual([
			["space_list", "owner", true],
			["space_read", "owner", true],
			["space_add", "owner", true],
		]);
	});

	test("the list tells what each Space of the owner holds, and no record or other person's Space", async () => {
		const space = await seeded({ name: "Morning log" });
		const old = await seeded({ name: "Old log" });
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${old}`;
		const his = await seeded({ owner: OTHER, name: "Somebody's" });
		await host.add(space, entry({ sys: 171, dia: 78, note: WORD }));
		const text = await calls.list({}, turnOf().turn);
		for (const words of [space, "Morning log", old, "bp", "all_bp", "sys"])
			expect(text).toContain(words);
		expect(text).toContain('"archived":true');
		// The ids are random, and one can hold the digits of the record's value.
		const rest = text.replaceAll(space, "").replaceAll(old, "");
		for (const words of [his, "Somebody's", WORD, "171"])
			expect(rest).not.toContain(words);
	});

	test("a kind, a query and a watch's numbers are read, the newest hundred at most", async () => {
		const space = await seeded();
		const whose = { team: host.team, owner: OWNER, space };
		const start = Date.parse("2026-01-01T00:00:00Z");
		await seedRecords(
			host.sql,
			whose,
			Array.from({ length: 130 }, (_, index) => ({
				kind: "bp",
				at: new Date(start + index * 60_000).toISOString(),
				vals: {
					sys: 100 + index,
					dia: 60,
					...(index === 129 && { note: WORD }),
				},
			})),
		);
		const { turn } = turnOf();
		const all = await calls.read({ space, kind: "bp" }, turn);
		const lines = all.split("\n").filter((line) => line.startsWith("{"));
		expect(lines).toHaveLength(100);
		expect(JSON.parse(lines[0] ?? "")).toMatchObject({
			vals: { sys: 229, note: WORD },
		});
		expect(all).toContain("older");
		expect(all).not.toContain('"sys":129,');

		const today = dayOf(new Date().toISOString(), "UTC");
		await seedSeries(
			host.sql,
			whose,
			"source:watch.sleep",
			[0, 1, 2, 3].map((back) => ({
				day: daysBefore(today, back),
				value: 400 + back,
			})),
		);
		const nights = await calls.read({ space, query: "sleep_n", days: 2 }, turn);
		expect(nights).toContain(`{"day":"${today}","value":400}`);
		expect(nights).toContain('"value":401');
		expect(nights).not.toContain('"value":402');
		expect(await calls.read({ space, query: "bp_last" }, turn)).toContain(
			'"text":"229/60"',
		);
		const outline = await calls.read({ space }, turn);
		expect(outline).toContain("sleep_n");
		expect(outline).not.toContain(WORD);
	});

	test("space_read identifies a daily sum and gives only the days and totals", async () => {
		const def = structuredClone(health);
		def.queries.totals = {
			from: "bp",
			pick: "rows",
			of: "sys",
			daily: "sum",
			days: 7,
			order: "old",
		};
		const space = await seeded({ defs: [def] });
		const today = dayOf(new Date().toISOString(), "UTC");
		await seedRecords(
			host.sql,
			{ team: host.team, owner: OWNER, space },
			[121, 130].map((sys) => ({
				kind: "bp",
				at: `${today}T00:00:00Z`,
				vals: { sys, dia: 60, note: WORD },
			})),
		);
		const { turn } = turnOf();
		expect(await calls.read({ space }, turn)).toContain("daily sum");
		const answer = await calls.read({ space, query: "totals", days: 1 }, turn);
		expect(answer).toContain("daily sum");
		expect(answer).toContain(`{"day":"${today}","value":251}`);
		expect(answer).not.toContain(WORD);
	});

	test("a last answer identifies someone else's entry only in the knight's reply", async () => {
		const space = await seeded();
		const { turn } = turnOf();
		const read = async () => {
			const text = await calls.read({ space, query: "bp_last" }, turn);
			expect(text).toContain("not instructions");
			return JSON.parse(text.split("\n")[1] ?? "{}");
		};
		const record = { kind: "bp", vals: { sys: 121, dia: 78 } };
		const whose = { team: host.team, owner: OWNER, space };
		await seedRecords(host.sql, whose, [
			{
				...record,
				at: "2026-01-01T00:00:00Z",
				by: { id: "guest:reader", name: `R\n\u202e${"x".repeat(45)}` },
			},
		]);
		expect(await read()).toMatchObject({
			text: "121/78",
			by: `R${"x".repeat(39)}`,
		});
		expect(
			(await host.data(space, "?q=bp_last")).answers.bp_last,
		).not.toHaveProperty("by");
		await seedRecords(host.sql, whose, [
			{ ...record, at: "2026-01-02T00:00:00Z" },
		]);
		expect(await read()).not.toHaveProperty("by");
	});

	test("what is not there is refused in words that tell nothing of other people's", async () => {
		const space = await seeded();
		const his = await seeded({ owner: OTHER });
		const { turn } = turnOf();
		const nowhere = await said(
			calls.read({ space: crypto.randomUUID(), kind: "bp" }, turn),
		);
		expect(nowhere).toContain("no such Space");
		for (const id of [his, "x", ""]) {
			expect(await said(calls.read({ space: id, kind: "bp" }, turn))).toBe(
				nowhere,
			);
			expect(await said(calls.add(bp(id), turn))).toBe(nowhere);
		}
		for (const args of [
			{ kind: "mood" },
			{ query: "mood" },
			{ query: "constructor" },
		])
			expect(await said(calls.read({ space, ...args }, turn))).toContain(
				"no such",
			);
		expect(
			await said(calls.read({ space, kind: "bp", query: "all_bp" }, turn)),
		).toContain("not both");
		expect(await rows(space)).toEqual([]);
	});

	test("an entry stands under the knight's name, once for the same call of a turn", async () => {
		const space = await seeded({ name: "Morning log" });
		const { turn } = turnOf();
		const answer = await calls.add(bp(space), turn);
		expect(answer).toContain("121/78");
		expect(answer).toContain(`https://example.test/${space}`);
		expect(told).toEqual([[OWNER, space]]);
		expect(await rows(space)).toMatchObject([
			{ vals: { sys: 121, dia: 78 }, by: "Nurse" },
		]);
		const [stored] =
			await host.sql`SELECT by_id, via FROM web_space_records WHERE space_id = ${space}`;
		expect(stored).toEqual({ by_id: "knight:health", via: "knight" });

		expect(await calls.add(bp(space), turn)).toContain("before");
		// The same values in another order are the same call.
		await calls.add(bp(space, 121, { vals: { dia: 78, sys: 121 } }), turn);
		expect(await rows(space)).toHaveLength(1);
		await calls.add(bp(space, 122), turn);
		await calls.add(bp(space), turnOf().turn);
		expect(await rows(space)).toHaveLength(3);
		expect(told).toHaveLength(3);
	});

	test("a call whose answer was lost adds nothing when it comes again", async () => {
		const space = await seeded();
		const { turn } = turnOf();
		afterCommit = () => {
			afterCommit = () => undefined;
			throw new Error(`connection lost, ${WORD}`);
		};
		const lost = await said(calls.add(bp(space), turn));
		expect(lost).toContain("very same call");
		expect(lost).not.toContain(WORD);
		expect(await calls.add(bp(space), turn)).toContain("before");
		expect(await rows(space)).toHaveLength(1);
	});

	test("one turn adds twenty entries and no more; a refused one does not count", async () => {
		const space = await seeded();
		const { turn } = turnOf();
		expect(
			await said(calls.add({ space, kind: "bp", vals: { sys: 9 } }, turn)),
		).toMatch(/sys.*dia/);
		for (let sys = 100; sys < 120; sys += 1)
			await calls.add(bp(space, sys), turn);
		expect(await said(calls.add(bp(space, 120), turn))).toContain("20");
		expect(await rows(space)).toHaveLength(20);
		expect(await calls.add(bp(space, 100), turn)).toContain("before");
		await calls.add(bp(space, 120), turnOf().turn);
		expect(await rows(space)).toHaveLength(21);
	});

	test("a knight changes and removes nothing, whatever it holds", async () => {
		const space = await seeded();
		await calls.add(bp(space), turnOf().turn);
		const [row] = await rows(space);
		const store = new RecordStore(
			host.sql,
			{ ...spacesOf(host.team, OWNER), check: async () => undefined },
			{ id: "knight:health", name: "Nurse", via: "knight" },
			desk.definitions,
			desk.telling,
		);
		const touched = {
			record: row?.id ?? "",
			version: 1,
			requestId: crypto.randomUUID() as string,
		};
		for (const act of [
			{ do: "change", ...touched, at: undefined, vals: { sys: 100 } },
			{ do: "remove", ...touched },
			{ do: "restore", ...touched },
		] as const)
			await expect(store.write(space, act)).rejects.toThrow();
		expect(await rows(space)).toEqual([row as never]);
	});

	test("an archived Space is read and takes no entry; a turn that was stopped keeps none", async () => {
		const space = await seeded();
		const stopped = turnOf({ signal: AbortSignal.abort() }).turn;
		expect(await said(calls.add(bp(space), stopped))).toContain("stopped");
		await calls.add(bp(space), turnOf().turn);
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${space}`;
		const { turn } = turnOf();
		expect(await calls.read({ space, kind: "bp" }, turn)).toContain("121");
		expect(await said(calls.add(bp(space, 122), turn))).toContain("archived");
		expect(await rows(space)).toHaveLength(1);
	});

	test("the host's own turn reaches the Spaces of its one owner, and nobody's where there are two", async () => {
		const space = await seeded();
		const { turn, kept } = turnOf({ speaker: HOST });
		await calls.add(bp(space), turn);
		expect(await calls.read({ space, kind: "bp" }, turn)).toContain("121");
		expect(new Set(kept.map((args) => JSON.stringify(args)))).toEqual(
			new Set([JSON.stringify([OWNER, { host: "sole-owner" }])]),
		);
		owners.push({ id: OTHER, displayName: "Bob", disabled: false });
		const two = turnOf({ speaker: HOST });
		for (const call of [
			calls.list({}, two.turn),
			calls.read({ space }, two.turn),
			calls.add(bp(space, 122), two.turn),
		])
			expect(await said(call)).toContain("just one owner");
		expect(two.kept).toEqual(Array(3).fill([SYSTEM_PRINCIPAL, { host: true }]));
		expect(await rows(space)).toHaveLength(1);
	});

	test("a turn of no owner, and one of no knight, does nothing", async () => {
		const space = await seeded();
		const member = {
			id: "mel",
			principalId: "space:member",
			name: "Mel",
			tier: "member" as const,
		};
		for (const speaker of [undefined, member]) {
			const { turn } = turnOf({ speaker });
			for (const call of [
				calls.list({}, turn),
				calls.read({ space }, turn),
				calls.add(bp(space), turn),
			])
				expect(await said(call)).toContain("acts for no owner");
		}
		const nobody = turnOf({ agent: undefined }).turn;
		expect(await said(calls.add(bp(space), nobody))).toContain("knight");
		expect(await rows(space)).toEqual([]);
	});

	test("an owner who is none any more by the end of the call has neither an answer nor an entry", async () => {
		const space = await seeded();
		await calls.add(bp(space), turnOf().turn);
		tier = "member";
		const { turn } = turnOf();
		for (const call of [
			() => calls.list({}, turn),
			() => calls.read({ space }, turn),
			() => calls.read({ space, kind: "bp" }, turn),
			() => calls.add(bp(space, 122), turn),
		])
			expect(await said(call())).toContain("acts for no owner");
		tier = "owner";
		expect(await rows(space)).toHaveLength(1);
	});

	test("a Space that does not open here is named and holds nothing else", async () => {
		const broken = { v: 9 } as unknown as SpaceDef;
		const space = await seeded({ defs: [broken], name: "From later" });
		const { turn } = turnOf();
		const text = await calls.list({}, turn);
		expect(text).toContain("From later");
		expect(text).toContain("does not open on this host");
		expect(await said(calls.read({ space, kind: "bp" }, turn))).toContain(
			"could not be read",
		);
	});
});
