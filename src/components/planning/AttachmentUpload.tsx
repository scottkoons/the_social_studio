"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { Loader2, Upload, Clipboard, Trash2, X, CheckSquare, Square } from "lucide-react";
import { useAttachments } from "@/hooks/useAttachments";
import { useMenuCatalog } from "@/hooks/useMenuCatalog";
import AttachmentItem from "./AttachmentItem";
import MenuItemsModal from "./MenuItemsModal";

interface AttachmentUploadProps {
    monthId: string;
}

export function AttachmentUpload({ monthId }: AttachmentUploadProps) {
    const {
        attachments,
        loading,
        error,
        uploadAttachment,
        deleteAttachment,
        isUploading,
    } = useAttachments({ monthId });

    const {
        menuCatalogs: _menuCatalogs,
        getMenuCatalogById,
        deleteMenuCatalog,
    } = useMenuCatalog({ monthId });

    const containerRef = useRef<HTMLDivElement>(null);

    // Selection state
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    // Menu items modal state
    const [showMenuItemsForCatalogId, setShowMenuItemsForCatalogId] = useState<string | null>(null);
    const selectedMenuCatalog = showMenuItemsForCatalogId ? getMenuCatalogById(showMenuItemsForCatalogId) : null;

    const selectionMode = selectedIds.size > 0;

    const onDrop = useCallback(async (acceptedFiles: File[]) => {
        for (const file of acceptedFiles) {
            try {
                await uploadAttachment(file);
            } catch (err) {
                console.error("Failed to upload attachment:", file.name, err);
            }
        }
    }, [uploadAttachment]);

    // Handle clipboard paste
    const handlePaste = useCallback(async (e: ClipboardEvent) => {
        if (isUploading) return;

        const items = e.clipboardData?.items;
        if (!items) return;

        for (const item of items) {
            if (item.type.startsWith("image/")) {
                e.preventDefault();
                const blob = item.getAsFile();
                if (blob) {
                    // Create a File with a meaningful name
                    const extension = item.type.split("/")[1] || "png";
                    const filename = `pasted-screenshot-${Date.now()}.${extension}`;
                    const file = new File([blob], filename, { type: item.type });

                    try {
                        await uploadAttachment(file);
                    } catch (err) {
                        console.error("Failed to upload pasted image:", err);
                    }
                }
                break; // Only handle the first image
            }
        }
    }, [isUploading, uploadAttachment]);

    // Listen for paste events on the document
    useEffect(() => {
        const handler = (e: ClipboardEvent) => {
            // Only handle paste if this component's container is focused or contains focus
            const activeElement = document.activeElement;
            const container = containerRef.current;

            // Handle paste if:
            // 1. The container contains the active element, OR
            // 2. The active element is the body (nothing specific is focused)
            if (container && (container.contains(activeElement) || activeElement === document.body)) {
                handlePaste(e);
            }
        };

        document.addEventListener("paste", handler);
        return () => document.removeEventListener("paste", handler);
    }, [handlePaste]);

    // Selection handlers
    const handleToggleSelect = (attachmentId: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(attachmentId)) {
                next.delete(attachmentId);
            } else {
                next.add(attachmentId);
            }
            return next;
        });
    };

    const handleSelectAll = () => {
        setSelectedIds(new Set(attachments.map((a) => a.id)));
    };

    const handleClearSelection = () => {
        setSelectedIds(new Set());
    };

    // Bulk delete
    const handleBulkDelete = async () => {
        setIsDeleting(true);
        try {
            // Delete attachments one by one
            for (const attachmentId of selectedIds) {
                await deleteAttachment(attachmentId);
            }
            // Clear selection after successful delete
            setSelectedIds(new Set());
            setShowDeleteConfirm(false);
        } catch (err) {
            console.error("Failed to delete attachments:", err);
        } finally {
            setIsDeleting(false);
        }
    };

    // Accept all supported file types
    const { getRootProps, getInputProps, isDragActive } = useDropzone({
        onDrop,
        accept: {
            "image/*": [],
            "application/pdf": [".pdf"],
            "application/msword": [".doc"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
        },
        multiple: true,
        disabled: isUploading,
    });

    if (loading) {
        return (
            <div className="flex items-center justify-center p-8">
                <Loader2 size={24} className="animate-spin text-[var(--text-muted)]" />
            </div>
        );
    }

    if (error) {
        return (
            <div className="p-4 text-sm text-[var(--status-error)]">
                Failed to load attachments: {error}
            </div>
        );
    }

    return (
        <div ref={containerRef} className="space-y-3" tabIndex={-1}>
            {/* Bulk actions bar - shown when items are selected */}
            {selectionMode && (
                <div className="flex items-center justify-between gap-3 px-3 py-2 bg-[var(--accent-bg)] border border-[var(--accent-primary)]/30 rounded-lg">
                    <div className="flex items-center gap-3">
                        <span className="text-sm font-medium text-[var(--accent-primary)]">
                            {selectedIds.size} selected
                        </span>
                        <button
                            onClick={handleSelectAll}
                            className="flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                        >
                            <CheckSquare size={14} />
                            Select All
                        </button>
                        <button
                            onClick={handleClearSelection}
                            className="flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                        >
                            <Square size={14} />
                            Clear
                        </button>
                    </div>
                    <button
                        onClick={() => setShowDeleteConfirm(true)}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-[var(--status-error)] hover:bg-[var(--status-error)]/90 rounded-lg transition-colors"
                    >
                        <Trash2 size={14} />
                        Delete
                    </button>
                </div>
            )}

            {/* Upload dropzone */}
            <div
                {...getRootProps()}
                className={`
                    border-2 border-dashed rounded-lg px-4 py-3 text-center cursor-pointer transition-colors
                    ${isDragActive
                        ? "border-[var(--accent-primary)] bg-[var(--accent-bg)]"
                        : "border-[var(--border-primary)] hover:border-[var(--border-primary-hover)]"
                    }
                    ${isUploading ? "opacity-50 cursor-not-allowed" : ""}
                `}
            >
                <input {...getInputProps()} />

                <div className="flex items-center justify-center gap-2">
                    {isUploading ? (
                        <>
                            <Loader2 size={16} className="animate-spin text-[var(--accent-primary)]" />
                            <span className="text-sm text-[var(--accent-primary)]">Uploading...</span>
                        </>
                    ) : isDragActive ? (
                        <>
                            <Upload size={16} className="text-[var(--accent-primary)]" />
                            <span className="text-sm text-[var(--accent-primary)]">Drop here</span>
                        </>
                    ) : (
                        <>
                            <Upload size={16} className="text-[var(--text-muted)]" />
                            <span className="text-sm text-[var(--text-secondary)]">
                                Drop files or paste screenshots
                            </span>
                        </>
                    )}
                </div>
            </div>

            {/* Attachments gallery - dense flex layout like Photo Vault */}
            {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {attachments.map((attachment) => (
                        <AttachmentItem
                            key={attachment.id}
                            attachment={attachment}
                            onDelete={deleteAttachment}
                            onShowMenuItems={setShowMenuItemsForCatalogId}
                            isSelected={selectedIds.has(attachment.id)}
                            onToggleSelect={handleToggleSelect}
                            selectionMode={selectionMode}
                        />
                    ))}
                </div>
            )}

            {/* Empty state hint */}
            {attachments.length === 0 && !isUploading && (
                <p className="text-xs text-[var(--text-muted)] text-center">
                    <span className="flex items-center justify-center gap-1">
                        <Clipboard size={12} />
                        Images, PDFs, Word docs. Paste with Cmd+V.
                    </span>
                </p>
            )}

            {/* Delete confirmation modal */}
            {showDeleteConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                    <div className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl max-w-sm w-full shadow-xl">
                        {/* Header */}
                        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                            <div className="flex items-center gap-2">
                                <Trash2 size={18} className="text-[var(--status-error)]" />
                                <h3 className="font-semibold text-[var(--text-primary)]">
                                    Delete {selectedIds.size} attachment{selectedIds.size !== 1 ? "s" : ""}?
                                </h3>
                            </div>
                            <button
                                onClick={() => setShowDeleteConfirm(false)}
                                disabled={isDeleting}
                                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors disabled:opacity-50"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="p-4">
                            <p className="text-sm text-[var(--text-secondary)]">
                                This will permanently remove {selectedIds.size === 1 ? "this attachment" : "these attachments"} from this month.
                            </p>
                        </div>

                        {/* Actions */}
                        <div className="flex justify-end gap-2 px-4 pb-4">
                            <button
                                onClick={() => setShowDeleteConfirm(false)}
                                disabled={isDeleting}
                                autoFocus
                                className="px-4 py-2 text-sm font-medium text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleBulkDelete}
                                disabled={isDeleting}
                                className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[var(--status-error)] hover:bg-[var(--status-error)]/90 rounded-lg transition-colors disabled:opacity-50"
                            >
                                {isDeleting ? (
                                    <>
                                        <Loader2 size={14} className="animate-spin" />
                                        Deleting...
                                    </>
                                ) : (
                                    <>
                                        <Trash2 size={14} />
                                        Delete
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Menu Items modal */}
            {selectedMenuCatalog && (
                <MenuItemsModal
                    isOpen={!!showMenuItemsForCatalogId}
                    onClose={() => setShowMenuItemsForCatalogId(null)}
                    catalog={selectedMenuCatalog}
                    onDeleteCatalog={async () => {
                        await deleteMenuCatalog(selectedMenuCatalog.id);
                    }}
                />
            )}
        </div>
    );
}

export default AttachmentUpload;
