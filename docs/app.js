import { config } from "./config.js";

const $ = (id) => document.getElementById(id);
const timeZone = "Asia/Taipei";
const day = 24 * 3600000;
const maxCartSlots = 99;
const dateFormat = new Intl.DateTimeFormat("zh-TW", { timeZone, dateStyle: "short", timeStyle: "short" });
const stateLabels = { normal: "正常", low: "低電量", critical: "電量危急", stale: "未回報", unknown: "無電量" };
const usageLabels = { today: "當天", week: "當週", month: "當月", older: "較早", none: "無紀錄" };
let snapshot = null;
let selected = null;
let usage = false;
let activeFilter = "all";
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

function setCart(key, updateHash, jump = false) {
  selected = snapshot?.carts.some((cart) => cart.id === key) ? key : null;
  if (updateHash) history.replaceState(null, "", selected ? `#cart-${selected}` : "#all");
  updateSelection();
  if (usage) renderUsage();
  if (jump && selected) {
    if (!usage && activeFilter !== "all") filterFleet("all", false);
    const heading = $(`${usage ? "usage-cart" : "cart"}-${selected}`);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }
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
  setSummary("attention", all.filter(needsAttention).length);
  setSummary("stale", all.filter((device) => deviceState(device) === "stale").length);
  $("device-count").textContent = all.length;
  $("cart-count").textContent = `${snapshot.carts.length} 輛充電車`;

  const options = [node("option", "全部充電車"), ...orderedCarts().map((cart) => {
    const option = node("option", cart.label);
    option.value = cart.id;
    return option;
  })];
  options[0].value = "";
  $("cart-select").replaceChildren(...options);
  if (!dataForSelection()) selected = null;
  updateSelection();
  renderView();
}

function setSummary(type, count) {
  $(`${type}-count`).textContent = count;
  $(`alert-${type}`).classList.toggle("quiet", count === 0);
}

function orderedCarts() {
  return [...snapshot.carts].sort((a, b) => a.id.localeCompare(b.id));
}

function updateSelection() {
  $("cart-select").value = selected ?? "";
  const cart = dataForSelection();
  $("share").hidden = !cart;
  $("print").setAttribute("aria-label", `列印${cart?.label ?? "全部充電車"}巡車單`);
  $("copy").setAttribute("aria-label", `複製${cart?.label ?? "全部充電車"}待處理清單`);
  document.querySelectorAll(".cart-card").forEach((card) => card.classList.toggle("current", card.dataset.cart === selected));
  if (!usage && $("patrol").open) renderRows();
}

function renderView() {
  $("battery-tab").setAttribute("aria-pressed", String(!usage));
  $("usage-tab").setAttribute("aria-pressed", String(usage));
  $("alert-attention").setAttribute("aria-pressed", String(!usage && activeFilter === "attention"));
  $("alert-stale").setAttribute("aria-pressed", String(!usage && activeFilter === "stale"));
  $("battery-pane").hidden = usage;
  $("usage-pane").hidden = !usage;
  if (usage) {
    $("gallery-status").textContent = "最後連線時間 · 依車號排列";
    renderUsage();
  } else renderFleet();
}

function filterFleet(filter, focus = true) {
  activeFilter = filter;
  usage = false;
  renderView();
  if (focus) $("fleet-heading").focus();
}

function batteryText(device) {
  return deviceState(device) === "stale" || device.battery === null ? "—" : `${device.battery}%`;
}

function matchesFilter(device, filter) {
  return filter === "all" || (filter === "attention" ? needsAttention(device) : deviceState(device) === "stale");
}

function renderFleet() {
  const focusedSlot = document.activeElement?.classList.contains("slot") ? document.activeElement.id : "";
  const cards = [];
  let visibleCount = 0;
  for (const cart of orderedCarts()) {
    const devices = cart.devices.filter((device) => matchesFilter(device, activeFilter)).sort((a, b) => a.slot - b.slot);
    if (activeFilter !== "all" && !devices.length) continue;
    visibleCount += devices.length;
    cards.push(cartCard(cart, devices));
  }
  $("fleet").replaceChildren(...cards);
  if (focusedSlot) $(focusedSlot)?.focus({ preventScroll: true });
  $("show-all").hidden = activeFilter === "all";
  const label = { all: "全部設備", attention: "待處理", stale: "未回報" }[activeFilter];
  $("gallery-status").textContent = `${label} · ${visibleCount} 台`;
  $("fleet-empty").textContent = activeFilter === "all" ? "目前沒有充電車資料。" : `目前沒有${label}的 iPad。`;
  $("fleet-empty").hidden = cards.length > 0;
}

function cartCard(cart, devices, connectionPeriods = null) {
  const card = node("section", null, `cart-card${cart.id === selected ? " current" : ""}`);
  card.dataset.cart = cart.id;
  const heading = node("h3", cart.label);
  heading.id = `${connectionPeriods ? "usage-cart" : "cart"}-${cart.id}`;
  heading.tabIndex = -1;
  card.setAttribute("aria-labelledby", heading.id);
  const title = node("header", null, "cart-head");
  const count = devices.length === cart.devices.length ? `${devices.length} 台` : `${devices.length}／${cart.devices.length} 台`;
  title.append(heading, node("span", count, "cart-count"));
  const grid = node("div", null, "slot-grid");
  grid.append(...devices.map((device) => connectionPeriods ? connectionTile(device, connectionPeriods) : deviceTile(device)));
  card.append(title, devices.length ? grid : node("p", "這台車目前沒有設備。", "empty"));
  return card;
}

function connectionTime(device, end) {
  const stamp = typeof device.contactAt === "string" ? Date.parse(device.contactAt) : NaN;
  return stamp <= end ? stamp : NaN;
}

