import { describe, expect, test } from "bun:test";
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxToolCall,
	type Message,
	type Model,
	normalizeContext,
} from "@earendil-works/pi-ai";
import { convertMessages as googleRequest } from "@earendil-works/pi-ai/api/google-shared";
import { convertResponsesMessages as responsesRequest } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { parseToolCallArguments } from "@earendil-works/pi-ai/utils/json-parse";
import type {
	ContextWithSystemEvent,
	ExtensionAPI,
	SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { LEDGER_TOOLS } from "../../domain/task-tool-names.ts";
import { MEMORY_TOOLS } from "../../modules/memory/owner-memory.ts";
import {
	HIDDEN_MEMORY,
	HIDDEN_UNRECORDED_MEMORY,
	hidesPrivateExchange,
	MemoryDraws,
	memoryProjection,
	privateCompaction,
	privateMemoryExtension,
	summaryProjection,
} from "./private-memory.ts";

type Messages = ContextWithSystemEvent["messages"];

const prompt = (memory: string, timestamp: number) => ({
	role: "system" as const,
	content: "",
	sections: { addendum: `<addendum>\n${memory}\n</addendum>` },
	timestamp,
});

let calls = 0;
const result = (
	toolName: string,
	text: string,
	details: unknown,
	isError = false,
) => ({
	role: "toolResult" as const,
	toolCallId: `call-${++calls}`,
	toolName,
	content: [{ type: "text" as const, text }],
	// SAFETY: a session's tool result details are whatever its tool returned, JSON by Pi's contract.
	details: details as never,
	isError,
	timestamp: 2,
});

const textOf = (messages: Messages | undefined) => JSON.stringify(messages);

for (const name of [...LEDGER_TOOLS, ...MEMORY_TOOLS, "recall_person"]) {
	test(`${name}: malformed argument diagnostics follow the same privacy rule as arguments`, () => {
		const part = {
			...fauxToolCall(name, {}),
			...parseToolCallArguments('{"text":"PRIVATE_INPUT"'),
		};
		expect(part.argumentsError).toContain("PRIVATE_INPUT");
		const call = fauxAssistantMessage(part, { stopReason: "toolUse" });
		const failure = {
			...result(name, "PRIVATE_ERROR", undefined, true),
			toolCallId: part.id,
		};
		const tagged = { ...failure, details: { privateTo: "ann" } };
		const histories: Messages[] = [[call, tagged]];
		// Ordinary calls are private only when the result marks them so.
		if (name !== "recall_person") histories.push([call], [call, failure]);
		else
			expect(
				memoryProjection([call, failure], { shared: true, reader: "bo" }),
			).toBeUndefined();
		const exposed = histories.map((history) => {
			const shared = memoryProjection(history, { shared: true, reader: "bo" });
			const summary = summaryProjection(history);
			return [textOf(shared ?? history), textOf(summary)].map((text) =>
				text.includes("PRIVATE_"),
			);
		});
		expect(exposed).toEqual(histories.map(() => [false, false]));
		expect(
			memoryProjection([call, tagged], { shared: true, reader: "ann" }),
		).toBeUndefined();
		expect(textOf([call])).toContain("PRIVATE_INPUT");
	});
}

test("public memory projections cannot opt into guard-only legacy ownership", () => {
	const messages: Messages = [
		result("memory_add", "UNOWNED_SECRET", undefined, true),
	];
	const view = { shared: true, reader: "owner", legacyOwner: "owner" };
	expect(hidesPrivateExchange(messages, view)).toBe(true);
	expect(textOf(memoryProjection(messages, view))).toContain(
		HIDDEN_UNRECORDED_MEMORY,
	);
});

test("custom private results hide their call arguments, including across split compaction boundaries", () => {
	const call = fauxAssistantMessage(
		fauxToolCall("recall_person", { secret: "ARG_SECRET" }),
		{ stopReason: "toolUse" },
	);
	const part = call.content[0];
	if (part?.type !== "toolCall") throw new Error("missing call");
	const answer = {
		...result("recall_person", "RESULT_SECRET", {
			privateTo: "ann",
			secret: "DETAIL_SECRET",
		}),
		toolCallId: part.id,
		nestedCalls: {
			complete: true,
			calls: [
				{
					id: "child",
					name: "private_child",
					arguments: { secret: "NESTED_SECRET" },
					status: "ok" as const,
				},
			],
		},
	};
	const messages: Messages = [call, answer];
	const other = memoryProjection(messages, { shared: true, reader: "bo" });
	expect(textOf(other)).not.toContain("ARG_SECRET");
	for (const secret of ["RESULT_SECRET", "DETAIL_SECRET", "NESTED_SECRET"])
		expect(textOf(other)).not.toContain(secret);
	expect(other?.[0]?.role === "assistant" && other[0].content[0]).toMatchObject(
		{
			type: "toolCall",
			id: part.id,
			name: "recall_person",
			arguments: { hidden: HIDDEN_MEMORY },
		},
	);
	expect(
		memoryProjection(messages, { shared: true, reader: "ann" }),
	).toBeUndefined();
	// Only these fields are read by the projection; split arrays still belong to one exchange.
	const preparation: SessionBeforeCompactEvent["preparation"] = {
		messagesToSummarize: [call],
		turnPrefixMessages: [answer],
		firstKeptEntryId: "kept",
		isSplitTurn: true,
		tokensBefore: 100,
		settings: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1000 },
		fileOps: { read: new Set(), written: new Set(), edited: new Set() },
	};
	privateCompaction(preparation);
	expect(textOf(preparation.messagesToSummarize)).not.toContain("ARG_SECRET");
	for (const secret of ["RESULT_SECRET", "DETAIL_SECRET", "NESTED_SECRET"])
		expect(textOf(preparation.turnPrefixMessages)).not.toContain(secret);
	const cut = {
		...preparation,
		messagesToSummarize: [call],
		turnPrefixMessages: [],
	};
	privateCompaction(cut, [answer]);
	expect(textOf(cut.messagesToSummarize)).not.toContain("ARG_SECRET");
	for (const secret of ["RESULT_SECRET", "DETAIL_SECRET", "NESTED_SECRET"])
		expect(textOf(summaryProjection([answer], [call, answer]))).not.toContain(
			secret,
		);
});

