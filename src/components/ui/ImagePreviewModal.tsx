"use client";

import { useEffect, useCallback, useState, useMemo } from "react";
import { X, Trash2, Loader2, Sparkles, Type, RefreshCw, UtensilsCrossed, AlertTriangle, Edit3, Check, RotateCcw, AlertCircle } from "lucide-react";
import Image from "next/image";
import { VoiceInputButton } from "@/components/ui/VoiceInputButton";

interface ImagePreviewModalProps {
    isOpen: boolean;
    onClose: () => void;
    imageUrl: string;
    title?: string;
    note?: string;
    onNoteChange?: (note: string) => void;
    onDelete?: () => Promise<void>;
    fileSize?: string;
    // Vision analysis props
    visionSummary?: string;
    visionTags?: string[];
    // OCR props (effective text and override controls)
    ocrText?: string;                  // The effective text to display (override or clean)
    ocrTextClean?: string;             // The auto-detected clean text
    ocrOverrideEnabled?: boolean;      // Whether override is active
    ocrTextDeleted?: boolean;          // Whether OCR text was explicitly deleted by user
    onOcrOverrideSave?: (text: string) => Promise<void>;  // Save OCR override
    onOcrOverrideClear?: () => Promise<void>;             // Clear OCR override
    onAnalyze?: () => void;
    isAnalyzing?: boolean;
    // Menu linking props
    menuItemName?: string;
    menuItemDescription?: string;
    menuLinkConfidence?: number;
    menuNeedsClarification?: boolean;
    menuClarificationQuestion?: string;
}

// Regex to detect price patterns
const PRICE_PATTERN = /\$\d+(?:\.\d{2})?|\d+\.\d{2}(?:\s*(?:USD|CAD|EUR|GBP))?/gi;

function containsPrices(text: string): boolean {
    return PRICE_PATTERN.test(text);
}

// Wrapper component handles the early return
export default function ImagePreviewModal(props: ImagePreviewModalProps) {
    if (!props.isOpen) return null;

    return <ImagePreviewModalContent {...props} />;
}

