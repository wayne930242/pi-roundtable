import { afterEach, expect, test } from "bun:test";
import {
	answer,
	arrive,
	type HostSetup,
	hostSetup,
	look,
} from "../../testing/frame-host.ts";
import { FRAME_LIMITS, readToFrame } from "../frame-protocol.ts";
import { BURDEN } from "./burden.ts";
import { type HostedPartOptions, hostPart } from "./host.ts";
import type { FramePass } from "./trial.ts";

const parts: { close(): void }[] = [];
async function setup(world?: HostSetup) {
	const made = await hostSetup(world);
	parts.push(made.part);
	return made;
}
afterEach(() => {
	for (const part of parts.splice(0)) part.close();
});

test("the frame's own window, with an opaque origin, gets one port and its data", async () => {
	const page = await setup();
	page.load();
	expect(page.posted).toHaveLength(0);
	page.say();
	expect(page.posted).toHaveLength(1);
	expect(page.posted[0]?.targetOrigin).toBe("*");
	expect(readToFrame(page.posted[0]?.text)).toMatchObject({
		ok: true,
		message: { t: "init", can: { add: true, change: true } },
	});
	expect(page.seen.ready).toBe(1);
});

test("`ready` may come before the load it belongs to, and is answered after it", async () => {
	const page = await setup();
	page.say();
	expect(page.posted).toHaveLength(0);
	page.load();
	expect(page.posted).toHaveLength(1);
});

test("another window and another origin get no answer and end nothing", async () => {
	const page = await setup();
	page.load();
	page.say({ source: {} });
	page.say({ source: null });
	page.say({ origin: "https://page.example" });
	page.say({ origin: "" });
	expect(page.posted).toHaveLength(0);
	expect(page.seen.ends).toEqual([]);
	page.say();
	expect(page.posted).toHaveLength(1);
});

test("a first word that is not `ready`, and any word to the window after it, end the part", async () => {
	for (const data of ['{"t":"height","px":1}', { t: "ready" }, undefined]) {
		const page = await setup();
		page.load();
		page.say({ data });
		expect(page.seen.ends).toEqual(["message"]);
		expect(page.posted).toHaveLength(0);
	}
	const page = await setup();
	page.open();
	page.say();
	expect(page.posted).toHaveLength(1);
	expect(page.seen.ends).toEqual(["message"]);
});

test("a second load ends the part, closes its port and stops listening", async () => {
	const page = await setup();
	const frame = page.open();
	page.load();
	expect(page.seen.ends).toEqual(["moved"]);
	await frame.send({ t: "height", px: 100 });
	expect(page.seen.heights).toEqual([]);
	expect(page.loads.size + page.listening()).toBe(0);
	page.clock.pass(60_000);
	expect(page.seen.ends).toEqual(["moved"]);
});

test("a second load before the handshake ends it too, and nothing is given to the new document", async () => {
	const page = await setup();
	page.load();
	page.load();
	page.say();
	expect(page.seen.ends).toEqual(["moved"]);
	expect(page.posted).toHaveLength(0);
});

test("a frame that is not ready in five seconds is over", async () => {
	const page = await setup();
	page.load();
	page.clock.pass(FRAME_LIMITS.readyMs - 1);
	expect(page.seen.ends).toEqual([]);
	page.clock.pass(1);
	expect(page.seen.ends).toEqual(["silent"]);
});

test("each ping is answered within three seconds, or the part is over", async () => {
	const page = await setup();
	const frame = page.open();
	for (const n of [1, 2]) {
		page.clock.pass(FRAME_LIMITS.pingMs);
		await arrive();
		expect(frame.got.at(-1)).toEqual({ t: "ping", n });
		await frame.send({ t: "pong", n });
	}
	page.clock.pass(FRAME_LIMITS.pingMs + FRAME_LIMITS.pongMs - 1);
	expect(page.seen.ends).toEqual([]);
	page.clock.pass(1);
	expect(page.seen.ends).toEqual(["stuck"]);
});

