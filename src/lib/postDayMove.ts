import { db } from "@/lib/firebase";
import { doc, getDoc, setDoc, deleteDoc, serverTimestamp, runTransaction, writeBatch } from "firebase/firestore";
import { stripUndefined, getTodayInDenver } from "@/lib/utils";
import { PostDay } from "@/lib/types";
import { generatePlatformPostingTimesForDateChange } from "@/lib/postingTime";

export interface MovePostDayOptions {
    overwrite?: boolean;
}

export interface MovePostDayResult {
    ok: boolean;
    needsConfirmOverwrite?: boolean;
    error?: string;
}

// ============================================
// Swap Operation Types (V4: One post per date)
// ============================================

export type SwapOperationType = "move" | "swap";

export interface SwapOrMoveResult {
    ok: boolean;
    operationType: SwapOperationType;
    error?: string;
    // For undo support
    undoPayload?: SwapUndoPayload;
}

export interface SwapUndoPayload {
    type: SwapOperationType;
    // V4: docId is just the date (no platform)
    postA: { docId: string; originalDate: string };
    postB?: { docId: string; originalDate: string };
}

// V4: No platform-specific options needed
export interface SwapOrMoveOptions {
    // Reserved for future use
}

// ============================================
// Swap/Move Detection and Execution (V4)
// ============================================

/**
 * V4: Determines if dropping a post onto a target date should result in a swap or move.
 *
 * Rules (V4 - one post per date):
 * - If target date has a post → SWAP
 * - If target date is empty → MOVE
 *
 * @returns The post to swap with, or null for a simple move
 */
export async function findSwapTarget(
    workspaceId: string,
    targetDate: string,
    sourceDocId: string
): Promise<PostDay | null> {
    if (!workspaceId || !targetDate) return null;

    // V4: Doc ID is just the date, so check directly
    const targetRef = doc(db, "workspaces", workspaceId, "post_days", targetDate);
    const targetSnap = await getDoc(targetRef);

    if (!targetSnap.exists()) return null;

    // Don't match with self
    if (targetSnap.id === sourceDocId) return null;

    const data = targetSnap.data() as PostDay;
    return { ...data, docId: targetSnap.id };
}

/**
 * V4: Performs a swap or move operation atomically.
 *
 * - Swap: Post A takes B's date, Post B takes A's date
 * - Move: Post A moves to target date (simple move)
 *
 * V4: One post per date, doc ID = date
 *
 * @returns Result with operation type and undo payload
 */
export async function swapOrMovePost(
    workspaceId: string,
    sourceDocId: string,
    targetDate: string,
    _options: SwapOrMoveOptions = {}
): Promise<SwapOrMoveResult> {
    const today = getTodayInDenver();

    // Validate inputs
    if (!workspaceId || !sourceDocId || !targetDate) {
        return { ok: false, operationType: "move", error: "Missing required parameters" };
    }

    // Cannot move/swap to past date
    if (targetDate < today) {
        return { ok: false, operationType: "move", error: "Cannot move to a past date" };
    }

    try {
        // V4: Check if there's a post at target date (for swap)
        const swapTarget = await findSwapTarget(workspaceId, targetDate, sourceDocId);

        if (swapTarget && swapTarget.docId) {
            // SWAP operation
            return await executeSwap(workspaceId, sourceDocId, swapTarget.docId);
        } else {
            // MOVE operation
            return await executeMove(workspaceId, sourceDocId, targetDate);
        }
    } catch (err) {
        console.error("[swapOrMovePost] Error:", err);
        return {
            ok: false,
            operationType: "move",
            error: err instanceof Error ? err.message : "Operation failed"
        };
    }
}

/**
 * V4: Executes a swap between two posts atomically.
 * Since doc ID = date in V4, swapping means:
 * - Post A moves to B's date (new doc ID = B's date)
 * - Post B moves to A's date (new doc ID = A's date)
 */
