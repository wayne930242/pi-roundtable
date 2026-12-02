import type { BackgroundTarget } from "../contract/channels.ts";
import { messages } from "../i18n/index.ts";

/**
 * The turns that bring a poll's results back to the conversation that posted it, run as the
 * person who started the poll. The polls plugin contributes it; nothing may be scheduled or
 * delegated for it. A claim answers it in its `background` beside its own target: the agent
 * server's does, and a host's own claim adds it the same way. Its label is read when a list is
 * shown, in the host's locale.
 */
export const POLL_TARGET: BackgroundTarget = {
	name: "poll",
	label: () => messages().scheduleModePoll,
};
