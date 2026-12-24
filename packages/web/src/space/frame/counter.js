/**
 * The function that is called at every turn of a loop and at the start of every function of the
 * part's code. Two seconds without a pause, and each loop it is called from ends, until the browser
 * gets a turn. `document.ts` puts this text beside `boot.js`, which calls it before the code.
 */
// biome-ignore lint/correctness/noUnusedVariables: boot.js calls it, as text
function countTurns({ apply, now, post }, loopMs, onStray) {
	const home = location.href;
	const lane = new MessageChannel();
	let since = 0;
	let last = 0;
	let left = 1;
	let step = 1;
	lane.port1.onmessage = () => {
		since = 0;
	};
	return () => {
		// Each `location.hash = …` is one more step of the tab's history: a loop ends at its second.
		if (location.href !== home) {
			onStray();
			throw new Error("A part stays at its own address.");
		}
		left -= 1;
		if (left > 0) return;
		const at = now();
		if (since === 0) {
			since = at;
			apply(post, lane.port2, [0]);
		}
		// The clock is read often only while the turns are slow.
		step = at - last < 1 && step < 128 ? step * 2 : 1;
		left = step;
		last = at;
		if (at - since > loopMs)
			throw new Error("This ran for two seconds without a pause.");
	};
}
