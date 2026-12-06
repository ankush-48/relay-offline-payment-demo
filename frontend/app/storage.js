const storeName = "requests";
const fallback = "relay-next-requests";

function readFallback() {
  return JSON.parse(localStorage.getItem(fallback) ?? "{}");
}

async function access(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("relay-next", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Offline storage is busy."));
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function saveRequest(item) {
  try {
    await access("readwrite", (store) => store.put(item));
  } catch {
    localStorage.setItem(fallback, JSON.stringify({ ...readFallback(), [item.id]: item }));
  }
}

export async function readRequests(workspace) {
  const records = new Map();
  try {
    for (const item of await access("readonly", (store) => store.getAll())) records.set(item.id, item);
  } catch {}
  try {
    for (const item of Object.values(readFallback())) {
      if ((records.get(item.id)?.updatedAt ?? 0) <= item.updatedAt) records.set(item.id, item);
    }
  } catch {}
  return [...records.values()].filter((item) => item.workspace === workspace)
    .sort((left, right) => right.createdAt - left.createdAt);
}

