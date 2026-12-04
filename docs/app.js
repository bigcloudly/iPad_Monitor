import { config } from "./config.js";

const $ = (id) => document.getElementById(id);
const timeZone = "Asia/Taipei";
const day = 24 * 3600000;
const slotsPerRow = 16;
const standardCartSlots = slotsPerRow * 2;
const maxCartSlots = 99;
const dateFormat = new Intl.DateTimeFormat("zh-TW", { timeZone, dateStyle: "short", timeStyle: "short" });
const stateLabels = { normal: "正常", low: "低電量", critical: "電量危急", stale: "未回報", unknown: "無電量" };
let snapshot = null;
let selected = null;
let usage = false;
let account = null;
let generation = 0;
let requestId = 0;
let refreshError = false;
let feedbackTimer;

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function dateText(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? dateFormat.format(timestamp) : "—";
}

function deviceState(device) {
  const reported = Date.parse(device.reportedAt);
  const sinceReport = Date.parse(snapshot.generatedAt) - reported;
  if (!Number.isFinite(reported) || sinceReport >= 72 * 3600000) return "stale";
  if (device.battery === null) return "unknown";
  if (device.battery < 20) return "critical";
  return device.battery < 50 ? "low" : "normal";
}

function needsAttention(device) {
  return ["critical", "low"].includes(deviceState(device));
}

function dataForSelection() {
  return snapshot?.carts.find((cart) => cart.id === selected) ?? null;
}

function devicesForSelection() {
  return dataForSelection()?.devices ?? snapshot.carts.flatMap((cart) => cart.devices);
}

function setCart(key, updateHash) {
  selected = snapshot?.carts.some((cart) => cart.id === key) ? key : null;
  if (updateHash) history.replaceState(null, "", selected ? `#cart-${selected}` : "#all");
  render();
}

function hashCart() {
  return /^#cart-([A-Z])$/.exec(location.hash)?.[1] ?? null;
}

function notice(text = "", problem = false) {
  $("status").textContent = text;
  $("status").hidden = !text;
  $("status").classList.toggle("problem", problem);
}

function updateStamp() {
  if (!snapshot) return;
  const late = Date.now() - Date.parse(snapshot.generatedAt) > 70 * 60000;
  $("stamp").textContent = `資料時間 ${dateText(snapshot.generatedAt)}${late ? " · 更新延遲" : ""}`;
  if (refreshError) notice("剛才讀不到最新資料，畫面仍顯示上一份快照。", true);
  else if (late) notice("資料已超過 70 分鐘未更新，請確認採集排程。", true);
  else notice();
}

function render() {
  $("dashboard").hidden = !snapshot;
  if (!snapshot) return;
  updateStamp();
  const all = snapshot.carts.flatMap((cart) => cart.devices);
  $("metrics").replaceChildren(...[
    ["充電車", snapshot.carts.length], ["列管 iPad", all.length],
    ["待處理", all.filter(needsAttention).length], ["未回報", all.filter((device) => deviceState(device) === "stale").length],
  ].map(([label, value]) => {
    const tile = node("div", null, "metric");
    tile.append(node("span", label), node("strong", value));
    return tile;
  }));

  const cart = dataForSelection();
  $("all").setAttribute("aria-pressed", String(!cart));
  $("carts").replaceChildren(...snapshot.carts.map((item) => {
    const row = node("li");
    const button = node("button", null, "cart");
    button.type = "button";
    if (item.id === selected) button.setAttribute("aria-current", "true");
    const summary = node("span");
    summary.append(node("strong", item.label), node("small", `${item.devices.length} 台 · ${item.devices.filter(needsAttention).length} 待處理`));
    button.append(node("span", item.id, "cart-code"), summary);
    button.addEventListener("click", () => setCart(item.id, true));
    row.append(button);
    return row;
  }));
  $("selection-title").textContent = cart?.label ?? "全部充電車";
  $("selection-info").textContent = `${devicesForSelection().length} 台設備`;
  $("share").hidden = !cart;
  $("battery-tab").setAttribute("aria-pressed", String(!usage));
  $("usage-tab").setAttribute("aria-pressed", String(usage));
  $("battery-pane").hidden = usage;
  $("usage-pane").hidden = !usage;
  if (usage) renderUsage();
  else { renderShelves(cart); renderRows(); }
}

