import { afterEach, expect, test } from "bun:test";
import {
	type Fate,
	type FrameWorld,
	frameWorld,
} from "../../testing/frame-world.ts";
import { frameHeaders } from "./policy.ts";
import type * as Trial from "./trial.ts";
import { FrameTrials, TRIAL_LIMITS } from "./trial-server.ts";

let leave = () => {};
afterEach(() => leave());
let pages = 0;
/** The module as a page that was just loaded has it, in a browser of this kind. */
async function pageIn(world: FrameWorld) {
	const made = frameWorld(world);
	leave = made.leave;
	pages += 1;
	const name = `./trial.ts?page=${pages}`;
	return { ...made, ...((await import(name)) as typeof Trial) };
}

test("a browser that ends a frame's connections gives a pass, and is asked once", async () => {
	const page = await pageIn({});
	const [first, second] = await Promise.all([
		page.tryFrames(),
		page.tryFrames(),
	]);
	expect(first).toBe(second);
	expect(await page.tryFrames()).toBe(first);
	expect(first.ok && page.isPass(first.pass)).toBe(true);
	expect(page.seen.asked).toHaveLength(2);
	expect(page.seen.frames.map(({ attributes }) => attributes.sandbox)).toEqual(
		Array(2 * TRIAL_LIMITS.rounds).fill("allow-scripts allow-same-origin"),
	);
	expect(page.seen.frames.some(({ there }) => there)).toBe(false);
});

test("a browser that lets the frame go gives none, and that is kept", async () => {
	const page = await pageIn({ honours: false });
	expect(await page.tryFrames()).toEqual({ ok: false, why: "open" });
	expect(await page.tryFrames()).toEqual({ ok: false, why: "open" });
	expect(page.seen.asked).toHaveLength(2);
});

test("any doubt gives none: the other frame did not arrive, or nobody knows", async () => {
	const unsure = { ok: false, why: "unsure" } as const;
	const json = (body: unknown, status = 200) => Response.json(body, { status });
	for (const [name, world] of Object.entries<FrameWorld>({
		"one control was lost": {
			lost: (kind, nth) =>
				kind === "control" && nth === 1 ? "reset" : undefined,
		},
		"all were lost": { honours: false, lost: () => "reset" },
		"no server": { answer: () => json({}, 503) },
		"no test": {
			answer: (method) => (method === "POST" ? json({}) : undefined),
		},
		"a number that is a path": {
			answer: (method) =>
				method === "POST" ? json({ test: "../../x" }) : undefined,
		},
		"no result": {
			answer: (method) => (method === "DELETE" ? json({}, 404) : undefined),
		},
		"half a result": {
			answer: (method) =>
				method === "DELETE"
					? json({
							rounds: [
								{ guarded: false, control: true },
								{ guarded: false, control: true },
							],
						})
					: undefined,
		},
		"a result that is none": {
			answer: (method) =>
				method === "DELETE"
					? json({ rounds: [{ control: true }, 1, null] })
					: undefined,
		},
		"too few rounds": {
			answer: (method) =>
				method === "POST"
					? json({ test: crypto.randomUUID(), rounds: [] })
					: undefined,
		},
		"a page for people to log in": {
			answer: () => new Response("<html>log in</html>"),
		},
	})) {
		const page = await pageIn(world);
		expect([name, await page.tryFrames()]).toEqual([name, unsure]);
		page.leave();
	}
});

test("a request that was only lost on its way is no frame that was held", async () => {
	const fates: Fate[] = ["404", "502", "elsewhere", "reset", "unanswered"];
	const told: Record<string, string> = {};
	for (const fate of fates)
		for (const times of [1, 2, 3]) {
			const page = await pageIn({
				honours: false,
				lost: (kind, nth) =>
					kind === "guarded" && nth < times ? fate : undefined,
			});
			const trial = await page.tryFrames();
			told[`${fate}, ${times} of 3`] = trial.ok ? "ok" : trial.why;
			expect(page.listening()).toBe(0);
			page.leave();
		}
	expect(told).toEqual({
		"404, 1 of 3": "open",
		"404, 2 of 3": "open",
		"404, 3 of 3": "open",
		"502, 1 of 3": "open",
		"502, 2 of 3": "open",
		"502, 3 of 3": "open",
		"elsewhere, 1 of 3": "open",
		"elsewhere, 2 of 3": "open",
		"elsewhere, 3 of 3": "unsure",
		"reset, 1 of 3": "open",
		"reset, 2 of 3": "open",
		// KNOWN OPEN: three connections broke, and none of the three beside them. A browser that
		// holds looks the same from here.
		"reset, 3 of 3": "ok",
		// The server counted them, whatever the page saw.
		"unanswered, 1 of 3": "open",
		"unanswered, 2 of 3": "open",
		"unanswered, 3 of 3": "open",
	});
});

