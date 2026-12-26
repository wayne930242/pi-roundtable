import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	ANN,
	BO,
	dirs,
	isolationHost,
	looking,
	privateTo,
	STORE,
} from "./fixtures/memory-isolation.ts";

const question = "Beside the private notes?";
const on = "new:hidden-talk-id";
const report = `${question} Answer on ${on}.`;
const room = "fake:room";
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
for (const shared of [true, false])
	test(`a private helper's question and talk survive only for their reader (shared: ${shared})`, async () => {
		const seen: TranscriptContext[] = [];
		const conversation = shared
			? {}
			: { conversation: privateTo(ANN.principalId) };
		const check = (visible: boolean) => {
			const request = seen.shift();
			if (!request) throw new Error("no model request");
			for (const word of [question, on])
				expect(JSON.stringify(request).includes(word)).toBe(visible);
		};
		const store = STORE();
		const h = await isolationHost(store, [
			(ctx: TranscriptContext) => {
				seen.push(ctx);
				return fauxAssistantMessage([fauxThinking("secret"), fauxText("OK.")]);
			},
			...looking(seen, 2),
		]);
		try {
			const result = await h.run(ANN, room, {
				...conversation,
				text: report,
				privateReport: true,
			});
			expect(result).toMatchObject({ ok: true, text: "OK." });
			expect(result.ok && result.thinking).toBe(shared ? undefined : "secret");
			check(true);
			await h.run(ANN, room, conversation);
			check(true);
			if (shared) {
				await h.run(BO, room);
				check(false);
			}
		} finally {
			await h.stop();
		}
		const next = await isolationHost(store, looking(seen, 2), { dir: h.dir });
		try {
			if (shared) {
				await next.run(BO, room);
				check(false);
			}
			await next.run(ANN, room, conversation);
			check(true);
		} finally {
			await next.stop();
		}
	});