function batteryText(device) {
  return deviceState(device) === "stale" || device.battery === null ? "—" : `${device.battery}%`;
}

function renderShelves(cart) {
  const shelf = $("shelf");
  shelf.hidden = !cart;
  if (!cart) { shelf.replaceChildren(); return; }
  const devices = new Map(cart.devices.map((device) => [device.slot, device]));
  const slotCount = Math.max(standardCartSlots, ...devices.keys());
  const groups = Array.from({ length: Math.ceil(slotCount / slotsPerRow) }, (_, index) => {
    const first = index * slotsPerRow + 1;
    const last = Math.min(first + slotsPerRow - 1, slotCount);
    const level = slotCount === standardCartSlots ? (index === 0 ? "上層 " : "下層 ") : "";
    return { first, last, title: `${level}${first}–${last} 號` };
  });
  shelf.replaceChildren(...groups.map(({ first, last, title }) => {
    const block = node("section", null, "shelf-block");
    const grid = node("div", null, "shelf-grid");
    for (let slot = first; slot <= last; slot++) {
      const device = devices.get(slot);
      const tile = node(device ? "button" : "span", null, `slot ${device ? deviceState(device) : "vacant"}`);
      tile.append(node("span", String(slot).padStart(2, "0")), node("strong", device ? batteryText(device) : "空"));
      if (device) {
        tile.type = "button";
        tile.setAttribute("aria-label", `${device.code} ${stateLabels[deviceState(device)]} ${batteryText(device)}`);
        tile.addEventListener("click", () => showDevice(device));
      }
      grid.append(tile);
    }
    block.append(node("h3", title, "shelf-title"), grid);
    return block;
  }));
}

function showDevice(device) {
  $("device-title").textContent = device.code;
  $("device-info").replaceChildren(...[
    ["狀態", stateLabels[deviceState(device)]], ["電量", batteryText(device)],
    ["最後回報", dateText(device.reportedAt)], ["最後連線", dateText(device.contactAt)],
  ].flatMap(([label, value]) => [node("dt", label), node("dd", value)]));
  $("device").showModal();
}

function renderRows() {
  const filter = $("filter").value;
  const visible = devicesForSelection().filter((device) => filter === "all" || (filter === "attention" ? needsAttention(device) : deviceState(device) === "stale"));
  $("rows").replaceChildren(...visible.map((device) => {
    const row = node("tr");
    const cell = node("td");
    const code = node("button", device.code, "text-btn");
    code.type = "button";
    code.addEventListener("click", () => showDevice(device));
    cell.append(code);
    const status = node("td");
    const state = deviceState(device);
    status.append(node("span", stateLabels[state], `tag ${state}`));
    row.append(cell, status, node("td", batteryText(device)), node("td", dateText(device.reportedAt)));
    return row;
  }));
  $("empty").textContent = filter === "attention" ? "目前沒有待處理的 iPad。" : "此範圍沒有符合條件的設備。";
  $("empty").hidden = visible.length > 0;
}

function periodStart(period) {
  const offset = 8 * 3600000;
  const local = new Date(Date.parse(snapshot.generatedAt) + offset);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const today = Date.UTC(year, month, local.getUTCDate()) - offset;
  if (period === "week") return today - ((local.getUTCDay() + 6) % 7) * day;
  if (period === "month") return Date.UTC(year, month, 1) - offset;
  if (period === "term") return Date.UTC(month === 0 ? year - 1 : year, month === 0 || month >= 7 ? 7 : 1, 1) - offset;
  return today;
}

function renderUsage() {
  const start = periodStart($("period").value);
  const end = Date.parse(snapshot.generatedAt);
  const devices = devicesForSelection();
  const count = devices.filter((device) => [device.reportedAt, device.contactAt].some((date) => Date.parse(date) >= start && Date.parse(date) <= end)).length;
  const percent = devices.length ? Math.round(count / devices.length * 100) : 0;
  $("usage-pct").textContent = `${percent}%`;
  $("usage-count").textContent = `${count}／${devices.length} 台於期間內連線或回報`;
  $("usage-bar").value = percent;
}

