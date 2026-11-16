<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import type { PapraDocumentSummary } from "../../shared/index";

const props = defineProps<{
  /** Backend UUID of the destination (always a real folder, never root/virtual). */
  folderId: string;
  /** Display path of the destination, e.g. "/Invoices". */
  folderPath: string;
  /** Restored query from the previous open ("" on first open). */
  initialQuery: string;
  searchDocuments: (query: string) => Promise<PapraDocumentSummary[]>;
  importDocument: (papraDocumentId: string) => Promise<{ placementId: string }>;
}>();

const emit = defineEmits<{
  /** Dialog dismissed: carries the query so App can restore it next open. */
  close: [query: string];
  /** A document was filed: App closes the dialog and refreshes the folder. */
  imported: [payload: { placementId: string; folderId: string }];
}>();

const query = ref(props.initialQuery);
const results = ref<PapraDocumentSummary[]>([]);
// Filed in this session: rows stay listed but flip to Imported so the user can
// keep importing more (dialog intentionally stays open between imports).
const importedIds = ref<string[]>([]);
const searching = ref(false);
const searchError = ref<string | null>(null);
const searchedOnce = ref(false);
const importingId = ref<string | null>(null);
const importError = ref<string | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);

let searchTimer: number | undefined;
let searchToken = 0;

function runSearch(raw: string): void {
  const term = raw.trim();
  window.clearTimeout(searchTimer);
  if (!term) {
    results.value = [];
    searching.value = false;
    searchError.value = null;
    searchedOnce.value = false;
    return;
  }
  searching.value = true;
  searchError.value = null;
  searchTimer = window.setTimeout(async () => {
    const token = ++searchToken;
    try {
      const docs = await props.searchDocuments(term);
      if (token !== searchToken) return;
      results.value = docs;
      searchedOnce.value = true;
    } catch (err) {
      if (token !== searchToken) return;
      searchError.value = err instanceof Error ? err.message : String(err);
      results.value = [];
    } finally {
      if (token === searchToken) searching.value = false;
    }
  }, 300);
}

watch(query, (next) => runSearch(next));

function isImported(doc: PapraDocumentSummary): boolean {
  return importedIds.value.includes(doc.papraDocumentId);
}

async function importOne(doc: PapraDocumentSummary): Promise<void> {
  if (importingId.value || isImported(doc)) return;
  importingId.value = doc.papraDocumentId;
  importError.value = null;
  try {
    const placement = await props.importDocument(doc.papraDocumentId);
    importedIds.value = [...importedIds.value, doc.papraDocumentId];
    emit("imported", { placementId: placement.placementId, folderId: props.folderId });
  } catch (err) {
    importError.value = err instanceof Error ? err.message : String(err);
  } finally {
    importingId.value = null;
  }
}

function close(): void {
  emit("close", query.value);
}

function onKeydown(ev: KeyboardEvent): void {
  if (ev.key === "Escape") close();
}

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  searchInput.value?.focus();
  if (query.value.trim()) runSearch(query.value);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown);
  window.clearTimeout(searchTimer);
});
</script>

<template>
  <Teleport to="body">
    <div class="import-overlay" @click.self="close">
      <div class="import-dialog" role="dialog" aria-modal="true" aria-label="Import from Papra">
        <header class="import-head">
          <h2>Import into {{ folderPath }}</h2>
          <button class="import-x" aria-label="Close" @click="close">×</button>
        </header>
        <input
          ref="searchInput"
          v-model="query"
          class="import-search"
          type="search"
          placeholder="Search by name, content, or tag…"
          autocomplete="off"
        />
        <div class="import-results">
          <p v-if="searching" class="import-hint">Searching…</p>
          <p v-else-if="searchError" class="import-error">{{ searchError }}</p>
          <p v-else-if="!searchedOnce" class="import-hint">
            Type to search Papra. Plain words match names and content; try <code>tag:invoice</code>.
          </p>
          <p v-else-if="results.length === 0" class="import-hint">No documents found.</p>
          <ul v-else class="import-list">
            <li v-for="doc in results" :key="doc.papraDocumentId" class="import-row">
              <span class="import-name" :class="{ 'import-name-done': isImported(doc) }">{{
                doc.name
              }}</span>
              <span class="import-id">{{ doc.papraDocumentId }}</span>
              <button
                class="import-go"
                :class="{ 'import-go-done': isImported(doc) }"
                :disabled="importingId !== null || isImported(doc)"
                @click="importOne(doc)"
              >
                {{ importingId === doc.papraDocumentId ? "Importing…" : isImported(doc) ? "Imported ✓" : "Import" }}
              </button>
            </li>
          </ul>
        </div>
        <div class="import-list-note">Imports are saved instantly — keep picking, then close.</div>
        <p v-if="importError" class="import-error import-error-foot">{{ importError }}</p>
        <footer class="import-foot">
          <button class="import-cancel" @click="close">Close</button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* Teleported outside <Willow>, so the theme font var is out of scope here:
   restate it with the identical fallback (matches .wx-willow-theme).
   Form controls need it explicitly: they never inherit fonts by default. */
.import-overlay,
.import-overlay input,
.import-overlay button {
  font-family: var(--wx-font-family, "Open Sans", Arial, Helvetica, sans-serif);
}
.import-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 10vh 16px 16px;
  z-index: 1000;
}
.import-dialog {
  background: #fff;
  color: #111;
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25);
  width: min(560px, 100%);
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.import-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #eee;
}
.import-head h2 {
  font-size: 16px;
  margin: 0;
}
.import-x {
  border: 0;
  background: transparent;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}
.import-search {
  margin: 12px 16px 0;
  padding: 8px 12px;
  font-size: 14px;
  border: 1px solid #ccc;
  border-radius: 8px;
}
.import-results {
  overflow-y: auto;
  padding: 8px 16px;
  min-height: 120px;
}
.import-hint {
  opacity: 0.6;
  font-size: 14px;
}
.import-hint code {
  background: rgba(0, 0, 0, 0.06);
  border-radius: 4px;
  padding: 1px 5px;
}
.import-error {
  color: #9a3412;
  font-size: 14px;
}
.import-error-foot {
  padding: 0 16px;
}
.import-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.import-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid #f0f0f0;
}
.import-name {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 600;
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.import-name-done {
  opacity: 0.55;
  text-decoration: line-through;
}
.import-id {
  font-size: 12px;
  opacity: 0.55;
  font-family: monospace;
}
.import-go {
  margin-left: auto;
  flex: none;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  background: #1f2937;
  border: 0;
  border-radius: 999px;
  padding: 4px 14px;
  cursor: pointer;
}
.import-go:disabled {
  opacity: 0.55;
  cursor: default;
}
.import-go-done {
  background: #16a34a;
}
.import-list-note {
  padding: 4px 16px;
  font-size: 12px;
  opacity: 0.6;
}
.import-foot {
  display: flex;
  justify-content: flex-end;
  padding: 12px 16px;
  border-top: 1px solid #eee;
}
.import-cancel {
  font-size: 13px;
  background: transparent;
  border: 1px solid #ccc;
  border-radius: 999px;
  padding: 4px 14px;
  cursor: pointer;
}
</style>
