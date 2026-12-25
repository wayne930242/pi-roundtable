import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

type Shape = Record<string, unknown>;
type Listener = (event: Shape) => void;
const text = readFileSync(new URL("./hands.js", import.meta.url), "utf8");
const button = { nodeType: 1, name: "button" };
const words = { nodeType: 1, name: "textarea" };

/** What the boot hears of a person, with events, a clock and turns that a test makes. */
function hands() {
	const listeners: Record<string, Listener> = {};
	const window = {
		addEventListener: (type: string, listener: Listener) => {
			listeners[type] = listener;
		},
	};
	const state = { at: 1_000, byCode: false };
	const said: string[] = [];
	let tasks: (() => void)[] = [];
	const kind = () => ({ prototype: {} });
	const Event = { prototype: { composedPath: null } };
	const tell = new Function(
		"window",
		"Event",
		"KeyboardEvent",
		"HTMLInputElement",
		"HTMLElement",
		"PointerEvent",
		`${text}\nreturn tellHands;`,
	)(window, Event, kind(), kind(), kind(), kind()) as (
		taken: Shape,
		send: (text: string) => void,
	) => (secret: string) => void;
	tell(
		{
			// `composedPath` is all that is called on an event here.
			apply: (_method: unknown, event: Shape) => [event.on ?? button],
			getter: (_type: unknown, name: string) => (object: Shape) => {
				if (!(name in object)) throw new TypeError(name);
				return object[name];
			},
			isElement: (node: Shape) => node.nodeType === 1,
			later: (work: () => void) => tasks.push(work),
			madeByCode: () => state.byCode,
			nameOf: (element: Shape) => element.name,
			now: () => state.at,
		},
		(message) => said.push((JSON.parse(message) as { did: string }).did),
	)("a name");
	const fire = (type: string, more: Shape = {}) => {
		const event: Shape = {
			isTrusted: true,
			timeStamp: state.at,
			repeat: false,
			isComposing: false,
			defaultPrevented: false,
			isContentEditable: false,
			pointerType: "",
			...more,
		};
		if (event.pointerType === null) delete event.pointerType;
		listeners[type]?.(event);
	};
	return {
		state,
		fire,
		window,
		/** The browser goes on to its next task. */
		turn() {
			const now = tasks;
			tasks = [];
			for (const task of now) task();
		},
		/** What was said since the last time. */
		said: () => said.splice(0),
	};
}

test("a click alone is a reader's press, and one that a label passes on is no second", () => {
	const { fire, said, turn } = hands();
	fire("click");
	fire("click");
	expect(said()).toEqual(["click"]);
	turn();
	fire("click");
	expect(said()).toEqual(["click"]);
});

test("a click that a pointer or a key explains is told by them alone, however long the code takes", () => {
	const { fire, said, state, turn } = hands();
	fire("pointerdown");
	fire("pointerup");
	turn();
	// A tap may become a click only after a while.
	state.at += 900;
	fire("click", { pointerType: "touch" });
	state.at += 900;
	fire("click");
	expect(said()).toEqual(["down", "up"]);
	turn();
	fire("keydown", { key: "Enter" });
	state.at += 900;
	fire("click");
	expect(said()).toEqual(["key"]);
	turn();
	// Held down it presses again and again, and only the first time is his.
	fire("keydown", { key: "Enter", repeat: true });
	turn();
	fire("keypress", { key: "Enter" });
	fire("click");
	turn();
	fire("keydown", { key: " " });
	turn();
	fire("keyup", { key: " " });
	fire("click");
	expect(said()).toEqual(["key"]);
});

test("the code makes no press, not even through an event of the browser's own", () => {
	const { fire, said, state } = hands();
	fire("click", { isTrusted: false });
	state.byCode = true;
	fire("click");
	expect(said()).toEqual([]);
});

test("where a click does not name its pointer, the pointer before it explains it", () => {
	const { fire, said, state, turn } = hands();
	const click = () => fire("click", { pointerType: null });
	fire("pointerup");
	turn();
	click();
	turn();
	expect(said()).toEqual(["up"]);
	state.at += 600;
	click();
	expect(said()).toEqual(["click"]);
});

