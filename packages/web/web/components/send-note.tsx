import { createContext, useContext, useLayoutEffect } from "react";
import { translate as t } from "../lib/messages.ts";

/**
 * Hears which send's box says of itself that it went wrong, so nothing over the page says it too.
 * `over` is the send whose words the person has changed since, of which nothing more is to be said.
 */
export const SendNotes = createContext<
	((lock: string | undefined, over?: string) => void) | undefined
>(undefined);

/** At a box whose words came back: look first, then send again. */
export function SendNote({
	lock,
	says,
}: {
	/** What the send of this box is locked by, as `useTaskLocks` names what went wrong. */
	lock: string | undefined;
	/** Why its words are back, where that is known better. */
	says?: string | undefined;
}) {
	const tell = useContext(SendNotes);
	useLayoutEffect(() => {
		tell?.(lock);
		return () => tell?.(undefined);
	}, [tell, lock]);
	return (
		<p role="alert">
			{says ??
				t(
					"Check the conversation before trying again. If the message was not sent, you can use this draft.",
				)}
		</p>
	);
}
