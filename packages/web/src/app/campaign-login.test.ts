import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootLogin } from "../testing/work-handoff-host.ts";

describeDb("campaign delivery after source resolution", () => {
	let app: Awaited<ReturnType<typeof bootLogin>>;
	let sessions: WebSessions;
	let root: string;
	let id: string;
	beforeAll(async () => {
		app = await bootLogin(true);
		sessions = new WebSessions(app.host.context.database(), { days: 1 });
		const task = await app.book.change(
			await app.book.create({ assignee: "scout", title: "original brief" }),
			{ kind: "newSession" },
		);
		const link = task.sessions.at(-1);
		if (!link || !app.team.taskConversation) throw new Error("no campaign");
		root = `tasks/${task.id}`;
		id = link.conversationId;
		app.controls.during = async ({ speaker, agent, channel }) => {
			const worker = app.ledger.forTurn({ speaker, agent, channel });
			if (!worker.closeCampaign) throw new Error("no closing");
			await worker.closeCampaign({
				result: "done",
				evidence: "verified",
				unfinished: [],
			});
		};
		const session = await app.team.taskConversation(app.speaker, app.book, id);
		expect((await session.run("check")).ok).toBe(true);
	}, 30000);
	afterAll(async () => app?.stop());

	for (const kind of ["campaigns", "closings"]) {
		for (const view of ["list", "detail"]) {
			for (const change of ["logout", "gate"]) {
				test(`${kind} ${view} withheld on ${change} during final scope lookup`, async () => {
					const { token } = await sessions.create(
						app.actor("owner"),
						app.owner,
					);
					const path = `${root}/${kind}${view === "detail" ? `/${id}` : ""}`;
					const read = () =>
						rest(app, path, {
							headers: {
								"x-task-principal": encodeURIComponent(app.owner),
								cookie: `__Secure-rt_session=${token}`,
							},
						});
					expect(await (await read()).text()).toContain(id);
					const original = app.ledger.forOwner;
					let checks = 0;
					app.ledger.forOwner = (speaker) => {
						const book = original(speaker);
						const scope = book.workScope;
						if (!scope) throw new Error("no task scope");
						book.workScope = async (...args) => {
							const result = await scope(...args);
							if (++checks === 2) {
								if (change === "logout")
									expect(await sessions.end(token)).toBeDefined();
								else app.controls.blocked = true;
							}
							return result;
						};
						return book;
					};
					try {
						const response = await read();
						expect(checks).toBe(2);
						expect(response.status).toBe(404);
						expect(await response.text()).not.toContain(id);
					} finally {
						app.ledger.forOwner = original;
						delete app.controls.blocked;
					}
				});
			}
		}
	}
});
