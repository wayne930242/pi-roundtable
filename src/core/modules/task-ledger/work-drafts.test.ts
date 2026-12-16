import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeRuntime } from "../../agents/agent-team-fake-runtime.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { describeDb } from "../../testing/database.ts";
import { testHost } from "../../testing/test-host.ts";

class Runtime extends FakeRuntime {
	async steer() {
		return false;
	}
	pendingConfirmation() {
		return undefined;
	}
}

async function boot() {
	const runtime = new Runtime();
	const principal = crypto.randomUUID();
	const identity = { provider: "draft-test", subject: principal };
	const team = crypto.randomUUID();
	const host = await testHost({
		discord: false,
		runtime,
		config: {
			team: { id: team },
			access: {
				owners: [
					{ name: "Ada", principal, identities: [`draft-test:${principal}`] },
					{ name: "Bo", principal: "bo" },
				],
			},
			coordinator: "guide",
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: name,
				prompt: "Answer questions.",
			})),
		},
		plugins: [
			taskLedger(),
			{
				name: "desk",
				setup: () => ({
					surfaces: [
						{
							surface: "desk",
							agentRooms: true,
							agentRoomsOwnersOnly: true,
							start: async () => undefined,
							sendReply: async () => undefined,
						},
					],
				}),
			},
		],
	});
	try {
		const { services } = host.context;
		const server = services.get(AGENTS);
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const people = services.get(IDENTITY);
		const speaker = {
			...(await people.speakerFor(principal)),
			identity,
			id: `draft-test:${principal}`,
		};
		const ledger = services.get(TASK_LEDGER);
		const tab = () => ledger.forOwner(speaker);
		return {
			host,
			team,
			runtime,
			speaker,
			server,
			ledger,
			tab,
			book: tab(),
			sql: host.context.database(),
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

describeDb("starting work from an owner's saved document", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot();
	});
	afterAll(async () => {
		await h?.host.stop();
	});

	test("an unlinked login cannot fetch, search or replace a saved brief even while the principal remains an owner", async () => {
		const { sql, speaker, book } = h;
		const task = await book.create({ description: "private draft" });
		const { provider, subject } = speaker.identity;
		await sql`DELETE FROM principal_identities WHERE provider=${provider} AND subject=${subject}`;
		try {
			const reads = await Promise.allSettled([
				book.get(task.id),
				book.list({ query: task.description }),
				book.change(task, { kind: "assign", agent: "scout" }),
			]);
			expect(
				reads.map((r) => (r.status === "rejected" ? r.reason.code : "leaked")),
			).toEqual(["denied", "denied", "denied"]);
		} finally {
			await sql`INSERT INTO principal_identities (provider, subject, principal_id, source) VALUES (${provider}, ${subject}, ${speaker.principalId}, 'config')`;
		}
		expect(await book.get(task.id)).toEqual(task);
	});

	test("legacy preparation cannot deliver an unconfirmed saved document from either tab", async () => {
		const { book, tab, server, speaker, runtime } = h;
		const input = {
			title: "branch",
			description: "not confirmed",
			assignee: "scout",
			work: {},
		};
		const draft = await book.create(input);
		const before = runtime.turns.length;
		const prepared = await book
			.change(draft, { kind: "newSession" })
			.catch((error) => {
				expect(error.code).toBe("conflict");
				return undefined;
			});
		if (prepared) {
			const id = prepared.sessions[0]?.conversationId;
			const open = server.team.taskConversation;
			if (!id || !open) throw new Error("missing task conversation");
			await Promise.all(
				[book, tab()].map(async (manager) => {
					const conversation = await open(speaker, manager, id);
					await conversation.handoff(
						draft.description,
						undefined,
						undefined,
						crypto.randomUUID(),
					);
				}),
			);
		}
		expect(runtime.turns.length - before).toBe(0);
		expect((await book.get(draft.id))?.sessions).toEqual([]);
	});
});
