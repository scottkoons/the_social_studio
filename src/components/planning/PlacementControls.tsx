"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import {
    CalendarCheck,
    Undo2,
    Loader2,
    CheckCircle,
    AlertCircle,
    ArrowRight,
    AlertTriangle,
    ExternalLink,
    Clock,
} from "lucide-react";
import { ProposedPost, PlacementResult, ProposedPlacement } from "@/lib/types";
import { usePlanPlacement, proposedPostsToPlacements } from "@/hooks/usePlanPlacement";
import Toast from "@/components/ui/Toast";

interface PlacementControlsProps {
    monthId: string;
    posts: ProposedPost[];
    onPlacementComplete?: () => void;
}

type PlacementState = "idle" | "applying" | "slow" | "success" | "error";

interface PlacementResults {
    planRunId: string;
    placedCount: number;
    movedCount: number;
    unscheduledCount: number;
    postsCreatedCount: number;
    duplicatesSkipped: number;
    results: PlacementResult[];
    unscheduledItems: ProposedPlacement[];
    alreadyApplied?: boolean;
}

/**
 * Generate a stable client plan ID from posts.
 * This ensures the same set of posts always generates the same ID,
 * making the placement idempotent across retries.
 */
function generateClientPlanId(posts: ProposedPost[], monthId: string): string {
    // Create a stable hash from post contents
    const content = posts
        .map(p => `${p.photoVaultItemId || ""}:${p.date}:${p.guidanceText?.substring(0, 50) || ""}`)
        .sort()
        .join("|");

    // Simple hash function
    let hash = 0;
    const str = `${monthId}:${content}`;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }

    // Convert to base36 and prefix with 'plan_'
    return `plan_${Math.abs(hash).toString(36)}`;
}

