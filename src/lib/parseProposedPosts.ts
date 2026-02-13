/**
 * Utility to extract ProposedPost[] from AI chat message content.
 *
 * The AI is expected to emit ACTION responses in JSON code blocks like:
 * ```json
 * {
 *   "type": "PROPOSE_SCHEDULE",
 *   "monthKey": "2024-02",
 *   "placements": [...],
 *   "summary": "..."
 * }
 * ```
 *
 * Legacy format (array or object with proposedPosts) is still supported.
 */

import { ProposedPost, PostPlatform } from "./types";

/**
 * Placement from ACTION response (V4 schema - simplified)
 * Only three fields: photoId, preferredDate, guidanceText
 */
interface ActionPlacement {
    photoId: string;
    preferredDate: string;      // YYYY-MM-DD format, REQUIRED
    guidanceText: string;       // Marketing intent, REQUIRED
}

/**
 * Parse error for logging/display
 */
export interface ParseError {
    type: "invalid_json" | "missing_type" | "missing_placements" | "empty_placements" | "potential_truncation";
    message: string;
    raw?: string;
    expectedCount?: number;
    actualCount?: number;
}

/**
 * Parse warning for duplicate photos or truncation
 */
export interface ParseWarning {
    type: "duplicate_photos" | "potential_truncation";
    message: string;
    duplicateCount: number;
    duplicatePhotoIds: string[];
    expectedCount?: number;
    actualCount?: number;
}

// Last parse error for UI to display
let lastParseError: ParseError | null = null;

// Last parse warning (e.g., duplicates found)
let lastParseWarning: ParseWarning | null = null;

/**
 * Get the last parse error (if any)
 */
export function getLastParseError(): ParseError | null {
    return lastParseError;
}

/**
 * Get the last parse warning (if any)
 */
export function getLastParseWarning(): ParseWarning | null {
    return lastParseWarning;
}

/**
 * Clear the last parse error and warning
 */
export function clearParseError(): void {
    lastParseError = null;
    lastParseWarning = null;
}

/**
 * Normalize platform value to internal enum
 * Accepts: "ig", "instagram", "fb", "facebook"
 * Returns: "instagram" | "facebook" | null
 */
function normalizePlatform(platform: string | undefined): PostPlatform | null {
    if (!platform) return null;
    const lower = platform.toLowerCase().trim();
    if (lower === "ig" || lower === "instagram") return "instagram";
    if (lower === "fb" || lower === "facebook") return "facebook";
    return null;
}

/**
 * Deduplicate posts by photoVaultItemId.
 * Keeps the first occurrence of each photo, tracks duplicates for warning.
 */
function dedupeByPhotoId(posts: ProposedPost[]): {
    unique: ProposedPost[];
    duplicates: { photoId: string; date: string }[];
} {
    const seen = new Set<string>();
    const unique: ProposedPost[] = [];
    const duplicates: { photoId: string; date: string }[] = [];

    for (const post of posts) {
        const photoId = post.photoVaultItemId;
        if (!photoId) {
            // No photo ID, keep the post
            unique.push(post);
            continue;
        }

        if (seen.has(photoId)) {
            // Duplicate photo - skip but track
            duplicates.push({ photoId, date: post.date });
            console.warn(`[parseProposedPosts] Duplicate photoId detected: ${photoId} on ${post.date} (skipping)`);
        } else {
            seen.add(photoId);
            unique.push(post);
        }
    }

    return { unique, duplicates };
}

/**
 * Deduplicate posts by date (V4: one post per date).
 * Keeps the first occurrence of each date, tracks duplicates for warning.
 */
function dedupeByDate(posts: ProposedPost[]): {
    unique: ProposedPost[];
    duplicates: { photoId: string; date: string }[];
} {
    const seen = new Set<string>();
    const unique: ProposedPost[] = [];
    const duplicates: { photoId: string; date: string }[] = [];

    for (const post of posts) {
        const date = post.date;
        if (seen.has(date)) {
            // Duplicate date - skip but track
            duplicates.push({ photoId: post.photoVaultItemId || "unknown", date });
            console.warn(`[parseProposedPosts] Duplicate date detected: ${date} (skipping)`);
        } else {
            seen.add(date);
            unique.push(post);
        }
    }

    return { unique, duplicates };
}

