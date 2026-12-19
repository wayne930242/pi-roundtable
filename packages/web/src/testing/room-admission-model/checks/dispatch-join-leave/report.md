# RoomAdmission

TLC reached 10 states and 9 steps. The chart draws 10 states and 9 arrows.

## NoRevival breaks
The shortest path has 7 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame finished. Not subscribed
5. First login returns: First join at gate. later frame finished. Not subscribed
6. Finish first gate check: First join checking access. later frame finished. Not subscribed
7. Grant earlier read: First join finished. later frame finished. Subscribed. received open

## DeskOrder breaks
The shortest path has 7 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame finished. Not subscribed
5. First login returns: First join at gate. later frame finished. Not subscribed
6. Finish first gate check: First join checking access. later frame finished. Not subscribed
7. Grant earlier read: First join finished. later frame finished. Subscribed. received open

## Membership breaks
The shortest path has 7 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame finished. Not subscribed
5. First login returns: First join at gate. later frame finished. Not subscribed
6. Finish first gate check: First join checking access. later frame finished. Not subscribed
7. Grant earlier read: First join finished. later frame finished. Subscribed. received open

## HostOrder breaks
The shortest path has 9 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame finished. Not subscribed
5. First login returns: First join at gate. later frame finished. Not subscribed
6. Finish first gate check: First join checking access. later frame finished. Not subscribed
7. Grant earlier read: First join finished. later frame finished. Subscribed. received open
8. Publish new message: New post. Subscribed. queued new. received open
9. Process next host message: New post. Subscribed. received open. received new

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, HostDrained, DeskDrained, DirectNotice
