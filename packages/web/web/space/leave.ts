import { signal } from "../lib/signal.ts";
import type { SpacesBook } from "./book.ts";

// A logout drops the words this device keeps for a Space. They are records only once he saves them,
// so nothing is sent for him: he is asked.

let question: ((leave: boolean) => void) | undefined;
const { emit, use } = signal();
/** What `SpaceLeave` asks now. */
export const useLeaveQuestion = () => use(() => question);

/** Whether the login may end: no words would be lost, or he lets them go. */
export function mayLeave(book: SpacesBook): Promise<boolean> {
	if (!book.unsaved()) return Promise.resolve(true);
	dropQuestion();
	return new Promise((resolve) => {
		question = (leave) => {
			question = undefined;
			emit();
			resolve(leave);
		};
		emit();
	});
}

/** The login ended by itself, or another question takes its place. */
export const dropQuestion = (): void => question?.(false);
