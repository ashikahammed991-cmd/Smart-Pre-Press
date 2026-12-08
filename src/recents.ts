// Recent Files for the Vector Editor. The editor inside the app opens files from bytes (the file
// picker or a drop), so it never learns a file's path and its own File → Open Recent stays empty.
// This keeps the last files itself: it watches what is opened or dropped in the editor, stores a
// copy in the browser database (IndexedDB) and lists them in a "Recent Files" menu in the top bar.

const DB = "spp-recent";
const STORE = "files";
const MAX_FILES = 12;
const MAX_BYTES = 80 * 1024 * 1024;
const OPENABLE = /\.(svg|pdf|ai|eps|png|jpe?g|gif|webp|bmp|tiff?|vcraft|vectorcraft|json)$/i;

interface Saved {
  id: string; // unique: name + time
  name: string;
  at: number;
  size: number;
  data: ArrayBuffer;
}

interface EditorApi {
  openFile?: (name: string, bytes: Uint8Array) => unknown;
}

const frame = (): HTMLIFrameElement | null => document.getElementById("vc-frame") as HTMLIFrameElement | null;

function editorApi(): EditorApi | null {
  try {
    return ((frame()?.contentWindow as (Window & { vectorcraft?: EditorApi }) | null)?.vectorcraft) ?? null;
  } catch {
    return null;
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore(STORE, { keyPath: "id" });
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}

function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const rq = run(db.transaction(STORE, mode).objectStore(STORE));
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => reject(rq.error);
      }),
  );
}

async function listAll(): Promise<Saved[]> {
  try {
    const all = await tx<Saved[]>("readonly", (s) => s.getAll() as IDBRequest<Saved[]>);
    return all.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

async function remember(file: File): Promise<void> {
  if (!OPENABLE.test(file.name) || file.size > MAX_BYTES) return;
  try {
    const data = await file.arrayBuffer();
    const all = await listAll();
    // the same name again replaces the older entry
    for (const o of all.filter((x) => x.name === file.name)) await tx("readwrite", (s) => s.delete(o.id));
    await tx("readwrite", (s) => s.put({ id: `${Date.now()}-${file.name}`, name: file.name, at: Date.now(), size: file.size, data } as Saved));
    const rest = (await listAll()).slice(MAX_FILES);
    for (const o of rest) await tx("readwrite", (s) => s.delete(o.id));
  } catch {
    /* storage unavailable: just no history */
  }
}

const kb = (n: number): string => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");

export function initRecents(): void {
  const nav = document.getElementById("mainnav");
  if (!nav) return;
  const btn = document.createElement("button");
  btn.id = "nav-recent";
  btn.textContent = "Recent Files ▾";
  btn.title = "Files you opened or dropped in the Vector Editor";
  nav.appendChild(btn);

  const menu = document.createElement("div");
  menu.id = "recent-menu";
  menu.hidden = true;
  document.body.appendChild(menu);
  const close = (): void => {
    menu.hidden = true;
  };

  const fill = async (): Promise<void> => {
    const all = await listAll();
    menu.textContent = "";
    if (!all.length) {
      const e = document.createElement("div");
      e.className = "recent-empty";
      e.textContent = "No recent files yet. Files you open or drop in the Vector Editor appear here.";
      menu.appendChild(e);
      return;
    }
    for (const f of all) {
      const it = document.createElement("button");
      it.className = "recent-item";
      const n = document.createElement("span");
      n.textContent = f.name;
      const m = document.createElement("span");
      m.className = "recent-meta";
      m.textContent = `${new Date(f.at).toLocaleDateString()} · ${kb(f.size)}`;
      it.append(n, m);
      it.addEventListener("click", () => {
        close();
        document.getElementById("nav-vector")?.click();
        const api = editorApi();
        if (!api?.openFile) return;
        void Promise.resolve(api.openFile(f.name, new Uint8Array(f.data))).catch(() => undefined);
      });
      menu.appendChild(it);
    }
    const clr = document.createElement("button");
    clr.className = "recent-item recent-clear";
    clr.textContent = "Clear list";
    clr.addEventListener("click", () => {
      close();
      void tx("readwrite", (s) => s.clear()).catch(() => undefined);
    });
    menu.appendChild(clr);
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!menu.hidden) return close();
    void fill().then(() => {
      const r = btn.getBoundingClientRect();
      menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 340)) + "px";
      menu.style.top = r.bottom + 4 + "px";
      menu.hidden = false;
    });
  });
  document.addEventListener("pointerdown", (e) => {
    if (!menu.hidden && !menu.contains(e.target as Node) && e.target !== btn) close();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });

  // Watch the editor's document for dropped files and for files chosen in its Open dialog.
  const hooked = new WeakSet<Document>();
  const hook = (): void => {
    let doc: Document | null = null;
    try {
      doc = frame()?.contentDocument ?? null;
    } catch {
      doc = null;
    }
    if (!doc || hooked.has(doc) || doc.readyState === "loading") return;
    hooked.add(doc);
    doc.addEventListener("drop", (ev) => {
      for (const f of Array.from(ev.dataTransfer?.files ?? [])) void remember(f);
    }, true);
    doc.addEventListener("change", (ev) => {
      const t = ev.target as HTMLInputElement | null;
      if (t && t.type === "file") for (const f of Array.from(t.files ?? [])) void remember(f);
    }, true);
  };
  // the editor page loads (and may reload) after this runs
  window.setInterval(hook, 1000);
  frame()?.addEventListener("load", hook);
}
