import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { VaultState, VaultView } from "../src/vault/types.ts";
import { pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	guide,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/pocket-editor.tsx"),
		import("./components/note-turn.tsx"),
	]);
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());
const secret = "made-up-value-0001";
const vault: VaultView = {
	host: "api.print.example",
	place: "bearer",
	header: null,
	write: false,
	state: "ready",
	contentVersion: 3,
	length: 18,
	lines: 1,
	checks: ["single-line", "no-edge-space", "sendable"],
	sealedAt: new Date().toISOString(),
};
const boot = async (
	state: VaultView["state"] = "ready",
	setup: VaultState = { ready: true },
	talk = false,
) => {
	const server = pocketServer([
		{ kind: "vault", title: "Printing", vault: { ...vault, state } },
	]);
	const writes: { method: string; body: unknown }[] = [];
	const principals: (string | null)[] = [];
	let hold: Promise<void> | undefined;
	let fail = false;
	if (talk)
		Object.assign(
			server.knight("show", uuid(1), {}, { agent: "guide", place: guide.key }),
			{ reply: 81, at: new Date().toISOString() },
		);
	await f.boot({
		path: talk ? "/app/" : "/app/pocket",
		settings: {
			...config,
			...(config.app && { app: { ...config.app, pocket: true, vault: setup } }),
		},
		answer: async (path, query, init) => {
			if (talk && path.endsWith("/messages"))
				return {
					messages: [
						{
							id: 81,
							room: guide.key,
							agent: guide.name,
							author: guide.displayName,
							kind: "agent",
							at: new Date().toISOString(),
							text: "Found it.",
							files: [],
						},
					],
					more: false,
					cards: [],
				};
			if (path.includes("/vault") || path === "api/pocket/uses")
				principals.push(new Headers(init?.headers).get("x-task-principal"));
			if (path === "api/pocket/uses") {
				if (!query.has("note")) return { uses: [], next: null };
				const more = query.get("cursor") === "after + 10";
				return {
					uses: Array.from({ length: more ? 1 : 10 }, (_, i) => ({
						id: uuid(more ? 90 : i + 20),
						agent: "guide",
						method: "GET",
						createdAt: vault.sealedAt,
						state: "answered",
					})),
					next: more ? null : "after + 10",
				};
			}
			if (!path.includes("/vault")) return server.answer(path, query, init);
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			const method = String(init?.method);
			writes.push({ method, body });
			if (hold) await hold;
			if (fail) return Response.json({ error: secret }, { status: 400 });
			if (path.endsWith("/open")) return { content: secret };
			if (method === "PUT")
				return server.put({
					id: path.split("/")[2] ?? "",
					kind: "vault",
					title: body.title,
					vault,
				});
			return server.change(uuid(1), {
				vault: {
					...vault,
					contentVersion: 4,
					state: method === "DELETE" ? "revoked" : "ready",
					write: body?.write ?? false,
				},
			});
		},
	});
	return {
		writes,
		principals,
		wait: (p: Promise<void>) => {
			hold = p;
		},
		fail: () => {
			fail = true;
		},
	};
};
const click = async (selector: string, text = "") =>
	f.page.click(await f.shown(selector, text));
