import type { SQL } from "bun";
import { missing } from "../app/task-http.ts";
import type { SpaceAccess } from "./access.ts";
import type { Definitions } from "./definitions.ts";
import { type FrameCode, frameDocument } from "./frame/document.ts";
import { partsOf } from "./parts.ts";
import { sharedView } from "./shared-view.ts";

/**
 * The document of a custom part, for whoever may see the Space. It is asked for by the hash of its
 * code, and is there only while the version he is shown names it: neither code of an earlier version,
 * nor that of a part which is its owner's alone, is anything he could ask for. It holds no data.
 */
export async function partFrame(
	sql: SQL,
	definitions: Definitions,
	access: SpaceAccess,
	{ id, hash }: { id: string; hash: string },
): Promise<Response> {
	const space = await access.see(sql, id);
	const live = await definitions.live(sql, space);
	const def = space.right === "owner" ? live.def : sharedView(live.def).def;
	if (!partsOf(def, "Custom").some(({ props }) => props.code === hash))
		throw missing();
	const [code]: FrameCode[] = await sql`SELECT html, css, js FROM web_space_code
		WHERE team_id = ${access.team} AND owner_id = ${space.owner} AND hash = ${hash}`;
	if (!code) throw missing();
	const { body, headers } = frameDocument(code);
	return new Response(body, { headers });
}
