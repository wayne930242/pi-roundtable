// The shelf when the server says that there is nothing here for him, and when it cannot say.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const start = async () => {
	server = spaceServer([{ more: { by: "Ann" } }, { more: { by: "Ann" } }]);
	await f.open(server);
	await f.show(null);
	expect(f.book.cards).toHaveLength(2);
};
const again = async () => {
	await f.page.act(() => f.book.load());
	await f.settle(5);
};

test("a 404 takes the books off the shelf, and keeps what he typed", async () => {
	await start();
	const words = f.book.space(uuid(1)).words("entry");
	await f.settle(5);
	words.write("bp", "note", "half a thought");
	server.bar = 404;
	await again();
	expect(f.book.cards).toEqual([]);
	expect(f.book.archived).toBe(0);
	expect(f.text()).not.toContain("Health");
	expect(words.typed("bp")).toEqual({ note: "half a thought" });
	expect(f.book.unsaved()).toBe(1);

	server.bar = undefined;
	await again();
	expect(f.book.cards).toHaveLength(2);
	expect(f.text()).toContain("Health 1");
});

test("no answer, a login that is over and a server that fell over leave the books where they are", async () => {
	await start();
	for (const status of [401, 403, 500, 503]) {
		server.bar = status;
		await again();
		expect([status, f.book.cards?.length]).toEqual([status, 2]);
	}
	server.bar = undefined;
	server.down = true;
	await again();
	expect(f.book.cards).toHaveLength(2);
	expect(f.text()).toContain("Health 1");
});
