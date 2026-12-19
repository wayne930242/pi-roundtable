import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger, TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

const fields = () => ({
	title: `private-${crypto.randomUUID()}`,
	description: "private handoff",
	assignee: "scout",
});
const start = ({ version, assignmentVersion }: TaskSummary) => ({
	version,
	assignmentVersion,
	requestId: crypto.randomUUID(),
});
const edit = ({ version }: TaskSummary) => ({
	version,
	change: { kind: "progress", text: "saved progress" },
});

for (const loss of ["logout", "gate", "verifier"]) {
	describeDb(`task source checks during ${loss}`, () => {
		let app: Awaited<ReturnType<typeof bootHandoff>>;
		let forOwner: TaskLedger["forOwner"];
		let sessions: WebSessions;
		let source: { kind: "task"; taskId: string; conversationId: string };
		beforeAll(async () => {
			app = await (loss === "logout" ? bootLogin() : bootHandoff());
			forOwner = app.ledger.forOwner;
			// A separate store shares the database, not the listener's local vetoes.
			sessions = new WebSessions(app.host.context.database(), { days: 1 });
			const parent = await app.book.change(await app.book.create(fields()), {
				kind: "newSession",
			});
			const link = parent.sessions[0];
			if (!link) throw new Error("missing source");
			source = {
				kind: "task",
				taskId: parent.id,
				conversationId: link.conversationId,
			};
		}, 30_000);
		afterEach(() => {
			app.ledger.forOwner = forOwner;
			delete app.controls.blocked;
			delete app.controls.verify;
		});
		afterAll(async () => app?.stop());

		const draft = () =>
			app.book.create({
				...fields(),
				work: { source: JSON.stringify(source) },
			});

		async function login() {
			const token =
				loss === "logout"
					? (await sessions.create(app.actor("owner"), app.owner)).token
					: undefined;
			const http = (path: string, body?: unknown) =>
				rest(app, path, {
					headers: {
						"x-task-principal": encodeURIComponent(app.owner),
						...(token && { cookie: `__Secure-rt_session=${token}` }),
					},
					...(body !== undefined && {
						method: "POST",
						body: JSON.stringify(body),
					}),
				});
			let interrupted = false;
			async function revoke() {
				if (interrupted) return;
				if (token) expect(await sessions.end(token)).toBeDefined();
				else if (loss === "gate") app.controls.blocked = true;
				else app.controls.verify = async () => "other";
				interrupted = true;
			}
			function interrupt(
				when: (read: number) => boolean = () => true,
				id = source.taskId,
			) {
				let reads = 0;
				app.ledger.forOwner = (speaker) => {
					const book = forOwner(speaker);
					const get = book.get;
					book.get = async (key) => {
						const result = await get(key);
						if (key === id && !interrupted && when(++reads)) await revoke();
						return result;
					};
					return book;
				};
			}
			async function withheld(response: Response) {
				expect(interrupted).toBe(true);
				expect(response.status).toBe(404);
				expect(await response.json()).toEqual({
					error: "There is no such API.",
				});
			}
			return { http, interrupt, revoke, withheld };
		}

		for (const view of ["detail", "list", "page"]) {
			test(`withholds ${view} after resolving the final source`, async () => {
				const task = await draft();
				const { http, interrupt, withheld } = await login();
				const path =
					view === "detail"
						? `tasks/${task.id}`
						: `tasks?query=${task.title}${view === "page" ? "&limit=1" : ""}`;
				expect(await (await http(path)).text()).toContain(task.title);
				interrupt();
				await withheld(await http(path));
			});
		}

		for (const committed of [false, true]) {
			const phase = committed ? "receipt" : "write";
			test(`create: refuse the ${phase}, never undo a commit`, async () => {
				const input = { ...fields(), work: { source } };
				const { http, interrupt, withheld } = await login();
				interrupt((read) => read === (committed ? 2 : 1));
				const response = await http("tasks", input);
				const saved = await app.book.list({ query: input.title });
				expect(saved).toHaveLength(committed ? 1 : 0);
				await withheld(response);
			});

			test(`edit: refuse the ${phase}, never undo a commit`, async () => {
				const task = await draft();
				const { http, interrupt, withheld } = await login();
				interrupt((read) => read === (committed ? 2 : 1));
				const response = await http(`tasks/${task.id}`, edit(task));
				const saved = await app.book.get(task.id);
				expect(saved?.version).toBe(task.version + Number(committed));
				expect(saved?.progress).toBe(
					committed ? "saved progress" : task.progress,
				);
				await withheld(response);
			});
		}

		if (loss === "logout") {
			test("a plain edit cannot commit after its task lookup loses the login", async () => {
				const task = await app.book.create(fields());
				const { http, interrupt, withheld } = await login();
				interrupt(undefined, task.id);
				const response = await http(`tasks/${task.id}`, edit(task));
				expect(await app.book.get(task.id)).toEqual(task);
				await withheld(response);
			});
		}

		test("a continued handoff cannot dispatch after its last revision check loses access", async () => {
			const task = await draft();
			const { http, interrupt, withheld } = await login();
			const path = `tasks/${task.id}`;
			expect((await http(`${path}/start`, start(task))).status).toBe(200);
			const started = await app.book.get(task.id);
			const id = started?.work?.initial?.conversationId;
			if (!started || !id) throw new Error("missing handoff");
			const before = app.turns.length;
			let published = false;
			const off = await app.book.onStatusChange(() => {
				published = true;
			});
			try {
				interrupt(() => published, task.id);
				const response = await http(`${path}/sessions/${id}/send`, {
					...start(started),
					text: "continue",
				});
				expect(app.turns.length).toBe(before);
				expect((await app.book.history(id))?.messages.at(-1)?.text).toBe(
					"continue",
				);
				await withheld(response);
			} finally {
				off();
			}
		});

		for (const phase of [
			"confirmation",
			"reservation",
			"dispatch",
			"receipt",
		]) {
			test(`handoff: revoke during ${phase} source resolution`, async () => {
				const task = await draft();
				const { http, revoke, withheld } = await login();
				const before = app.turns.length;
				let stage = "confirmation";
				const off = await app.book.onStatusChange(() => {
					if (stage === "reservation") stage = "dispatch";
				});
				try {
					app.ledger.forOwner = (speaker) => {
						const book = forOwner(speaker);
						const { workScope, startDraft } = book;
						if (!workScope) throw new Error("missing task scope");
						// The first recheck inside startDraft precedes the reservation write.
						book.startDraft = (target, input) => {
							if (target.id === task.id) stage = "reservation";
							return startDraft(target, input);
						};
						book.workScope = async (taskId, conversationId) => {
							const scope = await workScope(taskId, conversationId);
							const current = app.turns.length > before ? "receipt" : stage;
							if (
								scope &&
								taskId === source.taskId &&
								conversationId === source.conversationId &&
								current === phase
							)
								await revoke();
							return scope;
						};
						return book;
					};
					const body = start(task);
					// A stale confirmation must not disclose even a revision conflict.
					if (phase === "confirmation") body.version++;
					const response = await http(`tasks/${task.id}/start`, body);
					const saved = await app.book.get(task.id);
					if (phase === "dispatch" || phase === "receipt") {
						expect(saved?.sessions).toHaveLength(1);
						expect(saved?.work?.initial?.document).toBe(task.description);
						const id = saved?.sessions[0]?.conversationId;
						if (!id) throw new Error("missing handoff");
						expect(saved?.work?.initial?.conversationId).toBe(id);
						const messages = (await app.book.history(id))?.messages;
						expect(messages?.map(({ role, text }) => [role, text])).toEqual([
							["handoff", task.description],
							...(phase === "receipt" ? [["assistant", "done"]] : []),
						]);
					} else expect(saved).toEqual(task);
					expect(app.turns.length - before).toBe(phase === "receipt" ? 1 : 0);
					await withheld(response);
				} finally {
					off();
				}
			});
		}
	});
}
