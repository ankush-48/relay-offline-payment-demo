"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readRequests, saveRequest } from "./storage";

const profileKey = "relay-next-profile";
const transient = (error) => !error.status || error.status === 429 || error.status >= 500;

async function api(path, body) {
  const options = { cache: "no-store", signal: AbortSignal.timeout(45000) };
  if (body !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch("/api/" + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error ?? "The demo server is unavailable. Try again in a moment.");
    error.status = response.status;
    error.retryAfter = Number(response.headers.get("Retry-After")) || 15;
    throw error;
  }
  return data;
}

function snapshot(user, accounts, health) {
  if (!user.authenticated) return null;
  return {
    id: user.accountVpa ?? (user.guestMode ? "preview" : "local:" + user.contact),
    accountVpa: user.accountVpa ?? "alice@demo",
    displayName: user.displayName,
    readOnly: health.readOnly === "true",
    accounts: accounts.map(({ vpa, holderName }) => ({ vpa, holderName }))
  };
}

export default function useRelay() {
  const [profile, setProfile] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [queue, setQueue] = useState([]);
  const [network, setNetwork] = useState("connecting");
  const [practice, setPractice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const task = useRef(false);
  const enqueueing = useRef(false);
  const refreshInFlight = useRef(null);
  const lastWorkspace = useRef(null);

  const refresh = useCallback(() => {
    if (refreshInFlight.current) return refreshInFlight.current;
    const load = async () => {
    if (!navigator.onLine) {
      setNetwork("offline");
      return null;
    }
    setNetwork("connecting");
    try {
      // Establish the session before the parallel reads so they share one guest cookie.
      const user = await api("auth/me");
      const health = await api("health");
      const [wallets, ledger] = user.authenticated
        ? await Promise.all([api("accounts"), api("transactions")]) : [[], []];
      const active = snapshot(user, wallets, health);
      const previous = lastWorkspace.current;
      if (previous && active?.id !== previous && (await readRequests(previous)).some((item) => item.status === "queued")) {
        setNotice("The previous workspace expired. Relay kept its requests on this device and will not send them from a new account.");
      }
      lastWorkspace.current = active?.id ?? null;
      setProfile(active);
      setAccounts(wallets);
      setTransactions(ledger);
      setNetwork(active ? "ready" : "sign-in");
      try {
        if (active?.id && user.guestMode) localStorage.setItem(profileKey, JSON.stringify(active));
        else localStorage.removeItem(profileKey);
      } catch {}
      setQueue(active ? await readRequests(active.id) : []);
      return active;
    } catch {
      setNetwork(navigator.onLine ? "unavailable" : "offline");
      return null;
    }
    };
    refreshInFlight.current = load().finally(() => { refreshInFlight.current = null; });
    return refreshInFlight.current;
  }, []);

  const sync = useCallback(async (expected) => {
    if (!expected || expected.readOnly || practice || !navigator.onLine || task.current) return;
    task.current = true;
    setBusy(true);
    const run = async () => {
      const active = await refresh();
      if (!active || active.id !== expected.id) {
        setNotice("The original workspace is unavailable. Its queued requests will not be sent from a different account.");
        return;
      }
      const pending = (await readRequests(active.id)).filter((item) => item.status === "queued").reverse();
      for (let item of pending) {
        if (item.retryAt > Date.now()) continue;
        const persist = async (changes) => {
          item = { ...item, ...changes, updatedAt: Date.now() };
          await saveRequest(item);
          setQueue(await readRequests(active.id));
        };
        try {
          if (!item.packetId) {
            const packet = await api("demo/send", {
              senderVpa: item.sender, receiverVpa: item.recipient, amount: item.cents / 100,
              clientRequestId: item.id, workspaceId: active.accountVpa
            });
            await persist({ packetId: packet.packetId, acceptedAt: Date.now(), replayed: packet.replayed });
          }
          if (!item.forwarded) {
            const forwarded = await api("mesh/gossip/" + encodeURIComponent(item.packetId), {});
            await persist({ forwarded: true, copies: forwarded.transfers, forwardedAt: Date.now() });
          }
          const receipt = await api("mesh/flush/" + encodeURIComponent(item.packetId), {});
          const outcome = receipt.results.find((result) => result.outcome === "SETTLED") ?? receipt.results[0];
          if (!outcome) {
            await persist({ status: "unknown", detail: "The server has no receipt for this packet." });
          } else if (outcome.outcome === "SETTLED") {
            await persist({ status: "confirmed", completedAt: Date.now(), transactionId: outcome.transactionId,
              detail: "Demo ledger entry #" + outcome.transactionId });
          } else if (outcome.outcome === "DUPLICATE_DROPPED") {
            await persist({ status: "unknown", detail: "Duplicate packet detected. Check the ledger for the result." });
          } else {
            await persist({ status: "rejected", completedAt: Date.now(), detail: outcome.reason === "insufficient_balance"
              ? "The demo account did not have enough funds." : "The server rejected this practice payment." });
          }
        } catch (error) {
          if (transient(error)) {
            const attempts = (item.attempts ?? 0) + 1;
            const delay = error.status === 429 ? error.retryAfter : Math.min(60, 5 * 2 ** Math.min(attempts, 4));
            await persist({ attempts, retryAt: Date.now() + delay * 1000,
              detail: `Waiting for the server. Retry available in ${delay} seconds; the same request ID will be reused.` });
            break;
          }
          await persist({ status: item.packetId ? "unknown" : "rejected", detail: error.message });
        }
      }
      if (pending.length) await refresh();
    };
    try {
      if (navigator.locks) {
        await navigator.locks.request("relay-sync:" + expected.id, { ifAvailable: true }, async (lock) => {
          if (lock) await run();
          else setNotice("Another tab is syncing this workspace.");
        });
      } else {
        await run();
      }
    } catch {
      setNotice("Relay could not save the request’s progress on this device.");
    } finally {
      task.current = false;
      setBusy(false);
    }
  }, [practice, refresh]);

  // Retry only while this page is open and connected; respect server rate-limit windows.
  useEffect(() => {
    if (practice || busy || !profile || network === "offline" || network === "sign-in") return;
    const waiting = queue.filter((item) => item.status === "queued" && item.retryAt && (item.attempts ?? 0) < 5);
    if (!waiting.length) return;
    const next = Math.min(...waiting.map((item) => item.retryAt));
    const timer = setTimeout(() => void sync(profile), Math.max(1000, next - Date.now()));
    return () => clearTimeout(timer);
  }, [queue, profile, practice, busy, network, sync]);

  const syncRef = useRef(sync);
  const practiceRef = useRef(practice);
  useEffect(() => { syncRef.current = sync; practiceRef.current = practice; }, [sync, practice]);
  useEffect(() => {
    if (location.hash.startsWith("#/") && location.hash !== "#/") {
      location.replace("/classic" + location.hash);
      return;
    }
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/relay-sw.js").catch(() => {});
    }
    const reconnect = async () => {
      if (practiceRef.current) return;
      const active = await refresh();
      if (active && (await readRequests(active.id)).some((item) => item.status === "queued")) {
        await syncRef.current(active);
      }
    };
    const disconnect = () => setNetwork("offline");
    let mounted = true;
    const initialize = async () => {
      try {
        const saved = JSON.parse(localStorage.getItem(profileKey) ?? "null");
        if (saved) {
          const requests = await readRequests(saved.id);
          if (!mounted) return;
          lastWorkspace.current = saved.id;
          setProfile(saved);
          setQueue(requests);
        }
      } catch {}
      if (mounted) await reconnect();
    };
    void initialize();
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", disconnect);
    return () => {
      mounted = false;
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", disconnect);
    };
  }, [refresh]);

  async function queuePayment(recipient, cents) {
    if (!profile || profile.readOnly || task.current || enqueueing.current) return;
    enqueueing.current = true;
    setNotice("");
    const now = Date.now();
    try {
      await saveRequest({
        id: crypto.randomUUID(), workspace: profile.id, sender: profile.accountVpa,
        recipient, cents, status: "queued", createdAt: now, updatedAt: now
      });
      setQueue(await readRequests(profile.id));
      if (!practice && navigator.onLine) await sync(profile);
    } catch {
      setNotice("Browser storage is unavailable. The request was not submitted.");
    } finally {
      enqueueing.current = false;
    }
  }

  async function resume() {
    if (practice) {
      setPractice(false);
      return;
    }
    const active = await refresh();
    if (active) await sync(active);
  }

  const wasPracticing = useRef(false);
  useEffect(() => {
    if (wasPracticing.current && !practice && profile && navigator.onLine) void sync(profile);
    wasPracticing.current = practice;
  }, [practice, profile, sync]);

  return { profile, accounts, transactions, queue, network, practice, setPractice, busy, notice, queuePayment, resume };
}
