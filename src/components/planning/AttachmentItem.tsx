"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import { X, Maximize2, Loader2, FileText, Check, Type, AlertCircle, UtensilsCrossed } from "lucide-react";
import { PlanningAttachment } from "@/lib/types";
import ImagePreviewModal from "@/components/ui/ImagePreviewModal";
import PdfThumbnail from "./PdfThumbnail";

interface AttachmentItemProps {
    attachment: PlanningAttachment;
    onDelete: (attachmentId: string) => Promise<void>;
    onShowMenuItems?: (menuCatalogId: string) => void;
    isSelected?: boolean;
    onToggleSelect?: (attachmentId: string) => void;
    selectionMode?: boolean;
}

export function AttachmentItem({
    attachment,
    onDelete,
    onShowMenuItems,
    isSelected = false,
    onToggleSelect,
    selectionMode = false,
}: AttachmentItemProps) {
    const [showPreview, setShowPreview] = useState(false);
    const [showTextPreview, setShowTextPreview] = useState(false);
    const [imageError, setImageError] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    // Determine file type
    const isPdf = attachment.contentType === "application/pdf" ||
        attachment.storagePath?.toLowerCase().endsWith(".pdf");
    const isWordDoc = attachment.contentType === "application/msword" ||
        attachment.contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
        attachment.storagePath?.toLowerCase().match(/\.(doc|docx)$/);
    const isImage = !isPdf && !isWordDoc;

    // OCR status
    const hasExtractedText = !!attachment.extractedText;
    const ocrStatus = attachment.ocrStatus;

    // Open Word docs in new tab when preview is requested
    useEffect(() => {
        if (isWordDoc && showPreview && attachment.downloadUrl) {
            window.open(attachment.downloadUrl, "_blank");
            setShowPreview(false);
        }
    }, [isWordDoc, showPreview, attachment.downloadUrl]);

    const handleClick = (e: React.MouseEvent) => {
        // If in selection mode or shift/cmd is held, toggle selection
        if (selectionMode || e.shiftKey || e.metaKey || e.ctrlKey) {
            e.preventDefault();
            onToggleSelect?.(attachment.id);
        } else {
            setShowPreview(true);
        }
    };

    const handleCheckboxClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onToggleSelect?.(attachment.id);
    };

    const handleDelete = async () => {
        setIsDeleting(true);
        try {
            await onDelete(attachment.id);
        } finally {
            setIsDeleting(false);
        }
    };

    return (
        <>
            {/* Compact thumbnail - 120x120 fixed size */}
            <button
                onClick={handleClick}
                className={`relative w-[120px] h-[120px] rounded-lg overflow-hidden border-2 transition-all cursor-pointer flex-shrink-0 bg-[var(--bg-tertiary)] ${
                    isSelected
                        ? "border-[var(--accent-primary)] ring-2 ring-[var(--accent-primary)]/30"
                        : "border-[var(--border-primary)] hover:border-[var(--accent-primary)]"
                }`}
            >
                {isImage ? (
                    // Image preview
                    !imageError && attachment.downloadUrl ? (
                        <Image
                            src={attachment.downloadUrl}
                            alt=""
                            fill
                            className={`object-cover transition-opacity ${isSelected ? "opacity-80" : ""}`}
                            sizes="120px"
                            onError={() => setImageError(true)}
                        />
                    ) : (
                        <div className="absolute inset-0 flex items-center justify-center text-[var(--text-muted)]">
                            <span className="text-[10px]">No preview</span>
                        </div>
                    )
                ) : isPdf ? (
                    // PDF thumbnail preview
                    <PdfThumbnail
                        url={attachment.downloadUrl}
                        className={`absolute inset-0 ${isSelected ? "opacity-80" : ""}`}
                    />
                ) : (
                    // Word doc preview (can't render client-side)
                    <div className={`absolute inset-0 flex flex-col items-center justify-center text-[var(--text-muted)] p-2 ${isSelected ? "opacity-80" : ""}`}>
                        <FileText size={32} className="mb-1 text-[var(--accent-primary)]" />
                        <span className="text-[9px] text-center font-medium truncate w-full">
                            {attachment.fileName || "Document"}
                        </span>
                    </div>
                )}

                {/* Selection checkbox */}
                <div
                    onClick={handleCheckboxClick}
                    className={`absolute top-1.5 left-1.5 w-5 h-5 rounded border-2 flex items-center justify-center transition-all ${
                        isSelected
                            ? "bg-[var(--accent-primary)] border-[var(--accent-primary)] text-white"
                            : "bg-black/40 border-white/60 hover:border-white"
                    }`}
                >
                    {isSelected && <Check size={12} strokeWidth={3} />}
                </div>

                {/* File type badge */}
                {!isSelected && (
                    <div className="absolute bottom-1 right-1 px-1.5 py-0.5 bg-black/60 rounded text-white text-[9px] font-medium">
                        {isPdf ? "PDF" : isWordDoc ? "DOC" : "IMG"}
                    </div>
                )}

                {/* Bottom indicators row (for images only) */}
                {isImage && !isSelected && (
                    <div className="absolute bottom-1 left-1 right-9 flex items-center gap-1">
                        {/* Menu badge - shown when attachment is detected as a menu */}
                        {attachment.isMenu && attachment.menuCatalogId && (
                            <div
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onShowMenuItems?.(attachment.menuCatalogId!);
                                }}
                                className="px-1.5 py-0.5 bg-emerald-500/80 rounded text-white text-[9px] font-medium flex items-center gap-1 cursor-pointer hover:bg-emerald-600/80"
                                title="Click to view menu items"
                            >
                                <UtensilsCrossed size={8} />
                                Menu
                            </div>
                        )}

                        {/* OCR status indicator */}
                        <div
                            onClick={(e) => {
                                e.stopPropagation();
                                if (hasExtractedText) {
                                    setShowTextPreview(true);
                                }
                            }}
                            className={`px-1.5 py-0.5 rounded text-[9px] font-medium flex items-center gap-1 ${
                                ocrStatus === "pending"
                                    ? "bg-yellow-500/80 text-white"
                                    : ocrStatus === "complete" && hasExtractedText
                                    ? "bg-green-500/80 text-white cursor-pointer hover:bg-green-600/80"
                                    : ocrStatus === "no-text"
                                    ? "bg-gray-500/60 text-white"
                                    : ocrStatus === "error"
                                    ? "bg-red-500/80 text-white"
                                    : ""
                            }`}
                            title={
                                ocrStatus === "pending"
                                    ? "Extracting text..."
                                    : hasExtractedText
                                    ? "Click to view extracted text"
                                    : ocrStatus === "no-text"
                                    ? "No text detected"
                                    : ocrStatus === "error"
                                    ? "Text extraction failed"
                                    : ""
                            }
                        >
                            {ocrStatus === "pending" ? (
                                <>
                                    <Loader2 size={8} className="animate-spin" />
                                    OCR
                                </>
                            ) : ocrStatus === "complete" && hasExtractedText ? (
                                <>
                                    <Type size={8} />
                                    Text
                                </>
                            ) : ocrStatus === "no-text" ? (
                                <>
                                    <Type size={8} />
                                    —
                                </>
                            ) : ocrStatus === "error" ? (
                                <>
                                    <AlertCircle size={8} />
                                    Err
                                </>
                            ) : null}
                        </div>
                    </div>
                )}
            </button>

            {/* Preview modal for images */}
            {isImage && attachment.downloadUrl && (
                <ImagePreviewModal
                    isOpen={showPreview}
                    onClose={() => setShowPreview(false)}
                    imageUrl={attachment.downloadUrl}
                    title="Attachment"
                    onDelete={handleDelete}
                />
            )}

            {/* PDF preview modal */}
            {isPdf && showPreview && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
                    onClick={() => setShowPreview(false)}
                >
                    <div
                        className="relative w-full max-w-4xl h-[90vh] bg-white rounded-lg overflow-hidden"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="absolute top-2 right-2 z-10 flex gap-2">
                            <button
                                onClick={handleDelete}
                                disabled={isDeleting}
                                className="p-2 bg-[var(--bg-secondary)] hover:bg-red-500/20 text-[var(--text-primary)] hover:text-red-500 rounded-full transition-colors disabled:opacity-50"
                                title="Delete attachment"
                            >
                                {isDeleting ? (
                                    <Loader2 size={16} className="animate-spin" />
                                ) : (
                                    <X size={16} />
                                )}
                            </button>
                            <a
                                href={attachment.downloadUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-2 bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-primary)] rounded-full transition-colors"
                                title="Open in new tab"
                            >
                                <Maximize2 size={16} />
                            </a>
                            <button
                                onClick={() => setShowPreview(false)}
                                className="p-2 bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] text-[var(--text-primary)] rounded-full transition-colors"
                                title="Close"
                            >
                                <X size={16} />
                            </button>
                        </div>
                        <iframe
                            src={attachment.downloadUrl}
                            className="w-full h-full"
                            title={attachment.fileName || "PDF Preview"}
                        />
                    </div>
                </div>
            )}

            {/* Extracted text preview modal */}
            {showTextPreview && attachment.extractedText && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
                    onClick={() => setShowTextPreview(false)}
                >
                    <div
                        className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl max-w-lg w-full max-h-[80vh] shadow-xl flex flex-col"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Header */}
                        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                            <div className="flex items-center gap-2">
                                <Type size={18} className="text-[var(--accent-primary)]" />
                                <h3 className="font-semibold text-[var(--text-primary)]">
                                    Extracted Text
                                </h3>
                            </div>
                            <button
                                onClick={() => setShowTextPreview(false)}
                                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="flex-1 overflow-y-auto p-4">
                            <p className="text-xs text-[var(--text-muted)] mb-3">
                                This text was automatically extracted from the image (prices excluded).
                                The AI planning assistant will use this information.
                            </p>
                            <pre className="text-sm text-[var(--text-primary)] whitespace-pre-wrap font-mono bg-[var(--bg-secondary)] rounded-lg p-3">
                                {attachment.extractedText}
                            </pre>
                        </div>

                        {/* Footer */}
                        <div className="px-4 py-3 border-t border-[var(--border-primary)]">
                            <button
                                onClick={() => setShowTextPreview(false)}
                                className="w-full px-4 py-2 text-sm font-medium text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors"
                            >
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}

export default AttachmentItem;
