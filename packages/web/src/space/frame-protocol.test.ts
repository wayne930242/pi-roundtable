import { expect, test } from "bun:test";
import {
	clampHeight,
	FRAME_LIMITS,
	type FromFrame,
	type Look,
	rateLimit,
	readFromFrame,
	readToFrame,
	type ToFrame,
	writeToFrame,
} from "./frame-protocol.ts";

const look: Look = {
	night: true,
	width: 390,
	lang: "zh-Hant-TW",
	tokens: { "--bg": "#111", "--font": 'system-ui, "Noto Sans"' },
};
const answer = {
	name: "Weight",
	value: 71.2,
	text: "71.2",
	at: null,
	when: "",
	rows: [],
};
const bad = (read: ReturnType<typeof readFromFrame>) =>
	read.ok ? "taken" : read.bad;
const badText = (message: unknown) =>
	bad(readFromFrame(JSON.stringify(message)));

const GOOD: FromFrame[] = [
	{ t: "height", px: 200 },
	{ t: "keep", text: "half a sentence" },
	{ t: "add", id: 1, kind: "kg", vals: { kg: 71.2, note: "", done: false } },
	{ t: "change", id: 2, record: "0b7e", version: 3, vals: {} },
	{ t: "error", text: "x is not defined", line: 3 },
	{ t: "error", text: "x is not defined" },
	{ t: "hand", hand: "0b7e0b7e-0b7e-4b7e-8b7e-0b7e0b7e0b7e", did: "key" },
	{ t: "busy", ms: 1_800 },
	{ t: "moved" },
	{ t: "escape" },
	{ t: "pong", n: 4 },
];

test("each message of a frame is taken as it is", () => {
	for (const message of GOOD)
		expect(readFromFrame(JSON.stringify(message))).toEqual({
			ok: true,
			message,
		});
});

test("a missing key, a key too many, and a value of another type are refused, for every message", () => {
	for (const message of GOOD) {
		expect(badText({ ...message, more: 1 })).toBe("bad_shape");
		for (const key of Object.keys(message)) {
			const { [key]: value, ...rest } = message as Record<string, unknown>;
			if (key !== "line")
				expect([key, badText(rest)]).toEqual([key, "bad_shape"]);
			const other = typeof value === "object" ? "text" : { a: [] };
			expect(badText({ ...message, [key]: other })).toBe("bad_shape");
			expect(badText({ ...message, [key]: null })).toBe("bad_shape");
		}
	}
	for (const t of ["ready", "init", "constructor", "__proto__", "toString"])
		expect([t, badText({ t })]).toEqual([t, "bad_shape"]);
});

test("only JSON text is read at all", () => {
	for (const value of [
		undefined,
		null,
		1,
		{},
		{ t: "escape" },
		new ArrayBuffer(8),
	])
		expect(bad(readFromFrame(value))).toBe("not_text");
	expect(bad(readFromFrame("{"))).toBe("bad_json");
	for (const text of ["null", "[]", "1", '"escape"'])
		expect(bad(readFromFrame(text))).toBe("bad_shape");
});

test("sizes are bytes, not characters", () => {
	const chars = (count: number) => "\u5b57".repeat(count);
	const room = Math.floor(FRAME_LIMITS.keepBytes / 3);
	expect(badText({ t: "keep", text: chars(room) })).toBe("taken");
	expect(badText({ t: "keep", text: chars(room + 1) })).toBe("bad_shape");
	const add = (text: string) =>
		badText({ t: "add", id: 1, kind: "kg", vals: { note: text } });
	expect(add(chars(FRAME_LIMITS.valsBytes / 3 - 10))).toBe("taken");
	expect(add(chars(FRAME_LIMITS.valsBytes / 3))).toBe("bad_shape");
	expect(add(chars(FRAME_LIMITS.messageBytes / 3))).toBe("too_large");
});

test("numbers and names that are none are refused", () => {
	const hand = "0b7e0b7e-0b7e-4b7e-8b7e-0b7e0b7e0b7e";
	expect(badText({ t: "hand", hand, did: "press" })).toBe("bad_shape");
	expect(badText({ t: "hand", hand: "", did: "up" })).toBe("bad_shape");
	for (const px of [-1, 1.5, 2 ** 60, "200"])
		expect(badText({ t: "height", px })).toBe("bad_shape");
	const add = (kind: unknown, vals: unknown) =>
		badText({ t: "add", id: 1, kind, vals });
	for (const kind of ["", "Kg", "../x", "a".repeat(33), 1])
		expect(add(kind, {})).toBe("bad_shape");
	for (const vals of [[], { "a b": 1 }, { a: null }, { a: [1] }, { a: {} }])
		expect(add("kg", vals)).toBe("bad_shape");
	expect(
		add(
			"kg",
			Object.fromEntries(
				Array.from({ length: FRAME_LIMITS.vals + 1 }, (_, i) => [`f${i}`, 1]),
			),
		),
	).toBe("bad_shape");
});

const SENT: ToFrame[] = [
	{
		t: "init",
		data: { kg_last: answer },
		look,
		can: { add: true, change: false },
		kept: "half",
		hand: "0b7e0b7e-0b7e-4b7e-8b7e-0b7e0b7e0b7e",
	},
	{ t: "data", data: {} },
	{ t: "look", look },
	{ t: "done", id: 1, ok: false, say: "It is too high." },
	{ t: "ping", n: 1 },
];

test("what the page sends is checked the same way before it goes out", () => {
	for (const message of SENT) {
		expect(readToFrame(writeToFrame(message))).toEqual({ ok: true, message });
		for (const key of Object.keys(message)) {
			const { [key]: _gone, ...rest } = message as Record<string, unknown>;
			if (key === "kept" || key === "say") continue;
			expect([key, readToFrame(JSON.stringify(rest)).ok]).toEqual([key, false]);
		}
	}
	expect(() => writeToFrame({ t: "ping", n: -1 })).toThrow(/"ping".*bad_shape/);
	const rows = { ...answer, text: "x".repeat(FRAME_LIMITS.dataBytes) };
	expect(() => writeToFrame({ t: "data", data: { kg: rows } })).toThrow(
		/too_large/,
	);
});

test("a colour that could load something, or a name that is no token, does not go out", () => {
	for (const tokens of [
		{ "--bg": "url(https://a.example)" },
		{ "--bg": "red;background:blue" },
		{ "--bg": "\\75rl(x)" },
		{ "--other": "red" },
	])
		expect(() =>
			writeToFrame({ t: "look", look: { ...look, tokens } as Look }),
		).toThrow(/bad_shape/);
});

test("so many may come at once, and so many a second after that", () => {
	let at = 0;
	const rate = rateLimit({ perSecond: 2, burst: 5 }, () => at);
	const taken = (count: number) =>
		Array.from({ length: count }, () => rate.take()).filter(Boolean).length;
	expect(taken(7)).toBe(5);
	at = 499;
	expect(taken(1)).toBe(0);
	at = 1_000;
	expect(taken(7)).toBe(2);
	// A long silence saves up no more than one burst.
	at = 60_000;
	expect(taken(7)).toBe(5);
});

test("the page keeps a height within its bounds", () => {
	expect([0, 80, 200.2, 5_000].map(clampHeight)).toEqual([80, 80, 201, 900]);
});
