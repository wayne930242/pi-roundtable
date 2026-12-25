/**
 * Tells whether a part can be seen: not scrolled away, on no hidden page, and in no tab or fold that
 * is shut, where it has no box and the browser tells the same as of one scrolled away.
 */
export function watchSight(
	box: Element,
	told: (seen: boolean) => void,
): () => void {
	let near = true;
	const tell = () => told(near && document.visibilityState !== "hidden");
	const watcher =
		typeof IntersectionObserver === "function"
			? new IntersectionObserver((entries) => {
					near = entries.at(-1)?.isIntersecting ?? near;
					tell();
				})
			: undefined;
	watcher?.observe(box);
	document.addEventListener("visibilitychange", tell);
	tell();
	return () => {
		watcher?.disconnect();
		document.removeEventListener("visibilitychange", tell);
	};
}
