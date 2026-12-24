/** What the ways share: elements made of text, as the code of a part would make them. */
export const el = (html) => {
	const box = document.createElement("div");
	box.innerHTML = html;
	document.body.append(box);
	return box.firstElementChild;
};
export const css = (text) => {
	const style = document.createElement("style");
	style.textContent = text;
	document.head.append(style);
	return style;
};
export const svg = (name, attributes) => {
	const node = document.createElementNS("http://www.w3.org/2000/svg", name);
	for (const [key, value] of Object.entries(attributes))
		node.setAttribute(key, value);
	return node;
};

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