test("an answer to a question not asked ends the part, and an old one does not count", async () => {
	const early = await setup();
	await early.open().send({ t: "pong", n: 1 });
	expect(early.seen.ends).toEqual(["message"]);
	const page = await setup();
	const frame = page.open();
	page.clock.pass(FRAME_LIMITS.pingMs);
	await frame.send({ t: "pong", n: 1 });
	page.clock.pass(FRAME_LIMITS.pingMs);
	await frame.send({ t: "pong", n: 1 });
	page.clock.pass(FRAME_LIMITS.pongMs);
	expect(page.seen.ends).toEqual(["stuck"]);
});

test("a part out of sight is not asked, and a machine that slept asks once more", async () => {
	const page = await setup();
	const frame = page.open();
	page.part.visible(false);
	page.clock.pass(600_000);
	await arrive();
	expect(frame.got).toEqual([]);
	page.part.visible(true);
	page.clock.pass(FRAME_LIMITS.pingMs);
	page.clock.sleep(3_600_000);
	expect(page.seen.ends).toEqual([]);
	await arrive();
	expect(frame.got.map((message) => message.t)).toEqual(["ping", "ping"]);
	page.clock.pass(FRAME_LIMITS.pongMs);
	expect(page.seen.ends).toEqual(["stuck"]);
});

test("heights stay within bounds; words, errors and Escape reach the page", async () => {
	const page = await setup();
	await page
		.open()
		.send(
			{ t: "height", px: 9_000 },
			{ t: "height", px: 0 },
			{ t: "keep", text: "half" },
			{ t: "error", text: "x is not defined", line: 2 },
			{ t: "escape" },
		);
	expect(page.seen).toMatchObject({
		heights: [900, 80],
		kept: ["half"],
		errors: [["x is not defined", 2]],
		escapes: 1,
		ends: [],
	});
});

test("a message no part sends, one too large and one that is no text end the part", async () => {
	for (const message of [
		{ t: "ask", text: "hello" },
		{ t: "add", id: 1, kind: "kg", vals: {}, owner: true },
		`"${"x".repeat(FRAME_LIMITS.messageBytes)}"`,
	]) {
		const page = await setup();
		await page.open().send(message);
		expect(page.seen.ends).toEqual(["message"]);
	}
	const page = await setup();
	await page.open().raw({ t: "height", px: 100 });
	expect(page.seen.ends).toEqual(["message"]);
});

const { perSecond, burst } = FRAME_LIMITS;
/** Each height another one than before: the page hears of none twice. */
const heights = (count: number) =>
	Array.from({ length: count }, (_, n) => ({ t: "height", px: 100 + (n % 2) }));

test("what an honest part sends is no flood: a page that stalled, and quick taps", async () => {
	const stalled = await setup();
	// Twelve seconds of a part that keeps its words and grows, read all at once.
	await stalled.open().send(...heights(12 * 8));
	expect(stalled.seen.ends).toEqual([]);

	const tapped = await setup();
	const frame = tapped.open();
	tapped.part.visible(false);
	for (let n = 0; n < 100; n += 1) {
		await frame.press();
		await frame.send(
			{ t: "keep", text: `n${n}` },
			{ t: "height", px: 100 + n },
		);
		tapped.clock.pass(100);
	}
	expect(tapped.seen.ends).toEqual([]);
	expect(tapped.seen.kept).toHaveLength(100);
});

test("a flood ends the part, all at once or drop by drop", async () => {
	const page = await setup();
	const frame = page.open();
	await frame.send(...heights(burst));
	expect(page.seen.ends).toEqual([]);
	await frame.send(...heights(1));
	expect(page.seen.ends).toEqual(["flood"]);
	expect(page.seen.heights).toHaveLength(burst);

	const steady = await setup();
	const drops = steady.open();
	steady.part.visible(false);
	let seconds = 0;
	while (steady.seen.ends.length === 0 && seconds < 60) {
		await drops.send(...heights(perSecond * 2));
		steady.clock.pass(1_000);
		seconds += 1;
	}
	expect(steady.seen.ends).toEqual(["flood"]);
	expect(seconds).toBeLessThanOrEqual(burst / perSecond + 1);
});

test("an `<iframe>` without its two attributes, or with another word in them, hosts nothing", async () => {
	const right = { sandbox: "allow-scripts", referrerpolicy: "no-referrer" };
	for (const [wrong, name] of [
		[{ ...right, sandbox: "allow-scripts allow-same-origin" }, "sandbox"],
		[{ ...right, sandbox: "" }, "sandbox"],
		[{ referrerpolicy: "no-referrer" }, "sandbox"],
		[{ sandbox: "allow-scripts" }, "referrerpolicy"],
		[{ ...right, referrerpolicy: "origin" }, "referrerpolicy"],
	] as const)
		await expect(hostSetup({ attributes: wrong })).rejects.toThrow(name);
});

