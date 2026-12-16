import { FakeRuntime } from "../../agents/agent-team-fake-runtime.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import { appRooms } from "../prompt-capture-rooms.ts";
import { testHost } from "../test-host.ts";

class Runtime extends FakeRuntime {
	async steer() {
		return false;
	}
	pendingConfirmation() {
		return undefined;
	}
}

export async function draftHost(team: string) {
	const runtime = new Runtime();
	const host = await testHost({
		discord: false,
		runtime,
		config: {
			team: { id: team },
			access: { owners: [{ name: "Ada", principal: team }] },
			coordinator: "guide",
			agents: ["guide", "scout"].map((name) => ({
				name,
				displayName: name,
				prompt: "Answer questions.",
			})),
		},
		plugins: [taskLedger(), appRooms],
	});
	try {
		const { services, queue } = host.context;
		const server = services.get(AGENTS);
		const { directory, team: agents } = server;
		const deadline = Date.now() + 3000;
		while (!directory.agent("scout") && Date.now() < deadline)
			await Bun.sleep(10);
		const identity = services.get(IDENTITY);
		const speaker = await identity.speakerFor(team);
		const tab = () => services.get(TASK_LEDGER).forOwner(speaker);
		const open = agents.taskConversation;
		if (!open?.withSubmission) throw new Error("missing task conversations");
		return {
			server,
			identity,
			speaker,
			submit: open.withSubmission,
			book: tab(),
			open: (id: string) => open(speaker, tab(), id),
			runtime,
			queue,
			sql: host.context.database(),
			stop: host.stop,
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

// Exit with the request still admitted. No application-level finally block runs.
if (import.meta.main) {
	const [, , team, id] = process.argv;
	if (!team || !id || !process.env.ROUNDTABLE_TEST_DATABASE_URL)
		throw new Error("missing test fixture");
	const { book } = await draftHost(team);
	const draft = await book.get(id);
	if (!draft) throw new Error("missing saved draft");
	await book.startDraft(draft, {
		requestId: crypto.randomUUID(),
		veto: () => false,
		async recheck() {
			if ((await book.get(id))?.work?.initial) process.exit(42);
		},
	});
	throw new Error("dispatch preceded the crash");
}