function demoSnapshot() {
  const now = Date.now();
  const carts = ["A", "B", "C", "D", "E"].map((id, cartIndex) => ({
    id, label: `${id} 車`, devices: Array.from({ length: 24 + cartIndex }, (_, index) => {
      const slot = index + 1;
      const offset = (slot + cartIndex * 3) % 17;
      const age = offset < 13 ? (offset + 1) * 15 * 60000 : (offset - 11) * 2 * day;
      return { slot, code: `${id}${String(slot).padStart(2, "0")}`,
        battery: offset === 3 ? 12 : offset === 6 ? 38 : 66 + (slot * 7 + cartIndex * 2) % 35,
        reportedAt: new Date(now - age).toISOString(), contactAt: new Date(now - age + 60000).toISOString() };
    }),
  }));
  return { generatedAt: new Date(now).toISOString(), carts };
}

function validateSnapshot(value) {
  if (!value || !Number.isFinite(Date.parse(value.generatedAt)) || !Array.isArray(value.carts) || value.carts.length > 26) throw new Error("invalid snapshot");
  const ids = new Set();
  for (const cart of value.carts) {
    if (!cart || !/^[A-Z]$/.test(cart.id) || ids.has(cart.id) || typeof cart.label !== "string" || cart.label.length > 60 || !Array.isArray(cart.devices) || cart.devices.length > maxCartSlots) throw new Error("invalid cart");
    ids.add(cart.id);
    const slots = new Set();
    for (const device of cart.devices) {
      if (!device || !Number.isInteger(device.slot) || device.slot < 1 || device.slot > maxCartSlots || slots.has(device.slot) || device.code !== `${cart.id}${String(device.slot).padStart(2, "0")}` || (device.battery !== null && (!Number.isInteger(device.battery) || device.battery < 0 || device.battery > 100))) throw new Error("invalid device");
      slots.add(device.slot);
    }
  }
  return value;
}

function clearPrivateView() {
  snapshot = null;
  refreshError = false;
  $("dashboard").hidden = true;
  for (const id of ["carts", "metrics", "rows", "shelf", "device-info", "print-sheet"]) $(id).replaceChildren();
  for (const id of ["device-title", "selection-info", "usage-pct", "usage-count", "feedback"]) $(id).textContent = "";
  $("selection-title").textContent = "設備總覽";
  $("usage-bar").value = 0;
  $("print-sheet").hidden = true;
  $("feedback").hidden = true;
  if ($("device").open) $("device").close();
}

