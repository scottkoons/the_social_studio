"use client";

import { useState, useEffect } from "react";
import {
    X,
    FileText,
    Image as ImageIcon,
    Paperclip,
    Check,
    Loader2,
    Edit2,
    Trash2,
    RotateCcw,
} from "lucide-react";
import { PhotoVaultItem, PlanningAttachment } from "@/lib/types";

interface ContextEditorModalProps {
    isOpen: boolean;
    onClose: () => void;
    // Direction
    direction: string;
    onDirectionChange: (direction: string) => void;
    onDirectionSave: (direction: string) => Promise<void>;
    // Photos
    photos: PhotoVaultItem[];
    onPhotoNoteUpdate: (photoId: string, note: string) => Promise<void>;
    // Attachments (read-only)
    attachments: PlanningAttachment[];
}

interface PhotoNoteEditorProps {
    photo: PhotoVaultItem;
    photoIndex: number;
    onSave: (note: string) => Promise<void>;
}

function PhotoNoteEditor({ photo, photoIndex, onSave }: PhotoNoteEditorProps) {
    const [isEditing, setIsEditing] = useState(false);
    const [editValue, setEditValue] = useState(photo.note || "");
    const [isSaving, setIsSaving] = useState(false);
    const [showSaved, setShowSaved] = useState(false);

    // Reset edit value when photo note changes externally
    useEffect(() => {
        setEditValue(photo.note || "");
    }, [photo.note]);

    const handleSave = async () => {
        if (editValue === photo.note) {
            setIsEditing(false);
            return;
        }

        setIsSaving(true);
        try {
            await onSave(editValue);
            setIsEditing(false);
            setShowSaved(true);
            setTimeout(() => setShowSaved(false), 2000);
        } catch (err) {
            console.error("Failed to save note:", err);
        } finally {
            setIsSaving(false);
        }
    };

    const handleCancel = () => {
        setEditValue(photo.note || "");
        setIsEditing(false);
    };

    const handleClear = async () => {
        setIsSaving(true);
        try {
            await onSave("");
            setEditValue("");
            setIsEditing(false);
            setShowSaved(true);
            setTimeout(() => setShowSaved(false), 2000);
        } catch (err) {
            console.error("Failed to clear note:", err);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="border border-[var(--border-primary)] rounded-lg overflow-hidden bg-[var(--bg-primary)]">
            <div className="flex items-center justify-between px-3 py-2 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)]">
                <div className="flex items-center gap-2">
                    {photo.downloadUrl && (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                            src={photo.downloadUrl}
                            alt=""
                            className="w-8 h-8 object-cover rounded"
                        />
                    )}
                    <span className="text-sm font-medium text-[var(--text-primary)]">
                        Photo {photoIndex + 1}
                    </span>
                    <span className="text-xs text-[var(--text-muted)] font-mono">
                        {photo.id.substring(0, 8)}...
                    </span>
                </div>
                <div className="flex items-center gap-1">
                    {showSaved && (
                        <span className="flex items-center gap-1 text-xs text-[var(--status-success)]">
                            <Check size={12} />
                            Saved
                        </span>
                    )}
                    {!isEditing && !isSaving && (
                        <button
                            onClick={() => setIsEditing(true)}
                            className="p-1 text-[var(--text-muted)] hover:text-[var(--accent-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                            title="Edit note"
                        >
                            <Edit2 size={14} />
                        </button>
                    )}
                </div>
            </div>

            {isEditing ? (
                <div className="p-3 space-y-2">
                    <textarea
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        placeholder="Add a note about this photo..."
                        className="w-full min-h-[80px] p-2 text-sm bg-[var(--input-bg)] border border-[var(--input-border)] rounded text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-y focus:outline-none focus:ring-2 focus:ring-[var(--input-focus-ring)]"
                        disabled={isSaving}
                        autoFocus
                    />
                    <div className="flex items-center justify-between">
                        <button
                            onClick={handleClear}
                            disabled={isSaving || !photo.note}
                            className="flex items-center gap-1 px-2 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--status-error)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                            <Trash2 size={12} />
                            Clear
                        </button>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={handleCancel}
                                disabled={isSaving}
                                className="px-3 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleSave}
                                disabled={isSaving}
                                className="flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-[var(--accent-primary)] rounded hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 transition-colors"
                            >
                                {isSaving ? (
                                    <>
                                        <Loader2 size={12} className="animate-spin" />
                                        Saving...
                                    </>
                                ) : (
                                    <>
                                        <Check size={12} />
                                        Save
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            ) : (
                <div
                    className="p-3 cursor-pointer hover:bg-[var(--bg-secondary)] transition-colors"
                    onClick={() => setIsEditing(true)}
                >
                    {photo.note ? (
                        <p className="text-sm text-[var(--text-primary)]">{photo.note}</p>
                    ) : (
                        <p className="text-sm text-[var(--text-muted)] italic">
                            Click to add a note...
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}

export function ContextEditorModal({
    isOpen,
    onClose,
    direction,
    onDirectionChange,
    onDirectionSave,
    photos,
    onPhotoNoteUpdate,
    attachments,
}: ContextEditorModalProps) {
    const [directionValue, setDirectionValue] = useState(direction);
    const [isSavingDirection, setIsSavingDirection] = useState(false);
    const [showDirectionSaved, setShowDirectionSaved] = useState(false);

    // Sync direction value when modal opens or direction changes
    useEffect(() => {
        setDirectionValue(direction);
    }, [direction, isOpen]);

    const handleDirectionSave = async () => {
        if (directionValue === direction) return;

        setIsSavingDirection(true);
        try {
            await onDirectionSave(directionValue);
            onDirectionChange(directionValue);
            setShowDirectionSaved(true);
            setTimeout(() => setShowDirectionSaved(false), 2000);
        } catch (err) {
            console.error("Failed to save direction:", err);
        } finally {
            setIsSavingDirection(false);
        }
    };

    const handleDirectionReset = () => {
        setDirectionValue(direction);
    };

    // Filter data for display
    const photosWithNotes = photos.filter((p) => p.note?.trim());
    const attachmentsWithOcr = attachments.filter((a) => a.extractedText?.trim());

    // Calculate stats
    const totalContextSources =
        (direction.trim() ? 1 : 0) +
        photosWithNotes.length +
        attachmentsWithOcr.length;

    if (!isOpen) return null;

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
            onClick={onClose}
        >
            <div
                className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl max-w-3xl w-full max-h-[85vh] shadow-xl flex flex-col"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                    <div className="flex items-center gap-2">
                        <FileText size={18} className="text-[var(--accent-primary)]" />
                        <h3 className="font-semibold text-[var(--text-primary)]">
                            Edit Planning Context
                        </h3>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-4 space-y-6">
                    <p className="text-xs text-[var(--text-muted)]">
                        Edit the context that will be sent to the Planning Assistant.
                        {totalContextSources > 0 && (
                            <span className="ml-1">
                                Currently: {totalContextSources} source{totalContextSources !== 1 ? "s" : ""} with content.
                            </span>
                        )}
                    </p>

                    {/* Direction Notes - Editable */}
                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <h4 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-secondary)]">
                                <FileText size={14} />
                                Monthly Direction
                            </h4>
                            <div className="flex items-center gap-2">
                                {showDirectionSaved && (
                                    <span className="flex items-center gap-1 text-xs text-[var(--status-success)]">
                                        <Check size={12} />
                                        Saved
                                    </span>
                                )}
                                {directionValue !== direction && !isSavingDirection && (
                                    <button
                                        onClick={handleDirectionReset}
                                        className="flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    >
                                        <RotateCcw size={12} />
                                        Reset
                                    </button>
                                )}
                            </div>
                        </div>
                        <textarea
                            value={directionValue}
                            onChange={(e) => setDirectionValue(e.target.value)}
                            onBlur={handleDirectionSave}
                            placeholder="Tell me about this month's focus, events, specials, things to avoid..."
                            className="w-full min-h-[120px] p-3 text-sm bg-[var(--input-bg)] border border-[var(--input-border)] rounded-lg text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-y focus:outline-none focus:ring-2 focus:ring-[var(--input-focus-ring)]"
                            disabled={isSavingDirection}
                        />
                        {isSavingDirection && (
                            <p className="mt-1 text-xs text-[var(--text-muted)] flex items-center gap-1">
                                <Loader2 size={10} className="animate-spin" />
                                Saving...
                            </p>
                        )}
                    </div>

                    {/* Photo Notes - Editable */}
                    <div>
                        <h4 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-secondary)] mb-2">
                            <ImageIcon size={14} />
                            Photo Notes ({photos.length} photos, {photosWithNotes.length} with notes)
                        </h4>
                        {photos.length === 0 ? (
                            <div className="p-4 text-center text-sm text-[var(--text-muted)] bg-[var(--bg-secondary)] rounded-lg border border-dashed border-[var(--border-primary)]">
                                No photos uploaded yet
                            </div>
                        ) : (
                            <div className="space-y-2 max-h-[300px] overflow-y-auto">
                                {photos.map((photo, index) => (
                                    <PhotoNoteEditor
                                        key={photo.id}
                                        photo={photo}
                                        photoIndex={index}
                                        onSave={(note) => onPhotoNoteUpdate(photo.id, note)}
                                    />
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Attachments OCR - Read Only */}
                    <div>
                        <h4 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-secondary)] mb-2">
                            <Paperclip size={14} />
                            Attachment Text ({attachmentsWithOcr.length} with extracted text)
                        </h4>
                        {attachmentsWithOcr.length === 0 ? (
                            <div className="p-4 text-center text-sm text-[var(--text-muted)] bg-[var(--bg-secondary)] rounded-lg border border-dashed border-[var(--border-primary)]">
                                No attachments with extracted text
                            </div>
                        ) : (
                            <div className="space-y-2 max-h-[200px] overflow-y-auto">
                                {attachmentsWithOcr.map((attachment, index) => (
                                    <div
                                        key={attachment.id}
                                        className="border border-[var(--border-primary)] rounded-lg overflow-hidden"
                                    >
                                        <div className="px-3 py-2 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)]">
                                            <div className="flex items-center justify-between">
                                                <span className="text-sm font-medium text-[var(--text-primary)]">
                                                    Attachment {index + 1}: {attachment.type}
                                                </span>
                                                <span className="text-xs text-[var(--text-muted)]">
                                                    {attachment.extractedText?.length.toLocaleString()} chars
                                                </span>
                                            </div>
                                            {attachment.note && (
                                                <p className="text-xs text-[var(--text-secondary)] mt-1">
                                                    Note: &quot;{attachment.note}&quot;
                                                </p>
                                            )}
                                        </div>
                                        <pre className="p-3 text-xs text-[var(--text-primary)] whitespace-pre-wrap font-mono bg-[var(--bg-primary)] max-h-24 overflow-y-auto">
                                            {attachment.extractedText}
                                        </pre>
                                    </div>
                                ))}
                            </div>
                        )}
                        <p className="mt-2 text-xs text-[var(--text-muted)]">
                            Attachment text is extracted automatically. Upload new attachments from the Planning page.
                        </p>
                    </div>
                </div>

                {/* Footer */}
                <div className="px-4 py-3 border-t border-[var(--border-primary)] flex items-center justify-between">
                    <p className="text-xs text-[var(--text-muted)]">
                        Changes are saved automatically. Photo notes are keyed by ID.
                    </p>
                    <button
                        onClick={onClose}
                        className="px-4 py-2 text-sm font-medium text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors"
                    >
                        Done
                    </button>
                </div>
            </div>
        </div>
    );
}

export default ContextEditorModal;
