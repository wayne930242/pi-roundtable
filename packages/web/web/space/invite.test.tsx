import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { GuestInvited, SharesView } from "../../src/space/share-types.ts";
import { Notices } from "../components/notices.tsx";
import { ConfigContext } from "../lib/config.ts";
import { ShareSheet } from "./sheets/share.tsx";
import { spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());
const link = "https://shared.example.test/?openExternalBrowser=1";
const address = "reader@example.test";
function person(
	state: "active" | "waiting" | "lapsed" = "active",
): GuestInvited["person"] {
	return {
		id: `guest:${uuid(2)}`,
		name: state === "active" ? "Reader" : address,
		...(state === "active" && { sees: true as const }),
		guest: {
			state,
			address,
			link,
			invitedAt: "2026-01-01T00:00:00Z",
			lapsesAt: "2026-01-15T00:00:00Z",
			spaces: ["Health 1", "Reading"],
			shared: true,
		},
	};
}
async function setup(
	guest?: GuestInvited["person"],
	loadInvitations?: () => Promise<typeof import("./sheets/invitations.tsx")>,
) {
	const server = spaceServer();
	const answer: SharesView = {
		people: [
			{ id: "member", name: "Member", sees: true },
			{ id: "colleague", name: "Colleague" },
			...(guest ? [guest] : []),
		],
		guests: { link, limit: 20, count: guest ? 1 : 0 },
	};
	server.more = (method, parts) => {
		if (parts[1] === "shares") {
			if (method === "GET") return Response.json(answer);
			return Response.json({
				people: ["Member"],
				shared: method === "PUT",
				sees: false,
				rev: 2,
				archived: false,
			});
		}
		if (parts[0] === "guests") return Response.json({ ended: true });
		if (parts[1] === "guests")
			return Response.json({ person: person("waiting") });
	};
	await f.open(server);
	const book = f.book;
	const space = book.space(uuid(1));
	await space.load();
	await f.page.render(
		<ConfigContext.Provider
			value={{ title: "App", panes: [], timeZone: "UTC" }}
		>
			{loadInvitations && <input data-draft="" />}
			<ShareSheet
				{...(loadInvitations && { loadInvitations })}
				open
				book={book}
				space={space}
				onClose={() => {}}
				onLook={() => {}}
			/>
			<Notices />
		</ConfigContext.Provider>,
	);
	if (!loadInvitations) {
		await f.until(
			() => f.find(".space-sharing.invite"),
			"the invitation sheet",
		);
		expect(f.text()).toContain("Member");
	}
	return server;
}
const press = (name: string) => f.page.click(f.button(name));
for (const state of ["loading", "failed"]) {
	test(`colleagues can still be chosen and stopped while invitations are ${state}`, async () => {
		const chunk =
			Promise.withResolvers<typeof import("./sheets/invitations.tsx")>();
		const server = await setup(person(), () => chunk.promise);
		await f.until(() => f.find('[aria-busy="true"]'), "loading");
		if (state === "failed") {
			await f.page.act(() => chunk.reject(new Error("offline")));
			expect(f.text()).toContain("Try again");
		}
		await press("Colleague");
		expect(f.text()).toContain("Share with Colleague");
		await press("Stop sharing with Member");
		expect(server.writes()).toMatchObject([
			{ method: "DELETE", path: `spaces/${uuid(1)}/shares/member` },
		]);
	});
}

test("a second failed import offers a reload but only a click reloads the page", async () => {
	const reload = spyOn(window.location, "reload").mockImplementation(() => {});
	try {
		let calls = 0;
		await setup(person(), async () => {
			calls++;
			throw new Error("Failed to fetch dynamically imported module");
		});
		await f.until(() => f.text().includes("Try again"), "first failure");
		expect(f.text()).not.toContain("Reload");
		await f.type("[data-draft]", "still writing");
		await press("Try again");
		await f.until(() => calls === 2 && f.text().includes("Try again"), "retry");
		expect(reload).not.toHaveBeenCalled();
		expect(f.find<HTMLInputElement>("[data-draft]")?.value).toBe(
			"still writing",
		);
		await press("Reload");
		expect(reload).toHaveBeenCalledTimes(1);
	} finally {
		reload.mockRestore();
	}
});

test("a failed invitation import retries the chunk without losing another draft", async () => {
	let calls = 0;
	const first =
		Promise.withResolvers<typeof import("./sheets/invitations.tsx")>();
	const server = await setup(person(), () =>
		++calls === 1 ? first.promise : import("./sheets/invitations.tsx"),
	);
	await f.until(() => calls === 1, "load invitations");
	await f.type("[data-draft]", "still writing");
	await f.page.act(() =>
		first.reject(new Error("Failed to fetch dynamically imported module")),
	);
	await f.until(
		() => f.text().includes("This list could not be read."),
		"retry in the sheet",
	);
	await press("Try again");
	await f.until(() => f.find(".space-sharing.invite"), "invitations loaded");
	expect(calls).toBe(2);
	expect(
		server.calls.filter(({ path }) => path.endsWith("/shares")),
	).toHaveLength(1);
	expect(f.find<HTMLInputElement>("[data-draft]")?.value).toBe("still writing");
});
test("a lost invitation reuses its request, and only the owner sends the address and common link", async () => {
	const server = await setup();
	if (!f.find("input[type=email]")) await press("Invite someone");
	await f.type("input[type=email]", "reader@example");
	await press("Invite");
	expect(server.writes()).toHaveLength(0);
	expect(f.find("[aria-invalid=true]")).not.toBeNull();
	await f.type("input[type=email]", address);
	server.lose = 1;
	await press("Invite");
	await press("Ask again");
	const writes = server.writes();
	expect(writes).toHaveLength(2);
	expect(writes[0]).toEqual(writes[1]);
	expect(writes[0]?.body.address).toBe(address);
	expect(writes[0]?.body.requestId).toBeString();
	expect(f.text()).toContain(link);
	expect(f.text()).toContain(address);
	expect(f.text()).toContain("We do not send email");
});
test("ending asks once and names every Space before the account-wide request", async () => {
	const server = await setup(person());
	await press("Reader");
	await press("End invitation");
	expect(f.text()).toContain("Health 1");
	expect(f.text()).toContain("Reading");
	expect(server.writes()).toHaveLength(0);
	await press("End invitation");
	expect(server.writes()).toHaveLength(1);
	expect(server.writes()[0]?.path).toBe(
		`spaces/guests/${encodeURIComponent(person().id)}`,
	);
	expect(server.writes()[0]?.method).toBe("DELETE");
});
test("stopping a waiting share has an undo even though the invitee cannot see it yet", async () => {
	const server = await setup(person("waiting"));
	await press(address);
	await press("Stop sharing");
	await press("Undo");
	expect(server.writes().map(({ method }) => method)).toEqual([
		"DELETE",
		"PUT",
	]);
});
test("a lapsed invitation can be renewed or ended from the list", async () => {
	await setup(person("lapsed"));
	expect(f.text()).toContain("Invite again");
	expect(f.text()).toContain("End invitation");
});
