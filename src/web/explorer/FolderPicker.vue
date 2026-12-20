<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { FolderSearchMatch, TreeItem } from "../../shared/index";
import FolderTree, { type FolderNode } from "./FolderTree.vue";

const props = defineProps<{
  documentCount: number;
  fetchChildren: (folderId: string | null) => Promise<TreeItem[]>;
  searchFolders: (search: string) => Promise<{ matches: FolderSearchMatch[]; hasMore: boolean }>;
  onConfirm: (folderId: string) => Promise<void>;
}>();

const emit = defineEmits<{ close: [] }>();

const roots = ref<FolderNode[]>([]);
const selected = ref<FolderNode | null>(null);
const query = ref("");
const searching = ref(false);
const filing = ref(false);
const error = ref<string | null>(null);
let searchTimer: number | undefined;
let searchToken = 0;

function nodeFromItem(item: TreeItem): FolderNode {
  return {
    id: item.id,
    name: item.name,
    parentId: item.folderId,
    children: [],
    loaded: false,
    loading: false,
    expanded: false,
    matchOnly: false,
  };
}

function nodeById(nodes: FolderNode[], id: string): FolderNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const nested = nodeById(node.children, id);
    if (nested) return nested;
  }
  return null;
}

const selectedPath = computed(() => {
  if (!selected.value) return "";
  const parts: string[] = [];
  let node: FolderNode | null = selected.value;
  while (node) {
    parts.unshift(node.name);
    node = node.parentId ? nodeById(roots.value, node.parentId) : null;
  }
  return parts.join(" / ");
});

async function loadChildren(node: FolderNode | null): Promise<FolderNode[]> {
  const folderId = node?.id ?? null;
  if (node) node.loading = true;
  try {
    const items = await props.fetchChildren(folderId);
    const children = items
      .filter((item) => item.kind === "folder" && !item.virtual)
      .map(nodeFromItem);
    if (node) {
      node.children = children;
      node.loaded = true;
    }
    return children;
  } finally {
    if (node) node.loading = false;
  }
}

async function toggle(node: FolderNode): Promise<void> {
  if (!node.loaded) await loadChildren(node);
  node.expanded = !node.expanded;
}

function select(node: FolderNode): void {
  selected.value = node;
}

async function runSearch(raw: string): Promise<void> {
  const term = raw.trim();
  window.clearTimeout(searchTimer);
  const token = ++searchToken;
  error.value = null;
  if (!term) {
    searching.value = true;
    try {
      roots.value = await loadChildren(null);
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      searching.value = false;
      selected.value = null;
    }
    return;
  }
  searching.value = true;
  searchTimer = window.setTimeout(async () => {
    try {
      const response = await props.searchFolders(term);
      if (token !== searchToken) return;
      const matchIds = new Set(response.matches.map((match) => match.folderId));
      const pathNodes = new Map<string, FolderNode>();

      for (const match of response.matches) {
        let parent: FolderNode | null = null;
        for (const pathNode of match.path) {
          let node = nodeById(roots.value, pathNode.id);
          if (!node) {
            node = {
              id: pathNode.id,
              name: pathNode.name,
              parentId: pathNode.parentId,
              children: [],
              loaded: false,
              loading: false,
              expanded: true,
              matchOnly: true,
            };
            if (parent) parent.children = [...parent.children.filter((child) => child.id !== node!.id), node];
            else roots.value = [...roots.value.filter((root) => root.id !== node!.id), node];
          }
          node.expanded = true;
          node.matchOnly = !matchIds.has(node.id);
          pathNodes.set(node.id, node);
          parent = node;
        }
      }

      const visibleIds = new Set<string>();
      for (const match of response.matches) {
        for (const pathNode of match.path) visibleIds.add(pathNode.id);
      }
      const prune = (nodes: FolderNode[]): FolderNode[] => nodes
        .filter((node) => visibleIds.has(node.id))
        .map((node) => ({ ...node, children: prune(node.children) }));
      roots.value = prune(roots.value);
    } catch (err) {
      if (token === searchToken) error.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (token === searchToken) searching.value = false;
    }
  }, 250);
}

watch(query, (next) => void runSearch(next));

