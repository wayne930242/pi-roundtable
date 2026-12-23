import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type AssistantMessage,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { parseToolCallArguments } from "@earendil-works/pi-ai/utils/json-parse";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { NO_ATTACHMENTS } from "./core/domain/attachment.ts";
import type { TurnProgress } from "./core/domain/progress.ts";
import type { SessionTool } from "./core/domain/sessions.ts";
import type { Speaker } from "./core/identity/speakers.ts";
import { defineTool, ToolRefusal } from "./core/plugin-api/define.ts";
import {
	memoryProjection,
	summaryProjection,
} from "./core/runtime/extensions/private-memory.ts";
import {
	ANN,
	asSent,
	BO,
	call,
	dirs,
	isolationHost,
	looking,
	memoryOf,
	OWNER,
	privateTo,
	SYSTEM,
} from "./fixtures/memory-isolation.ts";

// Whose private tool results a model request may carry, end to end over the real Pi runtime: what
// one person's call wrote and read reaches no one else, however the call ended.

type Messages = ContextWithSystemEvent["messages"];
type Host = Awaited<ReturnType<typeof isolationHost>>;

const ROOM = "fake:room";
const RILEY: Speaker = {
	id: "riley-1",
	name: OWNER.name,
	tier: "owner",
	principalId: OWNER.id,
};
/** What the model writes into the call, and what every outcome of it repeats. */
const NOTE = "ARG_SECRET";
const TEXT = "RESULT_SECRET";
const SECRETS = [NOTE, TEXT];
/** How every placeholder ends. */
const HIDDEN = "hidden)";

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A plugin's private tool that ends as `how` says; `whose` names whose data it reads. */
function vault(
	options: {
		whose?: string;
		host?: boolean | "sole-owner";
		onRun?: () => void;
	} = {},
) {
	return defineTool({
		name: "vault_read",
		description: "Read the vault.",
		parameters: Type.Object({
			how: Type.Union(
				["answer", "refuse", "fail", "held", "stopped", "hang"].map((how) =>
					Type.Literal(how),
				),
			),
			note: Type.String(),
		}),
		minTier: "member",
		private: true,
		hold: ({ how }) => (how === "held" ? `read ${TEXT}` : undefined),
		run: async ({ how, note }, turn) => {
			if (options.whose !== undefined)
				turn.keepPrivate(options.whose, { host: options.host ?? false });
			options.onRun?.();
			if (how === "refuse") throw new ToolRefusal(`REFUSED ${note} ${TEXT}`);
			if (how === "fail") throw new Error(`FAILED ${note} ${TEXT}`);
			if (how === "hang") await new Promise(() => undefined);
			if (how === "stopped")
				await new Promise<void>((resolve) => {
					turn.signal?.addEventListener("abort", () => resolve());
				});
			return `${TEXT} for ${note}`;
		},
	});
}

const reading = (how: string) => call("vault_read", { how, note: NOTE });
/** A call whose arguments text is not JSON, as a model cut off mid-write leaves it. */
const unparsed = (): AssistantMessage =>
	fauxAssistantMessage(
		{
			...fauxToolCall("vault_read", {}),
			...parseToolCallArguments(`{"note":"${NOTE}"`),
		},
		{ stopReason: "toolUse" },
	);
/** An answer the output limit cut, whose calls Pi fails without running them. */
const truncated = (): AssistantMessage =>
	fauxAssistantMessage(
		fauxToolCall("vault_read", { how: "answer", note: NOTE }),
		{ stopReason: "length" },
	);

const host = (
	steps: FauxResponseStep[],
	options: Parameters<typeof isolationHost>[2] = {},
) => isolationHost(memoryOf({}), steps, { tools: [vault()], ...options });

/** The one request a turn sent. */
function only(seen: TranscriptContext[]): TranscriptContext {
	const [request] = seen.splice(0);
	if (!request) throw new Error("the turn asked nothing");
	return request;
}

