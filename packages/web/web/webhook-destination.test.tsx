import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type ReactNode, StrictMode, useState } from "react";
import {
	type DestinationEditor,
	WebhookDestinationDialog,
} from "./components/webhook-destination.tsx";
import { WebhookDestinationList } from "./components/webhook-destination-list.tsx";
import { WebhookPanel } from "./components/webhook-panel.tsx";
import { WebhookRow } from "./components/webhook-parts.tsx";
import type {
	HookDestination,
	HookSelection,
} from "./components/webhook-recipient.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { ConfigContext } from "./lib/config.ts";

const hook = {
	id: "h1",
	name: "CI",
	created: "2026-12-20T01:02:03Z",
	createdBy: "owner",
	lastUsed: null,
	expiresAt: null,
	once: false,
};
const infra = { id: "e3", name: "Infra" };
const entries = [
	{ id: "e0", name: "A" },
	{ id: "e1", name: "B" },
	{ id: "e2", name: "Infra" },
	infra,
];
const tasks = [
	{ id: "e3", name: "Release", state: "archived" },
	{ id: "t2", name: "Review", state: "completed" },
	{ id: "t3", name: "Deploy", state: "active" },
] as const;
const archived = { kind: "task", task: tasks[0] } as const;
const report = {
	kind: "entry",
	entry: infra,
	createTask: false,
} as const;
let page: TestPage;
beforeAll(async () => {
	page = await openPage();
});
afterEach(async () => {
	await page.render(null);
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});
const render = (node: ReactNode) =>
	page.render(
		<ConfigContext.Provider
			value={{
				title: "Console",
				panes: ["webhooks"],
				timeZone: "UTC",
				look: "modern",
			}}
		>
			{node}
		</ConfigContext.Provider>,
	);
const text = () => page.container.textContent;
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) => b.textContent?.trim() === label,
	) ?? null;

test("a bound row gives the actual recipient, receipt timing, edit and global revoke; legacy rows never invent destinations", async () => {
	let edits = 0;
	let revoked = 0;
	await render(
		<ul>
			<WebhookRow
				hook={hook}
				delivery={{ destination: archived, onEdit: () => edits++ }}
				onRevoke={() => revoked++}
			/>
		</ul>,
	);
	expect(text()).toContain("Release");
	expect(text()).toContain("Archived");
	expect(text()).toContain("when a notification arrives");
	await page.click(button("Set destination"));
	await page.click(button("Revoke"));
	expect([edits, revoked]).toEqual([1, 1]);
	await render(
		<ul>
			<WebhookRow hook={hook} onRevoke={() => revoked++} />
		</ul>,
	);
	expect(button("Set destination")).toBeNull();
	expect(text()).not.toContain("Release");
});

test("the owner list exposes both entry policies and routes edits and revocations by hook identity", async () => {
	const actions: string[] = [];
	await render(
		<WebhookDestinationList
			owner
			rows={[
				{ hook, destination: report },
				{
					hook: { ...hook, id: "h2" },
					destination: {
						...report,
						entry: { ...infra, id: "e2" },
						createTask: true,
					},
				},
			]}
			onCreate={() => actions.push("new")}
			onEdit={(row) => actions.push(row.hook.id)}
			onRevoke={(row) => actions.push(`revoke:${row.hook.id}`)}
		/>,
	);
	expect(get('[data-webhook="h1"] .hook-recipient').textContent).toContain(
		"e3",
	);
	expect(get('[data-webhook="h2"] .hook-recipient').textContent).toContain(
		"e2",
	);
	expect(text()).toContain("Report only");
	expect(text()).toContain("without starting it");
	await page.click(get(".hook-list > .card-head button"));
	await page.click(get('[data-webhook="h2"] button.secondary'));
	await page.click(get('[data-webhook="h1"] button.danger'));
	expect(actions).toEqual(["new", "h2", "revoke:h1"]);
	await render(<WebhookDestinationList owner={false} />);
	expect(text()).toBe("");
});