/**
 * ACTION response from AI
 */
export interface PlanningAction {
    type: "PROPOSE_SCHEDULE" | "PROPOSE_SCHEDULE_PART" | "NONE";
    monthKey?: string;
    placementsCount?: number; // V3.1: Integrity check field
    placements?: ActionPlacement[];
    summary?: string;
    message?: string;
    // Chunking fields (for PROPOSE_SCHEDULE_PART)
    part?: number;
    totalParts?: number;
}

// Storage for assembling chunked responses
let pendingChunks: Map<string, { parts: PlanningAction[]; totalParts: number }> = new Map();

/**
 * Clear pending chunks (call when starting new planning session)
 */
export function clearPendingChunks(): void {
    pendingChunks.clear();
}

/**
 * Check if we have pending chunks waiting for more parts
 */
export function hasPendingChunks(monthKey: string): boolean {
    return pendingChunks.has(monthKey);
}

/**
 * Get the number of parts received for a month
 */
export function getPendingChunkCount(monthKey: string): number {
    const pending = pendingChunks.get(monthKey);
    return pending?.parts.length || 0;
}

/**
 * Extract expected placement count from summary text.
 * Looks for patterns like "28 images", "placed 28", "28 placements", etc.
 */
function extractExpectedCountFromSummary(summary: string | undefined): number | null {
    if (!summary) return null;

    // Patterns to match: "placed 28 images", "28 images placed", "28 placements", etc.
    const patterns = [
        /placed\s+(\d+)/i,
        /(\d+)\s+images?/i,
        /(\d+)\s+placements?/i,
        /(\d+)\s+posts?/i,
        /(\d+)\s+photos?/i,
        /scheduling\s+(\d+)/i,
    ];

    for (const pattern of patterns) {
        const match = summary.match(pattern);
        if (match) {
            return parseInt(match[1], 10);
        }
    }

    return null;
}

/**
 * Check for potential truncation issues in the placements array.
 * Returns a warning if the actual count seems much lower than expected.
 */
function checkForTruncation(
    placements: ActionPlacement[],
    summary: string | undefined,
    rawJson: string
): { isTruncated: boolean; expectedCount: number | null; warning?: string } {
    const actualCount = placements.length;
    const expectedCount = extractExpectedCountFromSummary(summary);

    // Check 1: Summary mentions a count that doesn't match
    if (expectedCount !== null && actualCount < expectedCount) {
        const diff = expectedCount - actualCount;
        console.warn(`[parseProposedPosts] TRUNCATION DETECTED: Summary says ${expectedCount} but only ${actualCount} placements in array (missing ${diff})`);
        return {
            isTruncated: true,
            expectedCount,
            warning: `Planner claimed ${expectedCount} placements but only ${actualCount} were found. ${diff} may be missing.`,
        };
    }

    // Check 2: JSON ends abruptly (potential truncation markers)
    const truncationPatterns = [
        /\.\.\./,                           // Ellipsis
        /\/\/\s*continue/i,                 // Comment saying continue
        /\/\/\s*remaining/i,                // Comment about remaining
        /,\s*$(?!\s*[\}\]])/m,              // Trailing comma without closing bracket
    ];

    for (const pattern of truncationPatterns) {
        if (pattern.test(rawJson)) {
            console.warn(`[parseProposedPosts] Potential truncation pattern detected in JSON`);
            return {
                isTruncated: true,
                expectedCount,
                warning: `JSON appears to be truncated. Some placements may be missing.`,
            };
        }
    }

    // Check 3: Very low placement count for a monthly plan
    if (actualCount < 10 && summary?.toLowerCase().includes("daily")) {
        console.warn(`[parseProposedPosts] Low count warning: Only ${actualCount} placements for a "daily" plan`);
        return {
            isTruncated: true,
            expectedCount: expectedCount || 28, // Assume ~28 for daily
            warning: `Only ${actualCount} placements found for a daily plan. Expected closer to 28.`,
        };
    }

    return { isTruncated: false, expectedCount };
}

/**
 * Sanitize JSON string to fix common AI output issues:
 * - Remove JavaScript comments (single-line and multi-line)
 * - Remove trailing commas
 * - Remove placeholder text like "// continue..."
 * - Strip any text before/after the JSON object
 */
