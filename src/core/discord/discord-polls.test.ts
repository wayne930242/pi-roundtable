import { expect, test } from "bun:test";
import { Client, GatewayIntentBits } from "discord.js";
import type { PollResults } from "../contract/polls.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { DiscordEmulator } from "../testing/discord-api-emulator.ts";
import { BOT_TOKEN } from "../testing/discord-api-emulator-state.ts";
import { describePollsContract } from "../testing/surface-contract-polls.ts";
import {
	DISCORD_POLL_LIMITS,
	discordPollHours,
	discordPolls,
} from "./discord-polls.ts";

const GUILD = "900000000000000001";
const OWNER = "900000000000000003";
const CHANNEL_ID = "900000000000000010";
const CHANNEL: ChannelKey = `discord:${CHANNEL_ID}`;

/** A server channel in the emulated Discord, and Discord's polls over a client that talks to it. */
async function world() {
	const emulator = new DiscordEmulator();
	emulator.token = BOT_TOKEN;
	emulator.start();
	emulator.addGuild(GUILD, OWNER);
	emulator.addChannel(CHANNEL_ID, GUILD, { name: "lunch" });
	const client = new Client({ intents: [GatewayIntentBits.Guilds] });
	(client.rest.options as { api: string }).api = emulator.api;
	client.rest.setToken(BOT_TOKEN);
	// A failed request is the test's to see, not to retry.
	(client.rest.options as { retries: number }).retries = 0;
	// A guild channel is built only once its guild is known.
	await client.guilds.fetch(GUILD);
	const polls = discordPolls(() => client, { finalizeWaitMs: 1 });
	return {
		emulator,
		polls,
		/** The poll message as the emulated Discord holds it. */
		message: (id: string) =>
			emulator.state.channels
				.get(CHANNEL_ID)
				?.messages.find((message) => message.id === id),
		close: async () => {
			client.removeAllListeners();
			await client.destroy();
			emulator.stop();
		},
	};
}

describePollsContract(
	"Discord's polls, against the emulated Discord",
	async () => {
		const w = await world();
		return {
			polls: w.polls,
			channel: CHANNEL,
			vote: async (pollId, index, voter) =>
				w.emulator.vote(CHANNEL_ID, pollId, index + 1, {
					id: voter.id,
					username: voter.name.toLowerCase(),
					global_name: voter.name,
				}),
			remove: async (pollId) => {
				const channel = w.emulator.state.channels.get(CHANNEL_ID);
				if (channel)
					channel.messages = channel.messages.filter((m) => m.id !== pollId);
			},
			close: w.close,
		};
	},
);

test("a poll stays open on Discord for the whole hours that reach its deadline, from 1 to 768", () => {
	const now = new Date("2026-12-02T02:00:00Z");
	const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
	expect(discordPollHours(at(1), now)).toBe(1);
	expect(discordPollHours(at(60), now)).toBe(1);
	expect(discordPollHours(at(61), now)).toBe(2);
	expect(discordPollHours(at(7 * 24 * 60), now)).toBe(168);
	expect(discordPollHours(at(40 * 24 * 60), now)).toBe(768);
	expect(DISCORD_POLL_LIMITS).toEqual({
		answers: 10,
		questionChars: 300,
		answerChars: 55,
		maxDurationMs: 768 * 3_600_000,
	});
});

test("the posted poll asks Discord for those hours, and ending it twice ends it once", async () => {
	const w = await world();
	try {
		const { pollId } = await w.polls.post(CHANNEL, {
			question: "Lunch?",
			answers: ["Yes", "No"],
			multi: true,
			closesAt: new Date(Date.now() + 90 * 60_000),
		});
		const poll = w.message(pollId)?.poll;
		expect(poll?.multi).toBe(true);
		const hours = ((poll?.expiry ?? 0) - Date.now()) / 3_600_000;
		expect(hours).toBeGreaterThan(1.9);
		expect(hours).toBeLessThanOrEqual(2);
		await w.polls.end(CHANNEL, pollId);
		await w.polls.end(CHANNEL, pollId);
		expect(w.message(pollId)?.poll?.finalized).toBe(true);
		const expires = w.emulator.log.filter((request) =>
			request.path.endsWith("/expire"),
		);
		expect(expires).toHaveLength(2);
	} finally {
		await w.close();
	}
});

test("voters past the 100 Discord lists are counted, and the answer says its list is cut", async () => {
	const w = await world();
	try {
		const { pollId } = await w.polls.post(CHANNEL, {
			question: "Lunch?",
			answers: ["Yes", "No"],
			multi: false,
			closesAt: new Date(Date.now() + 60 * 60_000),
		});
		for (let n = 1; n <= 101; n += 1)
			w.emulator.vote(CHANNEL_ID, pollId, 1, {
				id: `${100000000000000000n + BigInt(n)}`,
				username: `voter${n}`,
			});
		await w.polls.end(CHANNEL, pollId);
		const results = (await w.polls.results(CHANNEL, pollId)) as PollResults;
		expect(results.answers[0]).toMatchObject({
			text: "Yes",
			votes: 101,
			votersCut: true,
		});
		expect(results.answers[0]?.voters).toHaveLength(100);
		expect(results.answers[0]?.voters[0]).toEqual({
			id: "100000000000000001",
			name: "voter1",
		});
		expect(results.answers[1]).toEqual({
			text: "No",
			votes: 0,
			voters: [],
			votersCut: false,
		});
		expect(results.totalVoters).toBe(101);
	} finally {
		await w.close();
	}
});

test("a channel where the bot lacks Send Polls refuses the post with a plain message", async () => {
	const w = await world();
	try {
		w.emulator.refusePolls(CHANNEL_ID);
		await expect(
			w.polls.post(CHANNEL, {
				question: "Lunch?",
				answers: ["Yes", "No"],
				multi: false,
				closesAt: new Date(Date.now() + 60 * 60_000),
			}),
		).rejects.toThrow(
			"the bot may not post polls in this channel: it needs the Send Polls permission there",
		);
	} finally {
		await w.close();
	}
});

test("a poll in a deleted channel reads gone, and ending it does not fail", async () => {
	const w = await world();
	try {
		const { pollId } = await w.polls.post(CHANNEL, {
			question: "Lunch?",
			answers: ["Yes", "No"],
			multi: false,
			closesAt: new Date(Date.now() + 60 * 60_000),
		});
		w.emulator.state.channels.delete(CHANNEL_ID);
		await w.polls.end(CHANNEL, pollId);
		expect(await w.polls.results(CHANNEL, pollId)).toBe("gone");
	} finally {
		await w.close();
	}
});
