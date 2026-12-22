import { expect } from "bun:test";
import type { PocketNote } from "../api-types.ts";
import { until } from "./app-fixture.ts";
import { ofType } from "./e-host.ts";
import type { FakeModel } from "./fake-completions.ts";
import type { pocketHost } from "./pocket-host.ts";

type App = Awaited<ReturnType<typeof pocketHost>>;

/** A model's answer that proposes `suggestions`. */
export const says = (...suggestions: object[]) =>
	JSON.stringify({ suggestions });
export const fix = (at: number, after: string, reason = "clearer") => ({
	at,
	after,
	reason,
});

/** An open page and one note of its own, with what a page does to it. */
export async function openDesk(app: App, body: string, title = "Draft") {
	const id = crypto.randomUUID();
	await app.put(id, { title, body });
	const client = await app.ready();
	const { page } = client.frames.find(ofType("ready")) as { page?: string };
	const send = (method: string, path: string, input?: object) =>
		app.request(`/${id}${path}`, method, input);
	const get = () => app.put(id);
	return {
		id,
		client,
		page,
		send,
		get,
		look: async (open = true, from = page) =>
			app.post(`${id}/look`, {
				version: (await get()).version,
				open,
				page: from,
			}),
		invite: (agent = "scout") => send("PUT", "/knight", { agent }),
		edit: async (fields: object) => {
			const { version } = await get();
			const response = await send("PATCH", "", { version, ...fields });
			expect(response.status).toBe(200);
			return (await response.json()) as PocketNote;
		},
		/** Waits until the note reads as `check` wants. */
		sees: (check: (note: PocketNote) => boolean) =>
			until(async () => {
				const note = await get();
				return check(note) ? note : undefined;
			}),
		async close() {
			client.close();
			await until(async () => (client.closed ? true : undefined));
		},
	};
}
export type Desk = Awaited<ReturnType<typeof openDesk>>;

/** A desk whose invited knight is reading now. */
export async function readingDesk(
	app: App,
	model: FakeModel,
	body: string,
	title?: string,
) {
	const it = await openDesk(app, body, title);
	expect((await it.invite()).status).toBe(200);
	await it.look();
	return { ...it, call: await model.next() };
}
