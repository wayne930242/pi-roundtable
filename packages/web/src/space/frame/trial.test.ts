import { afterEach, expect, test } from "bun:test";
import { type FrameWorld, frameWorld } from "../../testing/frame-world.ts";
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
	expect(page.seen.frames.map(({ attributes }) => attributes.sandbox)).toEqual([
		"allow-scripts allow-same-origin",
		"allow-scripts allow-same-origin",
	]);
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
		"the control was lost": { lost: ["control"] },
		"both were lost": { honours: false, lost: ["control", "guarded"] },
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
				method === "DELETE" ? json({ control: true }) : undefined,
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

test("the two frames are the part's own policy, and differ in the one header", () => {
	const trials = new FrameTrials();
	const { test } = trials.start("a") ?? { test: "" };
	const guarded = trials.page("a", test, "guarded");
	const control = trials.page("a", test, "control");
	const script = /<script>(.*)<\/script>/s.exec(guarded?.body ?? "")?.[1] ?? "";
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
});

test("a number is good for one person, one time, and a short while", () => {
	let now = 0;
	const trials = new FrameTrials(() => now);
	const start = (who = "a") => trials.start(who)?.test ?? "";
	const id = start();
	expect(trials.page("b", id, "guarded")).toBeUndefined();
	expect(trials.page("a", id, "other")).toBeUndefined();
	// Nobody arrives from a frame that was never served.
	trials.arrived("a", id, "control");
	expect(trials.page("a", id, "guarded")).toBeDefined();
	expect(trials.page("a", id, "guarded")).toBeUndefined();
	trials.arrived("b", id, "guarded");
	expect(trials.finish("b", id)).toBeUndefined();
	expect(trials.finish("a", id)).toEqual({ guarded: false, control: false });
	expect(trials.finish("a", id)).toBeUndefined();

	const old = start();
	trials.page("a", old, "control");
	now += TRIAL_LIMITS.lifeMs;
	trials.arrived("a", old, "control");
	expect(trials.finish("a", old)).toBeUndefined();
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
