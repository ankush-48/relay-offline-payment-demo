"use client";

import { useState } from "react";
import useRelay from "./use-relay";

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const networkLabels = {
  ready: "Server connected", offline: "No internet", connecting: "Connecting to server",
  unavailable: "Server unavailable", "sign-in": "Local demo sign-in"
};
const outcomeLabels = { queued: "Waiting", confirmed: "Confirmed", rejected: "Rejected", unknown: "Check ledger" };

function TransferForm({ relay }) {
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("50");
  const [validation, setValidation] = useState("");
  const { profile, network, practice, setPractice, busy, queuePayment } = relay;
  const contacts = profile?.accounts.filter(({ vpa }) => vpa !== profile.accountVpa) ?? [];
  const chosen = contacts.some(({ vpa }) => vpa === recipient) ? recipient : contacts[0]?.vpa ?? "";

  async function submit(event) {
    event.preventDefault();
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) < 0.01 || Number(amount) > 500) {
      setValidation("Enter ₹0.01 to ₹500 with at most two decimal places.");
      return;
    }
    setValidation("");
    await queuePayment(chosen, Math.round(Number(amount) * 100));
  }

  return <article className="panel demo-card">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3>Make a practice payment</h3>
      <span className="connection" data-online={network === "ready" && !practice}>
        <i />{practice ? "Practicing offline" : networkLabels[network]}
      </span>
    </div>
    <label className="offline-toggle">
      <span><strong>Practice offline</strong><small>Try the queue without disconnecting your device.</small></span>
      <input type="checkbox" role="switch" checked={practice} disabled={busy || !profile || profile.readOnly}
        onChange={(event) => setPractice(event.target.checked)} />
    </label>
    <form className="grid gap-4" onSubmit={submit}>
      <label className="field">Send to
        <select disabled={!chosen || busy} value={chosen} onChange={(event) => setRecipient(event.target.value)}>
          {contacts.length ? contacts.map(({ vpa, holderName }) => <option key={vpa} value={vpa}>{holderName}</option>)
            : <option value="">No demo contacts yet</option>}
        </select>
      </label>
      <label className="field">Amount <span className="font-normal text-slate-500">· Up to ₹500</span>
        <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} required />
      </label>
      <button type="submit" className="button justify-center" disabled={!chosen || busy || profile?.readOnly}>
        {busy ? "Syncing…" : practice || network !== "ready" ? "Save to the queue" : "Send practice payment"} <span aria-hidden="true">↗</span>
      </button>
    </form>
    <p className="form-note" role="status">{validation || relay.notice || (profile?.readOnly ? "This workspace is read only." : profile
      ? "A queued request does not change any balances."
      : network === "connecting" ? "The demo server may need a moment to wake up." : "Connect to the demo once to load your practice accounts.")}</p>
    {network === "sign-in" && <a className="text-link" href="/classic#/login">Open local sign-in ↗</a>}
    {network === "unavailable" && <button className="text-link" type="button" onClick={relay.resume}>Retry connection</button>}
  </article>;
}

