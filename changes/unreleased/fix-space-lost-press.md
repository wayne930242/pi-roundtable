---
type: Fixed
packages: [core, web]
root: false
---
0.66.0 was tagged but never published: its release run stopped on a test of the browser check for custom parts before any package was published. 0.66.1 carries 0.66.0's changes.

The browser check of a custom part starts counting how long the page has stood still when the part opens. It could press while the part was still moving, and then refuse a part whose button works.
