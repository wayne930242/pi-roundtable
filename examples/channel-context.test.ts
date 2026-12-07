import { expect, test } from "bun:test";
import type {
	ChatSurface,
	InboundMessage,
	RuntimeDeps,
	TurnRequest,
} from "pi-roundtable";
import type { ChannelContext } from "pi-roundtable/discord";
import { fakeDiscord, testPlugin } from "pi-roundtable/testing";
import { tavern } from "./channel-context.ts";
import { EchoRuntime } from "./echo-runtime.ts";

// The tavern's messages here carry no files, so nothing is saved under it.
const dataDir = "/nonexistent/tavern-data";

const PICTURE = { data: "iVBORw0KGgo=", mimeType: "image/png" };

const AROUND: ChannelContext = {
	messages: [
		{
			id: "40",
			authorId: "7",
			authorName: "Kai",
			bot: false,
			owner: false,
			text: "I open the cellar door",
			at: new Date(0),
		},
	],
	text: '## Channel messages since your last answer\n<channel-context>\n<message from="Kai" id="7" role="member">I open the cellar door</message>\n</channel-context>',
};

/** A server message from the owner in the tavern's channel. */
function addressed(extra: Partial<InboundMessage> = {}): InboundMessage {
	return {
		channel: "discord:500",
		messageId: "50",
		authorId: "owner",
		authorName: "Ada",
		authorIsBot: false,
		isDirect: false,
		space: "9",
		mentionsBot: true,
		repliesToBot: false,
		text: "What do we find?",
		attachments: [],
		...extra,
	};
}

async function serving(around: ChannelContext = AROUND) {
	const asked: { message: InboundMessage; keep?: number }[] = [];
	const replies: string[] = [];
	const requests: TurnRequest[] = [];
	// The Discord surface as far as the turn's reply goes: `context.turns` posts through it.
	const surface: ChatSurface = {
		surface: "discord",
		start: async () => undefined,
		sendReply: async (_channel, reply) => {
			replies.push(reply.chunks.join(""));
		},
	};
	// The echo runtime, recording each turn it is asked to run.
	const runtime = (deps: RuntimeDeps) => {
		const echo = new EchoRuntime(deps);
		const runTurn = echo.runTurn.bind(echo);
		echo.runTurn = (request) => {
			requests.push(request);
			return runTurn(request);
		};
		return echo;
	};
	const harness = await testPlugin(tavern(["500"], dataDir), {
		surfaces: [surface],
		providers: { runtime },
		services: [
			fakeDiscord({
				channelContext: async (message, options) => {
					asked.push({
						message,
						...(options?.keep ? { keep: options.keep } : {}),
					});
					return around;
				},
			}).service,
		],
	});
	return { asked, replies, requests, harness };
}

test("an addressed message's turn carries the channel context after its text", async () => {
	const { asked, replies, harness } = await serving();
	await harness.conversations.handle(addressed());
	expect(asked).toEqual([
		{ message: expect.objectContaining({ messageId: "50" }), keep: 20 },
	]);
	expect(replies).toEqual([
		`[You keep the tavern's table. Answer the person who addressed you.] What do we find?\n\n${AROUND.text}`,
	]);
	await harness.stop();
});

test("a message that does not address the assistant gets no turn and reads nothing", async () => {
	const { asked, replies, harness } = await serving();
	await harness.conversations.handle(addressed({ mentionsBot: false }));
	expect(asked).toEqual([]);
	expect(replies).toEqual([]);
	await harness.stop();
});

test("the context's pictures come with the turn, and its text says so", async () => {
	const { requests, harness } = await serving({ ...AROUND, images: [PICTURE] });
	await harness.conversations.handle(addressed());
	expect(requests[0]?.attachments?.images).toEqual([PICTURE]);
	expect(requests[0]?.text).toContain(
		"Pictures posted in the channel messages above are shown to you",
	);
	await harness.stop();
});
