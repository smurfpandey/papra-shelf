<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { Filemanager, Willow } from "@svar-ui/vue-filemanager";
import type { IParsedEntity, TContextMenuType } from "@svar-ui/vue-filemanager";
import "@svar-ui/vue-filemanager/all.css";
import { AuthRequiredError, logout } from "./api/client";
import { createFolder, renameFolder, searchFolders } from "./api/folders";
import { deleteEntries, fileUnfiledDocuments, moveEntries } from "./api/entries";
import { fetchTree } from "./api/tree";
import { importDocument, searchPapra, uploadDocument } from "./api/papra";
import { UNFILED_FOLDER_ID, UPLOAD_MAX_FILE_BYTES, type TreeItem } from "../shared/index";
import ImportDialog from "./explorer/ImportDialog.vue";
import FolderPicker from "./explorer/FolderPicker.vue";
import {
  ensureVirtualFolders,
  toBranchSvarItems,
  toRootSvarItems,
  type FilemanagerApi,
  type SvarItem,
} from "./explorer/explorerAdapter";
import { shelfMenuOptions } from "./explorer/papraMenu";

// Live data from /api/tree (same-origin Fastify). Boot loads only the root
// folder list; opening a folder fetches that branch from the API
// (`request-data` -> `provide-data`). Universe & Unfiled are permanent virtual
// folders and are always present, even if the API is unreachable — the explorer
// never falls back to mock data.
//
// Branches are paged (100 rows a page). Scrolling to the end of the loaded rows
// appends the next page, so a large Universe/Unfiled folder streams in instead of
// being fetched (and rendered) in one shot.
//
// Navigation is reflected in the URL (`?folder=<backend id>`, absent = root),
// so any folder is a shareable link; back/forward buttons work via popstate.
const files = ref<SvarItem[]>([]);
const loading = ref(true);
const loadError = ref<string | null>(null);
// Last failed folder action (create, upload): shown in the header until the next
// navigation or successful action. The explorer has no toast system.
const notice = ref<string | null>(null);
// Explorer host element, used to find the pane that actually scrolls.
const shelfHost = ref<HTMLElement | null>(null);
// Pane that last fired a scroll event inside the explorer (SVAR cards view).
let scroller: HTMLElement | null = null;

/** Rows loaded per opened branch, keyed by SVAR path. `items` is the raw API
 *  page list (the branch is re-mapped from it on every append), `loaded` the
 *  offset the next page starts at. `stale` marks the pages as out of date after
 *  a write, so the next append reloads from the start instead of re-adding rows
 *  that were deleted, renamed, or moved. */
interface BranchState {
  shelfId: string | null;
  items: TreeItem[];
  loaded: number;
  hasMore: boolean;
  loading: boolean;
  stale: boolean;
}
const branchStates = new Map<string, BranchState>();
const ROOT_SVAR_ID = "/";
// Branch currently on screen, tracked from set-path (root until then).
const activeBranch = ref<{ svarId: string; shelfId: string | null } | null>({
  svarId: ROOT_SVAR_ID,
  shelfId: null,
});
const loadingMore = ref(false);
// Start fetching the next page this far from the end of the scrollable pane.
const SCROLL_TRIGGER_MARGIN = 240;
// Cap the top-up loop for branches that do not fill the pane on their own.
const MAX_AUTO_PAGES = 20;
// The button (and the scroll trigger) only matter while pages remain: a branch
// that is fully loaded shows everything, and its cached pages are never
// appended again, so writes need no reload.
const canLoadMore = computed(() => {
  const branch = activeBranch.value;
  if (!branch) return false;
  const state = branchStates.get(branch.svarId);
  return state !== undefined && state.hasMore && !state.loading;
});

// Path ids claimed so far (root + every loaded branch): SVAR derives display
// name and parent from the path, so ids must stay unique across branches.
const claimedIds = new Set<string>();
// Backend folder id -> SVAR path, for every folder loaded so far. Powers the
// URL (path -> id on navigate) and deep links (id -> path on boot/popstate).
const folderPathByShelfId = new Map<string, string>();
// Root rows currently handed to SVAR: a root page append unclaims them before the
// accumulated list is re-mapped (the root is the `data` prop, not provide-data).
let rootChildren: SvarItem[] = [];
// Currently open real folder, if any. Import and upload are only possible from
// inside a real folder — never at root or in Universe/Unfiled — so this gates the
// header buttons and the body-menu entries, and presets the dialog destination.
const currentFolder = ref<{ svarId: string; shelfId: string } | null>(null);
// Import dialog state. lastImportQuery survives closes so reopening restores it.
const importOpen = ref(false);
const lastImportQuery = ref("");
const folderPickerOpen = ref(false);
const selectedUnfiledDocumentIds = ref<string[]>([]);
// Upload: the hidden file input behind the header button and the body-menu
// entry. Files go to Papra one request at a time (see onUploadPicked), so the
// progress badge can name the file in flight.
const uploadInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const uploadProgress = ref<{ done: number; total: number } | null>(null);
const uploadBadge = computed(() => {
  const progress = uploadProgress.value;
  return progress === null ? null : `uploading ${progress.done + 1}/${progress.total}…`;
});
const isUnfiledBranch = computed(() => activeBranch.value?.shelfId === UNFILED_FOLDER_ID);
const MAX_UPLOAD_MB = Math.round(UPLOAD_MAX_FILE_BYTES / (1024 * 1024));
// Deep-link search budget: locating a nested folder crawls branches top-down.
const MAX_LOCATE_REQUESTS = 100;

