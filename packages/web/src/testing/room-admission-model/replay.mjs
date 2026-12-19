// Strict by default. Only --baseline accepts the exact losses on edcff5bc.
import { equal, deepStrictEqual as same } from "node:assert/strict";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { controls, crossings } from "./crossings.mjs";
import { drain, other, room, run } from "./route.mjs";

const {
	values: { baseline, historical },
} = parseArgs({
	options: { baseline: { type: "boolean" }, historical: { type: "string" } },
});
if (historical) {
	equal(baseline, undefined);
	equal(["18dc480e", "c5b21369"].includes(historical), true);
}
const gate = ["gate:1", "refused:gated", "gate:0"];
const notice = [["a", room, false]];
const cases = new Set();
const failed = [];
// The desk and host owe separate histories. Neither stream is a clock for the other.
function streams(frames) {
	return [
		frames.filter((x) => x.startsWith("post:") || x.startsWith("card:")),
		frames.filter((x) => !x.startsWith("post:") && !x.startsWith("card:")),
	];
}
function check(name, actual, expected, previous = expected) {
	equal(cases.has(name), false);
	cases.add(name);
	if (historical || baseline) same(actual, previous, name);
	if (!isDeepStrictEqual(actual, expected)) {
		console.log(
			`${name}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`,
		);
		failed.push(name);
	}
}

async function follow(a, ask) {
	ask();
	await a.send("subscribe");
	same(a.frames.splice(0), ["prompt:open", "activity"]);
	equal(a.ready(), true);
}
async function refuse(a) {
	a.gate(true);
	await a.send("unsubscribe");
	same(a.frames, gate.slice(0, 2));
	equal(a.c.gated, true);
	equal(a.member(), true);
}
async function lift(a) {
	a.gate(false);
	await a.send("visibility");
	equal(a.c.gated, false);
	equal(a.member(), true);
}

// Literal regression and single-variable control. Do not substitute registry
// handlers for route.message: the loss happens before handler dispatch.
for (const before of [true, false]) {
	await run(async ({ a, ask, refresh, post, reads, notices }) => {
		await follow(a, ask);
		let grant;
		if (before) grant = await refresh();
		await refuse(a);
		if (!before) grant = await refresh();
		await lift(a);
		await post();
		equal(a.ready(), false);
		same(a.frames, gate);
		await grant();
		equal(a.ready(), true);
		equal(a.member(), true);
		equal(reads.length, 2);
		same(notices, []);
		console.log(
			`refresh ${before ? "before leave" : "after refusal"}: ${JSON.stringify(a.frames)}, member=true, readable=true`,
		);
		const expected = [["post:new"], ["prompt:open"]];
		check(
			before ? "pending-at-intake" : "pending-after-refusal",
			streams(a.frames.slice(3)),
			expected,
			before && !historical ? [[], []] : expected,
		);
	});
}

