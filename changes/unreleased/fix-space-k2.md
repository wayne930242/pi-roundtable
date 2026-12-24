---
type: Security
packages: [web, browser]
---
The web page's server answers a request for a frame (`sec-fetch-dest: iframe`, `frame`, `embed` or `object`) with 404, except on the routes that are meant for one, such as a PDF of the files pane.
An answer that brings `referrer-policy: no-referrer` keeps it; any other value is overwritten as before.

`sealedBrowser()` of `pi-roundtable-browser` names every proxy variable as empty, so that its container gets none from the machine's own Docker settings.