async function refresh() {
  if (config.mode === "demo") { snapshot = demoSnapshot(); setCart(hashCart(), false); return; }
  if (!account) return;
  const session = generation;
  const currentRequest = ++requestId;
  const isCurrent = () => session === generation && currentRequest === requestId;
  $("refresh").disabled = true;
  try {
    const token = await account.getIdToken();
    if (!isCurrent()) return;
    const project = encodeURIComponent(config.firebase.projectId);
    const response = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/monitoring/current`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (response.status === 403 || response.status === 401) {
      if (!isCurrent()) return;
      clearPrivateView();
      $("stamp").textContent = "目前帳號無法讀取資料。";
      notice("請用校方已核准的 Google 帳號登入。", true);
      return;
    }
    if (!response.ok) throw new Error(response.status === 404 ? "missing" : "request failed");
    const result = await response.json();
    if (!isCurrent()) return;
    snapshot = validateSnapshot(JSON.parse(result.fields.snapshot.stringValue));
    refreshError = false;
    setCart(hashCart(), false);
  } catch (error) {
    if (!isCurrent()) return;
    if (snapshot) { refreshError = true; updateStamp(); }
    else {
      $("stamp").textContent = "目前無法顯示設備資料。";
      notice(error.message === "missing" ? "還沒有同步快照，請聯絡資訊組。" : "資料讀取失敗，請稍後重新讀取。", true);
    }
  } finally {
    if (isCurrent()) $("refresh").disabled = false;
  }
}

async function startFirebase() {
  if (!Object.values(config.firebase).every(Boolean)) throw new Error("missing Firebase config");
  const [firebase, sdk] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js"),
  ]);
  const auth = sdk.getAuth(firebase.initializeApp(config.firebase));
  await sdk.setPersistence(auth, sdk.browserSessionPersistence);
  const button = $("auth");
  button.hidden = false;
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      if (auth.currentUser) {
        generation++;
        account = null;
        clearPrivateView();
        $("refresh").hidden = true;
        $("stamp").textContent = "正在登出…";
        await sdk.signOut(auth);
      } else await sdk.signInWithPopup(auth, new sdk.GoogleAuthProvider());
    } catch {
      notice(auth.currentUser ? "登出未完成，請再試一次或關閉此分頁。" : "登入未完成，請確認瀏覽器允許登入視窗後再試。", true);
    } finally { button.disabled = false; }
  });
  sdk.onAuthStateChanged(auth, (user) => {
    generation++;
    account = user;
    clearPrivateView();
    notice();
    $("refresh").hidden = !user;
    $("refresh").disabled = false;
    button.textContent = user ? "登出" : "使用 Google 登入";
    $("stamp").textContent = user ? "正在讀取校內看板…" : "請用校方核准的 Google 帳號登入。";
    if (user) refresh();
  });
}

function feedback(text) {
  clearTimeout(feedbackTimer);
  $("feedback").textContent = text;
  $("feedback").hidden = false;
  feedbackTimer = setTimeout(() => { $("feedback").hidden = true; }, 3200);
}

async function copy(text, success) {
  try { await navigator.clipboard.writeText(text); feedback(success); }
  catch { feedback("無法複製，請確認瀏覽器的剪貼簿權限。"); }
}

function patrolLines() {
  return devicesForSelection().filter(needsAttention).map((device) => `${device.code}　${batteryText(device)}　${stateLabels[deviceState(device)]}`);
}

function preparePrint() {
  if (!snapshot) return;
  const lines = patrolLines();
  const list = node("ul");
  list.append(...lines.map((line) => node("li", `□ ${line}`)));
  const container = $("print-sheet");
  container.replaceChildren(node("h2", `${dataForSelection()?.label ?? "全部充電車"}巡車單`), node("p", `資料時間 ${dateText(snapshot.generatedAt)}`), lines.length ? list : node("p", "目前沒有待處理的 iPad。"));
  container.hidden = false;
}

$("all").addEventListener("click", () => setCart(null, true));
$("refresh").addEventListener("click", refresh);
$("filter").addEventListener("change", renderRows);
$("period").addEventListener("change", renderUsage);
$("battery-tab").addEventListener("click", () => { usage = false; render(); });
$("usage-tab").addEventListener("click", () => { usage = true; render(); });
$("print").addEventListener("click", () => { preparePrint(); window.print(); });
$("copy").addEventListener("click", () => {
  const lines = patrolLines();
  if (lines.length) copy(lines.join("\n"), "已複製待處理清單。");
  else feedback("目前沒有可複製的待處理設備。");
});
$("share").addEventListener("click", () => copy(`${location.origin}${location.pathname}#cart-${selected}`, "已複製看板連結。"));
window.addEventListener("hashchange", () => setCart(hashCart(), false));
window.addEventListener("beforeprint", preparePrint);
window.addEventListener("afterprint", () => { $("print-sheet").replaceChildren(); $("print-sheet").hidden = true; });
setInterval(updateStamp, 30000);
if (config.mode === "demo") {
  $("mode").hidden = false;
  $("refresh").hidden = false;
  refresh();
} else if (config.mode === "firebase") {
  startFirebase().catch(() => { $("stamp").textContent = "登入服務無法啟動。"; notice("請聯絡資訊組確認 Firebase 設定。", true); });
  setInterval(refresh, 5 * 60000);
} else {
  $("stamp").textContent = "看板模式設定錯誤。";
  notice("請聯絡資訊組確認看板設定。", true);
}