function sanitizeJsonString(jsonStr: string): string {
    let sanitized = jsonStr;

    // Step 1: Remove single-line comments (// ...) but NOT inside strings
    // This regex avoids matching // inside quoted strings by using a simple approach:
    // Match // only when not preceded by : and a quote pattern
    sanitized = sanitized.replace(/^\s*\/\/.*$/gm, ""); // Lines that are only comments
    sanitized = sanitized.replace(/,\s*\/\/[^\n]*/g, ","); // Trailing comments after values
    sanitized = sanitized.replace(/(\}|\])\s*\/\/[^\n]*/g, "$1"); // Comments after } or ]

    // Step 2: Remove multi-line comments /* ... */
    sanitized = sanitized.replace(/\/\*[\s\S]*?\*\//g, "");

    // Step 3: Remove placeholder patterns that break JSON
    sanitized = sanitized.replace(/,?\s*\/\/\s*continue\s*pattern[^\n]*/gi, "");
    sanitized = sanitized.replace(/,?\s*\/\/\s*\.\.\.[^\n]*/gi, "");
    sanitized = sanitized.replace(/,?\s*"\.\.\."[^\n]*/gi, "");
    sanitized = sanitized.replace(/,?\s*\{\s*"\.\.\."\s*:\s*"[^"]*"\s*\}/gi, "");

    // Step 4: Remove trailing commas before ] or }
    // Handle multiple levels of nesting
    let prevSanitized = "";
    while (prevSanitized !== sanitized) {
        prevSanitized = sanitized;
        sanitized = sanitized.replace(/,(\s*[\]\}])/g, "$1");
    }

    // Step 5: Try to extract just the JSON object if there's surrounding text
    // Look for the outermost { ... } that contains "type": "PROPOSE_SCHEDULE"
    const jsonObjectMatch = sanitized.match(/\{[\s\S]*"type"\s*:\s*"PROPOSE_SCHEDULE"[\s\S]*\}/);
    if (jsonObjectMatch) {
        // Find the balanced braces
        const startIdx = sanitized.indexOf(jsonObjectMatch[0]);
        if (startIdx !== -1) {
            let braceCount = 0;
            let endIdx = startIdx;
            for (let i = startIdx; i < sanitized.length; i++) {
                if (sanitized[i] === "{") braceCount++;
                if (sanitized[i] === "}") braceCount--;
                if (braceCount === 0) {
                    endIdx = i + 1;
                    break;
                }
            }
            sanitized = sanitized.substring(startIdx, endIdx);
        }
    }

    // Step 6: Trim whitespace
    sanitized = sanitized.trim();

    return sanitized;
}

/**
 * Extract all JSON code blocks from a message
 */
function extractJsonBlocks(content: string): string[] {
    const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    const blocks: string[] = [];
    let match;

    while ((match = jsonBlockRegex.exec(content)) !== null) {
        blocks.push(match[1].trim());
    }

    return blocks;
}

/**
 * Parse ACTION response and convert to ProposedPost[]
 * Supports both full PROPOSE_SCHEDULE and chunked PROPOSE_SCHEDULE_PART
 */
