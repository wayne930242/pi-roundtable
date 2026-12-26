import type { IntercomCard } from "../domain/conversation.ts";
import type { Speaker } from "../identity/speakers.ts";

/** A built-in entry of helper_preset_list. The plugin does the work without creating an agent. */
export interface HelperKind {
	/** Seal the report like a private tool result and post only status on room cards. */
	private?: boolean;
	/** Reserved on this host: 1 to 32 lowercase letters, digits or dashes. */
	name: string;
	displayName: string;
	/** One line for the list of presets. */
	about: string;
	/** What to give as task and on, and what comes back. */
	guide: string;
	admits(turn: Pick<HelperJob, "speaker" | "provenance" | "via">): boolean;
	/** Throw ToolRefusal before beginning, or attach to the same work on every call with this id. */
	start(job: HelperJob): Promise<HelperRun>;
}

export interface HelperJob {
	/** A UUID kept across restarts. */
	id: string;
	knight: { name: string; displayName: string };
	/** The speaker of the chain, never a tool argument. */
	speaker: Speaker;
	via: "room" | "task";
	provenance?: "handoff";
	task: string;
	on?: string;
}

export interface HelperRun {
	/** Resolves once, even on failure or cancellation. */
	report: Promise<{
		ok: boolean;
		text: string;
		/** On the card only when the owner who asked is its sole reader. Use stopped only for that owner's own stop. */
		outcome?: IntercomCard["outcome"];
	}>;
	/** The knight, its archive or its task ended the job. Host shutdown alone does not call this. */
	stop(): Promise<void>;
}
