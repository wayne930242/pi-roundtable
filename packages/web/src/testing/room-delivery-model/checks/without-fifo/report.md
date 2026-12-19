# RoomDelivery

TLC reached 24 states and 25 steps. The chart draws 23 states and 24 arrows.

## HostOrder breaks
The shortest path has 5 steps:
0. 甲乙均已訂閱
1. 只查核乙: 尚未發送 甲可讀未收 乙查核中
2. 發卡片: 已發卡片 甲可讀未收 乙查核中
3. 準備甲的卡片: 已發卡片 甲準備卡片 乙查核中
4. 接著發訊息: 已發兩則 甲準備卡片 乙查核中
5. 傳送後續訊息: 已發兩則 甲先收到訊息 乙查核中

## HostDrained breaks
The shortest path has 6 steps:
0. 甲乙均已訂閱
1. 只查核乙: 尚未發送 甲可讀未收 乙查核中
2. 發卡片: 已發卡片 甲可讀未收 乙查核中
3. 準備甲的卡片: 已發卡片 甲準備卡片 乙查核中
4. 接著發訊息: 已發兩則 甲準備卡片 乙查核中
5. 傳送後續訊息: 已發兩則 甲先收到訊息 乙查核中
6. 甲的卡片準備完成: 已發兩則 甲訊息早於卡片 乙查核中

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, DeskOrder, DeskDrained
