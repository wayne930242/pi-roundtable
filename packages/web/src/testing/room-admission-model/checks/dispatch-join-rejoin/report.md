# RoomAdmission

TLC reached 12 states and 11 steps. The chart draws 12 states and 11 arrows.

## NoRevival breaks
The shortest path has 9 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame left. Not subscribed
5. Subscribe again: First join at login. later frame checking access. Not subscribed
6. Grant later read: First join at login. later frame finished. Subscribed. received open
7. First login returns: First join at gate. later frame finished. Subscribed. received open
8. Finish first gate check: First join checking access. later frame finished. Subscribed. received open
9. Grant earlier read: First join finished. later frame finished. Subscribed. received open then open

## DeskOrder breaks
The shortest path has 9 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame left. Not subscribed
5. Subscribe again: First join at login. later frame checking access. Not subscribed
6. Grant later read: First join at login. later frame finished. Subscribed. received open
7. First login returns: First join at gate. later frame finished. Subscribed. received open
8. Finish first gate check: First join checking access. later frame finished. Subscribed. received open
9. Grant earlier read: First join finished. later frame finished. Subscribed. received open then open

## DeskDrained breaks
The shortest path has 9 steps:
0. Not subscribed
1. Request subscription: First join at login. later frame not started. Not subscribed
2. Request leave: First join at login. later frame at login. Not subscribed
3. Later frame passes login: First join at login. later frame at gate. Not subscribed
4. Admit later frame: First join at login. later frame left. Not subscribed
5. Subscribe again: First join at login. later frame checking access. Not subscribed
6. Grant later read: First join at login. later frame finished. Subscribed. received open
7. First login returns: First join at gate. later frame finished. Subscribed. received open
8. Finish first gate check: First join checking access. later frame finished. Subscribed. received open
9. Grant earlier read: First join finished. later frame finished. Subscribed. received open then open

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, HostOrder, HostDrained, Membership, DirectNotice