async function executeSwap(
    workspaceId: string,
    docIdA: string,
    docIdB: string
): Promise<SwapOrMoveResult> {
    const postARef = doc(db, "workspaces", workspaceId, "post_days", docIdA);
    const postBRef = doc(db, "workspaces", workspaceId, "post_days", docIdB);

    try {
        const result = await runTransaction(db, async (transaction) => {
            // Read both posts
            const postASnap = await transaction.get(postARef);
            const postBSnap = await transaction.get(postBRef);

            if (!postASnap.exists()) {
                throw new Error(`Post A (${docIdA}) not found`);
            }
            if (!postBSnap.exists()) {
                throw new Error(`Post B (${docIdB}) not found`);
            }

            const postAData = postASnap.data() as PostDay;
            const postBData = postBSnap.data() as PostDay;

            // Validate that both posts have dates
            if (!postAData.date || !postBData.date) {
                throw new Error("Cannot swap posts without dates");
            }

            // Store original dates for undo
            const originalDateA = postAData.date;
            const originalDateB = postBData.date;

            // Generate new posting times for each post's new date
            const newTimesA = generatePlatformPostingTimesForDateChange(originalDateB);
            const newTimesB = generatePlatformPostingTimesForDateChange(originalDateA);

            // V4: Doc ID = date (no platform)
            const newDocIdA = originalDateB;
            const newDocIdB = originalDateA;

            // Prepare updated data for post A (moving to B's date)
            // Remove platform field if present (V4 cleanup)
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { platform: _platformA, ...postADataClean } = postAData;
            const updatedDataA = stripUndefined({
                ...postADataClean,
                date: originalDateB,
                postingTimeIg: newTimesA.ig,
                postingTimeFb: newTimesA.fb,
                postingTimeIgSource: "auto" as const,
                postingTimeFbSource: "auto" as const,
                updatedAt: serverTimestamp(),
            });

            // Prepare updated data for post B (moving to A's date)
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { platform: _platformB, ...postBDataClean } = postBData;
            const updatedDataB = stripUndefined({
                ...postBDataClean,
                date: originalDateA,
                postingTimeIg: newTimesB.ig,
                postingTimeFb: newTimesB.fb,
                postingTimeIgSource: "auto" as const,
                postingTimeFbSource: "auto" as const,
                updatedAt: serverTimestamp(),
            });

            // Create new document references
            const newRefA = doc(db, "workspaces", workspaceId, "post_days", newDocIdA);
            const newRefB = doc(db, "workspaces", workspaceId, "post_days", newDocIdB);

            // Delete old documents and create new ones
            // (In V4, since doc ID = date, we're effectively swapping the document contents)
            transaction.delete(postARef);
            transaction.delete(postBRef);
            transaction.set(newRefA, updatedDataA);
            transaction.set(newRefB, updatedDataB);

            return {
                undoPayload: {
                    type: "swap" as SwapOperationType,
                    postA: { docId: newDocIdA, originalDate: originalDateA },
                    postB: { docId: newDocIdB, originalDate: originalDateB },
                }
            };
        });

        console.log(`[executeSwap] Swapped posts ${docIdA} <-> ${docIdB}`);
        return {
            ok: true,
            operationType: "swap",
            undoPayload: result.undoPayload,
        };
    } catch (err) {
        console.error("[executeSwap] Transaction failed:", err);
        return {
            ok: false,
            operationType: "swap",
            error: err instanceof Error ? err.message : "Swap failed"
        };
    }
}

/**
 * V4: Executes a simple move operation.
 * Moves post from sourceDocId to targetDate.
 * In V4, doc ID = date, so this deletes old doc and creates new doc at target date.
 */
async function executeMove(
    workspaceId: string,
    sourceDocId: string,
    targetDate: string
): Promise<SwapOrMoveResult> {
    const sourceRef = doc(db, "workspaces", workspaceId, "post_days", sourceDocId);

    try {
        const sourceSnap = await getDoc(sourceRef);
        if (!sourceSnap.exists()) {
            return { ok: false, operationType: "move", error: "Source post not found" };
        }

        const sourceData = sourceSnap.data() as PostDay;

        // Validate source has a date
        if (!sourceData.date) {
            return { ok: false, operationType: "move", error: "Source post has no date" };
        }

        const originalDate = sourceData.date;

        // No-op if same date
        if (originalDate === targetDate) {
            return { ok: true, operationType: "move" };
        }

        // Generate new posting times
        const newTimes = generatePlatformPostingTimesForDateChange(targetDate);

        // V4: Doc ID = date (no platform)
        const newDocId = targetDate;
        const newRef = doc(db, "workspaces", workspaceId, "post_days", newDocId);

        // Check if target already exists (conflict check - should have been caught by swap detection)
        const targetSnap = await getDoc(newRef);
        if (targetSnap.exists()) {
            return { ok: false, operationType: "move", error: "Target date already has a post" };
        }

        // Prepare updated data - remove platform and legacy fields (V4 cleanup)
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { postingTime, postingTimeSource, platform, ...sourceDataClean } = sourceData;
        const updatedData = stripUndefined({
            ...sourceDataClean,
            date: targetDate,
            postingTimeIg: newTimes.ig,
            postingTimeFb: newTimes.fb,
            postingTimeIgSource: "auto" as const,
            postingTimeFbSource: "auto" as const,
            updatedAt: serverTimestamp(),
        });

        // Use batch write for atomicity: delete old, create new
        const batch = writeBatch(db);
        batch.delete(sourceRef);
        batch.set(newRef, updatedData);
        await batch.commit();

        console.log(`[executeMove] Moved post ${sourceDocId} -> ${newDocId}`);
        return {
            ok: true,
            operationType: "move",
            undoPayload: {
                type: "move",
                postA: { docId: newDocId, originalDate },
            }
        };
    } catch (err) {
        console.error("[executeMove] Error:", err);
        return {
            ok: false,
            operationType: "move",
            error: err instanceof Error ? err.message : "Move failed"
        };
    }
}

