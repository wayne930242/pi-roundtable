import { expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { fakeDiscordPoster } from "../../testing/fake-poster.ts";
import { cardBody } from "./poster-checks.ts";
import { restSubject } from "./poster-contract-rest.ts";
import { expectFailure, freshId } from "./poster-contract-support.ts";

const url = "https://example.test/work?id=5#step";
const card = {
	title: "Progress",
	sections: [],
	links: [{ label: "Open", url }],
};
const delivery = { silent: true, nonce: "work_5" };

test("only an opted-in POST sends silent flags and an enforced nonce, never PATCH", async () => {
	const { poster, emulator, world, close } = restSubject();
	try {
		const dm = freshId();
		world.directChannel(dm);
		await poster.sayCard(dm, card);
		const { messageId } = await poster.sayCard(dm, card, delivery);
		await poster.editCard(dm, messageId, card);
		const writes = emulator.bodies.filter(
			(_, index) => emulator.log[index]?.method !== "GET",
		);
		expect(writes).toEqual([
			cardBody(card),
			{
				...cardBody(card),
				flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications,
				nonce: delivery.nonce,
				enforce_nonce: true,
			},
			cardBody(card),
		]);
	} finally {
		close();
	}
});

test("DM recovery ignores wrong authors, webhooks, channels and lookalike components; only the last 100 count", async () => {
	const { poster, emulator, world, close } = restSubject();
	try {
		const dm = freshId();
		world.directChannel(dm);
		const sent = await poster.sayCard(dm, card, delivery);
		const messages = emulator.state.channels.get(dm)?.messages;
		const first = messages?.[0];
		if (!messages || !first) throw new Error("missing test message");
		for (const mismatch of [
			{ authorId: freshId() },
			{ webhookId: freshId() },
			{ channelId: freshId() },
			{ type: 6 },
			{ flags: 0 },
			{
				components: [
					{
						type: 17,
						components: [{ type: 1, components: [{ type: 2, style: 1, url }] }],
					},
				],
			},
		]) {
			messages[0] = { ...first, ...mismatch };
			expect(await poster.findDirectCard(dm, url)).toBeUndefined();
		}
		messages[0] = first;
		const unrelated = () => ({ ...first, id: freshId(), authorId: freshId() });
		messages.push(...Array.from({ length: 99 }, unrelated));
		expect(await poster.findDirectCard(dm, url)).toStrictEqual(sent);
		messages.push(unrelated());
		expect(await poster.findDirectCard(dm, url)).toBeUndefined();
		expect(emulator.log.filter(({ method }) => method !== "GET")).toHaveLength(
			1,
		);
		emulator.hideChannel(dm);
		await expectFailure(poster.findDirectCard(dm, url), "forbidden");
	} finally {
		close();
	}
});

test("the fake can recover the id after the nonce expires without creating another message", async () => {
	let now = 0;
	const fake = fakeDiscordPoster({ now: () => now });
	const dm = freshId();
	fake.directChannels.add(dm);
	const sent = await fake.sayCard(dm, card, delivery);
	now += 60 * 60_000;
	expect(await fake.findDirectCard(dm, url)).toStrictEqual(sent);
	expect(fake.messagesIn(dm)).toHaveLength(1);
	// A blind retry this late is a new send.
	expect(await fake.sayCard(dm, card, delivery)).not.toEqual(sent);
});
