# 乙還在查權限，甲能先收到卡片和訊息嗎？

在 `8528902b`，甲、乙訂閱同一間房，只有乙要重新查權限。
主持端發一張卡片，接著發一則訊息。
乙的查核還沒回來時，若伺服器[先處理乙的連線](checks/today-single-ba-yes/report.md)，甲一則也收不到；若[先處理甲的連線](checks/today-single-ab-yes/report.md)，甲只收到卡片。
乙的查核一結束，甲就收齊兩則，無論乙獲准或遭拒。

[同一連線重新訂閱](checks/today-rejoin/report.md)也有問題。
準備卡片按鈕途中，使用者取消訂閱，隨即重新訂閱。
按鈕準備好，新訂閱就收到舊訂閱的卡片。
此時使用者仍有閱讀權，單憑閱讀權分不出兩次訂閱。

[提案](RoomDelivery.tla)讓每次訂閱各自排隊，卡片和後續訊息依序送達，傳送前核對訂閱是否仍是原來那一次。
撤權後，原連線不能再收到房間內容，但仍須收到重新查閱房間的通知。
[小圖](checks/small/chart.mmd)示範一人查核通過後收到一般提問、關閉通知、卡片及訊息的其中一種次序。
[雙人圖](checks/proposed-single-ba-yes/chart.mmd)顯示乙還在等時，甲已收齊兩則。
下列通過結果只適用於模型，產品尚未實作提案。

## 什麼時候算漏送

發送端交出執行權後，若準備卡片、完成卡片及傳送後續通知都沒有下一步可走，模型就核對每位仍可讀的原訂閱者是否已收齊。
雙人連發案例在兩則都發布後才核對，乙的查核可以一直沒有答案。
`Runnable` 只檢查傳送工作，不把未回覆的查核算進去。
每位讀者最多開始、完成各一張卡片，再處理一次後續通知；內部工作不能原地重試。
因此尚有回呼可執行時不判漏送，也不假定查核必會結束。

[重播程式](replay.mjs)以記憶體提供儲存結果、房間權限回覆、活動狀態及連線的 `send`，由 `HostApp.install()` 裝入實際的房間服務、查核、撤權通知及訂閱處理程式。
測試固定時鐘，暫停指定的權限回覆或按鈕，其他工作只需完成已可執行的 Promise 回呼。
測試在 `setImmediate` 讀取傳給連線的內容，再放行暫停的回覆。
此處的「收到」指伺服器呼叫 `send`，不含網路傳輸或瀏覽器顯示，沒有毫秒門檻。

