"use client";

import { X, AlertTriangle, ImagePlus, Sparkles, ArrowRight } from "lucide-react";

type PreflightIssue = "too-few-photos" | "too-many-photos";

interface PreflightModalProps {
    issue: PreflightIssue;
    photoCount: number;
    daysInMonth: number;
    monthName: string;
    onUploadMore: () => void;
    onContinueAnyway: () => void;
    onReviewPhotos: () => void;
    onLetAIChoose: () => void;
    onCancel: () => void;
}

export function PreflightModal({
    issue,
    photoCount,
    daysInMonth,
    monthName,
    onUploadMore,
    onContinueAnyway,
    onReviewPhotos,
    onLetAIChoose,
    onCancel,
}: PreflightModalProps) {
    const recommendedPosts = 20; // Best practice for a full month

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl max-w-md w-full shadow-xl">
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                    <div className="flex items-center gap-2">
                        <AlertTriangle size={18} className="text-[var(--status-warning)]" />
                        <h3 className="font-semibold text-[var(--text-primary)]">
                            {issue === "too-few-photos" ? "Photo Check" : "Too Many Photos"}
                        </h3>
                    </div>
                    <button
                        onClick={onCancel}
                        className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Content */}
                <div className="p-4 space-y-4">
                    {issue === "too-few-photos" ? (
                        <>
                            <p className="text-sm text-[var(--text-secondary)]">
                                You&apos;ve uploaded <span className="font-semibold text-[var(--text-primary)]">{photoCount} photo{photoCount !== 1 ? "s" : ""}</span>.
                            </p>
                            <p className="text-sm text-[var(--text-secondary)]">
                                Based on best practices, I usually recommend planning <span className="font-semibold text-[var(--text-primary)]">around {recommendedPosts} posts</span> for a full month.
                            </p>
                            <p className="text-sm text-[var(--text-muted)]">
                                You can upload more photos now, or continue anyway.
                            </p>
                        </>
                    ) : (
                        <>
                            <p className="text-sm text-[var(--text-secondary)]">
                                You uploaded <span className="font-semibold text-[var(--text-primary)]">{photoCount} photos</span> for <span className="font-semibold text-[var(--text-primary)]">{monthName} ({daysInMonth} days)</span>.
                            </p>
                            <p className="text-sm text-[var(--text-secondary)]">
                                I can only schedule up to <span className="font-semibold text-[var(--text-primary)]">{daysInMonth} unique photo slots</span> unless you want to reuse photos or post multiple photos on some days.
                            </p>
                            <p className="text-sm text-[var(--text-muted)]">
                                What would you like to do?
                            </p>
                        </>
                    )}
                </div>

                {/* Actions */}
                <div className="px-4 pb-4 space-y-2">
                    {issue === "too-few-photos" ? (
                        <>
                            <button
                                onClick={onUploadMore}
                                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[var(--accent-primary)] text-white rounded-lg hover:bg-[var(--accent-primary-hover)] transition-colors font-medium text-sm"
                            >
                                <ImagePlus size={16} />
                                Upload more photos
                            </button>
                            <button
                                onClick={onContinueAnyway}
                                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[var(--bg-secondary)] text-[var(--text-primary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors font-medium text-sm"
                            >
                                <ArrowRight size={16} />
                                Continue anyway
                            </button>
                            <button
                                onClick={onCancel}
                                className="w-full px-4 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                            >
                                Cancel
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                onClick={onReviewPhotos}
                                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[var(--accent-primary)] text-white rounded-lg hover:bg-[var(--accent-primary-hover)] transition-colors font-medium text-sm"
                            >
                                <ImagePlus size={16} />
                                Review & delete photos
                            </button>
                            <button
                                onClick={onLetAIChoose}
                                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[var(--bg-secondary)] text-[var(--text-primary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors font-medium text-sm"
                            >
                                <Sparkles size={16} />
                                Let AI choose which photos to use
                            </button>
                            <button
                                onClick={onCancel}
                                className="w-full px-4 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                            >
                                Cancel
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

export default PreflightModal;
