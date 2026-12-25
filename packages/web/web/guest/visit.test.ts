import { afterAll, expect, test } from "bun:test";
import { openPage, releaseDom } from "../dom.ts";
import { spaceServer, uuid } from "../space/space-fixture.ts";

const page = await openPage();
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});
async function setup(
	options: {
		save?: Promise<void>;
		loseLogout?: boolean;
		account?: string;
		status?: string;
	} = {},
) {
	const { Visit } = await import("./visit.ts");
	const server = spaceServer([{ more: { by: "Sam", schedules: {} } }]);
	let account = options.account ?? "guest:a";
	let status = options.status ?? "";
	const urls: string[] = [];
	let peak = 0;
	let active = 0;
	const visit = new Visit(async (path, init) => {
		urls.push(path);
		peak = Math.max(peak, ++active);
		await Promise.resolve();
		active--;
		if (status)
			return Response.json(
				{
					code: status,
					...(status === "ended" && { id: account, ownerName: "Sam" }),
				},
				{ status: 401 },
			);
		if (path === "/api/me")
			return Response.json({
				id: account,
				address: "reader@example.test",
				name: "Reader",
				ownerName: "Sam",
				timeZone: "UTC",
				locale: "en-GB",
				look: "modern",
				expiresAt: new Date(Date.now() + 60000).toISOString(),
			});
		if (new Headers(init.headers).get("x-space-guest") !== account)
			return Response.json({ code: "signed_out" }, { status: 401 });
		if (path === "/auth/logout") {
			if (options.loseLogout) {
				status = "signed_out";
				throw new TypeError("Lost answer");
			}
			return Response.json({ signedOut: true });
		}
		if (init.method === "POST") await options.save;
		const url = new URL(path, "https://example.test");
		return (
			(await server.answer(url.pathname.slice(1), url.searchParams, init)) ??
			new Response(null, { status: 404 })
		);
	});
	await visit.refresh();
	return {
		visit,
		server,
		urls,
		peak,
		as: (who: string) => {
			account = who;
		},
		bar: (why: string) => {
			status = why;
		},
	};
}
test("a confirmed sign-out closes every late writer before an unanswered save settles", async () => {
	localStorage.clear();
	const save = Promise.withResolvers<void>();
	const { visit } = await setup({ save: save.promise });
	const space = visit.space;
	if (!space) throw Error("No Space");
	const words = space.words("entry");
	words.write("bp", "sys", "124");
	words.write("bp", "dia", "80");
	words.write("bp", "note", "Not sent yet");
	const saving = words.save("bp");
	await Bun.sleep(0);
	expect(visit.hasWords()).toBeTrue();
	await visit.logout();
	save.resolve();
	await saving;
	space.kept.keep("part/x", "late");
	space.turn("trends");
	expect(localStorage.length).toBe(0);
	expect((await setup()).visit.hasWords()).toBeFalse();
});
test("a confirmed discard survives losing the logout answer", async () => {
	localStorage.clear();
	const { visit } = await setup({ loseLogout: true });
	visit.space?.words("entry").write("bp", "note", "discard");
	await expect(visit.logout()).rejects.toThrow("Lost answer");
	await visit.refresh();
	expect(visit.left).toBeTrue();
	expect(localStorage.length).toBe(0);
});
test("staying after a lost sign-out answer cancels the discard, even before typing again", async () => {
	localStorage.clear();
	const { visit } = await setup({ loseLogout: true });
	visit.space?.words("entry").write("bp", "note", "keep");
	const { GuestPage } = await import("./page.tsx");
	const { createElement } = await import("react");
	await page.render(createElement(GuestPage, { visit }));
	await page.click(page.container.querySelector(".guest-me"));
	await page.click(page.container.querySelector(".guest-logout"));
	await page.click(page.container.querySelector(".guest-confirm .danger"));
	expect(
		page.container.querySelector(".guest-account [role=alert]"),
	).not.toBeNull();
	await page.click(page.container.querySelector(".guest-confirm button"));
	await page.render(null);
	await visit.refresh();
	expect(visit.left).toBeTrue();
	expect((await setup()).visit.preview()).toContain("keep");
});
for (const kind of ["entry", "custom"])
	test(`new ${kind} words after a lost sign-out answer cancel the discard`, async () => {
		localStorage.clear();
		const { visit } = await setup({ loseLogout: true });
		await expect(visit.logout()).rejects.toThrow("Lost answer");
		if (kind === "entry")
			visit.space?.words("entry").write("bp", "note", "new words");
		else visit.space?.kept.keep("part/x", "new words");
		await visit.refresh();
		expect((await setup()).visit.preview()).toContain("new words");
	});