let fmApi: FilemanagerApi | null = null;
// True while applying our own programmatic navigation (boot deep link,
// popstate): those must not push new history entries.
let applyingHistoryEntry = false;

function indexFolders(items: SvarItem[]): void {
  for (const item of items) {
    if ((item.shelfKind === "folder" || item.shelfKind === "virtual") && item.shelfId) {
      folderPathByShelfId.set(item.shelfId, item.id);
    }
  }
}

function readFolderParam(): string | null {
  const value = new URLSearchParams(window.location.search).get("folder");
  return value && value.trim() !== "" ? value : null;
}

function writeFolderParam(shelfId: string | null): void {
  const url = new URL(window.location.href);
  if (shelfId) url.searchParams.set("folder", shelfId);
  else url.searchParams.delete("folder");
  window.history.pushState({ shelf: shelfId }, "", url);
}

/** Find a folder anywhere in the tree by backend id, loading branches top-down.
 *  Returns its SVAR path, or null when it does not exist (stale link). Branches
 *  the user already opened are read from the store instead of being re-fetched,
 *  so the crawl cannot clobber their loaded pages. */
async function locateFolder(targetShelfId: string): Promise<string | null> {
  const api = fmApi;
  if (!api) return null;
  const visited = new Set<string>();
  const queue: Array<{ shelfId: string; svarPath: string }> = [];
  for (const [shelfId, svarPath] of folderPathByShelfId) queue.push({ shelfId, svarPath });
  let requests = 0;
  while (queue.length > 0 && requests < MAX_LOCATE_REQUESTS) {
    const current = queue.shift();
    if (!current || visited.has(current.shelfId)) continue;
    visited.add(current.shelfId);
    if (current.shelfId === targetShelfId) return current.svarPath;
    let children: SvarItem[];
    if (api.getFile(current.svarPath)?.lazy === false) {
      children = ((api.getFile(current.svarPath)?.data ?? []) as SvarItem[]).filter(
        (child) => child.shelfKind === "folder" || child.shelfKind === "virtual",
      );
    } else {
      requests += 1;
      try {
        children = (await loadBranch(current.svarPath, current.shelfId, false)) ?? [];
      } catch (err) {
        if (err instanceof AuthRequiredError) return null;
        console.error(`[shelf] locating folder failed at ${current.svarPath}`, err);
        continue;
      }
    }
    for (const child of children) {
      if ((child.shelfKind === "folder" || child.shelfKind === "virtual") && child.shelfId) {
        queue.push({ shelfId: child.shelfId, svarPath: child.id });
      }
    }
  }
  return folderPathByShelfId.get(targetShelfId) ?? null;
}

/** Navigate to a backend folder id (null = root), e.g. from a shared link. */
async function openFolderByShelfId(shelfId: string | null): Promise<void> {
  const api = fmApi;
  if (!api) return;
  let svarId: string | null = null;
  if (shelfId === null) {
    svarId = "/";
  } else {
    svarId = folderPathByShelfId.get(shelfId) ?? null;
    // Known id but not in the store (nested, not opened yet): load it top-down.
    if (svarId === null || !api.getFile(svarId)) svarId = await locateFolder(shelfId);
  }
  if (svarId === null) {
    console.warn(`[shelf] unknown folder in URL: ${shelfId}`);
    return;
  }
  applyingHistoryEntry = true;
  try {
    await api.exec("set-path", { id: svarId });
  } finally {
    applyingHistoryEntry = false;
  }
}

function onPopState(): void {
  void openFolderByShelfId(readFolderParam());
}

/** Context menus, with App-owned actions (Refresh, Upload, Import) injected. The
 *  Upload and Import entries are only offered from inside a real folder (see
 *  currentFolder). */
function menuOptions(mode: TContextMenuType, item?: IParsedEntity) {
  return shelfMenuOptions(mode, item, {
    refreshBranch: (svarId, shelfId) => {
      void refreshBranch(svarId, shelfId);
    },
    ...(currentFolder.value
      ? { openUploadPicker: () => openUpload(), openImportDialog: () => openImport() }
      : {}),
  });
}

