// Stakeholder dashboard.
// Pick a role (a real on-chain account), and the page shows only the actions that
// role is meant to perform. Every action is a signed transaction; the contract,
// not the UI, enforces the rules, so "Allow invalid choices" lets you watch it refuse.
import {
  init, contractsFor, loadBatch, renderTempChart, statusBadge, whoHtml, roleNameOf, decodeError,
  allInterfaces, short, esc, fmtTime, fmtTemp, STATUS, ROLE_COLORS, LOGO,
} from "./common.js";

const { ethers } = window;
const ROLE_ORDER = ["Manufacturer", "Distributor", "Pharmacy", "Regulator", "Oracle"];
const ROLE_BLURB = {
  Manufacturer: "Registers batches, sets the safe temperature range, ships to a distributor.",
  Distributor: "Accepts custody, logs storage, ships on to a pharmacy.",
  Pharmacy: "Accepts custody and dispenses to patients.",
  Regulator: "Approves or recalls batches and grants roles.",
  Oracle: "IoT sensor gateway: posts temperature readings.",
};
const SAMPLE_CERT = "Certificate of Analysis\nProduct: Insulin Glargine 100 units/mL\nAssay: 99.2% (spec 95-105%)\nSterility: Pass";

const state = { role: "Manufacturer", signer: null, me: null, batches: [], selected: null, allowInvalid: false, lastLogBlock: -1, mm: false };
let dep, provider, read;

// ------------------------------------------------------------------ boot
(async function boot() {
  document.getElementById("logo").innerHTML = LOGO;
  try {
    ({ dep, provider, read } = await init());
  } catch (e) {
    document.querySelector(".layout").innerHTML = `<div class="card"><h2>Cannot load deployment</h2><p class="muted">${esc(e.message)}</p>
      <p>Start the chain with <code>npx hardhat node</code>, then <code>npm run deploy:local</code>.</p></div>`;
    return;
  }
  renderRoles();
  renderContracts();
  await selectRole(state.role);
  document.getElementById("mm").onclick = connectMetaMask;
  await refresh();
  provider.on("block", () => refresh().catch(console.error));
})();

// ------------------------------------------------------------------ roles / signer
function renderRoles() {
  document.getElementById("roles").innerHTML = ROLE_ORDER.map((r) => `
    <button class="role-btn" data-role="${r}" aria-pressed="false">
      <span class="swatch" style="background:${ROLE_COLORS[r]}"></span><b>${r}</b>
      <span class="mono">${short(dep.accounts[r])}</span>
    </button>`).join("");
  document.querySelectorAll(".role-btn").forEach((b) => (b.onclick = () => selectRole(b.dataset.role)));
}

async function selectRole(role) {
  state.role = role;
  state.mm = false;
  state.me = dep.accounts[role];
  // Locally the Hardhat node holds every role's key. On a public testnet it does
  // not, so the buttons only preview a role and signing goes through MetaMask.
  const local = dep.network === "localhost" || dep.network === "hardhat";
  state.signer = local ? await provider.getSigner(state.me) : null;
  if (!local) toast(`Previewing ${role}`, "On a public testnet, connect MetaMask with this role's wallet to send transactions.");
  document.querySelectorAll(".role-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.role === role)));
  document.getElementById("mm").textContent = "Connect MetaMask";
  renderActions();
}

async function connectMetaMask() {
  if (!window.ethereum) return toast("MetaMask not found", "Install the extension or use the built-in demo accounts.", true);
  try {
    const bp = new ethers.BrowserProvider(window.ethereum);
    await bp.send("eth_requestAccounts", []);
    const net = await bp.getNetwork();
    if (Number(net.chainId) !== dep.chainId) {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + dep.chainId.toString(16) }] });
    }
    state.signer = await bp.getSigner();
    state.me = await state.signer.getAddress();
    state.mm = true;
    const roleId = await read.roles.roleOf(state.me);
    const names = { [await read.roles.MANUFACTURER_ROLE()]: "Manufacturer", [await read.roles.DISTRIBUTOR_ROLE()]: "Distributor",
      [await read.roles.PHARMACY_ROLE()]: "Pharmacy", [await read.roles.REGULATOR_ROLE()]: "Regulator", [await read.roles.ORACLE_ROLE()]: "Oracle" };
    state.role = names[roleId] || "None";
    document.querySelectorAll(".role-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.role === state.role)));
    document.getElementById("mm").textContent = `MetaMask ${short(state.me)}`;
    toast("Wallet connected", `${short(state.me)} has role: ${state.role}`);
    renderActions();
  } catch (e) {
    toast("MetaMask", decodeError(e), true);
  }
}

