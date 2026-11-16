// Shelf context menus: Papra links for files only (never folders), and a
// restricted menu for the virtual folders (Universe/Unfiled).
//
// The backend resolves Papra page URLs per item (TreeItem.links in
// src/shared) and the app only renders what the API serves —
// no Papra URL is ever constructed here.
//
// Execution relies on SVAR's option-level `handler` (IMenuOption.handler,
// verified in @svar-ui/vue-menu 2.6.0 dist + types): it runs on row click
// before Filemanager's own handler, which safely ignores our unknown ids.
import { getMenuOptions } from "@svar-ui/vue-filemanager";
import type {
  IFileMenuOption,
  IParsedEntity,
  TContextMenuType,
} from "@svar-ui/vue-filemanager";
import type { ShelfLinks } from "../../shared/index";
import { isVirtualFolderId } from "../../shared/index";
import type { SvarItem } from "./explorerAdapter";

export interface ShelfMenuContext {
  /** Re-fetch one branch in place (virtual folders' Refresh entry). */
  refreshBranch?: (svarId: string, shelfId: string) => void;
  /** Open the OS file picker for the current folder (offered in folder bodies
   *  only when App provides it — i.e. from inside a real folder, never
   *  root/virtuals). */
  openUploadPicker?: () => void;
  /** Open the import dialog (offered in folder bodies only when App provides
   *  it — i.e. from inside a real folder, never root/virtuals). */
  openImportDialog?: () => void;
}

function openInNewTab(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

function papraLinkOption(
  id: string,
  text: string,
  icon: string,
  url: string | undefined,
): IFileMenuOption | null {
  if (!url) return null;
  return { id, text, icon, hotkey: "", handler: () => openInNewTab(url) };
}

/** File context menu: SVAR defaults + Papra links (files only). */
export function fileMenuOptions(item?: IParsedEntity): IFileMenuOption[] {
  const links = (item as IParsedEntity & { links?: ShelfLinks } | undefined)?.links;
  // IFileMenuOption requires hotkey, so backfill the ones SVAR omits (separators).
  const options: IFileMenuOption[] = getMenuOptions("file").map((o) => ({
    hotkey: "",
    ...o,
  }));
  const extra = [
    papraLinkOption("open-pdf-viewer", "View PDF", "wxi-eye", links?.viewerUrl),
    papraLinkOption("open-in-papra", "View in Papra", "wxi-file", links?.detailUrl),
  ].filter((o): o is IFileMenuOption => o !== null);
  if (extra.length > 0) options.push({ type: "separator", hotkey: "" }, ...extra);
  return options;
}

/** Root menuOptions for <Filemanager>. Papra links appear on files only;
 *  the virtual folders (Universe/Unfiled) get a restricted menu instead of
 *  the structural actions that would all fail on them. */
export function shelfMenuOptions(
  mode: TContextMenuType,
  item?: IParsedEntity,
  ctx: ShelfMenuContext = {},
): IFileMenuOption[] {
  const row = item as (IParsedEntity & Partial<SvarItem>) | undefined;
  if (mode === "folder" && row?.shelfKind === "virtual") {
    return virtualFolderMenuOptions(row, ctx);
  }
  if (mode === "file") {
    // Rows scoped to a virtual branch (Universe/Unfiled) carry no placement,
    // so every structural action would fail: Papra links only.
    if (row && isVirtualFolderId(row.shelfFolderId ?? null)) {
      return virtualFileMenuOptions(row);
    }
    return fileMenuOptions(item);
  }
  if (mode === "body" && (ctx.openUploadPicker || ctx.openImportDialog)) {
    const options: IFileMenuOption[] = getMenuOptions(mode).map((o) => ({
      hotkey: "",
      ...o,
    }));
    const extra: IFileMenuOption[] = [];
    if (ctx.openUploadPicker) {
      extra.push({
        id: "upload-to-folder",
        text: "Upload to this folder…",
        icon: "mdi mdi-upload",
        hotkey: "",
        handler: () => ctx.openUploadPicker?.(),
      });
    }
    if (ctx.openImportDialog) {
      extra.push({
        id: "import-from-papra",
        text: "Import from Papra…",
        icon: "mdi mdi-import",
        hotkey: "",
        handler: () => ctx.openImportDialog?.(),
      });
    }
    options.push({ type: "separator", hotkey: "" }, ...extra);
    return options;
  }
  return getMenuOptions(mode).map((o) => ({ hotkey: "", ...o }));
}

/** Virtual root folders: rename/delete/move/copy/paste-into are all meaningless
 *  (and blocked at the action layer), so the menu is just Refresh — re-syncing
 *  the branch on demand, the only way to refresh without reloading. */
function virtualFolderMenuOptions(
  item: IParsedEntity & Partial<SvarItem>,
  ctx: ShelfMenuContext,
): IFileMenuOption[] {
  const shelfId = typeof item.shelfId === "string" ? item.shelfId : undefined;
  const refresh = ctx.refreshBranch;
  if (!shelfId || !refresh) return [];
  const svarId = item.id;
  return [
    {
      id: "refresh",
      text: "Refresh",
      icon: "mdi mdi-refresh",
      hotkey: "",
      handler: () => refresh(svarId, shelfId),
    },
  ];
}

/** Structural file actions that can never apply to virtual-branch rows. */
const VIRTUAL_FILE_HIDDEN_IDS = new Set(["copy", "move", "rename", "delete", "paste"]);

function isSeparatorOption(o: IFileMenuOption): boolean {
  const meta = o as IFileMenuOption & { comp?: string; type?: string };
  return meta.comp === "separator" || meta.type === "separator";
}

/** Drop leading/trailing separators and collapse consecutive ones, so a
 *  filtered menu never renders stray dividers. */
function trimSeparators(options: IFileMenuOption[]): IFileMenuOption[] {
  let start = 0;
  let end = options.length;
  while (start < end && isSeparatorOption(options[start])) start += 1;
  while (end > start && isSeparatorOption(options[end - 1])) end -= 1;
  const out: IFileMenuOption[] = [];
  for (let i = start; i < end; i += 1) {
    const option = options[i];
    if (isSeparatorOption(option) && out.length > 0 && isSeparatorOption(out[out.length - 1])) {
      continue;
    }
    out.push(option);
  }
  return out;
}

/** File rows under Universe/Unfiled: a launchpad into Papra. Copy, move,
 *  rename, delete, and paste-into are meaningless without a placement (and
 *  blocked at the action layer), leaving Download plus the Papra links. */
function virtualFileMenuOptions(item: IParsedEntity & Partial<SvarItem>): IFileMenuOption[] {
  const base = trimSeparators(
    getMenuOptions("file")
      .map((o) => ({ hotkey: "", ...o }))
      .filter((o) => {
        const meta = o as IFileMenuOption & { id?: string; comp?: string };
        return meta.comp === "separator" || (meta.id !== undefined && !VIRTUAL_FILE_HIDDEN_IDS.has(meta.id));
      }),
  );
  const extra = [
    papraLinkOption("open-pdf-viewer", "View PDF", "wxi-eye", item.links?.viewerUrl),
    papraLinkOption("open-in-papra", "View in Papra", "wxi-file", item.links?.detailUrl),
  ].filter((o): o is IFileMenuOption => o !== null);
  if (extra.length > 0) base.push({ type: "separator", hotkey: "" }, ...extra);
  return base;
}
