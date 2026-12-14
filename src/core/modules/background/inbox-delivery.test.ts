import { expect, test } from "bun:test";
import { recordingLogger } from "../../testing/recording-logger.ts";
import { deliverToRoom } from "./inbox-delivery.ts";

test("a failed inbox post warns once and rejects without submitting a turn", async () => {
	const { logger, lines } = recordingLogger();
	const err = new Error("offline");
	let turns = 0;
	const receipt = deliverToRoom(
		{
			logger,
			post: async () => {
				throw err;
			},
			turn: async () => {
				turns++;
				return { status: "ran" };
			},
		},
		"app:guide",
		{ kind: "inbox", visible: "Request", text: "Read it" },
	);
	await expect(receipt).rejects.toBe(err);
	expect(turns).toBe(0);
	expect(lines).toEqual([
		{
			level: "warn",
			fields: { channel: "app:guide", err },
			message: "inbox message not posted",
		},
	]);
});
