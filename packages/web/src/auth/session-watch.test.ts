import { expect, test } from "bun:test";
import { SQL } from "bun";
import { describeDb, testDatabaseUrl } from "pi-roundtable/testing";
import { WebSessions } from "./sessions.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describeDb("idle limit during a pending session recheck", () => {
	for (const { days, operation } of [
		{ days: 1, operation: "recheck" },
		{ days: 30, operation: "recheck" },
		{ days: 1, operation: "visit" },
		{ days: 30, operation: "visit" },
		{ days: 1, operation: "logout" },
	]) {
		test(`an older read cannot undo a visit under a ${days}-day policy: ${operation}`, async () => {
			const sql = new SQL(testDatabaseUrl);
			try {
				await WebSessions.migration.up(sql);
				let clock = Date.now();
				const now = () => clock;
				const original = new WebSessions(sql, { days: 30, now });
				const { token, session } = await original.create(
					{ provider: "idp", subject: "ada", name: "Ada" },
					"p-ada",
				);
				// Deliver the first real query result only after the visit commits.
				let pending = true;
				const delayed = new Proxy(sql, {
					apply(target, receiver, args) {
						const result = Reflect.apply(target, receiver, args);
						if (!pending) return result;
						pending = false;
						return result.then(async (rows: unknown) => {
							clock += HOUR;
							if (operation === "logout")
								expect(await sessions.end(token)).toBe(session.id);
							else expect((await sessions.touch(token))?.id).toBe(session.id);
							return rows;
						});
					},
				});
				const sessions = new WebSessions(delayed, { days, now });
				const watch = sessions.watch(session);
				try {
					if (operation === "recheck") {
						expect(await sessions.alive(session.id)).toBe(true);
					} else {
						clock += HOUR;
						const delayedVisit = await sessions.touch(token);
						if (operation === "logout") {
							expect(delayedVisit).toBeUndefined();
							expect(watch.veto()).toBe(true);
							return;
						}
						expect(delayedVisit?.lastSeenAt.getTime()).toBe(clock);
						expect(delayedVisit?.expiresAt.getTime()).toBe(clock + days * DAY);
					}
					clock += days * DAY - 1;
					expect(watch.veto()).toBe(false);
					expect(await sessions.alive(session.id)).toBe(true);
					clock++;
					expect(watch.veto()).toBe(true);
					expect(await sessions.alive(session.id)).toBe(false);
				} finally {
					watch.close();
					await original.end(token);
				}
			} finally {
				await sql.close();
			}
		});
	}
});
