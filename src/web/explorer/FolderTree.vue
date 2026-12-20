<script setup lang="ts">
export interface FolderNode {
  id: string;
  name: string;
  parentId: string | null;
  children: FolderNode[];
  loaded: boolean;
  loading: boolean;
  expanded: boolean;
  matchOnly: boolean;
}

defineProps<{ nodes: FolderNode[]; selectedId: string | null; depth: number }>();

const emit = defineEmits<{ toggle: [node: FolderNode]; select: [node: FolderNode] }>();
</script>

<template>
  <template v-for="node in nodes" :key="node.id">
    <div
      class="folder-tree-row"
      :class="{ 'folder-tree-row-selected': selectedId === node.id }"
      :style="{ paddingLeft: `${12 + depth * 20}px` }"
      role="treeitem"
      :aria-selected="selectedId === node.id"
      :aria-expanded="node.expanded"
    >
      <button
        class="folder-tree-disclosure"
        :disabled="node.loading"
        :aria-label="node.expanded ? 'Collapse folder' : 'Expand folder'"
        @click.stop="emit('toggle', node)"
      >{{ node.loading ? "…" : node.expanded ? "▾" : "▸" }}</button>
      <button class="folder-tree-name" @click="emit('select', node)">
        <span class="folder-tree-icon">▰</span>
        <span>{{ node.name }}</span>
      </button>
    </div>
    <FolderTree
      v-if="node.expanded"
      :nodes="node.children"
      :selected-id="selectedId"
      :depth="depth + 1"
      @toggle="emit('toggle', $event)"
      @select="emit('select', $event)"
    />
  </template>
</template>

<style scoped>
.folder-tree-row { display: flex; align-items: center; min-height: 36px; border-radius: 6px; margin: 1px 8px; }
.folder-tree-row:hover { background: #f3f4f6; }
.folder-tree-row-selected { background: #dbeafe; }
.folder-tree-row-selected:hover { background: #bfdbfe; }
.folder-tree-disclosure { flex: 0 0 28px; width: 28px; height: 28px; border: 0; background: transparent; color: #6b7280; cursor: pointer; font-size: 12px; }
.folder-tree-name { flex: 1; min-width: 0; height: 36px; display: flex; align-items: center; gap: 8px; border: 0; background: transparent; text-align: left; cursor: pointer; color: inherit; }
.folder-tree-name span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.folder-tree-icon { color: #6b7280; font-size: 12px; }
</style>