// Inner component contains all hooks - always renders with same hook count
function ImagePreviewModalContent({
    onClose,
    imageUrl,
    title,
    note,
    onNoteChange,
    onDelete,
    fileSize,
    visionSummary,
    visionTags,
    ocrText,
    ocrTextClean,
    ocrOverrideEnabled,
    ocrTextDeleted,
    onOcrOverrideSave,
    onOcrOverrideClear,
    onAnalyze,
    isAnalyzing,
    menuItemName,
    menuItemDescription,
    menuLinkConfidence,
    menuNeedsClarification,
    menuClarificationQuestion,
}: ImagePreviewModalProps) {
    const [localNote, setLocalNote] = useState(note || "");
    const [isDeleting, setIsDeleting] = useState(false);

    // OCR editing state
    const [isEditingOcr, setIsEditingOcr] = useState(false);
    const [editedOcrText, setEditedOcrText] = useState("");
    const [isSavingOcr, setIsSavingOcr] = useState(false);

    // Sync local note with prop
    useEffect(() => {
        setLocalNote(note || "");
    }, [note]);

    // Initialize edited OCR text when starting to edit
    useEffect(() => {
        if (isEditingOcr) {
            setEditedOcrText(ocrText || ocrTextClean || "");
        }
    }, [isEditingOcr, ocrText, ocrTextClean]);

    // Check if edited text contains prices
    const editedTextHasPrices = useMemo(() => {
        return isEditingOcr && editedOcrText ? containsPrices(editedOcrText) : false;
    }, [isEditingOcr, editedOcrText]);

    // Handle ESC key
    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        if (e.key === "Escape") {
            if (isEditingOcr) {
                setIsEditingOcr(false);
            } else {
                onClose();
            }
        }
    }, [onClose, isEditingOcr]);

    // Prevent background scroll and add ESC listener
    useEffect(() => {
        document.body.style.overflow = "hidden";
        document.addEventListener("keydown", handleKeyDown);

        return () => {
            document.body.style.overflow = "";
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [handleKeyDown]);

    // Voice input handler - always defined, conditional logic inside
    const handleVoiceTranscript = useCallback((text: string) => {
        if (!onNoteChange) return;
        // Append transcript to existing note with space separator
        const newNote = localNote ? `${localNote} ${text}` : text;
        setLocalNote(newNote);
        onNoteChange(newNote);
    }, [localNote, onNoteChange]);

    // Close when clicking backdrop
    const handleBackdropClick = (e: React.MouseEvent) => {
        if (e.target === e.currentTarget) {
            if (!isEditingOcr) {
                onClose();
            }
        }
    };

    const handleNoteBlur = () => {
        if (onNoteChange && localNote !== note) {
            onNoteChange(localNote);
        }
    };

    const handleDelete = async () => {
        if (!onDelete) return;
        setIsDeleting(true);
        try {
            await onDelete();
            onClose();
        } finally {
            setIsDeleting(false);
        }
    };

    // OCR editing handlers
    const handleStartEditOcr = () => {
        setIsEditingOcr(true);
    };

    const handleCancelEditOcr = () => {
        setIsEditingOcr(false);
        setEditedOcrText("");
    };

    const handleSaveOcrOverride = async () => {
        if (!onOcrOverrideSave) return;
        setIsSavingOcr(true);
        try {
            await onOcrOverrideSave(editedOcrText);
            setIsEditingOcr(false);
        } finally {
            setIsSavingOcr(false);
        }
    };

    const handleClearOcrOverride = async () => {
        if (!onOcrOverrideClear) return;
        setIsSavingOcr(true);
        try {
            await onOcrOverrideClear();
        } finally {
            setIsSavingOcr(false);
        }
    };

    const handleDeleteOcrText = async () => {
        if (!onOcrOverrideSave) return;
        setIsSavingOcr(true);
        try {
            // Save empty string to mark as "deleted"
            await onOcrOverrideSave("");
            setIsEditingOcr(false);
        } finally {
            setIsSavingOcr(false);
        }
    };

    // Show OCR section if there's text OR if it was explicitly deleted (so user can restore)
    const hasOcrContent = ocrText || ocrTextClean || ocrTextDeleted;
    const canEditOcr = !!onOcrOverrideSave;

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"
            onClick={handleBackdropClick}
        >
            {/* Modal panel */}
            <div className="relative bg-gray-900 rounded-xl shadow-2xl overflow-hidden max-w-[90vw] max-h-[90vh] flex flex-col">
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 bg-gray-800 border-b border-gray-700">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                        <span className="text-sm font-medium text-gray-200 truncate">
                            {title || "Image Preview"}
                        </span>
                        {fileSize && (
                            <span className="text-xs text-gray-500 flex-shrink-0">
                                {fileSize}
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        {onDelete && (
                            <button
                                onClick={handleDelete}
                                disabled={isDeleting}
                                className="p-1.5 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                                title="Delete photo"
                            >
                                {isDeleting ? (
                                    <Loader2 size={18} className="animate-spin" />
                                ) : (
                                    <Trash2 size={18} />
                                )}
                            </button>
                        )}
                        <button
                            onClick={onClose}
                            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
                            title="Close (ESC)"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                {/* Image container */}
                <div className="relative flex items-center justify-center bg-gray-950 p-4" style={{ maxWidth: "90vw", maxHeight: visionSummary || hasOcrContent ? "50vh" : "70vh" }}>
                    <div className="relative" style={{ maxWidth: "calc(90vw - 2rem)", maxHeight: visionSummary || hasOcrContent ? "calc(50vh - 4rem)" : "calc(70vh - 4rem)" }}>
                        <Image
                            src={imageUrl}
                            alt={title || "Preview"}
                            width={1200}
                            height={800}
                            className={`object-contain max-w-full ${visionSummary || hasOcrContent ? "max-h-[calc(50vh-4rem)]" : "max-h-[calc(70vh-4rem)]"}`}
                            style={{ width: "auto", height: "auto" }}
                            priority
                        />
                    </div>
                </div>

                {/* AI Analysis section */}
                {(visionSummary || hasOcrContent || onAnalyze || menuItemName || menuNeedsClarification) && (
                    <div className="px-4 py-3 bg-gray-800 border-t border-gray-700 max-h-[30vh] overflow-y-auto">
                        {/* Menu Item Linking */}
                        {(menuItemName || menuNeedsClarification) && (
                            <div className="mb-3">
                                <div className="flex items-center gap-2 mb-1">
                                    {menuNeedsClarification ? (
                                        <AlertTriangle size={14} className="text-orange-400" />
                                    ) : (
                                        <UtensilsCrossed size={14} className="text-emerald-400" />
                                    )}
                                    <span className="text-xs font-medium text-gray-400">
                                        {menuNeedsClarification ? "Menu Match Needs Clarification" : "Linked Menu Item"}
                                    </span>
                                    {menuLinkConfidence !== undefined && !menuNeedsClarification && (
                                        <span className="text-xs text-gray-500">
                                            {Math.round(menuLinkConfidence * 100)}% match
                                        </span>
                                    )}
                                </div>
                                {menuNeedsClarification && menuClarificationQuestion ? (
                                    <p className="text-sm text-orange-300">{menuClarificationQuestion}</p>
                                ) : menuItemName ? (
                                    <div className="p-2 bg-gray-900 rounded-lg">
                                        <p className="text-sm font-medium text-gray-200">{menuItemName}</p>
                                        {menuItemDescription && (
                                            <p className="text-xs text-gray-400 mt-1">{menuItemDescription}</p>
                                        )}
                                    </div>
                                ) : null}
                            </div>
                        )}

                        {/* Vision Summary */}
                        {visionSummary && (
                            <div className="mb-3">
                                <div className="flex items-center gap-2 mb-1">
                                    <Sparkles size={14} className="text-green-400" />
                                    <span className="text-xs font-medium text-gray-400">AI Description</span>
                                </div>
                                <p className="text-sm text-gray-200">{visionSummary}</p>
                                {visionTags && visionTags.length > 0 && (
                                    <div className="flex flex-wrap gap-1 mt-2">
                                        {visionTags.map((tag, i) => (
                                            <span key={i} className="px-2 py-0.5 text-xs bg-gray-700 text-gray-300 rounded-full">
                                                {tag}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* OCR Text (with editing) */}
                        {(hasOcrContent || isEditingOcr) && (
                            <div className="mb-3">
                                <div className="flex items-center justify-between gap-2 mb-1">
                                    <div className="flex items-center gap-2">
                                        <Type size={14} className={ocrTextDeleted ? "text-gray-500" : "text-blue-400"} />
                                        <span className="text-xs font-medium text-gray-400">
                                            Extracted Text
                                            {ocrTextDeleted && !isEditingOcr && (
                                                <span className="ml-1 text-red-400">(deleted)</span>
                                            )}
                                            {ocrOverrideEnabled && !ocrTextDeleted && !isEditingOcr && (
                                                <span className="ml-1 text-amber-400">(edited)</span>
                                            )}
                                        </span>
                                    </div>
                                    {!isEditingOcr && canEditOcr && (
                                        <div className="flex items-center gap-1">
                                            {ocrOverrideEnabled && onOcrOverrideClear && (
                                                <button
                                                    onClick={handleClearOcrOverride}
                                                    disabled={isSavingOcr}
                                                    className="flex items-center gap-1 px-2 py-1 text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-700 rounded transition-colors disabled:opacity-50"
                                                    title="Revert to auto-detected text"
                                                >
                                                    <RotateCcw size={12} />
                                                    Restore
                                                </button>
                                            )}
                                            {!ocrTextDeleted && ocrTextClean && (
                                                <button
                                                    onClick={handleDeleteOcrText}
                                                    disabled={isSavingOcr}
                                                    className="flex items-center gap-1 px-2 py-1 text-xs text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded transition-colors disabled:opacity-50"
                                                    title="Delete extracted text"
                                                >
                                                    <Trash2 size={12} />
                                                    Delete
                                                </button>
                                            )}
                                            {!ocrTextDeleted && (
                                                <button
                                                    onClick={handleStartEditOcr}
                                                    className="flex items-center gap-1 px-2 py-1 text-xs text-blue-400 hover:text-blue-300 hover:bg-blue-500/10 rounded transition-colors"
                                                >
                                                    <Edit3 size={12} />
                                                    Edit
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {isEditingOcr ? (
                                    <div className="space-y-2">
                                        <textarea
                                            value={editedOcrText}
                                            onChange={(e) => setEditedOcrText(e.target.value)}
                                            className="w-full h-32 text-sm text-gray-200 font-mono bg-gray-900 border border-blue-500/50 rounded-lg p-2 focus:outline-none focus:ring-1 focus:ring-blue-500 resize-y"
                                            placeholder="Enter corrected text..."
                                            autoFocus
                                        />

                                        {/* Price warning */}
                                        {editedTextHasPrices && (
                                            <div className="flex items-start gap-2 p-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
                                                <AlertCircle size={14} className="text-amber-400 flex-shrink-0 mt-0.5" />
                                                <p className="text-xs text-amber-300">
                                                    Heads up: this includes prices. The planner usually excludes prices from captions.
                                                </p>
                                            </div>
                                        )}

                                        <div className="flex items-center justify-end gap-2">
                                            <button
                                                onClick={handleCancelEditOcr}
                                                disabled={isSavingOcr}
                                                className="px-3 py-1.5 text-xs font-medium text-gray-400 hover:text-gray-200 bg-gray-700 hover:bg-gray-600 rounded-lg transition-colors disabled:opacity-50"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                onClick={handleSaveOcrOverride}
                                                disabled={isSavingOcr || !editedOcrText.trim()}
                                                className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors disabled:opacity-50"
                                            >
                                                {isSavingOcr ? (
                                                    <Loader2 size={12} className="animate-spin" />
                                                ) : (
                                                    <Check size={12} />
                                                )}
                                                Save override
                                            </button>
                                        </div>
                                    </div>
                                ) : ocrTextDeleted ? (
                                    <div className="space-y-2">
                                        <div className="p-2 bg-gray-900 border border-red-500/30 rounded-lg">
                                            <p className="text-sm text-gray-500 italic">Text was deleted</p>
                                        </div>
                                        {ocrTextClean && (
                                            <details className="text-xs">
                                                <summary className="text-gray-500 cursor-pointer hover:text-gray-400">
                                                    Show original text
                                                </summary>
                                                <pre className="mt-1 text-gray-500 whitespace-pre-wrap font-mono bg-gray-900/50 rounded p-2 max-h-20 overflow-y-auto">
                                                    {ocrTextClean}
                                                </pre>
                                            </details>
                                        )}
                                    </div>
                                ) : (
                                    <pre className="text-sm text-gray-200 whitespace-pre-wrap font-mono bg-gray-900 rounded-lg p-2 max-h-24 overflow-y-auto">
                                        {ocrText || ocrTextClean || "(No text detected)"}
                                    </pre>
                                )}
                            </div>
                        )}

                        {/* Re-analyze button */}
                        {onAnalyze && (
                            <div className="flex items-center gap-3">
                                <button
                                    onClick={onAnalyze}
                                    disabled={isAnalyzing}
                                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-400 bg-blue-500/10 border border-blue-500/30 hover:bg-blue-500/20 rounded-lg transition-colors disabled:opacity-50"
                                >
                                    {isAnalyzing ? (
                                        <>
                                            <Loader2 size={12} className="animate-spin" />
                                            Analyzing...
                                        </>
                                    ) : (
                                        <>
                                            <RefreshCw size={12} />
                                            {visionSummary ? "Re-analyze" : "Analyze with AI"}
                                        </>
                                    )}
                                </button>
                                {ocrOverrideEnabled && (
                                    <span className="text-xs text-gray-500">
                                        (Your override will be preserved)
                                    </span>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* Note input (if editable) */}
                {onNoteChange !== undefined && (
                    <div className="px-4 py-3 bg-gray-800 border-t border-gray-700">
                        <div className="relative">
                            <input
                                type="text"
                                value={localNote}
                                onChange={(e) => setLocalNote(e.target.value)}
                                onBlur={handleNoteBlur}
                                placeholder="Add a note (only if something isn't obvious)..."
                                className="w-full pl-3 pr-10 py-2 text-sm bg-gray-900 border border-gray-700 rounded-lg text-gray-200 placeholder:text-gray-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            <div className="absolute right-2 top-1/2 -translate-y-1/2">
                                <VoiceInputButton
                                    onTranscript={handleVoiceTranscript}
                                    size="sm"
                                />
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
