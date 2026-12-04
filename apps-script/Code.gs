/** Run first to confirm access and cart matching without writing Firestore. */
function previewInventory() {
  const settings = readSettings_();
  const result = buildSnapshot_(readInventory_(settings), settings);
  console.log(JSON.stringify({ carts: result.carts.length, devices: result.carts.reduce((count, cart) => count + cart.devices.length, 0) }));
}

/** Run manually once before enabling the trigger. */
function syncInventory() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const settings = readSettings_();
    const snapshot = buildSnapshot_(readInventory_(settings), settings);
    const json = JSON.stringify(snapshot);
    if (Utilities.newBlob(json).getBytes().length > 900000) throw new Error("快照超過可寫入大小。上一份資料保留。");
    const endpoint = `https://firestore.googleapis.com/v1/projects/${settings.projectId}/databases/(default)/documents/monitoring/current`;
    requestJson_(endpoint, {
      method: "patch", contentType: "application/json",
      headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}` },
      payload: JSON.stringify({ fields: { snapshot: { stringValue: json } } }),
    }, "Firestore 寫入");
    console.log(`已同步 ${snapshot.carts.length} 車，資料時間 ${snapshot.generatedAt}`);
  } finally { lock.releaseLock(); }
}

function installSyncTrigger() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error("同步正在執行，請稍後重試。");
  try {
    const existing = ScriptApp.getProjectTriggers().some((trigger) => trigger.getHandlerFunction() === "syncInventory");
    if (!existing) ScriptApp.newTrigger("syncInventory").timeBased().everyMinutes(30).create();
  } finally { lock.releaseLock(); }
}

function readSettings_() {
  const properties = PropertiesService.getScriptProperties().getProperties();
  const base = String(properties.JAMF_BASE_URL || "").replace(/\/$/, "");
  const prefix = String(properties.JAMF_DEVICE_PREFIX || "");
  const projectId = String(properties.FIREBASE_PROJECT_ID || "");
  if (!/^https:\/\/[a-z0-9][a-z0-9.-]+(?::\d{1,5})?$/i.test(base)) throw new Error("JAMF_BASE_URL 必須是 HTTPS 主機網址。");
  const username = String(properties.JAMF_USERNAME || "");
  const password = String(properties.JAMF_PASSWORD || "");
  if (!username || !password || /[:\r\n]/.test(username) || /[\r\n]/.test(password)) throw new Error("請設定有效的 Jamf 帳號與密碼。");
  if (!/^[A-Z0-9](?:[A-Z0-9_-]{0,22}[A-Z0-9])$/.test(prefix)) throw new Error("JAMF_DEVICE_PREFIX 必須是 2–24 碼的大寫識別碼，首尾為英數字。");
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error("FIREBASE_PROJECT_ID 格式錯誤。");
  let labels = null;
  if (properties.CART_LABELS_JSON) {
    try { labels = JSON.parse(properties.CART_LABELS_JSON); }
    catch (_) { throw new Error("CART_LABELS_JSON 格式錯誤。"); }
    if (!labels || typeof labels !== "object" || Array.isArray(labels) || !Object.keys(labels).length || Object.entries(labels).some(([id, label]) => !/^[A-Z]$/.test(id) || typeof label !== "string" || !label.trim() || label.length > 60)) throw new Error("CART_LABELS_JSON 需要車號對應名稱。");
  }
  return { base, prefix, projectId, labels, username, password };
}

function requestJson_(url, options, operation) {
  let response;
  try { response = UrlFetchApp.fetch(url, { ...options, muteHttpExceptions: true, followRedirects: false }); }
  catch (_) { throw new Error(`${operation}連線失敗。`); }
  const status = response.getResponseCode();
  if (status < 200 || status >= 300) throw new Error(`${operation}失敗（HTTP ${status}）。`);
  try { return JSON.parse(response.getContentText()); }
  catch (_) { throw new Error(`${operation}回傳格式錯誤。`); }
}

function readInventory_(settings) {
  const basic = Utilities.base64Encode(`${settings.username}:${settings.password}`, Utilities.Charset.UTF_8);
  const auth = requestJson_(`${settings.base}/api/v1/auth/token`, {
    method: "post", headers: { Authorization: `Basic ${basic}`, Accept: "application/json" },
  }, "Jamf 帳號授權");
  if (typeof auth.token !== "string" || !auth.token) throw new Error("Jamf 授權沒有回傳權杖。");
  return readInventoryPages_(settings.base, auth.token);
}

function readInventoryPages_(base, token) {
  const pageSize = 100;
  const rows = [];
  const enrolled = new Set();
  let total;
  for (let page = 0; page < 100; page++) {
    const url = `${base}/api/v2/mobile-devices/detail?page=${page}&page-size=${pageSize}&section=GENERAL&section=HARDWARE&sort=mobileDeviceId%3Aasc`;
    const payload = requestJson_(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }, "Jamf 清查");
    if (!Array.isArray(payload.results) || !Number.isInteger(payload.totalCount) || payload.totalCount < 0 || (page > 0 && total !== payload.totalCount)) throw new Error("Jamf 清查頁面不一致。上一份資料保留。");
    total = payload.totalCount;
    for (const row of payload.results) {
      const id = row.mobileDeviceId ?? row.general?.mobileDeviceId ?? row.id;
      if (id != null) {
        const key = String(id);
        if (enrolled.has(key)) throw new Error("Jamf 清查出現重複頁面。上一份資料保留。");
        enrolled.add(key);
      }
      rows.push(row);
    }
    if (rows.length === total) return rows;
    if (!payload.results.length || rows.length > total) break;
  }
  throw new Error("沒有取得完整 Jamf 清查資料。上一份資料保留。");
}

function timestamp_(value) {
  if (typeof value !== "string" || !value) return null;
  const date = Date.parse(value);
  return Number.isFinite(date) && date > 0 ? new Date(date).toISOString() : null;
}

function buildSnapshot_(rows, settings) {
  const expression = new RegExp(`^${settings.prefix}-([A-Z])(0[1-9]|[12][0-9]|3[0-2])$`);
  const carts = new Map();
  const slots = new Set();
  let hasInventoryData = false;
  for (const row of rows) {
    const general = row.general || {};
    const hardware = row.hardware || {};
    const model = [hardware.modelIdentifier, hardware.model, general.modelIdentifier, general.model, row.model].find((value) => typeof value === "string" && /^iPad(?:\b|\d)/i.test(value));
    if (general.managed === false || !model) continue;
    const name = [general.displayName, general.name, row.displayName, row.name].find((value) => typeof value === "string" && expression.test(value));
    if (!name) continue;
    const [, id, digits] = expression.exec(name);
    if (settings.labels && !Object.prototype.hasOwnProperty.call(settings.labels, id)) continue;
    const code = `${id}${digits}`;
    if (slots.has(code)) throw new Error(`槽位 ${code} 有重複裝置。上一份資料保留。`);
    slots.add(code);
    if (!carts.has(id)) carts.set(id, { id, label: settings.labels?.[id] ?? `${id} 車`, devices: [] });
    const batteryValue = hardware.batteryLevel ?? general.batteryLevel ?? row.batteryLevel;
    const battery = typeof batteryValue === "string" && /^\d{1,3}$/.test(batteryValue) ? Number(batteryValue) : batteryValue;
    const reportedAt = timestamp_(general.lastInventoryUpdateDate ?? row.lastInventoryUpdateDate);
    const contactAt = timestamp_(general.lastContactDate ?? row.lastContactDate);
    const percentage = Number.isInteger(battery) && battery >= 0 && battery <= 100 ? battery : null;
    if (reportedAt && percentage !== null) hasInventoryData = true;
    carts.get(id).devices.push({ slot: Number(digits), code, battery: percentage, reportedAt, contactAt });
  }
  if (!carts.size) throw new Error("沒有符合校別前綴和槽位命名的已管理 iPad。上一份資料保留。");
  if (!hasInventoryData) throw new Error("匹配的 iPad 均缺少可用電量或回報時間。請確認清查欄位及權限。上一份資料保留。");
  return { generatedAt: new Date().toISOString(), carts: [...carts.values()].sort((a, b) => a.id.localeCompare(b.id)).map((cart) => ({ ...cart, devices: cart.devices.sort((a, b) => a.slot - b.slot) })) };
}
