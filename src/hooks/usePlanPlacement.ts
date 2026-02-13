"use client";

import { useState, useCallback } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { ProposedPlacement, PlacementResult, ProposedPost } from "@/lib/types";

interface ApplyPlanRequest {
    workspaceId: string;
    monthId: string;
    placements: ProposedPlacement[];
    clientPlanId?: string; // Idempotency key
    allowedDateRange?: {
        start: string;
        end: string;
    };
}

interface ApplyPlanResponse {
    success: boolean;
    planRunId: string;
    placedCount: number;
    movedCount: number;
    unscheduledCount: number;
    conflictCount: number;
    postsCreatedCount: number; // Actual post documents created (IG + FB)
    results: PlacementResult[];
    unscheduledItems: ProposedPlacement[];
    message: string;
    error?: string;
    alreadyApplied?: boolean; // True if this was a duplicate request
    duplicatesSkipped?: number; // Number of duplicate photos skipped
}

interface UndoPlanRequest {
    workspaceId: string;
    monthId: string;
    planRunId?: string;
}

interface UndoPlanResponse {
    success: boolean;
    deletedCount: number;
    message: string;
    error?: string;
}

interface ApplyPlanOptions {
    clientPlanId?: string;
    allowedDateRange?: { start: string; end: string };
}

interface UsePlanPlacementReturn {
    applyPlan: (
        monthId: string,
        placements: ProposedPlacement[],
        options?: ApplyPlanOptions
    ) => Promise<ApplyPlanResponse>;
    undoPlan: (monthId: string, planRunId?: string) => Promise<UndoPlanResponse>;
    isApplying: boolean;
    isUndoing: boolean;
    lastResult: ApplyPlanResponse | null;
    error: string | null;
}

/**
 * Convert ProposedPost array to ProposedPlacement array
 * V3: guidanceText is the primary field, platform is optional
 * Pinned placements (mandatory dates) get priority 0 to process first
 */
export function proposedPostsToPlacements(posts: ProposedPost[]): ProposedPlacement[] {
    return posts.map((post, index) => ({
        id: post.id,
        photoVaultItemId: post.photoVaultItemId,
        platform: post.platform, // Optional in V3 - undefined = create both IG + FB
        preferredDate: post.date,
        preferredTime: post.preferredTime,
        guidanceText: post.guidanceText || post.starterText || post.description,
        starterText: post.starterText || post.guidanceText || post.description, // Legacy compat
        description: post.description || post.guidanceText,
        anchor: post.pinned || false, // Legacy: anchor = pinned
        pinned: post.pinned || false, // Mandatory date - must land on this exact date
        priority: post.pinned ? 0 : index + 1, // Pinned items get highest priority
    }));
}

export function usePlanPlacement(): UsePlanPlacementReturn {
    const { workspaceId } = useAuth();
    const [isApplying, setIsApplying] = useState(false);
    const [isUndoing, setIsUndoing] = useState(false);
    const [lastResult, setLastResult] = useState<ApplyPlanResponse | null>(null);
    const [error, setError] = useState<string | null>(null);

    const applyPlan = useCallback(async (
        monthId: string,
        placements: ProposedPlacement[],
        options?: ApplyPlanOptions
    ): Promise<ApplyPlanResponse> => {
        if (!workspaceId) {
            throw new Error("No workspace selected");
        }

        // Prevent double-submit: if already applying, return early
        if (isApplying) {
            console.warn("[usePlanPlacement] applyPlan called while already applying");
            throw new Error("A placement is already in progress");
        }

        setIsApplying(true);
        setError(null);

        console.log("[usePlanPlacement] Applying plan", {
            monthId,
            placementCount: placements.length,
            clientPlanId: options?.clientPlanId || "none",
            timestamp: new Date().toISOString(),
        });

        try {
            const applyPlanToCalendar = httpsCallable<ApplyPlanRequest, ApplyPlanResponse>(
                functions,
                "applyPlanToCalendar"
            );

            const result = await applyPlanToCalendar({
                workspaceId,
                monthId,
                placements,
                clientPlanId: options?.clientPlanId,
                allowedDateRange: options?.allowedDateRange,
            });

            console.log("[usePlanPlacement] Apply result", {
                success: result.data.success,
                postsCreated: result.data.postsCreatedCount,
                alreadyApplied: result.data.alreadyApplied,
            });

            setLastResult(result.data);
            return result.data;
        } catch (err) {
            const message = err instanceof Error ? err.message : "Failed to apply plan";
            console.error("[usePlanPlacement] Apply failed", { error: message });
            setError(message);
            throw err;
        } finally {
            setIsApplying(false);
        }
    }, [workspaceId, isApplying]);

    const undoPlan = useCallback(async (
        monthId: string,
        planRunId?: string
    ): Promise<UndoPlanResponse> => {
        if (!workspaceId) {
            throw new Error("No workspace selected");
        }

        setIsUndoing(true);
        setError(null);

        try {
            const undoPlanPlacement = httpsCallable<UndoPlanRequest, UndoPlanResponse>(
                functions,
                "undoPlanPlacement"
            );

            const result = await undoPlanPlacement({
                workspaceId,
                monthId,
                planRunId,
            });

            // Clear last result if undo was successful
            if (result.data.success) {
                setLastResult(null);
            }

            return result.data;
        } catch (err) {
            const message = err instanceof Error ? err.message : "Failed to undo plan";
            setError(message);
            throw err;
        } finally {
            setIsUndoing(false);
        }
    }, [workspaceId]);

    return {
        applyPlan,
        undoPlan,
        isApplying,
        isUndoing,
        lastResult,
        error,
    };
}

export default usePlanPlacement;
