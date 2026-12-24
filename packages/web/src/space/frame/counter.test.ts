import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

type Tick = () => void;
type CountTurns = (
	taken: { apply: typeof Reflect.apply; now(): number; post: () => void },
	loopMs: number,
	onStray: () => void,
	onBusy: (ms: number) => void,
) => Tick;
const text = readFileSync(new URL("./counter.js", import.meta.url), "utf8");

/** The counter as the frame has it, with a clock that moves only when told to. */
function counter() {
	const seen = { busy: [] as number[], strays: 0 };
	const place = { href: "about:srcdoc" };
	const lane = { port1: { onmessage: () => {} }, port2: {} };
	let at = 1;
	const make = new Function(
		"location",
		"window",
		"MessageChannel",
		`${text}\nreturn countTurns;`,
	)(place, { queueMicrotask }, function MessageChannel() {
		return lane;
	}) as CountTurns;
	const tick = make(
		{ apply: Reflect.apply, now: () => at, post: () => {} },
		2_000,
		() => {
			seen.strays += 1;
		},
		(ms) => seen.busy.push(ms),
	);
	/** One turn of the browser in which the code calls something, and that takes so long. */
	const turn = async (ms: number, calls = 1) => {
		for (let n = 0; n < calls; n += 1) tick();
		at += ms;
		await pause();
	};
	/** The code is through, and the browser gets its turn. */
	const pause = async () => {
		await Promise.resolve();
		lane.port1.onmessage();
	};
	const rest = (ms: number) => {
		at += ms;
	};
	return { seen, place, tick, turn, pause, rest };
}

test("the work of the code is told in pieces, and the time between its turns is not", async () => {
	const { seen, turn, rest } = counter();
	for (let n = 0; n < 4; n += 1) {
		await turn(200);
		// The page's own work, or none.
		rest(5_000);
	}
	expect(seen.busy).toEqual([600]);
	await turn(1_800);
	expect(seen.busy).toEqual([600, 2_000]);
});

test("one long call after many short ones is seen as well", async () => {
	const { seen, turn } = counter();
	await turn(0, 5_000);
	await turn(1_800);
	expect(seen.busy).toEqual([1_800]);
});

test("a loop ends after two seconds without a pause, and at once at another address", async () => {
	const { seen, place, tick, pause, rest } = counter();
	tick();
	rest(2_001);
	expect(() => {
		for (let n = 0; n < 200; n += 1) tick();
	}).toThrow("two seconds");
	await pause();
	tick();
	place.href = "about:srcdoc#words";
	expect(tick).toThrow("its own address");
	expect(seen.strays).toBe(1);
});
