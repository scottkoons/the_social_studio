"use client";

import { useState } from "react";
import Image from "next/image";
import { MessageSquare, Check, Loader2, Type, Sparkles, X, RefreshCw, Edit3 } from "lucide-react";
import { PhotoVaultItem as PhotoVaultItemType, getOcrEffectiveText, isOcrTextDeleted } from "@/lib/types";
import ImagePreviewModal from "@/components/ui/ImagePreviewModal";
import TopicMatchBadge from "./TopicMatchBadge";
import MenuLinkBadge from "./MenuLinkBadge";

interface PhotoVaultItemProps {
    photo: PhotoVaultItemType;
    photoNumber?: number;
    onUpdateNote: (photoId: string, note: string) => Promise<void>;
    onDelete: (photoId: string) => Promise<void>;
    onAnalyze?: (photoId: string) => Promise<void>;
    onShowMatchPanel?: (photoId: string) => void;
    onShowMenuLinkPanel?: (photoId: string) => void;
    onOcrOverrideSave?: (photoId: string, text: string) => Promise<void>;
    onOcrOverrideClear?: (photoId: string) => Promise<void>;
    isSelected?: boolean;
    onToggleSelect?: (photoId: string) => void;
    selectionMode?: boolean;
    isAnalyzing?: boolean;
}

