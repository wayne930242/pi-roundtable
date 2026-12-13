import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnProgress } from "pi-roundtable";
import { workerProgress } from "../worker/pi-progress.ts";
import { listenBroker } from "./broker.ts";
import { PiSandboxBroker } from "./pi-broker.ts";
import { bound, post } from "./testing/pi-broker-fixture.ts";

const next = () => new Request("http://broker/worker/next");
const result = { ok: true as const, text: "done", files: [] };
const start = {
	turnId: "one",
	seq: 1,
	call: 1,
	phase: "start",
	category: "shell",
};
const path = "/worker/progress";
function begin(
	broker: PiSandboxBroker,
	turnId: string,
	progress?: (event: TurnProgress) => void,
) {
	const binding = bound(broker);
	const done = broker.execute(
		{
			turnId,
			author: { id: "a", name: "A" },
			text: "private",
			memory: "",
			thinking: "low",
			images: [],
		},
		binding.controller.signal,
		progress,
	);
	return { ...binding, done };
}
function fixture() {
	return new PiSandboxBroker({ model: "model", oauthToken: () => "unused" });
}

test("worker sends only fixed categories and counters over the socket, matching parallel ends in reverse order", async () => {
	const broker = fixture();
	const events: TurnProgress[] = [];
	const bodies: unknown[] = [];
	const dir = mkdtempSync(join(tmpdir(), "pi-progress-"));
	const unix = join(dir, "broker.sock");
	const listener = await listenBroker(
		unix,
		async (request) => {
			bodies.push(await request.clone().json());
			return broker.handle(request);
		},
		{ stream: true },
	);
	const turn = begin(broker, "one", (event) => {
		events.push(event);
		if (events.length === 1) throw new Error("surface offline");
		return Promise.reject(new Error("async failure"));
	});
	const worker = workerProgress("one", unix);
	try {
		await broker.handle(next());
		const names = [
			"bash",
			"web_search",
			"fetch_content",
			"image_generate",
			"gif_search",
			"read_attachment",
			"youtube_search",
			"read",
			"edit",
			"write",
			"constructor",
			"__proto__",
			"private name",
		];
		const categories = [
			"shell",
			"search",
			"fetch",
			"image",
			"gif",
			"attachment",
			"gif",
			"shell",
			"shell",
			"shell",
			"other",
			"other",
			"other",
		];
		const tools = names.map((toolName, i) => ({
			toolName,
			toolCallId: `secret-${i}`,
			args: { url: "private URL" },
			result: "private result",
		}));
		for (const tool of tools)
			worker.record({ ...tool, type: "tool_execution_start" });
		for (const tool of tools.toReversed())
			worker.record({
				...tool,
				type: "tool_execution_end",
				isError: tool.toolName === "bash",
			});
		const n = tools.length;
		const until = Date.now() + 2500;
		while (events.length < 2 * n && Date.now() < until) await Bun.sleep(5);
		expect(events).toHaveLength(2 * n);
		const ids = new Set<string>();
		for (let i = 0; i < n; i++) {
			const end = 2 * n - i - 1;
			const fields = { turnId: "one", call: i + 1, category: categories[i] };
			expect(bodies[i]).toEqual({ ...fields, seq: i + 1, phase: "start" });
			expect(bodies[end]).toEqual({
				...fields,
				seq: end + 1,
				phase: "end",
				ok: i !== 0,
			});
			const event = events[i];
			if (event?.type !== "tool_start") throw new Error("missing start");
			ids.add(event.id);
			const tool =
				[...names.slice(0, 6), "gif_search", "bash", "bash", "bash"][i] ??
				"unknown";
			expect(event).toEqual({ type: "tool_start", id: event.id, tool });
			expect(events[end]).toEqual({
				type: "tool_end",
				id: event.id,
				tool,
				ok: i !== 0,
			});
		}
		expect(ids.size).toBe(n);
		expect(JSON.stringify(events)).not.toMatch(/secret|private/);
		await broker.handle(post("/worker/result", { turnId: "one", result }));
		expect(await turn.done).toEqual(result);
	} finally {
		worker.close();
		turn.controller.abort();
		await turn.done.catch(() => {});
		turn.release();
		await listener.stop(true);
		rmSync(dir, { recursive: true, force: true });
	}
});

test("only a delivered, opted-in turn accepts bounded ordered progress; abort closes active calls before reuse", async () => {
	const broker = fixture();
	const events: TurnProgress[] = [];
	const send = (event: TurnProgress) => events.push(event);
	const first = begin(broker, "one", send);
	const attempt = async (body: unknown) =>
		(await broker.handle(post(path, body))).ok;
	expect(await attempt(start)).toBe(false);
	await broker.handle(next());
	for (const patch of [
		{ turnId: "two" },
		{ channel: "other" },
		{ category: "constructor" },
		{ seq: 2 },
		{ seq: 0 },
		{ call: 1.5 },
		{ call: 129 },
		{ ok: true },
		{ phase: "end", ok: false },
		{ preview: "x".repeat(3000) },
	])
		expect(await attempt({ ...start, ...patch })).toBe(false);
	expect(events).toEqual([]);
	expect(await attempt(start)).toBe(true);
	expect(await attempt(start)).toBe(false);
	const end = { ...start, phase: "end", seq: 2, ok: true };
	expect(await attempt({ ...end, category: "other" })).toBe(false);
	expect(await attempt({ ...end, ok: 1 })).toBe(false);
	const stalled = broker.handle(
		new Request(`http://broker${path}`, {
			method: "POST",
			body: new ReadableStream(),
		}),
	);
	first.controller.abort();
	await expect(first.done).rejects.toThrow("cancelled");
	first.release();
	const second = begin(broker, "two", send);
	await broker.handle(next());
	expect((await stalled).ok).toBe(false);
	expect(await attempt(end)).toBe(false);
	expect(events).toHaveLength(2);
	expect(events[1]).toMatchObject({ type: "tool_end", ok: false });
	expect(await attempt({ ...start, turnId: "two" })).toBe(true);
	await broker.handle(post("/worker/result", { turnId: "two", result }));
	expect(await second.done).toEqual(result);
	expect(events).toHaveLength(4);
	expect(events[3]).toMatchObject({ type: "tool_end", ok: false });
	expect(await attempt({ ...end, turnId: "two" })).toBe(false);
	second.release();
	const third = begin(broker, "one");
	await broker.handle(next());
	expect(await attempt(start)).toBe(false);
	await broker.handle(post("/worker/result", { turnId: "one", result }));
	expect(await third.done).toEqual(result);
	third.release();
});

test("excess progress cannot spend the terminal response budget", async () => {
	const broker = fixture();
	const events: TurnProgress[] = [];
	const turn = begin(broker, "one", (event) => events.push(event));
	await broker.handle(next());
	for (let call = 1; call <= 128; call++) {
		const seq = call * 2;
		await broker.handle(post(path, { ...start, seq: seq - 1, call }));
		await broker.handle(
			post(path, { ...start, seq, call, phase: "end", ok: true }),
		);
	}
	expect(events).toHaveLength(256);
	expect(
		(await broker.handle(post(path, { ...start, seq: 257, call: 129 }))).status,
	).toBe(429);
	await broker.handle(post("/worker/result", { turnId: "one", result }));
	expect(await turn.done).toEqual(result);
	turn.release();
});