test("without a policy of its own that keeps a frame at home, the page gets no pass", async () => {
	// Else a redirect to another host would look like a frame that was held.
	const page = await pageIn({ lawless: true });
	expect(await page.tryFrames()).toEqual({ ok: false, why: "unsure" });
	expect(page.seen.abroad.map(({ src }) => new URL(src).hostname)).toEqual([
		"frame-test.invalid",
	]);
	expect(page.seen.abroad.some(({ there }) => there)).toBe(false);
	expect(page.listening()).toBe(0);
});

test("the pairs stand apart, and which of two comes first is not to be known", async () => {
	const { random } = Math;
	const { setTimeout } = globalThis;
	const orders: string[] = [];
	let waits: number[] = [];
	// What it asks for, not how long it took: a machine at work wakes it late.
	globalThis.setTimeout = ((work: () => void, ms: number) => {
		if (ms < 1_000) waits.push(ms);
		return setTimeout(work, ms);
	}) as typeof setTimeout;
	try {
		for (const chance of [0.1, 0.9]) {
			const { tryFrames, seen, trials, leave } = await pageIn({});
			const start = trials.start.bind(trials);
			let guarded: string[] = [];
			trials.start = (who) => {
				const made = start(who);
				guarded = made?.rounds.map((round) => round.guarded) ?? [];
				return made;
			};
			waits = [];
			Math.random = () => chance;
			expect((await tryFrames()).ok).toBe(true);
			expect(waits).toEqual([0, 100, 200]);
			const isGuarded = (src: string) =>
				guarded.some((one) => src.endsWith(one));
			orders.push(
				seen.frames.map(({ src }) => (isGuarded(src) ? "g" : "c")).join(""),
			);
			leave();
		}
	} finally {
		Math.random = random;
		globalThis.setTimeout = setTimeout;
	}
	expect(orders.toSorted()).toEqual(["cgcgcg", "gcgcgc"]);
});

test("a frame that never says it moved is a doubt too, and the next try starts anew", async () => {
	const world: FrameWorld = { stuck: ["guarded"] };
	const page = await pageIn(world);
	const real = globalThis.setTimeout;
	// The time it is waited for, passed at once.
	globalThis.setTimeout = ((work: () => void, ms: number, ...more: []) =>
		real(work, ms > 1_000 ? 40 : ms, ...more)) as typeof setTimeout;
	try {
		expect(await page.tryFrames()).toEqual({ ok: false, why: "unsure" });
	} finally {
		globalThis.setTimeout = real;
	}
	expect(page.seen.frames.some(({ there }) => there)).toBe(false);
	delete world.stuck;
	expect((await page.tryFrames()).ok).toBe(true);
});

test("the address of a frame does not tell which of the two it is", async () => {
	const page = await pageIn({});
	await page.tryFrames();
	const names = page.seen.frames.map(({ src }) => src);
	expect(new Set(names).size).toBe(2 * TRIAL_LIMITS.rounds);
	expect(names.filter((name) => /guarded|control/.test(name))).toEqual([]);
});

test("nobody writes a pass by hand", async () => {
	const { isPass, tryFrames } = await pageIn({});
	const trial = await tryFrames();
	if (!trial.ok) throw new Error("no pass");
	for (const forged of [
		true,
		{},
		undefined,
		null,
		{ ...trial.pass },
		structuredClone(trial.pass),
	])
		expect(isPass(forged)).toBe(false);
	const other = await pageIn({});
	expect(other.isPass(trial.pass)).toBe(false);
});

