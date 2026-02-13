"use client";

import { useState } from "react";
import { X, ImageIcon, ArrowLeftRight, Replace } from "lucide-react";
import { format, parseISO } from "date-fns";

interface VaultDropModalProps {
    isOpen: boolean;
    onClose: () => void;
    mode: "replace" | "swap-duplicate" | "swap-occupied";
    targetDate: string;
    existingDate?: string; // For swap-duplicate: the date where photo is already used
    photoPreviewUrl?: string;
    onConfirm: (replaceStarterText: boolean) => void;
}

/**
 * Modal for vault-to-calendar drop operations.
 *
 * Modes:
 * - "replace": Dropping vault photo onto occupied day (replace image)
 * - "swap-duplicate": Dropping vault photo already used elsewhere onto empty day
 * - "swap-occupied": Dropping vault photo already used elsewhere onto occupied day
 */
export default function VaultDropModal({
    isOpen,
    onClose,
    mode,
    targetDate,
    existingDate,
    photoPreviewUrl,
    onConfirm,
}: VaultDropModalProps) {
    const [replaceStarterText, setReplaceStarterText] = useState(false);

    if (!isOpen) return null;

    const formatDate = (dateStr: string) => {
        try {
            return format(parseISO(dateStr), "MMM d");
        } catch {
            return dateStr;
        }
    };

    const getTitle = () => {
        switch (mode) {
            case "replace":
                return `Replace image on ${formatDate(targetDate)}?`;
            case "swap-duplicate":
                return `Photo already scheduled`;
            case "swap-occupied":
                return `Swap images?`;
            default:
                return "Confirm action";
        }
    };

    const getDescription = () => {
        switch (mode) {
            case "replace":
                return "This will replace the current image on this post with the dropped photo.";
            case "swap-duplicate":
                return `This photo is already used on ${formatDate(existingDate || "")}. Would you like to move that post to ${formatDate(targetDate)} instead?`;
            case "swap-occupied":
                return `Swap the images between ${formatDate(existingDate || "")} and ${formatDate(targetDate)}?`;
            default:
                return "";
        }
    };

    const getIcon = () => {
        switch (mode) {
            case "replace":
                return <Replace className="text-blue-500" size={24} />;
            case "swap-duplicate":
            case "swap-occupied":
                return <ArrowLeftRight className="text-amber-500" size={24} />;
            default:
                return <ImageIcon className="text-gray-500" size={24} />;
        }
    };

    const getConfirmText = () => {
        switch (mode) {
            case "replace":
                return "Replace";
            case "swap-duplicate":
            case "swap-occupied":
                return "Swap";
            default:
                return "Confirm";
        }
    };

    const handleConfirm = () => {
        // Note: Don't call onClose() here - the parent's onConfirm handler
        // is async and needs to read modal state. Parent closes the modal.
        onConfirm(replaceStarterText);
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
            {/* Backdrop */}
            <div
                className="absolute inset-0 bg-black/50"
                onClick={onClose}
            />

            {/* Modal */}
            <div className="relative bg-[var(--bg-card)] rounded-lg shadow-xl max-w-sm w-full mx-4 overflow-hidden">
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                    <div className="flex items-center gap-3">
                        {getIcon()}
                        <h3 className="text-lg font-semibold text-[var(--text-primary)]">
                            {getTitle()}
                        </h3>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1 rounded-md hover:bg-[var(--bg-tertiary)] transition-colors"
                    >
                        <X size={18} className="text-[var(--text-tertiary)]" />
                    </button>
                </div>

                {/* Content */}
                <div className="px-4 py-4">
                    {/* Photo preview */}
                    {photoPreviewUrl && (
                        <div className="mb-4 flex justify-center">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                                src={photoPreviewUrl}
                                alt="Photo preview"
                                className="w-24 h-24 object-cover rounded-lg border border-[var(--border-primary)]"
                            />
                        </div>
                    )}

                    {/* Description */}
                    <p className="text-sm text-[var(--text-secondary)] mb-4">
                        {getDescription()}
                    </p>

                    {/* Replace starter text toggle (only for replace mode) */}
                    {mode === "replace" && (
                        <label className="flex items-center gap-3 p-3 rounded-lg bg-[var(--bg-secondary)] cursor-pointer">
                            <input
                                type="checkbox"
                                checked={replaceStarterText}
                                onChange={(e) => setReplaceStarterText(e.target.checked)}
                                className="w-4 h-4 rounded border-[var(--border-primary)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)]"
                            />
                            <div>
                                <span className="text-sm font-medium text-[var(--text-primary)]">
                                    Replace starter text too
                                </span>
                                <p className="text-xs text-[var(--text-tertiary)]">
                                    Use the photo&apos;s note/description as starter text
                                </p>
                            </div>
                        </label>
                    )}
                </div>

                {/* Footer */}
                <div className="flex justify-end gap-2 px-4 py-3 border-t border-[var(--border-primary)] bg-[var(--bg-secondary)]">
                    <button
                        onClick={onClose}
                        className="px-4 py-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleConfirm}
                        className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
                            mode === "replace"
                                ? "bg-blue-600 hover:bg-blue-700 text-white"
                                : "bg-amber-600 hover:bg-amber-700 text-white"
                        }`}
                    >
                        {getConfirmText()}
                    </button>
                </div>
            </div>
        </div>
    );
}
