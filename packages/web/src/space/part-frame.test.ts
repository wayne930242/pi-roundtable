// The document of a custom part over a real host: who gets it, for which code, and with which headers.
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	type Mock,
	spyOn,
	test,
} from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import {
	balcony,
	balconyCode,
	balconyRecords,
	balconyWith,
	POTS,
} from "../../scripts/fixture-balcony.ts";
import { personOf, shareWith } from "../testing/shared-space.ts";
import {
	entry,
	OTHER,
	OWNER,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import {
	addVersion,
	seedCode,
	seedRecords,
	seedSpace,
} from "../testing/space-seed.ts";
import type { RecordSaved, SpaceData, SpaceView } from "./api-types.ts";
import { checkDef } from "./definition.ts";
import { type FrameCode, frameDocument } from "./frame/document.ts";
import type { TrialStart } from "./frame/trial-server.ts";
import type { SpaceDef } from "./types.ts";

const other = (word: string): FrameCode => ({
	html: `<p>${word}</p>`,
	css: "",
	js: "",
});

test("the Space with a custom part is one that a host with a checker takes", () => {
	expect(checkDef(balcony, undefined, { runner: true })).toMatchObject({
		ok: true,
	});
	expect(checkDef(balcony, undefined, { runner: false })).toMatchObject({
		ok: false,
		faults: [{ code: "custom_off" }],
	});
});

describeDb("the frame of a custom part over a real host", () => {
	let host: SpaceHost;
	let space: string;
	let hash: string;
	const mine = () => ({ team: host.team, owner: OWNER });
	const made = (def: SpaceDef, owner = OWNER) =>
		seedSpace(host.sql, { team: host.team, owner, defs: [def] });
	let ahead = 0;
	let clock: Mock<typeof Date.now>;
	beforeAll(async () => {
		// The identity service captures its clock at boot.
		const now = Date.now.bind(Date);
		clock = spyOn(Date, "now").mockImplementation(() => now() + ahead);
		host = await spaceHost();
		hash = await seedCode(host.sql, mine(), balconyCode);
		space = await made(balcony);
		await seedRecords(host.sql, { ...mine(), space }, balconyRecords());
		const person = await personOf(host, "guest");
		await shareWith(host.sql, { team: host.team, space, person });
	}, 30_000);
	afterAll(async () => {
		clock.mockRestore();
		await host?.stop();
	});

	/** As a browser asks for the document of an `<iframe>`. */
	const framed = (id: string, code: string, who = "owner", method = "GET") =>
		host.request(`/${id}/frame/${code}`, method, undefined, who, {
			"sec-fetch-dest": "iframe",
		});
	const nowhere = async () => {
		const response = await host.request("/nothing-like-it");
		return [response.status, await response.text()];
	};
	const gone = async (asked: Promise<Response>) => {
		const response = await asked;
		expect([response.status, await response.text()]).toEqual(await nowhere());
	};

	test("is what `frameDocument` makes of the code, body and headers, for its owner and for whom the Space is shared with", async () => {
		const { body, headers } = frameDocument(balconyCode);
		for (const who of ["owner", "guest"]) {
			const response = await framed(space, hash, who);
			expect([who, response.status]).toEqual([who, 200]);
			const given = Object.fromEntries(response.headers);
			delete given.date;
			delete given["content-length"];
			expect(given).toEqual(headers);
			expect(await response.text()).toBe(body);
		}
	});

	test("the custom part alone grants its reads and adds, not a change or a writer's name", async () => {
		const def = balconyWith(balconyCode);
		const page = def.pages[0];
		if (!page?.els.plan) throw new Error("no part");
		page.side = [];
		page.els = { plan: page.els.plan };
		const id = await made(def);
		const person = await personOf(host, "guest");
		await shareWith(host.sql, { team: host.team, space: id, person });
		const ask = (path: string, method = "GET", body?: object) =>
			host.request(`/${id}${path}`, method, body, "guest");
		const view = await host.ok<SpaceView>(ask(""));
		const props = view.def.pages[0]?.els.plan?.props;
		expect(props).toMatchObject({ reads: ["waters"], adds: ["water"] });
		expect(props).not.toHaveProperty("changes");
		expect(Object.keys(view.def.queries)).toEqual(["waters"]);
		const vals = { pot: POTS[0], litres: 3, note: "First" };
		const { record } = await host.ok<RecordSaved>(
			ask("/records", "POST", entry(vals, "water")),
		);
		expect(record.vals).toEqual(vals);
		await gone(
			ask(`/records/${record.id}`, "PATCH", {
				requestId: crypto.randomUUID(),
				version: 1,
				vals: { litres: 2 },
			}),
		);
		const { answers } = await host.ok<SpaceData>(ask("/data"));
		expect(Object.keys(answers)).toEqual(["waters"]);
		expect(answers.waters?.rows).toMatchObject([{ vals, version: null }]);
		expect(answers.waters?.rows[0]).not.toHaveProperty("by");
	});

	test("the frame and trial follow the only share as either account rests and the Space is archived", async () => {
		const id = await made(balcony);
		const person = await personOf(host, "member");
		await shareWith(host.sql, { team: host.team, space: id, person });
		const opens = async () => {
			ahead += 31_000;
			return [
				(await framed(id, hash, "member")).ok,
				(await host.request("/frame-test", "POST", undefined, "member")).ok,
			];
		};
		try {
			expect(await opens()).toEqual([true, true]);
			for (const who of [person, OWNER]) {
				await host.sql`UPDATE principals SET disabled_at=now() WHERE id=${who}`;
				try {
					expect(await opens()).toEqual([false, false]);
				} finally {
					await host.sql`UPDATE principals SET disabled_at=NULL WHERE id=${who}`;
				}
				expect(await opens()).toEqual([true, true]);
			}
			expect(
				(
					await host.request(`/${id}/archive`, "POST", {
						requestId: crypto.randomUUID(),
					})
				).ok,
			).toBe(true);
			expect(await opens()).toEqual([false, false]);
			// The owner may still look at an archived Space.
			expect((await framed(id, hash)).ok).toBe(true);
		} finally {
			await host.sql`DELETE FROM web_space_shares WHERE space_id=${id} AND person_id=${person}`;
			ahead += 31_000;
		}
	});

	test("comes with the headers that hold it, word for word", async () => {
		const { headers } = await framed(space, hash);
		const policy = (headers.get("content-security-policy") ?? "").split("; ");
		expect(policy).toEqual([
			"sandbox allow-scripts",
			"default-src 'none'",
			expect.stringMatching(/^script-src 'sha256-[A-Za-z0-9+/]{43}='$/),
			"style-src 'unsafe-inline'",
			"img-src data:",
			"base-uri 'none'",
			"form-action 'none'",
			"frame-ancestors 'self'",
			"require-trusted-types-for 'script'",
			"trusted-types space-part",
		]);
		expect(headers.get("connection-allowlist")).toBe("()");
		expect(headers.get("referrer-policy")).toBe("no-referrer");
		expect(headers.get("x-content-type-options")).toBe("nosniff");
		expect(headers.get("cache-control")).toBe("private, no-store");
		expect(headers.get("permissions-policy")).toContain("camera=()");
	});

	test("holds code alone, and no word of a record", async () => {
		const id = crypto.randomUUID();
		await seedRecords(host.sql, { ...mine(), space }, [
			{
				kind: "water",
				at: "2026-12-01T08:00:00Z",
				vals: { pot: POTS[0], litres: 1, note: id },
			},
		]);
		expect(JSON.stringify(await host.data(space))).toContain(id);
		expect(await (await framed(space, hash)).text()).not.toContain(id);
	});

	test("is not there for anyone else, nor by another word than a read", async () => {
		for (const who of ["other", "member", "former", ""])
			await gone(framed(space, hash, who));
		await gone(framed(space, hash, "owner", "POST"));
		await gone(host.request(`/${space}/frame`));
		await gone(host.request(`/${space}/frame/${hash}/more`));
		await gone(framed(crypto.randomUUID(), hash));
	});

	test("is there only for code that the shown version names and its owner has", async () => {
		// The owner's, and named by no Space.
		await gone(
			framed(space, await seedCode(host.sql, mine(), other("unnamed"))),
		);
		// Named, and not there, or there for another owner alone.
		const theirs = other("theirs");
		const named = await made(balconyWith(theirs));
		const theirHash = await seedCode(
			host.sql,
			{ team: host.team, owner: OTHER },
			theirs,
		);
		await gone(framed(named, theirHash));
		await gone(framed(named, theirHash, "other"));
		// Named by the version before.
		const [first, second] = [other("first"), other("second")];
		const before = await seedCode(host.sql, mine(), first);
		const after = await seedCode(host.sql, mine(), second);
		const moving = await made(balconyWith(first));
		expect((await framed(moving, before)).status).toBe(200);
		await addVersion(host.sql, moving, balconyWith(second));
		await gone(framed(moving, before));
		expect((await framed(moving, after)).status).toBe(200);
		for (const word of ["x", "a".repeat(64), hash.toUpperCase()])
			await gone(framed(space, word));
		expect((await framed(space, "%00")).status).toBe(404);
	});

	test("is not there for someone the Space is shared with when the part is its owner's alone", async () => {
		const secret = other("for the owner alone");
		const code = await seedCode(host.sql, mine(), secret);
		const def = balconyWith(secret);
		const [page] = def.pages;
		if (!page?.els.plan) throw new Error("no part");
		page.els.plan.visible = { $state: "/me/owner", eq: true };
		const id = await made(def);
		const person = await personOf(host, "guest");
		await shareWith(host.sql, { team: host.team, space: id, person });
		expect((await framed(id, code)).status).toBe(200);
		expect((await host.request(`/${id}`, "GET", undefined, "guest")).ok).toBe(
			true,
		);
		await gone(framed(id, code, "guest"));
	});

	test("the test of frames is open to someone a Space is shared with, and to nobody without one", async () => {
		const start = await host.ok<TrialStart>(
			host.request("/frame-test", "POST", undefined, "guest"),
		);
		const [round] = start.rounds;
		if (!round) throw new Error("no round");
		const at = `/frame-test/${start.test}`;
		// It is this person's, also before an owner.
		await gone(host.request(`${at}/${round.guarded}`));
		for (const number of [round.guarded, round.control])
			expect(
				(await host.request(`${at}/${number}`, "GET", undefined, "guest"))
					.status,
			).toBe(200);
		const told = await host.ok<{ rounds: unknown[] }>(
			host.request(at, "DELETE", undefined, "guest"),
		);
		expect(told.rounds).toHaveLength(3);
		await gone(host.request("/frame-test", "POST", undefined, "member"));
	});

	test("the page around it keeps every frame at home, without which no browser gets a pass", async () => {
		const page = await host.pageHeaders();
		const policy = new Map(
			(page.get("content-security-policy") ?? "").split("; ").map((part) => {
				const [name = "", ...rest] = part.split(" ");
				return [name, rest.join(" ")];
			}),
		);
		expect(policy.get("frame-src") ?? policy.get("default-src")).toBe("'self'");
		expect(policy.has("child-src")).toBe(false);
	});
});

describe("where the host has a checker", () => {
	const known = { sources: {}, knights: [], schedules: [] };
	test("a plan may bring a custom part, and without one it may not", async () => {
		const { fitting } = await import("./builder/fitness.ts");
		const fit = (world: object) =>
			fitting(balcony, { past: [], world: { ...known, ...world } });
		expect(fit({ checker: true })).toMatchObject({ ok: true });
		expect(fit({})).toMatchObject({
			ok: false,
			faults: [{ code: "custom_off" }],
		});
		// One that is live as it stands goes on.
		expect(
			fitting(balcony, { base: balcony, past: [], world: known }),
		).toMatchObject({ ok: true });
	});
});