/** Open the import dialog for the current folder (no-op elsewhere). */
function openImport(): void {
  if (!currentFolder.value) return;
  importOpen.value = true;
}

function refreshUnfiledSelection(): void {
  const api = fmApi;
  if (!api || !isUnfiledBranch.value) {
    selectedUnfiledDocumentIds.value = [];
    return;
  }
  const state = api.getState();
  const selected = state.panels[state.activePanel]?.selected ?? [];
  selectedUnfiledDocumentIds.value = selected
    .map((id) => api.getFile(id))
    .filter((entry): entry is SvarItem & Record<string, unknown> =>
      entry?.shelfKind === "document" && entry.shelfFolderId === UNFILED_FOLDER_ID,
    )
    .map((entry) => entry.shelfId)
    .filter((id): id is string => typeof id === "string");
}

function openFolderPicker(): void {
  refreshUnfiledSelection();
  if (selectedUnfiledDocumentIds.value.length > 0) folderPickerOpen.value = true;
}

async function fetchFolderPickerChildren(folderId: string | null): Promise<TreeItem[]> {
  const items: TreeItem[] = [];
  let offset = 0;
  for (;;) {
    const page = await fetchTree(folderId, offset);
    items.push(...page.items);
    if (!page.hasMore) return items;
    offset += page.items.length;
  }
}

async function confirmUnfiledFiling(folderId: string): Promise<void> {
  await fileUnfiledDocuments(selectedUnfiledDocumentIds.value, folderId);
  invalidateBranchPages();
  selectedUnfiledDocumentIds.value = [];
  const branch = activeBranch.value;
  if (branch) await refreshBranch(branch.svarId, branch.shelfId ?? UNFILED_FOLDER_ID);
}

/** Open the OS file picker, with the current folder as the destination. The
 *  picked files are handled in onUploadPicked; the input is reset first so
 *  re-picking the same file still fires `change`. */
function openUpload(): void {
  if (!currentFolder.value) {
    notice.value = "Open a folder to upload files into it.";
    return;
  }
  if (!uploadInput.value) return;
  uploadInput.value.value = "";
  uploadInput.value.click();
}

/** Upload the picked files into the folder that was open when the picker was
 *  used, one file per request: the progress badge is honest, and a single failed
 *  file never hides the ones that made it. Oversized files are skipped here so a
 *  doomed 50 MB round trip is not started; the backend caps the stream too.
 *  Whatever lands is picked up by one refresh of that branch. */
async function onUploadPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  const folder = currentFolder.value;
  input.value = "";
  if (files.length === 0 || !folder || uploading.value) return;
  uploading.value = true;
  const failed: string[] = [];
  let uploaded = 0;
  try {
    for (const [index, file] of files.entries()) {
      uploadProgress.value = { done: index, total: files.length };
      try {
        if (file.size > UPLOAD_MAX_FILE_BYTES) throw new Error(`${file.name} is over ${MAX_UPLOAD_MB} MB`);
        await uploadDocument(file, folder.shelfId);
        uploaded += 1;
        notice.value = null;
      } catch (err) {
        // apiFetch redirects to /auth/login on 401, so the page is on its way out.
        if (err instanceof AuthRequiredError) return;
        failed.push(err instanceof Error ? err.message : String(err));
      }
    }
    invalidateBranchPages();
    await refreshBranch(folder.svarId, folder.shelfId);
    // `notice` is the failure channel: a branch that failed to reload already
    // owns it, and a fully successful upload needs no message (its rows show up).
    if (notice.value) return;
    if (failed.length > 0) {
      notice.value = `${uploaded} uploaded, ${failed.length} failed — ${failed[0]}`;
    }
  } finally {
    uploading.value = false;
    uploadProgress.value = null;
  }
}

async function signOut(): Promise<void> {
  try {
    await logout();
  } catch (err) {
    if (err instanceof AuthRequiredError) return;
    notice.value = err instanceof Error ? err.message : String(err);
  }
}

function onImportClose(query: string): void {
  lastImportQuery.value = query;
  importOpen.value = false;
}

/** A document was filed: refresh the folder in place (the dialog stays open
 *  for further imports; its rows flip to "Imported"). Other branches keep their
 *  pages but are marked stale, so their next append re-reads from the backend. */
async function onImported(payload: { placementId: string; folderId: string }): Promise<void> {
  invalidateBranchPages();
  const svarPath = folderPathByShelfId.get(payload.folderId);
  if (svarPath) await refreshBranch(svarPath, payload.folderId);
}

/**
 * Live dialog callbacks. Search is self-contained; import needs the current
 * folder, which the dialog mount gates behind `currentFolder` (v-if).
 */
