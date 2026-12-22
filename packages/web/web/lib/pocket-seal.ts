import { reducedMotion } from "./motion.ts";

// The wax seal: it is pressed on the paper that became a task and flies to where the tasks are.

const PRESS_MS = 230;
const REST_MS = 170;
const FLY_MS = 340;
const SIZE = 62;

/** Seals `paper` with `letter`, then runs `then`; with less motion, or nothing to seal, at once. */
export function seal(
	paper: HTMLElement | null | undefined,
	letter: string,
	then: () => void,
): void {
	const goal = ["tasks", "conversation"]
		.map((root) => document.querySelector(`.steady-nav [data-root="${root}"]`))
		.find((one) => one !== null);
	if (
		!paper?.isConnected ||
		!goal ||
		reducedMotion() ||
		typeof paper.animate !== "function"
	) {
		then();
		return;
	}
	const from = paper.getBoundingClientRect();
	const to = goal.getBoundingClientRect();
	const wax = document.createElement("div");
	wax.className = "pocket-seal";
	wax.setAttribute("aria-hidden", "true");
	wax.textContent = letter;
	// A small paper is sealed at its corner, a large one well inside it.
	const inset = Math.min(26, from.width / 12);
	const left = from.right - SIZE - inset;
	const top = Math.min(from.bottom, window.innerHeight) - SIZE - inset;
	wax.style.left = `${left}px`;
	wax.style.top = `${top}px`;
	document.body.append(wax);
	const end = () => {
		wax.remove();
		then();
	};
	wax
		.animate(
			[
				{ transform: "scale(2.1) rotate(-14deg)", opacity: 0 },
				{ transform: "scale(0.94) rotate(-6deg)", opacity: 1, offset: 0.75 },
				{ transform: "scale(1) rotate(-6deg)" },
			],
			{ duration: PRESS_MS, easing: "cubic-bezier(.4,0,.6,1)" },
		)
		.finished.then(() => {
			const x = to.left + to.width / 2 - left - SIZE / 2;
			const y = to.top + to.height / 2 - top - SIZE / 2;
			return wax.animate(
				[
					{ transform: "rotate(-6deg)", opacity: 1 },
					{
						transform: `translate3d(${x}px, ${y}px, 0) scale(0.22)`,
						opacity: 0.4,
					},
				],
				{
					duration: FLY_MS,
					delay: REST_MS,
					easing: "cubic-bezier(.5,0,.3,1)",
					fill: "forwards",
				},
			).finished;
		})
		.then(end, end);
}
