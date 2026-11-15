// Shared helpers for the dashboard and the consumer page.
// Loads deployment.json, builds read-only contract handles, decodes errors,
// and draws the temperature chart. ethers v6 is loaded globally from /vendor/ethers.js.
const { ethers } = window;

export const STATUS = ["Created", "Shipped", "Received", "Stored", "Dispensed", "Compromised", "Recalled"];
export const ROLE_COLORS = {
  Regulator: "var(--r-regulator)", Manufacturer: "var(--r-manufacturer)", Distributor: "var(--r-distributor)",
  Pharmacy: "var(--r-pharmacy)", Oracle: "var(--r-oracle)",
};

export let dep, provider, read;

/** Load addresses/ABIs and connect a read-only provider (no wallet needed). */
export async function init() {
  const res = await fetch("/deployment.json", { cache: "no-store" });
  if (!res.ok) throw new Error(await res.text());
  dep = await res.json();
  const rpc = dep.network === "localhost" || dep.network === "hardhat" ? "http://127.0.0.1:8545" : "https://rpc-amoy.polygon.technology";
  provider = new ethers.JsonRpcProvider(rpc, dep.chainId, { staticNetwork: true, pollingInterval: 1000 });
  read = contractsFor(provider);
  return { dep, provider, read };
}

/** Contract handles bound to a provider (reads) or signer (writes). */
export function contractsFor(runner) {
  const c = dep.contracts;
  return {
    roles: new ethers.Contract(c.RoleManager.address, c.RoleManager.abi, runner),
    registry: new ethers.Contract(c.BatchRegistry.address, c.BatchRegistry.abi, runner),
    monitor: new ethers.Contract(c.ColdChainMonitor.address, c.ColdChainMonitor.abi, runner),
    compliance: new ethers.Contract(c.ComplianceRegistry.address, c.ComplianceRegistry.abi, runner),
  };
}

export const allInterfaces = () => Object.values(read).map((x) => x.interface);
export const short = (a) => (a && a !== ethers.ZeroAddress ? a.slice(0, 6) + "…" + a.slice(-4) : "—");
export const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
export const fmtTime = (unix) => new Date(Number(unix) * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const fmtTemp = (tenths) => (Number(tenths) / 10).toFixed(1) + " °C";

/** Human name for an address if it is one of the known demo stakeholders. */
export function roleNameOf(addr) {
  if (!addr) return null;
  for (const [name, a] of Object.entries(dep.accounts)) if (a && a.toLowerCase() === addr.toLowerCase()) return name;
  for (const [name, c] of Object.entries(dep.contracts)) if (c.address.toLowerCase() === addr.toLowerCase()) return name;
  return null;
}
export function whoHtml(addr) {
  if (!addr || addr === ethers.ZeroAddress) return '<span class="muted">—</span>';
  const n = roleNameOf(addr);
  return n
    ? `<span class="who" title="${esc(addr)}"><i style="background:${ROLE_COLORS[n] || "var(--muted)"}"></i>${n}</span>`
    : `<span class="mono" title="${esc(addr)}">${short(addr)}</span>`;
}

/** Badge with icon + label; meaning never relies on color alone. */
export function statusBadge(status) {
  const s = STATUS[Number(status)];
  if (s === "Compromised" || s === "Recalled") return `<span class="badge bad">✕ ${s}</span>`;
  if (s === "Dispensed") return `<span class="badge good">✓ ${s}</span>`;
  if (s === "Shipped") return `<span class="badge warn">→ ${s}</span>`;
  return `<span class="badge">● ${s}</span>`;
}

/** Turn a revert into a readable reason (custom error name when possible). */
export function decodeError(e) {
  if (e?.revert?.name) return e.revert.name + (e.revert.args?.length ? `(${fmtErrArg(e.revert)})` : "");
  const data = e?.data || e?.info?.error?.data?.data || e?.info?.error?.data || e?.error?.data;
  if (typeof data === "string" && data.startsWith("0x")) {
    for (const iface of allInterfaces()) {
      try { const p = iface.parseError(data); if (p) return p.name + (p.args.length ? `(${fmtErrArg(p)})` : ""); } catch { /* next */ }
    }
  }
  const m = /custom error '([^']+)'/.exec(e?.message || "");
  if (m) return m[1];
  if (e?.code === "ACTION_REJECTED") return "rejected in wallet";
  return e?.shortMessage || e?.reason || e?.message || String(e);
}
function fmtErrArg(p) {
  return p.name === "BadStatus" ? STATUS[Number(p.args[0])] : p.args.map(String).join(", ");
}