async function confirm(): Promise<void> {
  if (!selected.value || filing.value) return;
  filing.value = true;
  error.value = null;
  try {
    await props.onConfirm(selected.value.id);
    emit("close");
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    filing.value = false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") emit("close");
}

onMounted(async () => {
  window.addEventListener("keydown", onKeydown);
  try {
    roots.value = await loadChildren(null);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKeydown);
  window.clearTimeout(searchTimer);
});
</script>

<template>
  <Teleport to="body">
    <div class="folder-picker-overlay" @click.self="emit('close')">
      <section class="folder-picker" role="dialog" aria-modal="true" aria-label="Choose a folder">
        <header class="folder-picker-head">
          <div>
            <h2>Add to folder</h2>
            <p>{{ documentCount }} {{ documentCount === 1 ? "document" : "documents" }} selected</p>
          </div>
          <button class="folder-picker-x" aria-label="Close" @click="emit('close')">×</button>
        </header>

        <input
          v-model="query"
          class="folder-picker-search"
          type="search"
          placeholder="Search folders"
          autocomplete="off"
          autofocus
        />

        <div class="folder-picker-tree" role="tree">
          <p v-if="searching" class="folder-picker-hint">Searching folders…</p>
          <p v-else-if="error" class="folder-picker-error">{{ error }}</p>
          <p v-else-if="roots.length === 0" class="folder-picker-hint">
            {{ query.trim() ? "No matching folders." : "No folders yet." }}
          </p>
          <FolderTree
            v-else
            :nodes="roots"
            :selected-id="selected?.id ?? null"
            :depth="0"
            @toggle="toggle"
            @select="select"
          />
        </div>

        <footer class="folder-picker-foot">
          <div class="folder-picker-selected">
            <span>Destination</span>
            <strong>{{ selectedPath || "Choose a folder" }}</strong>
          </div>
          <div class="folder-picker-actions">
            <button class="folder-picker-cancel" :disabled="filing" @click="emit('close')">Cancel</button>
            <button class="folder-picker-confirm" :disabled="!selected || filing" @click="confirm">
              {{ filing ? "Adding…" : "Add to folder" }}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.folder-picker-overlay,
.folder-picker-overlay input,
.folder-picker-overlay button {
  font-family: var(--wx-font-family, "Open Sans", Arial, Helvetica, sans-serif);
}
.folder-picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 8vh 16px 16px;
  background: rgba(17, 24, 39, 0.42);
}
.folder-picker {
  width: min(680px, 100%);
  height: min(620px, 84vh);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
  color: #111827;
  border: 1px solid #d1d5db;
  border-radius: 8px;
  box-shadow: 0 16px 48px rgba(17, 24, 39, 0.24);
}
.folder-picker-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 14px 16px 12px;
  border-bottom: 1px solid #e5e7eb;
}
.folder-picker-head h2 { margin: 0; font-size: 16px; }
.folder-picker-head p { margin: 3px 0 0; font-size: 12px; color: #6b7280; }
.folder-picker-x { width: 28px; height: 28px; border: 0; background: transparent; color: #6b7280; cursor: pointer; font-size: 20px; }
.folder-picker-search { margin: 12px 16px; height: 36px; border: 1px solid #d1d5db; border-radius: 6px; padding: 0 12px; font-size: 14px; }
.folder-picker-search:focus { outline: 2px solid #93c5fd; outline-offset: 1px; border-color: #60a5fa; }
.folder-picker-tree { flex: 1; min-height: 0; overflow-y: auto; border-top: 1px solid #f3f4f6; padding: 8px 0; }
.folder-picker-hint, .folder-picker-error { margin: 16px; font-size: 13px; color: #6b7280; }
.folder-picker-error { color: #9a3412; }
.folder-tree-row { display: flex; align-items: center; min-height: 36px; border-radius: 6px; margin: 1px 8px; }
.folder-tree-row:hover { background: #f3f4f6; }
.folder-tree-row-selected { background: #dbeafe; }
.folder-tree-row-selected:hover { background: #bfdbfe; }
.folder-tree-disclosure { flex: 0 0 28px; width: 28px; height: 28px; border: 0; background: transparent; color: #6b7280; cursor: pointer; font-size: 12px; }
.folder-tree-name { flex: 1; min-width: 0; height: 36px; display: flex; align-items: center; gap: 8px; border: 0; background: transparent; text-align: left; cursor: pointer; color: inherit; }
.folder-tree-name span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder-tree-icon { color: #6b7280; font-size: 12px; }
.folder-picker-foot { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 68px; padding: 10px 16px; border-top: 1px solid #e5e7eb; }
.folder-picker-selected { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.folder-picker-selected span { font-size: 11px; color: #6b7280; }
.folder-picker-selected strong { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.folder-picker-actions { display: flex; gap: 8px; flex: none; }
.folder-picker-cancel, .folder-picker-confirm { height: 34px; border-radius: 6px; padding: 0 14px; font-size: 13px; cursor: pointer; }
.folder-picker-cancel { border: 1px solid #d1d5db; background: #fff; color: #374151; }
.folder-picker-confirm { border: 1px solid #1f2937; background: #1f2937; color: #fff; }
.folder-picker-confirm:disabled, .folder-picker-cancel:disabled { opacity: 0.55; cursor: default; }
@media (max-width: 600px) {
  .folder-picker-overlay { padding: 0; }
  .folder-picker { width: 100%; height: 100%; border: 0; border-radius: 0; }
  .folder-picker-foot { align-items: stretch; flex-direction: column; }
  .folder-picker-selected strong { max-width: 100%; }
  .folder-picker-actions { justify-content: flex-end; }
}
</style>
