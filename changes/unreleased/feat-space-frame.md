---
type: Added
packages: [browser]
---
`sealedBrowser()` runs a script of the host's own in the browser image without any network: no agent, no model, no proxy. A run takes at most 90 seconds and its container is removed however it ends. At most two runs go at once, one per `SealedJob.owner`; jobs without an owner share one line, and `onQueue` tells when a job waits. A `SealedBrowserError` tells a failure of the script or its limits from one of Docker or the image.