const button = (text: string) => click(".vault-editor button", text);
const menu = () => click('[aria-label="Notebook menu"]');
const make = async () => {
	await menu();
	await click('[role="menuitem"]', "New Vault note");
	return (await f.shown(
		".vault-editor textarea.vault-content",
	)) as HTMLTextAreaElement;
};
const privatePage = () => {
	expect(JSON.stringify({ ...localStorage })).not.toContain(secret);
	expect(document.body.innerHTML).not.toContain(secret);
	expect(
		[...document.querySelectorAll("textarea,input")].some((n) =>
			(n as HTMLInputElement).value.includes(secret),
		),
	).toBe(false);
};
test("wall and editor show only metadata; open is temporary and history paginates", async () => {
	const { writes, principals } = await boot();
	const card = await f.shown(".pocket-card", "Printing");
	expect(card.textContent).toContain("api.print.example");
	expect(card.textContent).toContain("18 characters");
	await f.page.click(card);
	await f.shown(".vault-editor", "Only for api.print.example");
	expect(f.find(".pocket-body")).toBeNull();
	privatePage();
	await button("Show content");
	await f.shown(".vault-value", secret);
	expect(writes).toEqual([{ method: "POST", body: { contentVersion: 3 } }]);
	expect(
		[...document.querySelectorAll("[aria-label],[title]")].some((n) =>
			`${n.getAttribute("aria-label")}${n.getAttribute("title")}`.includes(
				secret,
			),
		),
	).toBe(false);
	await button("Hide content");
	privatePage();
	await button("Show content");
	await f.shown(".vault-value", secret);
	await f.page.act(() => {
		window.dispatchEvent(new Event("pagehide"));
		// A page snapshot can happen before React flushes the state update.
		expect(document.body.textContent).not.toContain(secret);
	});
	privatePage();
	expect(f.page.container.querySelectorAll(".vault-history li")).toHaveLength(
		10,
	);
	await button("Show more");
	expect(f.page.container.querySelectorAll(".vault-history li")).toHaveLength(
		11,
	);
	expect(new Set(principals)).toEqual(new Set(["owner"]));
});
test("a late open cannot reveal anything in a kept pane after leaving", async () => {
	const ctl = await boot();
	await click(".pocket-card");
	const gate = Promise.withResolvers<void>();
	ctl.wait(gate.promise);
	await button("Show content");
	await f.go("pocket");
	await f.page.act(() => gate.resolve());
	privatePage();
	await click(".pocket-card");
	await f.shown(".vault-editor");
	privatePage();
});
test("copy uses open without revealing the value; the reveal ends after 30 seconds", async () => {
	await boot();
	await click(".pocket-card");
	await f.shown(".vault-editor");
	const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
	let copied = "";
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				copied = text;
			},
		},
	});
	const now = spyOn(Date, "now");
	const start = Date.now();
	try {
		await button("Copy");
		expect(copied).toBe(secret);
		privatePage();
		await button("Show content");
		await f.shown(".vault-value", secret);
		const meter = await f.shown('.vault-meter[role="progressbar"]');
		expect(meter.getAttribute("aria-valuenow")).toBe("30");
		now.mockReturnValue(start + 15500);
		await f.page.act(() => Bun.sleep(600));
		expect(meter.getAttribute("aria-valuenow")).toBe("15");
		now.mockReturnValue(start + 31000);
		await f.page.act(() => Bun.sleep(1100));
		privatePage();
	} finally {
		if (previous) Object.defineProperty(navigator, "clipboard", previous);
		else Reflect.deleteProperty(navigator, "clipboard");
		now.mockRestore();
	}
});
test("new note checks pasted lines, clears the field on back and on offline, never queues a save", async () => {
	const ctl = await boot();
	const field = await make();
	expect(field.autocomplete).toBe("off");
	expect(field.getAttribute("spellcheck")).toBe("false");
	await f.type(".vault-content", `${secret} \n`);
	await f.shown(".vault-checks", "2 lines");
	await f.shown(".vault-checks", "Trailing space");
	await f.type(".vault-content", secret);
	await f.shown(".vault-checks", "Knights can use it");
	await click('.vault-editor [aria-label="Back"]');
	expect(field.value).toBe("");
	privatePage();
	await make();
	await f.type(".vault-content", secret);
	await f.page.act(() => {
		window.dispatchEvent(new Event("offline"));
	});
	await f.shown(".vault-editor", "Offline");
	privatePage();
	expect(ctl.writes).toEqual([]);
});
test("one save with a named header, not a notebook draft, even when pressed twice", async () => {
	const ctl = await boot();
	await make();
	await f.type(".vault-title input", "Service");
	await f.type(".vault-content", secret);
	await f.type(".vault-host", "keys.example");
	await button("Named header");
	await f.type(".vault-header", "X-Key");
	const save = await f.shown(".vault-editor button", "Save");
	await f.page.act(() => {
		save.click();
		save.click();
	});
	await f.shown(".vault-editor", "Only for");
	privatePage();
	expect(ctl.writes).toEqual([
		{
			method: "PUT",
			body: expect.objectContaining({
				title: "Service",
				host: "keys.example",
				content: secret,
				place: "header",
				header: "X-Key",
				write: false,
			}),
		},
	]);
});
test("a failed replacement echoes no server error; losing the page clears it", async () => {
	const ctl = await boot();
	ctl.fail();
	await click(".pocket-card");
	await button("Replace");
	await f.type(".vault-content", secret);
	await button("Save");
	await f.shown('.vault-editor [role="alert"]');
	expect(document.body.textContent).not.toContain(secret);
	await f.page.act(() => {
		window.dispatchEvent(new Event("pagehide"));
	});
	privatePage();
	expect(ctl.writes[0]).toMatchObject({
		method: "PATCH",
		body: { contentVersion: 3, content: secret },
	});
});
test("write is a versioned patch; revoke waits for confirmation and states what stays", async () => {
	const ctl = await boot();
	await click(".pocket-card");
	await click('.vault-editor [role="switch"]');
	expect(ctl.writes).toEqual([
		{ method: "PATCH", body: { contentVersion: 3, write: true } },
	]);
	await button("Revoke");
	await f.shown("dialog[open]", "backups");
	await click("dialog[open] button", "Cancel");
	expect(ctl.writes).toHaveLength(1);
	await button("Revoke");
	await click("dialog[open] button", "Revoke");
	await f.shown(".vault-editor", "Revoked");
	expect(ctl.writes.at(-1)?.method).toBe("DELETE");
});
for (const [state, label] of [
	["locked", "Locked"],
	["revoked", "Revoked"],
	["erasing", "Disabled"],
] as const)
	test(`${state} has no reveal, copy or switch`, async () => {
		await boot(state);
		await click(".pocket-card", label);
		await f.shown(".vault-editor", label);
		expect(f.find('.vault-editor [role="switch"]')).toBeNull();
		expect(f.find(".vault-editor")?.textContent).not.toContain("Copy");
		expect(!!f.find(".vault-replace")).toBe(state !== "erasing");
	});
test("setup problem is a disabled entry with a reason", async () => {
	await boot("ready", { ready: false, reason: "too-open" });
	await menu();
	expect(
		(await f.shown('[role="menuitem"]', "Others can read")).getAttribute(
			"aria-disabled",
		),
	).toBe("true");
});
test("a shown Vault note under a reply opens only in the notebook", async () => {
	await boot("ready", { ready: true }, true);
	await f.shown(".note-paper", "api.print.example");
	expect(f.find(".note-pen")).toBeNull();
	await click(".note-acts button", "Open in notebook");
	await f.shown(".vault-editor");
});