function parseActionResponse(jsonStr: string): ProposedPost[] | null {
    // First, sanitize the JSON to fix common AI output issues
    const sanitized = sanitizeJsonString(jsonStr);

    // Try to parse the sanitized JSON
    let parsed: unknown;
    try {
        parsed = JSON.parse(sanitized);
    } catch (firstErr) {
        // If sanitized version failed, try the original (in case sanitization broke something)
        try {
            parsed = JSON.parse(jsonStr);
            console.warn("[parseProposedPosts] Sanitization may have broken JSON, using original");
        } catch (secondErr) {
            lastParseError = {
                type: "invalid_json",
                message: `Planner returned invalid JSON: ${firstErr instanceof Error ? firstErr.message : "Parse error"}`,
                raw: jsonStr.substring(0, 300),
            };
            console.error("[parseProposedPosts] JSON parse error after sanitization:", firstErr);
            console.error("[parseProposedPosts] Original JSON (first 500 chars):", jsonStr.substring(0, 500));
            return null;
        }
    }

    // Check if this is a valid action
    if (!parsed || typeof parsed !== "object") {
        return null;
    }

    const parsedObj = parsed as Record<string, unknown>;

    // Handle chunked responses (PROPOSE_SCHEDULE_PART)
    if (parsedObj.type === "PROPOSE_SCHEDULE_PART") {
        return handleChunkedResponse(parsedObj);
    }

    // Must have type === "PROPOSE_SCHEDULE"
    if (parsedObj.type !== "PROPOSE_SCHEDULE") {
        return null;
    }

    // Must have placements array
    if (!Array.isArray(parsedObj.placements)) {
        lastParseError = {
            type: "missing_placements",
            message: "PROPOSE_SCHEDULE action is missing placements array",
            raw: sanitized.substring(0, 200),
        };
        console.warn("[parseProposedPosts] Missing placements array in PROPOSE_SCHEDULE");
        return null;
    }

    if (parsedObj.placements.length === 0) {
        lastParseError = {
            type: "empty_placements",
            message: "PROPOSE_SCHEDULE action has empty placements array",
            raw: sanitized.substring(0, 200),
        };
        console.warn("[parseProposedPosts] Empty placements array in PROPOSE_SCHEDULE");
        return null;
    }

    // V4: Verify placementsCount integrity check
    const declaredCount = parsedObj.placementsCount;
    const actualArrayLength = (parsedObj.placements as ActionPlacement[]).length;

    if (typeof declaredCount === "number" && declaredCount !== actualArrayLength) {
        console.error(`[parseProposedPosts] INTEGRITY CHECK FAILED: placementsCount=${declaredCount} but array.length=${actualArrayLength}`);
        lastParseError = {
            type: "potential_truncation",
            message: `Integrity check failed: declared ${declaredCount} placements but array contains ${actualArrayLength}`,
            raw: sanitized.substring(0, 200),
            expectedCount: declaredCount,
            actualCount: actualArrayLength,
        };
        lastParseWarning = {
            type: "potential_truncation",
            message: `Planner declared ${declaredCount} placements but only ${actualArrayLength} were found in the array.`,
            duplicateCount: 0,
            duplicatePhotoIds: [],
            expectedCount: declaredCount,
            actualCount: actualArrayLength,
        };
    } else if (typeof declaredCount === "number") {
        console.log(`[parseProposedPosts] Integrity check passed: ${declaredCount} placements`);
    }

    // V4: Check for duplicate photos (will be removed in convertActionPlacements)
    const placements = parsedObj.placements as ActionPlacement[];
    const uniquePhotoIds = new Set(placements.map(p => p.photoId).filter(Boolean));
    const actualUniqueCount = uniquePhotoIds.size;

    if (actualUniqueCount < placements.length) {
        const duplicateCount = placements.length - actualUniqueCount;
        console.warn(`[parseProposedPosts] Duplicate photos detected: ${duplicateCount} duplicates in ${placements.length} placements`);
    }

    // V4: Check for duplicate dates (will be removed in convertActionPlacements)
    const uniqueDates = new Set(placements.map(p => p.preferredDate).filter(Boolean));
    if (uniqueDates.size < placements.length) {
        const duplicateDateCount = placements.length - uniqueDates.size;
        console.warn(`[parseProposedPosts] Duplicate dates detected: ${duplicateDateCount} duplicates in ${placements.length} placements`);
    }

    // Check for truncation BEFORE conversion
    const truncationCheck = checkForTruncation(
        parsedObj.placements as ActionPlacement[],
        parsedObj.summary as string | undefined,
        jsonStr
    );

    if (truncationCheck.isTruncated) {
        const actualCount = (parsedObj.placements as ActionPlacement[]).length;
        lastParseWarning = {
            type: "potential_truncation",
            message: truncationCheck.warning || "Placements may be truncated",
            duplicateCount: 0,
            duplicatePhotoIds: [],
            expectedCount: truncationCheck.expectedCount || undefined,
            actualCount,
        };

        // Also set a parse error if significantly truncated
        if (truncationCheck.expectedCount && (parsedObj.placements as ActionPlacement[]).length < truncationCheck.expectedCount * 0.5) {
            lastParseError = {
                type: "potential_truncation",
                message: `Planner output appears truncated: expected ${truncationCheck.expectedCount} placements but only ${(parsedObj.placements as ActionPlacement[]).length} found`,
                raw: parsedObj.summary as string,
                expectedCount: truncationCheck.expectedCount,
                actualCount: (parsedObj.placements as ActionPlacement[]).length,
            };
        }
    }

    return processPlacements(parsedObj.placements as ActionPlacement[], parsedObj.monthKey as string | undefined);
}

