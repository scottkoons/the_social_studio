/**
 * Placement Algorithm for Planning → Calendar
 *
 * Handles conflict resolution when placing proposed posts into the calendar:
 * - Never overwrites existing posts
 * - Auto-moves conflicting posts to next available date
 * - Marks posts as unscheduled if no slots available
 */

import { ProposedPlacement, PlacementResult, PostPlatform } from "./types";

interface PlacementOptions {
    monthId: string;                    // YYYY-MM format
    allowedDateRange?: {
        start: string;                  // YYYY-MM-DD (defaults to month start)
        end: string;                    // YYYY-MM-DD (defaults to month end)
    };
    defaultTimes?: {
        instagram: string;              // HH:mm
        facebook: string;               // HH:mm
    };
}

interface OccupiedSlot {
    date: string;
    platform: PostPlatform;
}

/**
 * Build a set key for occupied slot lookup
 */
function slotKey(date: string, platform: PostPlatform): string {
    return `${date}|${platform}`;
}

/**
 * Get all dates in a month (or range)
 */
function getDatesInRange(startDate: string, endDate: string): string[] {
    const dates: string[] = [];
    const current = new Date(startDate + "T00:00:00");
    const end = new Date(endDate + "T00:00:00");

    while (current <= end) {
        dates.push(current.toISOString().split("T")[0]);
        current.setDate(current.getDate() + 1);
    }

    return dates;
}

/**
 * Get the start and end dates for a month
 */
function getMonthDateRange(monthId: string): { start: string; end: string } {
    const [year, month] = monthId.split("-").map(Number);
    const start = `${year}-${String(month).padStart(2, "0")}-01`;

    // Get last day of month
    const lastDay = new Date(year, month, 0).getDate();
    const end = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;

    return { start, end };
}

/**
 * Find the next available date for a platform, starting from a given date
 */
export function findNextAvailableDate(params: {
    platform: PostPlatform;
    startDate: string;
    allowedDates: string[];
    occupiedSet: Set<string>;
}): string | null {
    const { platform, startDate, allowedDates, occupiedSet } = params;

    // Filter to dates >= startDate
    const candidateDates = allowedDates.filter(d => d >= startDate);

    for (const date of candidateDates) {
        const key = slotKey(date, platform);
        if (!occupiedSet.has(key)) {
            return date;
        }
    }

    return null; // No available slot found
}

/**
 * Find the previous available date (search backwards)
 */
export function findPreviousAvailableDate(params: {
    platform: PostPlatform;
    startDate: string;
    allowedDates: string[];
    occupiedSet: Set<string>;
}): string | null {
    const { platform, startDate, allowedDates, occupiedSet } = params;

    // Filter to dates <= startDate and reverse
    const candidateDates = allowedDates.filter(d => d <= startDate).reverse();

    for (const date of candidateDates) {
        const key = slotKey(date, platform);
        if (!occupiedSet.has(key)) {
            return date;
        }
    }

    return null;
}

/**
 * Main placement algorithm
 *
 * @param placements - Array of proposed placements
 * @param existingPosts - Array of already-occupied slots
 * @param options - Placement options
 * @returns Array of placement results
 */
