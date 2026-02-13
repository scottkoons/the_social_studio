"use client";

import { useState } from "react";
import { Check, X, Loader2, Calendar, AlertCircle } from "lucide-react";
import { ProposedPost } from "@/lib/types";
import PlanPreviewItem from "./PlanPreviewItem";
import PlacementControls from "./PlacementControls";

interface PlanPreviewProps {
    posts: ProposedPost[];
    monthId: string;
    onConfirm?: (posts: ProposedPost[]) => Promise<void>;
    onCancel: () => void;
    isCreating?: boolean;
    mode?: "create" | "place"; // "create" for legacy behavior, "place" for calendar placement
}

export function PlanPreview({
    posts: initialPosts,
    monthId,
    onConfirm,
    onCancel,
    isCreating = false,
    mode = "place", // Default to placement mode
}: PlanPreviewProps) {
    const [posts, setPosts] = useState(initialPosts);
    const [error, setError] = useState<string | null>(null);
    const [placementComplete, setPlacementComplete] = useState(false);

    const handleUpdate = (id: string, updates: Partial<ProposedPost>) => {
        setPosts(current =>
            current.map(p => (p.id === id ? { ...p, ...updates } : p))
        );
    };

    const handleRemove = (id: string) => {
        setPosts(current => current.filter(p => p.id !== id));
    };

    const handleConfirm = async () => {
        if (!onConfirm) return;

        if (posts.length === 0) {
            setError("No posts to create. Add at least one post.");
            return;
        }

        setError(null);
        try {
            await onConfirm(posts);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to create posts");
        }
    };

    // Group posts by date for better display
    const groupedByDate = posts.reduce((acc, post) => {
        if (!acc[post.date]) {
            acc[post.date] = [];
        }
        acc[post.date].push(post);
        return acc;
    }, {} as Record<string, ProposedPost[]>);

    const sortedDates = Object.keys(groupedByDate).sort();

    return (
        <div className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3 border-b border-[var(--border-primary)] bg-[var(--bg-secondary)]">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <Calendar size={18} className="text-[var(--accent-primary)]" />
                        <h3 className="font-semibold text-[var(--text-primary)]">
                            Plan Preview
                        </h3>
                    </div>
                    <span className="text-sm text-[var(--text-muted)]">
                        {posts.length} post{posts.length !== 1 ? "s" : ""}
                    </span>
                </div>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                    Review and edit before creating draft posts
                </p>
            </div>

            {/* Post list */}
            <div className="max-h-[400px] overflow-y-auto p-4 space-y-3">
                {posts.length === 0 ? (
                    <div className="text-center py-8">
                        <p className="text-sm text-[var(--text-muted)]">
                            No posts in the plan. All posts have been removed.
                        </p>
                    </div>
                ) : (
                    sortedDates.map((date) => (
                        <div key={date} className="space-y-2">
                            {groupedByDate[date].map((post) => (
                                <PlanPreviewItem
                                    key={post.id}
                                    post={post}
                                    onUpdate={handleUpdate}
                                    onRemove={handleRemove}
                                />
                            ))}
                        </div>
                    ))
                )}
            </div>

            {/* Error display */}
            {error && (
                <div className="mx-4 mb-2 flex items-center gap-2 px-3 py-2 bg-[var(--status-error)]/10 border border-[var(--status-error)]/20 rounded-lg">
                    <AlertCircle size={14} className="text-[var(--status-error)]" />
                    <p className="text-xs text-[var(--status-error)]">{error}</p>
                </div>
            )}

            {/* Actions */}
            <div className="px-4 py-3 border-t border-[var(--border-primary)] bg-[var(--bg-secondary)]">
                {mode === "place" ? (
                    <div className="space-y-3">
                        {!placementComplete && (
                            <button
                                onClick={onCancel}
                                className="w-full px-4 py-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-tertiary)] hover:bg-[var(--bg-primary)] border border-[var(--border-primary)] rounded-lg transition-colors"
                            >
                                <span className="flex items-center justify-center gap-2">
                                    <X size={16} />
                                    Cancel
                                </span>
                            </button>
                        )}
                        <PlacementControls
                            monthId={monthId}
                            posts={posts}
                            onPlacementComplete={() => setPlacementComplete(true)}
                        />
                    </div>
                ) : (
                    <div className="flex items-center justify-between gap-3">
                        <button
                            onClick={onCancel}
                            disabled={isCreating}
                            className="px-4 py-2 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded-lg transition-colors disabled:opacity-50"
                        >
                            <span className="flex items-center gap-2">
                                <X size={16} />
                                Cancel
                            </span>
                        </button>
                        <button
                            onClick={handleConfirm}
                            disabled={isCreating || posts.length === 0}
                            className="px-4 py-2 text-sm font-medium bg-[var(--accent-primary)] text-white rounded-lg hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                            <span className="flex items-center gap-2">
                                {isCreating ? (
                                    <>
                                        <Loader2 size={16} className="animate-spin" />
                                        Creating...
                                    </>
                                ) : (
                                    <>
                                        <Check size={16} />
                                        Create {posts.length} Draft{posts.length !== 1 ? "s" : ""}
                                    </>
                                )}
                            </span>
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}

export default PlanPreview;
