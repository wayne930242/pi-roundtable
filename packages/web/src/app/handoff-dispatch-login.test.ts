import { expect, test } from "bun:test";
import type { TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootLogin } from "../testing/work-handoff-host.ts";

describeDb(
	"cross-host logout between final handoff recheck and dispatch",
	() => {
		for (const mode of ["draft", "campaign draft", "standing repeat"]) {
			const repeat = mode === "standing repeat";
			for (const login of ["live", "logout", "replacement"]) {
				const logout = login !== "live";
				test(`${mode}: ${login} ${logout ? "prevents delivery" : "delivers once"}`, async () => {
					const app = await bootLogin(mode !== "draft");
					try {
						const sessions = new WebSessions(app.host.context.database(), {
							days: 1,
						});
						const { token } = await sessions.create(
							app.actor("owner"),
							app.owner,
						);
						const task = await app.book.create({
							work: {},
							description: "initial document",
							assignee: "scout",
						});
						const start = (current: TaskSummary, again = false) =>
							rest(app, `tasks/${task.id}/${again ? "standing/" : ""}start`, {
								method: "POST",
								headers: {
									"x-task-principal": encodeURIComponent(app.owner),
									cookie: `__Secure-rt_session=${token}`,
								},
								body: JSON.stringify({
									version: current.version,
									assignmentVersion: current.assignmentVersion,
									requestId: crypto.randomUUID(),
								}),
							});
						if (repeat) {
							expect((await start(task)).status).toBe(200);
							const initial = await app.book.get(task.id);
							const source = initial?.work?.initial?.conversationId;
							const request = await app.book.requestStanding?.({
								taskId: task.id,
								requestId: crypto.randomUUID(),
							});
							if (!source || !initial || !request)
								throw Error("missing standing source");
							await app.book.confirmStanding?.({
								id: request.id,
								version: 1,
								taskId: task.id,
								taskVersion: initial.version,
								source,
								document: "standing document",
								assignee: "scout",
								schedules: [
									{ kind: "once", date: "2099-01-02", time: "15:30" },
								],
							});
						}
						const current = await app.book.get(task.id);
						if (!current) throw Error("missing task");
						const before = app.turns.length;
						let published = false;
						let crossed = false;
						const off = await app.book.onStatusChange(() => {
							published = true;
						});
						const original = app.ledger.forOwner;
						app.ledger.forOwner = (speaker) => {
							const book = original(speaker);
							const guarded = <T extends { recheck(): Promise<void> }>(
								input: T,
							) => ({
								...input,
								recheck: async () => {
									await input.recheck();
									// Publication follows the committed handoff. End the login from a
									// separate store after the last asynchronous surface authorization.
									if (!published || crossed) return;
									if (logout) {
										if (!(await sessions.end(token)))
											throw Error("logout failed");
										// A fresh login for the same owner cannot authorize the old request.
										if (login === "replacement")
											await sessions.create(app.actor("owner"), app.owner);
									}
									crossed = app.turns.length === before;
								},
							});
							if (repeat) {
								const open = book.startNextCampaign;
								if (!open) throw Error("missing starter");
								book.startNextCampaign = (target, input) =>
									open(target, guarded(input));
							} else {
								const open = book.startDraft;
								book.startDraft = (target, input) =>
									open(target, guarded(input));
							}
							return book;
						};
						const response = await start(current, repeat).finally(off);
						expect(crossed).toBeTrue();
						const saved = await app.book.get(task.id);
						const id = saved?.sessions.find(
							(s) =>
								!current.sessions.some(
									(old) => old.conversationId === s.conversationId,
								),
						)?.conversationId;
						if (!id) throw Error("missing submitted conversation");
						const document = repeat ? "standing document" : "initial document";
						const messages = (await app.book.history(id))?.messages;
						expect(messages?.[0]).toMatchObject({
							role: "handoff",
							text: document,
						});
						expect(app.turns.length - before).toBe(logout ? 0 : 1);
						expect(response.status).toBe(logout ? 404 : 200);
						if (logout) {
							expect(messages).toHaveLength(1);
							expect(await app.book.campaign?.(id)).toBeUndefined();
						} else {
							expect(app.turns.at(-1)?.agent?.name).toBe("scout");
							expect(app.turns.at(-1)?.text).toContain(document);
						}
					} finally {
						await app.stop();
					}
				}, 30000);
			}
		}
	},
);
