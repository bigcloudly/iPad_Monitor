/** Run first to confirm access and cart matching without writing Firestore. */
function previewInventory() {
  const settings = readSettings_();
  const result = inspectInventory_(readInventory_(settings), settings);
  const carts = result.snapshot.carts;
  console.log(JSON.stringify({
    inventoryRows: result.inventoryRows,
    carts: carts.length,
    devices: carts.reduce((count, cart) => count + cart.devices.length, 0),
    excluded: result.excluded,
    duplicateSlots: result.duplicateSlots,
  }));
  for (const cart of carts) {
    const slots = cart.devices.map((device) => String(device.slot).padStart(2, "0")).join(", ");
    const missingBattery = cart.devices.filter((device) => device.battery === null).length;
    const missingReport = cart.devices.filter((device) => device.reportedAt === null).length;
    console.log(`${cart.id} 車：${cart.devices.length} 台，槽位 ${slots}，缺電量 ${missingBattery} 台，缺回報時間 ${missingReport} 台`);
  }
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
  const separatorName = String(properties.JAMF_DEVICE_SEPARATOR || "hyphen");
  const projectId = String(properties.FIREBASE_PROJECT_ID || "");
  if (!/^https:\/\/[a-z0-9][a-z0-9.-]+(?::\d{1,5})?$/i.test(base)) throw new Error("JAMF_BASE_URL 必須是 HTTPS 主機網址。");
  const username = String(properties.JAMF_USERNAME || "");
  const password = String(properties.JAMF_PASSWORD || "");
  if (!username || !password || /[:\r\n]/.test(username) || /[\r\n]/.test(password)) throw new Error("請設定有效的 Jamf 帳號與密碼。");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,22}[A-Za-z0-9])$/.test(prefix)) throw new Error("JAMF_DEVICE_PREFIX 必須是 2–24 碼的英數識別碼，首尾為英數字。");
  if (separatorName !== "hyphen" && separatorName !== "space") throw new Error("JAMF_DEVICE_SEPARATOR 只能設定為 hyphen 或 space。");
  const separator = separatorName === "space" ? " " : "-";
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error("FIREBASE_PROJECT_ID 格式錯誤。");
  let labels = null;
  if (properties.CART_LABELS_JSON) {
    try { labels = JSON.parse(properties.CART_LABELS_JSON); }
    catch (_) { throw new Error("CART_LABELS_JSON 格式錯誤。"); }
    if (!labels || typeof labels !== "object" || Array.isArray(labels) || !Object.keys(labels).length || Object.entries(labels).some(([id, label]) => !/^[A-Z]$/.test(id) || typeof label !== "string" || !label.trim() || label.length > 60)) throw new Error("CART_LABELS_JSON 需要車號對應名稱。");
  }
  return { base, prefix, separator, projectId, labels, username, password };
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
  const result = inspectInventory_(rows, settings);
  if (result.duplicateSlots.length) throw new Error(`槽位 ${result.duplicateSlots[0].code} 有重複裝置。上一份資料保留。`);
  if (!result.snapshot.carts.length) throw new Error("沒有符合校別前綴和槽位命名的已管理 iPad。上一份資料保留。");
  if (!result.hasInventoryData) throw new Error("匹配的 iPad 均缺少可用電量或回報時間。請確認清查欄位及權限。上一份資料保留。");
  return result.snapshot;
}

function inspectInventory_(rows, settings) {
  const expression = new RegExp(`^${settings.prefix}${settings.separator}([A-Z])(0[1-9]|[1-9][0-9])$`);
  const relatedName = new RegExp(`^${settings.prefix}(?:[ _-]|(?=[A-Z]\\d)|$)`, "i");
  const slotHint = new RegExp(`^${settings.prefix}[ _-]*([A-Z])(\\d{1,3})(?!\\d)`, "i");
  const excluded = {
    noName: { count: 0 },
    outsidePrefix: { count: 0 },
    nameFormat: { count: 0, slots: [] },
    cartOutsideAllowlist: { count: 0, slots: [] },
    unmanaged: { count: 0, slots: [] },
    ipadModelNotRecognized: { count: 0, slots: [] },
  };
  const carts = new Map();
  const slots = new Map();
  let hasInventoryData = false;
  for (const row of rows) {
    const general = row.general || {};
    const hardware = row.hardware || {};
    const names = [general.displayName, general.name, row.displayName, row.name].filter((value) => typeof value === "string" && value.trim());
    const match = names.map((name) => expression.exec(name)).find(Boolean);
    if (!match) {
      const related = names.map((name) => name.trim()).find((name) => relatedName.test(name));
      if (!names.length) recordExclusion_(excluded.noName);
      else if (related) {
        const hint = slotHint.exec(related);
        const code = hint ? hint[1].toUpperCase() + hint[2].padStart(2, "0") : null;
        recordExclusion_(excluded.nameFormat, code);
      } else recordExclusion_(excluded.outsidePrefix);
      continue;
    }
    const [, id, digits] = match;
    const code = `${id}${digits}`;
    if (settings.labels && !Object.prototype.hasOwnProperty.call(settings.labels, id)) {
      recordExclusion_(excluded.cartOutsideAllowlist, code);
      continue;
    }
    if (general.managed === false) {
      recordExclusion_(excluded.unmanaged, code);
      continue;
    }
    const model = [hardware.modelIdentifier, hardware.model, general.modelIdentifier, general.model, row.model].some((value) => typeof value === "string" && /^iPad(?:\b|\d)/i.test(value));
    if (!model) {
      recordExclusion_(excluded.ipadModelNotRecognized, code);
      continue;
    }
    const count = (slots.get(code) || 0) + 1;
    slots.set(code, count);
    if (count > 1) continue;
    if (!carts.has(id)) carts.set(id, { id, label: settings.labels?.[id] ?? `${id} 車`, devices: [] });
    const batteryValue = hardware.batteryLevel ?? general.batteryLevel ?? row.batteryLevel;
    const battery = typeof batteryValue === "string" && /^\d{1,3}$/.test(batteryValue) ? Number(batteryValue) : batteryValue;
    const reportedAt = timestamp_(general.lastInventoryUpdateDate ?? row.lastInventoryUpdateDate);
    const contactAt = timestamp_(general.lastContactDate ?? row.lastContactDate);
    const percentage = Number.isInteger(battery) && battery >= 0 && battery <= 100 ? battery : null;
    if (reportedAt && percentage !== null) hasInventoryData = true;
    carts.get(id).devices.push({ slot: Number(digits), code, battery: percentage, reportedAt, contactAt });
  }
  return {
    inventoryRows: rows.length,
    hasInventoryData,
    excluded,
    duplicateSlots: [...slots].filter(([, records]) => records > 1).map(([code, records]) => ({ code, records })).sort((a, b) => a.code.localeCompare(b.code)),
    snapshot: { generatedAt: new Date().toISOString(), carts: [...carts.values()].sort((a, b) => a.id.localeCompare(b.id)).map((cart) => ({ ...cart, devices: cart.devices.sort((a, b) => a.slot - b.slot) })) },
  };
}

function recordExclusion_(result, code) {
  result.count++;
  if (code && result.slots.length < 20 && !result.slots.includes(code)) result.slots.push(code);
}
