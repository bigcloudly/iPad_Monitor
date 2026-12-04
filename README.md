# iPad 充電車監控平台

GitHub Pages 提供校用看板。Google Apps Script 約每 30 分鐘向 Jamf Pro 讀取裝置清查，再把最新快照寫入 Firestore。正式看板透過 Firebase 的 Google 登入與帳號白名單讀取快照。GitHub 儲存庫與網頁原始檔只含程式及虛構示範資料。

首頁按車號列出各車的 iPad 電量，並置頂顯示待處理及未回報台數。點選提示可篩選設備，點選個別 iPad 可查看回報與連線時間。設備使用率頁也按車號列出所有設備，以最後連線時間依序分為當天、當週、當月、較早及無紀錄。看板另提供巡車列印、複製待處理清單和單車連結。

## 1. 上架示範看板

1. 建立新的 GitHub 儲存庫，上傳本專案。網站根目錄使用 `docs` 資料夾。
2. 在 GitHub 的 **Settings → Pages** 選 **Deploy from a branch → main → /docs**。GitHub 完成部署後會顯示網站網址。
3. 開啟網站，確認看得到「示範資料」標籤、能切換充電車和查看槽位。初次上架可保持 `docs/config.js` 的 `mode: "demo"`。

[GitHub Pages 發布設定](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

### Firebase Hosting 與瀏覽器安全標頭

正式看板使用 [Firebase Hosting](https://ipadmonitor-53401.web.app/)。`/` 和 `/index.html` 會送出 `Content-Security-Policy: … frame-ancestors 'none'` 和 `X-Frame-Options: DENY`，Firebase 保留的登入路徑使用自己的回應標頭。原 GitHub Pages 網址在瀏覽器分頁中會轉到 Firebase Hosting，並保留單車連結。在 iframe 中開啟舊網址只顯示提示，程式不會初始化登入。

使用已填妥 Web App 設定的版本部署。確認要使用的 Hosting 網域已列在 Firebase Authentication 的 **Authorized domains**。如果改用其他 Firebase Auth 網域，請同步調整 `docs/index.html` 和 `firebase.json` 的 `frame-src`。

```sh
firebase deploy --only hosting --project ipadmonitor-53401
```

[Firebase Hosting 標頭設定](https://firebase.google.com/docs/hosting/full-config#headers) · [Firebase Hosting 保留路徑](https://firebase.google.com/docs/hosting/reserved-urls)

## 2. 準備校方 Firebase

1. 建立獨立的 Firebase 專案，登記一個 **Web app**。到 **Authentication → Sign-in method** 啟用 Google。到 **Authentication → Settings → Authorized domains** 加入網站主機名稱，例如 `YOUR-ACCOUNT.github.io`。
2. 建立預設的 Cloud Firestore 資料庫。把 `firestore.rules` 內容貼到 **Firestore Database → Rules** 並發布。規則允許白名單上的 Google 使用者讀取單一快照。註冊使用者本身不會得到資料權限。
3. 在 `docs/config.js` 把 `mode` 改為 `firebase`，填寫校方 Web app 的公開 `apiKey`、`authDomain`、`projectId`、`appId`，重新部署網站。
4. 請核准的教職員先登入一次。從 **Authentication → Users** 取得該帳號的 UID，再於 **Firestore** 建立 `readers/該UID` 文件，新增布林欄 `active` 值為 `true`。撤銷授權時刪除該文件或把 `active` 改為 `false`。

[Firebase Google 登入](https://firebase.google.com/docs/auth/web/google-signin) · [Firestore 安全規則](https://firebase.google.com/docs/firestore/security/get-started)

## 3. 設定 Apps Script 與 Jamf 帳號

1. 使用校方指定的 Google 帳號建立獨立的 Apps Script 專案。將 `apps-script/Code.gs` 貼到 `Code.gs`。在專案設定顯示資訊清單後，將 `apps-script/appsscript.json` 貼到同名檔案。
2. 將 Apps Script 關聯到上述 Firebase 背後的**標準 Google Cloud 專案**，並確認 Cloud Firestore API 已啟用。排程執行帳號需有該專案的 Firestore 讀寫 IAM 權限，例如 `Cloud Datastore User`。同一帳號負責授權、手動同步與建立觸發器。Firestore 資料庫應保留給這套平台使用。
3. 到 **Apps Script → 專案設定 → 指令碼屬性** 加入下列值。建議校方提供僅具行動裝置清查讀取權限的 Jamf 專用帳號。限制 Apps Script 專案編輯者，因為編輯者可讀取指令碼屬性。

| 屬性 | 內容 |
|---|---|
| `JAMF_BASE_URL` | Jamf 的 HTTPS 主機網址，例如 `https://school.jamfcloud.com` |
| `JAMF_USERNAME` | 校方授權的 Jamf 帳號 |
| `JAMF_PASSWORD` | Jamf 密碼，填在指令碼屬性 |
| `JAMF_DEVICE_PREFIX` | 車號以前的裝置名前綴，大小寫須和 Jamf 顯示名稱一致。例如 `SCHOOL-A01` 填 `SCHOOL`，`iPad A01` 填 `iPad`。 |
| `JAMF_DEVICE_SEPARATOR` | 選填。預設 `hyphen`，例如 `SCHOOL-A01`。若名稱為 `iPad A01`，填 `space`，程式會比對中間的一個半形空格。 |
| `FIREBASE_PROJECT_ID` | Firebase 專案 ID |
| `CART_LABELS_JSON` | 選填。例如 `{"A":"A 車","B":"B 車"}`。若有設定，只同步列出的車號。 |

支援 A–Z 車號與 01–99 槽號，例如 `iPad B45`。各車區塊依槽號排序，顯示已納入看板的設備。若多校在同一套 Jamf 使用 `iPad A01` 這類名稱，請使用只能讀取本校設備的 Jamf 帳號，避免同步其他學校的設備。同步快照保留車號、槽號、電量及回報／連線時間。

4. 手動執行 `previewInventory`，完成 Google 授權並核對日誌的車數與台數。`inventoryRows` 是此帳號從 API 讀到的全部清查筆數，`devices` 是匹配的唯一槽位數。若台數有差異，接著看日誌的各車槽位，以及 `excluded` 內的命名格式、車號白名單、未受管理、無法辨識 iPad 型號等統計。`duplicateSlots` 顯示同一槽位有幾筆裝置。這個函式只讀 Jamf，日誌只列統計與槽位代號，不會寫入 Firestore。
5. 手動執行 `syncInventory`。到 Firestore 確認 `monitoring/current` 已更新，再用白名單帳號開啟網站。
6. 執行一次 `installSyncTrigger`，並在 Apps Script 的「觸發條件」確認 `syncInventory` 每 30 分鐘執行。由一個指定帳號安裝。同步發生錯誤時，Firestore 會保留上一份快照。

如果 `previewInventory` 在 Jamf 授權階段回傳 401，請管理者確認這個帳號可透過官方帳密端點取得 API 權杖。若清查階段回傳 403，請確認行動裝置清查讀取權限。校方只開放互動式網頁登入時，需先取得授權的資料匯出或 API 存取方式，再接入排程。

[Jamf 帳密取得權杖](https://developer.jamf.com/jamf-pro/reference/post_v1-auth-token) · [Jamf 清查 API](https://developer.jamf.com/jamf-pro/reference/get_v2-mobile-devices-detail) · [Apps Script 標準 Cloud 專案](https://developers.google.com/apps-script/guides/cloud-platform-projects) · [Firestore REST 與 IAM](https://firebase.google.com/docs/firestore/use-rest-api)

## 4. 上線驗收

- 登出時只能看到登入入口。未加入白名單的 Google 帳號登入後仍讀不到任何設備資料。
- 核准帳號能讀取資料。設為 `active: false` 後重新讀取，畫面須清除先前的資料。
- 用 `previewInventory` 核對 Jamf 的車數與台數，抽查幾個槽位和裝置回報時間。
- 確認至少一次正式排程成功，並在看板查看新的資料時間。
- Jamf 密碼僅填 Apps Script 指令碼屬性。GitHub、網頁端與 Firestore 快照都不含 Jamf 帳密。