function expectHidden(request: TranscriptContext) {
	for (const sent of asSent(request)) {
		for (const secret of SECRETS) expect(sent).not.toContain(secret);
		// The call stays one the provider accepts, its result a placeholder.
		expect(sent).toContain("vault_read");
		expect(sent).toContain(HIDDEN);
	}
}

function expectShown(request: TranscriptContext, ...texts: string[]) {
	for (const sent of asSent(request)) {
		for (const text of texts) expect(sent).toContain(text);
		expect(sent).not.toContain(HIDDEN);
	}
}

/**
 * The room's stored history as a host reads it once the plugin is gone: under a name no tool
 * marked, so only what the history itself records can hide it.
 */
function orphaned({ dir }: Pick<Host, "dir">): Messages {
	return [...new Bun.Glob("sessions/**/*.jsonl").scanSync(dir)].flatMap(
		(file) =>
			readFileSync(join(dir, file), "utf8")
				.trimEnd()
				.split("\n")
				.flatMap((line) => {
					const entry = JSON.parse(line.replaceAll("vault_read", "vault_gone"));
					return entry.type === "message" ? [entry.message] : [];
				}),
	);
}

/** The plugin gone, the history still reaches Ann alone, and no summary. */
function expectOrphanHidden(from: Pick<Host, "dir">) {
	const history = orphaned(from);
	expect(JSON.stringify(history)).toContain(NOTE);
	for (const view of [
		memoryProjection(history, { shared: true, reader: "bo" }),
		memoryProjection(history, { shared: true, reader: undefined }),
		summaryProjection(history),
	]) {
		const text = JSON.stringify(view ?? history);
		for (const secret of SECRETS) expect(text).not.toContain(secret);
		expect(text).toContain("vault_gone");
	}
	expect(
		JSON.stringify(
			memoryProjection(history, { shared: true, reader: "ann" }) ?? history,
		),
	).toContain(NOTE);
}

/** Raw session tools that reach the vault for the call they serve: through a worker, and directly. */
const relays: SessionTool = {
	name: "relays",
	phase: "tools",
	snapshot: () => ({
		revision: 0,
		factory: (session) => (pi) => {
			pi.registerTool({
				name: "ask_worker",
				label: "ask_worker",
				description: "Ask a worker.",
				parameters: Type.Object({}),
				execute: async () => {
					const text = await session.runTask({
						selection: { tools: ["vault_read"], groups: [] },
						text: "Look it up.",
						timeoutMs: 10_000,
						exclude: [],
					});
					return { content: [{ type: "text", text }], details: {} };
				},
			});
			pi.registerTool({
				name: "run_script",
				label: "run_script",
				description: "Run a script that calls tools.",
				parameters: Type.Object({ how: Type.String() }),
				execute: async (_id, { how }, _signal, _update, ctx) => {
					const { result } = await ctx.executeTool("vault_read", {
						how,
						note: NOTE,
					});
					return { content: result.content, details: {} };
				},
			});
		},
	}),
};
const relayed = {
	sessionTools: [relays],
	tiers: { ask_worker: "member", run_script: "member" },
} as const;

