import { afterEach, expect } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { TransactionSQL } from "bun";
import { TASK_LEDGER, taskLedger } from "../builtin/task-ledger.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { defineTool } from "../plugin-api/define.ts";
import type {
	ManagedAdmission,
	ManagedCard,
} from "../plugin-api/managed-approvals.ts";
import { AGENTS, BACKGROUND_TURNS, IDENTITY } from "../plugin-api/services.ts";
import { ada, managedFixture, required } from "./managed-fixture.ts";
import { appRooms } from "./prompt-capture-rooms.ts";
import { testHost } from "./test-host.ts";

export function taskApprovalFixture() {
	const fixture = managedFixture(undefined, true);
	let shutdown: (() => Promise<void>) | undefined;
	let prior:
		| { team: string; fixture: Awaited<ReturnType<typeof fixture>> }
		| undefined;
	afterEach(async () => {
		await shutdown?.();
		shutdown = undefined;
		prior = undefined;
	});
	return async function boot(
		campaigns = true,
		optIn = true,
		team = crypto.randomUUID(),
	) {
		await shutdown?.();
		shutdown = undefined;
		// A restart must keep the original Pi history or every receipt is hidden.
		const previous = prior?.team === team ? prior.fixture : undefined;
		previous?.restart();
		const f = previous ?? (await fixture(true, false, true));
		prior = { team, fixture: f };
		const api = f.service(),
			runtime = f.runtime();
		const register = api.register.bind(api);
		api.register = (source) =>
			register({
				...source,
				async check(tx, call, event) {
					await f.state.check(event, tx);
					return source.check(tx, call, event);
				},
			});
		const login = { provider: "desk", subject: "8" };
		f.state.named = async () => [ada.principalId];
		const turns: TurnRequest[] = [];
		const run = runtime.runTurn.bind(runtime);
		runtime.runTurn = async (request) => {
			turns.push(request);
			return run(request);
		};
		const approvals = {
			tools: [f.spec.name],
			async authorize(_tx: TransactionSQL, admission: ManagedAdmission) {
				const actor = f.state.logins.get(admission);
				if (!actor || !f.state.allowed) return;
				return {
					actor,
					identity: login,
					read: true,
					decide: f.state.canDecide,
					stop: f.state.canStop,
					current: () => f.state.valid,
				};
			},
		};
		const host = await testHost({
			discord: false,
			config: {
				database: { url: f.url },
				team: { id: team },
				access: {
					owners: [
						{
							name: "Ada",
							principal: ada.principalId,
							identities: [ada.identity],
						},
					],
				},
				coordinator: "guide",
				agents: ["guide", "infra"].map((name) => ({
					name,
					displayName: name,
					prompt: "Check.",
				})),
			},
			runtime,
			plugins: [
				taskLedger({ campaigns, ...(optIn && { approvals }) }),
				appRooms,
				{
					name: "bundle",
					setup: () => ({ tools: [defineTool(f.spec)] }),
				},
			],
		});
		shutdown = host.stop;
		const { services, queue } = host.context;
		const server = services.get(AGENTS);
		const ledger = services.get(TASK_LEDGER);
		const speaker = {
			...(await services.get(IDENTITY).speakerFor(ada.principalId)),
			id: ada.identity,
			identity: login,
		};
		const deadline = Date.now() + 3000;
		while (!server.directory.agent("infra") && Date.now() < deadline)
			await Bun.sleep(10);
		const open = required(server.team.taskConversation);
		const book = ledger.forOwner(speaker);
		const script = (count = 1) =>
			f.core.setResponses([
				fauxAssistantMessage(
					Array.from({ length: count }, () =>
						fauxToolCall(f.spec.name, { items: ["a", "b"] }),
					),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("Waiting."),
			]);
		const list = () => api.list(ada);
		async function prepare() {
			const task = await book.change(await book.create({ assignee: "infra" }), {
				kind: "newSession",
			});
			const id = required(task.sessions[0]).conversationId;
			const handle = await open(speaker, book, id);
			const history = async () => required(await book.history(id)).messages;
			const status = async () =>
				(await book.statusCards()).find((c) => c.conversationId === id)?.status;
			const issue = async (count = 1) => {
				script(count);
				expect(await handle.handoff("go")).toMatchObject({ ok: true });
				expect(turns.at(-1)?.approvalOrigin).toBeDefined();
				const cards = await list();
				expect(cards).toHaveLength(count);
				return required(cards[0]);
			};
			async function revoke(reason: string) {
				const sql = host.context.database();
				if (reason === "assignment")
					return book.change(
						await book.change(task, { kind: "assign", agent: "guide" }),
						{ kind: "assign", agent: "infra" },
					);
				if (reason === "archive") return book.change(task, { kind: "archive" });
				if (reason === "revision")
					return book.change(task, {
						kind: "edit",
						title: "different",
						description: "different",
					});
				if (reason === "owner")
					return sql`DELETE FROM principal_roles WHERE principal_id=${ada.principalId} AND role='owner'`;
				if (reason === "login")
					return sql`DELETE FROM principal_identities WHERE principal_id=${ada.principalId}`;
				if (reason === "close")
					return sql`INSERT INTO ledger_campaign_closings (conversation_id,result,evidence,unfinished) VALUES (${id},'done','file','[]')`;
				throw new Error(reason);
			}
			return { task, id, handle, issue, history, status, revoke };
		}
		const wait = async (card: ManagedCard, phases: string[]) => {
			const limit = Date.now() + 3000;
			for (;;) {
				const [row] =
					await f.sql`SELECT phase FROM approval_operations WHERE ref=${card.ref}`;
				if (phases.includes(row.phase) || Date.now() > limit) return row.phase;
				await Bun.sleep(10);
			}
		};
		return {
			...f,
			api,
			runtime,
			ledger,
			team,
			serviceSql: f.sql,
			sql: host.context.database(),
			book,
			resume: (id: string) => open(speaker, book, id),
			turns,
			prepare,
			script,
			queue,
			background: services.get(BACKGROUND_TURNS),
			list,
			wait,
		};
	};
}
