import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	FRAME_LIMITS,
	type FromFrame,
	type Look,
	READY,
	readToFrame,
	type ToFrame,
} from "../frame-protocol.ts";
import {
	type FrameMessage,
	type FrameWrite,
	type HostedPart,
	hostPart,
	pressedIn,
	REFUSED,
	type WriteAnswer,
} from "./host.ts";
import type { QueryAnswer } from "./shapes.ts";

const look: Look = { night: false, width: 390, lang: "en", tokens: {} };
const answer = (id: string, kind: string): QueryAnswer => ({
	name: "Weight",
	value: 71,
	text: "71",
	at: null,
	when: "",
	rows: [
		{
			id,
			kind,
			at: "2026-12-01T08:00:00Z",
			when: "Dec 1",
			text: "71",
			value: 71,
			vals: { kg: 71 },
			version: 1,
		},
	],
});

/** Time that passes only when told to. */
function handClock() {
	let at = 0;
	let timers: { due: number; work: () => void }[] = [];
	return {
		now: () => at,
		after(ms: number, work: () => void) {
			const timer = { due: at + ms, work };
			timers.push(timer);
			return () => {
				timers = timers.filter((one) => one !== timer);
			};
		},
		pass(ms: number) {
			const until = at + ms;
			for (;;) {
				const next = timers
					.filter(({ due }) => due <= until)
					.sort((a, b) => a.due - b.due)[0];
				if (!next) break;
				at = Math.max(at, next.due);
				timers = timers.filter((one) => one !== next);
				next.work();
			}
			at = until;
		},
		/** The machine slept: the timers are late. */
		sleep(ms: number) {
			at += ms;
			this.pass(0);
		},
	};
}

/** Lets the messages of a port arrive. */
const arrive = () => Bun.sleep(5);

function setup(write?: (write: FrameWrite) => Promise<WriteAnswer>) {
	const clock = handClock();
	const loads = new Set<() => void>();
	const listeners = new Set<(event: FrameMessage) => void>();
	const seen = {
		heights: [] as number[],
		kept: [] as string[],
		errors: [] as [string, number | undefined][],
		ends: [] as string[],
		writes: [] as FrameWrite[],
		escapes: 0,
		ready: 0,
	};
	const posted: { text: string; targetOrigin: string; port: MessagePort }[] =
		[];
	const contentWindow = {
		postMessage(
			text: string,
			{
				targetOrigin,
				transfer,
			}: { targetOrigin: string; transfer: MessagePort[] },
		) {
			const [port] = transfer;
			if (!port) throw new Error("no port");
			posted.push({ text, targetOrigin, port });
		},
	};
	const state = { pressed: true, data: { kg_all: answer("r1", "kg") } };
	const part = hostPart({
		frame: {
			contentWindow,
			addEventListener: (_type, listener) => loads.add(listener),
			removeEventListener: (_type, listener) => loads.delete(listener),
		},
		page: {
			addEventListener: (_type, listener) => listeners.add(listener),
			removeEventListener: (_type, listener) => listeners.delete(listener),
		},
		start: () => ({ data: state.data, look, can: { add: true, change: true } }),
		adds: ["kg"],
		changes: ["kg"],
		pressed: () => state.pressed,
		write: async (words) => {
			seen.writes.push(words);
			return (await write?.(words)) ?? { ok: true };
		},
		onReady: () => {
			seen.ready += 1;
		},
		onHeight: (px) => seen.heights.push(px),
		onKeep: (text) => seen.kept.push(text),
		onError: (text, line) => seen.errors.push([text, line]),
		onEscape: () => {
			seen.escapes += 1;
		},
		onEnd: (reason) => seen.ends.push(reason),
		clock,
	});
	parts.push(part);
	const load = () => {
		for (const listener of [...loads]) listener();
	};
	const say = (event: Partial<FrameMessage> = {}) => {
		for (const listener of [...listeners])
			listener({
				source: contentWindow,
				origin: "null",
				data: READY,
				...event,
			});
	};
	const open = () => {
		load();
		say();
		const port = posted[0]?.port;
		if (!port) throw new Error("the page sent no port");
		const got: ToFrame[] = [];
		port.onmessage = (event: { data: unknown }) => {
			const read = readToFrame(event.data);
			if (read.ok) got.push(read.message);
		};
		return {
			got,
			send: async (...messages: (FromFrame | string | object)[]) => {
				for (const message of messages)
					port.postMessage(
						typeof message === "string" ? message : JSON.stringify(message),
					);
				await arrive();
			},
			raw: async (data: unknown) => {
				port.postMessage(data);
				await arrive();
			},
		};
	};
	return {
		part,
		clock,
		seen,
		posted,
		state,
		load,
		say,
		open,
		loads,
		listeners,
	};
}
const parts: HostedPart[] = [];
beforeEach(() => {
	parts.length = 0;
});
afterEach(() => {
	for (const part of parts) part.close();
});