const NONE = { guarded: false, control: false };

test("the two frames are the part's own policy, and differ in the one header", () => {
	const trials = new FrameTrials();
	const { test, rounds } = trials.start("a") ?? { test: "", rounds: [] };
	expect(rounds).toHaveLength(TRIAL_LIMITS.rounds);
	const numbers = rounds.flatMap(({ guarded, control }) => [guarded, control]);
	expect(new Set([test, ...numbers]).size).toBe(1 + 2 * TRIAL_LIMITS.rounds);
	for (const round of rounds) {
		const guarded = trials.page("a", test, round.guarded);
		const control = trials.page("a", test, round.control);
		const script =
			/<script>(.*)<\/script>/s.exec(guarded?.body ?? "")?.[1] ?? "";
		expect(guarded?.body).toBe(control?.body as string);
		const own = frameHeaders(script);
		expect(guarded?.headers).toEqual({
			...own,
			"content-security-policy": (own["content-security-policy"] ?? "").replace(
				"sandbox allow-scripts;",
				"sandbox allow-scripts allow-same-origin;",
			),
		});
		const { "connection-allowlist": list, ...rest } = guarded?.headers ?? {};
		expect(list).toBe("()");
		expect(control?.headers).toEqual(rest);
	}
});

test("a test is good for one person, one time, and a short while", () => {
	let now = 0;
	const trials = new FrameTrials(() => now);
	const start = (who = "a") => {
		const made = trials.start(who);
		const [round] = made?.rounds ?? [];
		if (!made || !round) throw new Error("no test");
		return { ...made, ...round };
	};
	const one = start();
	expect(trials.page("b", one.test, one.guarded)).toBeUndefined();
	expect(trials.page("a", one.test, "guarded")).toBeUndefined();
	expect(trials.page("a", start().test, one.guarded)).toBeUndefined();
	// Nobody arrives from a frame that was never served.
	trials.arrived(one.control);
	expect(trials.page("a", one.test, one.guarded)).toBeDefined();
	expect(trials.page("a", one.test, one.guarded)).toBeUndefined();
	expect(trials.finish("b", one.test)).toBeUndefined();
	expect(trials.finish("a", one.test)).toEqual({ rounds: [NONE, NONE, NONE] });
	expect(trials.finish("a", one.test)).toBeUndefined();

	const old = start();
	trials.page("a", old.test, old.control);
	now += TRIAL_LIMITS.lifeMs;
	trials.arrived(old.control);
	expect(trials.finish("a", old.test)).toBeUndefined();
});

test("who arrives is counted by the number alone, and a number nobody knows changes nothing", () => {
	const trials = new FrameTrials();
	const { test, rounds } = trials.start("a") ?? { test: "", rounds: [] };
	for (const { guarded, control } of rounds)
		for (const number of [guarded, control]) trials.page("a", test, number);
	for (const number of [
		rounds[1]?.control ?? "",
		// Twice is no more than once.
		rounds[1]?.control ?? "",
		crypto.randomUUID(),
		test,
		"",
	])
		trials.arrived(number);
	expect(trials.finish("a", test)).toEqual({
		rounds: [NONE, { guarded: false, control: true }, NONE],
	});
	trials.arrived(rounds[0]?.guarded ?? "");
	expect(trials.finish("a", test)).toBeUndefined();
});

test("a person has few numbers at once, and the server has not many", () => {
	let now = 0;
	const trials = new FrameTrials(() => now);
	const got = (who: string, times: number) =>
		Array.from({ length: times }, () => trials.start(who)).filter(Boolean);
	expect(got("a", TRIAL_LIMITS.each + 3)).toHaveLength(TRIAL_LIMITS.each);
	let all: number = TRIAL_LIMITS.each;
	for (let n = 0; n < TRIAL_LIMITS.all; n += 1) all += got(`p${n}`, 1).length;
	expect(all).toBe(TRIAL_LIMITS.all);
	now += TRIAL_LIMITS.lifeMs;
	expect(got("a", 1)).toHaveLength(1);
});
