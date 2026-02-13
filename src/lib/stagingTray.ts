/**
 * Staging Tray Operations
 *
 * Helper functions for the staging tray on the Posts page.
 * Handles: unschedule, schedule, swap operations with atomic writes.
 *
 * Key concepts:
 * - Scheduled post: has date (YYYY-MM-DD) and status != "unscheduled"
 * - Unscheduled post (tray): has date = null and status = "unscheduled"
 * - All operations update existing docs, never create duplicates
 */

import { db } from "@/lib/firebase";
import { doc, getDoc, updateDoc, setDoc, writeBatch, serverTimestamp } from "firebase/firestore";
import { PostDay } from "@/lib/types";
import { generatePlatformPostingTimes } from "@/lib/postingTime";
import { VaultPhotoInput } from "@/lib/vaultToCalendar";

// ============================================
// Types
// ============================================

export interface StagingResult {
    ok: boolean;
    action: "unscheduled" | "scheduled" | "swapped" | "created";
    error?: string;
}

// ============================================
// Unschedule Post (Calendar → Tray)
// ============================================

/**
 * Move a scheduled post to the staging tray.
 * Updates the same doc: sets date=null, status="unscheduled"
 *
 * @param workspaceId - Workspace ID
 * @param postDocId - Firestore document ID of the post
 * @param monthKey - Month key (YYYY-MM) for the tray
 * @returns Result of the operation
 */
export async function unschedulePost(
    workspaceId: string,
    postDocId: string,
    monthKey: string
): Promise<StagingResult> {
    if (!workspaceId || !postDocId) {
        return { ok: false, action: "unscheduled", error: "Missing required parameters" };
    }

    try {
        const docRef = doc(db, "workspaces", workspaceId, "post_days", postDocId);
        const snap = await getDoc(docRef);

        if (!snap.exists()) {
            return { ok: false, action: "unscheduled", error: "Post not found" };
        }

        await updateDoc(docRef, {
            date: null,
            monthKey,
            status: "unscheduled",
            updatedAt: serverTimestamp(),
        });

        return { ok: true, action: "unscheduled" };
    } catch (err) {
        console.error("[unschedulePost] Error:", err);
        return {
            ok: false,
            action: "unscheduled",
            error: err instanceof Error ? err.message : "Failed to unschedule post"
        };
    }
}

// ============================================
// Schedule Post (Tray → Calendar, empty day)
// ============================================

/**
 * Move an unscheduled post from tray to a calendar date.
 * Updates the same doc: sets date=targetDate, status="input"
 *
 * @param workspaceId - Workspace ID
 * @param postDocId - Firestore document ID of the post
 * @param targetDate - Target date (YYYY-MM-DD)
 * @returns Result of the operation
 */
export async function schedulePost(
    workspaceId: string,
    postDocId: string,
    targetDate: string
): Promise<StagingResult> {
    if (!workspaceId || !postDocId || !targetDate) {
        return { ok: false, action: "scheduled", error: "Missing required parameters" };
    }

    try {
        const docRef = doc(db, "workspaces", workspaceId, "post_days", postDocId);
        const snap = await getDoc(docRef);

        if (!snap.exists()) {
            return { ok: false, action: "scheduled", error: "Post not found" };
        }

        // Generate posting times for the new date
        const postingTimes = generatePlatformPostingTimes(targetDate, targetDate);

        await updateDoc(docRef, {
            date: targetDate,
            status: "input",
            postingTimeIg: postingTimes.ig,
            postingTimeFb: postingTimes.fb,
            postingTimeIgSource: "auto",
            postingTimeFbSource: "auto",
            updatedAt: serverTimestamp(),
        });

        return { ok: true, action: "scheduled" };
    } catch (err) {
        console.error("[schedulePost] Error:", err);
        return {
            ok: false,
            action: "scheduled",
            error: err instanceof Error ? err.message : "Failed to schedule post"
        };
    }
}

// ============================================
// Swap Posts (atomic swap of dates/status)
// ============================================

/**
 * Swap dates between two posts atomically.
 * Used for:
 * - Calendar → Calendar swap
 * - Tray → occupied Calendar (tray item takes date, calendar post goes to tray)
 *
 * @param workspaceId - Workspace ID
 * @param postADocId - First post doc ID
 * @param postBDocId - Second post doc ID
 * @param monthKey - Month key for tray items
 * @returns Result of the operation
 */