test("core compaction hook pairs a custom private result in the kept branch with summarized arguments", async () => {
	const call = fauxAssistantMessage(
		fauxToolCall("recall_person", { secret: "ARG_SECRET" }),
		{ stopReason: "toolUse" },
	);
	const part = call.content[0];
	if (part?.type !== "toolCall") throw new Error("missing call");
	const answer = {
		...result("recall_person", "RESULT_SECRET", { privateTo: "ann" }),
		toolCallId: part.id,
	};
	let compact: ((event: SessionBeforeCompactEvent) => void) | undefined;
	// The extension uses only on(); capture its real hook with the SDK event shape.
	const pi = {
		on: (name: string, handler: unknown) => {
			if (name === "session_before_compact")
				compact = handler as (event: SessionBeforeCompactEvent) => void;
		},
	} as unknown as ExtensionAPI;
	await privateMemoryExtension(true, () => "ann", new MemoryDraws())(pi);
	const event: SessionBeforeCompactEvent = {
		type: "session_before_compact",
		reason: "manual",
		willRetry: false,
		signal: new AbortController().signal,
		preparation: {
			messagesToSummarize: [call],
			turnPrefixMessages: [],
			firstKeptEntryId: "answer",
			isSplitTurn: true,
			tokensBefore: 100,
			settings: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1000 },
			fileOps: { read: new Set(), written: new Set(), edited: new Set() },
		},
		branchEntries: [
			{
				type: "message",
				id: "call",
				parentId: null,
				timestamp: "2026-01-01T00:00:00Z",
				message: call,
			},
			{
				type: "message",
				id: "answer",
				parentId: "call",
				timestamp: "2026-01-01T00:00:01Z",
				message: answer,
			},
		],
	};
	if (!compact) throw new Error("missing compaction hook");
	compact(event);
	expect(textOf(event.preparation.messagesToSummarize)).not.toContain(
		"ARG_SECRET",
	);
});

