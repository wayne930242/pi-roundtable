import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { TurnProgress } from "./core/domain/progress.ts";
import {
	guardHidesPrivateExchange,
	memoryProjection,
	summaryProjection,
} from "./core/runtime/extensions/private-memory.ts";
import { textToolsExtension } from "./core/runtime/text-tools.ts";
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
for (const task of ["accepted", "throws", "without on", undefined]) {
	test(`private helper arguments are hidden even when the call ${task ?? "fails validation"}`, async () => {
		const seen: TranscriptContext[] = [];
		const starts: TurnProgress[] = [];
		const args = {
			preset: "desk",
			...(task !== "without on" && { on }),
			...(task && { task }),
		};
		const h = await isolationHost(
			STORE(),
			[
				fauxAssistantMessage(fauxToolCall("helper_create", args), {
					stopReason: "toolUse",
				}),
				() => fauxAssistantMessage([fauxThinking("secret"), fauxText("OK.")]),
				...looking(seen, 1),
			],
			{
				helperKinds: [
					{
						name: "desk",
						private: true,
						displayName: "Desk",
						about: "Read.",
						guide: "Ask.",
						admits: () => true,
						async start() {
							throw new Error("unused");
						},
					},
				],
				sessionTools: [
					{
						name: "agent-tools",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory: () =>
								textToolsExtension(
									[
										{
											name: "helper_create",
											label: "Helper",
											description: "Ask a helper.",
											parameters: Type.Object({
												task: Type.String(),
												preset: Type.String(),
												on: Type.Optional(Type.String()),
											}),
											seal: () => ({
												sealed: true,
												privateTo: ANN.principalId,
											}),
											async run() {
												if (task === "throws") throw new Error("offline");
												return "Sent.";
											},
										},
									],
									TypeError,
								),
						}),
					},
				],
				tiers: { helper_create: "member" },
			},
		);
		try {
			const result = await h.run(ANN, room, {
				progress: (e) => {
					if (e.type === "tool_start") starts.push(e);
				},
			});
			await h.run(BO, room);
			expect(JSON.stringify(seen)).not.toContain(
				task === "without on" ? task : on,
			);
			expect(result).not.toHaveProperty("thinking");
			expect(starts).toHaveLength(1);
			expect(starts[0]).toMatchObject({ tool: "helper_create" });
			expect(starts[0]).not.toHaveProperty("preview");
		} finally {
			await h.stop();
		}
	});
}
test("compaction and bridge checks keep a sealed report only for the same reader", () => {
	const saved = [
		{
			role: "user" as const,
			timestamp: 1,
			content: "(Private helper report.)",
			helperReport: {
				id: "report",
				seal: { sealed: true, privateTo: ANN.principalId },
				content: report,
			},
		},
	];
	expect(JSON.stringify(summaryProjection(saved))).not.toContain(on);
	expect(
		JSON.stringify(summaryProjection(saved, saved, ANN.principalId)),
	).toContain(on);
	expect(
		JSON.stringify(
			memoryProjection(saved, { shared: true, reader: BO.principalId }),
		),
	).not.toContain(on);
	expect(
		guardHidesPrivateExchange(saved, { shared: true, reader: BO.principalId }),
	).toBe(true);
	expect(
		guardHidesPrivateExchange(saved, { shared: true, reader: ANN.principalId }),
	).toBe(false);
});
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