/**
 * Handle chunked PROPOSE_SCHEDULE_PART responses
 */
function handleChunkedResponse(parsedObj: Record<string, unknown>): ProposedPost[] | null {
    const monthKey = parsedObj.monthKey as string;
    const part = parsedObj.part as number;
    const totalParts = parsedObj.totalParts as number;
    const placements = parsedObj.placements as ActionPlacement[];

    if (!monthKey || !part || !totalParts || !Array.isArray(placements)) {
        console.error("[parseProposedPosts] Invalid PROPOSE_SCHEDULE_PART: missing required fields");
        return null;
    }

    console.log(`[parseProposedPosts] Received chunk ${part}/${totalParts} for ${monthKey} with ${placements.length} placements`);

    // V3.1: Verify placementsCount for this chunk
    const declaredCount = parsedObj.placementsCount as number | undefined;
    if (typeof declaredCount === "number" && declaredCount !== placements.length) {
        console.warn(`[parseProposedPosts] Chunk integrity warning: declared ${declaredCount} but array has ${placements.length}`);
    }

    // Store this chunk
    if (!pendingChunks.has(monthKey)) {
        pendingChunks.set(monthKey, { parts: [], totalParts });
    }

    const pending = pendingChunks.get(monthKey)!;

    // Update totalParts if it changed (shouldn't happen but handle it)
    if (totalParts !== pending.totalParts) {
        console.warn(`[parseProposedPosts] totalParts changed from ${pending.totalParts} to ${totalParts}`);
        pending.totalParts = totalParts;
    }

    // Store the action with its placements
    const partAction: PlanningAction = {
        type: "PROPOSE_SCHEDULE_PART",
        monthKey,
        part,
        totalParts,
        placements,
        summary: parsedObj.summary as string | undefined,
    };

    // Replace if we already have this part (re-send), otherwise add
    const existingIndex = pending.parts.findIndex(p => p.part === part);
    if (existingIndex >= 0) {
        pending.parts[existingIndex] = partAction;
    } else {
        pending.parts.push(partAction);
    }

    // Check if we have all parts
    if (pending.parts.length === totalParts) {
        console.log(`[parseProposedPosts] All ${totalParts} chunks received, assembling...`);

        // Sort parts by part number
        pending.parts.sort((a, b) => (a.part || 0) - (b.part || 0));

        // Combine all placements
        const allPlacements: ActionPlacement[] = [];
        for (const p of pending.parts) {
            if (p.placements) {
                allPlacements.push(...p.placements);
            }
        }

        // Clear pending chunks for this month
        pendingChunks.delete(monthKey);

        console.log(`[parseProposedPosts] Assembled ${allPlacements.length} placements from ${totalParts} chunks`);

        // Process the combined placements
        return processPlacements(allPlacements, monthKey);
    }

    // Not all parts received yet - return null but don't set error
    console.log(`[parseProposedPosts] Waiting for more chunks: ${pending.parts.length}/${totalParts} received`);
    lastParseWarning = {
        type: "potential_truncation",
        message: `Received part ${part} of ${totalParts}. Waiting for remaining parts...`,
        duplicateCount: 0,
        duplicatePhotoIds: [],
        expectedCount: totalParts,
        actualCount: pending.parts.length,
    };

    return null;
}

/**
 * Process placements array into ProposedPost[]
 * Shared by both full PROPOSE_SCHEDULE and assembled chunked responses
 */
function processPlacements(placements: ActionPlacement[], monthKey: string | undefined): ProposedPost[] | null {
    const posts = convertActionPlacements(placements, monthKey);

    if (!posts || posts.length === 0) {
        lastParseError = {
            type: "empty_placements",
            message: "No valid placements could be converted (check platform/date formats)",
            raw: `${placements.length} raw placements`,
        };
        console.warn("[parseProposedPosts] No valid placements after conversion");
        return null;
    }

    // Log the final result
    console.log(`[parseProposedPosts] Processed ${posts.length} placements from ${placements.length} raw items`);

    return posts;
}