test("a Tab that leaves the part is told, and nothing else that takes the focus", () => {
	const { fire, said, state, window } = hands();
	fire("blur", { on: window });
	fire("keydown", { key: "Tab" });
	fire("blur");
	expect(said()).toEqual([]);
	fire("blur", { on: window });
	expect(said()).toEqual(["tab"]);
	fire("blur", { on: window });
	fire("keydown", { key: "Tab" });
	state.at += 600;
	fire("blur", { on: window });
	expect(said()).toEqual([]);
});

test("a focus that leaves while he types, or is about to, is told, and none after a pause", () => {
	const { fire, said, state, window } = hands();
	const leaves = () => fire("blur", { on: window });
	fire("keydown", { key: "a" });
	leaves();
	expect(said()).toEqual(["lost"]);
	leaves();
	expect(said()).toEqual([]);
	fire("pointerdown", { on: words });
	leaves();
	expect(said()).toEqual(["down", "lost"]);
	// From a button he may go anywhere next.
	fire("pointerdown");
	leaves();
	expect(said()).toEqual(["down"]);
	// By a Tab he went himself.
	fire("keydown", { key: "a" });
	fire("keydown", { key: "Tab" });
	leaves();
	leaves();
	expect(said()).toEqual(["tab"]);
	fire("keydown", { key: "a" });
	state.at += 2_000;
	leaves();
	// The keys that command a reader are no words of his, and the code types none.
	for (const key of ["Control", "Alt", "Shift", "Meta", "CapsLock"])
		fire("keydown", { key });
	fire("keydown", { key: "a", isTrusted: false });
	leaves();
	expect(said()).toEqual([]);
});

test("a click on a select is no press by itself: the browser makes one for a choice by key", () => {
	const { fire, said, turn } = hands();
	for (const name of ["select", "option"]) {
		fire("click", { on: { nodeType: 1, name } });
		turn();
	}
	expect(said()).toEqual([]);
	fire("click");
	expect(said()).toEqual(["click"]);
});

test("only the browser's own events are a person's, and only while they are fresh", () => {
	const { fire, said, state, turn, window } = hands();
	const made = { isTrusted: false };
	fire("pointerdown", made);
	fire("pointerup", made);
	fire("keydown", { ...made, key: "Enter" });
	fire("keydown", { ...made, key: " " });
	fire("keyup", { key: " " });
	turn();
	fire("keydown", { key: " " });
	fire("keyup", { ...made, key: " " });
	expect(said()).toEqual([]);
	fire("keyup", { key: " " });
	expect(said()).toEqual(["key"]);
	turn();
	state.at += 2_000;
	// Nor do those that the code makes explain anything the browser does.
	fire("keydown", { ...made, key: "Tab" });
	fire("pointerdown", { ...made, on: words });
	fire("blur", { on: window });
	fire("pointerup", made);
	fire("keypress", made);
	fire("click", { pointerType: null });
	expect(said()).toEqual(["click"]);
	turn();
	// They waited while the code was at work.
	const timeStamp = state.at - 500;
	fire("pointerdown", { timeStamp });
	fire("pointerup", { timeStamp });
	fire("keydown", { key: "Enter", timeStamp });
	turn();
	fire("click", { timeStamp });
	expect(said()).toEqual(["late"]);
});

test("a key that a word is still being made of presses nothing", () => {
	const { fire, said, turn } = hands();
	fire("keydown", { key: "Enter", isComposing: true });
	fire("keydown", { key: " ", isComposing: true });
	fire("keyup", { key: " " });
	turn();
	expect(said()).toEqual([]);
	fire("keydown", { key: "Enter" });
	expect(said()).toEqual(["key"]);
});

test("a Tab that the code keeps for itself has led the focus nowhere", () => {
	const { fire, said, window } = hands();
	fire("keydown", { key: "Tab", defaultPrevented: true });
	fire("blur", { on: window });
	expect(said()).toEqual([]);
	fire("keydown", { key: "a" });
	fire("keydown", { key: "Tab", defaultPrevented: true });
	fire("blur", { on: window });
	expect(said()).toEqual(["lost"]);
});