export async function swapPostDates(
    workspaceId: string,
    postADocId: string,
    postBDocId: string,
    monthKey: string
): Promise<StagingResult> {
    if (!workspaceId || !postADocId || !postBDocId) {
        return { ok: false, action: "swapped", error: "Missing required parameters" };
    }

    if (postADocId === postBDocId) {
        return { ok: true, action: "swapped" }; // No-op
    }

    try {
        const refA = doc(db, "workspaces", workspaceId, "post_days", postADocId);
        const refB = doc(db, "workspaces", workspaceId, "post_days", postBDocId);

        const [snapA, snapB] = await Promise.all([getDoc(refA), getDoc(refB)]);

        if (!snapA.exists() || !snapB.exists()) {
            return { ok: false, action: "swapped", error: "One or both posts not found" };
        }

        const dataA = snapA.data() as PostDay;
        const dataB = snapB.data() as PostDay;

        const batch = writeBatch(db);

        // Swap dates and update status accordingly
        const newDateA = dataB.date;
        const newDateB = dataA.date;

        // Post A gets Post B's date
        const updateA: Record<string, unknown> = {
            date: newDateA,
            status: newDateA ? "input" : "unscheduled",
            monthKey,
            updatedAt: serverTimestamp(),
        };
        if (newDateA) {
            const timesA = generatePlatformPostingTimes(newDateA, newDateA);
            updateA.postingTimeIg = timesA.ig;
            updateA.postingTimeFb = timesA.fb;
            updateA.postingTimeIgSource = "auto";
            updateA.postingTimeFbSource = "auto";
        }
        batch.update(refA, updateA);

        // Post B gets Post A's date
        const updateB: Record<string, unknown> = {
            date: newDateB,
            status: newDateB ? "input" : "unscheduled",
            monthKey,
            updatedAt: serverTimestamp(),
        };
        if (newDateB) {
            const timesB = generatePlatformPostingTimes(newDateB, newDateB);
            updateB.postingTimeIg = timesB.ig;
            updateB.postingTimeFb = timesB.fb;
            updateB.postingTimeIgSource = "auto";
            updateB.postingTimeFbSource = "auto";
        }
        batch.update(refB, updateB);

        await batch.commit();

        return { ok: true, action: "swapped" };
    } catch (err) {
        console.error("[swapPostDates] Error:", err);
        return {
            ok: false,
            action: "swapped",
            error: err instanceof Error ? err.message : "Failed to swap posts"
        };
    }
}

// ============================================
// Create Unscheduled Post from Vault Photo
// ============================================

/**
 * Create a new unscheduled post from a Photo Vault item.
 * Used when dragging vault photo into the staging tray.
 *
 * @param workspaceId - Workspace ID
 * @param monthKey - Month key (YYYY-MM)
 * @param photo - Photo vault item data
 * @returns Result of the operation
 */
export async function createUnscheduledPost(
    workspaceId: string,
    monthKey: string,
    photo: VaultPhotoInput
): Promise<StagingResult> {
    if (!workspaceId || !monthKey || !photo) {
        return { ok: false, action: "created", error: "Missing required parameters" };
    }

    try {
        // Generate a unique doc ID for unscheduled posts
        const docId = `unscheduled-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const docRef = doc(db, "workspaces", workspaceId, "post_days", docId);

        // Get starter text from photo
        const starterText = photo.note?.trim() ||
            photo.aiInference?.visionSummary?.trim() ||
            photo.aiInference?.ocrTextClean?.trim() ||
            "";

        await setDoc(docRef, {
            date: null,
            monthKey,
            photoVaultItemId: photo.id,
            imageAssetId: photo.assetId,
            imageUrl: photo.downloadUrl,
            starterText,
            generationMode: starterText ? "hybrid" : "image",
            status: "unscheduled",
            source: "vault-to-tray",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        });

        return { ok: true, action: "created" };
    } catch (err) {
        console.error("[createUnscheduledPost] Error:", err);
        return {
            ok: false,
            action: "created",
            error: err instanceof Error ? err.message : "Failed to create unscheduled post"
        };
    }
}

// ============================================
// Check if Photo is Already Scheduled
// ============================================

/**
 * Check if a photo is already scheduled on a date in this month.
 * Used to enforce uniqueness and prompt for swap.
 *
 * @param posts - Array of posts to check
 * @param photoVaultItemId - Photo ID to check
 * @param excludeDocId - Optional doc ID to exclude (for the item being moved)
 * @returns The date and docId if found, null otherwise
 */
export function findScheduledPhotoUsage(
    posts: PostDay[],
    photoVaultItemId: string,
    excludeDocId?: string
): { date: string; docId: string } | null {
    const match = posts.find(p =>
        p.photoVaultItemId === photoVaultItemId &&
        p.date !== null &&
        p.docId !== excludeDocId
    );

    if (match && match.date && match.docId) {
        return { date: match.date, docId: match.docId };
    }

    return null;
}

// ============================================
// Find post at a specific date
// ============================================

/**
 * Find a scheduled post at a specific date.
 *
 * @param posts - Array of posts
 * @param date - Date to find (YYYY-MM-DD)
 * @returns The post if found, null otherwise
 */
export function findPostAtDate(
    posts: PostDay[],
    date: string
): PostDay | null {
    return posts.find(p => p.date === date) || null;
}

// ============================================
// Get scheduled vs unscheduled posts
// ============================================

/**
 * Split posts into scheduled and unscheduled arrays.
 *
 * @param posts - Array of all posts
 * @returns Object with scheduled and unscheduled arrays
 */
export function splitPostsByScheduleStatus(
    posts: PostDay[]
): { scheduled: PostDay[]; unscheduled: PostDay[] } {
    const scheduled: PostDay[] = [];
    const unscheduled: PostDay[] = [];

    for (const post of posts) {
        if (post.date === null || post.status === "unscheduled") {
            unscheduled.push(post);
        } else {
            scheduled.push(post);
        }
    }

    return { scheduled, unscheduled };
}