/**
 * Undoes a previous swap or move operation.
 */
export async function undoSwapOrMove(
    workspaceId: string,
    undoPayload: SwapUndoPayload
): Promise<{ ok: boolean; error?: string }> {
    if (!workspaceId || !undoPayload) {
        return { ok: false, error: "Missing parameters" };
    }

    try {
        if (undoPayload.type === "swap" && undoPayload.postB) {
            // Undo swap: swap them back
            const result = await executeSwap(
                workspaceId,
                undoPayload.postA.docId,
                undoPayload.postB.docId
            );
            return { ok: result.ok, error: result.error };
        } else {
            // Undo move: move back to original date
            const result = await executeMove(
                workspaceId,
                undoPayload.postA.docId,
                undoPayload.postA.originalDate
            );
            return { ok: result.ok, error: result.error };
        }
    } catch (err) {
        console.error("[undoSwapOrMove] Error:", err);
        return {
            ok: false,
            error: err instanceof Error ? err.message : "Undo failed"
        };
    }
}

/**
 * V4: Moves a post from one date to another.
 *
 * This is the single source of truth for date-change logic used by:
 * - Input page (TableRow date change)
 * - Review page (inline date edit)
 * - Calendar drag/drop
 * - Calendar edit modal
 *
 * Rules (V4):
 * - Cannot move to a past date
 * - Only one post per date allowed
 * - Doc ID = date (no platform suffix)
 *
 * All screens stay in sync via Firestore onSnapshot listeners.
 *
 * @param workspaceId - The workspace ID
 * @param fromDocId - Source document ID (YYYY-MM-DD)
 * @param toDate - Target date (YYYY-MM-DD)
 * @param options - { overwrite: boolean }
 * @returns MovePostDayResult
 */
export async function movePostDay(
    workspaceId: string,
    fromDocId: string,
    toDate: string,
    options: MovePostDayOptions = {}
): Promise<MovePostDayResult> {
    const { overwrite = false } = options;

    // Validate inputs
    if (!workspaceId) {
        return { ok: false, error: "Workspace ID is required" };
    }
    if (!fromDocId || !toDate) {
        return { ok: false, error: "Both source and target are required" };
    }

    // Rule: Cannot move to a past date
    const today = getTodayInDenver();
    if (toDate < today) {
        return { ok: false, error: "Cannot move to a past date" };
    }

    // V4: Doc ID is just the date
    const toDocId = toDate;

    // No-op if same document
    if (fromDocId === toDocId) {
        return { ok: true };
    }

    const sourceRef = doc(db, "workspaces", workspaceId, "post_days", fromDocId);
    const targetRef = doc(db, "workspaces", workspaceId, "post_days", toDocId);

    try {
        // Load source document
        const sourceSnap = await getDoc(sourceRef);
        if (!sourceSnap.exists()) {
            return { ok: false, error: `No post found with ID ${fromDocId}` };
        }

        const sourceData = sourceSnap.data() as PostDay;

        // Validate source has a date
        if (!sourceData.date) {
            return { ok: false, error: "Source post has no date" };
        }

        // Check if target exists (rule: one post per date)
        const targetSnap = await getDoc(targetRef);
        if (targetSnap.exists() && !overwrite) {
            // Signal that confirmation is needed
            return { ok: false, needsConfirmOverwrite: true };
        }

        // Build the new document payload
        // V4: Remove platform and legacy fields
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { postingTime, postingTimeSource, platform, ...sourceDataWithoutLegacy } = sourceData;

        const newPostingTimes = generatePlatformPostingTimesForDateChange(toDate);
        const newDocData = stripUndefined({
            ...sourceDataWithoutLegacy,
            date: toDate,
            postingTimeIg: newPostingTimes.ig,
            postingTimeFb: newPostingTimes.fb,
            postingTimeIgSource: "auto" as const,
            postingTimeFbSource: "auto" as const,
            updatedAt: serverTimestamp(),
        });

        // Use batch write for atomicity
        const batch = writeBatch(db);
        batch.set(targetRef, newDocData);
        batch.delete(sourceRef);
        await batch.commit();

        return { ok: true };

    } catch (err) {
        console.error("movePostDay error:", err);
        return {
            ok: false,
            error: err instanceof Error ? err.message : "Failed to move post"
        };
    }
}

/**
 * Checks if moving to a date would require overwriting an existing post.
 * Useful for pre-checking before showing UI.
 */
export async function checkPostExistsAtDate(
    workspaceId: string,
    date: string
): Promise<boolean> {
    if (!workspaceId || !date) return false;

    try {
        const docRef = doc(db, "workspaces", workspaceId, "post_days", date);
        const snap = await getDoc(docRef);
        return snap.exists();
    } catch {
        return false;
    }
}