if (!historical) {
	for (const replace of [
		"none",
		"before-leave",
		"after-refusal",
		"after-post",
	]) {
		for (const oldFirst of replace === "none" ? [false] : [false, true]) {
			for (const allow of [true, false]) {
				await run(async ({ a, ask, refresh, post, notices }) => {
					await a.send("subscribe");
					same(a.frames.splice(0), ["activity"]);
					const first = await refresh();
					let last = first;
					if (replace === "before-leave") last = await refresh();
					await refuse(a);
					// Only the replay can reach this reader: the prompt opened while gated.
					const close = ask();
					if (replace === "after-refusal") last = await refresh();
					await lift(a);
					await post("one");
					if (replace === "after-post") last = await refresh();
					close();
					await post("two");
					if (oldFirst) await first(!allow);
					same(a.frames, gate);
					equal(a.ready(), false);
					equal(a.member(), true);
					same(notices, []);
					await last(allow);
					const settled = [...a.frames];
					if (!oldFirst && last !== first) await first(!allow);
					same(a.frames, settled);
					equal(a.ready(), allow);
					equal(a.member(), allow);
					same(notices, allow ? [] : notice);
					const sends = a.frames.slice(3);
					const actual = streams(sends);
					const expected = allow
						? [
								["post:one", "post:two"],
								["prompt:open", "closed:open"],
							]
						: [[], ["direct"]];
					const prior =
						!allow || replace === "after-refusal"
							? expected
							: replace === "after-post"
								? [["post:two"], ["closed:open"]]
								: [[], []];
					check(
						`${replace}:${oldFirst ? "old-first" : "latest-first"}:${allow}`,
						actual,
						expected,
						prior,
					);
				});
			}
		}
	}
	// Move a single grant across the two publication boundaries. In particular,
	// losing just the replay produces a close without its matching prompt.
	for (const at of ["before-leave", "after-lift", "after-one"]) {
		await run(async ({ a, ask, refresh, post, notices }) => {
			let close;
			await follow(a, () => {
				close = ask();
			});
			const answer = await refresh();
			if (at === "before-leave") await answer();
			await refuse(a);
			await lift(a);
			if (at === "after-lift") await answer();
			await post("one", room, close);
			if (at === "after-one") await answer();
			await post("two");
			equal(a.ready(), true);
			equal(a.member(), true);
			same(notices, []);
			same(a.frames.slice(0, 3), gate);
			const expected = [
				["post:one", "post:two"],
				["prompt:open", "closed:open"],
			];
			const prior =
				at === "before-leave"
					? expected
					: at === "after-lift"
						? [expected[0], ["closed:open"]]
						: [["post:two"], []];
			check(`grant:${at}`, streams(a.frames.slice(3)), expected, prior);
		});
	}
	for (const mode of ["leave", "rejoin", "close", "supersede"]) {
		await run(async ({ a, ask, pause, render, refresh, post, notices }) => {
			let cancel;
			await follow(a, () => {
				cancel = ask("open");
			});
			const finish = await render();
			const grant = await refresh();
			await post("old");
			await refuse(a);
			await lift(a);
			await post("pending");
			cancel();
			same(a.frames, gate);
			const delayed = mode === "supersede" ? pause("login") : undefined;
			const leave = mode === "close" ? a.close() : a.send("unsubscribe");
			if (delayed) delayed.reached();
			else await leave;
			ask("fresh");
			const join =
				mode === "supersede" || mode === "rejoin"
					? a.send("subscribe")
					: undefined;
			await drain();
			if (join) equal(a.member(), false);
			await grant();
			await join;
			await finish();
			if (delayed) {
				await delayed();
				await leave;
			}
			await post();
			same(notices, []);
			check(
				`depart:${mode}`,
				a.frames,
				join ? [...gate, "prompt:fresh", "activity", "post:new"] : gate,
			);
		});
	}
	for (const allow of [true, false]) {
		await run(async ({ a, ask, refresh, post, notices }) => {
			await follow(a, ask);
			const answer = await refresh();
			await refuse(a);
			await answer(allow);
			equal(a.member(), allow);
			same(notices, allow ? [] : notice);
			a.gate(false);
			await a.send("visibility");
			await post();
			check(
				`while-gated:${allow}`,
				a.frames,
				allow ? [...gate, "prompt:open", "post:new"] : gate,
			);
		});
	}
	// Preserve the matching hold, not the old queue, cancelled prompt or renderer.
	await run(async ({ a, ask, render, refresh, post, notices }) => {
		await a.send("subscribe");
		same(a.frames.splice(0), ["activity"]);
		const finish = await render();
		const answer = await refresh();
		await post("old");
		const withdraw = ask("old");
		withdraw();
		await refuse(a);
		ask("current");
		await lift(a);
		await post();
		same(a.frames, gate);
		await answer();
		const beforeFinish = [...a.frames];
		await finish();
		same(
			a.frames,
			beforeFinish,
			"New work must not wait for the obsolete renderer",
		);
		same(notices, []);
		check(
			"old-work",
			streams(beforeFinish.slice(3)),
			[["post:new"], ["prompt:current"]],
			[[], []],
		);
	});
	await run(async ({ a, open, ask, refresh, post }) => {
		await follow(a, ask);
		const b = await open("b");
		await b.send("subscribe");
		same(b.frames.splice(0), ["prompt:open", "activity"]);
		const answer = await refresh();
		await refuse(a);
		await lift(a);
		await a.send("subscribe", other);
		await post("different", other);
		await post();
		same(b.frames, ["post:new"]);
		same(a.frames.splice(0), [...gate, "activity", "post:different"]);
		await answer();
		same(b.frames, ["post:new"]);
		check(
			"independent",
			streams(a.frames),
			[["post:new"], ["prompt:open"]],
			[[], []],
		);
	});
	await controls(check);
}
await crossings((name, actual, expected, old) => {
	const previous =
		historical === "18dc480e" && name.includes("leave-read-") ? expected : old;
	check(name, actual, expected, historical ? previous : expected);
}, historical);
console.log(
	`${cases.size} cases; ${failed.length} counterexamples; ${cases.size - failed.length} controls`,
);
equal(cases.size, historical ? 16 : 50);
if (historical) equal(failed.length, historical === "18dc480e" ? 10 : 14);
else
	equal(
		failed.length,
		baseline ? 10 : 0,
		"An authorized reader must get the open prompt and fresh posts once, in source order",
	);