test("the frame's own window, with an opaque origin, gets one port and its data", () => {
	const page = setup();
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

test("`ready` may come before the load it belongs to, and is answered after it", () => {
	const page = setup();
	page.say();
	expect(page.posted).toHaveLength(0);
	page.load();
	expect(page.posted).toHaveLength(1);
});

test("another window and another origin get no answer and end nothing", () => {
	const page = setup();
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

test("a first word that is not `ready`, and any word to the window after it, end the part", () => {
	for (const data of ['{"t":"height","px":1}', { t: "ready" }, undefined]) {
		const page = setup();
		page.load();
		page.say({ data });
		expect(page.seen.ends).toEqual(["message"]);
		expect(page.posted).toHaveLength(0);
	}
	const page = setup();
	page.open();
	page.say();
	expect(page.posted).toHaveLength(1);
	expect(page.seen.ends).toEqual(["message"]);
});

test("a second load ends the part, closes its port and stops listening", async () => {
	const page = setup();
	const frame = page.open();
	page.load();
	expect(page.seen.ends).toEqual(["moved"]);
	await frame.send({ t: "height", px: 100 });
	expect(page.seen.heights).toEqual([]);
	expect(page.loads.size + page.listeners.size).toBe(0);
	page.clock.pass(60_000);
	expect(page.seen.ends).toEqual(["moved"]);
});

test("a second load before the handshake ends it too, and nothing is given to the new document", () => {
	const page = setup();
	page.load();
	page.load();
	page.say();
	expect(page.seen.ends).toEqual(["moved"]);
	expect(page.posted).toHaveLength(0);
});

test("a frame that is not ready in five seconds is over", () => {
	const page = setup();
	page.load();
	page.clock.pass(FRAME_LIMITS.readyMs - 1);
	expect(page.seen.ends).toEqual([]);
	page.clock.pass(1);
	expect(page.seen.ends).toEqual(["silent"]);
});

test("each ping is answered within three seconds, or the part is over", async () => {
	const page = setup();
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
	const early = setup();
	await early.open().send({ t: "pong", n: 1 });
	expect(early.seen.ends).toEqual(["message"]);
	const page = setup();
	const frame = page.open();
	page.clock.pass(FRAME_LIMITS.pingMs);
	await frame.send({ t: "pong", n: 1 });
	page.clock.pass(FRAME_LIMITS.pingMs);
	await frame.send({ t: "pong", n: 1 });
	page.clock.pass(FRAME_LIMITS.pongMs);
	expect(page.seen.ends).toEqual(["stuck"]);
});

test("a part out of sight is not asked, and a machine that slept asks once more", async () => {
	const page = setup();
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
	const page = setup();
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
		const page = setup();
		await page.open().send(message);
		expect(page.seen.ends).toEqual(["message"]);
	}
	const page = setup();
	await page.open().raw({ t: "height", px: 100 });
	expect(page.seen.ends).toEqual(["message"]);
});

test("more than twenty messages in a second end the part", async () => {
	const page = setup();
	const frame = page.open();
	const heights = Array.from({ length: FRAME_LIMITS.perSecond }, () => ({
		t: "height",
		px: 100,
	}));
	await frame.send(...heights);
	expect(page.seen.ends).toEqual([]);
	page.clock.pass(1_000);
	await frame.send(...heights);
	expect(page.seen.ends).toEqual([]);
	await frame.send({ t: "height", px: 100 });
	expect(page.seen.ends).toEqual(["flood"]);
	expect(page.seen.heights).toHaveLength(2 * FRAME_LIMITS.perSecond);
});

const add = (id: number, kind = "kg"): FromFrame => ({
	t: "add",
	id,
	kind,
	vals: { kg: 71 },
});

test("a write goes on only while a person presses in the part", async () => {
	const page = setup();
	const frame = page.open();
	page.state.pressed = false;
	await frame.send(add(1));
	expect(page.seen.writes).toEqual([]);
	expect(frame.got).toEqual([
		{ t: "done", id: 1, ok: false, say: REFUSED.press },
	]);
	page.state.pressed = true;
	await frame.send(add(2));
	expect(page.seen.writes).toEqual([
		{ do: "add", kind: "kg", vals: { kg: 71 } },
	]);
	expect(frame.got.at(-1)).toEqual({ t: "done", id: 2, ok: true });
});

test("where the browser vouches for the sender, a press beside the part is no press in it", () => {
	const real = globalThis.MessageChannel;
	const said: string[] = [];
	const port1 = {
		onmessage: null as ((event: object) => void) | null,
		postMessage: (text: string) => said.push(text),
		close: () => undefined,
	};
	globalThis.MessageChannel = class {
		port1 = port1;
		port2 = {};
	} as unknown as typeof MessageChannel;
	try {
		const page = setup();
		page.load();
		page.say();
		const send = (id: number, userActivation: object | null) =>
			port1.onmessage?.({ data: JSON.stringify(add(id)), userActivation });
		// The page takes it for a press in each case: the code took the focus after one beside it.
		send(1, { isActive: false, hasBeenActive: false });
		send(2, null);
		expect(page.seen.writes).toEqual([]);
		expect(said.map((text) => JSON.parse(text).say)).toEqual([
			REFUSED.press,
			REFUSED.press,
		]);
		send(3, { isActive: true, hasBeenActive: true });
		expect(page.seen.writes).toHaveLength(1);
	} finally {
		globalThis.MessageChannel = real;
	}
});

test("one write at a time, and the answer carries its sentence", async () => {
	let answerIt: (answer: WriteAnswer) => void = () => undefined;
	const page = setup(
		() =>
			new Promise((resolve) => {
				answerIt = resolve;
			}),
	);
	const frame = page.open();
	await frame.send(add(1), add(2));
	expect(page.seen.writes).toHaveLength(1);
	expect(frame.got).toEqual([
		{ t: "done", id: 2, ok: false, say: REFUSED.busy },
	]);
	answerIt({ ok: false, say: "It is too high." });
	await arrive();
	expect(frame.got.at(-1)).toEqual({
		t: "done",
		id: 1,
		ok: false,
		say: "It is too high.",
	});
});

test("a write that failed frees the place for the next", async () => {
	const page = setup(() => Promise.reject(new Error("no network")));
	const frame = page.open();
	await frame.send(add(1));
	await frame.send(add(2));
	expect(page.seen.writes).toHaveLength(2);
	expect(frame.got).toEqual([
		{ t: "done", id: 1, ok: false },
		{ t: "done", id: 2, ok: false },
	]);
});

test("only a declared kind is added to, and only a record the part was shown is changed", async () => {
	const page = setup();
	const frame = page.open();
	const change = (id: number, record: string): FromFrame => ({
		t: "change",
		id,
		record,
		version: 1,
		vals: { kg: 70 },
	});
	await frame.send(add(1, "bp"), change(2, "r2"));
	expect(page.seen.writes).toEqual([]);
	await frame.send(change(3, "r1"));
	expect(page.seen.writes).toEqual([
		{ do: "change", record: "r1", version: 1, vals: { kg: 70 } },
	]);
	page.part.data({ bp_all: answer("r3", "bp") });
	await frame.send(change(4, "r1"), change(5, "r3"));
	expect(page.seen.writes).toHaveLength(1);
	expect(
		frame.got.flatMap((message) =>
			message.t === "done" && message.say === REFUSED.kind ? [message.id] : [],
		),
	).toEqual([1, 2, 4, 5]);
});

test("new data and a new look go out while it lives; too much data ends it", async () => {
	const page = setup();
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

test("a page that goes away ends the bridge without a word", () => {
	const page = setup();
	page.open();
	page.part.close();
	page.load();
	page.clock.pass(60_000);
	expect(page.seen.ends).toEqual([]);
	expect(page.loads.size + page.listeners.size).toBe(0);
});

test("a press counts only with the focus in this frame", () => {
	const frame = {};
	const pressed = (activeElement: unknown, isActive?: boolean) =>
		pressedIn(
			frame,
			{ activeElement },
			isActive === undefined ? {} : { userActivation: { isActive } },
		)();
	expect(pressed(frame, true)).toBe(true);
	expect(pressed(frame, false)).toBe(false);
	expect(pressed({}, true)).toBe(false);
	expect(pressed(frame)).toBe(false);
});
