/** The first given character of a Chinese name, or the first letters of a name in words. */
export function guestInitial(name: string) {
	const words = name.trim().split(/\s+/);
	const [first = "?", next] = Array.from(words[0] ?? "");
	if (/\p{Script=Han}/u.test(first)) return next ?? first;
	return (
		first + (words.length > 1 ? (Array.from(words.at(-1) ?? "")[0] ?? "") : "")
	).toUpperCase();
}
