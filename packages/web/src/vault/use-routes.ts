import { bad } from "../app/api-http.ts";
import { missing } from "../app/task-http.ts";
import { json } from "../http.ts";
import type { PocketAccess } from "../pocket/access.ts";
import { input, stampCursor, uuid } from "../pocket/input.ts";
import type { VaultDesk } from "./desk.ts";

export async function vaultUseRoutes(
	desk: VaultDesk,
	request: Request,
	parts: readonly string[],
	access: PocketAccess,
	login: () => PocketAccess,
) {
	if (!request.headers.has("x-task-principal")) throw missing();
	const { scope } = access;
	if (request.method === "GET" && !parts.length) {
		const params = new URL(request.url).searchParams;
		const note = params.get("note"),
			use = params.get("use"),
			cursor = params.get("cursor");
		if (note !== null)
			return json(
				await desk.uses.page(scope, {
					note: uuid(note),
					...(cursor !== null && { before: stampCursor(cursor) }),
				}),
			);
		if (cursor !== null) throw bad("A history cursor needs a note.");
		if (use !== null) return json({ use: await desk.one(scope, uuid(use)) });
		return json(await desk.live(scope));
	}
	if (request.method !== "POST" || !parts.length) throw missing();
	const id = uuid(parts[0]);
	if (parts.length === 2 && parts[1] === "stop") {
		await access.recheck();
		desk.stopConsent(scope, id);
		return json({ use: await desk.one(scope, id) });
	}
	if (parts.length !== 1) throw missing();
	const { decision, digest } = await input(request, "decision", "digest");
	if (
		(decision !== "work" && decision !== "once" && decision !== "decline") ||
		typeof digest !== "string"
	)
		throw bad("Invalid decision.");
	await access.recheck();
	const spent = await desk.press(scope, id, decision, digest, login);
	return json({ use: await desk.one(scope, id) }, spent ? 200 : 409);
}
