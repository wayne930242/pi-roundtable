import { expect, spyOn, test } from "bun:test";
import { type Completions, ConfigError } from "pi-roundtable";
import { askModel, type ModelHost } from "./ask-model.ts";
import { BUILDER } from "./limits.ts";

const words = { system: "private instructions", text: "private request" };
const image = { mimeType: "image/png" as const, data: new Uint8Array([42]) };
const asked = { ...words, image };

function fixture(...faults: Error[]) {
	const stop = new AbortController();
	const log: unknown[] = [];
	const calls: Parameters<Completions["complete"]>[0][] = [];
	const host: ModelHost = {
		model: "example/model",
		signal: stop.signal,
		calls: 0,
		failed: (kind) => log.push(kind),
		picture: (result) => log.push(result),
		completions: {
			async complete(request: Parameters<Completions["complete"]>[0]) {
				calls.push(request);
				const fault = faults.shift();
				if (fault) throw fault;
				return "private answer";
			},
		},
	};
	return { host, calls, stop, log };
}

test("a refused picture gets one words-only call on the same deadline, without logging content", async () => {
	const { host, calls, log } = fixture(new Error("private provider response"));
	expect(await askModel(asked, host)).toBe("private answer");
	expect(calls).toHaveLength(2);
	expect(calls[0]).toMatchObject({ ...words, images: [image] });
	expect(calls[1]).toMatchObject(words);
	expect(calls[1]).not.toHaveProperty("images");
	expect(calls[1]?.signal).toBe(calls[0]?.signal);
	expect(log).toContain("retry without picture");
	expect(JSON.stringify(log)).not.toMatch(/private|42/);
	expect(host.calls).toBe(2);
});

test("even a refused picture counts against the build's 18 calls", async () => {
	const { host, calls } = fixture();
	for (let i = 0; i < 17; i++) await askModel(words, host);
	const { host: last, calls: refused } = fixture(new Error("refused"));
	host.completions = last.completions;
	await expect(askModel(asked, host)).rejects.toMatchObject({
		why: "no_answer",
	});
	await expect(askModel(words, host)).rejects.toMatchObject({
		why: "no_answer",
	});
	expect(calls.length + refused.length).toBe(18);
});

test("no third call, no fallback for plain words, aborts, timeouts or configuration", async () => {
	const twice = fixture(new Error(), new Error());
	await expect(askModel(asked, twice.host)).rejects.toMatchObject({
		why: "no_answer",
	});
	expect(twice.calls).toHaveLength(2);
	for (const [request, fault, why] of [
		[words, new Error(), "no_answer"],
		[asked, new DOMException("stop", "AbortError"), "no_answer"],
		[asked, new DOMException("late", "TimeoutError"), "no_answer"],
		[asked, new ConfigError("unknown"), "no_model"],
	] as const) {
		const { host, calls } = fixture(fault);
		await expect(askModel(request, host)).rejects.toMatchObject({ why });
		expect(calls).toHaveLength(1);
	}
	const run = fixture(new Error());
	const answer = askModel(asked, run.host);
	run.stop.abort(new Error("stopped"));
	await expect(answer).rejects.toThrow("stopped");
	expect(run.calls).toHaveLength(1);
});

test("an expired deadline rules out a retry even if the provider threw an ordinary error", async () => {
	const timeout = AbortSignal.timeout.bind(AbortSignal);
	const deadline = new AbortController();
	const timer = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
		ms === BUILDER.callMs ? deadline.signal : timeout(ms),
	);
	try {
		const { host, calls } = fixture(new Error("failed"));
		const answer = askModel(asked, host);
		deadline.abort();
		await expect(answer).rejects.toMatchObject({ why: "no_answer" });
		expect(calls).toHaveLength(1);
	} finally {
		timer.mockRestore();
	}
});
