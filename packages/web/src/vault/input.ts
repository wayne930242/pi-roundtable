import { bad } from "../app/api-http.ts";
import { only, revision } from "../app/task-http.ts";
import { type Fields, fieldsOf, input } from "../pocket/input.ts";
import { checkContent } from "./checks.ts";
import { validDestination } from "./send.ts";
import type { VaultDestination } from "./types.ts";

export type VaultChange =
	| {
			kind: "create";
			fields: Fields;
			content: string;
			destination: VaultDestination;
	  }
	| {
			kind: "replace";
			contentVersion: number;
			content: string;
			destination: VaultDestination;
	  }
	| { kind: "permission"; contentVersion: number; write: boolean }
	| { kind: "open"; contentVersion: number }
	| { kind: "revoke" };

export async function vaultInput(
	request: Request,
	consoleHost: string,
): Promise<VaultChange> {
	if (request.method === "DELETE") return { kind: "revoke" };
	if (request.method === "POST") {
		const { contentVersion } = await input(request, "contentVersion");
		return { kind: "open", contentVersion: revision(contentVersion) };
	}
	const create = request.method === "PUT";
	const raw = await input(
		request,
		"content",
		"host",
		"place",
		"header",
		"write",
		...(create ? ["title", "color", "pinned"] : ["contentVersion"]),
	);
	const { content, write, host, place, header } = raw;
	if (typeof write !== "boolean") throw bad("Expected write to be a boolean.");
	if (!create && content === undefined) {
		only(raw, "contentVersion", "write");
		return {
			kind: "permission",
			contentVersion: revision(raw.contentVersion),
			write,
		};
	}
	if (typeof content !== "string") throw bad("Expected content.");
	checkContent(content);
	if (
		(host !== null && typeof host !== "string") ||
		(place !== "bearer" && place !== "header") ||
		(header !== null && typeof header !== "string")
	)
		throw bad("Invalid destination.");
	const destination: VaultDestination = { host, place, header, write };
	if (!validDestination(destination, consoleHost))
		throw bad("Invalid destination.");
	if (!create)
		return {
			kind: "replace",
			contentVersion: revision(raw.contentVersion),
			content,
			destination,
		};
	const fields = fieldsOf(raw);
	if (fields.title === undefined) throw bad("Expected title.");
	return { kind: "create", fields, content, destination };
}