function renderContracts() {
  document.getElementById("contracts").innerHTML = Object.entries(dep.contracts).map(([n, c]) =>
    `<div class="kv" style="margin-bottom:8px"><span>${n}</span><span class="mono">${esc(c.address)}</span></div>`).join("");
}

// ------------------------------------------------------------------ data refresh
async function refresh() {
  const [count, block] = await Promise.all([read.registry.batchCount(), provider.getBlockNumber()]);
  const net = document.getElementById("net");
  net.classList.remove("off");
  net.lastElementChild.textContent = `${dep.network} · chain ${dep.chainId}`;
  document.getElementById("block").textContent = `block ${block}`;
  state.batches = await Promise.all(Array.from({ length: Number(count) }, (_, i) => loadBatch(i + 1)));
  renderBatches();
  renderActions(true);
  if (state.selected) renderDetail(state.batches.find((d) => d.id === state.selected));
  await pullLogs(block);
}

// ------------------------------------------------------------------ batch table
function renderBatches() {
  document.getElementById("batch-count").textContent = `${state.batches.length} on-chain`;
  const tb = document.getElementById("batches");
  if (!state.batches.length) { tb.innerHTML = `<tr><td colspan="7" class="empty">No batches yet. Act as Manufacturer and register one.</td></tr>`; return; }
  tb.innerHTML = state.batches.map((d) => `
    <tr data-id="${d.id}" class="${d.id === state.selected ? "selected" : ""}">
      <td class="mono">${d.id}</td>
      <td><b>${esc(d.b.drugName)}</b><div class="small muted">${esc(d.b.lotNumber)}</div></td>
      <td>${statusBadge(d.b.status)}</td>
      <td>${whoHtml(d.b.currentHolder)}</td>
      <td>${whoHtml(d.b.pendingRecipient)}</td>
      <td>${d.rec.recalled ? '<span class="badge bad">✕ Recalled</span>' : d.rec.approved ? '<span class="badge good">✓ Approved</span>' : '<span class="badge">… Pending</span>'}</td>
      <td>${d.safe ? '<span class="badge good">✓ Safe</span>' : '<span class="badge bad">✕ Unsafe</span>'}</td>
    </tr>`).join("");
  tb.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => {
    state.selected = Number(tr.dataset.id);
    renderBatches();
    renderDetail(state.batches.find((d) => d.id === state.selected));
  }));
}

// ------------------------------------------------------------------ selected batch
function renderDetail(d) {
  const el = document.getElementById("detail");
  if (!d) return;
  const verifyUrl = `${location.origin}/verify.html?batch=${d.id}`;
  el.innerHTML = `
    <div class="card-head"><h2>Batch #${d.id} · ${esc(d.b.drugName)}</h2>${statusBadge(d.b.status)}</div>
    <div class="detail-grid">
      <div class="kv"><span>Lot</span><span>${esc(d.b.lotNumber)}</span></div>
      <div class="kv"><span>Manufacturer</span><span>${whoHtml(d.b.manufacturer)}</span></div>
      <div class="kv"><span>Expiry</span><span>${new Date(Number(d.b.expiryDate) * 1000).toLocaleDateString()}</span></div>
      <div class="kv"><span>Safe range</span><span>${d.range.set ? `${fmtTemp(d.range.minTemp)} – ${fmtTemp(d.range.maxTemp)}` : "not set"}</span></div>
      <div class="kv"><span>Certificate hash</span><span class="mono" title="${d.b.certificateHash}">${d.b.certificateHash.slice(0, 18)}…</span></div>
      <div class="kv"><span>Consumer page</span><span><a href="${verifyUrl}" target="_blank" rel="noopener">verify.html?batch=${d.id} ↗</a></span></div>
    </div>
    <div class="split">
      <div><h3 style="margin-bottom:10px">Custody trail (on-chain)</h3><ul class="timeline">${d.trail.map(trailItem).join("")}</ul></div>
      <div><h3 style="margin-bottom:10px">Temperature, ${d.readings.length} reading${d.readings.length === 1 ? "" : "s"}</h3><div class="chart" id="chart"></div></div>
    </div>`;
  renderTempChart(document.getElementById("chart"), d.readings, d.range);
}

