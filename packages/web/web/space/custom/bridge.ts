import { hostPart } from "../../../src/space/frame/host.ts";
import { tryFrames } from "../../../src/space/frame/trial.ts";
import { Loads } from "./loads.ts";
import { Trial } from "./trial.ts";

const session = (): Storage | undefined => {
	try {
		return sessionStorage;
	} catch {
		// Storage can be off: a freeze is then not known of on the next page.
		return undefined;
	}
};

/** What the parts of a page share: the way to a frame, the answer of its test, and what is loading. */
export const bridge = {
	hostPart,
	trial: new Trial(tryFrames),
	loads: new Loads(session()),
};