function connectionTile(device, { today, week, month, end }) {
  const stamp = connectionTime(device, end);
  const status = !Number.isFinite(stamp) ? "none" : stamp >= today ? "today" : stamp >= week ? "week" : stamp >= month ? "month" : "older";
  const tile = node("button", null, `slot usage-${status}`);
  tile.type = "button";
  tile.id = `connection-${device.code}`;
  tile.setAttribute("aria-label", `${device.code} ${usageLabels[status]} · 最後連線 ${dateText(device.contactAt)}`);
  tile.append(node("span", device.code), node("strong", usageLabels[status]));
  tile.addEventListener("click", () => showDevice(device));
  return tile;
}

function deviceTile(device) {
  const state = deviceState(device);
  const tile = node("button", null, `slot ${state}`);
  tile.id = `slot-${device.code}`;
  tile.type = "button";
  const charge = state === "stale" || state === "unknown" ? stateLabels[state] : batteryText(device);
  tile.setAttribute("aria-label", `${device.code} ${stateLabels[state]} ${batteryText(device)}`);
  tile.append(node("span", device.code), node("strong", charge));
  if (state !== "stale" && state !== "unknown") {
    const meter = node("meter");
    meter.max = 100;
    meter.value = device.battery;
    meter.setAttribute("aria-hidden", "true");
    tile.append(meter);
  }
  tile.addEventListener("click", () => showDevice(device));
  return tile;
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
  const visible = devicesForSelection().filter((device) => matchesFilter(device, filter));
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
  const count = devices.filter((device) => connectionTime(device, end) >= start).length;
  const percent = devices.length ? Math.round(count / devices.length * 100) : 0;
  $("usage-pct").textContent = `${percent}%`;
  $("usage-count").textContent = `${dataForSelection()?.label ?? "全部充電車"} · ${count}／${devices.length} 台於期間內連線`;
  $("usage-bar").value = percent;
  const periods = { today: periodStart("today"), week: periodStart("week"), month: periodStart("month"), end };
  const focused = document.activeElement?.id?.startsWith("connection-") ? document.activeElement.id : "";
  const cards = orderedCarts().map((cart) => cartCard(cart, [...cart.devices].sort((a, b) => a.slot - b.slot), periods));
  $("usage-fleet").replaceChildren(...cards);
  if (focused) $(focused)?.focus({ preventScroll: true });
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
  selected = null;
  activeFilter = "all";
  usage = false;
  refreshError = false;
  $("dashboard").hidden = true;
  for (const id of ["cart-select", "fleet", "usage-fleet", "rows", "device-info", "print-sheet"]) $(id).replaceChildren();
  for (const id of ["attention-count", "stale-count", "device-count", "cart-count", "gallery-status", "device-title", "usage-pct", "usage-count", "feedback"]) $(id).textContent = "";
  for (const id of ["copy", "print"]) $(id).removeAttribute("aria-label");
  $("usage-bar").value = 0;
  $("patrol").open = false;
  $("share").hidden = true;
  $("print-sheet").hidden = true;
  $("feedback").hidden = true;
  if ($("device").open) $("device").close();
}

function displaySnapshot(next) {
  const first = !snapshot;
  snapshot = next;
  if (first) selected = hashCart();
  render();
  if (first && selected) $(`cart-${selected}`)?.scrollIntoView({ block: "start" });
}

async function refresh() {
  if (config.mode === "demo") { displaySnapshot(demoSnapshot()); return; }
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
    const next = validateSnapshot(JSON.parse(result.fields.snapshot.stringValue));
    refreshError = false;
    displaySnapshot(next);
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

function startDashboard() {
  // GitHub Pages does not provide a frame-ancestors response header.
  if (window.self !== window.top) {
    document.body.replaceChildren(node("p", "請在瀏覽器分頁直接開啟看板。", "notice"));
    return;
  }

  if (location.hostname === "bigcloudly.github.io" && /^\/iPad_Monitor(?:\/index\.html|\/)?$/i.test(location.pathname)) {
    const destination = new URL("https://ipadmonitor-53401.web.app/");
    const cart = hashCart();
    if (cart) destination.hash = `cart-${cart}`;
    location.replace(destination);
    return;
  }

  $("cart-select").addEventListener("change", (event) => setCart(event.target.value, true, true));
  $("refresh").addEventListener("click", refresh);
  $("filter").addEventListener("change", renderRows);
  $("patrol").addEventListener("toggle", () => { if (snapshot && $("patrol").open) renderRows(); });
  $("period").addEventListener("change", renderUsage);
  $("alert-attention").addEventListener("click", () => filterFleet(!usage && activeFilter === "attention" ? "all" : "attention"));
  $("alert-stale").addEventListener("click", () => filterFleet(!usage && activeFilter === "stale" ? "all" : "stale"));
  $("show-all").addEventListener("click", () => filterFleet("all"));
  $("battery-tab").addEventListener("click", () => { usage = false; renderView(); });
  $("usage-tab").addEventListener("click", () => { usage = true; renderView(); });
  $("print").addEventListener("click", () => { preparePrint(); window.print(); });
  $("copy").addEventListener("click", () => {
    const lines = patrolLines();
    if (lines.length) copy(lines.join("\n"), "已複製待處理清單。");
    else feedback("目前沒有可複製的待處理設備。");
  });
  $("share").addEventListener("click", () => copy(`${location.origin}${location.pathname}#cart-${selected}`, "已複製看板連結。"));
  window.addEventListener("hashchange", () => {
    if (!snapshot || location.hash === "#main") return;
    filterFleet("all", false);
    setCart(hashCart(), false, true);
  });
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
}

startDashboard();
