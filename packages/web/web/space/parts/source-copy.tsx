import type { ReactNode } from "react";
import type { SourceCopy } from "../../../src/api-types.ts";
import type { Id } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import { useSpace } from "../space-context.ts";
import { Dots } from "./press-note.tsx";

export function filling(
	space: ReturnType<typeof useSpace>,
	source: Id,
): boolean {
	return (
		space.owner &&
		(space.sources[source]?.filling === true || space.ranges.filling(source))
	);
}

/** How old the host's copy of a source is, that it is being asked, or that it could not be reached. */
export function CopyLine({
	source,
	busy = false,
	children,
}: {
	source: Id;
	/** It is about to be asked. */
	busy?: boolean;
	/** What can be done about it, while it is not asked. */
	children?: ReactNode;
}) {
	const space = useSpace();
	const copy = space.sources[source];
	const name = copy?.name ?? source;
	const asked = busy || copy?.busy === true;
	const failed = !asked && copy?.failed === true;
	return (
		<div
			className="space-copy"
			data-failed={failed || undefined}
			role={failed ? "alert" : "status"}
		>
			<span>
				{asked ? t("Asking {name} for numbers", { name }) : aged(name, copy)}
				{filling(space, source) ? t(" · older days are still coming") : null}
			</span>
			{asked ? <Dots /> : children}
		</div>
	);
}

function aged(name: string, copy: SourceCopy | undefined): string {
	if (!copy?.at)
		return copy?.failed
			? t("{name} could not be reached.", { name })
			: t("Nothing from {name} yet", { name });
	const { when } = copy;
	return copy.failed
		? t("{name} could not be reached. These are still the numbers of {when}.", {
				name,
				when,
			})
		: t("{name}: as of {when}", { name, when });
}