/** Everything the UI shows about one batch, in one call. */
export async function loadBatch(id) {
  const [b, trail, range, count, rec, breach, verdict] = await Promise.all([
    read.registry.getBatch(id), read.registry.getCustodyTrail(id), read.monitor.getTempRange(id),
    read.monitor.getReadingCount(id), read.compliance.getComplianceRecord(id), read.monitor.hasBreach(id),
    read.compliance.verifyForConsumer(id),
  ]);
  const readings = await Promise.all(Array.from({ length: Number(count) }, (_, i) => read.monitor.getReading(id, i)));
  return { id: Number(id), b, trail, range, readings, rec, breach, safe: verdict[1] };
}

/**
 * Single-series temperature line with the batch's safe range as a shaded band.
 * Out-of-range points are drawn in the critical color with a ring and listed in
 * the tooltip; a crosshair snaps to the nearest reading. Also renders a table view.
 */
export function renderTempChart(el, readings, range) {
  el.innerHTML = "";
  if (!range.set && !readings.length) { el.innerHTML = '<p class="empty">No safe range or readings yet.</p>'; return; }
  if (!readings.length) { el.innerHTML = `<p class="empty">Safe range ${fmtTemp(range.minTemp)} – ${fmtTemp(range.maxTemp)}. No readings yet.</p>`; return; }

  // Draw at the container's real width so text stays 11px instead of scaling down.
  const W = Math.max(300, Math.round(el.getBoundingClientRect().width) || 560), H = 220, m = { l: 40, r: 14, t: 18, b: 26 };
  const temps = readings.map((r) => Number(r.temperature) / 10);
  const lo = range.set ? Number(range.minTemp) / 10 : Math.min(...temps);
  const hi = range.set ? Number(range.maxTemp) / 10 : Math.max(...temps);
  const yMin = Math.floor(Math.min(lo - 2, ...temps) / 2) * 2;
  const yMax = Math.ceil(Math.max(hi + 2, ...temps) / 2) * 2;
  const x = (i) => m.l + (readings.length === 1 ? (W - m.l - m.r) / 2 : (i * (W - m.l - m.r)) / (readings.length - 1));
  const y = (t) => m.t + ((yMax - t) * (H - m.t - m.b)) / (yMax - yMin);
  const out = (t) => range.set && (t < lo || t > hi);

  const ticks = [];
  const step = yMax - yMin > 12 ? 4 : 2;
  for (let t = yMin; t <= yMax; t += step) ticks.push(t);

  const line = temps.map((t, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(t).toFixed(1)}`).join(" ");
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Temperature readings in degrees Celsius">
      ${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--grid)" stroke-width="1"/>
        <text x="${m.l - 8}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${t}°</text>`).join("")}
      ${range.set ? `<rect x="${m.l}" y="${y(hi)}" width="${W - m.l - m.r}" height="${y(lo) - y(hi)}" fill="var(--good-wash)"/>
        <line x1="${m.l}" x2="${W - m.r}" y1="${y(hi)}" y2="${y(hi)}" stroke="var(--good)" stroke-width="1" stroke-dasharray="4 3"/>
        <line x1="${m.l}" x2="${W - m.r}" y1="${y(lo)}" y2="${y(lo)}" stroke="var(--good)" stroke-width="1" stroke-dasharray="4 3"/>
        <text x="${W - m.r - 4}" y="${y(hi) - 5}" text-anchor="end" font-size="11" fill="var(--ink-2)">max ${hi.toFixed(1)}°</text>
        <text x="${W - m.r - 4}" y="${y(lo) + 14}" text-anchor="end" font-size="11" fill="var(--ink-2)">min ${lo.toFixed(1)}°</text>` : ""}
      <line x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}" stroke="var(--axis)"/>
      <text x="${m.l}" y="${H - 8}" font-size="11" fill="var(--muted)">reading 1</text>
      <text x="${W - m.r}" y="${H - 8}" text-anchor="end" font-size="11" fill="var(--muted)">reading ${readings.length}</text>
      <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${temps.map((t, i) => out(t)
        ? `<circle cx="${x(i)}" cy="${y(t)}" r="5.5" fill="var(--critical)" stroke="var(--surface)" stroke-width="2"/>
           <text x="${x(i)}" y="${y(t) - 10}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--critical)">⚠ ${t.toFixed(1)}°</text>`
        : `<circle cx="${x(i)}" cy="${y(t)}" r="4" fill="var(--accent)" stroke="var(--surface)" stroke-width="2"/>`).join("")}
      <line class="xh" y1="${m.t}" y2="${H - m.b}" stroke="var(--muted)" stroke-width="1" visibility="hidden"/>
      <rect class="hit" x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="transparent"/>
    </svg>
    <div class="tip"></div>
    <div class="chart-legend">
      <span><i style="background:var(--good-wash);border:1px dashed var(--good)"></i>Safe range</span>
      <span><i style="background:var(--critical);border-radius:50%;width:10px"></i>⚠ Out of range</span>
    </div>
    <details><summary>Show readings as a table</summary>
      <table><thead><tr><th>#</th><th>Temperature</th><th>Sensor time</th><th>Payload hash</th></tr></thead><tbody>
      ${readings.map((r, i) => `<tr><td>${i + 1}</td><td>${out(temps[i]) ? "⚠ " : ""}${fmtTemp(r.temperature)}</td><td>${fmtTime(r.timestamp)}</td><td class="mono">${r.payloadHash.slice(0, 14)}…</td></tr>`).join("")}
      </tbody></table></details>`;

  const svg = el.querySelector("svg"), tip = el.querySelector(".tip"), xh = el.querySelector(".xh");
  const hit = el.querySelector(".hit");
  const move = (ev) => {
    const box = svg.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * W;
    let i = 0, best = Infinity;
    temps.forEach((_, k) => { const d = Math.abs(x(k) - px); if (d < best) { best = d; i = k; } });
    xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i)); xh.setAttribute("visibility", "visible");
    tip.style.display = "block";
    tip.style.left = `${(x(i) / W) * box.width}px`;
    tip.style.top = `${(y(temps[i]) / H) * box.height}px`;
    tip.textContent = "";
    const b = document.createElement("b"); b.textContent = `${out(temps[i]) ? "⚠ " : ""}${temps[i].toFixed(1)} °C`;
    const s = document.createElement("div"); s.className = "muted"; s.textContent = `reading ${i + 1} · ${fmtTime(readings[i].timestamp)}`;
    tip.append(b, s);
  };
  hit.addEventListener("pointermove", move);
  hit.addEventListener("pointerleave", () => { tip.style.display = "none"; xh.setAttribute("visibility", "hidden"); });
}

/** Plain-language reasons behind the consumer verdict. */
export function verdictReasons(d) {
  const r = [];
  const s = STATUS[Number(d.b.status)];
  if (s === "Recalled") r.push(`Recalled by the regulator${d.rec.reason ? `: “${d.rec.reason}”` : ""}.`);
  if (s === "Compromised" || d.breach) {
    const bad = d.readings.find((x) => d.range.set && (x.temperature < d.range.minTemp || x.temperature > d.range.maxTemp));
    r.push(`Cold chain broken${bad ? `: ${fmtTemp(bad.temperature)} recorded at ${fmtTime(bad.timestamp)}` : ""} (safe ${fmtTemp(d.range.minTemp)} – ${fmtTemp(d.range.maxTemp)}).`);
  }
  if (!d.rec.approved && s !== "Recalled") r.push("Not yet approved by the regulator.");
  if (Number(d.b.expiryDate) * 1000 < Date.now()) r.push("Expired.");
  return r;
}

export const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="3" y="3" width="26" height="26" rx="7" fill="var(--accent)"/>
  <path d="M11 9h7.5a5 5 0 0 1 0 10H14v4h-3z" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M14 14h4.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>`;