const get = <T extends HTMLElement>(selector: string) => {
	const el = page.container.querySelector<T>(selector);
	if (!el) throw new Error(`Missing ${selector}`);
	return el;
};
const change = (selector: string, value: string) =>
	page.act(() => {
		const el = get<HTMLInputElement | HTMLSelectElement>(selector);
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, value);
		el.dispatchEvent(
			new Event(el instanceof HTMLSelectElement ? "change" : "input", {
				bubbles: true,
			}),
		);
	});
const box = () => get<HTMLInputElement>('[type="checkbox"]');
const save = () => get<HTMLButtonElement>('[type="submit"]');
const mode = (kind: string) =>
	page.click(get(`[type="radio"][value="${kind}"]`));
function editor(overrides: Partial<DestinationEditor> = {}) {
	const sent: HookSelection[] = [];
	const props: DestinationEditor = {
		owner: true,
		scope: "owner-1",
		hook,
		entries,
		tasks,
		onClose: () => {},
		onSave: async (selection) => {
			sent.push(selection);
		},
		...overrides,
	};
	return {
		sent,
		show: (extra: Partial<DestinationEditor> = {}) =>
			render(<WebhookDestinationDialog {...props} {...extra} />),
	};
}

const twins = [
	{ ...tasks[0], id: "task-identical-a" },
	{ ...tasks[0], id: "task-identical-b" },
] as const;
const twinRows = twins.map((task) => ({
	hook: { ...hook, id: `hook-${task.id}` },
	destination: { kind: "task", task } as const,
}));

test("identical titles and statuses show the task ID in results and the selection, even after filtering", async () => {
	const { show, sent } = editor({ tasks: twins });
	await show();
	await mode("task");
	await change('[type="search"]', "Release");
	for (const task of twins) {
		const result = get(`[data-task="${task.id}"]`);
		expect(result.textContent).toContain(`${task.id} · ${task.name}`);
		await page.click(result);
		expect(get('[aria-live="polite"]').textContent).toContain(task.id);
	}
	await show({ tasks: [twins[1]] });
	expect(get('[aria-pressed="true"]').textContent).toContain(twins[1].id);
	await page.click(save());
	expect(sent).toEqual([{ kind: "task", taskId: twins[1].id }]);
});

test("a bound entry still shows its ID when its same-name twin has no hooks", async () => {
	await render(
		<WebhookDestinationList
			owner
			rows={[{ hook, destination: report }]}
			onCreate={() => {}}
			onEdit={() => {}}
			onRevoke={() => {}}
		/>,
	);
	expect(get(".hook-recipient").textContent).toContain("e3 · Infra");
});

test("bound rows distinguish otherwise identical tasks without relying on their order", async () => {
	await render(
		<WebhookDestinationList
			owner
			rows={twinRows}
			onCreate={() => {}}
			onEdit={() => {}}
			onRevoke={() => {}}
		/>,
	);
	for (const row of twinRows) {
		const { task } = row.destination;
		expect(
			get(`[data-webhook="${row.hook.id}"] .hook-recipient`).textContent,
		).toContain(`${task.id} · ${task.name}`);
	}
});

for (const target of [report, { kind: "task", task: twins[1] }] as const) {
	test(`the ${target.kind} panel names the actual recipient even with identical names`, async () => {
		const recipient = target.kind === "task" ? target.task : target.entry;
		await render(
			<WebhookPanel
				owner
				scope="owner-1"
				target={target}
				rows={[
					...twinRows,
					{ hook, destination: report },
					{
						hook: { ...hook, id: "h2" },
						destination: { ...report, entry: { ...infra, id: "e2" } },
					},
				]}
				onEdit={() => {}}
				onCreate={() => {}}
				onAll={() => {}}
				onClose={() => {}}
			/>,
		);
		const label = `${recipient.id} · ${recipient.name}`;
		const title = get(".sheet-head h2").textContent;
		if (target.kind === "task") {
			expect(title).toStartWith(target.task.name);
			expect(title).not.toContain(target.task.id);
			expect(get(".hook-identity").textContent).toContain(label);
		} else expect(title).toContain(label);
		const accessible = get("dialog").getAttribute("aria-label");
		expect(accessible).toContain(title);
		expect(accessible).toContain(recipient.id);
		expect(page.container.querySelectorAll(".hook-panel li")).toHaveLength(1);
	});
}

