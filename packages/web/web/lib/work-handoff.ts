import { createContext, useContext } from "react";
import type {
	TaskCreateInput,
	TaskDetailView,
	TaskRuleView,
	TaskStatusCardView,
	TaskSummaryView,
	TaskUpdateInput,
	TaskWorkInput,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { MadeBefore } from "./made-before.ts";
import { translate as t } from "./messages.ts";
import { taskPath } from "./task-board-model.ts";
import type { TaskGrant } from "./task-board-reads.ts";
import type { useTaskWrites } from "./task-board-writes.ts";
import type { taskMemory } from "./work-return.ts";

export interface HandoffFields {
	sourced?: boolean;
	version?: number;
	title: string;
	document: string;
	assignee: string | null;
	references: { id: string; name: string }[];
	delivery: string;
	selection?: TaskWorkInput["selection"];
	alternative?: string | undefined;
	blank?: string | undefined;
	/** The passage it was to take along is in the conversation no more. */
	gone?: true;
	/** The request that makes its task: sent again after a lost answer it is the same one. */
	requestId?: string;
}
/** The draft once its passage is gone. Every word that was typed stays, in both of its documents where there are two. */
export function withoutPassage({
	selection,
	alternative,
	blank,
	...held
}: HandoffFields): HandoffFields {
	const over = alternative ?? held.document;
	if (over !== selection?.text)
		return { ...held, gone: true, alternative, blank };
	// The passage as it was taken is nobody's own words.
	const document = alternative === undefined ? (blank ?? "") : held.document;
	return { ...held, gone: true, document };
}
export interface DocumentWrite {
	original?: TaskSummaryView;
	branch?: { key: string; forget?(): void };
	work: TaskWorkInput;
	title: string;
	description: string;
	assignee: string | null;
	start: boolean;
	/** Of a task still to be made. */
	request?: {
		id: string;
		/** It was sent before, and its answer did not come. */
		again: boolean;
		/** Its task was made of other words: what is written now needs another request. */
		taken(): void;
	};
}
export const HandoffContext = createContext<
	| {
			rules: TaskRuleView[];
			directory?: TaskRuleView[];
			writes: ReturnType<typeof useTaskWrites>;
			phone: boolean;
			todos?: boolean;
			/** The coordinator looks over what is made here before any knight starts. */
			checks?: boolean;
			cards?: readonly TaskStatusCardView[];
	  }
	| undefined
>(undefined);
export const useHandoff = () => useContext(HandoffContext);

export function handoffHint(reassign: boolean, standing?: boolean) {
	if (reassign)
		return t("Choose another knight and save the draft before starting.");
	return standing
		? t(
				"Saving does not notify the knight. If the document or knight has changed, you must confirm both before work starts.",
			)
		: t(
				"Saving does not notify the knight. Start sends this document and begins work.",
			);
}

/** The owner sees the exact text being saved. Extra fields are ordinary text, not file capabilities. */
export function documentOf(fields: HandoffFields) {
	const { delivery, document } = fields;
	const references = fields.references
		.map((item) => item.name)
		.filter((name) => name.trim());
	return [
		document,
		references.length ? `${t("References")}\n${references.join("\n")}` : "",
		delivery ? `${t("Deliverable")}\n${delivery}` : "",
	]
		.filter(Boolean)
		.join("\n\n");
}

/** Rehydrate the optional sections only if the visible text round-trips exactly.
 * Unrecognized formats (including another locale) stay one editable document. */
export function documentFields(text: string) {
	const original = { document: text, references: [], delivery: "" };
	let document = text;
	const take = (heading: string) => {
		const marker = `\n\n${heading}\n`;
		const index = document.lastIndexOf(marker);
		if (index < 0) return "";
		const content = document.slice(index + marker.length);
		document = document.slice(0, index);
		return content;
	};
	const delivery = take(t("Deliverable"));
	const names = take(t("References"));
	if (
		(!names && !delivery) ||
		names.includes("\r") ||
		names.split("\n", 51).length > 50
	)
		return original;
	const references = names
		? names.split("\n").map((name, i) => ({ id: `saved-${i}`, name }))
		: [];
	const parsed = { document, references, delivery };
	return documentOf({ ...parsed, title: "", assignee: null }) === text
		? parsed
		: original;
}

/** Puts the request that makes a new task with its draft, where it stays until the host has answered it. */
export function requested(
	{ handoffs, changed }: ReturnType<typeof taskMemory>,
	key: string,
	{ requestId: before, ...fields }: HandoffFields,
) {
	const id = before ?? crypto.randomUUID();
	const held: HandoffFields = { ...fields, requestId: id };
	const put = (next: HandoffFields) => {
		handoffs.set(key, next);
		changed.emit();
	};
	put(held);
	const request: DocumentWrite["request"] = {
		id,
		again: before !== undefined,
		taken: () => handoffs.get(key) === held && put(fields),
	};
	return { held, request };
}

function check(ok: boolean) {
	if (!ok) throw new ApiFailure(t("Check the task before trying again."));
}

/** Every step continues only from its own receipt. A partial save or stale form
 * must not pick up a new revision (or its recipient) from a background read. What
 * the person pressed is saved to its end while they may still write it, also after
 * they went to another page. */
export async function persistDocument(
	grant: TaskGrant,
	input: DocumentWrite,
	allowed: () => boolean,
) {
	const { original, work, title, description, assignee } = input;
	check(allowed() && (!input.start || (!!assignee && !!description.trim())));
	let saved: TaskSummaryView;
	if (!original) {
		saved = await grant.access<TaskDetailView>("tasks", undefined, {
			...(input.request && { requestId: input.request.id }),
			title,
			description,
			assignee,
			work,
		} satisfies TaskCreateInput);
		if (
			input.request?.again &&
			saved.id &&
			(saved.version !== 1 ||
				saved.sessions.length ||
				saved.title !== title ||
				saved.description !== description ||
				saved.assignee !== assignee)
		) {
			input.request.taken();
			throw new MadeBefore(saved);
		}
		check(!!saved.id && saved.version === 1 && saved.assignmentVersion === 1);
	} else {
		check(
			!!original.work && !original.work.initial && original.status === "open",
		);
		saved = original;
		async function update(change: TaskUpdateInput["change"]) {
			check(allowed());
			const next = await grant.access<TaskDetailView>(
				taskPath(saved.id),
				undefined,
				{ version: saved.version, change } satisfies TaskUpdateInput,
			);
			check(
				next.id === saved.id &&
					next.version === saved.version + 1 &&
					next.assignmentVersion ===
						(change.kind === "assign" ? next.version : saved.assignmentVersion),
			);
			return next;
		}
		if (saved.title !== title || saved.description !== description) {
			saved = await update({ kind: "edit", title, description });
			check(
				saved.assignee === original.assignee &&
					saved.title === title &&
					saved.description === description &&
					!!saved.work &&
					!saved.work.initial,
			);
		}
		if (saved.assignee !== assignee)
			saved = await update({ kind: "assign", agent: assignee });
	}
	check(
		allowed() &&
			saved.title === title &&
			saved.description === description &&
			saved.assignee === assignee &&
			saved.status === "open" &&
			!!saved.work &&
			!saved.work.initial &&
			// A scheduled outing does not consume the standing draft's manual start.
			(saved.sessions.length === 0 ||
				(!!original?.standing && !!saved.standing)),
	);
	return saved;
}