test("an `<iframe>` with a foreign attribute hosts nothing: the code reads some, and others give it rights", async () => {
	const right = { sandbox: "allow-scripts", referrerpolicy: "no-referrer" };
	for (const name of ["name", "allow", "srcdoc", "allowfullscreen", "data-id"])
		await expect(
			hostSetup({ attributes: { ...right, src: "x", title: "x", [name]: "" } }),
		).rejects.toThrow(`"${name}"`);
	const page = await setup({
		attributes: {
			...right,
			...{ src: "x", title: "x", id: "x", class: "x", style: "height:9px" },
		},
	});
	page.open();
	expect(page.seen.ready).toBe(1);
});

test("new data and a new look go out while it lives; too much data ends it", async () => {
	const page = await setup();
	const frame = page.open();
	page.part.data({});
	page.part.look({ ...look, night: true });
	await arrive();
	expect(frame.got).toEqual([
		{ t: "data", data: {} },
		{ t: "look", look: { ...look, night: true } },
	]);
	const large = { ...answer("r1", "kg"), text: "x".repeat(3 * 1024 * 1024) };
	page.part.data({ kg_all: large });
	expect(page.seen.ends).toEqual(["data"]);
});

test("a page that goes away ends the bridge without a word", async () => {
	const page = await setup();
	page.open();
	page.part.close();
	page.load();
	page.clock.pass(60_000);
	expect(page.seen.ends).toEqual([]);
	expect(page.loads.size + page.listening()).toBe(0);
});

test("without a pass of this page there is no part, whatever the caller says", () => {
	for (const pass of [undefined, true, { ok: true }, {}])
		expect(() =>
			hostPart({ pass: pass as unknown as FramePass } as HostedPartOptions),
		).toThrow("no frame was shown to hold");
});

test("a part that touches its own address is over", async () => {
	const page = await setup();
	await page.open().send({ t: "moved" });
	expect(page.seen.ends).toEqual(["moved"]);
});

test("a part that keeps the page waiting is over; a slow page and a process of its own are none", async () => {
	const { mostMs, windowMs } = BURDEN;
	const world = async () => {
		const page = await setup();
		const frame = page.open();
		return {
			...page,
			waited: (duration: number) =>
				page.state.told?.({ getEntries: () => [{ duration }] }),
			busy: (ms: number) => frame.send({ t: "busy", ms }),
			pong: (n: number) => frame.send({ t: "pong", n }),
		};
	};
	// The page was slow by itself, or for a neighbour.
	const slow = await world();
	slow.waited(mostMs * 2);
	await slow.busy(mostMs / 2);
	expect(slow.seen.ends).toEqual([]);
	// The part has a process of its own: nobody waits for it.
	const apart = await world();
	await apart.busy(mostMs * 2);
	apart.waited(mostMs / 2);
	expect(apart.seen.ends).toEqual([]);
	// Both, but with pauses.
	const paused = await world();
	expect<number>(FRAME_LIMITS.pingMs).toBe(windowMs / 2);
	for (let n = 1; n < 7; n += 1) {
		paused.waited(mostMs / 2);
		await paused.busy(mostMs / 2);
		paused.clock.pass(FRAME_LIMITS.pingMs);
		await paused.pong(n);
	}
	expect(paused.seen.ends).toEqual([]);

	const heavy = await world();
	for (let n = 0; n < 3; n += 1) {
		heavy.waited(1_800);
		await heavy.busy(1_800);
	}
	expect(heavy.seen.ends).toEqual([]);
	heavy.waited(1_800);
	await heavy.busy(1_800);
	expect(heavy.seen.ends).toEqual(["heavy"]);
	expect(heavy.state.told).toBeUndefined();

	// Out of sight it is nobody's burden.
	const hidden = await world();
	hidden.part.visible(false);
	hidden.waited(mostMs * 2);
	await hidden.busy(mostMs * 2);
	expect(hidden.seen.ends).toEqual([]);
});