test("the task panel keeps a long ID out of the visible heading and in the details", async () => {
	const task = { ...tasks[0], id: crypto.randomUUID(), name: "Release checks" };
	await render(
		<WebhookPanel
			owner
			scope="owner-1"
			target={{ kind: "task", task }}
			rows={[]}
			onEdit={() => {}}
			onCreate={() => {}}
			onAll={() => {}}
			onClose={() => {}}
		/>,
	);
	expect(get(".sheet-head h2").textContent).toBe(
		"Release checks · Webhooks for this task",
	);
	expect(get(".hook-identity").textContent).toContain(task.id);
	expect(get("dialog").getAttribute("aria-label")).toContain(task.id);
});

test("entry opt-in is per selection, disambiguates fourth entry, no start or stale task fields", async () => {
	const { sent, show } = editor();
	await show();
	expect(save().disabled).toBe(true);
	expect(box().checked).toBe(false);
	expect(get('option[value="e3"]').textContent).toContain("e3");
	await change("select", "e2");
	await page.click(box());
	expect(box().checked).toBe(true);
	await change("select", "e3");
	expect(box().checked).toBe(false);
	await page.click(box());
	await page.click(save());
	expect(sent).toEqual([{ kind: "entry", entryId: "e3", createTask: true }]);
});

test("search edits clear the task even for a match; completed and archived reopen only on receipt", async () => {
	const { sent, show } = editor({ initial: archived });
	await show();
	expect(text()).toContain("Saving does not unarchive");
	await change('[type="search"]', "Re");
	expect(save().disabled).toBe(true);
	expect(text()).not.toContain("Deploy");
	await page.click(get('[data-task="t2"]'));
	expect(text()).toContain("Saving does not reopen");
	await mode("entry");
	await mode("task");
	expect(save().disabled).toBe(true);
	await page.click(get('[data-task="t2"]'));
	expect(sent).toEqual([]);
	await page.click(save());
	expect(sent).toEqual([{ kind: "task", taskId: "t2" }]);
});

test("removed and restored targets, lost ownership and changed hooks never recover a stale draft", async () => {
	const { show } = editor();
	await show();
	await change("select", "e3");
	await page.click(box());
	await show({ entries: entries.slice(0, 3) });
	await show();
	expect(save().disabled).toBe(true);
	expect(box().checked).toBe(false);
	await mode("task");
	await page.click(get('[data-task="t2"]'));
	await show({ tasks: [] });
	await show();
	expect(save().disabled).toBe(true);
	await change('[type="search"]', "Release");
	await page.click(get('[data-task="e3"]'));
	await render(<WebhookDestinationDialog owner={false} />);
	expect(text()).toBe("");
	await show();
	expect(save().disabled).toBe(true);
	await change("select", "e1");
	await show({ hook: { ...hook, id: "h2" } });
	expect(save().disabled).toBe(true);
});

test("failure permits retry; pending double submission and late completion cannot close another target", async () => {
	let calls = 0,
		closes = 0;
	const pending = Promise.withResolvers<void>();
	const { show } = editor({
		initial: report,
		onClose: () => closes++,
		onSave: async () => {
			if (++calls === 1) throw new Error("Try again");
			await pending.promise;
		},
	});
	await show();
	await page.click(save());
	expect(get('[role="alert"]').textContent).toContain("Try again");
	await page.click(save());
	expect(save().disabled).toBe(true);
	await page.act(() => {
		get("form").dispatchEvent(
			new Event("submit", { bubbles: true, cancelable: true }),
		);
	});
	expect(calls).toBe(2);
	await show({ initial: archived });
	await page.act(() => pending.resolve());
	expect(closes).toBe(0);
	expect(text()).toContain("Release");
	await page.click(button("Cancel"));
	expect(closes).toBe(1);
});