export function PlacementControls({
    monthId,
    posts,
    onPlacementComplete,
}: PlacementControlsProps) {
    const router = useRouter();
    const {
        applyPlan,
        undoPlan,
        isApplying: hookIsApplying,
        isUndoing,
        error: hookError,
    } = usePlanPlacement();

    const [state, setState] = useState<PlacementState>("idle");
    const [results, setResults] = useState<PlacementResults | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [showUnscheduled, setShowUnscheduled] = useState(false);
    const [toast, setToast] = useState<{ type: "success" | "warn" | "error"; message: string } | null>(null);
    const [applyStartTime, setApplyStartTime] = useState<number | null>(null);

    // Ref to prevent double-click race conditions
    const applyInFlightRef = useRef(false);

    // Generate stable client plan ID
    const clientPlanId = useMemo(() => {
        return generateClientPlanId(posts, monthId);
    }, [posts, monthId]);

    // Show "slow" state after 3 seconds
    useEffect(() => {
        if (state !== "applying" || !applyStartTime) return;

        const timer = setTimeout(() => {
            if (state === "applying") {
                setState("slow");
            }
        }, 3000);

        return () => clearTimeout(timer);
    }, [state, applyStartTime]);

    const handleApply = async () => {
        // Guard against double-clicks
        if (applyInFlightRef.current || hookIsApplying || state === "applying" || state === "slow") {
            console.warn("[PlacementControls] Ignoring duplicate apply click");
            return;
        }

        if (posts.length === 0) {
            setError("No posts to place");
            return;
        }

        // Set guards immediately
        applyInFlightRef.current = true;
        setState("applying");
        setApplyStartTime(Date.now());
        setError(null);
        setToast(null);

        console.log("[PlacementControls] Starting apply", {
            clientPlanId,
            postCount: posts.length,
            posts: posts.map(p => ({ date: p.date, photoId: p.photoVaultItemId?.substring(0, 8) })),
        });

        try {
            const placements = proposedPostsToPlacements(posts);
            console.log("[PlacementControls] Converted to placements", {
                placementCount: placements.length,
                sampleDates: placements.slice(0, 5).map(p => p.preferredDate),
            });
            const response = await applyPlan(monthId, placements, { clientPlanId });

            console.log("[PlacementControls] Apply response", {
                success: response.success,
                postsCreatedCount: response.postsCreatedCount,
                placedCount: response.placedCount,
                movedCount: response.movedCount,
                unscheduledCount: response.unscheduledCount,
                duplicatesSkipped: response.duplicatesSkipped || 0,
                inputCount: placements.length,
            });

            if (response.success) {
                setResults({
                    planRunId: response.planRunId,
                    placedCount: response.placedCount,
                    movedCount: response.movedCount,
                    unscheduledCount: response.unscheduledCount,
                    postsCreatedCount: response.postsCreatedCount,
                    duplicatesSkipped: response.duplicatesSkipped || 0,
                    results: response.results,
                    unscheduledItems: response.unscheduledItems,
                    alreadyApplied: response.alreadyApplied,
                });
                setState("success");

                // Show appropriate toast with all relevant info
                const hasIssues = response.unscheduledCount > 0 || (response.duplicatesSkipped || 0) > 0;
                if (response.alreadyApplied) {
                    setToast({
                        type: "success",
                        message: `Posts already placed (${response.postsCreatedCount} in calendar)`,
                    });
                } else if (hasIssues) {
                    const parts: string[] = [`${response.postsCreatedCount} posts created`];
                    if (response.unscheduledCount > 0) {
                        parts.push(`${response.unscheduledCount} couldn't be placed`);
                    }
                    if (response.duplicatesSkipped && response.duplicatesSkipped > 0) {
                        parts.push(`${response.duplicatesSkipped} duplicate photos skipped`);
                    }
                    setToast({
                        type: "warn",
                        message: parts.join(", "),
                    });
                } else {
                    setToast({
                        type: "success",
                        message: `${response.postsCreatedCount} posts created in calendar!`,
                    });
                }

                // Auto-show unscheduled panel if there are any
                if (response.unscheduledCount > 0) {
                    setShowUnscheduled(true);
                }

                onPlacementComplete?.();
            } else {
                setError(response.error || "Failed to apply plan");
                setState("error");
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : "Failed to apply plan";
            // Don't show "already in progress" as an error, just ignore
            if (!message.includes("already in progress")) {
                setError(message);
                setState("error");
            } else {
                // Reset to applying state if it was a duplicate call
                setState("applying");
            }
        } finally {
            applyInFlightRef.current = false;
            setApplyStartTime(null);
        }
    };

    const handleUndo = async () => {
        if (!results?.planRunId) return;

        try {
            const response = await undoPlan(monthId, results.planRunId);
            if (response.success) {
                setResults(null);
                setState("idle");
                setShowUnscheduled(false);
                setToast({
                    type: "success",
                    message: `Removed ${response.deletedCount} posts from calendar`,
                });
            } else {
                setError(response.error || "Failed to undo placement");
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to undo");
        }
    };

    const handleViewCalendar = () => {
        // Navigate to posts page with the month selected
        router.push(`/posts?month=${monthId}`);
    };

    // Applying / Slow state - full-screen-ish loading
    if (state === "applying" || state === "slow") {
        return (
            <div className="flex flex-col items-center justify-center py-6 gap-3">
                <Loader2 size={32} className="animate-spin text-[var(--accent-primary)]" />
                <p className="text-sm text-[var(--text-secondary)]">
                    {state === "slow" ? (
                        <span className="flex items-center gap-2">
                            <Clock size={14} className="text-amber-500" />
                            Still working... this may take a moment
                        </span>
                    ) : (
                        "Placing posts into calendar..."
                    )}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                    Creating {posts.length * 2} posts (Instagram + Facebook)
                </p>
            </div>
        );
    }

    // Success state - show summary and actions
    if (state === "success" && results) {
        const hasConflicts = results.movedCount > 0 || results.unscheduledCount > 0 || results.duplicatesSkipped > 0;

        return (
            <div className="space-y-3">
                {/* Summary Banner */}
                <div
                    className={`rounded-lg border px-4 py-3 ${
                        hasConflicts
                            ? "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/50"
                            : "bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-800/50"
                    }`}
                >
                    <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3">
                            {hasConflicts ? (
                                <AlertTriangle
                                    size={18}
                                    className="text-amber-600 dark:text-amber-500 mt-0.5"
                                />
                            ) : (
                                <CheckCircle
                                    size={18}
                                    className="text-green-600 dark:text-green-500 mt-0.5"
                                />
                            )}
                            <div>
                                <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                                    {results.alreadyApplied
                                        ? "Already applied"
                                        : hasConflicts
                                        ? "Placed with adjustments"
                                        : "Successfully placed"}
                                </h4>
                                <div className="mt-1 space-y-0.5 text-xs text-[var(--text-secondary)]">
                                    <p className="flex items-center gap-2">
                                        <span className="inline-flex items-center gap-1">
                                            <CheckCircle size={12} className="text-green-600" />
                                            {results.postsCreatedCount} posts created
                                        </span>
                                    </p>
                                    {results.placedCount > 0 && (
                                        <p className="flex items-center gap-2 text-[var(--text-muted)]">
                                            ({results.placedCount} on requested dates)
                                        </p>
                                    )}
                                    {results.movedCount > 0 && (
                                        <p className="flex items-center gap-2">
                                            <span className="inline-flex items-center gap-1">
                                                <ArrowRight size={12} className="text-amber-600" />
                                                {results.movedCount} moved to different dates
                                            </span>
                                        </p>
                                    )}
                                    {results.unscheduledCount > 0 && (
                                        <p className="flex items-center gap-2">
                                            <span className="inline-flex items-center gap-1">
                                                <AlertCircle size={12} className="text-red-500" />
                                                {results.unscheduledCount} could not be placed
                                            </span>
                                        </p>
                                    )}
                                    {results.duplicatesSkipped > 0 && (
                                        <p className="flex items-center gap-2">
                                            <span className="inline-flex items-center gap-1">
                                                <AlertCircle size={12} className="text-amber-500" />
                                                {results.duplicatesSkipped} duplicate photo{results.duplicatesSkipped !== 1 ? "s" : ""} skipped
                                            </span>
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Unscheduled Items Toggle */}
                {results.unscheduledCount > 0 && (
                    <button
                        onClick={() => setShowUnscheduled(!showUnscheduled)}
                        className="w-full flex items-center justify-between px-3 py-2 text-sm text-[var(--text-secondary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors"
                    >
                        <span>
                            {showUnscheduled ? "Hide" : "Show"} unscheduled items (
                            {results.unscheduledCount})
                        </span>
                        <AlertCircle size={14} className="text-red-500" />
                    </button>
                )}

                {/* Unscheduled Items List */}
                {showUnscheduled && results.unscheduledItems.length > 0 && (
                    <div className="border border-[var(--border-primary)] rounded-lg overflow-hidden">
                        <div className="px-3 py-2 bg-[var(--bg-secondary)] border-b border-[var(--border-primary)]">
                            <h5 className="text-xs font-medium text-[var(--text-secondary)] uppercase tracking-wide">
                                Unscheduled Items
                            </h5>
                        </div>
                        <div className="max-h-[200px] overflow-y-auto">
                            {results.unscheduledItems.map((item) => (
                                <div
                                    key={item.id}
                                    className="px-3 py-2 border-b border-[var(--border-primary)] last:border-b-0"
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="text-sm text-[var(--text-primary)] truncate">
                                                {item.description || item.starterText || item.guidanceText || "Untitled"}
                                            </p>
                                            <p className="text-xs text-[var(--text-muted)]">
                                                Wanted {item.preferredDate}
                                            </p>
                                        </div>
                                        <span className="text-xs text-red-500 bg-red-500/10 px-2 py-0.5 rounded">
                                            No slot
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Primary Action: View in Calendar */}
                <button
                    onClick={handleViewCalendar}
                    className="w-full flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium text-white bg-[var(--accent-primary)] rounded-lg hover:bg-[var(--accent-primary-hover)] transition-colors"
                >
                    <ExternalLink size={16} />
                    View in Calendar
                </button>

                {/* Secondary Actions */}
                <div className="flex items-center gap-2">
                    {!results.alreadyApplied && (
                        <button
                            onClick={handleUndo}
                            disabled={isUndoing}
                            className="flex-1 flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-[var(--text-secondary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] disabled:opacity-50 transition-colors"
                        >
                            {isUndoing ? (
                                <>
                                    <Loader2 size={14} className="animate-spin" />
                                    Undoing...
                                </>
                            ) : (
                                <>
                                    <Undo2 size={14} />
                                    Undo
                                </>
                            )}
                        </button>
                    )}
                </div>

                {/* Toast notification */}
                {toast && (
                    <Toast
                        type={toast.type}
                        message={toast.message}
                        onClose={() => setToast(null)}
                    />
                )}
            </div>
        );
    }

    // Error state
    if (state === "error") {
        return (
            <div className="space-y-3">
                <div className="flex items-center gap-2 px-3 py-2 bg-[var(--status-error)]/10 border border-[var(--status-error)]/20 rounded-lg">
                    <AlertCircle size={14} className="text-[var(--status-error)]" />
                    <p className="text-xs text-[var(--status-error)]">
                        {error || hookError || "Failed to apply plan"}
                    </p>
                </div>
                <button
                    onClick={() => {
                        setState("idle");
                        setError(null);
                    }}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-[var(--text-secondary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors"
                >
                    Try Again
                </button>
            </div>
        );
    }

    // Idle state - show Apply button
    return (
        <div className="space-y-3">
            {error && (
                <div className="flex items-center gap-2 px-3 py-2 bg-[var(--status-error)]/10 border border-[var(--status-error)]/20 rounded-lg">
                    <AlertCircle size={14} className="text-[var(--status-error)]" />
                    <p className="text-xs text-[var(--status-error)]">{error}</p>
                </div>
            )}

            <button
                onClick={handleApply}
                disabled={hookIsApplying || posts.length === 0}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium bg-[var(--accent-primary)] text-white rounded-lg hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
                {hookIsApplying ? (
                    <>
                        <Loader2 size={16} className="animate-spin" />
                        Placing into Calendar...
                    </>
                ) : (
                    <>
                        <CalendarCheck size={16} />
                        Apply to Calendar
                    </>
                )}
            </button>

            <p className="text-xs text-[var(--text-muted)] text-center">
                Creates {posts.length * 2} posts (Instagram + Facebook for each date).
                Existing posts won&apos;t be overwritten.
            </p>
        </div>
    );
}

export default PlacementControls;
