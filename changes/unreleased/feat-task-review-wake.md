---
type: Fixed
packages: [core, web]
---
A standing request now wakes the coordinator by itself. It used to wait at "Waiting for the coordinator's check and draft." until the coordinator happened to list the requests. If the check fails, the request says why and offers **Try again**. This applies to every host with `campaigns: true`, and to requests that already waited.
