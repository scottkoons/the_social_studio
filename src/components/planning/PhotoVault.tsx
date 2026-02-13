"use client";

import { useCallback, useState, useEffect, useRef } from "react";
import { useDropzone } from "react-dropzone";
import { ImagePlus, Loader2, Upload, Trash2, X, CheckSquare, Square, Sparkles, CheckCircle, ClipboardPaste } from "lucide-react";
import { usePhotoVault } from "@/hooks/usePhotoVault";
import { useTopics } from "@/hooks/useTopics";
import PhotoVaultItem from "./PhotoVaultItem";
import SmartMatchingButton from "./SmartMatchingButton";
import PhotoMatchPanel from "./PhotoMatchPanel";

interface PhotoVaultProps {
    monthId: string;
    hasDirection?: boolean;
    hasAttachments?: boolean;
}

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PhotoVault({ monthId, hasDirection = false, hasAttachments = false }: PhotoVaultProps) {
    const {
        photos,
        loading,
        error,
        uploadPhoto,
        updateNote,
        deletePhoto,
        analyzePhoto,
        analyzeAllPhotos: _analyzeAllPhotos,
        runSmartMatching,
        updatePhotoTopicOverride,
        updatePhotoOcrOverride,
        clearPhotoOcrOverride,
        isUploading,
        uploadProgress,
        isAnalyzing,
        analyzingPhotoId,
        isMatching,
    } = usePhotoVault({ monthId });

    const { topics } = useTopics({ monthId });

    // Selection state
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    // Bulk analyze state
    const [isBulkAnalyzing, setIsBulkAnalyzing] = useState(false);
    const [bulkAnalyzeProgress, setBulkAnalyzeProgress] = useState({ completed: 0, total: 0 });
    const [showAnalyzeComplete, setShowAnalyzeComplete] = useState(false);

    // Match panel state
    const [matchPanelPhotoId, setMatchPanelPhotoId] = useState<string | null>(null);
    const matchPanelPhoto = matchPanelPhotoId ? photos.find(p => p.id === matchPanelPhotoId) : null;

    const selectionMode = selectedIds.size > 0;
    const hasContent = hasDirection || hasAttachments;

    // Paste-to-upload: track flash indicator
    const [pasteFlash, setPasteFlash] = useState(false);
    const vaultRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handlePaste = async (e: ClipboardEvent) => {
            if (isUploading) return;

            const items = e.clipboardData?.items;
            if (!items) return;

            const imageFiles: File[] = [];
            for (const item of items) {
                if (item.type.startsWith("image/")) {
                    const file = item.getAsFile();
                    if (file) imageFiles.push(file);
                }
            }

            if (imageFiles.length === 0) return;

            // Prevent the paste from going to other inputs
            e.preventDefault();

            // Flash indicator
            setPasteFlash(true);
            setTimeout(() => setPasteFlash(false), 800);

            for (const file of imageFiles) {
                try {
                    await uploadPhoto(file);
                } catch (err) {
                    console.error("Failed to upload pasted image:", err);
                }
            }
        };

        document.addEventListener("paste", handlePaste);
        return () => document.removeEventListener("paste", handlePaste);
    }, [uploadPhoto, isUploading]);

    const onDrop = useCallback(async (acceptedFiles: File[]) => {
        // Upload files sequentially
        for (const file of acceptedFiles) {
            try {
                await uploadPhoto(file);
            } catch (err) {
                console.error("Failed to upload:", file.name, err);
            }
        }
    }, [uploadPhoto]);

    const { getRootProps, getInputProps, isDragActive } = useDropzone({
        onDrop,
        accept: { "image/*": [] },
        multiple: true,
        disabled: isUploading,
    });

    // Selection handlers
    const handleToggleSelect = (photoId: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(photoId)) {
                next.delete(photoId);
            } else {
                next.add(photoId);
            }
            return next;
        });
    };

    const handleSelectAll = () => {
        setSelectedIds(new Set(photos.map((p) => p.id)));
    };

    const handleClearSelection = () => {
        setSelectedIds(new Set());
    };

    // Bulk delete
    const handleBulkDelete = async () => {
        setIsDeleting(true);
        try {
            // Delete photos one by one
            for (const photoId of selectedIds) {
                await deletePhoto(photoId);
            }
            // Clear selection after successful delete
            setSelectedIds(new Set());
            setShowDeleteConfirm(false);
        } catch (err) {
            console.error("Failed to delete photos:", err);
        } finally {
            setIsDeleting(false);
        }
    };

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
                Failed to load photos: {error}
            </div>
        );
    }

    return (
        <div ref={vaultRef} className="space-y-3">
            {/* Analysis complete notification */}
            {showAnalyzeComplete && (
                <div className="flex items-center gap-2 px-3 py-2 bg-green-500/10 border border-green-500/30 rounded-lg animate-in fade-in duration-200">
                    <CheckCircle size={16} className="text-green-500" />
                    <span className="text-sm font-medium text-green-600 dark:text-green-400">
                        Analysis complete! {bulkAnalyzeProgress.total} photo{bulkAnalyzeProgress.total !== 1 ? "s" : ""} analyzed.
                    </span>
                    <button
                        onClick={() => setShowAnalyzeComplete(false)}
                        className="ml-auto p-1 text-green-500 hover:text-green-600 hover:bg-green-500/10 rounded transition-colors"
                    >
                        <X size={14} />
                    </button>
                </div>
            )}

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
                    <div className="flex items-center gap-2">
                        <button
                            onClick={async () => {
                                const photoIds = Array.from(selectedIds);
                                const total = photoIds.length;
                                setIsBulkAnalyzing(true);
                                setBulkAnalyzeProgress({ completed: 0, total });
                                setShowAnalyzeComplete(false);

                                for (let i = 0; i < photoIds.length; i++) {
                                    const photoId = photoIds[i];
                                    try {
                                        await analyzePhoto(photoId);
                                    } catch (err) {
                                        console.error(`Failed to analyze photo ${photoId}:`, err);
                                    }
                                    // Remove from selection after analyzing
                                    setSelectedIds(prev => {
                                        const next = new Set(prev);
                                        next.delete(photoId);
                                        return next;
                                    });
                                    setBulkAnalyzeProgress({ completed: i + 1, total });
                                }

                                setIsBulkAnalyzing(false);
                                setShowAnalyzeComplete(true);
                                // Auto-hide completion message after 3 seconds
                                setTimeout(() => setShowAnalyzeComplete(false), 3000);
                            }}
                            disabled={isAnalyzing || isBulkAnalyzing}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-[var(--accent-primary)] bg-[var(--accent-bg)] border border-[var(--accent-primary)]/30 hover:bg-[var(--accent-primary)]/10 rounded-lg transition-colors disabled:opacity-50"
                        >
                            {isBulkAnalyzing ? (
                                <>
                                    <Loader2 size={14} className="animate-spin" />
                                    Analyzing {bulkAnalyzeProgress.completed}/{bulkAnalyzeProgress.total}...
                                </>
                            ) : (
                                <>
                                    <Sparkles size={14} />
                                    Analyze ({selectedIds.size})
                                </>
                            )}
                        </button>
                        <button
                            onClick={() => setShowDeleteConfirm(true)}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-[var(--status-error)] hover:bg-[var(--status-error)]/90 rounded-lg transition-colors"
                        >
                            <Trash2 size={14} />
                            Delete
                        </button>
                    </div>
                </div>
            )}

            {/* Header with dropzone and smart matching button */}
            <div className="flex items-center gap-3">
                {/* Compact upload dropzone */}
                <div
                    {...getRootProps()}
                    className={`
                        flex-1 border-2 border-dashed rounded-lg px-4 py-3 text-center cursor-pointer transition-colors
                        ${isDragActive
                            ? "border-[var(--accent-primary)] bg-[var(--accent-bg)]"
                            : "border-[var(--border-primary)] hover:border-[var(--border-primary-hover)]"
                        }
                        ${isUploading ? "opacity-50 cursor-not-allowed" : ""}
                    `}
                >
                    <input {...getInputProps()} />

                    <div className="flex items-center justify-center gap-2">
                        {isUploading && uploadProgress ? (
                            <>
                                <Loader2 size={16} className="animate-spin text-[var(--accent-primary)]" />
                                <span className="text-sm text-[var(--accent-primary)]">
                                    {uploadProgress.phase === "compressing" ? "Compressing..." : "Uploading..."}
                                </span>
                                {uploadProgress.compressedSize && (
                                    <span className="text-xs text-[var(--text-muted)]">
                                        ({formatFileSize(uploadProgress.compressedSize)})
                                    </span>
                                )}
                            </>
                        ) : isDragActive ? (
                            <>
                                <Upload size={16} className="text-[var(--accent-primary)]" />
                                <span className="text-sm text-[var(--accent-primary)]">Drop to upload</span>
                            </>
                        ) : pasteFlash ? (
                            <>
                                <ClipboardPaste size={16} className="text-[var(--accent-primary)]" />
                                <span className="text-sm text-[var(--accent-primary)]">Pasted! Uploading...</span>
                            </>
                        ) : (
                            <>
                                <ImagePlus size={16} className="text-[var(--text-muted)]" />
                                <span className="text-sm text-[var(--text-secondary)]">
                                    Drop, click, or paste to add photos
                                </span>
                            </>
                        )}
                    </div>
                </div>

                {/* Smart matching button */}
                <SmartMatchingButton
                    onRunMatching={runSmartMatching}
                    disabled={isMatching}
                    hasPhotos={photos.length > 0}
                    hasContent={hasContent}
                />
            </div>

            {/* Photo gallery - dense flex layout */}
            {photos.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {photos.map((photo, index) => (
                        <PhotoVaultItem
                            key={photo.id}
                            photo={photo}
                            photoNumber={index + 1}
                            onUpdateNote={updateNote}
                            onDelete={deletePhoto}
                            onAnalyze={analyzePhoto}
                            onShowMatchPanel={setMatchPanelPhotoId}
                            onOcrOverrideSave={updatePhotoOcrOverride}
                            onOcrOverrideClear={clearPhotoOcrOverride}
                            isSelected={selectedIds.has(photo.id)}
                            onToggleSelect={handleToggleSelect}
                            selectionMode={selectionMode}
                            isAnalyzing={isAnalyzing && analyzingPhotoId === photo.id}
                        />
                    ))}
                </div>
            )}

            {/* Empty state hint */}
            {photos.length === 0 && !isUploading && (
                <p className="text-xs text-[var(--text-muted)] text-center">
                    Upload photos for your content plan. Click any photo to add notes or delete.
                </p>
            )}

            {/* Photo match panel */}
            {matchPanelPhoto && (
                <PhotoMatchPanel
                    photo={matchPanelPhoto}
                    topics={topics}
                    isOpen={!!matchPanelPhotoId}
                    onClose={() => setMatchPanelPhotoId(null)}
                    onOverrideTopic={(topicId, topicTitle) =>
                        updatePhotoTopicOverride(matchPanelPhoto.id, topicId, topicTitle)
                    }
                />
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
                                    Delete {selectedIds.size} photo{selectedIds.size !== 1 ? "s" : ""}?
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
                                This will permanently remove {selectedIds.size === 1 ? "this photo" : "these photos"} from this month&apos;s Photo Vault.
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
        </div>
    );
}

export default PhotoVault;
