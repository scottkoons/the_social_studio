import { Timestamp } from "firebase/firestore";

// Lifecycle status for post workflow tracking
export type LifecycleStatus = "draft" | "exported" | "uploaded" | "posted" | "canceled";

// Export batch record for tracking exports
export interface ExportBatch {
    id?: string; // Firestore doc ID
    createdAt: Timestamp;
    createdBy: string; // uid
    platforms: ("instagram" | "facebook")[];
    dateRange: { start: string; end: string };
    postIds: string[];
    counts: { exported: number; skippedNoImage: number; skippedNoCaption: number };
    filenames: string[];
    mode: "buffer_csv";
}

export interface PostDayAI {
    ig: {
        caption: string;
        hashtags: string[];
    };
    fb: {
        caption: string;
        hashtags: string[];
    };
    meta: {
        model: string;
        generatedAt: Timestamp;
        promptVersion: string;
        confidence: number;
        needsInfo?: boolean;
        errorMessage?: string;
        usedVision?: boolean;
        // Data fusion provenance
        usedChunkIds?: string[];
        usedChunkScores?: number[];
        matchConfidence?: "high" | "medium" | "low" | "none";
        fusionVersion?: string;
    };
}

export type PostPlatform = "facebook" | "instagram";

export interface PostDay {
    docId?: string; // Firestore document ID (new format: YYYY-MM-DD-platform, legacy: YYYY-MM-DD)
    date: string | null; // YYYY-MM-DD, or null for unscheduled posts in staging tray
    monthKey?: string; // YYYY-MM - used for querying posts by month (includes unscheduled)
    platform?: PostPlatform; // facebook or instagram (legacy posts may not have this)
    generationMode?: GenerationMode; // How AI generates content: image (analyze image only), hybrid (image + guidance), text (guidance only)
    starterText?: string; // Used as guidance text for hybrid/text modes
    imageAssetId?: string;
    imageUrl?: string; // Direct download URL (set by importImageFromUrl)
    photoVaultItemId?: string; // ID of the Photo Vault item used for this post
    postingTime?: string; // "HH:MM" 24-hour, Denver local time (legacy, single time)
    postingTimeSource?: "auto" | "manual"; // How the posting time was set (legacy)
    postingTimeIg?: string; // Instagram posting time "HH:MM" 24-hour, Denver local time
    postingTimeFb?: string; // Facebook posting time "HH:MM" 24-hour, Denver local time
    postingTimeIgSource?: "auto" | "manual"; // How the IG posting time was set
    postingTimeFbSource?: "auto" | "manual"; // How the FB posting time was set
    status: "input" | "generated" | "edited" | "sent" | "error" | "unscheduled";
    ai?: PostDayAI;
    buffer?: {
        pushedAt?: Timestamp;
    };
    // Lifecycle tracking fields
    lifecycleStatus?: LifecycleStatus;
    lastExportedAt?: Timestamp;
    lastExportBatchId?: string;
    lastExportFilename?: string;
    lastUploadedAt?: Timestamp;
    editedAfterUpload?: boolean;
    notes?: string;
    // Timestamps
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

// Helper to get the document ID for a post
export function getPostDocId(post: PostDay): string {
    // Use docId if available (set when loading from Firestore)
    if (post.docId) return post.docId;
    // For unscheduled posts without docId, this shouldn't happen but handle gracefully
    if (!post.date) return `unscheduled-${Date.now()}`;
    // For new posts with platform, use date-platform format
    if (post.platform) return `${post.date}-${post.platform}`;
    // Legacy fallback: just the date
    return post.date;
}

export type HashtagStyle = "light" | "medium" | "heavy";
export type EmojiStyle = "low" | "medium" | "high";
export type GenerationMode = "image" | "hybrid" | "text";

// Default avoid words with synonym mappings for post-processing enforcement
export const AVOID_WORDS_SYNONYMS: Record<string, string[]> = {
    indulge: ["enjoy", "dig into", "try", "savor", "stop in for"],
    // Add more mappings as needed
};

export interface WorkspaceAISettings {
    brandVoice: string;
    hashtagStyle: HashtagStyle;
    emojiStyle: EmojiStyle;
}

// ============================================
// Planning Page Types
// ============================================

export type PlanningPhase = "discovery" | "strategy" | "planning" | "ready";
export type MonthlyPlanStatus = "draft" | "in_progress" | "ready";

export interface ChatMessageMetadata {
    contextSummary?: string;
    suggestedAction?: string;
    actionConfirmed?: boolean;
}

export interface ChatMessage {
    id: string;
    role: "user" | "assistant";
    content: string;
    timestamp: Timestamp;
    metadata?: ChatMessageMetadata;
}

export interface AIContext {
    currentPhase: PlanningPhase;
    lastSummary: string;
    confirmedStrategies: string[];
    pendingQuestions: string[];
    updatedAt?: Timestamp;
}

export interface MonthlyPlan {
    monthId: string; // "YYYY-MM"
    direction: string;
    directionUpdatedAt?: Timestamp;
    chatHistory: ChatMessage[];
    aiContext: AIContext;
    status: MonthlyPlanStatus;
    createdAt: Timestamp;
    updatedAt: Timestamp;
    createdBy: string;
}

export type PhotoAnalysisStatus = "pending" | "complete" | "error" | null;

// ============================================
// Smart Asset Matching Types
// ============================================

export type TopicType = "event" | "promo" | "product" | "holiday" | "evergreen";

export interface TopicDateRange {
    start: string;    // YYYY-MM-DD
    end?: string;     // YYYY-MM-DD (optional for multi-day)
}

export interface TopicConstraints {
    bannedTerms?: string[];      // ["Super Bowl", "March Madness"]
    requiredPhrase?: string[];   // ["Big Game"]
}

export interface TopicSourceRef {
    type: "direction" | "attachment" | "photo";
    id?: string;                 // attachmentId or photoId
    excerpt?: string;            // Brief excerpt that sourced this
}

export interface Topic {
    id: string;
    monthId: string;
    title: string;               // "Valentine's Day Dinner"
    type: TopicType;
    date?: TopicDateRange;       // null for evergreen
    keywords: string[];          // ["valentines", "romantic", "dinner"]
    synonyms?: string[];         // ["love", "couples", "date night"]
    constraints?: TopicConstraints;
    priority: 1 | 2 | 3 | 4 | 5; // 1=highest (dated events)
    sourceRefs: TopicSourceRef[];
    confidence: number;          // 0-1
    createdAt: Timestamp;
    updatedAt: Timestamp;
    extractionVersion: string;
}

export interface TopicMatch {
    topicId: string;
    topicTitle: string;          // Denormalized for display
    score: number;               // 0-1
    reasons: string[];           // Human-readable match explanations
}

export interface SuggestedUse {
    captionAngle?: string;       // "Reserve your Valentine's table"
    postingWindow?: "teaser" | "buildup" | "final-push" | "day-of" | "evergreen";
    windowDates?: { start: string; end: string };
    platformNotes?: {
        instagram?: string;
        facebook?: string;
        gbp?: string;
    };
    complianceNotes?: string[];  // ["Use 'Big Game' not 'Super Bowl'"]
}

export interface TopicMatchingResult {
    bestTopicId?: string;
    bestTopicTitle?: string;
    confidence: number;          // 0-1
    topMatches: TopicMatch[];    // Top 3
    needsClarification: boolean;
    clarificationQuestion?: string;
    suggestedUse?: SuggestedUse;
    matchedAt?: Timestamp;
    matchingVersion?: string;
}

// ============================================
// Menu Catalog Types
// ============================================

export interface MenuItemAvailability {
    startDate?: string;          // YYYY-MM-DD
    endDate?: string;            // YYYY-MM-DD
    daysOfWeek?: number[];       // 0=Sunday, 6=Saturday
}

export interface MenuItem {
    id: string;
    name: string;                // "Fire Seared Ribeye"
    description: string;         // "10oz ribeye with char-grilled shrimp..."
    beerPairing?: string | null; // "Pair with 7258 Blonde Ale"
    tags: string[];              // Auto-derived: ["ribeye", "steak", "shrimp", "grilled"]
    allergensOrKeywords?: string[];
    availability?: MenuItemAvailability;
    order: number;               // Display order
}

export interface MenuCatalog {
    id: string;
    monthId: string;
    attachmentId: string;        // Source attachment
    title?: string;              // "February Specials" if detected
    items: MenuItem[];
    extractedAt: Timestamp;
    extractionVersion: string;
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

export interface MenuItemMatch {
    menuItemId: string;
    menuItemName: string;        // Denormalized for display
    menuCatalogId: string;
    score: number;               // 0-1
    reasons: string[];           // ["vision detected ribeye + shrimp", "note contains 'steak'"]
}

export interface MenuItemLinkingResult {
    matchedMenuItemId?: string;
    matchedMenuItemName?: string;
    matchedMenuCatalogId?: string;
    confidence: number;          // 0-1
    topMatches: MenuItemMatch[]; // Top 3
    needsClarification: boolean;
    clarificationQuestion?: string;  // "Is this photo for Fire Seared Ribeye or Blackened Trout?"
    linkedAt?: Timestamp;
    linkingVersion?: string;
}

export interface PhotoVaultItemAIInference {
    // Vision analysis
    visionSummary?: string;        // 1-2 sentence description of what's in the image
    visionTags?: string[];         // Short tags like ["burger", "beer", "menu", "valentines"]
    // OCR - raw and cleaned
    ocrTextRaw?: string;           // Raw extracted text (before price removal)
    ocrTextClean?: string;         // Extracted text with prices removed
    ocrHasText?: boolean;          // Whether text was detected
    // OCR override (user-edited)
    ocrTextOverride?: string | null;      // User-edited text
    ocrOverrideEnabled?: boolean;         // Whether to use override (default false)
    ocrUpdatedAt?: Timestamp | null;      // When override was last updated
    ocrUpdatedBy?: string | null;         // UID of user who made override
    // Metadata
    analysisStatus?: PhotoAnalysisStatus;
    analysisError?: string;
    analyzedAt?: Timestamp;
    analysisVersion?: string;      // Version of analysis (for re-analysis on updates)
    // Topic Matching
    topicMatching?: TopicMatchingResult;
    // Menu Item Linking
    menuItemLinking?: MenuItemLinkingResult;
    // Legacy fields (keep for backwards compatibility)
    description?: string;
    extractedText?: string[];
    inferredAt?: Timestamp;
}

/**
 * Get the effective OCR text to use (override if enabled, otherwise cleaned)
 * Note: If override is enabled with empty string, returns null (user deleted the text)
 */
export function getOcrEffectiveText(inference: PhotoVaultItemAIInference | undefined): string | null {
    if (!inference) return null;
    // If override is enabled, use it (even if empty - means user deleted the text)
    if (inference.ocrOverrideEnabled) {
        // Empty string override means "no text" (user deleted it)
        if (!inference.ocrTextOverride || inference.ocrTextOverride === "") {
            return null;
        }
        return inference.ocrTextOverride;
    }
    return inference.ocrTextClean || null;
}

/**
 * Check if OCR text was explicitly deleted by user
 */
export function isOcrTextDeleted(inference: PhotoVaultItemAIInference | undefined): boolean {
    if (!inference) return false;
    return inference.ocrOverrideEnabled === true &&
           (inference.ocrTextOverride === "" || inference.ocrTextOverride === null);
}

/**
 * Get the source of effective OCR text ("override" or "auto")
 */
export function getOcrSource(inference: PhotoVaultItemAIInference | undefined): "override" | "auto" | null {
    if (!inference) return null;
    if (inference.ocrOverrideEnabled && inference.ocrTextOverride?.trim()) {
        return "override";
    }
    if (inference.ocrTextClean) {
        return "auto";
    }
    return null;
}

export interface PhotoVaultItem {
    id: string;
    assetId: string;
    storagePath: string;
    downloadUrl: string;
    note: string;
    order: number;
    size?: number; // File size in bytes (after compression)
    aiInference?: PhotoVaultItemAIInference;
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

export type AttachmentType = "screenshot" | "menu" | "document";

export type OcrStatus = "pending" | "complete" | "no-text" | "error" | null;

export interface PlanningAttachment {
    id: string;
    type: AttachmentType;
    assetId: string;
    storagePath: string;
    downloadUrl: string;
    fileName?: string;
    contentType?: string;
    // OCR - raw and cleaned
    extractedTextRaw?: string;   // Raw extracted text (before price removal)
    extractedText?: string;      // Cleaned text with prices removed (legacy field name)
    ocrStatus?: OcrStatus;
    // OCR override (user-edited)
    ocrTextOverride?: string | null;      // User-edited text
    ocrOverrideEnabled?: boolean;         // Whether to use override (default false)
    ocrUpdatedAt?: Timestamp | null;      // When override was last updated
    ocrUpdatedBy?: string | null;         // UID of user who made override
    note: string;
    // Menu detection
    isMenu?: boolean;            // True if detected as a menu/specials list
    menuCatalogId?: string;      // Reference to extracted menu catalog
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

/**
 * Get the effective OCR text for an attachment (override if enabled, otherwise extractedText)
 */
export function getAttachmentOcrEffectiveText(attachment: PlanningAttachment | undefined): string | null {
    if (!attachment) return null;
    if (attachment.ocrOverrideEnabled && attachment.ocrTextOverride?.trim()) {
        return attachment.ocrTextOverride;
    }
    return attachment.extractedText || null;
}

/**
 * Get the source of effective OCR text for attachment ("override" or "auto")
 */
export function getAttachmentOcrSource(attachment: PlanningAttachment | undefined): "override" | "auto" | null {
    if (!attachment) return null;
    if (attachment.ocrOverrideEnabled && attachment.ocrTextOverride?.trim()) {
        return "override";
    }
    if (attachment.extractedText) {
        return "auto";
    }
    return null;
}

// ============================================
// Data Fusion Types (Attachment Chunking & Matching)
// ============================================

export type ChunkType = "menu_item" | "event" | "promo" | "beer_pairing" | "other";

export interface AttachmentChunk {
    id: string;
    attachmentId: string;
    chunkIndex: number;            // Order within attachment
    chunkType: ChunkType;
    chunkText: string;             // Text content (prices stripped)
    chunkTextRaw?: string;         // Original text with prices (for reference)
    keywords: string[];            // Extracted keywords for matching
    itemName?: string;             // For menu_item: the item name
    beerPairing?: string;          // For menu_item: "Pair with X" if present
    createdAt: Timestamp;
    updatedAt: Timestamp;
    chunkingVersion: string;
}

export interface ChunkMatch {
    chunkId: string;
    attachmentId: string;
    chunkType: ChunkType;
    chunkText: string;             // Text without prices
    itemName?: string;
    beerPairing?: string;
    score: number;                 // 0-1
    matchReasons: string[];        // Human-readable match explanations
}

export type MatchConfidence = "high" | "medium" | "low" | "none";

export interface DataFusionResult {
    photoId: string;
    matchedChunks: ChunkMatch[];   // Top 3 matched chunks
    bestMatch?: ChunkMatch;        // Top match if confidence >= medium
    confidence: MatchConfidence;
    needsClarification: boolean;
    clarificationQuestion?: string;
    matchedAt: Timestamp;
    fusionVersion: string;
}

// Extended PostDayAI to include data fusion provenance
export interface PostGenerationProvenance {
    usedChunkIds: string[];
    usedChunkScores: number[];
    matchConfidence: MatchConfidence;
    photoVisionSummary?: string;
    photoOcrText?: string;
    photoNote?: string;
    monthlyDirection?: string;
    fusionVersion: string;
}

// Proposed post for plan preview (V3: guidance-only model)
export interface ProposedPost {
    id: string;
    date: string; // YYYY-MM-DD
    platform?: PostPlatform; // Optional in V3 - system creates both IG + FB
    guidanceText?: string; // V3: Single guidance text for caption generation
    description?: string; // Legacy: Used for display/backwards compat
    photoVaultItemId?: string;
    photoUrl?: string;
    starterText?: string; // Legacy: Merged into guidanceText in V3
    preferredTime?: string; // HH:mm format (optional in V3)
    pinned?: boolean; // Mandatory date - must land on this exact date or go to unscheduled
}

// ============================================
// Plan Placement Types
// ============================================

export interface ProposedPlacement {
    id: string;
    photoVaultItemId?: string;
    platform?: PostPlatform;         // Optional in V3 - undefined = create both IG + FB
    preferredDate: string;           // YYYY-MM-DD
    preferredTime?: string;          // HH:mm
    guidanceText?: string;           // V3: Single guidance text for caption generation
    starterText?: string;            // Legacy: falls back to guidanceText
    description?: string;            // Legacy: falls back to guidanceText
    anchor?: boolean;                // Legacy: alias for pinned
    pinned?: boolean;                // Mandatory date - must land on this exact date or go to unscheduled
    priority?: number;               // Lower = higher priority (pinned items get priority 0)
}

export interface PlacementResult {
    placement: ProposedPlacement;
    status: "placed" | "moved" | "unscheduled";
    finalDate?: string;              // YYYY-MM-DD where it was placed
    finalTime?: string;              // HH:mm
    originalDate: string;            // Original preferred date
    reason?: string;                 // Why it was moved or unscheduled
}

export interface PlacementSummary {
    planRunId: string;
    monthId: string;
    placedCount: number;
    movedCount: number;              // Placed but on different date than preferred
    unscheduledCount: number;
    conflictCount: number;           // Total conflicts encountered
    results: PlacementResult[];
    unscheduledItems: ProposedPlacement[];
    createdAt: Timestamp;
}

// Extended PostDay fields for planner-created posts
export interface PlannerPostMetadata {
    source: "planner";
    planRunId: string;
    originalPreferredDate?: string;  // If moved from original date
}

export interface Asset {
    id: string;
    storagePath: string;
    fileName: string;
    contentType: string;
    size: number;
    workspaceId: string;
    createdAt: Timestamp;
}

export type MemberRole = "owner" | "admin" | "editor" | "viewer";

export interface Workspace {
    id: string;
    name: string;
    ownerUid: string;
    createdAt: Timestamp;
}

export interface WorkspaceMember {
    uid: string;
    role: MemberRole;
    createdAt: Timestamp;
}

export interface UserProfile {
    email: string;
    displayName?: string;
    defaultWorkspaceId?: string;
    createdAt: Timestamp;
    updatedAt: Timestamp;
}

// Business Profile for AI context
export type BusinessIndustry = "restaurant" | "retail";

export interface BusinessProfile {
    businessName: string;
    industry: BusinessIndustry;
    brandVoice?: string; // Brand voice/tone description
    businessContext?: string; // Optional freeform context (1500-2000 char limit)
    bannedPhrases?: string[]; // Words/phrases AI should avoid
    updatedAt?: Timestamp;
    updatedBy?: string; // uid
}

/**
 * Helper to generate a compact AI context string from a business profile.
 * This can be injected into AI prompts for more accurate generation.
 */
export function getBusinessContextForAI(profile: BusinessProfile | null | undefined): string {
    if (!profile) return "";

    const parts: string[] = [];

    if (profile.businessName) {
        parts.push(`Business: ${profile.businessName}`);
    }

    if (profile.industry) {
        const industryLabel = profile.industry === "restaurant" ? "Restaurant" : "Retail";
        parts.push(`Industry: ${industryLabel}`);
    }

    if (profile.brandVoice?.trim()) {
        parts.push(`Brand Voice: ${profile.brandVoice.trim()}`);
    }

    if (profile.businessContext?.trim()) {
        parts.push(`Context: ${profile.businessContext.trim()}`);
    }

    if (profile.bannedPhrases && profile.bannedPhrases.length > 0) {
        parts.push(`Do NOT use these words/phrases: ${profile.bannedPhrases.join(", ")}`);
    }

    return parts.join("\n");
}
