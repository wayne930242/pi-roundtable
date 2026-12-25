import type { ConfigView } from "../../src/api-types.ts";

/** Whether he comes to Spaces only because someone shares one with him: he is no owner here. */
export const sharedOnly = ({ app, tier }: ConfigView): boolean =>
	app?.spaces === true && tier !== undefined && tier !== "owner";

/** Whether those are all of the app that he is served, beside the pages of his own account. */
export const sharedHome = (config: ConfigView): boolean =>
	sharedOnly(config) && !config.panes.includes("rooms");