async function importPapraForDialog(papraDocumentId: string): Promise<{ placementId: string }> {
  const folder = currentFolder.value;
  if (!folder) throw new Error("no destination folder");
  return importDocument(papraDocumentId, folder.shelfId);
}

/** Free a branch's claimed path ids and id mappings (used before re-rendering
 *  the branch from its accumulated items). The branch root itself keeps its
 *  path; deeper entries re-resolve on demand. */
function unclaimSubtree(svarId: string): void {
  const entity = fmApi?.getFile(svarId) as
    | (SvarItem & { data?: Array<{ id: string; shelfId?: string }> })
    | null;
  for (const child of entity?.data ?? []) {
    claimedIds.delete(child.id);
    if (child.shelfId) folderPathByShelfId.delete(child.shelfId);
    unclaimSubtree(child.id);
  }
}

function unclaimItems(items: SvarItem[]): void {
  for (const item of items) {
    claimedIds.delete(item.id);
    if (item.shelfId) folderPathByShelfId.delete(item.shelfId);
  }
}

/** The element that actually scrolls the branch list: the last scroller we saw a
 *  scroll event on (SVAR's cards pane), else that pane looked up directly, else
 *  the document. */
function scrollHost(): HTMLElement | null {
  if (scroller && scroller.isConnected) return scroller;
  const cards = shelfHost.value?.querySelector<HTMLElement>(".wx-cards") ?? null;
  if (cards) return cards;
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** Render one branch from its accumulated raw items. The root list is the
 *  component's `data` prop; every other branch is provided to SVAR, which
 *  replaces the branch's children with what we hand it. Returns the rows the
 *  branch now shows. */
async function provideBranch(svarId: string, state: BranchState): Promise<SvarItem[]> {
  const tree = { folderId: state.shelfId, items: state.items, hasMore: state.hasMore };
  if (svarId === ROOT_SVAR_ID) {
    unclaimItems(rootChildren);
    rootChildren = toRootSvarItems(tree, claimedIds);
    indexFolders(rootChildren);
    files.value = rootChildren;
    return rootChildren;
  }
  const api = fmApi;
  if (!api) return [];
  unclaimSubtree(svarId);
  const children = toBranchSvarItems(tree, svarId, claimedIds);
  indexFolders(children);
  await api.exec("provide-data", { id: svarId, data: children });
  return children;
}

/** Append the next page of a branch, if the backend has more. `depth` bounds
 *  the top-up loop for branches whose first page does not fill the pane.
 *  Stale pages (a write happened since they were read) are re-read from the
 *  start first, up to the depth the user had loaded, so appending never
 *  resurrects deleted, renamed, or moved rows. */
async function loadMore(svarId: string, depth = 0): Promise<void> {
  const state = branchStates.get(svarId);
  if (!state || state.loading) return;
  if (!state.hasMore && !state.stale) return;
  const restore = state.stale ? state.loaded : 0;
  if (state.stale) {
    state.items = [];
    state.loaded = 0;
    state.hasMore = true;
    state.stale = false;
  }
  state.loading = true;
  loadingMore.value = true;
  // Re-rendering the branch replaces its rows, so hold the pane's position.
  const pane = scrollHost();
  const scrollTop = pane?.scrollTop ?? 0;
  try {
    do {
      const page = await fetchTree(state.shelfId, state.loaded);
      // A Refresh or navigation may have replaced the state while we waited.
      if (branchStates.get(svarId) !== state) return;
      state.items = [...state.items, ...page.items];
      state.loaded += page.items.length;
      state.hasMore = page.hasMore;
    } while (state.hasMore && state.loaded < restore);
    await provideBranch(svarId, state);
    if (pane) {
      await nextTick();
      pane.scrollTop = scrollTop;
    }
  } catch (err) {
    if (err instanceof AuthRequiredError) return;
    if (restore > 0) {
      // A re-read after a write failed: stay stale so the next attempt retries
      // from the first page instead of appending onto a half-dropped list.
      state.stale = true;
    } else {
      state.hasMore = false;
    }
    notice.value = err instanceof Error ? err.message : String(err);
  } finally {
    state.loading = false;
    loadingMore.value = false;
  }
  if (depth >= MAX_AUTO_PAGES || !state.hasMore || activeBranch.value?.svarId !== svarId) return;
  await nextTick();
  const host = scrollHost();
  if (!host) return;
  // Only top up while the loaded rows still leave the pane empty: once the
  // content overflows, scrolling (or Load more) drives the next page.
  if (host.scrollTop + host.clientHeight >= host.scrollHeight - SCROLL_TRIGGER_MARGIN) {
    await loadMore(svarId, depth + 1);
  }
}

/** Mark every branch's cached pages as out of date after a write. The visible
 *  branch already shows the change (SVAR applied it locally); the flag only
 *  forces the next append to re-read from the backend. */
function invalidateBranchPages(): void {
  for (const state of branchStates.values()) state.stale = true;
}

/** Load a branch from its first page: on open, on Refresh, after an import, and
 *  while crawling for a deep link. `autofill` keeps going while the branch is too
 *  short to scroll. Returns the rows the branch shows, and rethrows on failure so
 *  each caller decides what the user sees. */
async function loadBranch(
  svarId: string,
  shelfId: string | null,
  autofill = true,
): Promise<SvarItem[] | null> {
  if (svarId !== ROOT_SVAR_ID && !fmApi) return null;
  if (branchStates.get(svarId)?.loading) return null;
  const state: BranchState = {
    shelfId,
    items: [],
    loaded: 0,
    hasMore: true,
    loading: true,
    stale: false,
  };
  branchStates.set(svarId, state);
  let children: SvarItem[] | null = null;
  try {
    const page = await fetchTree(shelfId, 0);
    state.items = page.items;
    state.loaded = page.items.length;
    state.hasMore = page.hasMore;
    children = await provideBranch(svarId, state);
    notice.value = null;
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the caller gets the same error.
    branchStates.delete(svarId);
    throw err;
  } finally {
    state.loading = false;
  }
  if (autofill) await loadMore(svarId);
  return children;
}

/** Re-fetch one branch in place (virtual folders' Refresh entry, and after an
 *  import): re-syncs from the backend without reloading the page. */
async function refreshBranch(svarId: string, shelfId: string): Promise<void> {
  try {
    await loadBranch(svarId, shelfId);
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the navigation is already underway.
    if (err instanceof AuthRequiredError) return;
    notice.value = err instanceof Error ? err.message : String(err);
  }
}

/** Reached the end of the loaded rows of the visible branch. The listener runs in
 *  the capture phase on `document`, so the event target is the pane that scrolled
 *  (scroll events do not bubble, and SVAR scrolls inside its cards pane). Scrolls
 *  from elsewhere on the page (the import dialog, teleported to the body) are
 *  ignored so they cannot hijack the pane the trigger measures. */
function onScrollCapture(event: Event): void {
  const branch = activeBranch.value;
  if (!branch) return;
  const target = event.target;
  if (target instanceof HTMLElement) {
    if (shelfHost.value?.contains(target)) scroller = target;
    else if (target !== document.body && target !== document.scrollingElement) return;
  }
  const host = scrollHost();
  if (!host) return;
  if (host.scrollTop + host.clientHeight < host.scrollHeight - SCROLL_TRIGGER_MARGIN) return;
  void loadMore(branch.svarId);
}

/** Header "Load more" button: same path as the scroll trigger, for keyboards and
 *  for when the pane is not the scroller. */
async function loadMoreNow(): Promise<void> {
  const branch = activeBranch.value;
  if (!branch) return;
  await loadMore(branch.svarId);
}

function onInit(api: unknown) {
  const fm = (fmApi = api as FilemanagerApi);
  // Shelf locks cards mode: block every mode change (toolbar, hotkeys, programmatic).
  fm.intercept("set-mode", () => false);
  // Double-clicking a file opens SVAR's `open-file` action (cards view, no default
  // handler): route it to the Papra PDF viewer instead. Folders are unaffected
  // (their double-click fires set-path).
  fm.intercept("open-file", (ev: { id?: string }) => {
    const entry = ev?.id ? fm.getFile(ev.id) : null;
    const url = entry?.links?.viewerUrl;
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    return false;
  });
  // Every navigation updates the URL, making the current folder shareable.
  // Current-folder tracking runs for programmatic navigations too (deep links,
  // history), so only the history push itself is guarded. The active branch is
  // what infinite scroll appends to, so it is tracked before that guard.
  fm.on("select-file", () => {
    queueMicrotask(refreshUnfiledSelection);
  });
  fm.on("set-path", (ev: { id?: string }) => {
    const entry = ev?.id ? fm.getFile(ev.id) : null;
    currentFolder.value =
      entry?.shelfKind === "folder" && entry.shelfId
        ? { svarId: entry.id, shelfId: entry.shelfId }
        : null;
    const svarId = ev?.id || ROOT_SVAR_ID;
    activeBranch.value = {
      svarId,
      shelfId: svarId === ROOT_SVAR_ID ? null : entry?.shelfId ?? null,
    };
    if (entry?.shelfId !== UNFILED_FOLDER_ID) selectedUnfiledDocumentIds.value = [];
    else refreshUnfiledSelection();
    if (applyingHistoryEntry || !ev?.id) return;
    notice.value = null;
    writeFolderParam(entry?.shelfId ?? null);
  });
  // Folder creation persists to the backend first; the local row is added only
  // with the real backend identity attached. Files never reach here: uploads go
  // through the file input (openUpload), which posts them to the backend.
  fm.intercept("create-file", (ev: { file?: Record<string, unknown>; parent?: string }) => {
    const file = ev?.file;
    if (!file || file.__shelfSynced || file.type !== "folder") return;
    void createFolderRemote(fm, file, ev.parent ?? "/");
    return false;
  });
  // Rename persists folders only: document names live in Papra, and the
  // virtuals cannot be renamed. Files keep today's local-only behavior.
  fm.intercept("rename-file", (ev: { id?: string; name?: unknown; __shelfSynced?: boolean }) => {
    if (!ev?.id || ev.__shelfSynced) return;
    const entry = fm.getFile(ev.id);
    if (!entry || entry.type !== "folder") {
      notice.value = "Document names come from Papra and cannot be renamed here.";
      return false;
    }
    if (entry.shelfKind !== "folder" || !entry.shelfId) {
      notice.value = "This folder cannot be renamed.";
      return false;
    }
    void renameFolderRemote(fm, ev.id, entry.shelfId, ev.name);
    return false;
  });
  // Moves persist documents by placement (folders have no move contract yet).
  // Dropping onto root unfiles (placements are dropped). Same-folder drops are
  // no-ops: let the store skip them without an API call.
  fm.intercept(
    "move-files",
    (ev: { ids?: string[]; target?: string; __shelfSynced?: boolean; newIds?: string[] }) => {
      if (!ev?.ids || !ev.target || ev.__shelfSynced) return;
      const effective = ev.ids.filter((id) => fm.getFile(id)?.parent !== ev.target);
      if (effective.length === 0) return;
      const placementIds: string[] = [];
      for (const id of effective) {
        const entry = fm.getFile(id);
        if (entry?.shelfKind !== "document" || !entry.placementId) {
          notice.value = "Only documents can be moved for now; folders cannot be moved yet.";
          return false;
        }
        placementIds.push(entry.placementId);
      }
      let targetFolderId: string | null = null;
      if (ev.target !== "/") {
        const target = fm.getFile(ev.target);
        if (!target || target.type !== "folder" || target.shelfKind !== "folder" || !target.shelfId) {
          notice.value = "Documents can only be moved into real folders (or out to root to unfile).";
          return false;
        }
        targetFolderId = target.shelfId;
      }
      void moveEntriesRemote(fm, effective, ev.target, targetFolderId, placementIds);
      return false;
    },
  );
  // Copying would duplicate placements and has no backend endpoint: block it.
  fm.intercept("copy-files", () => {
    notice.value = "Copying is not supported yet — move the document instead.";
    return false;
  });
  // Deletes persist folders (placements cascade) and placements (unfile).
  // Universe/Unfiled rows and the virtual folders themselves have nothing
  // deletable: blocking the whole selection keeps it predictable.
  fm.intercept("delete-files", (ev: { ids?: string[]; __shelfSynced?: boolean }) => {
    if (!ev?.ids || ev.__shelfSynced) return;
    const folderIds: string[] = [];
    const placementIds: string[] = [];
    for (const id of ev.ids) {
      const entry = fm.getFile(id);
      if (entry?.shelfKind === "folder" && entry.shelfId) folderIds.push(entry.shelfId);
      else if (entry?.shelfKind === "document" && entry.placementId) placementIds.push(entry.placementId);
      else {
        notice.value = "Universe/Unfiled contents and virtual folders can't be deleted here.";
        return false;
      }
    }
    if (folderIds.length === 0 && placementIds.length === 0) return false;
    void deleteEntriesRemote(fm, ev.ids, folderIds, placementIds);
    return false;
  });
  // Lazy branch loading: opening a folder asks the backend for its first page.
  fm.on("request-data", async (ev: { id?: string }) => {
    const id = ev?.id;
    // A loaded branch keeps its state (and its pages): SVAR only asks once, and
    // Refresh re-loads it explicitly.
    if (!id || branchStates.has(id)) return;
    const shelfId = fm.getFile(id)?.shelfId;
    if (!shelfId) return;
    try {
      await loadBranch(id, shelfId);
    } catch (err) {
      // apiFetch redirects to /auth/login on 401; the navigation is already underway.
      if (err instanceof AuthRequiredError) return;
      console.error(`[shelf] loading folder ${id} failed`, err);
    }
  });
}

/** Persist a new folder, then let SVAR add the local row with backend identity.
 *  The intercept blocked the local add; re-execing with `__shelfSynced` lets it
 *  through (the store keeps extra props, so the UUID rides along for later
 *  opens, URLs, and deep links). */
async function createFolderRemote(
  fm: FilemanagerApi,
  file: Record<string, unknown>,
  parentSvarId: string,
): Promise<void> {
  const name = typeof file.name === "string" ? file.name.trim() : "";
  if (!name) {
    notice.value = "Folder name is required.";
    return;
  }
  const parent = parentSvarId === "/" ? null : fm.getFile(parentSvarId);
  if (parentSvarId !== "/" && (!parent || parent.shelfKind === "virtual" || !parent.shelfId)) {
    notice.value = "Cannot create folders inside Universe or Unfiled.";
    return;
  }
  try {
    const folder = await createFolder({
      parentId: parent?.shelfId ?? null,
      name,
    });
    invalidateBranchPages();
    notice.value = null;
    const ev: { file: Record<string, unknown>; parent: string; newId?: string } = {
      file: {
        name: folder.name,
        type: "folder",
        shelfId: folder.id,
        shelfKind: "folder",
        shelfFolderId: folder.parentId,
        __shelfSynced: true,
      },
      parent: parentSvarId,
    };
    await fm.exec("create-file", ev);
    // The store assigned the final path id (ev.newId): track it like any
    // loaded row so URLs, deep links, and later branch loads stay consistent.
    if (ev.newId) {
      claimedIds.add(ev.newId);
      const created = fm.getFile(ev.newId);
      if (created) indexFolders([created]);
    }
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the navigation is already underway.
    if (err instanceof AuthRequiredError) return;
    notice.value = err instanceof Error ? err.message : String(err);
  }
}

/** Persist a folder rename, then let SVAR rename the local row. The path id
 *  changes with the display name, so the id index follows it (URLs are
 *  backend-id based and keep working). */
async function renameFolderRemote(
  fm: FilemanagerApi,
  svarId: string,
  folderId: string,
  rawName: unknown,
): Promise<void> {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  if (!name) {
    notice.value = "Folder name is required.";
    return;
  }
  try {
    const folder = await renameFolder(folderId, { name });
    invalidateBranchPages();
    notice.value = null;
    const ev: { id: string; name: string; __shelfSynced?: boolean; newId?: string } = {
      id: svarId,
      name: folder.name,
      __shelfSynced: true,
    };
    await fm.exec("rename-file", ev);
    if (ev.newId) {
      claimedIds.delete(svarId);
      claimedIds.add(ev.newId);
      folderPathByShelfId.set(folderId, ev.newId);
    }
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the navigation is already underway.
    if (err instanceof AuthRequiredError) return;
    notice.value = err instanceof Error ? err.message : String(err);
  }
}

/** Persist document moves, then let SVAR move the local rows. Placement ids
 *  survive the move (only the folder changes); the scope prop is patched. */
async function moveEntriesRemote(
  fm: FilemanagerApi,
  svarIds: string[],
  targetSvarId: string,
  targetFolderId: string | null,
  placementIds: string[],
): Promise<void> {
  try {
    await moveEntries({ placementIds, targetFolderId });
    invalidateBranchPages();
    notice.value = null;
    const ev: { ids: string[]; target: string; __shelfSynced?: boolean; newIds?: string[] } = {
      ids: [...svarIds],
      target: targetSvarId,
      __shelfSynced: true,
    };
    await fm.exec("move-files", ev);
    const mapping = ev.newIds ?? [];
    svarIds.forEach((oldId, i) => {
      const newId = mapping[i];
      if (!newId || newId === oldId) return;
      claimedIds.delete(oldId);
      claimedIds.add(newId);
      const moved = fm.getFile(newId);
      if (moved) moved.shelfFolderId = targetFolderId;
    });
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the navigation is already underway.
    if (err instanceof AuthRequiredError) return;
    notice.value = err instanceof Error ? err.message : String(err);
  }
}

/** Persist deletes, then let SVAR remove the local rows. Freed path ids and
 *  id mappings are dropped; a URL pointing at a deleted folder falls back to
 *  root on next load, so the address bar follows suit when it is stale. */
async function deleteEntriesRemote(
  fm: FilemanagerApi,
  svarIds: string[],
  folderIds: string[],
  placementIds: string[],
): Promise<void> {
  try {
    await deleteEntries({ folderIds, placementIds });
    invalidateBranchPages();
    notice.value = null;
    await fm.exec("delete-files", { ids: [...svarIds], __shelfSynced: true });
    const removed = new Set(svarIds);
    for (const id of removed) claimedIds.delete(id);
    for (const [shelfId, path] of folderPathByShelfId) {
      if (removed.has(path)) folderPathByShelfId.delete(shelfId);
    }
    const current = readFolderParam();
    if (current !== null && !folderPathByShelfId.has(current)) writeFolderParam(null);
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the navigation is already underway.
    if (err instanceof AuthRequiredError) return;
    notice.value = err instanceof Error ? err.message : String(err);
  }
}

onMounted(async () => {
  window.addEventListener("popstate", onPopState);
  // Capture phase: scroll events do not bubble, so this catches the pane that
  // actually scrolls (SVAR's cards view) as well as the document itself.
  document.addEventListener("scroll", onScrollCapture, { capture: true, passive: true });
  try {
    await loadBranch(ROOT_SVAR_ID, null);
    // The store picks up :data through a watcher: wait a tick so the deep link
    // below navigates the loaded tree instead of being reset by the re-init.
    await nextTick();
    // Deep link: open the shared folder once root data is in place.
    const target = readFolderParam();
    if (target !== null) await openFolderByShelfId(target);
  } catch (err) {
    // apiFetch redirects to /auth/login on 401; the navigation is already underway.
    if (err instanceof AuthRequiredError) return;
    loadError.value = err instanceof Error ? err.message : String(err);
    files.value = ensureVirtualFolders([], claimedIds);
  } finally {
    loading.value = false;
  }
});

onUnmounted(() => {
  window.removeEventListener("popstate", onPopState);
  document.removeEventListener("scroll", onScrollCapture, { capture: true });
});
</script>

<template>
  <Willow>
    <div ref="shelfHost" class="shelf">
      <header class="shelf-bar">
        <h1>PapraShelf</h1>
        <button
          v-if="isUnfiledBranch && selectedUnfiledDocumentIds.length"
          class="shelf-action"
          @click="openFolderPicker"
        >
          Add to folder ({{ selectedUnfiledDocumentIds.length }})
        </button>
        <button
          v-if="currentFolder"
          class="shelf-action"
          :disabled="uploading"
          @click="openUpload"
        >
          Upload
        </button>
        <button v-if="currentFolder" class="shelf-action" @click="openImport">
          Import from Papra
        </button>
        <button v-if="!loading && !loadError" class="shelf-action" @click="signOut">Sign out</button>
        <button
          v-if="!loading && canLoadMore && !loadingMore"
          class="shelf-action"
          @click="loadMoreNow"
        >
          Load more
        </button>
        <span v-if="loading" class="shelf-badge">loading folders…</span>
        <span v-else-if="loadingMore" class="shelf-badge">loading more…</span>
        <span v-else-if="loadError" class="shelf-badge shelf-badge-error"
          >API unreachable — showing Universe &amp; Unfiled</span
        >
        <span v-else-if="uploadBadge" class="shelf-badge">{{ uploadBadge }}</span>
        <span v-else-if="notice" class="shelf-badge shelf-badge-error">{{ notice }}</span>
        <span v-else class="shelf-badge">live from /api/tree</span>
      </header>
      <input
        ref="uploadInput"
        class="shelf-file-input"
        type="file"
        multiple
        @change="onUploadPicked"
      />
      <Filemanager
        :data="files"
        :init="onInit"
        :menuOptions="menuOptions"
        mode="cards"
        preview
      />
      <FolderPicker
        v-if="folderPickerOpen"
        :document-count="selectedUnfiledDocumentIds.length"
        :fetch-children="fetchFolderPickerChildren"
        :search-folders="searchFolders"
        :on-confirm="confirmUnfiledFiling"
        @close="folderPickerOpen = false"
      />
      <ImportDialog
        v-if="importOpen && currentFolder"
        :folder-id="currentFolder.shelfId"
        :folder-path="currentFolder.svarId"
        :initial-query="lastImportQuery"
        :search-documents="searchPapra"
        :import-document="importPapraForDialog"
        @close="onImportClose"
        @imported="onImported"
      />
    </div>
  </Willow>
</template>

<style>
html,
body,
#app {
  height: 100%;
  margin: 0;
}
.shelf {
  display: flex;
  flex-direction: column;
  height: 100vh;
}
.shelf-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
}
.shelf-badge {
  font-size: 12px;
  opacity: 0.7;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 2px 10px;
}
.shelf-badge-error {
  opacity: 1;
  color: #9a3412;
  border-color: currentColor;
}
.shelf-action {
  font-size: 12px;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 2px 12px;
  background: transparent;
  cursor: pointer;
}
.shelf-action:hover {
  background: rgba(0, 0, 0, 0.06);
}
.shelf-action:disabled {
  opacity: 0.55;
  cursor: default;
}
/* Upload target: never rendered, only clicked by the header button and the
   folder body menu (openUpload). */
.shelf-file-input {
  display: none;
}
/* Shelf locks cards mode (see set-mode intercept above): hide the toolbar
   mode switcher. Depends on SVAR 2.x markup (.wx-modes in FilemanagerToolbar,
   verified against @svar-ui/vue-filemanager 2.6.0 dist). */
.wx-toolbar .wx-modes {
  display: none;
}
</style>
