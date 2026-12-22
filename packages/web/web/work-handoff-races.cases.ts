import { expect, test } from "bun:test";
import { navigate } from "./lib/router.ts";
import { segmentKey } from "./lib/work-segment.ts";
import type { HandoffFixture } from "./work-handoff.test.tsx";

export function handoffRaces(f: HandoffFixture) {
	const {
		boot,
		button,
		click,
		go,
		edit,
		value,
		documentField,
		rule,
		first,
		speak,
		menu,
		changed,
		draft,
		opened,
		source,
		root,
		json,
		ready,
	} = f;
	test("a revoked branch clears only that source, not unrelated authorized drafts", async () => {
		await boot("task:entry", draft());
		await edit(documentField, "Authorized local copy");
		await go(segmentKey(source));
		await menu("Create branch task");
		await edit(documentField, "Source copy");
		f.post = () => json({}, 404);
		await click("Save branch draft");
		expect(f.page.container.textContent).not.toContain("Source copy");
		expect(f.page.container.textContent).not.toContain("deliver the rest");
		await f.page.act(() => navigate(""));
		await go("task:entry");
		expect(value(documentField)).toBe("Authorized local copy");
	});
	for (const next of ["start", "restored start", "restored assign"])
		test(`denying a sourced draft permanently cancels edit → ${next}`, async () => {
			const saved = draft({
				version: 2,
				description: "Revised",
				work: { source },
			});
			await boot("task:entry", draft({ work: { source } }));
			await edit(documentField, "Revised");
			if (next.endsWith("assign")) await edit(rule, "writer");
			const late = Promise.withResolvers<Response>();
			f.post = () => late.promise;
			await click("Start");
			f.deny = true;
			f.task = undefined;
			await changed();
			expect(value(documentField)).toBeUndefined();
			if (next.startsWith("restored")) {
				f.deny = false;
				f.task = saved;
				await changed();
				expect(value(documentField)).toBe("Revised");
			}
			await f.page.act(() => late.resolve(json(saved)));
			expect(f.posts.map((p) => p.path)).toEqual([root]);
		});
	for (const trigger of ["pointer", "Space"])
		test(`a ${trigger} gesture never confirms a replaced document or recipient`, async () => {
			await boot("task:entry", draft());
			const start = button("Start");
			if (!start) throw Error("Missing Start");
			await f.page.act(() => {
				start.focus();
				start.dispatchEvent(
					trigger === "pointer"
						? new PointerEvent("pointerdown", { bubbles: true })
						: new KeyboardEvent("keydown", { key: " ", bubbles: true }),
				);
			});
			f.task = draft({
				description: "Replaced",
				version: 3,
				assignmentVersion: 3,
				assignee: "writer",
			});
			await changed();
			expect(value(documentField)).toBe("Replaced");
			await f.page.act(() => {
				start.dispatchEvent(
					new KeyboardEvent("keyup", { key: " ", bubbles: true }),
				);
				start.click();
			});
			expect(f.posts).toEqual([]);
			await click("Start");
			expect(f.posts[0]?.body).toMatchObject({
				version: 3,
				assignmentVersion: 3,
			});
		});
	for (const event of ["conflict", "live", "readable source", "lost source"])
		test(`unsent work after another tab starts: ${event}`, async () => {
			const sourced = event.endsWith("source");
			await boot("task:entry", draft(sourced ? { work: { source } } : {}));
			await edit(documentField, "Local only");
			const started = opened();
			f.task =
				event === "readable source"
					? { ...started, work: { ...started.work, source } }
					: started;
			if (event === "conflict") await click("Start");
			else await changed();
			await go();
			await go("task:entry");
			expect(f.page.container.textContent?.includes("Local only")).toBe(
				event !== "lost source",
			);
			expect(
				f.page.container.querySelector(".turns")?.textContent,
			).not.toContain("Local only");
			expect(f.posts.map((p) => p.path)).toEqual(
				event === "conflict" ? [root] : [],
			);
		});
	for (const kind of ["direct", "handoff"])
		for (const via of ["New task", "board row", "home"])
			test(`interrupted ${kind} submission via ${via}: recover only by choice; never replay`, async () => {
				await boot(undefined, draft());
				await click("New task");
				const direct = kind === "direct";
				if (direct) await speak("Reader");
				else await click("Write a handoff first");
				const field = direct ? first : documentField;
				await edit(field, "Recover exactly this");
				if (!direct) await edit(rule, "reader");
				const late = Promise.withResolvers<Response>();
				f.post = () => late.promise;
				await click(direct ? "Send" : "Save draft");
				expect(f.posts).toHaveLength(1);
				if (via === "New task") await click("New task");
				else if (via === "home") await f.page.act(() => navigate(""));
				else await go("task:entry");
				await f.page.act(() => late.resolve(json({}, 500)));
				if (via === "home") await go();
				if (via !== "New task") await click("New task");
				expect(f.page.container.textContent).toContain("Recover exactly this");
				await speak("Writer");
				expect(value(first)).toBe("");
				await click("New task");
				const resume =
					f.page.container.querySelector<HTMLButtonElement>(".work-recovery");
				await f.page.click(resume);
				expect(value(field)).toBe("Recover exactly this");
				if (!direct) expect(value(rule)).toBe("reader");
				else
					expect(
						f.page.container.querySelector(".page-lead")?.textContent,
					).toContain("Reader");
				// Leaving a conversation keeps its words until they are taken out.
				if (direct) await edit(first, "");
				await click(direct ? "Back to New task" : "Cancel");
				if (!direct) await click("New task");
				expect(f.page.container.textContent).not.toContain(
					"Recover exactly this",
				);
				expect(f.posts).toHaveLength(1);
			});
	test("a new login cannot recover an interrupted initial message or handoff", async () => {
		await boot();
		await click("New task");
		await speak("Reader");
		await edit(first, "Original login");
		await click("New task");
		await click("Write a handoff first");
		await edit(documentField, "Original document");
		await click("New task");
		expect(f.page.container.querySelectorAll(".work-recovery").length).toBe(2);
		await f.page.act(() => ready("other"));
		await f.page.act(() => ready());
		await click("New task");
		expect(f.page.container.querySelectorAll(".work-recovery").length).toBe(0);
		expect(f.posts).toHaveLength(0);
	});
	test("Cancel ends a new task flow; Back keeps its words, and reconnect does too", async () => {
		await boot();
		await click("New task");
		await speak("Reader");
		await edit(first, "Reader only");
		await f.page.act(() => ready());
		expect(value(first)).toBe("Reader only");
		await click("Back to New task");
		await speak("Writer");
		expect(value(first)).toBe("Reader only");
		await edit(first, "");
		await click("Back to New task");
		await click("Write a handoff first");
		await edit(documentField, "Abandoned");
		await edit(rule, "reader");
		await f.page.act(() => ready());
		expect(value(documentField)).toBe("Abandoned");
		await click("Cancel");
		await click("New task");
		await click("Write a handoff first");
		expect(value(documentField)).toBe("");
		expect(value(rule)).toBe("");
		expect(f.posts).toEqual([]);
	});
	test("draft assignment never offers a legacy summary; post-start reassignment still does", async () => {
		await boot("task:entry", draft());
		await click("Task actions");
		expect(!!button("Assign knight")).toBe(false);
		await go();
		f.task = opened();
		await changed();
		await go("task:entry");
		await click("Task actions");
		await click("Assign knight");
		expect(f.page.container.textContent).toContain(
			"The new knight gets only this summary",
		);
	});
}
