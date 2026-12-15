import { expect } from "bun:test";
import type { DiscordCard } from "./poster.ts";
import {
	expectFailure,
	freshId,
	type Scenario,
} from "./poster-contract-support.ts";

const LINK = "https://example.test/t/1";
const CARD: DiscordCard = {
	accent: 0x336699,
	title: "Ticket",
	sections: ["first", "second"],
	footer: "quiet",
	buttons: [{ customId: "go:1", label: "Go", style: "primary" }],
	links: [{ label: "Open", url: LINK }],
};

/** The scenarios of cards with pictures and of cards a webhook posts. */
export const cardScenarios: Scenario[] = [
	{
		name: "15. a webhook posts and edits a card with a thumbnail and an image; its name and the other webhooks' limits hold",
		async run({ poster, world }) {
			const ch = freshId();
			world.channel(ch);
			const card: DiscordCard = {
				...CARD,
				thumbnail: { url: "https://img.example.test/t.png", description: "t" },
				image: { url: "https://img.example.test/p.png" },
			};
			const posted = await poster.postCard(ch, {
				webhook: "relay",
				username: "Ann",
				avatarUrl: "https://img.example.test/a.png",
				card,
			});
			const ids = await poster.webhookIds(ch, ["relay"]);
			const read = await poster.message(ch, posted.messageId);
			expect(world.isCard(ch, posted.messageId)).toBe(true);
			expect(read.webhookId).toBe(ids.relay?.[0]);
			await poster.editWebhookCard(
				ch,
				posted.messageId,
				{ ...card, title: "2" },
				["other", "relay"],
			);
			expect(world.isCard(ch, posted.messageId)).toBe(true);
			await expectFailure(
				poster.editWebhookCard(ch, posted.messageId, card, ["other"]),
				"message_gone",
			);
			const plain = await poster.post(ch, {
				webhook: "relay",
				username: "Ann",
				content: "plain",
			});
			await expectFailure(
				poster.editWebhookCard(ch, plain.messageId, card, ["relay"]),
				"rejected",
			);
			await expectFailure(
				poster.postCard(ch, {
					webhook: "relay",
					username: "Ann",
					card: { ...card, image: { url: "http://img.example.test/p.png" } },
				}),
				"invalid",
			);
			await poster.remove(ch, posted.messageId, ["relay"]);
		},
	},
	{
		name: "25. silent delivery and nonce enforcement are independent, create-only options",
		async run({ poster, world }) {
			const ch = freshId();
			world.channel(ch);
			const one = await poster.sayCard(ch, CARD);
			const two = await poster.sayCard(ch, CARD, { silent: false });
			expect(two).not.toEqual(one);
			expect(world.silent(ch, one.messageId)).toBe(false);
			expect(world.silent(ch, two.messageId)).toBe(false);
			const quiet = await poster.sayCard(
				ch,
				{ ...CARD, preview: "ticket" },
				{ silent: true },
			);
			expect(world.silent(ch, quiet.messageId)).toBe(true);
			expect(world.legacyCard(ch, quiet.messageId)?.content).toBe("ticket");
			const once = { nonce: "a" };
			const ordinary = await poster.sayCard(ch, CARD, once);
			expect(world.silent(ch, ordinary.messageId)).toBe(false);
			expect(await poster.sayCard(ch, CARD, once)).toEqual(ordinary);
		},
	},
	{
		name: "26. retrying a quiet post returns its id without overwriting a later edit or crossing channels",
		async run({ poster, world }) {
			const ch = freshId();
			const other = freshId();
			world.channel(ch);
			world.channel(other);
			const options = { silent: true, nonce: `A_1-${"x".repeat(21)}` };
			const first = await poster.sayCard(ch, CARD, options);
			await poster.editCard(ch, first.messageId, { ...CARD, title: "Done" });
			expect(await poster.sayCard(ch, CARD, options)).toEqual(first);
			expect(world.isCard(ch, first.messageId)).toBe(true);
			expect(world.silent(ch, first.messageId)).toBe(true);
			expect(world.cardHeading(ch, first.messageId)).toBe("### Done");
			expect(world.mentionsOf(ch, first.messageId)).toEqual({
				parse: [],
				users: [],
			});
			expect(await poster.recentMessages(ch, 5)).toHaveLength(1);
			await expectFailure(poster.sayCard(other, CARD, options), "rejected");
			expect(await poster.recentMessages(other, 5)).toHaveLength(0);
		},
	},
	{
		name: "27. invalid nonces, silent flags and lookup inputs never reach Discord",
		async run({ poster, world }) {
			const ch = freshId();
			world.channel(ch);
			for (const nonce of [
				"",
				"abc ",
				"bad\n",
				"a/b",
				"x".repeat(26),
				123 as unknown as string,
			]) {
				await expectFailure(poster.sayCard(ch, CARD, { nonce }), "invalid");
			}
			await expectFailure(
				poster.sayCard(ch, CARD, { silent: "false" as unknown as boolean }),
				"invalid",
			);
			await expectFailure(poster.findDirectCard("../bad", LINK), "invalid");
			for (const url of [
				"http://example.test",
				"https://",
				`${LINK} `,
				`${LINK}${"a".repeat(512)}`,
			])
				await expectFailure(poster.findDirectCard(ch, url), "invalid");
			expect(world.requests()).toBe(0);
		},
	},
	{
		name: "28. recover only one exact link button on the bot's V2 card in the given DM",
		async run({ poster, world }) {
			const dm = freshId();
			const other = freshId();
			const guild = freshId();
			world.directChannel(dm);
			world.directChannel(other);
			world.channel(guild);
			await poster.sayCard(guild, CARD);
			await expectFailure(poster.findDirectCard(guild, LINK), "rejected");
			await poster.sayCard(other, CARD);
			await poster.sayCard(dm, { ...CARD, preview: "legacy" });
			await poster.sayCard(dm, {
				...CARD,
				titleUrl: LINK,
				sections: [LINK],
				links: [{ label: "Open", url: `${LINK}0` }],
			});
			expect(await poster.findDirectCard(dm, LINK)).toBeUndefined();
			const first = await poster.sayCard(dm, CARD, {
				silent: true,
				nonce: "once",
			});
			await poster.say(dm, { content: `private ${LINK}` });
			expect(await poster.findDirectCard(dm, LINK)).toStrictEqual(first);
			await poster.sayCard(dm, CARD);
			const error = await expectFailure(
				poster.findDirectCard(dm, LINK),
				"rejected",
			);
			expect(error.message).not.toContain(LINK);
			expect(error.message).not.toContain("private");
			await poster.editCard(dm, first.messageId, { ...CARD, links: [] });
			expect(await poster.findDirectCard(dm, LINK)).not.toEqual(first);
		},
	},
	{
		name: "29. changing a caller's link after posting or editing does not edit the DM",
		async run({ poster, world }) {
			const dm = freshId();
			world.directChannel(dm);
			const link = { label: "Open", url: LINK };
			const card = { ...CARD, links: [link] };
			const post = await poster.sayCard(dm, card);
			link.url = `${LINK}/new`;
			const original = await poster.findDirectCard(dm, LINK);
			await poster.editCard(dm, post.messageId, card);
			link.url = LINK;
			const edited = await poster.findDirectCard(dm, `${LINK}/new`);
			expect([original, edited]).toEqual([post, post]);
			expect(await poster.findDirectCard(dm, LINK)).toBeUndefined();
		},
	},
	...[false, true].map(
		(lock): Scenario => ({
			name: `30. replaying a nonce leaves the thread archived (locked: ${lock})`,
			async run({ poster, world }) {
				const ch = freshId();
				world.channel(ch);
				const root = await poster.say(ch, { content: "root" });
				const thread = await poster.startThread(ch, root.messageId, "talk");
				const options = { nonce: freshId() };
				const post = await poster.sayCard(thread, CARD, options);
				world.personArchives(thread, freshId(), { lock });
				expect(await poster.sayCard(thread, CARD, options)).toEqual(post);
				expect(await poster.threadState(thread)).toMatchObject({
					archived: true,
					locked: lock,
				});
				if (lock)
					await expectFailure(poster.sayCard(thread, CARD), "forbidden");
				else {
					await poster.sayCard(thread, CARD);
					expect((await poster.threadState(thread)).archived).toBe(false);
				}
			},
		}),
	),
];