for (const action of ["Cancel", "X", "Escape", "backdrop", "Back"]) {
	test(`pending ${action} cannot discard a rejected save or its retry`, async () => {
		const pending = Promise.withResolvers<void>();
		const sent: HookSelection[] = [];
		let closes = 0;
		const { show } = editor({
			initial: archived,
			onClose: () => closes++,
			onSave: async (selection) => {
				sent.push(selection);
				if (sent.length === 1) await pending.promise;
			},
		});
		await show();
		await page.click(get('[data-task="t2"]'));
		const step = history.state;
		const dialog = get<HTMLDialogElement>("dialog");
		await page.click(save());
		if (action === "Cancel") await page.click(button("Cancel"));
		if (action === "X") await page.click(get(".sheet-head button"));
		if (action === "backdrop") await page.click(dialog);
		if (action === "Escape")
			await page.act(() => {
				dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
			});
		if (action === "Back") await page.act(() => history.back());
		expect(closes).toBe(0);
		expect(dialog.open).toBe(true);
		expect(history.state).toEqual(step);
		expect(save().textContent).toContain("Saving");
		await page.act(() => pending.reject(new Error("Retry here")));
		expect(get('[role="alert"]').textContent).toContain("Retry here");
		expect(get('[aria-pressed="true"]').dataset.task).toBe("t2");
		await page.click(save());
		expect(sent).toEqual(Array(2).fill({ kind: "task", taskId: "t2" }));
		expect(closes).toBe(1);
	});
}

test("a forced native close after repeated Escape cannot lose the pending editor", async () => {
	const pending = Promise.withResolvers<void>();
	let closes = 0;
	const { show } = editor({
		scope: "native-close",
		initial: report,
		onClose: () => closes++,
		onSave: () => pending.promise,
	});
	await show();
	const dialog = get<HTMLDialogElement>("dialog");
	const step = history.state;
	await page.click(box());
	await page.click(save());
	try {
		// A browser can exhaust cancelable requests and close the dialog anyway.
		await page.act(() => {
			for (const cancelable of [true, true, false]) {
				const cancel = new Event("cancel", { cancelable });
				if (dialog.dispatchEvent(cancel)) dialog.close();
			}
		});
		expect(dialog.open).toBe(true);
		expect(closes).toBe(0);
		expect(history.state).toEqual(step);
		expect(document.activeElement === button("Close and keep saving")).toBe(
			true,
		);
		expect(dialog.getAttribute("closedby")).toBe("none");
	} finally {
		await page.act(() => pending.reject(new Error("Refused here")));
	}
	expect(dialog.hasAttribute("closedby")).toBe(false);
	expect(get('[role="alert"]').textContent).toContain("Refused here");
	expect(box().checked).toBe(true);
	expect(save().disabled).toBe(false);
	await page.click(get(".sheet-head button"));
	expect(closes).toBe(1);
});

test("a pending save has an explicit keyboard exit; a late failure does not reach another scope", async () => {
	const pending = Promise.withResolvers<void>();
	let closes = 0;
	const { show } = editor({
		initial: report,
		onClose: () => closes++,
		onSave: () => pending.promise,
	});
	await show();
	await page.click(save());
	const leave = button("Close and keep saving");
	expect(leave).not.toBeNull();
	expect(document.activeElement === leave).toBe(true);
	await page.click(leave);
	expect(closes).toBe(1);
	await show({ scope: "owner-2" });
	await page.act(() => pending.reject(new Error("Old scope")));
	expect(save().disabled).toBe(false);
	expect(text()).not.toContain("Old scope");
	await page.click(button("Cancel"));
	expect(closes).toBe(2);
});

test("reopening after an explicit exit cannot submit over a background save", async () => {
	const pending = Promise.withResolvers<void>();
	let closes = 0;
	const { show } = editor({
		initial: report,
		onClose: () => closes++,
		onSave: () => pending.promise,
	});
	await show();
	await page.click(save());
	await page.click(button("Close and keep saving"));
	await render(null);
	await show();
	expect(text()).toContain("Saving");
	expect(page.container.querySelector('button[type="submit"]')).toBeNull();
	await page.act(() => pending.resolve());
	expect(closes).toBe(1);
	expect(save().disabled).toBe(false);
});

