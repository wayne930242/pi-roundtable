import { expect, test } from "bun:test";
import type { SpaceData, SpacesView } from "../src/api-types.ts";
import { samples } from "./fixture-guests.ts";

test("a guest sees the same localized sleep duration on the cover, page and chart", async () => {
	const guest = samples(63);
	const read = async (path: string) => {
		const response = await guest.answer(path, new URLSearchParams());
		if (!response?.ok) throw new Error(`No answer for ${path}`);
		return response.json();
	};
	const { spaces } = (await read("api/spaces")) as SpacesView;
	const [health] = spaces;
	const { answers } = (await read(
		`api/spaces/${health?.id}/data`,
	)) as SpaceData;
	const duration = "7 \u5c0f\u6642 24 \u5206";
	expect([
		health?.cover?.lead?.text,
		answers.sleep_last?.text,
		answers.sleep_7?.rows.at(-1)?.text,
	]).toEqual([duration, duration, duration]);
	expect(health?.cover?.bars).toEqual(
		answers.sleep_7?.rows.map((row) => row.value),
	);
});