describe("the memory a request may carry", () => {
	const history: Messages = [
		prompt("Ann's memory", 1),
		{ role: "user", content: "Hello.", timestamp: 2 },
		result("memory_search", "Ann's doctor", { privateTo: "ann" }),
		result("memory_search", "an old result", {}),
		result("memory_remove", 'No remembered fact contains "x".', {}, true),
		result("read_attachment", "a file", {}),
		prompt("Bo's memory", 3),
		{ role: "user", content: "Hi.", timestamp: 4 },
	];

	test("in a shared conversation, only the reader's results show, and the prompt is the current one alone", () => {
		const projected = memoryProjection(history, { shared: true, reader: "bo" });
		const text = textOf(projected);
		expect(text).not.toContain("Ann's doctor");
		expect(text).not.toContain("Ann's memory");
		expect(text).not.toContain("an old result");
		expect(text).toContain(HIDDEN_MEMORY);
		expect(text).toContain(HIDDEN_UNRECORDED_MEMORY);
		// A failed memory exchange that says no one's may still carry what its call wrote from
		// someone's memory; another tool's result is not memory.
		expect(text).not.toContain("No remembered fact contains");
		expect(text).toContain("a file");
		expect(projected?.filter((m) => m.role === "system")).toHaveLength(1);
		expect(projected?.[0]?.role).toBe("system");
		expect(text).toContain("Bo's memory");
	});

	test("the result's person sees it; the host's own turn and a moment with no reader see no one's", () => {
		expect(
			textOf(memoryProjection(history, { shared: true, reader: "ann" })),
		).toContain("Ann's doctor");
		expect(
			textOf(memoryProjection(history, { shared: true, reader: undefined })),
		).not.toContain("Ann's doctor");
	});

	test("a private conversation keeps its prompt history and its person's results, even those recorded before results said whose", () => {
		const own: Messages = [
			prompt("Ann's memory", 1),
			result("memory_search", "Ann's doctor", { privateTo: "ann" }),
			result("memory_search", "an old result", {}),
			prompt("Ann's memory, later", 3),
		];
		expect(
			memoryProjection(own, { shared: false, reader: "ann" }),
		).toBeUndefined();
		// Someone else's result there still never shows.
		const theirs = memoryProjection(
			[...own, result("memory_search", "Bo's note", { privateTo: "bo" })],
			{ shared: false, reader: "ann" },
		);
		expect(textOf(theirs)).not.toContain("Bo's note");
		expect(theirs?.filter((m) => m.role === "system")).toHaveLength(2);
	});

	test("a shared conversation with one prompt and nothing private is sent as it is", () => {
		expect(
			memoryProjection(
				[
					prompt("Bo's memory", 1),
					{ role: "user", content: "Hi.", timestamp: 2 },
				],
				{ shared: true, reader: "bo" },
			),
		).toBeUndefined();
	});
});

describe("the calls of the memory exchanges a request hides", () => {
	const answer = (calls: { id: string; name: string; fact: string }[]) => ({
		role: "assistant" as const,
		content: calls.map(({ id, name, fact }) => ({
			type: "toolCall" as const,
			id,
			name,
			arguments: { fact },
		})),
		api: "faux",
		provider: "faux",
		model: "faux-1",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "toolUse" as const,
		timestamp: 2,
	});
	const answered = (id: string, toolName: string, details: unknown) => ({
		...result(toolName, "Done.", details),
		toolCallId: id,
	});
	const history: Messages = [
		{ role: "user", content: "Hello.", timestamp: 1 },
		answer([
			{ id: "c1", name: "memory_add", fact: "Ann's doctor" },
			{ id: "c2", name: "read_attachment", fact: "a public file" },
			{ id: "c3", name: "memory_add", fact: "Ann's locker" },
		]),
		answered("c1", "memory_add", { privateTo: "ann" }),
		answered("c2", "read_attachment", {}),
		// c3 has no result: its turn stopped before the call ran.
		{ role: "user", content: "Hi.", timestamp: 3 },
	];

	test("read with placeholder arguments beside their hidden results, another tool's call as it was", () => {
		const text = textOf(
			memoryProjection(history, { shared: true, reader: "bo" }),
		);
		expect(text).not.toContain("Ann's doctor");
		expect(text).not.toContain("Ann's locker");
		expect(text).toContain(`{"hidden":"${HIDDEN_MEMORY}"}`);
		expect(text).toContain(`{"hidden":"${HIDDEN_UNRECORDED_MEMORY}"}`);
		expect(text).toContain("a public file");
		expect(text).toContain('"id":"c1"');
	});

	test("show to the exchange's person, and to no one in a summary", () => {
		const own = textOf(
			memoryProjection(history, { shared: true, reader: "ann" }),
		);
		expect(own).toContain("Ann's doctor");
		const summary = textOf(summaryProjection(history));
		expect(summary).not.toContain("Ann's doctor");
		expect(summary).not.toContain("Ann's locker");
		expect(summary).toContain("a public file");
	});
});