function trailItem(t) {
  const s = STATUS[Number(t.status)];
  const cls = s === "Compromised" || s === "Recalled" ? "bad" : s === "Dispensed" ? "good" : "";
  const text = {
    Created: `Registered by ${whoHtml(t.to)}`,
    Shipped: `${whoHtml(t.from)} → ${whoHtml(t.to)}`,
    Received: `Accepted by ${whoHtml(t.to)}`,
    Stored: `Stored by ${whoHtml(t.to)}`,
    Dispensed: `Dispensed by ${whoHtml(t.from)}`,
    Compromised: `Flagged by ColdChainMonitor (held by ${whoHtml(t.to)})`,
    Recalled: `Recalled by Regulator (held by ${whoHtml(t.to)})`,
  }[s];
  return `<li class="${cls}"><span class="node"></span><div class="t-title">${s}</div><div class="small">${text}</div><div class="t-sub">${fmtTime(t.timestamp)}</div></li>`;
}

// ------------------------------------------------------------------ actions per role
const me = () => state.me?.toLowerCase();
const is = (a) => a?.toLowerCase() === me();
const st = (d) => STATUS[Number(d.b.status)];
const frozen = (d) => ["Dispensed", "Compromised", "Recalled"].includes(st(d));

/** Each action: which batches it applies to, its inputs, and the contract call. */
function actionsFor(role) {
  const recipients = ["Distributor", "Pharmacy"].filter((r) => r !== role);
  const shipFilter = (d) => is(d.b.currentHolder) && ["Created", "Received", "Stored"].includes(st(d));
  const ship = { title: "Ship batch", fn: "shipBatch", help: "Offer the batch to the next party. They must accept it.", batch: shipFilter,
    fields: [{ name: "to", label: "Recipient", type: "select", options: recipients }],
    run: (c, v) => c.registry.shipBatch(v.batch, dep.accounts[v.to]) };
  const accept = { title: "Accept custody", fn: "acceptCustody", help: "Only the named recipient can accept.", batch: (d) => is(d.b.pendingRecipient) && st(d) === "Shipped",
    run: (c, v) => c.registry.acceptCustody(v.batch) };
  const store = { title: "Log storage", fn: "logStorage", help: "Record where the batch is held.", batch: (d) => is(d.b.currentHolder) && st(d) === "Received",
    fields: [{ name: "location", label: "Location", value: role === "Pharmacy" ? "Tempe Pharmacy fridge #2" : "Phoenix Cold Storage A" }],
    run: (c, v) => c.registry.logStorage(v.batch, v.location) };

  switch (role) {
    case "Manufacturer": return [
      { title: "Register batch", fn: "registerBatch", help: "Certificate is hashed in the browser; only the hash goes on-chain.",
        fields: [
          { name: "drug", label: "Drug name", value: "Insulin Glargine" },
          { name: "lot", label: "Lot number", value: `LOT-${new Date().getFullYear()}-${String(state.batches.length + 1).padStart(3, "0")}` },
          { name: "expiry", label: "Expiry", type: "date", value: new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10) },
          { name: "cert", label: "Certificate (hashed with keccak256)", type: "textarea", value: SAMPLE_CERT },
        ],
        run: (c, v) => c.registry.registerBatch(v.drug, v.lot, Math.floor(new Date(v.expiry).getTime() / 1000), ethers.id(v.cert), "") },
      { title: "Set safe range", fn: "setTempRange", help: "Once per batch. Readings outside it flag the batch.", batch: (d) => is(d.b.manufacturer) && !d.range.set && !frozen(d),
        fields: [{ name: "min", label: "Min °C", type: "number", value: "2.0", row: 1 }, { name: "max", label: "Max °C", type: "number", value: "8.0", row: 1 }],
        run: (c, v) => c.monitor.setTempRange(v.batch, Math.round(v.min * 10), Math.round(v.max * 10)) },
      ship,
    ];
    case "Distributor": return [accept, store, ship];
    case "Pharmacy": return [accept, store,
      { title: "Dispense", fn: "markDispensed", help: "Final step: the medicine reaches a patient.", batch: (d) => is(d.b.currentHolder) && ["Received", "Stored"].includes(st(d)),
        run: (c, v) => c.registry.markDispensed(v.batch) }];
    case "Regulator": return [
      { title: "Approve batch", fn: "approveBatch", help: "Release sign-off. Report hash points to the document.", batch: (d) => !d.rec.approved && !d.rec.recalled,
        fields: [{ name: "report", label: "Release report", type: "textarea", value: "Release report: batch meets specification." }],
        run: (c, v) => c.compliance.approveBatch(v.batch, ethers.id(v.report)) },
      { title: "Recall batch", fn: "recallBatch", help: "Permanent. Freezes the batch everywhere.", danger: true, batch: (d) => !d.rec.recalled,
        fields: [{ name: "reason", label: "Reason", value: "Contamination found at plant" }],
        run: (c, v) => c.compliance.recallBatch(v.batch, v.reason, ethers.id(v.reason)) },
      { title: "Grant role", fn: "grantRole", help: "Onboard a new stakeholder wallet.",
        fields: [{ name: "addr", label: "Address", value: "" }, { name: "role", label: "Role", type: "select", options: ["Manufacturer", "Distributor", "Pharmacy", "Oracle"] }],
        run: async (c, v) => c.roles.grantRole(await read.roles[v.role.toUpperCase() + "_ROLE"](), v.addr) },
    ];
    case "Oracle": return [
      { title: "Post reading", fn: "recordReading", help: "What the IoT gateway sends. Payload hash anchors the full sensor record.", batch: (d) => d.range.set && !frozen(d),
        fields: [{ name: "temp", label: "Temperature °C", type: "number", value: "5.0" }],
        quick: [["Normal 5.0 °C", { temp: "5.0" }], ["Breach 12.4 °C", { temp: "12.4" }]],
        run: (c, v) => c.monitor.recordReading(v.batch, Math.round(v.temp * 10), Math.floor(Date.now() / 1000),
          ethers.id(JSON.stringify({ batch: v.batch, temp: v.temp, sensor: "DASHBOARD", t: Date.now() }))) },
    ];
    default: return [];
  }
}

