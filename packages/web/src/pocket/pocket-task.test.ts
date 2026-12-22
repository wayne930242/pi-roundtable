import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { ofType } from "../testing/e-host.ts";
import { pocketHost } from "../testing/pocket-host.ts";

describeDb("private task links", () => {
	let app: Awaited<ReturnType<typeof pocketHost>>;
	beforeAll(async () => {
		app = await pocketHost();
	});
	afterAll(async () => app?.stop());

	test("a crash before recording the link rolls back; loss of the committed receipt and racing retries never duplicate a task", async () => {
		const id = crypto.randomUUID();
		const note = await app.put(id, { title: "private", body: "do not copy" });
		const create = {
			requestId: crypto.randomUUID(),
			title: "public brief",
			assignee: "scout",
		};
		const forOwner = app.ledger.forOwner;
		let crash = "before link";
		let reached = "";
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			return {
				...book,
				async create(fields, record) {
					await book.create(fields, async (tx, taskId) => {
						if (crash === "before link") {
							reached = crash;
							throw new Error("interrupted between insert and link");
						}
						return record ? record(tx, taskId) : true;
					});
					reached = crash;
					throw new Error("connection lost after commit");
				},
			};
		};
		const tasks = async () =>
			(await app.book.list()).filter((t) => t.title === create.title);
		try {
			for (crash of ["before link", "after commit"]) {
				expect((await app.request(`/${id}/task`, "POST", create)).ok).toBe(
					false,
				);
				expect(reached).toBe(crash);
				expect(await tasks()).toHaveLength(crash === "before link" ? 0 : 1);
			}
		} finally {
			app.ledger.forOwner = forOwner;
		}
		const receipt = await app.task(id, create);
		expect(receipt.note).toMatchObject({
			id,
			body: note.body,
			title: note.title,
			tasks: [receipt.task],
		});
		expect(await tasks()).toMatchObject([
			{
				id: receipt.task.id,
				description: "",
				assignee: "scout",
				status: "open",
				sessions: [],
			},
		]);
		const next = { ...create, requestId: crypto.randomUUID(), assignee: null };
		const [a, b] = await Promise.all([app.task(id, next), app.task(id, next)]);
		expect(a.task).toEqual(b.task);
		expect(a.task.id).not.toBe(receipt.task.id);
		expect(await tasks()).toHaveLength(2);
		expect(app.state.turns).toBe(0);
	});

	test("only the submitted description reaches the task, once, up to 64 KiB of UTF-8", async () => {
		const id = crypto.randomUUID();
		const note = await app.put(id, { body: "unshared draft" });
		const description = `${"📝".repeat(16383)}\r\n  `;
		const input = {
			requestId: crypto.randomUUID(),
			title: "Deliver this",
			assignee: "scout",
			description,
		};
		for (const bad of [null, 2, `${description}x`, "\u0000", "\ud800"]) {
			const response = await app.request(`/${id}/task`, "POST", {
				...input,
				description: bad,
			});
			expect(response.status).toBe(400);
		}
		expect((await app.put(id)).tasks).toEqual([]);
		const receipt = await app.task(id, input);
		expect(await app.task(id, { ...input, description: "retry" })).toEqual(
			receipt,
		);
		const task = await app.book.get(receipt.task.id);
		expect(task?.description).toBe(description);
		expect(JSON.stringify(task)).not.toContain(note.body);
		expect(JSON.stringify(task)).not.toContain(id);
		expect(receipt.note.body).toBe(note.body);
		expect(app.state.turns).toBe(0);
	});

	test("a note starts from the task brief once; clipping a title cannot split a UTF-8 character", async () => {
		const prefix = `${"a".repeat(508)}中`;
		const task = await app.book.create({
			title: `${prefix}📝x`,
			description: "  # Start\r\n- [ ] next  \n",
		});
		const input = { requestId: crypto.randomUUID(), taskId: task.id };
		const note = await app.post("from-task", input);
		expect(note.title).toBe(prefix);
		expect(note.body).toBe(task.description);
		const edit = await app.request(`/${note.id}`, "PATCH", {
			version: note.version,
			title: "mine",
			body: "revised",
		});
		expect(edit.status).toBe(200);
		expect(await app.post("from-task", input)).toEqual(await edit.json());
	});

	test("an oversized source description is refused rather than silently clipped", async () => {
		const task = await app.book.create({
			title: "too large",
			description: "a".repeat(65537),
		});
		const before = await app.page();
		const response = await app.request("/from-task", "POST", {
			requestId: crypto.randomUUID(),
			taskId: task.id,
		});
		expect(response.status).toBe(400);
		expect(await app.page()).toEqual(before);
	});

	test("fixed entries cannot be assigned, nor can a stranger file from this note", async () => {
		const id = crypto.randomUUID();
		await app.put(id);
		const fields = {
			requestId: crypto.randomUUID(),
			title: "no task",
			assignee: "fixed",
		};
		expect((await app.request(`/${id}/task`, "POST", fields)).status).toBe(400);
		expect(
			(
				await app.request(
					`/${id}/task`,
					"POST",
					{ ...fields, assignee: null },
					"other",
				)
			).status,
		).toBe(404);
		expect((await app.put(id)).tasks).toEqual([]);
		expect((await app.book.list()).some((t) => t.title === fields.title)).toBe(
			false,
		);
	});

	test("a task with no conversation still invalidates both pages; archiving either side leaves the other alone", async () => {
		const task = await app.book.create({ title: "watch me" });
		const request = { requestId: crypto.randomUUID(), taskId: task.id };
		const [note, replay] = await Promise.all([
			app.post("from-task", request),
			app.post("from-task", request),
		]);
		expect(note).toEqual(replay);
		expect(note.tasks).toEqual([
			{
				id: task.id,
				title: task.title,
				status: task.status,
				assignee: null,
				progress: task.progress,
			},
		]);
		const a = await app.ready(),
			b = await app.ready(),
			other = await app.ready("other");
		const archived = await app.book.change(task, { kind: "archive" });
		for (const page of [a, b])
			expect(await page.take(ofType("pocket"))).toEqual({
				type: "pocket",
				ids: [note.id],
			});
		expect(await other.sees(ofType("pocket"), 100)).toBe(false);
		expect(await app.put(note.id)).toMatchObject({
			archivedAt: null,
			tasks: [{ status: "archived" }],
		});
		await app.post(`${note.id}/archive`);
		await app.book.change(archived, { kind: "reopen" });
		expect((await app.put(note.id)).archivedAt).not.toBeNull();
		expect((await app.post(`${note.id}/restore`)).tasks[0]?.status).toBe(
			"open",
		);
		expect(app.state.turns).toBe(0);
	});

	test("a stored link grants no read, including on replay, and a changed verifier or gate after a ledger read hides the entire response", async () => {
		const task = await app.book.create({ title: "original" });
		const request = { requestId: crypto.randomUUID(), taskId: task.id };
		const note = await app.post("from-task", request);
		const updated = await app.book.change(task, {
			kind: "edit",
			title: "sensitive",
			description: "new brief",
		});
		expect(
			(await app.request("/from-task", "POST", request, "other")).status,
		).toBe(404);
		const forOwner = app.ledger.forOwner;
		let action = "lost";
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			return {
				...book,
				async get(id) {
					const row = await book.get(id);
					if (id !== task.id || !row) return row;
					if (action === "lost") return undefined;
					if (action === "source")
						return { ...row, work: { source: "inaccessible" } };
					if (action === "gate") app.gate(true);
					if (action === "refused") app.state.refused = true;
					return row;
				},
			};
		};
		try {
			for (action of ["lost", "source"]) {
				const current = await app.put(note.id);
				expect(current.tasks).toEqual([]);
				expect(JSON.stringify(current)).not.toContain(updated.title);
				expect(current.title).toBe(task.title);
				expect((await app.request("/from-task", "POST", request)).status).toBe(
					404,
				);
			}
			for (action of ["gate", "refused"]) {
				const hidden = await app.request();
				expect(hidden.status).toBe(404);
				expect(await hidden.text()).not.toContain(updated.title);
				app.gate(false);
			}
		} finally {
			app.ledger.forOwner = forOwner;
			app.state.refused = false;
			app.gate(false);
		}
	});
});
