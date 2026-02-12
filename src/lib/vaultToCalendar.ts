/**
 * Vault-to-Calendar Operations (V4)
 *
 * Helper functions for dragging Photo Vault items onto the Posts calendar.
 * Handles: create post, replace image, swap posts, duplicate detection.
 *
 * All operations use Firestore batch writes for atomicity.
 */

import { db } from "@/lib/firebase";
import { doc, getDoc, setDoc, updateDoc, writeBatch, serverTimestamp } from "firebase/firestore";
import { PhotoVaultItemAIInference } from "@/lib/types";
import { generatePlatformPostingTimes } from "@/lib/postingTime";

// ============================================
// Types
// ============================================

/**
 * Subset of PhotoVaultItem needed for vault-to-calendar operations.
 * This avoids requiring Timestamp fields that aren't needed for the drop operations.
 */
export interface VaultPhotoInput {
    id: string;
    assetId: string;
    downloadUrl: string;
    note?: string;
    aiInference?: PhotoVaultItemAIInference;
}

export interface VaultDropResult {
    ok: boolean;
    action: "created" | "replaced" | "swapped" | "cancelled";
    error?: string;
    newPostDate?: string;
    swappedWithDate?: string;
}

export interface DuplicatePhotoInfo {
    existingPostDate: string;
    photoVaultItemId: string;
}

// ============================================
// Helper: Get starter text from photo
// ============================================

/**
 * Extract starter text from a photo vault item.
 * Priority: note > visionSummary > ocrTextClean > ""
 */
export function getStarterTextFromPhoto(photo: VaultPhotoInput): string {
    // User note is highest priority
    if (photo.note?.trim()) {
        return photo.note.trim();
    }

    // AI vision summary
    if (photo.aiInference?.visionSummary?.trim()) {
        return photo.aiInference.visionSummary.trim();
    }

    // OCR text (cleaned)
    if (photo.aiInference?.ocrTextClean?.trim()) {
        return photo.aiInference.ocrTextClean.trim();
    }

    // Legacy extractedText
    if (photo.aiInference?.extractedText?.length) {
        return photo.aiInference.extractedText.join(" ").trim();
    }

    return "";
}

// ============================================
// Find post by photo vault item ID
// ============================================

/**
 * Find a post that uses a specific photo vault item.
 * Used for duplicate detection.
 *
 * @param posts - Array of posts (from existing state)
 * @param photoVaultItemId - The photo ID to search for
 * @returns The post date if found, null otherwise
 */
export function findPostByPhotoVaultItemId(
    posts: Array<{ date: string; photoVaultItemId?: string }>,
    photoVaultItemId: string
): string | null {
    const post = posts.find(p => p.photoVaultItemId === photoVaultItemId);
    return post?.date || null;
}

/**
 * Find a post by date.
 *
 * @param posts - Array of posts (from existing state)
 * @param date - The date to search for (YYYY-MM-DD)
 * @returns The post if found, null otherwise
 */
export function findPostByDate<T extends { date: string | null }>(
    posts: T[],
    date: string
): T | null {
    return posts.find(p => p.date === date) || null;
}

// ============================================
// Create post from vault drop
// ============================================

/**
 * Create a new post from a Photo Vault drop.
 * Only for dropping on empty calendar days.
 *
 * @param workspaceId - Workspace ID
 * @param targetDate - Target date (YYYY-MM-DD)
 * @param photo - Photo Vault item
 * @returns Result of the operation
 */
export async function createPostFromVaultDrop(
    workspaceId: string,
    targetDate: string,
    photo: VaultPhotoInput
): Promise<VaultDropResult> {
    if (!workspaceId || !targetDate || !photo) {
        return { ok: false, action: "created", error: "Missing required parameters" };
    }

    try {
        // V4: Doc ID = date (no platform)
        const docRef = doc(db, "workspaces", workspaceId, "post_days", targetDate);

        // Check if post already exists (shouldn't happen but guard anyway)
        const existingSnap = await getDoc(docRef);
        if (existingSnap.exists()) {
            return { ok: false, action: "created", error: "A post already exists on this date" };
        }

        // Generate posting times
        const postingTimes = generatePlatformPostingTimes(targetDate, targetDate);

        // Get starter text from photo
        const starterText = getStarterTextFromPhoto(photo);

        // Create the post
        await setDoc(docRef, {
            date: targetDate,
            photoVaultItemId: photo.id,
            imageAssetId: photo.assetId,
            imageUrl: photo.downloadUrl,
            starterText,
            generationMode: "hybrid", // Has image + guidance
            postingTimeIg: postingTimes.ig,
            postingTimeFb: postingTimes.fb,
            postingTimeIgSource: "auto",
            postingTimeFbSource: "auto",
            status: "input",
            source: "vault-drop",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        });

        return { ok: true, action: "created", newPostDate: targetDate };
    } catch (err) {
        console.error("[createPostFromVaultDrop] Error:", err);
        return {
            ok: false,
            action: "created",
            error: err instanceof Error ? err.message : "Failed to create post"
        };
    }
}

// ============================================
// Replace image on existing post
// ============================================

/**
 * Replace the image on an existing post with a Photo Vault item.
 * Used when dropping a vault photo onto an occupied calendar day.
 *
 * @param workspaceId - Workspace ID
 * @param postDocId - Firestore document ID of the post to update
 * @param photo - New Photo Vault item
 * @param replaceStarterText - Whether to also replace the starter text
 * @returns Result of the operation
 */