function renderActions(keepInputs = false) {
  const wrap = document.getElementById("actions");
  // Do not wipe what the user is typing when a new block arrives.
  if (keepInputs && wrap.contains(document.activeElement) && document.activeElement.tagName !== "BUTTON") return;
  const prev = keepInputs ? Object.fromEntries([...wrap.querySelectorAll("[data-key]")].map((i) => [i.dataset.key, i.value])) : {};

  document.getElementById("actions-title").innerHTML = `Actions as <span style="color:${ROLE_COLORS[state.role] || "inherit"}">${state.role}</span>`;
  document.getElementById("actions-sub").innerHTML = `${esc(ROLE_BLURB[state.role] || "This wallet has no PharmaTrace role.")}
    <label style="margin-left:10px"><input type="checkbox" id="invalid" ${state.allowInvalid ? "checked" : ""} style="width:auto;vertical-align:middle"> Allow invalid choices</label>`;
  document.getElementById("invalid").onchange = (e) => { state.allowInvalid = e.target.checked; renderActions(); };

  const acts = actionsFor(state.role);
  wrap.innerHTML = acts.map((a, ai) => {
    let batchSel = "";
    if (a.batch) {
      const list = state.batches.filter((d) => state.allowInvalid || a.batch(d));
      if (!list.length) return `<div class="action"><h4>${a.title} <code>${a.fn}</code></h4><p>${a.help}</p><p class="empty">No eligible batch right now.</p></div>`;
      batchSel = `<label class="field">Batch<select data-key="${ai}.batch">${list.map((d) => `<option value="${d.id}" ${d.id === state.selected ? "selected" : ""}>#${d.id} ${esc(d.b.drugName)} · ${st(d)}</option>`).join("")}</select></label>`;
    }
    const fields = (a.fields || []).map((f) => {
      const key = `${ai}.${f.name}`, val = prev[key] ?? f.value ?? "";
      if (f.type === "select") return `<label class="field">${f.label}<select data-key="${key}">${f.options.map((o) => `<option ${o === val ? "selected" : ""}>${o}</option>`).join("")}</select></label>`;
      if (f.type === "textarea") return `<label class="field">${f.label}<textarea data-key="${key}">${esc(val)}</textarea></label>`;
      return `<label class="field">${f.label}<input data-key="${key}" type="${f.type === "number" ? "number" : f.type || "text"}" ${f.type === "number" ? 'step="0.1"' : ""} value="${esc(val)}"></label>`;
    });
    // Put paired fields (row: 1) side by side.
    const rowed = (a.fields || []).some((f) => f.row) ? `<div class="row2">${fields.join("")}</div>` : fields.join("");
    const quick = (a.quick || []).map(([label], qi) => `<button class="btn ${qi ? "danger" : "ghost"}" data-quick="${ai}.${qi}">${label}</button>`).join("");
    return `<div class="action"><h4>${a.title} <code>${a.fn}()</code></h4><p>${a.help}</p>${batchSel}${rowed}
      <div class="btn-row">${quick || `<button class="btn ${a.danger ? "danger" : ""}" data-run="${ai}">${a.title}</button>`}</div></div>`;
  }).join("") || `<p class="empty">No actions for this wallet.</p>`;

  wrap.querySelectorAll("[data-run]").forEach((b) => (b.onclick = () => submit(acts[b.dataset.run], Number(b.dataset.run), b)));
  wrap.querySelectorAll("[data-quick]").forEach((b) => (b.onclick = () => {
    const [ai, qi] = b.dataset.quick.split(".").map(Number);
    Object.entries(acts[ai].quick[qi][1]).forEach(([k, v]) => { const i = wrap.querySelector(`[data-key="${ai}.${k}"]`); if (i) i.value = v; });
    submit(acts[ai], ai, b);
  }));
}

