import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootLogin } from "../testing/work-handoff-host.ts";

describeDb("campaign history admission across source reads", () => {
	let app: Awaited<ReturnType<typeof bootLogin>>;
	let sessions: WebSessions;
	let forOwner: TaskLedger["forOwner"];
	beforeAll(async () => {
		app = await bootLogin(true);
		forOwner = app.ledger.forOwner;
		sessions = new WebSessions(app.host.context.database(), { days: 1 });
	}, 30000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		app.ledger.forOwner = forOwner;
		delete app.controls.blocked;
		delete app.controls.during;
	});

	async function closed() {
		const task = await app.book.change(
			await app.book.create({ assignee: "scout", title: "private brief" }),
			{ kind: "newSession" },
		);
		const id = task.sessions[0]?.conversationId;
		if (!id || !app.team.taskConversation) throw new Error("no session");
		app.controls.during = async ({ speaker, agent, channel }) => {
			const worker = app.ledger.forTurn({ speaker, agent, channel });
			await worker.closeCampaign?.({
				result: "private answer",
				evidence: "private source",
				unfinished: [],
			});
		};
		const session = await app.team.taskConversation(app.speaker, app.book, id);
		expect((await session.run("check")).ok).toBe(true);
		delete app.controls.during;
		const root = `tasks/${task.id}/campaign-history`;
		return { task, id, root, detail: `${root}/${id}` };
	}

	async function login() {
		const { token } = await sessions.create(app.actor("owner"), app.owner);
		const http = (path: string, body?: unknown) =>
			rest(app, path, {
				headers: {
					"x-task-principal": encodeURIComponent(app.owner),
					cookie: `__Secure-rt_session=${token}`,
				},
				...(body !== undefined && {
					method: "POST",
					body: JSON.stringify(body),
				}),
			});
		let revoked = false;
		function revoke(loss: string, when: (read: number) => boolean) {
			let reads = 0;
			app.ledger.forOwner = (speaker) => {
				const book = forOwner(speaker);
				const scope = book.workScope;
				if (!scope) throw new Error("no scope");
				book.workScope = async (...args) => {
					const result = await scope(...args);
					if (!revoked && when(++reads)) {
						if (loss === "logout")
							expect(await sessions.end(token)).toBeDefined();
						else app.controls.blocked = true;
						revoked = true;
					}
					return result;
				};
				return book;
			};
		}
		async function withheld(response: Response) {
			expect(revoked).toBe(true);
			expect(response.status).toBe(404);
			expect(await response.json()).toEqual({ error: "There is no such API." });
		}
		return { http, revoke, withheld };
	}

	for (const loss of ["logout", "gate"]) {
		for (const view of ["list", "detail"]) {
			test(`${view}: ${loss} during final source read`, async () => {
				const { root, detail, id } = await closed();
				const path = view === "list" ? root : detail;
				const { http, revoke, withheld } = await login();
				expect(await (await http(path)).text()).toContain(id);
				revoke(loss, (read) => read === 2);
				await withheld(await http(path));
			});
		}
	}

	for (const action of ["followup", "again"]) {
		for (const loss of ["logout", "gate", "none"]) {
			test(`${action}: ${loss} at dispatch, replay spends no second turn`, async () => {
				const { task, detail } = await closed();
				const path = `${detail}/${action}`;
				const body = {
					version: task.version,
					assignmentVersion: task.assignmentVersion,
					requestId: crypto.randomUUID(),
					text: "check again",
				};
				const { http, revoke, withheld } = await login();
				const before = app.turns.length;
				let published = false;
				const off = await app.book.onStatusChange(() => {
					published = true;
				});
				try {
					if (loss !== "none") revoke(loss, () => published);
					const response = await http(path, body);
					expect(app.turns.length - before).toBe(loss === "none" ? 1 : 0);
					if (loss === "none") expect(response.status).toBe(200);
					else await withheld(response);
				} finally {
					off();
				}
				delete app.controls.blocked;
				const saved = await app.book.get(task.id);
				expect(saved?.sessions).toHaveLength(action === "again" ? 2 : 1);
				const retry = await login();
				expect(
					(await retry.http(path, { ...body, version: saved?.version })).status,
				).toBe(409);
				expect(app.turns.length - before).toBe(loss === "none" ? 1 : 0);
				expect(await app.book.get(task.id)).toEqual(saved);
			});
		}
	}
});
