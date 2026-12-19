import { expect, test } from "bun:test";
import type { TaskWorkSource } from "../packages/web/src/api-types.ts";
import { rest } from "../packages/web/src/testing/e-host.ts";
import type { bootHandoff } from "../packages/web/src/testing/work-handoff-host.ts";
import type { ChannelKey } from "../src/core/domain/sessions.ts";
import {
	bindTaskHistory,
	taskHistoryWriter,
} from "../src/core/domain/task-history.ts";
import { CONVERSATIONS } from "../src/core/plugin-api/services.ts";

interface Fixture {
	host(): Awaited<ReturnType<typeof bootHandoff>>;
	sibling(): string;
	paused(
		title: string,
		archive?: string,
		thread?: boolean,
	): Promise<{
		key: ChannelKey;
		parent: ChannelKey;
		cid: string;
		task: { id: string };
		path: string;
		send(text: string): Promise<Response>;
	}>;
	http(path: string, body?: unknown): Promise<Response>;
	document: string;
	chain(source: TaskWorkSource): Promise<string>;
}

function must<T>(value: T | undefined) {
	if (!value) throw Error("missing scheduled source fixture");
	return value;
}

export function finalSourceRaces({
	host,
	sibling,
	paused,
	http,
	document,
	chain,
}: Fixture) {
	for (const target of [
		"history",
		"file",
		"status",
		"blank",
		"selection",
		"chain",
	]) {
		test(`final login loses the archive before ${target} delivery or creation`, async () => {
			const app = host();
			const archive = `late${target}`;
			const { task, path, cid } = await paused(archive, archive);
			const create = ["blank", "selection", "chain"].includes(target);
			let source = {
				kind: "task" as const,
				taskId: task.id,
				conversationId: cid,
			};
			if (target === "chain") {
				const conversationId = await chain(source);
				source = {
					kind: "task",
					taskId: must(await app.book.history(conversationId)).session.taskId,
					conversationId,
				};
			}
			const message = must(
				(await app.book.history(source.conversationId))?.messages[0],
			);
			const selection = { message: message.id, text: document };
			const bytes = "late file contents";
			let file: string | undefined;
			if (target === "file") {
				await app.host.seedTaskTurn(app.owner, cid, "saved input", {
					ok: true,
					text: "saved reply",
					files: [{ name: "late.txt", data: new TextEncoder().encode(bytes) }],
				});
				file = must(
					(await app.book.history(cid))?.messages.at(-1)?.files[0],
				).id;
			}
			const request = () =>
				create
					? http("tasks", {
							work: { source, ...(target !== "blank" && { selection }) },
						})
					: target === "file"
						? rest(app, `${path}/files/${file}`, { who: "owner" })
						: http(target === "status" ? "tasks/status" : `${path}/history`);
			// Measure the last verifier call before the effect on a successful twin.
			// A subsequent receipt check is too late to undo a created child.
			let calls = 0,
				atCreate = 0;
			const owner = app.ledger.forOwner;
			app.ledger.forOwner = (speaker) => {
				const book = owner(speaker),
					save = book.create;
				book.create = (...args) => {
					atCreate = calls;
					return save(...args);
				};
				return book;
			};
			app.controls.verify = async () => {
				calls++;
				return undefined;
			};
			try {
				const valid = await request();
				expect(valid.status).toBe(200);
				const token =
					target === "file"
						? bytes
						: target === "history"
							? document
							: source.taskId;
				expect(await valid.text()).toContain(token);
				const last = create ? atCreate : calls;
				expect(last).toBeGreaterThan(1);
				calls = 0;
				const before = await app.book.list();
				let removed = false;
				app.controls.verify = async () => {
					if (++calls === last) {
						await app.team.remove(archive);
						removed = true;
					}
					return undefined;
				};
				const res = await request();
				const body = await res.text();
				expect(removed).toBeTrue();
				expect({
					status: res.status,
					exposed: body.includes(token),
					inserted: (await app.book.list()).length - before.length,
				}).toEqual({
					status: target === "status" ? 200 : 404,
					exposed: false,
					inserted: 0,
				});
				if (target === "status") expect(body).toContain(sibling());
			} finally {
				app.ledger.forOwner = owner;
				delete app.controls.verify;
			}
		});
	}
	test("final login loses the source at child insertion, not just receipt delivery", async () => {
		const app = host();
		const { task, cid } = await paused("before insert", "insertlate");
		const before = await app.book.list();
		const owner = app.ledger.forOwner;
		let crossed = false;
		app.ledger.forOwner = (speaker) => {
			const book = owner(speaker),
				save = book.create;
			book.create = async (...args) => {
				await app.team.remove("insertlate");
				crossed = true;
				return save(...args);
			};
			return book;
		};
		try {
			const res = await http("tasks", {
				work: {
					source: { kind: "task", taskId: task.id, conversationId: cid },
				},
			});
			expect(crossed).toBeTrue();
			expect(res.status).toBe(404);
			expect(await app.book.list()).toHaveLength(before.length);
		} finally {
			app.ledger.forOwner = owner;
		}
	});
	for (const stage of ["input", "dispatch", "thread parent"]) {
		test(`registry exclusion changes at the ${stage} lock`, async () => {
			const app = host();
			const thread = stage === "thread parent";
			const {
				parent: key,
				cid,
				send,
			} = await paused(`record ${stage}`, undefined, thread);
			const registry = app.host.context.services.get(CONVERSATIONS);
			const hidden = "not a source";
			if (thread) await registry.remove?.(key);
			else await registry.register({ key, kind: "room", visibility: "shared" });
			app.controls.hideTitle = hidden;
			const before = app.turns.length;
			const open = must(app.team.taskConversation),
				submit = must(open.withSubmission);
			let changed = false;
			async function revoke() {
				const record = thread
					? await registry.register({
							key,
							kind: "room",
							visibility: "shared",
							title: hidden,
						})
					: await registry.setTitle(key, hidden);
				changed = record?.title === hidden;
			}
			open.withSubmission = (speaker, manager, request, run) => {
				if (stage === "input") {
					const save = must(taskHistoryWriter(manager));
					bindTaskHistory(manager, async (input) => {
						if (!changed) await revoke();
						return save(input);
					});
				} else {
					let published = false;
					const publish = must(manager.startRun),
						check = must(request.checkSession);
					manager.startRun = async (id) => {
						const lease = await publish(id);
						published = true;
						return lease;
					};
					request.checkSession = async (tx) => {
						if (published && !changed) await revoke();
						return check(tx);
					};
				}
				return submit(speaker, manager, request, run);
			};
			try {
				const res = await send("owner input");
				expect(changed).toBeTrue();
				expect({
					status: res.status,
					turns: app.turns.length - before,
					admitted: !!(await app.book.campaign?.(cid)),
					messages: (await app.book.history(cid))?.messages.map((m) => m.text),
				}).toEqual({
					status: 404,
					turns: 0,
					admitted: false,
					messages: stage === "input" ? [document] : [document, "owner input"],
				});
			} finally {
				open.withSubmission = submit;
				delete app.controls.hideTitle;
				await registry.setTitle(key, undefined);
			}
		});
	}
}