describe("the tool calls that draw on the reader's memory", () => {
	test("are the call something ran within and the calls that made it, not a call beside them or a later one", () => {
		const draws = new MemoryDraws();
		draws.start("outer");
		draws.start("outer/1", "outer");
		draws.start("beside");
		// A worker's call inside outer/1, which this session does not run, read it.
		draws.drawn(["outer/1", "worker-call"]);
		draws.start("later");
		expect(draws.end("beside")).toBe(false);
		expect(draws.end("outer/1")).toBe(true);
		expect(draws.end("outer")).toBe(true);
		expect(draws.end("later")).toBe(false);
		// An ended call is forgotten.
		expect(draws.end("outer")).toBe(false);
	});

	test("are every call running when what read it ran within none of them, as it cannot say whose", () => {
		const draws = new MemoryDraws();
		draws.start("one");
		draws.start("two");
		draws.drawn([]);
		expect(draws.end("one")).toBe(true);
		expect(draws.end("two")).toBe(true);
	});
});

describe("the reasoning a request may carry", () => {
	const answer = (thought: string, timestamp: number) => ({
		role: "assistant" as const,
		content: [
			{
				type: "thinking" as const,
				thinking: thought,
				thinkingSignature: `${thought} signed`,
			},
			{ type: "text" as const, text: "An answer." },
		],
		api: "faux",
		provider: "faux",
		model: "faux-1",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop" as const,
		timestamp,
	});
	const history: Messages = [
		{ role: "user", content: "Hello.", timestamp: 1 },
		answer("Ann's reasoning", 2),
		{ role: "user", content: "Hi.", timestamp: 3 },
		answer("Bo's reasoning", 4),
	];

	test("a shared conversation's earlier turns read without theirs, the running turn with its own", () => {
		const text = textOf(
			memoryProjection(history, { shared: true, reader: "bo" }),
		);
		expect(text).not.toContain("Ann's reasoning");
		expect(text).toContain("Bo's reasoning signed");
		expect(text.match(/An answer\./g)).toHaveLength(2);
	});

	test("a private conversation keeps every turn's", () => {
		expect(
			memoryProjection(history, { shared: false, reader: "ann" }),
		).toBeUndefined();
	});
});

describe("the reasoning a provider signs onto an earlier answer's text", () => {
	const USAGE = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	/** A model of the api, as its provider's converter reads it. */
	const model = <A extends string>(api: A, provider: string, id: string) =>
		({
			id,
			name: id,
			api,
			provider,
			baseUrl: "http://provider.invalid",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100_000,
			maxTokens: 1_000,
		}) as Model<A>;
	/** Ann's answer of the model, its text signed as the provider signs it. */
	const signed = (
		on: Model<string>,
		textSignature: string,
	): AssistantMessage => ({
		role: "assistant",
		content: [{ type: "text", text: "Noted.", textSignature }],
		api: on.api,
		provider: on.provider,
		model: on.id,
		usage: USAGE,
		stopReason: "stop",
		timestamp: 2,
	});
	const history = (answer: AssistantMessage): Messages => [
		{ role: "user", content: "Hello.", timestamp: 1 },
		answer,
		{ role: "user", content: "Hi.", timestamp: 3 },
	];
	// SAFETY: this history holds only Pi's messages, no custom ones, as a converter reads them.
	const context = (messages: Messages) =>
		normalizeContext({ messages: messages as Message[] });
	// Google's signatures are base64 bytes; its converter sends no other.
	const SIGNED = Buffer.from("ANN_TEXT_SIGNED").toString("base64");
	const shared = (messages: Messages) =>
		memoryProjection(messages, { shared: true, reader: "bo" }) ?? messages;

	test("Gemini's thought signature on the text of an earlier turn reaches neither the next request nor a summary", () => {
		const gemini = model(
			"google-generative-ai",
			"google",
			"gemini-3-pro-preview",
		);
		const messages = history(signed(gemini, SIGNED));
		// The converter sends it back as the part's thoughtSignature while the history keeps it.
		expect(JSON.stringify(googleRequest(gemini, context(messages)))).toContain(
			SIGNED,
		);
		for (const sent of [shared(messages), summaryProjection(messages)]) {
			const request = JSON.stringify(googleRequest(gemini, context(sent)));
			expect(request).not.toContain(SIGNED);
			expect(request).toContain("Noted.");
		}
		for (const api of ["google-vertex", "pi-messages", "another-api"]) {
			const other = model(api, "elsewhere", "m-1");
			const text = JSON.stringify(shared(history(signed(other, SIGNED))));
			expect(text).not.toContain(SIGNED);
		}
	});

	test("OpenAI's signature of an answer's message, its phase, is no reasoning and stays", () => {
		for (const api of [
			"openai-responses",
			"azure-openai-responses",
			"openai-codex-responses",
		]) {
			const gpt = model(api, "openai", "gpt-6.1-sol");
			const messages = history(
				signed(
					gpt,
					JSON.stringify({ v: 1, id: "msg_ann", phase: "final_answer" }),
				),
			);
			for (const sent of [shared(messages), summaryProjection(messages)]) {
				const request = responsesRequest(
					gpt,
					context(sent),
					new Set(["openai"]),
				);
				expect(request).toContainEqual(
					expect.objectContaining({ type: "message", phase: "final_answer" }),
				);
			}
		}
	});
});

