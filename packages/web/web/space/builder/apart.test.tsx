// The Helper's box on two pages of one login: he sends the words he sees, and one request is made of
// them unless he saw that they were sent and sends them again.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { signInForNotes } from "../../lib/pocket-device.ts";
import { SpacesBook } from "../book.ts";
import { uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

let f: HelperPage;
let b: BuilderServer;
const open: SpacesBook[] = [];
beforeAll(async () => {
	f = await helperPage();
});
afterEach(async () => {
	for (const book of open.splice(0)) book.close();
	await f.reset();
});
afterAll(() => f.close());

const start = async () => {
	b = builderServer();
	await f.start({ over: b });
	f.book.close();
	signInForNotes("owner");
};
/** A page that hears of another one only when `book.follow` is called. */
const tab = async () => {
	const book = new SpacesBook({ owner: "owner" });
	open.push(book);
	const talk = book.talks.of(uuid(1));
	await talk.load();
	return { book, talk };
};
type Tab = Awaited<ReturnType<typeof tab>>;
const texts = () => b.asks().map(({ text }) => text);
const ids = () => new Set(b.asks().map(({ requestId }) => requestId)).size;
const mine = () => b.rows(uuid(1)).filter(({ kind }) => kind === "me").length;
/** Words of a page that is closed before it hears whether they arrived. */
const leave = async (text: string, arrived: boolean) => {
	const { book, talk } = await tab();
	talk.write(text);
	const { more } = b.server;
	b.server.more = (method, ...rest) => {
		if (method === "GET") throw new TypeError("offline");
		return more?.(method, ...rest);
	};
	b.server.lose = arrived ? 1 : 0;
	b.server.down = !arrived;
	await talk.send();
	expect(talk.doubt).toBe(true);
	b.server.down = false;
	b.server.more = more;
	book.close();
};
const SENT =
	"Words were sent from another page just now. Look at it before you send.";

test("what he types on a page that has not heard of the other one's words takes nothing from them", async () => {
	await start();
	const one = await tab();
	one.talk.write("A wish");
	const two = await tab();
	one.talk.write("A wish that took ten minutes");
	two.talk.write("A wish, short");
	expect(two.talk.text).toBe("A wish, short");
	one.book.close();
	two.book.close();
	const { talk } = await tab();
	expect(talk.text.split("\n").toSorted()).toEqual([
		"A wish that took ten minutes",
		"A wish, short",
	]);
});

test("he sends what he sees: when the box has changed he is shown it, and nothing goes out", async () => {
	await start();
	const one = await tab();
	one.talk.write("Add a chart");
	const two = await tab();
	one.talk.write("Take the chart away");
	one.book.close();
	expect(two.talk.text).toBe("Add a chart");
	await two.talk.send();
	expect(texts()).toEqual([]);
	expect(two.talk.text).toBe("Take the chart away");
	expect(two.talk.said).toBe(
		"This was changed on another page. Look at it, then send it.",
	);
	await two.talk.send();
	expect(texts()).toEqual(["Take the chart away"]);
});

for (const [how, heard] of [
	["has heard", true],
	["has not heard", false],
] as const)
	test(`one wish on two pages is one request, also when the other page ${how} that it was sent`, async () => {
		await start();
		const [one, two] = [await tab(), await tab()];
		one.talk.write("A long wish");
		two.talk.write("A long wish");
		await two.talk.send();
		b.draw();
		await one.talk.load();
		if (heard) {
			one.book.follow();
			expect(one.talk.text).toBe("");
		}
		await one.talk.send();
		expect(texts()).toEqual(["A long wish"]);
		expect(one.talk.text).toBe("");
		if (!heard) expect(one.talk.said).toBe(SENT);
		one.talk.write("A long wish");
		await one.talk.send();
		expect(texts()).toEqual(["A long wish", "A long wish"]);
		expect(ids()).toBe(2);
	});

test("what he wrote after the words that were sent stays, and a closed page's copy does not come back", async () => {
	await start();
	const [one, two, three] = [await tab(), await tab(), await tab()];
	one.talk.write("A long wish\nand one more");
	two.talk.write("A long wish");
	three.talk.write("A long wish");
	three.book.close();
	await two.talk.send();
	one.book.follow();
	expect(one.talk.text).toBe("and one more");
	expect(one.talk.said).toBe(SENT);
	one.book.close();
	two.book.close();
	const { talk } = await tab();
	expect(talk.text).toBe("and one more");
});

test("a wish that begins like the one that was sent is another wish", async () => {
	await start();
	const [one, two] = [await tab(), await tab()];
	one.talk.write("Add a chart of my sleep");
	two.talk.write("Add a chart");
	await two.talk.send();
	one.book.follow();
	expect(one.talk.text).toBe("Add a chart of my sleep");
});

test("a line that begins with the words that were sent is no part of them, wherever those stand", async () => {
	await start();
	const [one, two] = [await tab(), await tab()];
	one.talk.write("Add a chart of my sleep\nAdd a chart  \nAnd a table");
	two.talk.write("Add a chart");
	await two.talk.send();
	one.book.follow();
	expect(one.talk.text).toBe("Add a chart of my sleep\nAnd a table");
	// The same with his own words, which stand below those of another page.
	b.draw();
	const three = await tab();
	three.talk.write("Add a chart");
	b.server.down = true;
	await three.talk.send();
	b.server.down = false;
	three.book.close();
	one.book.close();
	const { talk } = await tab();
	talk.write("Add a chart of my sleep\nAdd a chart");
	b.ask("Add a chart");
	b.draw();
	await talk.load();
	expect(talk.text).toBe("Add a chart of my sleep");
});

for (const arrived of [true, false])
	test(`the same word three times arrives three times, when that of a closed page ${arrived ? "had" : "had not"} arrived`, async () => {
		await start();
		const two = await tab();
		await leave("Yes", arrived);
		if (arrived) b.draw();
		await two.talk.load();
		const before = mine();
		expect(before).toBe(arrived ? 1 : 0);
		for (const n of [1, 2, 3]) {
			two.talk.write("Yes");
			await two.talk.send();
			expect([two.talk.text, two.talk.said]).toEqual(["", undefined]);
			expect(mine()).toBe(before + n);
			b.draw();
			await two.talk.load();
		}
	});

test("a word that a closed page sent before this one has read the rows is shown to have arrived, not taken for his own", async () => {
	await start();
	const two = await tab();
	await leave("Yes", true);
	b.draw();
	two.talk.write("Yes");
	await two.talk.send();
	expect([two.talk.text, mine(), ids()]).toEqual(["", 1, 1]);
	expect(two.talk.said).toBeTruthy();
	two.talk.write("Yes");
	await two.talk.send();
	expect([two.talk.text, mine(), ids()]).toEqual(["", 2, 2]);
});

test("a request of a closed page that is refused is taken over once, and his next press is his own", async () => {
	await start();
	b.ask("A page for my walks");
	b.draw();
	const two = await tab();
	await leave("Yes", false);
	// What the closed page saw is not the last plan any more.
	b.ask("Another one");
	b.draw();
	await two.talk.load();
	two.talk.write("Yes");
	await two.talk.send();
	expect(two.talk.text).toBe("Yes");
	await two.talk.send();
	expect([two.talk.text, two.talk.said]).toEqual(["", undefined]);
	expect(mine()).toBe(3);
});

/** Another page does something while this one, which could not read the rows before, reads them to send its words. */
const whileReading = async (act: (one: Tab, two: Tab) => unknown) => {
	await start();
	const one = await tab();
	one.talk.write("Add a chart");
	b.server.down = true;
	const two = await tab();
	b.server.down = false;
	expect(two.talk.text).toBe("Add a chart");
	let go = () => {};
	b.server.hold = new Promise((resolve) => {
		go = resolve;
	});
	const sending = two.talk.send();
	await Bun.sleep(5);
	b.server.hold = undefined;
	await act(one, two);
	go();
	await sending;
	return { one, two };
};

test("a box that changes while the rows are read is shown before it is sent", async () => {
	const { two } = await whileReading((one) =>
		one.talk.write("Take the chart away"),
	);
	expect(texts()).toEqual([]);
	expect(two.talk.text).toBe("Take the chart away");
	expect(two.talk.said).toBe(
		"This was changed on another page. Look at it, then send it.",
	);
});

test("words that another page sends while the rows are read are the same request", async () => {
	const { one, two } = await whileReading(async (one, two) => {
		b.server.down = true;
		await one.talk.send();
		b.server.down = false;
		two.book.follow();
	});
	expect(texts()).toEqual(["Add a chart"]);
	expect(two.talk.text).toBe("");
	// It is asked under the first one's id, so that one has its answer too.
	one.book.follow();
	expect([one.talk.text, one.talk.doubt]).toEqual(["", false]);
});

test("words in doubt that turn out to have arrived in part of the box are told of, and the rest waits", async () => {
	await start();
	const { talk } = await tab();
	talk.write("A long wish");
	const { more } = b.server;
	b.server.more = (method, ...rest) => {
		if (method === "GET") throw new TypeError("offline");
		return more?.(method, ...rest);
	};
	b.server.lose = 1;
	await talk.send();
	b.server.more = more;
	talk.write("A long wish\nand one more");
	await talk.send();
	expect(texts()).toEqual(["A long wish"]);
	expect(talk.text).toBe("and one more");
	expect(talk.said).toBe(
		"Part of this had arrived before. Look at what is left, then send it.",
	);
});

test("a request that two pages know the end of is noted once", async () => {
	await start();
	const [one, two] = [await tab(), await tab()];
	const { device } = one.book;
	const first = device.noteSent("a/talk", "id", "Yes");
	expect(two.book.device.noteSent("a/talk", "id", "Yes")).toBe(first);
	expect(device.sent()).toHaveLength(1);
});

test("a page that only shows his words leaves what is left of them to the page he typed them on", async () => {
	await start();
	const [one, two, three] = [await tab(), await tab(), await tab()];
	one.talk.write("First wish\nAnd");
	const shows = await tab();
	expect(shows.talk.text).toBe("First wish\nAnd");
	two.talk.write("First wish");
	await two.talk.send();
	shows.book.follow();
	one.book.follow();
	shows.book.follow();
	expect([shows.talk.text, one.talk.text]).toEqual(["And", "And"]);
	expect(JSON.stringify({ ...localStorage })).not.toContain("First wish");
	one.talk.write("And one more");
	b.draw();
	await one.talk.load();
	await one.talk.send();
	for (const { book } of [shows, one, two, three]) {
		book.follow();
		book.close();
	}
	expect((await tab()).talk.text).toBe("");
});

test("words sent while the device has no room are known to the other page once there is some", async () => {
	const real = globalThis.localStorage;
	const size = () => Object.entries({ ...real }).join("").length;
	let most = Number.POSITIVE_INFINITY;
	const setItem = (key: string, value: string) => {
		const held = real.getItem(key);
		const more = value.length - (held?.length ?? -key.length);
		if (size() + more > most) throw new Error("full");
		real.setItem(key, value);
	};
	const small = new Proxy(real, {
		get: (storage, name) => {
			if (name === "setItem") return setItem;
			const found = Reflect.get(storage, name);
			return typeof found === "function" ? found.bind(storage) : found;
		},
	});
	const put = (value: Storage) =>
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value,
		});
	put(small);
	try {
		await start();
		const [one, two] = [await tab(), await tab()];
		const wish = "A wish that takes a lot of room. ".repeat(20).trim();
		one.talk.write(wish);
		two.talk.write(wish);
		most = size();
		await one.talk.send();
		most = Number.POSITIVE_INFINITY;
		b.draw();
		await two.talk.load();
		await two.talk.send();
		expect(texts()).toEqual([wish]);
		expect(two.talk.text).toBe("");
	} finally {
		put(real);
	}
});

