/** Only the fixture adds a script to put the real guest page in the pictured state. */
function prepare() {
	const state = Number(new URL(location.href).searchParams.get("state"));
	if (state < 65 || state === 70 || state > 72) return;
	const until = Date.now() + 5000;
	const show = () => {
		const entry = document.querySelector<HTMLElement>('[data-el="entry"]');
		if (!entry) {
			if (Date.now() < until) requestAnimationFrame(show);
			return;
		}
		if (state !== 65) {
			entry.scrollIntoView({ block: "nearest" });
			for (const [name, text] of Object.entries({
				sys: "124",
				dia: "80",
				note: "出門前",
			})) {
				const input = entry.querySelector<HTMLInputElement>(`[name="${name}"]`);
				if (!input) continue;
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(input, text);
				input.dispatchEvent(new Event("input", { bubbles: true }));
			}
		}
		requestAnimationFrame(() => {
			if (state === 65 || state === 68) {
				document.querySelector<HTMLButtonElement>(".guest-me")?.click();
				if (state === 68)
					requestAnimationFrame(() =>
						document
							.querySelector<HTMLButtonElement>(".guest-account > button")
							?.click(),
					);
			} else {
				entry.querySelector<HTMLButtonElement>("button[type=submit]")?.click();
				if (state === 72) {
					const check = () => {
						const other =
							document.querySelector<HTMLButtonElement>(".guest-me");
						if (other?.textContent === "柏") other.click();
						else if (Date.now() < until) requestAnimationFrame(check);
					};
					check();
				}
			}
		});
	};
	show();
}
prepare();
