import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { WEB_APP } from "../index.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

describeDb("gate refresh while preparing a task draft", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let forOwner: TaskLedger["forOwner"];
	let source: { kind: "task"; taskId: string; conversationId: string };
	beforeAll(async () => {
		app = await bootHandoff();
		forOwner = app.ledger.forOwner;
		const parent = await app.book.change(
			await app.book.create({
				title: "source",
				description: "",
				assignee: "scout",
			}),
			{ kind: "newSession" },
		);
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
		delete app.controls.verify;
		delete app.controls.blocked;
		app.host.context.services.get(WEB_APP).onboarding.changed(app.owner);
	});
	afterAll(async () => app?.stop());

	for (const phase of ["login", "source"]) {
		for (const revoke of [false, true]) {
			test(`${phase}: ${revoke ? "deny a revoked owner" : "retry reads but save just once"}`, async () => {
				let refreshed = false;
				let reads = 0;
				let readsAtWrite = 0;
				function refresh() {
					if (refreshed) return;
					refreshed = true;
					app.controls.blocked = revoke;
					app.host.context.services.get(WEB_APP).onboarding.changed(app.owner);
				}
				app.ledger.forOwner = (speaker) => {
					const book = forOwner(speaker);
					// Admission is complete. The next verifier call is the draft's work login.
					if (phase === "login")
						app.controls.verify = async () => {
							refresh();
							return "owner";
						};
					const { get, create } = book;
					book.get = async (id) => {
						const result = await get(id);
						if (id === source.taskId) {
							reads++;
							if (phase === "source") refresh();
						}
						return result;
					};
					book.create = (input) => {
						readsAtWrite = reads;
						return create(input);
					};
					return book;
				};
				const title = crypto.randomUUID();
				const response = await rest(app, "tasks", {
					method: "POST",
					headers: { "x-task-principal": encodeURIComponent(app.owner) },
					body: JSON.stringify({ title, assignee: "scout", work: { source } }),
				});
				expect(refreshed).toBe(true);
				expect(response.status).toBe(revoke ? 404 : 200);
				const saved = await app.book.list({ query: title });
				expect(saved).toHaveLength(revoke ? 0 : 1);
				expect(app.turns).toHaveLength(0);
				if (!revoke) {
					expect(readsAtWrite).toBeGreaterThanOrEqual(2);
					expect(await response.json()).toMatchObject({
						id: saved[0]?.id,
						work: { source },
					});
				}
			});
		}
	}
});
