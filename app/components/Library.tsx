"use client";

import { useState, useEffect, useRef } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  db,
  flattenDirs,
  deleteDirectoryTree,
  type DirRow,
  type UrlRow,
} from "../lib/db";
import { exportFolder, exportUrl, importBundle } from "../lib/transfer";
import { UrlSegment } from "../lib/types";
import { useLibraryAvailable } from "../lib/use-library-available";
import { ANALYTICS_EVENTS, trackEvent } from "../lib/analytics";

interface LibraryProps {
  onLoad: (data: { originalUrl: string; segments: UrlSegment[] }) => void;
  open: boolean;
  onClose: () => void;
}

// ─── Library actions that are measured ───────────────────────────────────────

async function createFolder(parentId: number | null) {
  await db.directories.add({ name: "New Folder", parentId, createdAt: Date.now() });
  trackEvent(ANALYTICS_EVENTS.folderCreated);
}

async function moveUrl(id: number, directoryId: number | null) {
  await db.savedUrls.update(id, { directoryId });
  trackEvent(ANALYTICS_EVENTS.urlMoved);
}

// ─── Icons ────────────────────────────────────────────────────────────────────

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`w-3 h-3 shrink-0 opacity-40 transition-transform duration-150 ${open ? "" : "-rotate-90"}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0 opacity-50" fill="currentColor">
      <path d="M1.5 3.5A1.5 1.5 0 013 2h3.172a1.5 1.5 0 011.06.44l.83.83A1.5 1.5 0 009.12 3.8H13A1.5 1.5 0 0114.5 5.3v6.2A1.5 1.5 0 0113 13H3a1.5 1.5 0 01-1.5-1.5v-8z" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 16 16" className="w-3 h-3 shrink-0 opacity-40" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.5 9.5l3-3M10 4h2.5v2.5M9 12.5H4.5a2 2 0 01-2-2v-5a2 2 0 012-2H7" />
    </svg>
  );
}

function DotsIcon() {
  return (
    <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="currentColor">
      <circle cx="3" cy="8" r="1.3" />
      <circle cx="8" cy="8" r="1.3" />
      <circle cx="13" cy="8" r="1.3" />
    </svg>
  );
}

// ─── URL Item ─────────────────────────────────────────────────────────────────

interface UrlItemProps {
  url: UrlRow;
  allDirs: DirRow[];
  depth: number;
  onLoad: LibraryProps["onLoad"];
  draggingUrlId: number | null;
  setDraggingUrlId: (id: number | null) => void;
  openMenuId: string | null;
  setOpenMenuId: (id: string | null) => void;
  onExportKey: (key: string) => void;
}

function UrlItem({
  url,
  allDirs,
  depth,
  onLoad,
  draggingUrlId,
  setDraggingUrlId,
  openMenuId,
  setOpenMenuId,
  onExportKey,
}: UrlItemProps) {
  const menuId = `url-${url.id}`;
  const isMenuOpen = openMenuId === menuId;
  const [showMoveTo, setShowMoveTo] = useState(false);
  const flatDirs = flattenDirs(allDirs);

  const handleLoad = () => onLoad({ originalUrl: url.originalUrl, segments: url.segments });

  const handleMove = async (dirId: number | null) => {
    await moveUrl(url.id, dirId);
    setOpenMenuId(null);
    setShowMoveTo(false);
  };

  const handleDelete = async () => {
    if (confirm(`Delete "${url.title}"?`)) {
      await db.savedUrls.delete(url.id);
    }
    setOpenMenuId(null);
  };

  return (
    <div
      className={`group flex items-center gap-1.5 py-1.5 pr-2 rounded-md cursor-pointer hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors ${draggingUrlId === url.id ? "opacity-40" : ""}`}
      style={{ paddingLeft: `${10 + depth * 16}px` }}
      draggable
      onDragStart={(e) => { e.stopPropagation(); setDraggingUrlId(url.id); }}
      onDragEnd={() => setDraggingUrlId(null)}
      onClick={handleLoad}
    >
      <LinkIcon />
      <span className="flex-1 min-w-0 text-xs truncate text-zinc-600 dark:text-zinc-400">
        {url.title}
      </span>

      {/* Menu button */}
      {/* Clicks in the menu (its padding too) mustn't load the URL. */}
      <div className="relative shrink-0" data-menu-container onClick={(e) => e.stopPropagation()}>
        <button
          aria-label={`Actions for ${url.title}`}
          className={`rounded p-0.5 sm:opacity-0 group-hover:opacity-50 hover:!opacity-100 focus-visible:opacity-100 transition-opacity ${isMenuOpen ? "!opacity-100" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            if (isMenuOpen) { setOpenMenuId(null); setShowMoveTo(false); }
            else { setOpenMenuId(menuId); setShowMoveTo(false); }
          }}
        >
          <DotsIcon />
        </button>

        {isMenuOpen && (
          <div className="absolute right-0 top-full mt-1 z-30 min-w-44 rounded-lg border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900 py-1">
            <button
              className="w-full px-3 py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800"
              onClick={(e) => { e.stopPropagation(); handleLoad(); setOpenMenuId(null); }}
            >
              Load in editor
            </button>
            <button
              className="w-full px-3 py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800 flex items-center justify-between"
              onClick={(e) => { e.stopPropagation(); setShowMoveTo((v) => !v); }}
            >
              Move to
              <svg viewBox="0 0 16 16" className={`w-3 h-3 opacity-40 transition-transform ${showMoveTo ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 4l4 4-4 4" />
              </svg>
            </button>

            {showMoveTo && (
              <div role="group" aria-label="Move to folder" className="border-t border-zinc-100 dark:border-zinc-800 pt-1 max-h-44 overflow-y-auto">
                <button
                  className="w-full px-3 py-1.5 text-left text-xs text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                  onClick={(e) => { e.stopPropagation(); handleMove(null); }}
                >
                  No folder
                </button>
                {flatDirs.map(({ dir, depth: d }) => (
                  <button
                    key={dir.id}
                    className="w-full py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800"
                    style={{ paddingLeft: `${12 + d * 12}px` }}
                    onClick={(e) => { e.stopPropagation(); handleMove(dir.id); }}
                  >
                    {dir.name}
                  </button>
                ))}
              </div>
            )}

            <div className="my-1 border-t border-zinc-100 dark:border-zinc-800" />
            <button
              className="w-full px-3 py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800"
              onClick={async (e) => {
                e.stopPropagation();
                setOpenMenuId(null);
                const key = await exportUrl(url);
                onExportKey(key);
              }}
            >
              Export key
            </button>
            <div className="my-1 border-t border-zinc-100 dark:border-zinc-800" />
            <button
              className="w-full px-3 py-1.5 text-left text-xs text-red-500 hover:bg-zinc-50 dark:hover:bg-zinc-800"
              onClick={(e) => { e.stopPropagation(); handleDelete(); }}
            >
              Delete
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Directory Node ────────────────────────────────────────────────────────────

interface DirNodeProps {
  dir: DirRow;
  allDirs: DirRow[];
  allUrls: UrlRow[];
  depth: number;
  onLoad: LibraryProps["onLoad"];
  draggingUrlId: number | null;
  setDraggingUrlId: (id: number | null) => void;
  openMenuId: string | null;
  setOpenMenuId: (id: string | null) => void;
  onExportKey: (key: string) => void;
}

function DirectoryNode({
  dir,
  allDirs,
  allUrls,
  depth,
  onLoad,
  draggingUrlId,
  setDraggingUrlId,
  openMenuId,
  setOpenMenuId,
  onExportKey,
}: DirNodeProps) {
  const [expanded, setExpanded] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(dir.name);
  const [dragOver, setDragOver] = useState(false);
  const renameRef = useRef<HTMLInputElement | null>(null);

  const menuId = `dir-${dir.id}`;
  const isMenuOpen = openMenuId === menuId;

  const children = allDirs.filter((d) => d.parentId === dir.id);
  const urls = allUrls.filter((u) => u.directoryId === dir.id);

  useEffect(() => {
    if (renaming) renameRef.current?.select();
  }, [renaming]);

  const commitRename = async () => {
    const trimmed = newName.trim();
    if (trimmed && trimmed !== dir.name) {
      await db.directories.update(dir.id, { name: trimmed });
    } else {
      setNewName(dir.name);
    }
    setRenaming(false);
  };

  const handleDelete = async () => {
    const hasContent = children.length > 0 || urls.length > 0;
    const msg = hasContent
      ? `Delete "${dir.name}" and all its contents?`
      : `Delete "${dir.name}"?`;
    if (confirm(msg)) await deleteDirectoryTree(allDirs, dir.id);
    setOpenMenuId(null);
  };

  const handleAddSubfolder = async () => {
    await createFolder(dir.id);
    setExpanded(true);
    setOpenMenuId(null);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (draggingUrlId != null) {
      await moveUrl(draggingUrlId, dir.id);
      setDraggingUrlId(null);
    }
  };

  return (
    <div>
      {/* Row */}
      <div
        className={`group flex items-center gap-1 py-1.5 pr-2 rounded-md select-none transition-colors ${
          dragOver
            ? "bg-blue-50 ring-1 ring-blue-200 dark:bg-blue-950/40 dark:ring-blue-800"
            : "hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
        }`}
        style={{ paddingLeft: `${6 + depth * 16}px` }}
        onDragOver={(e) => { if (draggingUrlId != null) { e.preventDefault(); e.stopPropagation(); setDragOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
        onDrop={handleDrop}
      >
        <button
          className="flex items-center gap-1 flex-1 min-w-0"
          onClick={() => setExpanded((v) => !v)}
          onDoubleClick={() => { setRenaming(true); setNewName(dir.name); }}
        >
          <ChevronIcon open={expanded} />
          <FolderIcon />
          {renaming ? (
            <input
              ref={renameRef}
              aria-label="Folder name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") { setNewName(dir.name); setRenaming(false); }
              }}
              onClick={(e) => e.stopPropagation()}
              className="flex-1 min-w-0 text-xs bg-white dark:bg-zinc-800 border border-zinc-300 dark:border-zinc-600 rounded px-1 py-0.5 outline-none"
            />
          ) : (
            <span className="flex-1 min-w-0 text-xs truncate text-zinc-700 dark:text-zinc-300">
              {dir.name}
            </span>
          )}
        </button>

        {/* Menu button */}
        <div className="relative shrink-0" data-menu-container>
          <button
            aria-label={`Actions for ${dir.name}`}
            className={`rounded p-0.5 sm:opacity-0 group-hover:opacity-50 hover:!opacity-100 focus-visible:opacity-100 transition-opacity ${isMenuOpen ? "!opacity-100" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenuId(isMenuOpen ? null : menuId);
            }}
          >
            <DotsIcon />
          </button>

          {isMenuOpen && (
            <div className="absolute right-0 top-full mt-1 z-30 min-w-40 rounded-lg border border-zinc-200 bg-white shadow-lg dark:border-zinc-700 dark:bg-zinc-900 py-1">
              <button
                className="w-full px-3 py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800"
                onClick={(e) => { e.stopPropagation(); setRenaming(true); setNewName(dir.name); setOpenMenuId(null); }}
              >
                Rename
              </button>
              <button
                className="w-full px-3 py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800"
                onClick={(e) => { e.stopPropagation(); handleAddSubfolder(); }}
              >
                New subfolder
              </button>
              <button
                className="w-full px-3 py-1.5 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800"
                onClick={async (e) => {
                  e.stopPropagation();
                  setOpenMenuId(null);
                  const key = await exportFolder(dir.id, allDirs, allUrls);
                  onExportKey(key);
                }}
              >
                Export key
              </button>
              <div className="my-1 border-t border-zinc-100 dark:border-zinc-800" />
              <button
                className="w-full px-3 py-1.5 text-left text-xs text-red-500 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                onClick={(e) => { e.stopPropagation(); handleDelete(); }}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Children */}
      {expanded && (
        <div>
          {children.map((child) => (
            <DirectoryNode
              key={child.id}
              dir={child}
              allDirs={allDirs}
              allUrls={allUrls}
              depth={depth + 1}
              onLoad={onLoad}
              draggingUrlId={draggingUrlId}
              setDraggingUrlId={setDraggingUrlId}
              openMenuId={openMenuId}
              setOpenMenuId={setOpenMenuId}
              onExportKey={onExportKey}
            />
          ))}
          {urls.map((url) => (
            <UrlItem
              key={url.id}
              url={url}
              allDirs={allDirs}
              depth={depth + 1}
              onLoad={onLoad}
              draggingUrlId={draggingUrlId}
              setDraggingUrlId={setDraggingUrlId}
              openMenuId={openMenuId}
              setOpenMenuId={setOpenMenuId}
              onExportKey={onExportKey}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Library ──────────────────────────────────────────────────────────────────

export default function Library({ onLoad, open, onClose }: LibraryProps) {
  const available = useLibraryAvailable();
  const allDirs = (useLiveQuery(
    () => (available ? db.directories.orderBy("createdAt").toArray() : []),
    [available],
  ) ?? []) as DirRow[];
  const allUrls = (useLiveQuery(
    () => (available ? db.savedUrls.orderBy("createdAt").reverse().toArray() : []),
    [available],
  ) ?? []) as UrlRow[];

  const [draggingUrlId, setDraggingUrlId] = useState<number | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [uncatDragOver, setUncatDragOver] = useState(false);

  const [exportKey, setExportKey] = useState<string | null>(null);
  const [exportCopied, setExportCopied] = useState(false);
  const exportTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [showImport, setShowImport] = useState(false);
  const [importKey, setImportKey] = useState("");
  const [importStatus, setImportStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [importing, setImporting] = useState(false);

  const handleExportKey = (key: string) => {
    setExportKey(key);
    setExportCopied(false);
  };

  const handleExportCopy = async (key: string) => {
    await navigator.clipboard.writeText(key);
    trackEvent(ANALYTICS_EVENTS.exportKeyCopied);
    setExportCopied(true);
    setTimeout(() => setExportCopied(false), 2000);
  };

  useEffect(() => {
    if (exportKey) exportTextareaRef.current?.select();
  }, [exportKey]);

  // (The Import button is disabled while the key is empty.)
  const handleImport = async () => {
    setImporting(true);
    setImportStatus(null);
    try {
      const { dirs, urls } = await importBundle(importKey);
      trackEvent(ANALYTICS_EVENTS.exportKeyImported);
      const parts = [];
      if (dirs > 0) parts.push(`${dirs} folder${dirs !== 1 ? "s" : ""}`);
      parts.push(`${urls} URL${urls !== 1 ? "s" : ""}`);
      setImportStatus({ ok: true, msg: `Imported ${parts.join(" and ")}.` });
      setImportKey("");
    } catch {
      setImportStatus({ ok: false, msg: "Invalid or corrupted key." });
    } finally {
      setImporting(false);
    }
  };

  const rootDirs = allDirs.filter((d) => d.parentId === null);
  const uncategorized = allUrls.filter((u) => u.directoryId === null);
  const isEmpty = allDirs.length === 0 && allUrls.length === 0;

  // Close menus on outside click
  useEffect(() => {
    if (!openMenuId) return;
    const close = (e: MouseEvent) => {
      if ((e.target as Element).closest("[data-menu-container]")) return;
      setOpenMenuId(null);
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [openMenuId]);

  const handleDropUncategorized = async (e: React.DragEvent) => {
    e.preventDefault();
    setUncatDragOver(false);
    if (draggingUrlId != null) {
      await moveUrl(draggingUrlId, null);
      setDraggingUrlId(null);
    }
  };

  return (
    <aside
      className={`
        fixed right-0 top-0 bottom-0 z-40 w-72
        transition-transform duration-300 ease-in-out
        ${open ? "translate-x-0" : "translate-x-full"}
        md:sticky md:top-0 md:bottom-auto md:h-screen md:w-64 md:translate-x-0 md:transition-none
        shrink-0 border-l border-zinc-200 dark:border-zinc-800
        flex flex-col bg-white dark:bg-zinc-950
      `}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-zinc-100 dark:border-zinc-800 shrink-0">
        <span className="text-xs font-semibold uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
          Library
        </span>
        <div className="flex items-center gap-1">
          {available && (<>
          <button
            title="Import from key"
            onClick={() => { setShowImport((v) => !v); setImportStatus(null); }}
            className="rounded p-1 text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 dark:hover:text-zinc-300 dark:hover:bg-zinc-800 transition-colors"
          >
            <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 2v8M5 7l3 3 3-3" />
              <path d="M2.5 11v1.5A1.5 1.5 0 004 14h8a1.5 1.5 0 001.5-1.5V11" />
            </svg>
          </button>
          <button
            title="New folder"
            onClick={() => createFolder(null)}
            className="rounded p-1 text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 dark:hover:text-zinc-300 dark:hover:bg-zinc-800 transition-colors"
          >
            <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1.5 4.5A1.5 1.5 0 013 3h3l1.5 1.5H13A1.5 1.5 0 0114.5 5.3v6.2A1.5 1.5 0 0113 13H3a1.5 1.5 0 01-1.5-1.5v-8z" />
              <path d="M8 7v4M6 9h4" />
            </svg>
          </button>
          </>)}
          <button
            title="Close"
            onClick={onClose}
            className="md:hidden rounded p-1 text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 dark:hover:text-zinc-300 dark:hover:bg-zinc-800 transition-colors"
          >
            <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3l10 10M13 3L3 13" />
            </svg>
          </button>
        </div>
      </div>

      {/* Import panel */}
      {showImport && (
        <div className="px-3 py-2.5 border-b border-zinc-100 dark:border-zinc-800 shrink-0 flex flex-col gap-2">
          <textarea
            rows={3}
            value={importKey}
            onChange={(e) => setImportKey(e.target.value)}
            placeholder="Paste export key…"
            className="w-full text-xs font-mono rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-2 py-1.5 outline-none resize-none placeholder:text-zinc-400"
          />
          <div className="flex items-center gap-2">
            <button
              onClick={handleImport}
              disabled={importing || !importKey.trim()}
              className="flex-1 rounded py-1.5 text-xs font-medium bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-40 transition-opacity"
            >
              {importing ? "Importing…" : "Import"}
            </button>
            <button
              onClick={() => { setShowImport(false); setImportKey(""); setImportStatus(null); }}
              className="rounded py-1.5 px-2.5 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
            >
              Cancel
            </button>
          </div>
          {importStatus && (
            <p className={`text-xs ${importStatus.ok ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>
              {importStatus.msg}
            </p>
          )}
        </div>
      )}

      {/* Tree */}
      <div className="flex-1 overflow-y-auto py-2 px-1.5 min-h-0">
        {available === false ? (
          <div className="px-3 py-8 text-center">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">The Library isn&apos;t available in this browser.</p>
            <p className="text-xs text-zinc-400 dark:text-zinc-600 mt-1">
              It needs browser storage (IndexedDB), which is turned off or blocked here. You can still explain and share URLs.
            </p>
          </div>
        ) : isEmpty ? (
          <div className="px-3 py-8 text-center">
            <p className="text-xs text-zinc-400 dark:text-zinc-600">No saved URLs yet.</p>
            <p className="text-xs text-zinc-400 dark:text-zinc-600 mt-1">Parse a URL and click Save.</p>
          </div>
        ) : (
          <>
            {rootDirs.map((dir) => (
              <DirectoryNode
                key={dir.id}
                dir={dir}
                allDirs={allDirs}
                allUrls={allUrls}
                depth={0}
                onLoad={onLoad}
                draggingUrlId={draggingUrlId}
                setDraggingUrlId={setDraggingUrlId}
                openMenuId={openMenuId}
                setOpenMenuId={setOpenMenuId}
                onExportKey={handleExportKey}
              />
            ))}

            {/* Uncategorized */}
            {uncategorized.length > 0 && (
              <div>
                {rootDirs.length > 0 && (
                  <div className="mx-2 my-2 border-t border-zinc-100 dark:border-zinc-800" />
                )}
                <div
                  className={`flex items-center gap-1 px-2 py-1.5 rounded-md transition-colors ${
                    uncatDragOver
                      ? "bg-blue-50 ring-1 ring-blue-200 dark:bg-blue-950/40 dark:ring-blue-800"
                      : ""
                  }`}
                  onDragOver={(e) => { if (draggingUrlId != null) { e.preventDefault(); setUncatDragOver(true); } }}
                  onDragLeave={() => setUncatDragOver(false)}
                  onDrop={handleDropUncategorized}
                >
                  <span className="text-xs font-medium text-zinc-400 dark:text-zinc-600">
                    Uncategorized
                  </span>
                </div>
                {uncategorized.map((url) => (
                  <UrlItem
                    key={url.id}
                    url={url}
                    allDirs={allDirs}
                    depth={0}
                    onLoad={onLoad}
                    draggingUrlId={draggingUrlId}
                    setDraggingUrlId={setDraggingUrlId}
                    openMenuId={openMenuId}
                    setOpenMenuId={setOpenMenuId}
                    onExportKey={handleExportKey}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Local-only notice */}
      <div className="shrink-0 px-4 py-3 border-t border-zinc-100 dark:border-zinc-800">
        <p className="text-xs leading-relaxed text-zinc-400 dark:text-zinc-600">
          <span className="font-semibold text-zinc-500 dark:text-zinc-500">Local only.</span>{" "}
          Use export keys to move items to another browser or device.
        </p>
      </div>

      {/* Export key modal */}
      {exportKey && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-6"
          onClick={() => setExportKey(null)}
        >
          <div
            className="w-full max-w-xs rounded-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-900 p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <p className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">Export key</p>
              <p className="text-xs text-zinc-400 dark:text-zinc-500 mt-0.5">Paste this key in another browser to import.</p>
            </div>
            <textarea
              ref={exportTextareaRef}
              aria-label="Export key"
              readOnly
              rows={5}
              value={exportKey}
              className="w-full text-xs font-mono rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2 py-1.5 outline-none resize-none"
            />
            <div className="flex gap-2">
              <button
                onClick={() => handleExportCopy(exportKey)}
                className="flex-1 rounded py-1.5 text-xs font-medium bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 transition-opacity"
              >
                {exportCopied ? "Copied!" : "Copy key"}
              </button>
              <button
                onClick={() => setExportKey(null)}
                className="rounded py-1.5 px-3 text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
