---
type: Added
packages: [browser]
---
`sealedBrowser()` runs a script of the host's own in the browser image without any network: no agent, no model, no proxy, one run at a time, at most 90 seconds, and the container removed however it ends. A `SealedBrowserError` tells a failure of the script from one of Docker or the image.