function Layers({ closeBoth = false }: { closeBoth?: boolean }) {
	const [panel, setPanel] = useState(false);
	const [editing, setEditing] = useState(false);
	return (
		<>
			<button type="button" onClick={() => setPanel(true)}>
				Open panel
			</button>
			{panel && (
				<WebhookPanel
					owner
					scope="owner-1"
					target={archived}
					rows={[{ hook, destination: archived }]}
					onClose={() => setPanel(false)}
					onCreate={() => {}}
					onEdit={() => setEditing(true)}
					onAll={() => {
						setPanel(false);
						history.pushState(null, "", "/webhooks");
						window.dispatchEvent(new PopStateEvent("popstate"));
					}}
				/>
			)}
			{editing && (
				<WebhookDestinationDialog
					owner
					scope="owner-1"
					hook={hook}
					initial={archived}
					entries={entries}
					tasks={tasks}
					onSave={async () => {}}
					onClose={() => {
						setEditing(false);
						if (closeBoth) setPanel(false);
					}}
				/>
			)}
		</>
	);
}
const origin = { rtWork: "keep-this-visit" };
async function openLayers(closeBoth = false) {
	history.replaceState(null, "", "/previous");
	history.pushState(origin, "", "/tasks");
	await render(
		<StrictMode>
			<Layers closeBoth={closeBoth} />
		</StrictMode>,
	);
	button("Open panel")?.focus();
	await page.click(button("Open panel"));
	button("Set destination")?.focus();
	await page.click(button("Set destination"));
	expect(page.container.querySelectorAll("dialog[open]")).toHaveLength(2);
}
const back = () => page.act(() => history.back());

test("one render can close both sheets without leaving a duplicate route", async () => {
	await openLayers(true);
	await page.click(save());
	expect(page.container.querySelector("dialog")).toBeNull();
	expect(history.state).toEqual(origin);
	expect(document.activeElement === button("Open panel")).toBe(true);
	await back();
	expect(location.pathname).toBe("/previous");
});

test("Back through both sheets returns focus to each opener and preserves the route marker", async () => {
	await openLayers();
	await back();
	expect(document.activeElement === button("Set destination")).toBe(true);
	expect(page.container.querySelectorAll("dialog[open]")).toHaveLength(1);
	await back();
	expect(document.activeElement === button("Open panel")).toBe(true);
	expect(history.state).toEqual(origin);
	await back();
	expect(location.pathname).toBe("/previous");
});

test("All navigates only after the panel step is gone", async () => {
	await openLayers();
	await page.click(button("Cancel"));
	await page.click(button("All webhooks"));
	expect(location.pathname).toBe("/webhooks");
	await back();
	expect(location.pathname).toBe("/tasks");
	expect(history.state).toEqual(origin);
	expect(document.activeElement === button("Open panel")).toBe(true);
	await back();
	expect(location.pathname).toBe("/previous");
});

test("context matches kind and id, seeds create/edit, and sends revoke to the global page only", async () => {
	const selected: HookDestination[] = [];
	let all = 0;
	const panel = (target: HookDestination) =>
		render(
			<WebhookPanel
				owner
				scope="owner-1"
				target={target}
				rows={[
					{ hook, destination: archived },
					{
						hook: { ...hook, id: "h2", name: "Infra alerts" },
						destination: { ...report, createTask: true },
					},
				]}
				onClose={() => {}}
				onEdit={(row) => selected.push(row.destination)}
				onCreate={(dest) => selected.push(dest)}
				onAll={() => all++}
			/>,
		);
	await panel(archived);
	expect(text()).not.toContain("Infra alerts");
	expect(button("Revoke")).toBeNull();
	await page.click(button("Set destination"));
	await page.click(button("New webhook for this destination"));
	await panel({ ...report, createTask: true });
	expect(text()).not.toContain("CI");
	await page.click(button("Set destination"));
	await page.click(button("New webhook for this destination"));
	expect(selected).toEqual([
		archived,
		archived,
		{ ...report, createTask: true },
		report,
	]);
	await page.click(button("All webhooks"));
	expect(all).toBe(1);
});