export async function replacePostImage(
    workspaceId: string,
    postDocId: string,
    photo: VaultPhotoInput,
    replaceStarterText: boolean = false
): Promise<VaultDropResult> {
    if (!workspaceId || !postDocId || !photo) {
        return { ok: false, action: "replaced", error: "Missing required parameters" };
    }

    try {
        // Use actual doc ID (may include platform suffix for legacy posts)
        const docRef = doc(db, "workspaces", workspaceId, "post_days", postDocId);

        // Verify post exists
        const existingSnap = await getDoc(docRef);
        if (!existingSnap.exists()) {
            return { ok: false, action: "replaced", error: "Post not found" };
        }

        // Build update data
        const updateData: Record<string, unknown> = {
            photoVaultItemId: photo.id,
            imageAssetId: photo.assetId,
            imageUrl: photo.downloadUrl,
            generationMode: "hybrid",
            updatedAt: serverTimestamp(),
        };

        // Optionally replace starter text
        if (replaceStarterText) {
            updateData.starterText = getStarterTextFromPhoto(photo);
        }

        await updateDoc(docRef, updateData);

        return { ok: true, action: "replaced", newPostDate: postDocId };
    } catch (err) {
        console.error("[replacePostImage] Error:", err);
        return {
            ok: false,
            action: "replaced",
            error: err instanceof Error ? err.message : "Failed to replace image"
        };
    }
}

// ============================================
// Swap photos between two posts
// ============================================

/**
 * Swap photos between two posts atomically.
 * Used when a dropped photo is already scheduled on another day.
 *
 * @param workspaceId - Workspace ID
 * @param postADocId - First post Firestore doc ID
 * @param postBDocId - Second post Firestore doc ID
 * @param swapStarterText - Whether to also swap starter text
 * @returns Result of the operation
 */
export async function swapPostPhotos(
    workspaceId: string,
    postADocId: string,
    postBDocId: string,
    swapStarterText: boolean = false
): Promise<VaultDropResult> {
    if (!workspaceId || !postADocId || !postBDocId) {
        return { ok: false, action: "swapped", error: "Missing required parameters" };
    }

    if (postADocId === postBDocId) {
        return { ok: true, action: "swapped" }; // No-op
    }

    try {
        const refA = doc(db, "workspaces", workspaceId, "post_days", postADocId);
        const refB = doc(db, "workspaces", workspaceId, "post_days", postBDocId);

        // Read both posts
        const [snapA, snapB] = await Promise.all([getDoc(refA), getDoc(refB)]);

        if (!snapA.exists() || !snapB.exists()) {
            return { ok: false, action: "swapped", error: "One or both posts not found" };
        }

        const dataA = snapA.data();
        const dataB = snapB.data();

        // Prepare batch write
        const batch = writeBatch(db);

        // Swap photo fields on post A
        batch.update(refA, {
            photoVaultItemId: dataB.photoVaultItemId || null,
            imageAssetId: dataB.imageAssetId || null,
            imageUrl: dataB.imageUrl || null,
            ...(swapStarterText ? { starterText: dataB.starterText || "" } : {}),
            updatedAt: serverTimestamp(),
        });

        // Swap photo fields on post B
        batch.update(refB, {
            photoVaultItemId: dataA.photoVaultItemId || null,
            imageAssetId: dataA.imageAssetId || null,
            imageUrl: dataA.imageUrl || null,
            ...(swapStarterText ? { starterText: dataA.starterText || "" } : {}),
            updatedAt: serverTimestamp(),
        });

        await batch.commit();

        return { ok: true, action: "swapped", swappedWithDate: postBDocId };
    } catch (err) {
        console.error("[swapPostPhotos] Error:", err);
        return {
            ok: false,
            action: "swapped",
            error: err instanceof Error ? err.message : "Failed to swap photos"
        };
    }
}

// ============================================
// Check for duplicate photo usage
// ============================================

/**
 * Check if a photo is already used in any post for the current month.
 * Returns the date of the existing post if found.
 *
 * @param posts - Array of posts with photoVaultItemId
 * @param photoVaultItemId - Photo ID to check
 * @param excludeDate - Optional date to exclude from check (for replace operations)
 * @returns Duplicate info if found, null otherwise
 */
export function checkDuplicatePhoto(
    posts: Array<{ date: string | null; photoVaultItemId?: string }>,
    photoVaultItemId: string,
    excludeDate?: string
): DuplicatePhotoInfo | null {
    // Only check scheduled posts (with non-null dates)
    const existingPost = posts.find(
        p => p.date !== null && p.photoVaultItemId === photoVaultItemId && p.date !== excludeDate
    );

    if (existingPost && existingPost.date) {
        return {
            existingPostDate: existingPost.date,
            photoVaultItemId,
        };
    }

    return null;
}

// ============================================
// Get set of used photo IDs
// ============================================

/**
 * Get a Set of all photoVaultItemIds currently used in posts.
 * Useful for showing "already scheduled" indicators in the vault tray.
 *
 * @param posts - Array of posts with photoVaultItemId
 * @returns Set of used photo IDs
 */
export function getUsedPhotoIds(
    posts: Array<{ photoVaultItemId?: string }>
): Set<string> {
    const used = new Set<string>();
    for (const post of posts) {
        if (post.photoVaultItemId) {
            used.add(post.photoVaultItemId);
        }
    }
    return used;
}

/**
 * Get a map of photoVaultItemId -> post date for showing where photos are scheduled.
 *
 * @param posts - Array of posts with photoVaultItemId and date
 * @returns Map from photo ID to date
 */
export function getPhotoScheduleMap(
    posts: Array<{ date: string | null; photoVaultItemId?: string }>
): Map<string, string> {
    const map = new Map<string, string>();
    for (const post of posts) {
        if (!post.date) continue; // Skip unscheduled posts
        if (post.photoVaultItemId) {
            map.set(post.photoVaultItemId, post.date);
        }
    }
    return map;
}
