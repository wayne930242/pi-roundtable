import { expect, test } from "bun:test";
import { whenOf } from "./clock.ts";

const now = new Date("2026-12-31T20:00:00Z");

test("a time of this year is told without its year, and any other with it", () => {
	expect(whenOf("2026-01-31T07:20:00Z", "UTC", now)).toBe("1/31 07:20");
	expect(whenOf("2026-01-31", "UTC", now)).toBe("1/31");
	expect(whenOf("2025-12-31T07:20:00Z", "UTC", now)).toBe("2025/12/31 07:20");
	expect(whenOf("2025-12-31", "UTC", now)).toBe("2025/12/31");
	expect(whenOf("2027-01-01", "UTC", now)).toBe("2027/1/1");
});

test("which year it is now is the zone's to say", () => {
	expect(whenOf("2026-12-31T07:20:00Z", "Asia/Taipei", now)).toBe(
		"2026/12/31 15:20",
	);
	expect(whenOf("2026-12-31T19:00:00Z", "Asia/Taipei", now)).toBe("1/1 03:00");
	expect(whenOf("2027-01-01", "Asia/Taipei", now)).toBe("1/1");
});
