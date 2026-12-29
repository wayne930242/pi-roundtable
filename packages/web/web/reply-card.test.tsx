// Replying to a message: its card over the box, the card over the sent words, and the way back to
// the message replied to.
import { afterEach, expect, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import { useState } from "react";
import type { RoomMessage, RoomReply } from "../src/api-types.ts";
import { ActionMenuHost } from "./components/action-menu.tsx";
import { Composer } from "./components/composer.tsx";
import { MessageRow, PendingRow } from "./components/message-row.tsx";
import { Toaster } from "./components/toaster.tsx";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { draftOf, dropDraft, replyOf } from "./lib/drafts.ts";
import { ReaderContext, useReader } from "./lib/reply-jump.ts";
import { AppConnection, setConnection } from "./lib/socket.ts";
import {
	choose,
	config,
	menusPage,
	page,
	q,
	rightClick,
	SCOUT,
	said,
	settle,
	shown,
	TEAM,
} from "./menus-fixture.tsx";

menusPage();
afterEach(() => dropDraft(SCOUT));

const LONG = said({
	id: 8,
	author: "Guide",
	text: "# Plan\n\n> **deploy** `now`\n- then rest",
});
type Sent = Parameters<Parameters<typeof Composer>[0]["onSend"]>;

const Room = (props: {
	room?: string;
	onSend?: (...sent: Sent) => void;
	messages?: RoomMessage[];
}) => (
	<ConfigContext.Provider value={config}>
		<ol className="messages">
			{(props.messages ?? [said(), LONG]).map((message) => (
				<MessageRow
					key={message.id}
					message={message}
					character={undefined}
					header
					enter={false}
					timeZone="UTC"
					quotable
				/>
			))}
		</ol>
		<Composer
			key={props.room ?? SCOUT}
			draftKey={props.room ?? SCOUT}
			name="scout"
			limits={undefined}
			stoppable={false}
			onSend={(...sent) => props.onSend?.(...sent)}
			onStop={() => undefined}
		/>
		<ActionMenuHost />
		<Toaster />
	</ConfigContext.Provider>
);

const box = () => q<HTMLTextAreaElement>("textarea");
const type = (value: string) =>
	page.act(() => {
		const area = box();
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(area, value);
		area?.dispatchEvent(new Event("input", { bubbles: true }));
	});
const replyToRow = async (id: number) => {
	await rightClick(q(`li.message[data-mid="${id}"]`));
	await choose("Reply");
	await shown(".reply-draft");
};
const cards = () => document.querySelectorAll(".reply-draft");
const words = (selector: string) => q(selector)?.textContent;

test("Reply puts a card over the box: who and what in plain words, and the box keeps its text and takes the focus", async () => {
	await page.render(<Room />);
	await type("half a thought");
	await replyToRow(8);
	expect(words(".reply-draft .reply-author")).toBe("Guide");
	const line = words(".reply-draft .reply-words") ?? "";
	expect(line).toContain("deploy now");
	expect(line).not.toMatch(/[#>*`]/);
	expect(box()?.value).toBe("half a thought");
	expect(draftOf(SCOUT)).toBe("half a thought");
	expect(document.activeElement).toBe(box());
});

test("a second reply takes the first one's place, and the cross drops the card alone", async () => {
	await page.render(<Room />);
	await type("still here");
	await replyToRow(8);
	await replyToRow(7);
	expect(cards()).toHaveLength(1);
	expect(words(".reply-draft .reply-author")).toBe("Scout");
	await page.click(q(".reply-draft .icon-button"));
	expect(cards()).toHaveLength(0);
	expect(replyOf(SCOUT)).toBeUndefined();
	expect(box()?.value).toBe("still here");
	expect(document.activeElement).toBe(box());
});

test("the card waits in its room's draft, and in no other room", async () => {
	await page.render(<Room />);
	await replyToRow(8);
	await page.render(<Room room={TEAM} />);
	expect(cards()).toHaveLength(0);
	await page.render(<Room />);
	await shown(".reply-draft");
	expect(words(".reply-draft .reply-author")).toBe("Guide");
});

test("the message goes with what it replies to, and the card is gone from the box", async () => {
	const sent: Sent[] = [];
	await page.render(<Room onSend={(...one) => sent.push(one)} />);
	await replyToRow(8);
	await type("go on");
	await page.click(q(".composer-send"));
	await page.act(async () => void (await settle()));
	expect(sent).toHaveLength(1);
	expect(sent[0]?.[0]).toBe("go on");
	expect(sent[0]?.[3]).toMatchObject({ id: 8, author: "Guide" });
	expect(cards()).toHaveLength(0);
	expect(replyOf(SCOUT)).toBeUndefined();
});

test("only the id goes to the server, and a refused message keeps its card for the next try", async () => {
	const frames: Record<string, unknown>[] = [];
	const connection = new AppConnection("test");
	connection.send = (frame) => {
		frames.push({ ...frame });
		return true;
	};
	setConnection(connection);
	try {
		connection.say(SCOUT, "go on", [], undefined, undefined, {
			id: 8,
			author: "Guide",
			text: "never sent",
		});
		expect(frames[0]).toMatchObject({
			type: "send",
			text: "go on",
			replyTo: 8,
		});
		expect(JSON.stringify(frames)).not.toContain("never sent");
		const pending = () => store.getState().rooms[SCOUT]?.pending ?? [];
		store.dispatch({
			type: "refused",
			id: String(frames[0]?.id),
			code: "not_accepted",
		});
		const [refused] = pending();
		if (!refused) throw new Error("the refused message is gone");
		expect(refused.failed).toBe("not_accepted");
		await page.render(
			<ConfigContext.Provider value={config}>
				<ol className="messages">
					<PendingRow pending={refused} />
				</ol>
			</ConfigContext.Provider>,
		);
		await shown(".reply-card");
		expect(words(".bubble .reply-author")).toBe("Guide");
		await page.click(q(".pending-actions .link-button"));
		expect(frames[1]).toMatchObject({ text: "go on", replyTo: 8 });
		expect(pending()).toHaveLength(1);
		expect(pending()[0]?.replyTo).toMatchObject({ author: "Guide" });
		for (const one of pending())
			store.dispatch({ type: "pending_dropped", id: one.id });
	} finally {
		setConnection(partial<AppConnection>({ send: () => true }));
	}
});

const answer = (replyTo: RoomReply) =>
	said({
		id: 30,
		kind: "owner",
		agent: undefined as never,
		author: "Ada",
		text: "that one",
		replyTo,
	});
const TO_FIRST = { id: 7, author: "Scout", text: "hello **bold**" };

test("a sent reply shows the card over its words, and pressing it shows and lights the message", async () => {
	await page.render(<Room messages={[said(), answer(TO_FIRST)]} />);
	await shown(".bubble > button.reply-card");
	expect(words(".bubble .reply-words")).toBe("hello bold");
	const target = q('li.message[data-mid="7"]');
	let scrolled = 0;
	if (target) target.scrollIntoView = () => void scrolled++;
	await page.click(q(".bubble > button.reply-card"));
	await page.act(async () => void (await settle(250)));
	expect(scrolled).toBeGreaterThan(0);
	expect(target?.hasAttribute("data-lit")).toBe(true);
	await page.act(async () => void (await settle(1700)));
	expect(target?.hasAttribute("data-lit")).toBe(false);
});

/** A log that shows one earlier message with each page it reads. */
function Paged({ messages }: { messages: RoomMessage[] }) {
	const [from, setFrom] = useState(messages.length - 1);
	const reader = {
		older: async () => {
			setFrom((at) => Math.max(0, at - 1));
			return from > 0;
		},
	};
	return (
		<ReaderContext.Provider value={useReader(reader)}>
			<Room messages={messages.slice(from)} />
		</ReaderContext.Provider>
	);
}

test("a message further back is read page by page until it is there", async () => {
	const older = [said(), said({ id: 12 }), said({ id: 20 })];
	await page.render(<Paged messages={[...older, answer(TO_FIRST)]} />);
	await shown(".bubble > button.reply-card");
	expect(q('li.message[data-mid="20"]')).toBeNull();
	await page.click(q(".bubble > button.reply-card"));
	expect(await shown('li.message[data-mid="7"][data-lit]')).not.toBeNull();
});

test("a page that is on its way already is waited for, however long it takes", async () => {
	const older = [said(), said({ id: 12 })];
	let arrive = () => {};
	function Slow() {
		const [from, setFrom] = useState(1);
		arrive = () => setFrom(0);
		const reader = useReader({ older: async () => from > 0 && "busy" });
		return (
			<ReaderContext.Provider value={reader}>
				<Room messages={[...older, answer(TO_FIRST)].slice(from)} />
			</ReaderContext.Provider>
		);
	}
	await page.render(<Slow />);
	await shown(".bubble > button.reply-card");
	await page.click(q(".bubble > button.reply-card"));
	// Longer than the tries a page that was read is given.
	await page.act(async () => void (await settle(2500)));
	await page.act(async () => arrive());
	expect(await shown('li.message[data-mid="7"][data-lit]')).not.toBeNull();
});

test("a message that cannot be reached is said to be, and one that is gone has nothing to press", async () => {
	await page.render(<Room messages={[said({ id: 12 }), answer(TO_FIRST)]} />);
	await shown(".bubble > button.reply-card");
	await page.click(q(".bubble > button.reply-card"));
	await page.act(async () => void (await settle(100)));
	expect(document.body.textContent).toContain(
		"That message is not in this conversation.",
	);
	await page.render(<Room messages={[answer({ id: 7, gone: true })]} />);
	await shown(".reply-card[data-gone]");
	expect(words(".bubble > .reply-card")).toBe(
		"This message is no longer available.",
	);
	expect(q(".bubble > button.reply-card")).toBeNull();
});