function Results({ relay }) {
  const { accounts, profile, queue, transactions, busy } = relay;
  const wallet = accounts.find(({ vpa }) => vpa === profile?.accountVpa);
  const waiting = queue.filter(({ status }) => status === "queued").length;
  const [selected, setSelected] = useState(null);
  const inspected = queue.find((item) => item.id === selected) ?? queue[0];

  function exportLedger() {
    const blob = new Blob([JSON.stringify({
      application: "Relay — simulated payments only", exportedAt: new Date().toISOString(),
      note: "Up to 20 recent server records in this temporary workspace. Not bank receipts.", transactions
    }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "relay-demo-ledger.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <article className="panel demo-card results">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="eyebrow">YOUR DEMO WALLET</p><p className="wallet">{wallet ? money.format(wallet.balance) : "—"}</p></div>
      <span className="profile-name">{profile?.displayName ?? "Guest workspace"}</span>
    </div>
    <p className="form-note">Your temporary workspace · fictional funds · separate from other visitors</p>
    <div className="results-block">
      <div className="flex items-center justify-between gap-2">
        <h3>Activity</h3>
        <button className="text-link" type="button" onClick={relay.resume}
          disabled={busy || relay.practice || relay.network === "offline" || !waiting}>Sync queue ↻</button>
      </div>
      <p className="form-note" role="status">{waiting ? `${waiting} waiting to reach the server` : "No requests waiting"}</p>
      <ul className="activity">
        {queue.slice(0, 4).map((item) => <li key={item.id}>
          <div><button className="text-link" type="button" aria-pressed={inspected?.id === item.id}
            onClick={() => setSelected(item.id)}>{profile?.accounts.find(({ vpa }) => item.recipient === vpa)?.holderName ?? "Demo contact"} · Inspect</button>
            <small>{item.detail ?? (item.forwarded ? "Forwarded to virtual peers" : "Saved on this device")}</small></div>
          <div><strong>{money.format(item.cents / 100)}</strong><small className={`outcome ${item.status}`}>{outcomeLabels[item.status]}</small></div>
        </li>)}
      </ul>
    </div>
    {inspected && <section className="request-trace" aria-label="Request journey">
      <div className="flex items-center justify-between gap-2"><h3>Follow this request</h3>
        <span className={`trace-outcome ${inspected.status}`}>{outcomeLabels[inspected.status]}</span></div>
      <ol className="trace-steps">
        {[
          ["Saved on your device", true],
          ["Encrypted by the server", Boolean(inspected.packetId)],
          ["Forwarded through virtual peers", Boolean(inspected.forwarded)],
          [inspected.status === "rejected" ? "Rejected by the ledger" : "Confirmed in the ledger", inspected.status === "confirmed" || inspected.status === "rejected"]
        ].map(([label, complete], index) => <li key={label} data-complete={complete}>
          <span aria-hidden="true">{complete ? "✓" : index + 1}</span><span>{label}<small>{complete ? "Complete" : "Waiting"}</small></span>
        </li>)}
      </ol>
      <details><summary>Request details</summary>
        <dl className="trace-details"><dt>Request ID</dt><dd>{inspected.id}</dd>
          <dt>Packet ID</dt><dd>{inspected.packetId ?? "Created after reconnecting"}</dd>
          <dt>Recovery</dt><dd>{inspected.replayed ? "Recovered the original packet" : "Retries reuse this request ID"}</dd>
          <dt>Result</dt><dd>{inspected.detail ?? "Stored locally. No funds have moved."}</dd></dl>
      </details>
    </section>}
    <div className="results-block">
      <div className="flex items-center justify-between gap-2"><h3>Server ledger</h3>
        <button className="text-link" type="button" disabled={!transactions.length} onClick={exportLedger}>Export JSON ↓</button></div>
      {transactions.length ? <ul className="activity">
        {transactions.slice(0, 3).map((item) => <li key={item.id}>
          <div><strong>Transfer #{item.id}</strong><small>{item.status === "SETTLED" ? "Confirmed by demo server" : "Rejected by demo server"}</small></div>
          <strong>{money.format(item.amount)}</strong>
        </li>)}
      </ul> : <p className="form-note">Confirmed or rejected settlements appear here.</p>}
    </div>
  </article>;
}

export default function Workspace() {
  const relay = useRelay();
  return <section id="try" className="demo-section"><div className="wrap section">
    <p className="eyebrow">INTERACTIVE DEMO</p>
    <h2>Try it yourself</h2>
    <p className="section-copy">Turn on Practice offline, send a payment, then turn it off and watch your request move from waiting to confirmed.</p>
    <div className="mt-7 grid items-start gap-5 lg:grid-cols-2">
      <TransferForm key={relay.profile?.id ?? "connecting"} relay={relay} /><Results relay={relay} />
    </div>
  </div></section>;
}
