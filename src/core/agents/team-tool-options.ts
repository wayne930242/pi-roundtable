import { helpersOf } from "../config/helpers.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { AgentToolOptions } from "./agent-tools.ts";
import { helperKinds, kindNamed } from "./helper-kinds.ts";
import type { TeamContext } from "./team-options.ts";
import { TeamRooms } from "./team-rooms.ts";

/** A session's tool set is stable, but the speaker who can read a result changes per turn. */
export function teamToolOptions(
	ctx: TeamContext,
	scope: AgentTurnScope,
): AgentToolOptions {
	const { options, turns } = ctx;
	const stored = options.places.stored();
	return {
		skills: options.skills !== undefined,
		helpers: helpersOf(options.helpers) !== false,
		builtIns: helperKinds(options).map((kind) => kind.name),
		sealHelper: ({ preset }) =>
			typeof preset === "string" && kindNamed(ctx, preset)?.private
				? { sealed: true, privateTo: turns.speakerOf(scope)?.principalId }
				: undefined,
		arguments: {
			agent: Object.assign({}, ...stored.map((p) => p.createArguments?.agent)),
			group: Object.assign({}, ...stored.map((p) => p.createArguments?.group)),
		},
		rooms: new TeamRooms(options.store, () => options.rooms?.()),
	};
}