export function runPlacementAlgorithm(
    placements: ProposedPlacement[],
    existingPosts: OccupiedSlot[],
    options: PlacementOptions
): PlacementResult[] {
    const results: PlacementResult[] = [];

    // Build date range
    const monthRange = getMonthDateRange(options.monthId);
    const dateRange = options.allowedDateRange || monthRange;
    const allowedDates = getDatesInRange(dateRange.start, dateRange.end);

    // Build occupied set from existing posts
    const occupiedSet = new Set<string>();
    for (const post of existingPosts) {
        occupiedSet.add(slotKey(post.date, post.platform));
    }

    // Default times
    const defaultTimes = options.defaultTimes || {
        instagram: "11:00",
        facebook: "10:00",
    };

    // Sort placements: anchored items first, then by priority, then by preferred date
    const sortedPlacements = [...placements].sort((a, b) => {
        // Anchored items first
        if (a.anchor && !b.anchor) return -1;
        if (!a.anchor && b.anchor) return 1;

        // Then by priority (lower = higher priority)
        const priorityA = a.priority ?? 100;
        const priorityB = b.priority ?? 100;
        if (priorityA !== priorityB) return priorityA - priorityB;

        // Then by date (earlier first)
        return a.preferredDate.localeCompare(b.preferredDate);
    });

    // Process each placement
    // V3: If no platform specified, we process for both platforms
    for (const placement of sortedPlacements) {
        // V3: Determine which platforms to process
        const platforms: PostPlatform[] = placement.platform
            ? [placement.platform]
            : ["instagram", "facebook"];

        // For V3 (no platform), we just need to check if ANY slot is available
        // The actual post creation for both platforms happens in the Cloud Function
        const firstPlatform = platforms[0];
        const preferredKey = slotKey(placement.preferredDate, firstPlatform);
        const defaultTime = defaultTimes[firstPlatform] || "10:00";
        const time = placement.preferredTime || defaultTime;

        // Check if preferred slot is available
        if (!occupiedSet.has(preferredKey)) {
            // Place at preferred date
            occupiedSet.add(preferredKey);
            // Also mark second platform if V3
            if (platforms.length > 1) {
                occupiedSet.add(slotKey(placement.preferredDate, platforms[1]));
            }
            results.push({
                placement,
                status: "placed",
                finalDate: placement.preferredDate,
                finalTime: time,
                originalDate: placement.preferredDate,
            });
            continue;
        }

        // Slot is occupied - check if anchored
        if (placement.anchor) {
            // Anchored items cannot be moved
            results.push({
                placement,
                status: "unscheduled",
                originalDate: placement.preferredDate,
                reason: `Date ${placement.preferredDate} is already occupied`,
            });
            continue;
        }

        // Try to find next available date (search forward first)
        let newDate = findNextAvailableDate({
            platform: firstPlatform,
            startDate: placement.preferredDate,
            allowedDates,
            occupiedSet,
        });

        // If no forward date, try searching backward
        if (!newDate) {
            newDate = findPreviousAvailableDate({
                platform: firstPlatform,
                startDate: placement.preferredDate,
                allowedDates,
                occupiedSet,
            });
        }

        if (newDate) {
            // Place at moved date
            occupiedSet.add(slotKey(newDate, firstPlatform));
            if (platforms.length > 1) {
                occupiedSet.add(slotKey(newDate, platforms[1]));
            }
            results.push({
                placement,
                status: "moved",
                finalDate: newDate,
                finalTime: time,
                originalDate: placement.preferredDate,
                reason: `Moved from ${placement.preferredDate} (occupied) to ${newDate}`,
            });
        } else {
            // No available slot - mark as unscheduled
            results.push({
                placement,
                status: "unscheduled",
                originalDate: placement.preferredDate,
                reason: `No available slots in ${options.monthId}`,
            });
        }
    }

    return results;
}

/**
 * Convert ProposedPost array to ProposedPlacement array
 * V3: platform is optional (undefined = create both IG + FB)
 */
export function proposedPostsToPlacements(
    posts: Array<{
        id: string;
        date: string;
        platform?: PostPlatform;
        guidanceText?: string;
        description?: string;
        photoVaultItemId?: string;
        starterText?: string;
    }>
): ProposedPlacement[] {
    return posts.map((post, index) => ({
        id: post.id,
        photoVaultItemId: post.photoVaultItemId,
        platform: post.platform, // Optional in V3
        preferredDate: post.date,
        guidanceText: post.guidanceText || post.starterText || post.description,
        starterText: post.starterText || post.guidanceText || post.description,
        description: post.description || post.guidanceText,
        anchor: false,
        priority: index + 1,
    }));
}

/**
 * Generate summary from placement results
 */
export function generatePlacementSummary(
    results: PlacementResult[],
    planRunId: string,
    monthId: string
): {
    planRunId: string;
    monthId: string;
    placedCount: number;
    movedCount: number;
    unscheduledCount: number;
    conflictCount: number;
    results: PlacementResult[];
    unscheduledItems: ProposedPlacement[];
} {
    const placed = results.filter(r => r.status === "placed");
    const moved = results.filter(r => r.status === "moved");
    const unscheduled = results.filter(r => r.status === "unscheduled");

    return {
        planRunId,
        monthId,
        placedCount: placed.length,
        movedCount: moved.length,
        unscheduledCount: unscheduled.length,
        conflictCount: moved.length + unscheduled.length,
        results,
        unscheduledItems: unscheduled.map(r => r.placement),
    };
}