async function submit(action, ai, btn) {
  const wrap = document.getElementById("actions");
  const v = {};
  wrap.querySelectorAll(`[data-key^="${ai}."]`).forEach((i) => (v[i.dataset.key.split(".")[1]] = i.value));
  if (v.batch) v.batch = Number(v.batch);
  if (!state.signer) return toast("No signer", "Connect MetaMask to send transactions on this network.", true);
  btn.disabled = true;
  try {
    const tx = await action.run(contractsFor(state.signer), v);
    const r = await tx.wait();
    toast(`${action.fn}() confirmed`, `block ${r.blockNumber} · gas ${r.gasUsed} · tx ${r.hash.slice(0, 12)}…`);
    if (v.batch) state.selected = v.batch;
    await refresh();
    renderActions();
  } catch (e) {
    toast(`${action.fn}() reverted`, decodeError(e), true);
  } finally {
    btn.disabled = false;
  }
}

// ------------------------------------------------------------------ audit log
async function pullLogs(latest) {
  if (latest <= state.lastLogBlock) return;
  const from = state.lastLogBlock + 1;
  const logs = await provider.getLogs({ address: Object.values(dep.contracts).map((c) => c.address), fromBlock: from, toBlock: latest });
  const ifaces = allInterfaces();
  const ul = document.getElementById("log");
  const fresh = state.lastLogBlock >= 0;
  for (const log of logs) {
    let ev = null;
    for (const i of ifaces) { try { ev = i.parseLog(log); } catch { /* next */ } if (ev) break; }
    if (!ev || ev.name === "RoleAdminChanged") continue;
    const args = ev.fragment.inputs.map((inp, k) => `${inp.name}: ${fmtArg(ev.name, inp, ev.args[k])}`).join(" · ");
    const li = document.createElement("li");
    if (fresh) li.className = "fresh";
    li.innerHTML = `<span class="ev ${["BreachDetected", "BatchRecalled"].includes(ev.name) || (ev.name === "StatusForced") ? "bad" : ""}">${ev.name}</span>
      <span class="blk">#${log.blockNumber}</span><span class="args">${args}</span>`;
    ul.prepend(li);
  }
  state.lastLogBlock = latest;
}

function fmtArg(evName, inp, v) {
  if (inp.type === "address") return roleNameOf(v) || short(v);
  if (inp.name === "status") return STATUS[Number(v)];
  if (inp.name === "role") return roleLabel(v);
  if (inp.name === "temperature" || inp.name === "minTemp" || inp.name === "maxTemp") return fmtTemp(v);
  if (inp.type === "bytes32") return v.slice(0, 10) + "…";
  if (inp.name === "timestamp") return fmtTime(v);
  return esc(String(v));
}
const ROLE_IDS = Object.fromEntries(["MANUFACTURER", "DISTRIBUTOR", "PHARMACY", "REGULATOR", "ORACLE"].map((r) => [ethers.id(`${r}_ROLE`), r[0] + r.slice(1).toLowerCase()]));
const roleLabel = (id) => (id === ethers.ZeroHash ? "Admin" : ROLE_IDS[id] || id.slice(0, 10));

// ------------------------------------------------------------------ toasts
function toast(title, body, err = false) {
  const t = document.createElement("div");
  t.className = `toast ${err ? "err" : ""}`;
  const b = document.createElement("b"); b.textContent = (err ? "✕ " : "✓ ") + title;
  const s = document.createElement("span"); s.textContent = body;
  t.append(b, s);
  document.getElementById("toasts").append(t);
  setTimeout(() => t.remove(), err ? 7000 : 4500);
}
