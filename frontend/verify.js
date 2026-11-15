// Consumer verification page (what the QR code on a package opens).
// Read-only: one free view call, ComplianceRegistry.verifyForConsumer(), gives the
// verdict; the rest of the page explains it from the batch's on-chain history.
import { init, read, loadBatch, renderTempChart, statusBadge, verdictReasons, whoHtml, esc, fmtTime, fmtTemp, STATUS, LOGO } from "./common.js";

const ICON_OK = `<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="26" fill="var(--good)"/><path d="M16 29l8 8 16-17" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_BAD = `<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="26" fill="var(--critical)"/><path d="M19 19l18 18M37 19L19 37" stroke="#fff" stroke-width="5" stroke-linecap="round"/></svg>`;

const out = document.getElementById("result");
const input = document.getElementById("batch");

(async function boot() {
  document.getElementById("logo").innerHTML = LOGO;
  try { await init(); } catch (e) { out.innerHTML = `<div class="card"><b>Cannot reach the chain.</b><p class="muted">${esc(e.message)}</p></div>`; return; }
  const id = new URLSearchParams(location.search).get("batch");
  document.getElementById("lookup").onsubmit = (e) => { e.preventDefault(); check(input.value.trim()); };
  if (id) { input.value = id; check(id); }
})();

async function check(raw) {
  const id = Number(raw);
  history.replaceState(null, "", `?batch=${encodeURIComponent(raw)}`);
  if (!Number.isInteger(id) || id <= 0) { out.innerHTML = `<p class="empty">Enter a batch number like 1.</p>`; return; }
  out.innerHTML = `<p class="empty">Checking the blockchain…</p>`;

  const [exists] = await read.compliance.verifyForConsumer(id);
  if (!exists) {
    out.innerHTML = verdict(false, "Not found", ["This batch number is not registered. The package may be counterfeit."]);
    return;
  }
  const d = await loadBatch(id);
  const reasons = d.safe ? [] : verdictReasons(d);
  out.innerHTML = `
    ${verdict(d.safe, d.safe ? "Safe to use" : "Do not use", d.safe
      ? [`Approved by the regulator. Kept within ${fmtTemp(d.range.minTemp)} – ${fmtTemp(d.range.maxTemp)} for all ${d.readings.length} sensor readings.`]
      : reasons)}
    <div class="card">
      <div class="card-head"><h2>${esc(d.b.drugName)}</h2>${statusBadge(d.b.status)}</div>
      <div class="detail-grid">
        <div class="kv"><span>Batch</span><span>#${d.id}</span></div>
        <div class="kv"><span>Lot</span><span>${esc(d.b.lotNumber)}</span></div>
        <div class="kv"><span>Expiry</span><span>${new Date(Number(d.b.expiryDate) * 1000).toLocaleDateString()}</span></div>
        <div class="kv"><span>Made by</span><span>${whoHtml(d.b.manufacturer)}</span></div>
      </div>
    </div>
    <div class="card"><h3 style="margin-bottom:10px">Journey</h3><ul class="timeline">${d.trail.map((t) => {
      const s = STATUS[Number(t.status)];
      const cls = s === "Compromised" || s === "Recalled" ? "bad" : s === "Dispensed" ? "good" : "";
      return `<li class="${cls}"><span class="node"></span><div class="t-title">${s}</div><div class="small">${whoHtml(s === "Shipped" || s === "Dispensed" ? t.from : t.to)}${s === "Shipped" ? ` → ${whoHtml(t.to)}` : ""}</div><div class="t-sub">${fmtTime(t.timestamp)}</div></li>`;
    }).join("")}</ul></div>
    <div class="card"><h3 style="margin-bottom:10px">Temperature history</h3><div class="chart" id="chart"></div></div>
    <div class="card qr"><div id="qr"></div><div class="small"><b>Package QR code</b><div class="muted">Opens this page for batch #${d.id}. Anyone can check, with no app or wallet.</div></div></div>`;
  renderTempChart(document.getElementById("chart"), d.readings, d.range);
  if (window.QRCode) new window.QRCode(document.getElementById("qr"), { text: location.href, width: 112, height: 112 });
  else document.getElementById("qr").textContent = location.href;
}

function verdict(ok, title, lines) {
  return `<div class="verdict ${ok ? "safe" : "unsafe"}" role="status">${ok ? ICON_OK : ICON_BAD}
    <div><div class="v-title">${ok ? "✓" : "✕"} ${title}</div>
    ${lines.length ? `<ul class="reasons">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}</div></div>`;
}