test("an ending before the first successful me clears only the ended account", async () => {
	localStorage.clear();
	const a = await setup();
	a.visit.space?.words("entry").write("bp", "note", "A only");
	const b = await setup({ account: "guest:b" });
	b.visit.space?.words("entry").write("bp", "note", "B only");
	const { visit } = await setup({ account: "guest:b", status: "ended" });
	expect(visit.endedBy).toBe("Sam");
	expect(visit.unsaved).toBe("");
	expect((await setup({ account: "guest:b" })).visit.hasWords()).toBeFalse();
	expect((await setup()).visit.preview()).toContain("A only");
});
test("a confirmed discard still applies when another guest signs in before the next poll", async () => {
	localStorage.clear();
	const { visit, bar, as } = await setup({ loseLogout: true });
	visit.space?.words("entry").write("bp", "note", "discarded");
	await expect(visit.logout()).rejects.toThrow("Lost answer");
	bar("");
	as("guest:b");
	await visit.refresh();
	expect(visit.me?.id).toBe("guest:b");
	expect((await setup()).visit.hasWords()).toBeFalse();
});
for (const event of ["pageshow", "visibilitychange"])
	test(`an expired tab asks only on return via ${event} and resumes the current guest`, async () => {
		localStorage.clear();
		const { visit, urls, bar, as } = await setup();
		visit.space?.words("entry").write("bp", "note", "mine");
		bar("expired");
		await visit.refresh();
		const stop = visit.watch();
		try {
			const previous = urls.length;
			await visit.refresh();
			expect(urls.length).toBe(previous);
			const returned = async () => {
				(event === "pageshow" ? window : document).dispatchEvent(
					new Event(event),
				);
				await visit.refresh();
			};
			await returned();
			expect(urls.at(-1)).toBe("/api/me");
			expect(visit.expired).toBeTrue();
			expect(visit.preview()).toContain("mine");
			bar("");
			if (event === "pageshow") as("guest:b");
			await returned();
			expect(visit.expired).toBeFalse();
			expect(visit.me?.id).toBe(event === "pageshow" ? "guest:b" : "guest:a");
			expect(visit.preview().includes("mine")).toBe(event !== "pageshow");
			expect((await setup()).visit.preview()).toContain("mine");
		} finally {
			stop();
		}
	});
test("an ending spent in another tab leaves this page its own words when signed out", async () => {
	localStorage.clear();
	const a = await setup();
	a.visit.space?.words("entry").write("bp", "note", "A only");
	const b = await setup({ account: "guest:b" });
	b.visit.space?.words("entry").write("bp", "note", "B only");
	b.visit.space?.kept.keep("part/x", "custom B");
	await setup({ account: "guest:b", status: "ended" });
	b.bar("signed_out");
	await b.visit.refresh();
	expect(b.visit.endedBy).toBe("Sam");
	expect(b.visit.left).toBeFalse();
	expect(b.visit.unsaved).toContain("B only");
	expect(b.visit.unsaved).toContain("custom B");
	expect(b.visit.unsaved).not.toContain("A only");
	expect((await setup()).visit.preview()).toContain("A only");
});
test("the ending mark reaches a watching tab, and disappears on a fresh login of that guest", async () => {
	localStorage.clear();
	const a = await setup();
	a.visit.space?.words("entry").write("bp", "note", "mine");
	const stop = a.visit.watch();
	try {
		await a.visit.refresh();
		await setup({ status: "ended" });
		expect(localStorage.length).toBe(1);
		const key = localStorage.key(0);
		window.dispatchEvent(Object.assign(new Event("storage"), { key }));
		expect(a.visit.endedBy).toBe("Sam");
		expect(a.visit.unsaved).toContain("mine");
		const fresh = await setup();
		expect(localStorage.getItem(key ?? "")).toBeNull();
		fresh.bar("signed_out");
		await fresh.visit.refresh();
		expect(fresh.visit.left).toBeTrue();
	} finally {
		stop();
	}
});
test("a successful poll after failed sign-out protects later words in another tab", async () => {
	localStorage.clear();
	const one = await setup({ loseLogout: true });
	await expect(one.visit.logout()).rejects.toThrow("Lost answer");
	one.bar("");
	await one.visit.refresh();
	const two = await setup();
	two.visit.space?.words("entry").write("bp", "note", "later");
	one.as("guest:b");
	await one.visit.refresh();
	expect(one.visit.me?.id).toBe("guest:b");
	expect((await setup()).visit.preview()).toContain("later");
});
test("a late custom keep while signing out does not revoke confirmed discard", async () => {
	localStorage.clear();
	const { visit } = await setup();
	visit.space?.words("entry").write("bp", "note", "discard");
	const signingOut = visit.logout();
	visit.space?.kept.keep("part/x", "late");
	await signingOut;
	expect(localStorage.length).toBe(0);
});
test("ending erases every draft, leaving only a wordless mark and the open page's text to copy", async () => {
	localStorage.clear();
	const { visit, bar } = await setup();
	visit.space?.words("entry").write("bp", "note", "entry draft");
	visit.space?.kept.keep("part/x", "custom draft");
	visit.space?.turn("trends");
	bar("ended");
	await visit.refresh();
	expect(localStorage.length).toBe(1);
	expect(localStorage.getItem(localStorage.key(0) ?? "")).toBe("");
	const { GuestPage } = await import("./page.tsx");
	const { createElement } = await import("react");
	await page.render(createElement(GuestPage, { visit }));
	expect(page.container.textContent).toContain("entry draft");
	expect(page.container.textContent).toContain("custom draft");
	expect(page.container.querySelector("button")?.textContent).toContain("Copy");
	await page.render(null);
});
test("the first opening asks in stages; three frames never crowd out a reader", async () => {
	const { urls, peak, visit } = await setup();
	expect(urls).toEqual([
		"/api/me",
		"/api/spaces",
		`/api/spaces/${uuid(1)}`,
		`/api/spaces/${uuid(1)}/data`,
	]);
	expect(peak).toBe(2);
	expect(peak + 3).toBeLessThan(10);
	expect(visit.space?.owner).toBeFalse();
});
test("words return only to their writer, including after an account change in another tab", async () => {
	const { visit, server, as, urls } = await setup();
	const words = visit.space?.words("entry");
	words?.write("bp", "sys", "120");
	words?.write("bp", "dia", "75");
	as("guest:b");
	await words?.save("bp");
	await visit.refresh();
	expect(server.writes()).toHaveLength(0);
	expect(visit.me?.id).toBe("guest:b");
	expect(visit.space?.words("entry").typed("bp")).toEqual({});
	expect(urls.filter((url) => url === "/api/me")).toHaveLength(2);
	as("guest:a");
	await visit.refresh();
	expect(visit.space?.words("entry").typed("bp")).toEqual({
		sys: "120",
		dia: "75",
	});
	expect(visit.hasWords()).toBeTrue();
	await visit.logout();
	expect((await setup()).visit.hasWords()).toBeFalse();
});
test("the account heading keeps the labelled close icon without a second visible label", async () => {
	const { visit } = await setup();
	const { GuestPage } = await import("./page.tsx");
	const { createElement } = await import("react");
	await page.render(createElement(GuestPage, { visit }));
	await page.click(page.container.querySelector(".guest-me"));
	const button = page.container.querySelector(
		'.sheet-head button[aria-label="Close"]',
	);
	expect(button?.textContent).toBe("");
	expect(button?.querySelector("svg")).not.toBeNull();
	await page.render(null);
});