/**
 * Convert ACTION placements to ProposedPost[]
 * V4: Simplified schema - only photoId, preferredDate, guidanceText
 * Enforces: each photoId once, each date once
 */
function convertActionPlacements(placements: ActionPlacement[], monthKey?: string): ProposedPost[] | null {
    const posts: ProposedPost[] = [];
    let skippedCount = 0;

    for (const placement of placements) {
        // photoId is required
        const photoId = placement.photoId;
        if (!photoId) {
            console.warn(`[parseProposedPosts] Skipping placement: missing photoId`);
            skippedCount++;
            continue;
        }

        // preferredDate is required in V4
        const date = placement.preferredDate;
        if (!date || !date.match(/^\d{4}-\d{2}-\d{2}$/)) {
            console.warn(`[parseProposedPosts] Skipping placement: invalid date "${date}"`);
            skippedCount++;
            continue;
        }

        // guidanceText is required in V4
        const guidanceText = placement.guidanceText || "";
        if (!guidanceText) {
            console.warn(`[parseProposedPosts] Warning: empty guidanceText for ${date}`);
        }

        // V4: No platform - system creates one base post per date
        const post: ProposedPost = {
            id: crypto.randomUUID(),
            date,
            // platform: undefined - V4 doesn't use platforms at planning stage
            guidanceText: guidanceText,
            description: guidanceText, // For backwards compat with preview UI
            photoVaultItemId: photoId,
            starterText: guidanceText, // For backwards compat
            // preferredTime: undefined - V4 doesn't set times at planning stage
            // pinned: undefined - V4 doesn't use pinned field
        };

        posts.push(post);
    }

    if (skippedCount > 0) {
        console.warn(`[parseProposedPosts] Skipped ${skippedCount} invalid placements, converted ${posts.length}`);
    }

    if (posts.length === 0) {
        return null;
    }

    // Deduplicate by photoId - each photo can only be used once
    const { unique: uniqueByPhoto, duplicates: photoDuplicates } = dedupeByPhotoId(posts);

    if (photoDuplicates.length > 0) {
        lastParseWarning = {
            type: "duplicate_photos",
            message: `Planner tried to reuse ${photoDuplicates.length} photo(s). Duplicates were removed.`,
            duplicateCount: photoDuplicates.length,
            duplicatePhotoIds: photoDuplicates.map(d => d.photoId),
        };
        console.warn(`[parseProposedPosts] Removed ${photoDuplicates.length} duplicate photo placements`);
    }

    // V4: Also deduplicate by date - each date can only have one post
    const { unique: finalUnique, duplicates: dateDuplicates } = dedupeByDate(uniqueByPhoto);

    if (dateDuplicates.length > 0) {
        const existingWarning = lastParseWarning;
        lastParseWarning = {
            type: "duplicate_photos", // Reuse type for simplicity
            message: existingWarning
                ? `${existingWarning.message} Also, ${dateDuplicates.length} duplicate date(s) were removed.`
                : `Planner tried to place ${dateDuplicates.length} post(s) on dates already used. Duplicates were removed.`,
            duplicateCount: (existingWarning?.duplicateCount || 0) + dateDuplicates.length,
            duplicatePhotoIds: [...(existingWarning?.duplicatePhotoIds || []), ...dateDuplicates.map(d => d.photoId)],
        };
        console.warn(`[parseProposedPosts] Removed ${dateDuplicates.length} duplicate date placements`);
    }

    return finalUnique.length > 0 ? finalUnique : null;
}

/**
 * Try to parse a JSON string and extract proposed posts (legacy format)
 */
function parseProposedPostsFromJson(jsonStr: string): ProposedPost[] | null {
    try {
        const parsed = JSON.parse(jsonStr);

        // Handle array format
        if (Array.isArray(parsed)) {
            return validateProposedPosts(parsed);
        }

        // Handle object with proposedPosts field
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.proposedPosts)) {
            return validateProposedPosts(parsed.proposedPosts);
        }

        // Handle object with posts field
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.posts)) {
            return validateProposedPosts(parsed.posts);
        }

        return null;
    } catch {
        return null;
    }
}

