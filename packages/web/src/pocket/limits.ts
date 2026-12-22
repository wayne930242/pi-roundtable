/** What bounds a knight's reading. A test shortens them. */
export const READING = {
	/** Between the starts of two model calls for one note. */
	gapMs: 15_000,
	/** How long the text rests before a run that newer text replaced starts again. */
	settleMs: 1_200,
	/** The longest one run takes. */
	runMs: 60_000,
	/** How often a run asks whether the login, the gate and the page still stand. */
	watchMs: 500,
	/** How long a page is out of view before the notes it has open count as closed; a glance elsewhere is shorter. */
	awayMs: 5_000,
};