test("an expired save is certainly not saved and resumes after signing back in", async () => {
	localStorage.clear();
	const { visit, bar } = await setup();
	const words = visit.space?.words("entry");
	if (!words) throw new Error("No entry");
	words.write("bp", "sys", "124");
	words.write("bp", "dia", "80");
	words.write("bp", "note", "Before leaving");
	expect(visit.preview()).toContain("124/80, Before leaving");
	bar("expired");
	await words.save("bp");
	expect(visit.expired).toBeTrue();
	expect(words.doubt).toBeUndefined();
	const { GuestPage } = await import("./page.tsx");
	const { createElement } = await import("react");
	await page.render(createElement(GuestPage, { visit }));
	const entry = page.container.querySelector("[data-el=entry]");
	expect(entry?.textContent).toContain(
		"Your sign-in expired. This entry has not been saved.",
	);
	expect(
		entry?.querySelector('.space-doubt a[href="/login"] svg'),
	).not.toBeNull();
	await page.render(null);
	const next = await setup();
	expect(next.visit.space?.words("entry").typed("bp")).toEqual({
		sys: "124",
		dia: "80",
		note: "Before leaving",
	});
	await page.render(createElement(GuestPage, { visit: next.visit }));
	expect(page.container.textContent).toContain("Signed in. You can continue.");
	await page.render(null);
	await next.visit.logout();
});

test("expiry keeps content, ending removes it and losing one share returns to the shelf", async () => {
	const { visit, bar } = await setup();
	visit.space?.words("entry").write("bp", "sys", "124");
	bar("expired");
	await visit.refresh();
	expect(visit.expired).toBeTrue();
	expect(visit.space?.view?.by).toBe("Sam");
	expect(visit.hasWords()).toBeTrue();
	const next = await setup();
	next.bar("ended");
	await next.visit.refresh();
	expect(next.visit.endedBy).toBe("Sam");
	expect(next.visit.space).toBeUndefined();
	expect(next.visit.cards).toBeUndefined();
	const last = await setup();
	last.server.space().view.archivedAt = new Date().toISOString();
	await last.visit.refresh();
	expect(last.visit.stopped).toBeTrue();
	expect(last.visit.cards).toEqual([]);
	expect(last.visit.space).toBeUndefined();
});