/**
 * Validate and normalize an array of potential proposed posts (legacy)
 * V4: Platform is now optional
 */
function validateProposedPosts(posts: unknown[]): ProposedPost[] | null {
    const validPosts: ProposedPost[] = [];

    for (const post of posts) {
        if (!post || typeof post !== "object") continue;

        const p = post as Record<string, unknown>;

        // Required fields: date is required
        if (typeof p.date !== "string" || !p.date.match(/^\d{4}-\d{2}-\d{2}$/)) continue;

        // V4: Platform is optional (normalize if provided)
        const normalizedPlatform = p.platform ? normalizePlatform(p.platform as string) : undefined;

        // Create validated post
        const validPost: ProposedPost = {
            id: typeof p.id === "string" ? p.id : crypto.randomUUID(),
            date: p.date,
            platform: normalizedPlatform || undefined,
            guidanceText: typeof p.guidanceText === "string" ? p.guidanceText : undefined,
            description: typeof p.description === "string" ? p.description : "",
            photoVaultItemId: typeof p.photoVaultItemId === "string" ? p.photoVaultItemId : undefined,
            photoUrl: typeof p.photoUrl === "string" ? p.photoUrl : undefined,
            starterText: typeof p.starterText === "string" ? p.starterText : undefined,
            // V4: No preferredTime
        };

        validPosts.push(validPost);
    }

    return validPosts.length > 0 ? validPosts : null;
}

/**
 * Extract a PlanningAction from message content
 */
export function extractPlanningAction(content: string): PlanningAction | null {
    const jsonBlocks = extractJsonBlocks(content);

    for (const block of jsonBlocks) {
        try {
            const parsed = JSON.parse(block);
            if (parsed && parsed.type === "PROPOSE_SCHEDULE") {
                return parsed as PlanningAction;
            }
        } catch {
            // Continue to next block
        }
    }

    return null;
}

/**
 * Extract proposed posts from a chat message content
 *
 * @param content - The message content to parse
 * @returns Array of proposed posts, or null if none found
 */
export function extractProposedPosts(content: string): ProposedPost[] | null {
    // Clear any previous parse error and warning
    lastParseError = null;
    lastParseWarning = null;

    const jsonBlocks = extractJsonBlocks(content);

    if (jsonBlocks.length === 0) {
        // No JSON blocks found - this is normal for non-action messages
        return null;
    }

    for (const block of jsonBlocks) {
        // Try new ACTION format first
        const actionPosts = parseActionResponse(block);
        if (actionPosts) {
            // Successfully parsed - clear any error
            lastParseError = null;
            return actionPosts;
        }

        // Fall back to legacy format
        const legacyPosts = parseProposedPostsFromJson(block);
        if (legacyPosts) {
            lastParseError = null;
            return legacyPosts;
        }
    }

    // We found JSON blocks but couldn't parse any valid posts
    // Check if any block looks like it was supposed to be a PROPOSE_SCHEDULE
    for (const block of jsonBlocks) {
        try {
            const parsed = JSON.parse(block);
            if (parsed && parsed.type === "PROPOSE_SCHEDULE") {
                // This was supposed to be a schedule action but failed
                if (!lastParseError) {
                    lastParseError = {
                        type: "empty_placements",
                        message: "PROPOSE_SCHEDULE found but no valid placements could be extracted",
                        raw: block.substring(0, 200),
                    };
                }
            }
        } catch {
            // Invalid JSON - already logged
        }
    }

    return null;
}

/**
 * Check if a message contains proposed posts
 */
export function hasProposedPosts(content: string): boolean {
    return extractProposedPosts(content) !== null;
}

/**
 * Get the message content without the JSON blocks (for display)
 */
export function getMessageWithoutJsonBlocks(content: string): string {
    return content.replace(/```(?:json)?\s*[\s\S]*?```/gi, "").trim();
}

/**
 * Get the summary from a PROPOSE_SCHEDULE action, if present
 */
export function getActionSummary(content: string): string | null {
    const action = extractPlanningAction(content);
    return action?.summary || null;
}
