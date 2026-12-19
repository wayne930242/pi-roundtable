# RoomAdmission

TLC reached 10 states and 9 steps. The chart draws 10 states and 9 arrows.

## NoRevival breaks
The shortest path has 6 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed. render pending
2. Request subscription: First leave at login. later frame at login. Subscribed. render pending
3. Later frame passes login: First leave at login. later frame at gate. Subscribed. render pending
4. Admit later frame: First leave at login. later frame checking access. Subscribed. render pending
5. Grant later read: First leave at login. later frame finished. Subscribed. render pending. received open
6. Old card ready: First leave at login. later frame finished. Subscribed. received open. received old

## HostOrder breaks
The shortest path has 6 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed. render pending
2. Request subscription: First leave at login. later frame at login. Subscribed. render pending
3. Later frame passes login: First leave at login. later frame at gate. Subscribed. render pending
4. Admit later frame: First leave at login. later frame checking access. Subscribed. render pending
5. Grant later read: First leave at login. later frame finished. Subscribed. render pending. received open
6. Old card ready: First leave at login. later frame finished. Subscribed. received open. received old

## HostDrained breaks
The shortest path has 8 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed. render pending
2. Request subscription: First leave at login. later frame at login. Subscribed. render pending
3. Later frame passes login: First leave at login. later frame at gate. Subscribed. render pending
4. Admit later frame: First leave at login. later frame checking access. Subscribed. render pending
5. Grant later read: First leave at login. later frame finished. Subscribed. render pending. received open
6. Old card ready: First leave at login. later frame finished. Subscribed. received open. received old
7. First login returns: First leave at gate. later frame finished. Subscribed. received open. received old
8. Finish first gate check: First leave finished. later frame finished. Not subscribed. received open. received old

## Membership breaks
The shortest path has 8 steps:
0. Subscribed
1. Request leave: First leave at login. later frame not started. Subscribed. render pending
2. Request subscription: First leave at login. later frame at login. Subscribed. render pending
3. Later frame passes login: First leave at login. later frame at gate. Subscribed. render pending
4. Admit later frame: First leave at login. later frame checking access. Subscribed. render pending
5. Grant later read: First leave at login. later frame finished. Subscribed. render pending. received open
6. Old card ready: First leave at login. later frame finished. Subscribed. received open. received old
7. First login returns: First leave at gate. later frame finished. Subscribed. received open. received old
8. Finish first gate check: First leave finished. later frame finished. Not subscribed. received open. received old

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, DeskOrder, DeskDrained, DirectNotice
