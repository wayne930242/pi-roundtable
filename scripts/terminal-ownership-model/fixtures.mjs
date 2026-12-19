// Loaded only in the driver's throwaway directory, beside the copied src tree.
import { expect } from "bun:test";
import { deepStrictEqual as same } from "node:assert/strict";
import { requireDatabase } from "./src/core/testing/database.ts";

expect(new URL(requireDatabase()).hostname).toBe("127.0.0.1");
export const latch = () => Promise.withResolvers();
const strict = process.env.TERMINAL_STRICT === "yes";
export function pair(name, control, actual, today, proposal) {
	const prefix = control ? "CONTROL" : strict ? "CHECK" : "COUNTEREXAMPLE";
	console.log(`${prefix} ${name}: ${JSON.stringify(actual)}`);
	same(actual, control || strict ? proposal : today, name);
}
export const guard = (name, text) => console.log(`GUARD ${name}: ${text}`);

// Hold only the initiating transaction. Even an identical peer request must
// still get its own reply while the first client is waiting.
export function delay(f, hook, request) {
	const committed = latch(),
		resume = latch();
	f.state.check = async (event, tx) => {
		if (
			request ? event.requestId === request.requestId : event.kind === "publish"
		)
			hook.replies.set(tx, async () => {
				f.state.check = async () => {};
				committed.resolve();
				await resume.promise;
			});
	};
	return { committed: committed.promise, resume: () => resume.resolve() };
}
export function rejectCommit(f, kind) {
	let injected = false;
	f.state.check = async (event, tx) => {
		if (event.kind !== kind || injected) return;
		injected = true;
		await tx`CREATE TEMP TABLE proof (id int primary key) ON COMMIT DROP`;
		await tx`CREATE TEMP TABLE unproven (id int REFERENCES proof(id) DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP`;
		await tx`INSERT INTO unproven VALUES (1)`;
	};
}
export function prompts(f, abort = false) {
	const published = latch(),
		records = [];
	f.state.grace = async () => {
		const local = new AbortController();
		const prompt = `native:${records.length + 1}`;
		const record = { prompt, local, closes: 0, keys: [] };
		records.push(record);
		return {
			prompt,
			expiresAt: Date.now() + 60000,
			withdraw: local.signal,
			published(key) {
				record.keys.push(key);
				published.resolve();
			},
			close() {
				record.closes++;
				if (abort) local.abort();
			},
		};
	};
	return { records, published: published.promise };
}