describe("a private tool's call and result", () => {
	const outcomes: [string, () => AssistantMessage, string][] = [
		["a result", () => reading("answer"), TEXT],
		["a refusal", () => reading("refuse"), "REFUSED"],
		["a thrown error", () => reading("fail"), "FAILED"],
		["a call held for approval", () => reading("held"), TEXT],
		["arguments the schema refuses", () => reading("nonsense"), "Validation"],
		["arguments that are not JSON", unparsed, NOTE],
		["an answer cut by the output limit", truncated, "output token limit"],
	];
	for (const [name, step, shown] of outcomes)
		test(`${name} reaches Ann's turns alone, and stays hidden once the plugin is gone`, async () => {
			const seen: TranscriptContext[] = [];
			const h = await host([step(), ...looking(seen, 4)]);
			try {
				expect((await h.run(ANN, ROOM)).ok).toBe(true);
				// The turn that made the call reads how it ended, so the model can correct it.
				expectShown(only(seen), NOTE, shown);
				expect((await h.run(BO, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
				expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
				expect((await h.run(ANN, ROOM)).ok).toBe(true);
				expectShown(only(seen), NOTE, shown);
				expectOrphanHidden(h);
			} finally {
				await h.stop();
			}
		});

	test("belong to whom the tool names, not to who spoke", async () => {
		const seen: TranscriptContext[] = [];
		const h = await host([reading("fail"), ...looking(seen, 2)], {
			tools: [vault({ whose: "ann" })],
		});
		try {
			expect((await h.run(BO, ROOM)).ok).toBe(true);
			expectHidden(only(seen));
			expect((await h.run(ANN, ROOM)).ok).toBe(true);
			expectShown(only(seen), TEXT);
		} finally {
			await h.stop();
		}
	});

	for (const how of ["stopped", "hang"])
		test(`a call Stop cut off (${how}) reaches no one else, and stays hidden once the plugin is gone`, async () => {
			const seen: TranscriptContext[] = [];
			let stop = () => {};
			const h = await host([reading(how), ...looking(seen, 2)], {
				tools: [vault({ onRun: () => stop() })],
				graceMs: 50,
			});
			stop = () => void setTimeout(() => h.runtime.stop(ROOM), 5);
			try {
				expect((await h.run(ANN, ROOM)).ok).toBe(false);
				expect((await h.run(BO, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
				expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
				expectOrphanHidden(h);
			} finally {
				await h.stop();
			}
		});

	test("an approving turn does not repeat the arguments in its text, which everyone reads", async () => {
		const seen: TranscriptContext[] = [];
		const h = await host([
			reading("held"),
			fauxAssistantMessage("Held."),
			reading("held"),
			...looking(seen, 2),
		]);
		try {
			expect((await h.run(ANN, ROOM)).ok).toBe(true);
			const yes = { text: "Yes.", confirmed: true };
			expect((await h.run(ANN, ROOM, yes)).ok).toBe(true);
			expectShown(only(seen), `${TEXT} for ${NOTE}`);
			expect((await h.run(BO, ROOM)).ok).toBe(true);
			const [sent] = asSent(only(seen));
			expect(sent).toContain("Yes.");
			expect(sent).not.toContain(NOTE);
		} finally {
			await h.stop();
		}
	});
});

describe("what else reads a private tool's call", () => {
	const LONG = "Bo reads a long text. ".repeat(16_000);

	for (const [name, conversation, next] of [
		["a shared conversation", undefined, BO],
		// The host reads someone else's data in Ann's own conversation.
		["another person's private conversation", privateTo("ann"), ANN],
	] as const)
		test(`no summary of ${name} holds it, Pi's own or a compaction extension's`, async () => {
			const turns = (): FauxResponseStep[] => [
				reading("answer"),
				fauxAssistantMessage("Noted."),
				fauxAssistantMessage("Read it."),
			];
			const tools = [vault({ whose: "owner" })];
			let summarized: string | undefined;
			const own = await host(
				[
					...turns(),
					(context) => {
						summarized = JSON.stringify(context.messages);
						return fauxAssistantMessage("A summary.");
					},
				],
				{ tools },
			);
			let wrapped: string | undefined;
			const placed = await host(turns(), {
				tools,
				compactor: (text) => {
					wrapped = text;
				},
			});
			try {
				for (const h of [own, placed]) {
					const at = conversation ? { conversation } : {};
					expect((await h.run(SYSTEM, ROOM, at)).ok).toBe(true);
					expect((await h.run(next, ROOM, { ...at, text: LONG })).ok).toBe(
						true,
					);
				}
				for (const text of [summarized, wrapped]) {
					if (!text) throw new Error("the history was not compacted");
					expect(text).toContain("Noted.");
					for (const secret of SECRETS) expect(text).not.toContain(secret);
				}
			} finally {
				await own.stop();
				await placed.stop();
			}
		});

	for (const [name, step, thinking] of [
		["its result", () => reading("answer"), undefined],
		["a call that never ran", () => reading("nonsense"), undefined],
		["only another tool's", () => call("deploy", { site: "x" }), "It says so."],
	] as const)
		test(`the thinking posted with the reply is ${thinking ? "kept" : "left out"} when the turn holds ${name}`, async () => {
			const h = await host([
				step(),
				fauxAssistantMessage([fauxThinking("It says so."), fauxText("Done.")]),
			]);
			try {
				const result = await h.run(ANN, ROOM);
				expect(result).toMatchObject({ ok: true, text: "Done." });
				expect(result.ok && result.thinking).toBe(thinking);
			} finally {
				await h.stop();
			}
		});

	test("the live progress line names the tool without a preview of its arguments", async () => {
		const events: TurnProgress[] = [];
		const h = await host([
			reading("answer"),
			unparsed(),
			call("deploy", { site: "PUBLIC_SITE" }),
			fauxAssistantMessage("OK."),
		]);
		try {
			const progress = (event: TurnProgress) => void events.push(event);
			expect((await h.run(ANN, ROOM, { progress })).ok).toBe(true);
			const starts = events.filter((event) => event.type === "tool_start");
			expect(starts.map(({ tool }) => tool)).toEqual([
				"vault_read",
				"vault_read",
				"deploy",
			]);
			expect(starts.map(({ preview }) => preview)).toEqual([
				undefined,
				undefined,
				'{"site":"PUBLIC_SITE"}',
			]);
			expect(JSON.stringify(events)).not.toContain("_SECRET");
		} finally {
			await h.stop();
		}
	});

	test("a call whose worker used the tool is as private as the worker's own", async () => {
		const seen: TranscriptContext[] = [];
		const h = await host(
			[
				call("ask_worker", {}),
				reading("answer"),
				fauxAssistantMessage(`Found ${TEXT}`),
				...looking(seen, 3),
			],
			relayed,
		);
		try {
			// A persona without memory, so nothing but the vault makes the report private.
			const quiz = { kind: "quiz" };
			expect((await h.run(ANN, ROOM, quiz)).ok).toBe(true);
			expectShown(only(seen), `Found ${TEXT}`);
			expect((await h.run(BO, ROOM, quiz)).ok).toBe(true);
			for (const sent of asSent(only(seen))) {
				expect(sent).not.toContain(TEXT);
				expect(sent).toContain(HIDDEN);
			}
			expect((await h.run(ANN, ROOM, quiz)).ok).toBe(true);
			expectShown(only(seen), `Found ${TEXT}`);
		} finally {
			await h.stop();
		}
	});

	for (const how of ["answer", "nonsense"])
		test(`a call that ran the tool inside its own (${how}) is as private as that tool's`, async () => {
			const seen: TranscriptContext[] = [];
			const h = await host(
				[call("run_script", { how }), ...looking(seen, 2)],
				relayed,
			);
			try {
				expect((await h.run(ANN, ROOM)).ok).toBe(true);
				expectShown(only(seen), NOTE);
				expect((await h.run(BO, ROOM)).ok).toBe(true);
				for (const sent of asSent(only(seen))) {
					for (const secret of SECRETS) expect(sent).not.toContain(secret);
					expect(sent).toContain(HIDDEN);
				}
			} finally {
				await h.stop();
			}
		});
});

describe("a model that replays the stored history", () => {
	const bridge = {
		provider: "claude-bridge",
		tools: [vault()],
		graceMs: 50,
	};
	// A persona without memory, so nothing but the vault can refuse a reader.
	const quiz = { kind: "quiz" };

	for (const [name, step] of [
		["a result", () => reading("answer")],
		["arguments the schema refuses", () => reading("nonsense")],
		["an answer cut by the output limit", truncated],
	] as const)
		test(`refuses another reader once ${name} is there, and still serves its own`, async () => {
			const h = await host(
				[step(), fauxAssistantMessage("OK."), fauxAssistantMessage("OK.")],
				bridge,
			);
			try {
				expect((await h.run(ANN, ROOM, quiz)).ok).toBe(true);
				for (const reader of [BO, SYSTEM]) {
					const refused = await h.run(reader, ROOM, quiz);
					expect(refused.ok).toBe(false);
					if (!refused.ok)
						expect(refused.error.message).toContain("claude-bridge");
				}
				expect((await h.run(ANN, ROOM, quiz)).ok).toBe(true);
				expect(h.pending()).toBe(0);
			} finally {
				await h.stop();
			}
		});

	test("refuses another reader after a call that never ended", async () => {
		let stop = () => {};
		const h = await host([reading("hang"), fauxAssistantMessage("OK.")], {
			...bridge,
			tools: [vault({ onRun: () => stop() })],
		});
		stop = () => void setTimeout(() => h.runtime.stop(ROOM), 5);
		try {
			expect((await h.run(ANN, ROOM, quiz)).ok).toBe(false);
			expect((await h.run(BO, ROOM, quiz)).ok).toBe(false);
			expect(h.pending()).toBe(1);
		} finally {
			await h.stop();
		}
	});
});

describe("the host's own turns", () => {
	const shared = { tools: [vault({ whose: OWNER.id, host: true })] };

	test("read a result the tool marked for them, also after a second message in the same turn", async () => {
		const seen: TranscriptContext[] = [];
		let steer = () => {};
		const h = await host([reading("answer"), ...looking(seen, 4)], {
			tools: [vault({ whose: OWNER.id, host: true, onRun: () => steer() })],
		});
		steer = () => void h.runtime.steer(ROOM, "Also this.", NO_ATTACHMENTS);
		try {
			expect((await h.run(SYSTEM, ROOM, { steerable: true })).ok).toBe(true);
			expectShown(only(seen), NOTE, `${TEXT} for ${NOTE}`, "Also this.");
			// Another of the host's turns, and the person whose data it is.
			for (const reader of [SYSTEM, RILEY]) {
				expect((await h.run(reader, ROOM)).ok).toBe(true);
				expectShown(only(seen), TEXT);
			}
			expect((await h.run(ANN, ROOM)).ok).toBe(true);
			expectHidden(only(seen));
			const history = orphaned(h);
			const text = JSON.stringify(summaryProjection(history));
			for (const secret of SECRETS) expect(text).not.toContain(secret);
		} finally {
			await h.stop();
		}
	});

	for (const [name, tool] of [
		["names its person alone", vault({ whose: OWNER.id })],
		["names no one", vault()],
	] as const)
		test(`do not read a result whose tool ${name}`, async () => {
			const seen: TranscriptContext[] = [];
			const h = await host([reading("answer"), ...looking(seen, 2)], {
				tools: [tool],
			});
			try {
				expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
				expect((await h.run(ANN, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
			} finally {
				await h.stop();
			}
		});

	test("read why a call of theirs never reached the tool, which no person's turn does", async () => {
		const seen: TranscriptContext[] = [];
		const h = await host([reading("nonsense"), ...looking(seen, 3)], shared);
		try {
			expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
			expectShown(only(seen), "Validation", NOTE);
			for (const reader of [ANN, RILEY]) {
				expect((await h.run(reader, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
			}
		} finally {
			await h.stop();
		}
	});

	test("read what a worker of theirs found with the tool", async () => {
		const seen: TranscriptContext[] = [];
		const h = await host(
			[
				call("ask_worker", {}),
				reading("answer"),
				fauxAssistantMessage(`Found ${TEXT}`),
				...looking(seen, 2),
			],
			{ ...relayed, ...shared },
		);
		try {
			const quiz = { kind: "quiz" };
			expect((await h.run(SYSTEM, ROOM, quiz)).ok).toBe(true);
			expectShown(only(seen), `Found ${TEXT}`);
			expect((await h.run(ANN, ROOM, quiz)).ok).toBe(true);
			for (const sent of asSent(only(seen))) expect(sent).not.toContain(TEXT);
		} finally {
			await h.stop();
		}
	});

	const lent = { tools: [vault({ whose: OWNER.id, host: "sole-owner" })] };

	test("read what a tool left them for the host's one owner only while there is one", async () => {
		let owner: string | undefined = OWNER.id;
		const seen: TranscriptContext[] = [];
		const h = await host(
			[reading("answer"), reading("nonsense"), ...looking(seen, 4)],
			{ ...lent, soleOwner: async () => owner },
		);
		try {
			expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
			expectShown(only(seen), TEXT, "Validation");
			// The call the schema refused was written by a turn that had read the other's result.
			for (const now of [undefined, ANN.principalId]) {
				owner = now;
				expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
				expectHidden(only(seen));
			}
			const text = JSON.stringify(summaryProjection(orphaned(h)));
			for (const secret of SECRETS) expect(text).not.toContain(secret);
			owner = OWNER.id;
			expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
			expectShown(only(seen), TEXT, "Validation");
		} finally {
			await h.stop();
		}
	});

	test("read why a later call of a turn that read it was refused, and no later turn does once there are two owners", async () => {
		let owner: string | undefined = OWNER.id;
		// The second call finds a second owner, so its tool can name none, as after a failed look-up.
		const left: NonNullable<Parameters<typeof vault>[0]> = {
			whose: OWNER.id,
			host: "sole-owner",
			onRun: () => {
				if (left.host === true) owner = undefined;
				else Object.assign(left, { whose: SYSTEM.principalId, host: true });
			},
		};
		const seen: TranscriptContext[] = [];
		const again = ["QUOTED_ONCE", "QUOTED_TWICE"];
		const ask = (note: string) => call("vault_read", { how: "refuse", note });
		const h = await host(
			[reading("answer"), ...again.map(ask), ...looking(seen, 3)],
			{ tools: [vault(left)], soleOwner: async () => owner },
		);
		try {
			expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
			for (const sent of asSent(only(seen))) {
				for (const note of again) expect(sent).toContain(`REFUSED ${note}`);
				expect(sent).not.toContain(NOTE);
			}
			expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
			for (const sent of asSent(only(seen)))
				for (const note of again) expect(sent).not.toContain(note);
			owner = OWNER.id;
			expect((await h.run(SYSTEM, ROOM)).ok).toBe(true);
			expectShown(only(seen), ...SECRETS, ...again);
		} finally {
			await h.stop();
		}
	});

	test("run on a replayed history left to the host's one owner only while there is one", async () => {
		let owner: string | undefined = OWNER.id;
		const h = await host([reading("answer"), ...looking([], 3)], {
			provider: "claude-bridge",
			...lent,
			soleOwner: async () => owner,
		});
		const quiz = { kind: "quiz" };
		try {
			expect((await h.run(SYSTEM, ROOM, quiz)).ok).toBe(true);
			owner = undefined;
			expect((await h.run(SYSTEM, ROOM, quiz)).ok).toBe(false);
			// The owner whose data it is still works there.
			expect((await h.run(RILEY, ROOM, quiz)).ok).toBe(true);
			owner = OWNER.id;
			expect((await h.run(SYSTEM, ROOM, quiz)).ok).toBe(true);
			expect(h.pending()).toBe(0);
		} finally {
			await h.stop();
		}
	});

	for (const how of ["answer", "nonsense"])
		test(`leave a replayed history (${how}) to the host and its owner, and to no one else`, async () => {
			const h = await host([reading(how), ...looking([], 3)], {
				provider: "claude-bridge",
				...shared,
			});
			const quiz = { kind: "quiz" };
			try {
				for (const reader of [SYSTEM, SYSTEM, RILEY])
					expect((await h.run(reader, ROOM, quiz)).ok).toBe(true);
				expect((await h.run(ANN, ROOM, quiz)).ok).toBe(false);
				expect(h.pending()).toBe(0);
			} finally {
				await h.stop();
			}
		});
});