describe("the replay ids an earlier answer's removed reasoning was paired with", () => {
	const USAGE = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const gpt = {
		id: "gpt-6.1-sol",
		name: "gpt-6.1-sol",
		api: "openai-responses",
		provider: "openai",
		baseUrl: "http://provider.invalid",
		reasoning: true,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 1_000,
	} as Model<"openai-responses">;
	/** One response of the model: its encrypted reasoning, then a message and a call it paired with it. */
	const response = (
		who: string,
		parts: AssistantMessage["content"],
	): AssistantMessage => ({
		role: "assistant",
		content: [
			{
				type: "thinking",
				thinking: "",
				thinkingSignature: JSON.stringify({
					type: "reasoning",
					id: `rs_${who}`,
					encrypted_content: `${who.toUpperCase()}_ENCRYPTED`,
					summary: [],
				}),
			},
			...parts,
		],
		api: gpt.api,
		provider: gpt.provider,
		model: gpt.id,
		usage: USAGE,
		stopReason: parts.some((part) => part.type === "toolCall")
			? "toolUse"
			: "stop",
		timestamp: 2,
	});
	const said = (id: string, phase: string) =>
		JSON.stringify({ v: 1, id, phase });
	const answered = (toolCallId: string) => ({
		...result("read_attachment", "a file", {}),
		toolCallId,
	});
	const history: Messages = [
		{ role: "user", content: "Hello.", timestamp: 1 },
		response("ann", [
			{
				type: "text",
				text: "Looking.",
				textSignature: said("msg_ann", "commentary"),
			},
			{
				type: "toolCall",
				id: "call_ann|fc_ann",
				name: "read_attachment",
				arguments: {},
			},
		]),
		answered("call_ann|fc_ann"),
		response("ann2", [
			{
				type: "text",
				text: "Done.",
				textSignature: said("msg_ann2", "final_answer"),
			},
		]),
		{ role: "user", content: "Hi.", timestamp: 3 },
		response("bo", [
			{
				type: "toolCall",
				id: "call_bo|fc_bo",
				name: "read_attachment",
				arguments: {},
			},
		]),
		answered("call_bo|fc_bo"),
	];

	test("go with it from the next request, which keeps each call with its result and each message's phase", () => {
		const sent = memoryProjection(history, { shared: true, reader: "bo" });
		const items = responsesRequest(
			gpt,
			normalizeContext({ messages: (sent ?? history) as Message[] }),
			new Set(["openai"]),
		);
		const text = JSON.stringify(items);
		for (const paired of ["rs_ann", "ANN_ENCRYPTED", "fc_ann", "msg_ann"])
			expect(text).not.toContain(paired);
		expect(items).toContainEqual(
			expect.objectContaining({ type: "function_call", call_id: "call_ann" }),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				type: "function_call_output",
				call_id: "call_ann",
			}),
		);
		for (const phase of ["commentary", "final_answer"])
			expect(items).toContainEqual(
				expect.objectContaining({ type: "message", phase }),
			);
		// The running turn replays its own reasoning, paired as it was.
		expect(text).toContain("rs_bo");
		expect(items).toContainEqual(
			expect.objectContaining({
				type: "function_call",
				id: "fc_bo",
				call_id: "call_bo",
			}),
		);
	});
});