test("words whose answer was lost on one page are the same request on the other", async () => {
	await start();
	const [one, two] = [await tab(), await tab()];
	one.talk.write("A long wish");
	two.talk.write("A long wish");
	const { more } = b.server;
	b.server.more = (method, ...rest) => {
		if (method === "GET") throw new TypeError("offline");
		return more?.(method, ...rest);
	};
	b.server.lose = 1;
	await one.talk.send();
	expect(one.talk.doubt).toBe(true);
	b.server.more = more;
	await two.talk.send();
	expect(b.rows(uuid(1)).filter(({ kind }) => kind === "me")).toHaveLength(1);
	expect(ids()).toBe(1);
	one.book.follow();
	expect([one.talk.text, one.talk.doubt]).toEqual(["", false]);
});

test("nothing from another page touches the box while a word is being composed", async () => {
	await start();
	const one = await tab();
	one.talk.write("A wish");
	const two = await tab();
	two.talk.compose(true);
	one.talk.write("A wish, and more");
	two.book.follow();
	expect(two.talk.text).toBe("A wish");
	two.talk.compose(false);
	two.book.follow();
	expect(two.talk.text).toBe("A wish, and more");
});

test("a drawing that is replaced by another one takes the lost press on it along", async () => {
	await start();
	const { talk } = await tab();
	talk.write("A page for my walks");
	await talk.send();
	const { id, mark } = b.draw();
	await talk.load();
	b.server.down = true;
	await talk.press(id, "build");
	b.server.down = false;
	expect(talk.note?.plan).toBe(id);
	b.draw({ will: "Drawn elsewhere." });
	await talk.load();
	expect(talk.note).toBeUndefined();
	await talk.press(id, "build");
	const [press] = b.presses().map(({ body }) => body);
	expect(press?.mark).toBe(b.plan().mark ?? "");
	expect(press?.mark).not.toBe(mark ?? "");
	expect(b.plan().state).toBe("building");
});

