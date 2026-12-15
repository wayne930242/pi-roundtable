import { afterEach, beforeEach, expect, test } from "bun:test";
import { resolveCharacter } from "pi-roundtable/characters";
import {
	TaskRuleSheet,
	type TaskRuleSheetProps,
	type TaskRuleSubmission,
} from "./components/task-rule-sheet.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { loadBuiltInMessages, translate as t } from "./lib/messages.ts";

const rules = [
	{
		name: "writer",
		displayName: "Copy",
		character: resolveCharacter({ class: "bard" }),
	},
	{ name: "review", displayName: "Editorial" },
];
let page: TestPage;
let submissions: TaskRuleSubmission[];
let cancels: number;
let props: TaskRuleSheetProps;
const render = async (patch: Partial<TaskRuleSheetProps> = {}) => {
	props = { ...props, ...patch };
	await page.render(<TaskRuleSheet {...props} />);
};
const radios = () => [
	...page.container.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
];
const submit = () =>
	page.container.querySelector<HTMLButtonElement>('button[type="submit"]');
const field = () => page.container.querySelector("textarea");
async function type(value: string) {
	const input = field();
	if (!input) throw new Error("Missing text field");
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(input),
			"value",
		)?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

beforeEach(async () => {
	page = await openPage();
	submissions = [];
	cancels = 0;
	props = {
		mainLabel: "Robin",
		mode: "create",
		rules,
		onCancel: () => {
			cancels++;
		},
		onSubmit: async (draft) => {
			submissions.push(draft);
			return true;
		},
	};
});
afterEach(async () => {
	await page.unmount();
	await releaseDom();
	await loadBuiltInMessages(undefined);
});

test("a blank task needs neither title nor rule; creating never starts work", async () => {
	await loadBuiltInMessages("zh-TW");
	await render({ rules: [] });
	expect(page.container.querySelector("dialog")?.open).toBe(true);
	expect(page.container.textContent).toContain(
		t("Let {name} decide", { name: "Robin" }),
	);
	expect(page.container.textContent).toContain(
		t(
			"Choosing a rule does not start work. Start the knight or send the first message when you’re ready.",
		),
	);
	expect(radios().map((el) => el.checked)).toEqual([true]);
	expect(field()?.value).toBe("");
	expect(submit()?.disabled).toBe(false);
	await page.click(submit());
	expect(submissions).toEqual([{ title: "", agent: null }]);
	expect(cancels).toBe(0);
});

test("choosing a rule sends its stable name, never the displayed label, session or handoff", async () => {
	await render();
	expect(page.container.textContent).toContain("Copy");
	expect(page.container.textContent).not.toContain("Handoff");
	await type("  Write the landing page  ");
	await page.click(radios()[1] ?? null);
	await render({ rules: [...rules].reverse() });
	expect(radios().map((el) => el.checked)).toEqual([false, false, true]);
	expect(submissions).toEqual([]);
	await page.click(submit());
	expect(submissions).toEqual([
		{ title: "Write the landing page", agent: "writer" },
	]);
});

test("switching modes discards prior text; a new assignment gets only the typed summary", async () => {
	await render();
	await type("Private title");
	await render({ mode: "assign" });
	expect(page.container.textContent).toContain("Handoff summary");
	expect(page.container.querySelectorAll("textarea")).toHaveLength(1);
	expect(field()?.value).toBe("");
	await page.click(radios()[2] ?? null);
	await type("  Approved intro.\nCheck links.  ");
	expect(submissions).toEqual([]);
	await page.click(submit());
	expect(submissions).toEqual([
		{ title: "", agent: "review", handoff: "Approved intro.\nCheck links." },
	]);
});

test("assignment allows an omitted summary, locks pending submissions and keeps a refused draft for retry", async () => {
	const ack = Promise.withResolvers<boolean>();
	await render({
		mode: "assign",
		onSubmit: async (value) => {
			submissions.push(value);
			return ack.promise;
		},
	});
	await type("  ");
	await page.click(radios()[1] ?? null);
	await page.click(submit());
	expect(submit()?.disabled).toBe(true);
	await page.click(submit());
	expect(submissions).toEqual([{ title: "", agent: "writer" }]);
	await page.act(() => ack.resolve(false));
	expect(submit()?.disabled).toBe(false);
	expect(radios()[1]?.checked).toBe(true);
	await type("Keep me");
	await render({
		onSubmit: async () => {
			throw new Error("offline");
		},
	});
	await page.click(submit());
	expect(page.container.querySelector('[role="alert"]')).not.toBeNull();
	expect(field()?.value).toBe("Keep me");
	expect(submit()?.disabled).toBe(false);
	expect(cancels).toBe(0);
});

for (const dismissal of ["Escape", "backdrop"]) {
	test(`pending ${dismissal} cannot close the dialog or lose a refused summary`, async () => {
		const ack = Promise.withResolvers<boolean>();
		await render({
			mode: "assign",
			onSubmit: async (draft) => {
				submissions.push(draft);
				return submissions.length === 1 ? ack.promise : true;
			},
		});
		await type("Keep my handoff");
		await page.click(radios()[1] ?? null);
		await page.click(submit());
		const dialog = page.container.querySelector("dialog");
		if (!dialog) throw new Error("Missing dialog");
		if (dismissal === "Escape") {
			await page.act(() => {
				dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
			});
		} else {
			await page.click(dialog);
		}
		await page.act(() => ack.resolve(false));
		// Wait past the shared sheet's closing transition, including its close event.
		await page.act(() => new Promise((done) => setTimeout(done, 300)));
		expect(dialog.open).toBe(true);
		expect(cancels).toBe(0);
		expect(field()?.value).toBe("Keep my handoff");
		await page.click(submit());
		expect(submissions).toEqual(
			Array(2).fill({ title: "", agent: "writer", handoff: "Keep my handoff" }),
		);
		expect(page.container.querySelector("dialog")).toBeNull();
	});
}

test("a removed rule cannot be submitted or silently changed, and cancel posts nothing", async () => {
	await render();
	await page.click(radios()[1] ?? null);
	await render({ rules: [] });
	expect(submit()?.disabled).toBe(true);
	await page.click(radios()[0] ?? null);
	expect(submit()?.disabled).toBe(false);
	await page.click(page.container.querySelector('form button[type="button"]'));
	expect(cancels).toBe(1);
	expect(submissions).toEqual([]);
});