function formatFileSize(bytes: number | undefined): string {
    if (!bytes) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PhotoVaultItem({
    photo,
    photoNumber,
    onUpdateNote,
    onDelete,
    onAnalyze,
    onShowMatchPanel,
    onShowMenuLinkPanel,
    onOcrOverrideSave,
    onOcrOverrideClear,
    isSelected = false,
    onToggleSelect,
    selectionMode = false,
    isAnalyzing = false,
}: PhotoVaultItemProps) {
    const [showPreview, setShowPreview] = useState(false);
    const [showTextModal, setShowTextModal] = useState(false);
    const [imageError, setImageError] = useState(false);

    // Analysis status
    const analysisStatus = photo.aiInference?.analysisStatus;
    const hasVision = !!photo.aiInference?.visionSummary;
    const ocrTextClean = photo.aiInference?.ocrTextClean;
    const ocrEffectiveText = getOcrEffectiveText(photo.aiInference);
    const hasOcr = !!ocrEffectiveText;
    const ocrOverrideEnabled = photo.aiInference?.ocrOverrideEnabled ?? false;
    const ocrDeleted = isOcrTextDeleted(photo.aiInference);
    const topicMatching = photo.aiInference?.topicMatching;
    const menuLinking = photo.aiInference?.menuItemLinking;

    const handleNoteChange = (newNote: string) => {
        onUpdateNote(photo.id, newNote);
    };

    const handleDelete = async () => {
        await onDelete(photo.id);
    };

    const handleClick = (e: React.MouseEvent) => {
        // If in selection mode or shift/cmd is held, toggle selection
        if (selectionMode || e.shiftKey || e.metaKey || e.ctrlKey) {
            e.preventDefault();
            onToggleSelect?.(photo.id);
        } else {
            setShowPreview(true);
        }
    };

    const handleCheckboxClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onToggleSelect?.(photo.id);
    };

    const handleTextBadgeClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (hasOcr || ocrDeleted) {
            // Open the full preview modal so user can restore or edit
            setShowPreview(true);
        }
    };

    const handleAnalyzeClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onAnalyze?.(photo.id);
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
                {!imageError && photo.downloadUrl ? (
                    <Image
                        src={photo.downloadUrl}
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

                {/* Analysis status indicator (top right) */}
                {!isSelected && (
                    <div className="absolute top-1.5 right-1.5">
                        {isAnalyzing || analysisStatus === "pending" ? (
                            <div className="px-1.5 py-0.5 bg-yellow-500/80 rounded text-white text-[9px] font-medium flex items-center gap-1">
                                <Loader2 size={8} className="animate-spin" />
                                <span>AI</span>
                            </div>
                        ) : hasVision ? (
                            <div className="px-1.5 py-0.5 bg-green-500/80 rounded text-white text-[9px] font-medium flex items-center gap-1" title={photo.aiInference?.visionSummary}>
                                <Sparkles size={8} />
                            </div>
                        ) : analysisStatus === "error" ? (
                            <div
                                onClick={handleAnalyzeClick}
                                className="px-1.5 py-0.5 bg-red-500/80 rounded text-white text-[9px] font-medium flex items-center gap-1 cursor-pointer hover:bg-red-600/80"
                                title="Analysis failed - click to retry"
                            >
                                <RefreshCw size={8} />
                            </div>
                        ) : null}
                    </div>
                )}

                {/* Bottom row: Topic/Menu match badges + OCR + Note indicators */}
                {!isSelected && (
                    <div className="absolute bottom-1 left-1 right-1 flex items-center justify-between gap-1">
                        {/* Left side: Topic match badge + Menu link badge + OCR */}
                        <div className="flex items-center gap-1 overflow-hidden">
                            {/* Topic match badge */}
                            {topicMatching && (topicMatching.bestTopicId || topicMatching.needsClarification) && (
                                <TopicMatchBadge
                                    topicMatching={topicMatching}
                                    onClick={() => onShowMatchPanel?.(photo.id)}
                                    compact
                                />
                            )}
                            {/* Menu link badge */}
                            {menuLinking && (menuLinking.matchedMenuItemId || menuLinking.needsClarification) && (
                                <MenuLinkBadge
                                    menuItemName={menuLinking.matchedMenuItemName}
                                    confidence={menuLinking.confidence}
                                    needsClarification={menuLinking.needsClarification}
                                    onClick={() => onShowMenuLinkPanel?.(photo.id)}
                                />
                            )}
                            {/* OCR text badge - shows different states */}
                            {(hasOcr || ocrDeleted) && (
                                <div
                                    onClick={handleTextBadgeClick}
                                    className={`px-1.5 py-0.5 rounded text-white text-[9px] font-medium flex items-center gap-1 cursor-pointer ${
                                        ocrDeleted
                                            ? "bg-gray-500/80 hover:bg-gray-600/80"
                                            : ocrOverrideEnabled
                                            ? "bg-amber-500/80 hover:bg-amber-600/80"
                                            : "bg-blue-500/80 hover:bg-blue-600/80"
                                    }`}
                                    title={ocrDeleted ? "Text deleted - click to restore" : ocrOverrideEnabled ? "Edited text - click to view" : "Click to view extracted text"}
                                >
                                    {ocrDeleted ? <X size={8} /> : ocrOverrideEnabled ? <Edit3 size={8} /> : <Type size={8} />}
                                </div>
                            )}
                        </div>
                        {/* Right side: Note indicator + Photo number */}
                        <div className="flex items-center gap-1">
                            {photo.note && (
                                <div className="p-1 bg-black/60 rounded text-white">
                                    <MessageSquare size={10} />
                                </div>
                            )}
                            {photoNumber !== undefined && (
                                <div className="w-5 h-5 bg-black/60 rounded-full flex items-center justify-center text-white text-[10px] font-medium">
                                    {photoNumber}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </button>

            {/* Preview modal with delete and note editing */}
            {photo.downloadUrl && (
                <ImagePreviewModal
                    isOpen={showPreview}
                    onClose={() => setShowPreview(false)}
                    imageUrl={photo.downloadUrl}
                    title="Photo"
                    note={photo.note}
                    onNoteChange={handleNoteChange}
                    onDelete={handleDelete}
                    fileSize={formatFileSize(photo.size)}
                    visionSummary={photo.aiInference?.visionSummary}
                    visionTags={photo.aiInference?.visionTags}
                    ocrText={ocrEffectiveText || undefined}
                    ocrTextClean={ocrTextClean}
                    ocrOverrideEnabled={ocrOverrideEnabled}
                    ocrTextDeleted={ocrDeleted}
                    onOcrOverrideSave={onOcrOverrideSave ? (text) => onOcrOverrideSave(photo.id, text) : undefined}
                    onOcrOverrideClear={onOcrOverrideClear ? () => onOcrOverrideClear(photo.id) : undefined}
                    onAnalyze={onAnalyze ? () => onAnalyze(photo.id) : undefined}
                    isAnalyzing={isAnalyzing}
                    menuItemName={menuLinking?.matchedMenuItemName}
                    menuLinkConfidence={menuLinking?.confidence}
                    menuNeedsClarification={menuLinking?.needsClarification}
                    menuClarificationQuestion={menuLinking?.clarificationQuestion}
                />
            )}

            {/* OCR Text modal */}
            {showTextModal && ocrEffectiveText && (
                <div
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
                    onClick={() => setShowTextModal(false)}
                >
                    <div
                        className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl max-w-lg w-full max-h-[80vh] shadow-xl flex flex-col"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {/* Header */}
                        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                            <div className="flex items-center gap-2">
                                {ocrOverrideEnabled ? (
                                    <Edit3 size={18} className="text-amber-500" />
                                ) : (
                                    <Type size={18} className="text-[var(--accent-primary)]" />
                                )}
                                <h3 className="font-semibold text-[var(--text-primary)]">
                                    {ocrOverrideEnabled ? "Edited Text" : "Extracted Text"}
                                </h3>
                            </div>
                            <button
                                onClick={() => setShowTextModal(false)}
                                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        {/* Vision summary */}
                        {photo.aiInference?.visionSummary && (
                            <div className="px-4 py-3 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)]">
                                <p className="text-xs text-[var(--text-muted)] mb-1">AI Description:</p>
                                <p className="text-sm text-[var(--text-primary)]">{photo.aiInference.visionSummary}</p>
                                {photo.aiInference?.visionTags && photo.aiInference.visionTags.length > 0 && (
                                    <div className="flex flex-wrap gap-1 mt-2">
                                        {photo.aiInference.visionTags.map((tag, i) => (
                                            <span key={i} className="px-2 py-0.5 text-xs bg-[var(--bg-tertiary)] text-[var(--text-secondary)] rounded-full">
                                                {tag}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Content */}
                        <div className="flex-1 overflow-y-auto p-4">
                            <p className="text-xs text-[var(--text-muted)] mb-3">
                                {ocrOverrideEnabled
                                    ? "This text was manually edited by you."
                                    : "Text automatically extracted from the image (prices excluded)."}
                            </p>
                            <pre className="text-sm text-[var(--text-primary)] whitespace-pre-wrap font-mono bg-[var(--bg-secondary)] rounded-lg p-3">
                                {ocrEffectiveText}
                            </pre>
                        </div>

                        {/* Footer */}
                        <div className="px-4 py-3 border-t border-[var(--border-primary)]">
                            <button
                                onClick={() => setShowTextModal(false)}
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

export default PhotoVaultItem;