/** The Helper asks back so often that the last plan is not among the newest rows any more. */
const longAgo = () => {
	b.page = 4;
	for (let n = 0; n < 3; n++) {
		b.ask(`Question ${n}`);
		b.say("Which one do you mean?");
	}
};

test("his words are taken when the last plan is further back than the rows that were read", async () => {
	await start();
	b.ask("A page for my walks");
	const { id } = b.draw();
	longAgo();
	const { talk } = await tab();
	expect(talk.turns.some(({ kind }) => kind === "plan")).toBe(false);
	talk.write("The first one");
	await talk.send();
	expect([talk.text, talk.said]).toEqual(["", undefined]);
	expect(b.asks()[0]?.saw?.plan).toBe(id);
});

test("a plan further back that was read and is another one by now is read again", async () => {
	await start();
	b.ask("A page for my walks");
	const { id } = b.draw();
	longAgo();
	const { talk } = await tab();
	await talk.readEarlier();
	const plan = () => talk.turns.find((turn) => turn.id === id);
	expect(plan()).toMatchObject({ state: "open" });
	b.put(id, { state: "stopped" });
	await talk.load();
	expect(plan()).toBeUndefined();
	expect(talk.earlier).toBe(true);
	talk.write("The first one");
	await talk.send();
	expect(talk.text).toBe("");
	await talk.readEarlier();
	expect(plan()).toMatchObject({ state: "stopped" });
});
