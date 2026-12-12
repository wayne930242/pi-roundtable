import { describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import type { PluginContext, Service } from "pi-roundtable";
import { partial, silentLogger } from "pi-roundtable/testing";
import { webChat } from "./plugin.ts";
import { memoryAttachments } from "./testing/memory-attachments.ts";

const verifier = async () => {
	throw new Error("no tokens in this test");
};
const base = {
	verifier,
	origins: ["https://chat.example.test"],
	personas: [{ kind: "helpdesk", prompt: () => "Help." }],
};

/** What setup needs of the context, with the attachment port the test gives. */
function contextOver(attachments: PluginContext["attachments"] | undefined) {
	return partial<PluginContext>({
		logger: silentLogger(),
		database: () => partial<SQL>({}),
		env: partial<PluginContext["env"]>({ agentTools: "full" }),
		...(attachments ? { attachments } : {}),
	});
}

async function service(
	attachments: PluginContext["attachments"] | undefined,
	limits: Parameters<typeof webChat>[0]["limits"] = {},
): Promise<Service> {
	const contribution = await webChat({ ...base, limits }).setup(
		contextOver(attachments),
	);
	const [one] = contribution.services ?? [];
	if (!one) throw new Error("the plugin contributed no service");
	return one;
}

test("it refuses to set up on a core that keeps no attachments, naming the version", async () => {
	// A core before 0.9.2 has no such member at all.
	const old = {
		logger: silentLogger(),
		database: () => ({}),
	} as unknown as PluginContext;
	await expect(
		Promise.resolve().then(() => webChat(base).setup(old)),
	).rejects.toThrow("pi-roundtable 0.9.2");
});

const upload = (port: ReturnType<typeof memoryAttachments>) =>
	port.save("web:c1", "ada", {
		name: "a.txt",
		contentType: "text/plain",
		data: new TextEncoder().encode("x"),
	});

test("its service sweeps old uploads when the host starts, and as time passes, until it stops", async () => {
	let age = 10_000;
	const port = memoryAttachments(() => Date.now() - age);
	await upload(port);
	const swept = await service(port, { unsentUploadTtlMs: 100 });
	await swept.start?.();
	// The upload was older than its time to live at start.
	expect(port.staged.size).toBe(0);
	age = 0;
	await upload(port);
	for (let waited = 0; port.staged.size > 0; waited += 20) {
		if (waited > 3000) throw new Error("the upload was not swept");
		await Bun.sleep(20);
	}
	await swept.stop?.();
	age = 10_000;
	await upload(port);
	await Bun.sleep(400);
	expect(port.staged.size).toBe(1);
});

test("a host without a dataDir stops at start, naming the option", async () => {
	const refusing = memoryAttachments();
	refusing.discardPending = () => {
		throw new Error("no dataDir is configured");
	};
	const started = await service(refusing);
	await expect(Promise.resolve().then(() => started.start?.())).rejects.toThrow(
		"dataDir",
	);
});

test("limits it cannot honour stop the configuration", () => {
	for (const limits of [
		{ attachmentBytes: 26 * 1024 * 1024 },
		{ attachmentBytes: 0 },
		{ attachmentsPerMessage: 1.5 },
		{ usedAttachmentBytesPerPrincipal: 0 },
		{ attachmentTypes: ["PNG"] },
	])
		expect(() => webChat({ ...base, limits })).toThrow("webChat: limits.");
});

test("refuses invalid model-image and client argument limits before startup", () => {
	for (const modelImagesPerMessage of [-1, 0.5, 5, NaN])
		expect(() =>
			webChat({ ...base, limits: { modelImagesPerMessage } }),
		).toThrow("modelImagesPerMessage");
	for (const maxArgsBytes of [0, -1, 1.5, NaN, 65_536, 65_537])
		expect(() =>
			webChat({ ...base, limits: { clientCalls: { maxArgsBytes } } }),
		).toThrow("maxArgsBytes");
});

test("a client-call rate that reaches the frame rate stops the configuration, since answers are frames", () => {
	expect(() =>
		webChat({
			...base,
			limits: {
				rate: { messages: 60, perMs: 60_000 },
				clientCalls: { perMinute: 60 },
			},
		}),
	).toThrow("clientCalls.perMinute");
	expect(() =>
		webChat({
			...base,
			limits: {
				rate: { messages: 100, perMs: 60_000 },
				clientCalls: { perMinute: 60 },
			},
		}),
	).not.toThrow();
	expect(() => webChat(base)).not.toThrow();
});

describe("the formatting guidance of the web chat surface", () => {
	const surfaceOf = async (formatting?: string | false) => {
		const contribution = await webChat({
			...base,
			...(formatting === undefined ? {} : { formatting }),
		}).setup(contextOver(memoryAttachments()));
		return contribution.surfaces?.[0]?.formatting;
	};

	test("tells the model that full Markdown, tables included, renders", async () => {
		const told = await surfaceOf();
		expect(told).toContain("full Markdown");
		expect(told).toContain("tables");
		expect(told?.length).toBeLessThan(400);
	});

	test("is replaced by a text, and removed by false", async () => {
		expect(await surfaceOf("No tables, please.")).toBe("No tables, please.");
		expect(await surfaceOf(false)).toBeUndefined();
	});

	test("rejects an invalid block list in a JavaScript configuration", () => {
		for (const blocks of [true, ["tables"], ["constructor"]]) {
			// @ts-expect-error JavaScript callers do not get the block kind union.
			expect(() => webChat({ ...base, blocks })).toThrow("webChat: blocks");
		}
	});

	test("refuses a text with nothing in it when the plugin is made", () => {
		expect(() => webChat({ ...base, formatting: " " })).toThrow(
			"webChat: formatting is empty",
		);
	});
});

describe("on a chat-only host", () => {
	const chatOnly = (
		personas: Parameters<typeof webChat>[0]["personas"],
		runner?: PluginContext["env"]["runner"],
	) =>
		webChat({ ...base, personas }).setup(
			partial<PluginContext>({
				logger: silentLogger(),
				database: () => partial<SQL>({}),
				attachments: memoryAttachments(),
				env: partial<PluginContext["env"]>({ agentTools: "chat-only", runner }),
			}),
		);

	test("with a runner, a persona that selects bash sets up: its shell runs in the runner", async () => {
		const ops = [
			{
				kind: "ops",
				prompt: () => "Ops.",
				selection: { tools: ["bash", "read", "edit", "write"], groups: [] },
			},
		];
		const contribution = await chatOnly(ops, {
			driver: "socket",
			socket: "/run/roundtable-runner/runner.sock",
			commandTimeoutMs: 120_000,
			maxOutputBytes: 1_048_576,
			maxFileBytes: 10_485_760,
			keepDays: 30,
			minTier: "member",
		});
		expect(contribution.services?.length).toBeGreaterThan(0);
		await expect(Promise.resolve().then(() => chatOnly(ops))).rejects.toThrow(
			/persona "ops" selects bash, read, edit, write/,
		);
	});

	test("a persona that selects a shell or file tool stops setup, naming the persona and the tool", async () => {
		await expect(
			Promise.resolve().then(() =>
				chatOnly([
					{
						kind: "ops",
						prompt: () => "Ops.",
						selection: { tools: ["memory_add", "bash"], groups: [] },
					},
				]),
			),
		).rejects.toThrow(/persona "ops" selects bash/);
	});

	test("a persona with the default selection, or one without shell tools, sets up", async () => {
		const contribution = await chatOnly([
			{ kind: "helpdesk", prompt: () => "Help." },
			{
				kind: "notes",
				prompt: () => "Notes.",
				selection: { tools: ["memory_add"], groups: [] },
			},
		]);
		expect(contribution.services?.length).toBeGreaterThan(0);
	});
});