模型的 `emitted` 只記錄以房間閱讀權為條件的傳送。
主持端通知房間變更時，`room_changed` 和卡片同樣要排隊並檢查閱讀權。
撤權時，[服務先移除訂閱](../../host/access.ts#L195)，[再直接傳送一次同名通知](../../host/host-app.ts#L83)給原連線，讓頁面得知房間已不可讀。
重播依傳送對象分開核對這兩條路徑，保留兩邊的 `room_changed`；直接通知不計入模型的房間內容。

## 八條規則與程式邊界

| 規則 | 核對內容 |
| --- | --- |
| `VetoNow` | [作廢舊權限](../../host/access.ts#L218)的同一步，原本的可讀紀錄就失效。 |
| `LatestWins` | [查核回覆](../../host/access.ts#L138)依請求身分判定新舊；舊回覆不能放行，也不能取消仍有效的訂閱。 |
| `GrantedAtSend` | 每一步送給房間讀者的整批內容 `emitted` 都須符合當下的訂閱及最新閱讀權，包括[按鈕準備完成之後](../../app/sockets.ts#L138)。 |
| `NoRevival` | [取消訂閱](../../host/frames.ts#L160)或[斷線](../../app/sockets.ts#L88)後不再送舊工作，即使原連線重新訂閱。 |
| `HostOrder`、`HostDrained` | 各自收到的主持端內容必須符合發布順序，不重複；可執行工作結束時，有權的原訂閱者不漏收。 |
| `DeskOrder`、`DeskDrained` | 一般提問在關閉通知之前，各一次；若查核時暫存，恢復閱讀時要收齊。 |

`Card`、`Post` 記錄儲存成功後的發布次序。
現行 [#showCard](../../host/rooms-service.ts#L304) 在同一房間的 [#chain](../../host/rooms-service.ts#L403) 內逐人等候權限與卡片內容，`Begin` 和 `Finish` 分開表示這段等待前後的處理。
`TailFrame` 在整批卡片處理完才廣播訊息或 `room_changed`；提案只等該次訂閱自己的卡片。
`Refresh` 對應 `accessChanged`，`Changed` 對應 `changed(room)`，會另排房間變更通知，`Replace` 再作廢乙的查核。
`Reply` 依[當前查核](../../host/access.ts#L190)更新權限並[放行或清除等待中的工作](../../app/room-delivery.ts#L12)。
`Prompt` 走[一般提問的直接廣播](../../app/app.ts#L181)，兩類通知分開比對，不規定提問和卡片誰先到。
`Leave`、`Rejoin` 分別表示退出及同一連線再次通過訂閱查核。
重新訂閱時沒有未結提問，因此不會把訂閱流程主動重送的提問誤判成舊工作。

## 有界檢查結果

[各組設定](cases.mjs)都檢查上述八條規則。
表內數字為不同狀態數，`ab` 表示先處理甲的連線，`ba` 表示先處理乙的連線。
[#showCard](../../host/rooms-service.ts#L309) 依[連線加入集合的順序](../../app/sockets.ts#L182)走訪當下的訂閱者，不按訂閱時間排序。
重播預設依連線加入的次序訂閱；加上 `--reverse-subscriptions` 對調訂閱次序，兩種連線順序的結果均不變。
雙人連發案例中，甲的查核結果固定為可讀，`yes`、`no` 表示乙最後可讀或遭拒。
`single` 只查乙，`dual` 同時查兩人，兩人可以分別先回覆。

| 情境 | 現行 `today` | 提案 `proposed` |
| --- | --- | --- |
| 單人依序成功 | — | [10 通過](checks/small/report.md) |
| `single-ba-yes`、`single-ba-no` | [10](checks/today-single-ba-yes/report.md)、[9](checks/today-single-ba-no/report.md) 違反 `HostDrained` | [14](checks/proposed-single-ba-yes/report.md)、[13](checks/proposed-single-ba-no/report.md) 通過 |
| `single-ab-yes`、`single-ab-no` | [13](checks/today-single-ab-yes/report.md)、[12](checks/today-single-ab-no/report.md) 違反 `HostDrained` | [14](checks/proposed-single-ab-yes/report.md)、[13](checks/proposed-single-ab-no/report.md) 通過 |
| `dual-ba-yes`、`dual-ba-no` | [15](checks/today-dual-ba-yes/report.md)、[12](checks/today-dual-ba-no/report.md) 違反 `HostDrained` | [20](checks/proposed-dual-ba-yes/report.md)、[18](checks/proposed-dual-ba-no/report.md) 通過 |
| `dual-ab-yes`、`dual-ab-no` | [15](checks/today-dual-ab-yes/report.md)、[14](checks/today-dual-ab-no/report.md) 違反 `HostDrained` | [20](checks/proposed-dual-ab-yes/report.md)、[18](checks/proposed-dual-ab-no/report.md) 通過 |
| `boundary` 卡片、房間變更與提問交錯 | [128 通過](checks/today-boundary/report.md) | [128 通過](checks/proposed-boundary/report.md) |
| `replace` 再查一次，兩次均可允許或拒絕 | [351 通過](checks/today-replace/report.md) | [351 通過](checks/proposed-replace/report.md) |
| `drop` 等待中取消訂閱或斷線 | [17 通過](checks/today-drop/report.md) | [17 通過](checks/proposed-drop/report.md) |
| `rejoin` 準備按鈕時退出，可在完成前或之後重新訂閱 | [11 違反 `NoRevival`](checks/today-rejoin/report.md) | [10 通過](checks/proposed-rejoin/report.md) |
| `mixed` 連發前、中、後都能查兩人，再單獨重查乙，兩人均可遭拒 | — | [甲先](checks/proposed-mixed-ab/report.md)、[乙先](checks/proposed-mixed-ba/report.md)各 1,792 通過 |

[圖例](view.mjs)合併同標籤的狀態，例如查核未完成時發出的提問、已失效的查核回覆，及取消後才完成的卡片。
每份報告列出狀態數及每條違反規則的最短路徑。
`mixed` 超過繪圖上限 500，保留完整檢查報告，不畫全圖。

### 移除一項修正或刻意改錯

| 設定 | 必須出現的違規 |
| --- | --- |
| [仍逐人等候](checks/without-isolate/report.md) | `HostDrained` |
| [允許訊息超過卡片](checks/without-fifo/report.md) | `HostOrder`、`HostDrained` |
| [不分新舊訂閱](checks/without-lifetime/report.md) | `NoRevival` |
| `DelayVeto` 延遲清除可讀紀錄 | `VetoNow` |
| `AcceptOld` 接受舊回覆 | `VetoNow`、`LatestWins`、`GrantedAtSend` |
| `BypassFinal` 略過卡片送出前的查核 | `GrantedAtSend` |
| `LoseWaiting` 重查時清空等待清單 | `HostOrder`、`HostDrained`、`DeskOrder`、`DeskDrained` |
| `RepeatCard` 重送卡片 | `HostOrder`、`HostDrained` |
| `SwapDesk` 顛倒提問和關閉通知 | `DeskOrder`、`DeskDrained` |

另有五組把指定路徑寫成「不可能發生」，要求 TLC 各自找出反例，且八條規則仍成立。
`independent` 要看到甲、乙各自先收齊及兩人都收齊，`denial` 要看到甲收齊而乙遭拒。
`replacement` 要看到新回覆先放行兩類通知，以及舊回覆先到而兩類通知仍暫存。
`discard` 要在卡片準備中重新訂閱，`disconnect` 要在斷線後才查核通過。

## 重跑與實際重播

在儲存庫根目錄使用既有的 Bun、Java 17、TLC 2.19 及離線 `statechart`（`cursor-plugins` 版本 `a5539b15`）。
`STATECHART` 可指定本機執行檔，預設為 `~/.agents/skills/statechart/scripts/statechart`；若不用預設的離線包裝程式，請先設定 `JAVA` 與 `TLA2TOOLS` 指向現有執行檔和 jar，避免工具自動安裝。

```bash
model=packages/web/src/testing/room-delivery-model
bun "$model/check.mjs"
bun "$model/replay.mjs" --baseline
bun "$model/replay.mjs" --baseline --reverse-subscriptions
```

[檢查程式](check.mjs)在新的暫存目錄逐一執行 41 組設定，核對成功與失敗規則的完整集合、結束碼及 [30 組快照](checks)，結束後清除原始輸出。
缺少反例、漏檢、出現額外違規或單組超過 70,000 個狀態都會失敗。
改模型時先設 `TLA2TOOLS` 並執行 `bun "$model/check.mjs" --size`，以未啟用規則的 TLC 估算規模；用 `--write` 更新快照。

`--baseline` 核對現行程式的 26 個案例，要求精確重現 11 個反例；拿掉此參數就直接斷言應有的結果，在 `8528902b` 會以 1 結束。
兩人同查時，`both-a` 先回覆甲，`both-b` 先回覆乙。
下表列出一人仍在查核時，已可讀者收到的內容。

| 重播情境 | `ba` | `ab` | 應收到 |
| --- | --- | --- | --- |
| `pending`、`both-a`，乙允許或拒絕，觀察甲 | `[]` | `[host_card]` | `[host_card, host_message]` |
| `both-b`，乙獲准，觀察乙 | `[host_card]` | `[]` | `[host_card, host_message]` |

雙人案例放行後，仍可讀者都依序收齊，被拒者沒有收到卡片或訊息。
雙人及替換查核案例中，乙遭拒的 10 例都在移除訂閱後直接收到一次 `room_changed`，其餘 16 例均未收到直接通知。
單人案例中，乙在按鈕準備完成前重新訂閱，預期 `[]`，實際收到 `[host_card]`。
15 個對照通過：先完成查核再發布的四例、乙先遭拒的兩例、兩次查核先後回覆與提問開關的四例、等候時退出的兩例，以及準備按鈕時退出或完成後才重新訂閱的三例。

## 範圍

一間房，至多兩名不同使用者，各一條已開始且未受限的連線，原本都可讀；每人最多兩次查核，房間最多一張卡片、一則後續訊息或變更通知、一組提問及關閉通知、一次退出與重新訂閱。
不同情境分組檢查，不把全部事件同時排列。
例如重新訂閱組只有已開始準備的卡片，未檢查取消前尚未選定收件人的廣播，亦未檢查重新訂閱後新發的內容。
模型將查核登記與開始合併，把寫入可讀紀錄與放行等待者視為一次回覆，未列舉兩者之間每個微任務；卡片讀取、按鈕運算及寫入連線均假設成功。
不涵蓋房間清單或登入等控制通知、多連線共用同一身分、定時更新或逾期、角色或按鈕權限內容變更、首次加入的歷史重送、連線中斷後另開連線、程序重啟及傳輸失敗。
`CHECK_DEADLOCK FALSE` 容許停在任一步，沒有任意人數、查核終會回來或時限內送達的保證。
