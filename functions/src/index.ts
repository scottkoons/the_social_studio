import { onCall, HttpsError } from "firebase-functions/v2/https";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { createHash, randomUUID } from "crypto";
import OpenAI from "openai";
import sharp from "sharp";

initializeApp();

const db = getFirestore();
const storage = getStorage();

const MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_DIMENSION = 1920; // Max width or height for optimization
const WEBP_QUALITY = 85; // WebP quality (0-100)

const ALLOWED_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];

// ============================================================================
// OpenAI Helper with Retry Logic
// ============================================================================

interface OpenAICallOptions {
  functionName: string;
  model: string;
  hasImages?: boolean;
  maxTokens?: number;
}

interface OpenAIRetryResult<T> {
  success: boolean;
  data?: T;
  error?: string;
  errorCode?: "OPENAI_UNAVAILABLE" | "OPENAI_RATE_LIMITED" | "OPENAI_ERROR";
  requestId?: string;
  attempts: number;
  durationMs: number;
}

/**
 * Checks if AI calls should be disabled (for build/test/emulator)
 */
function isAiDisabled(): boolean {
  return (
    process.env.DISABLE_AI === "1" ||
    process.env.FUNCTIONS_EMULATOR === "true" ||
    process.env.NODE_ENV === "test"
  );
}

/**
 * Sleep helper for retry backoff
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Calculate backoff delay with jitter
 */
function getBackoffDelay(attempt: number, baseDelay: number): number {
  const exponentialDelay = baseDelay * Math.pow(2, attempt);
  const jitter = Math.random() * 250; // 0-250ms jitter
  return exponentialDelay + jitter;
}

/**
 * Wrapper for OpenAI API calls with retry logic, logging, and error handling
 */
async function callOpenAIWithRetry<T>(
  openai: OpenAI,
  apiCall: () => Promise<T>,
  options: OpenAICallOptions
): Promise<OpenAIRetryResult<T>> {
  const { functionName, model, hasImages = false, maxTokens } = options;
  const maxRetries = 3;
  const baseDelay = 500; // 500ms base delay
  const startTime = Date.now();

  let lastError: Error | null = null;
  let requestId: string | undefined;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      console.log(`[${functionName}] OpenAI call attempt ${attempt + 1}/${maxRetries}`, {
        model,
        hasImages,
        maxTokens,
        timestamp: new Date().toISOString(),
      });

      const result = await apiCall();
      const durationMs = Date.now() - startTime;

      console.log(`[${functionName}] OpenAI call succeeded`, {
        attempt: attempt + 1,
        durationMs,
        model,
      });

      return {
        success: true,
        data: result,
        attempts: attempt + 1,
        durationMs,
      };
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const durationMs = Date.now() - startTime;

      // Try to extract request_id from error
      if (error && typeof error === "object" && "request_id" in error) {
        requestId = (error as { request_id?: string }).request_id;
      }

      // Check error type for retry decision
      const errorMessage = lastError.message || "";
      const is500Error = errorMessage.includes("500") || errorMessage.includes("Internal server error");
      const is429Error = errorMessage.includes("429") || errorMessage.includes("rate limit");
      const isRetryable = is500Error || is429Error;

      console.error(`[${functionName}] OpenAI call failed`, {
        attempt: attempt + 1,
        error: errorMessage.substring(0, 200), // Truncate for safety
        requestId,
        durationMs,
        isRetryable,
        is500Error,
        is429Error,
      });

      if (isRetryable && attempt < maxRetries - 1) {
        const delay = getBackoffDelay(attempt, is429Error ? 1000 : baseDelay);
        console.log(`[${functionName}] Retrying in ${Math.round(delay)}ms...`);
        await sleep(delay);
        continue;
      }

      // Return structured error
      return {
        success: false,
        error: errorMessage,
        errorCode: is429Error ? "OPENAI_RATE_LIMITED" : is500Error ? "OPENAI_UNAVAILABLE" : "OPENAI_ERROR",
        requestId,
        attempts: attempt + 1,
        durationMs,
      };
    }
  }

  // Should not reach here, but just in case
  return {
    success: false,
    error: lastError?.message || "Unknown error",
    errorCode: "OPENAI_ERROR",
    requestId,
    attempts: maxRetries,
    durationMs: Date.now() - startTime,
  };
}

// ============================================================================
// Health Check Endpoint (no OpenAI calls)
// ============================================================================

export const planningChatHealth = onCall(
  {
    region: "us-central1",
    memory: "128MiB",
    timeoutSeconds: 10,
  },
  async (): Promise<{ ok: boolean; aiDisabled: boolean; timestamp: string }> => {
    return {
      ok: true,
      aiDisabled: isAiDisabled(),
      timestamp: new Date().toISOString(),
    };
  }
);

/**
 * Optimizes an image buffer: resizes if needed and converts to WebP
 */
async function optimizeImageBuffer(
  buffer: Buffer
): Promise<{ buffer: Buffer; width: number; height: number }> {
  // Get image metadata
  const metadata = await sharp(buffer).metadata();
  const { width = 0, height = 0 } = metadata;

  let pipeline = sharp(buffer);

  // Resize if either dimension exceeds max
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    pipeline = pipeline.resize(MAX_DIMENSION, MAX_DIMENSION, {
      fit: "inside",
      withoutEnlargement: true,
    });
  }

  // Convert to WebP
  const optimizedBuffer = await pipeline
    .webp({ quality: WEBP_QUALITY })
    .toBuffer();

  // Get final dimensions
  const finalMetadata = await sharp(optimizedBuffer).metadata();

  return {
    buffer: optimizedBuffer,
    width: finalMetadata.width || width,
    height: finalMetadata.height || height,
  };
}

// ============================================================================
// Import Image Function
// ============================================================================

interface ImportImageRequest {
  workspaceId: string;
  dateId: string;
  imageUrl: string;
}

interface ImportImageResponse {
  success: boolean;
  skipped?: boolean;
  assetId?: string;
  downloadUrl?: string;
  error?: string;
  reason?: string;
}

function getFirebaseDownloadUrl(
  bucketName: string,
  storagePath: string,
  downloadToken: string
): string {
  const encodedPath = encodeURIComponent(storagePath);
  return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodedPath}?alt=media&token=${downloadToken}`;
}

export const importImageFromUrl = onCall<ImportImageRequest>(
  {
    region: "us-central1",
    memory: "512MiB",
    timeoutSeconds: 60,
  },
  async (request): Promise<ImportImageResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, dateId, imageUrl } = request.data;

    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!dateId || typeof dateId !== "string") {
      throw new HttpsError("invalid-argument", "dateId is required");
    }
    if (!imageUrl || typeof imageUrl !== "string") {
      throw new HttpsError("invalid-argument", "imageUrl is required");
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(imageUrl);
      if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        throw new Error("Invalid protocol");
      }
    } catch {
      throw new HttpsError(
        "invalid-argument",
        `Invalid imageUrl format: "${imageUrl}". Must be a valid http/https URL.`
      );
    }

    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    const memberData = memberDoc.data();
    const role = memberData?.role;

    if (!role || !["owner", "admin", "editor"].includes(role)) {
      throw new HttpsError("permission-denied", "Insufficient permissions to import images");
    }

    // Fetch the image - return skip response instead of throwing for expected failures
    let response: Response;
    try {
      response = await fetch(imageUrl, {
        redirect: "follow",
        headers: {
          "User-Agent": "TheSocialStudio/1.0",
        },
      });
    } catch (error) {
      // Network error - skip this image
      return {
        success: false,
        skipped: true,
        reason: `Could not fetch URL: ${error instanceof Error ? error.message : "Network error"}`,
      };
    }

    if (!response.ok) {
      // HTTP error - skip this image
      return {
        success: false,
        skipped: true,
        reason: `Server returned HTTP ${response.status} ${response.statusText}`,
      };
    }

    // Validate content-type
    const contentType = response.headers.get("content-type")?.split(";")[0].trim();
    if (!contentType) {
      return {
        success: false,
        skipped: true,
        reason: "No content-type header. Cannot verify this is an image.",
      };
    }
    if (!ALLOWED_CONTENT_TYPES.includes(contentType)) {
      // Common case: URL returned HTML or other non-image content
      let reason = `Not an image (${contentType})`;
      if (contentType === "text/html") {
        reason = "URL returned an HTML page, not an image";
      } else if (contentType === "application/json") {
        reason = "URL returned JSON, not an image";
      }
      return {
        success: false,
        skipped: true,
        reason,
      };
    }

    const contentLength = response.headers.get("content-length");
    if (contentLength && parseInt(contentLength, 10) > MAX_SIZE_BYTES) {
      const sizeMB = (parseInt(contentLength, 10) / (1024 * 1024)).toFixed(2);
      return {
        success: false,
        skipped: true,
        reason: `Image too large: ${sizeMB}MB (max 10MB)`,
      };
    }

    let buffer: Buffer;
    try {
      const arrayBuffer = await response.arrayBuffer();
      buffer = Buffer.from(arrayBuffer);
    } catch (error) {
      return {
        success: false,
        skipped: true,
        reason: `Failed to download: ${error instanceof Error ? error.message : "Unknown error"}`,
      };
    }

    if (buffer.length === 0) {
      return {
        success: false,
        skipped: true,
        reason: "Downloaded file is empty (0 bytes)",
      };
    }

    if (buffer.length > MAX_SIZE_BYTES) {
      const sizeMB = (buffer.length / (1024 * 1024)).toFixed(2);
      return {
        success: false,
        skipped: true,
        reason: `Image too large: ${sizeMB}MB (max 10MB)`,
      };
    }

    // Optimize image: resize if needed and convert to WebP
    let optimizedBuffer: Buffer;
    let imageWidth: number;
    let imageHeight: number;

    try {
      const optimized = await optimizeImageBuffer(buffer);
      optimizedBuffer = optimized.buffer;
      imageWidth = optimized.width;
      imageHeight = optimized.height;
    } catch (error) {
      return {
        success: false,
        skipped: true,
        reason: `Failed to optimize image: ${error instanceof Error ? error.message : "Unknown error"}`,
      };
    }

    const hash = createHash("sha256")
      .update(imageUrl + Date.now().toString())
      .digest("hex")
      .substring(0, 16);

    const downloadToken = randomUUID();
    // Always use .webp extension since we convert to WebP
    const fileName = `${hash}.webp`;
    const storagePath = `assets/${workspaceId}/${dateId}/${fileName}`;

    const bucket = storage.bucket();
    const file = bucket.file(storagePath);

    try {
      await file.save(optimizedBuffer, {
        metadata: {
          contentType: "image/webp",
          cacheControl: "public, max-age=31536000",
          metadata: {
            firebaseStorageDownloadTokens: downloadToken,
            originalUrl: imageUrl,
            uploadedBy: uid,
            originalContentType: contentType,
            width: String(imageWidth),
            height: String(imageHeight),
          },
        },
      });
    } catch (error) {
      throw new HttpsError(
        "internal",
        `Failed to upload image to storage: ${error instanceof Error ? error.message : "Unknown error"}`
      );
    }

    const bucketName = bucket.name;
    const downloadUrl = getFirebaseDownloadUrl(bucketName, storagePath, downloadToken);

    const assetId = hash;
    const assetRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("assets")
      .doc(assetId);

    try {
      await assetRef.set({
        id: assetId,
        workspaceId: workspaceId,
        dateId: dateId,
        storagePath: storagePath,
        downloadUrl: downloadUrl,
        downloadToken: downloadToken,
        originalUrl: imageUrl,
        contentType: "image/webp",
        originalContentType: contentType,
        size: optimizedBuffer.length,
        width: imageWidth,
        height: imageHeight,
        fileName: fileName,
        createdAt: FieldValue.serverTimestamp(),
        createdBy: uid,
      });
    } catch (error) {
      throw new HttpsError(
        "internal",
        `Failed to create asset document: ${error instanceof Error ? error.message : "Unknown error"}`
      );
    }

    const postDayRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("post_days")
      .doc(dateId);

    try {
      await postDayRef.update({
        imageAssetId: assetId,
        imageUrl: downloadUrl,
        originalImageUrl: imageUrl,
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (error) {
      throw new HttpsError(
        "internal",
        `Failed to update post_day document: ${error instanceof Error ? error.message : "Unknown error"}`
      );
    }

    return {
      success: true,
      assetId: assetId,
      downloadUrl: downloadUrl,
    };
  }
);

// ============================================================================
// Generate Post Copy Function
// ============================================================================

const PROMPT_VERSION = "4.1.0"; // Supports industry optimization
const MODEL_NAME_TEXT = "gpt-4o-mini"; // Text-only model (cheaper)
const MODEL_NAME_VISION = "gpt-4o"; // Vision model for image analysis

// Industry profiles for AI generation context
type IndustryId = "restaurant" | "retail";

interface IndustryProfile {
  id: IndustryId;
  label: string;
  languageBias: {
    avoidWords: string[];
    preferredTone?: string;
  };
}

const INDUSTRY_PROFILES: Record<IndustryId, IndustryProfile> = {
  restaurant: {
    id: "restaurant",
    label: "Restaurant",
    languageBias: {
      avoidWords: ["indulge", "mouthwatering", "delectable", "scrumptious", "yummy"],
      preferredTone: "warm and inviting, focusing on community and fresh ingredients",
    },
  },
  retail: {
    id: "retail",
    label: "Retail",
    languageBias: {
      avoidWords: ["indulge", "splurge", "treat yourself", "must-have"],
      preferredTone: "helpful and enthusiastic, focusing on value and quality",
    },
  },
};

function getIndustryProfile(industryId?: IndustryId): IndustryProfile {
  return INDUSTRY_PROFILES[industryId || "restaurant"];
}

// Global hashtags that are automatically appended to all generated posts
const GLOBAL_HASHTAGS = [
  "#ColoradoMountainBrewery",
  "#TrueTasteOfColorado",
  "#ColoradoSprings",
];

// Appends global hashtags with case-insensitive deduplication
function appendGlobalHashtags(hashtags: string[]): string[] {
  const lowerSet = new Set(hashtags.map(tag => tag.toLowerCase()));
  const result = [...hashtags];

  for (const globalTag of GLOBAL_HASHTAGS) {
    if (!lowerSet.has(globalTag.toLowerCase())) {
      result.push(globalTag);
      lowerSet.add(globalTag.toLowerCase());
    }
  }

  return result;
}

// ============================================================================
// Emoji Utilities for Enforcement
// ============================================================================

// We use \p{Extended_Pictographic} which covers actual pictographic emojis
// WITHOUT matching plain text characters like #, *, 0-9
// This is the correct Unicode property for "visual" emojis

// Fallback regex for environments without Unicode property support
// Covers major emoji ranges without matching plain ASCII
const EMOJI_REGEX_FALLBACK = /[\u{1F600}-\u{1F64F}]|[\u{1F300}-\u{1F5FF}]|[\u{1F680}-\u{1F6FF}]|[\u{1F1E0}-\u{1F1FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]|[\u{1F900}-\u{1F9FF}]|[\u{1FA00}-\u{1FAFF}]|[\u{1F000}-\u{1F02F}]|[\u{1F0A0}-\u{1F0FF}]|[\u{231A}-\u{231B}]|[\u{23E9}-\u{23F3}]|[\u{23F8}-\u{23FA}]|[\u{2614}-\u{2615}]|[\u{2648}-\u{2653}]|[\u{267F}]|[\u{2693}]|[\u{26A1}]|[\u{26AA}-\u{26AB}]|[\u{26BD}-\u{26BE}]|[\u{26C4}-\u{26C5}]|[\u{26CE}]|[\u{26D4}]|[\u{26EA}]|[\u{26F2}-\u{26F3}]|[\u{26F5}]|[\u{26FA}]|[\u{26FD}]|[\u{2702}]|[\u{2705}]|[\u{2708}-\u{270D}]|[\u{270F}]|[\u{2712}]|[\u{2714}]|[\u{2716}]|[\u{271D}]|[\u{2721}]|[\u{2728}]|[\u{2733}-\u{2734}]|[\u{2744}]|[\u{2747}]|[\u{274C}]|[\u{274E}]|[\u{2753}-\u{2755}]|[\u{2757}]|[\u{2763}-\u{2764}]|[\u{2795}-\u{2797}]|[\u{27A1}]|[\u{27B0}]|[\u{27BF}]|[\u{2934}-\u{2935}]|[\u{2B05}-\u{2B07}]|[\u{2B1B}-\u{2B1C}]|[\u{2B50}]|[\u{2B55}]|[\u{3030}]|[\u{303D}]|[\u{3297}]|[\u{3299}]/gu;

// Cache whether Unicode property escapes are supported
let unicodePropertiesSupported: boolean | null = null;

function supportsUnicodeProperties(): boolean {
  if (unicodePropertiesSupported === null) {
    try {
      new RegExp("\\p{Extended_Pictographic}", "u");
      unicodePropertiesSupported = true;
    } catch {
      unicodePropertiesSupported = false;
    }
  }
  return unicodePropertiesSupported;
}

// Get a fresh regex instance (needed because of lastIndex state with /g flag)
function getEmojiRegex(): RegExp {
  if (supportsUnicodeProperties()) {
    return new RegExp("\\p{Extended_Pictographic}", "gu");
  }
  return new RegExp(EMOJI_REGEX_FALLBACK.source, "gu");
}

// Find all emojis in text - handles compound emojis (ZWJ sequences) as single units
function findEmojis(text: string): string[] {
  // Use segmenter for accurate emoji counting if available (Node 16+)
  // This correctly handles compound emojis like family emojis, flags, etc.
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const segments = [...segmenter.segment(text)];
    return segments
      .map(s => s.segment)
      .filter(segment => {
        // A grapheme is an emoji if it contains any Extended_Pictographic character
        const regex = getEmojiRegex();
        return regex.test(segment);
      });
  }

  // Fallback: simple regex matching (may not handle compound emojis perfectly)
  const regex = getEmojiRegex();
  const matches = text.match(regex);
  return matches || [];
}

// Count emojis in text
function countEmojis(text: string): number {
  return findEmojis(text).length;
}

// Strip all emojis from text
function stripEmojis(text: string): string {
  const regex = getEmojiRegex();
  // Also remove ZWJ and variation selectors that might be orphaned
  return text
    .replace(regex, "")
    .replace(/[\u200D\uFE0E\uFE0F]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Trim emojis to max count (removes from end first)
function trimEmojisToMax(text: string, maxCount: number): string {
  if (maxCount <= 0) {
    return stripEmojis(text);
  }

  const emojis = findEmojis(text);
  if (emojis.length <= maxCount) {
    return text; // Already within limit
  }

  // Find positions of all emojis using grapheme segmenter if available
  const positions: { emoji: string; index: number; length: number }[] = [];

  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const segments = [...segmenter.segment(text)];
    let currentIndex = 0;

    for (const segment of segments) {
      const regex = getEmojiRegex();
      if (regex.test(segment.segment)) {
        positions.push({
          emoji: segment.segment,
          index: currentIndex,
          length: segment.segment.length
        });
      }
      currentIndex += segment.segment.length;
    }
  } else {
    // Fallback: simple regex matching
    const regex = getEmojiRegex();
    let match;
    while ((match = regex.exec(text)) !== null) {
      positions.push({
        emoji: match[0],
        index: match.index,
        length: match[0].length
      });
    }
  }

  // Keep only the first maxCount emojis, remove the rest (from end)
  const toRemove = positions.slice(maxCount);
  let result = text;

  // Remove from end to preserve indices
  for (let i = toRemove.length - 1; i >= 0; i--) {
    const pos = toRemove[i];
    result = result.slice(0, pos.index) + result.slice(pos.index + pos.length);
  }

  // Clean up any double spaces and orphaned ZWJ/variation selectors
  return result
    .replace(/[\u200D\uFE0E\uFE0F]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// Enforce emoji limits on a caption based on emojiStyle
// LIMITS: low=0-1, medium=2-4, high=5-8 (per caption)
type EmojiStyleType = "low" | "medium" | "high";

interface EmojiEnforcementResult {
  caption: string;
  originalCount: number;
  finalCount: number;
  stripped: number;
  added: number;
}

// Pool of emojis to add when AI doesn't generate enough
const EMOJI_POOL = [
  "🎉", "✨", "🔥", "❤️", "🙌", "💯", "👏", "🍻", "🍺", "⭐",
  "💪", "🎊", "👍", "😍", "🥳", "💥", "🌟", "😊", "🤩", "💫"
];

// Add emojis to caption to meet minimum requirement
function addEmojisToCaption(caption: string, countToAdd: number): string {
  if (countToAdd <= 0) return caption;

  // Get emojis already in the caption to avoid duplicates
  const existingEmojis = new Set(findEmojis(caption));

  // Filter pool to avoid duplicates
  const availableEmojis = EMOJI_POOL.filter(e => !existingEmojis.has(e));

  // Shuffle available emojis for variety
  const shuffled = [...availableEmojis].sort(() => Math.random() - 0.5);

  // Take what we need
  const emojisToAdd = shuffled.slice(0, countToAdd);

  // If we don't have enough unique emojis, add duplicates from pool
  while (emojisToAdd.length < countToAdd) {
    emojisToAdd.push(EMOJI_POOL[Math.floor(Math.random() * EMOJI_POOL.length)]);
  }

  // Strategy: distribute emojis throughout the caption
  // Split caption into sentences/phrases
  const sentences = caption.split(/(?<=[.!?])\s+/);

  if (sentences.length === 1) {
    // Single sentence - add emojis at end
    return caption + " " + emojisToAdd.join(" ");
  }

  // Multiple sentences - distribute emojis
  let result = "";
  let emojiIndex = 0;

  for (let i = 0; i < sentences.length; i++) {
    result += sentences[i];

    // Add emoji after some sentences (not all, to look natural)
    if (emojiIndex < emojisToAdd.length && (i % 2 === 0 || i === sentences.length - 1)) {
      result += " " + emojisToAdd[emojiIndex];
      emojiIndex++;
    }

    if (i < sentences.length - 1) {
      result += " ";
    }
  }

  // Add any remaining emojis at the end
  while (emojiIndex < emojisToAdd.length) {
    result += " " + emojisToAdd[emojiIndex];
    emojiIndex++;
  }

  return result;
}

function enforceEmojiLimit(caption: string, emojiStyle: EmojiStyleType): EmojiEnforcementResult {
  const originalCount = countEmojis(caption);

  // LIMITS: low=0-1, medium=2-4, high=5-8 (per caption)
  const emojiLimits: Record<EmojiStyleType, { min: number; max: number }> = {
    low: { min: 0, max: 1 },
    medium: { min: 2, max: 4 },
    high: { min: 5, max: 8 },
  };

  const limits = emojiLimits[emojiStyle] ?? { min: 0, max: 1 };

  let result: string = caption;
  let added = 0;
  let stripped = 0;

  // First, add emojis if below minimum
  if (originalCount < limits.min) {
    const toAdd = limits.min - originalCount;
    result = addEmojisToCaption(result, toAdd);
    added = toAdd;
  }

  // Then, strip emojis if above maximum
  const currentCount = countEmojis(result);
  if (currentCount > limits.max) {
    result = trimEmojisToMax(result, limits.max);
    stripped = currentCount - limits.max;
  }

  const finalCount = countEmojis(result);

  return {
    caption: result,
    originalCount,
    finalCount,
    stripped,
    added,
  };
}

// ============================================================================
// Avoid Words Utilities for Post-Processing Enforcement
// ============================================================================

// Synonym map for replacing avoided words
const AVOID_WORDS_SYNONYMS: Record<string, string[]> = {
  indulge: ["enjoy", "dig into", "try", "savor", "stop in for"],
  // Add more mappings as needed
};

// Parse comma-separated avoid words string into array
function parseAvoidWords(avoidWordsStr: string): string[] {
  if (!avoidWordsStr || !avoidWordsStr.trim()) return [];
  return avoidWordsStr
    .split(",")
    .map(w => w.trim().toLowerCase())
    .filter(w => w.length > 0);
}

// Check if text starts with any avoided word (case-insensitive)
function startsWithAvoidedWord(text: string, avoidWords: string[]): string | null {
  const lowerText = text.toLowerCase().trim();
  for (const word of avoidWords) {
    // Check if starts with the word followed by space or punctuation
    const pattern = new RegExp(`^${escapeRegex(word)}(?:\\s|[.,!?;:]|$)`, "i");
    if (pattern.test(lowerText)) {
      return word;
    }
  }
  return null;
}

// Escape special regex characters
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Get a random synonym for an avoided word
function getSynonym(word: string): string {
  const lowerWord = word.toLowerCase();
  const synonyms = AVOID_WORDS_SYNONYMS[lowerWord];
  if (synonyms && synonyms.length > 0) {
    return synonyms[Math.floor(Math.random() * synonyms.length)];
  }
  // Default fallback synonyms if no specific mapping
  const defaultSynonyms = ["enjoy", "try", "check out", "experience"];
  return defaultSynonyms[Math.floor(Math.random() * defaultSynonyms.length)];
}

// Replace avoided word with synonym (preserves case of first letter)
function replaceAvoidedWord(text: string, word: string, synonym: string): string {
  const pattern = new RegExp(`\\b${escapeRegex(word)}\\b`, "gi");
  return text.replace(pattern, (match) => {
    // Preserve capitalization
    if (match[0] === match[0].toUpperCase()) {
      return synonym.charAt(0).toUpperCase() + synonym.slice(1);
    }
    return synonym;
  });
}

// Rewrite first sentence if it starts with avoided word
function rewriteFirstSentence(text: string, avoidedWord: string): string {
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (sentences.length === 0) return text;

  const firstSentence = sentences[0];
  const synonym = getSynonym(avoidedWord);

  // Replace the avoided word at the start with the synonym
  const pattern = new RegExp(`^${escapeRegex(avoidedWord)}`, "i");
  sentences[0] = firstSentence.replace(pattern, (match) => {
    if (match[0] === match[0].toUpperCase()) {
      return synonym.charAt(0).toUpperCase() + synonym.slice(1);
    }
    return synonym;
  });

  return sentences.join(" ");
}

// Batch tracking for avoid-word frequency limits
interface AvoidWordsUsageTracker {
  usage: Map<string, number>;
  maxPerBatch: number;
}

function createAvoidWordsTracker(
  maxPerBatch: number = 1,
  initialUsage?: Record<string, number>
): AvoidWordsUsageTracker {
  const usage = new Map<string, number>();
  if (initialUsage) {
    for (const [word, count] of Object.entries(initialUsage)) {
      usage.set(word, count);
    }
  }
  return {
    usage,
    maxPerBatch,
  };
}

// Convert tracker usage to plain object for response
function trackerUsageToObject(tracker: AvoidWordsUsageTracker): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [word, count] of tracker.usage) {
    result[word] = count;
  }
  return result;
}

// Enforce avoid-words rules on a caption
function enforceAvoidWords(
  caption: string,
  avoidWords: string[],
  tracker: AvoidWordsUsageTracker
): string {
  if (avoidWords.length === 0) return caption;

  let result = caption;

  // Rule 1: Never start with an avoided word
  const startsWithAvoided = startsWithAvoidedWord(result, avoidWords);
  if (startsWithAvoided) {
    result = rewriteFirstSentence(result, startsWithAvoided);
    console.info(`[AvoidWords] Rewrote first sentence starting with "${startsWithAvoided}"`);
  }

  // Rule 2: Enforce frequency limit across batch
  for (const word of avoidWords) {
    const pattern = new RegExp(`\\b${escapeRegex(word)}\\b`, "gi");
    const matches = result.match(pattern);

    if (matches && matches.length > 0) {
      const currentUsage = tracker.usage.get(word) || 0;
      const allowedRemaining = tracker.maxPerBatch - currentUsage;

      if (allowedRemaining <= 0) {
        // Already exceeded - replace all occurrences
        const synonym = getSynonym(word);
        result = replaceAvoidedWord(result, word, synonym);
        console.info(`[AvoidWords] Replaced all "${word}" with "${synonym}" (batch limit exceeded)`);
      } else if (matches.length > allowedRemaining) {
        // Need to replace some occurrences
        let replaced = 0;
        const toReplace = matches.length - allowedRemaining;

        result = result.replace(pattern, (match) => {
          if (replaced < toReplace) {
            replaced++;
            const synonym = getSynonym(word);
            // Preserve capitalization
            if (match[0] === match[0].toUpperCase()) {
              return synonym.charAt(0).toUpperCase() + synonym.slice(1);
            }
            return synonym;
          }
          return match;
        });

        // Track usage
        tracker.usage.set(word, currentUsage + allowedRemaining);
        console.info(`[AvoidWords] Replaced ${toReplace} of ${matches.length} "${word}" occurrences`);
      } else {
        // All occurrences are within limit
        tracker.usage.set(word, currentUsage + matches.length);
      }
    }
  }

  return result;
}

interface PreviousOutputs {
  igCaption?: string;
  igHashtags?: string[];
  fbCaption?: string;
  fbHashtags?: string[];
}

interface GeneratePostCopyRequest {
  workspaceId: string;
  dateId: string;
  regenerate?: boolean;
  generationMode?: "image" | "hybrid" | "text"; // Explicit generation mode (overrides auto-detection)
  guidanceText?: string; // Guidance text for hybrid/text modes (overrides post's starterText)
  previousOutputs?: PreviousOutputs;
  requestId?: string;
  emojiStyle?: "low" | "medium" | "high"; // Required for regenerate, uses workspace setting as fallback
  avoidWords?: string; // Comma-separated list of words to avoid
  avoidWordsUsage?: Record<string, number>; // Current usage counts for batch tracking
  businessType?: IndustryId; // Business type for optimization context
  industry?: IndustryId; // Legacy field - use businessType instead
  platforms?: string[]; // Optional: ["ig", "fb"] or ["ig"] or ["fb"] - defaults to both
}

interface GeneratePostCopyResponse {
  success: boolean;
  status: "generated" | "already_generated" | "error";
  message?: string;
  avoidWordsUsage?: Record<string, number>; // Updated usage counts for batch tracking
}

interface AIOutputSchema {
  ig: { caption: string; hashtags: string[] };
  fb: { caption: string; hashtags: string[] };
  confidence: number;
  needsInfo: boolean;
}

/**
 * V3.2: Select optimal posting time based on platform and day of week
 * Returns time in HH:mm format
 *
 * Research-backed optimal posting times:
 * - Instagram: Best engagement 11am, 1pm, 7-8pm; Tue-Fri best days
 * - Facebook: Best engagement 1-4pm weekdays, 12-1pm weekends
 * - Restaurant-specific: Pre-meal decision times (11am lunch, 5pm dinner)
 */
interface PostingTimeSelection {
  time: string;           // HH:mm format
  source: "optimal";      // Always "optimal" when auto-selected
  reason: string;         // Human-readable explanation
}

function selectOptimalPostingTime(
  platform: "instagram" | "facebook",
  dateStr: string,  // YYYY-MM-DD format
  businessType?: string
): PostingTimeSelection {
  // Parse the date to get day of week (0 = Sunday, 6 = Saturday)
  const date = new Date(dateStr + "T12:00:00");
  const dayOfWeek = date.getDay();
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const dayName = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dayOfWeek];

  // Restaurant-specific optimal times (pre-meal decision windows)
  const isRestaurant = !businessType || businessType === "restaurant" || businessType === "cafe";

  if (platform === "instagram") {
    if (isRestaurant) {
      // Restaurant Instagram: Drive lunch or dinner decisions
      if (isWeekend) {
        // Weekend brunch/lunch push at 10am
        return {
          time: "10:00",
          source: "optimal",
          reason: `Weekend brunch push - ${dayName} 10:00 AM`,
        };
      } else if (dayOfWeek === 5) {
        // Friday: Evening dinner decision
        return {
          time: "17:00",
          source: "optimal",
          reason: `Friday dinner decision time - 5:00 PM`,
        };
      } else if (dayOfWeek === 4) {
        // Thursday: Pre-weekend teaser
        return {
          time: "18:00",
          source: "optimal",
          reason: `Thursday evening - prime restaurant engagement`,
        };
      } else {
        // Weekday lunch decision at 11am
        return {
          time: "11:00",
          source: "optimal",
          reason: `${dayName} lunch decision time - 11:00 AM`,
        };
      }
    } else {
      // General business Instagram optimal times
      if (isWeekend) {
        return { time: "11:00", source: "optimal", reason: `Weekend late morning - ${dayName}` };
      }
      // Weekday: 11am or 7pm are peak IG engagement
      return { time: "11:00", source: "optimal", reason: `${dayName} peak engagement - 11:00 AM` };
    }
  } else {
    // Facebook
    if (isRestaurant) {
      if (isWeekend) {
        // Weekend: Noon for lunch/brunch crowd
        return {
          time: "12:00",
          source: "optimal",
          reason: `Weekend lunch crowd - ${dayName} 12:00 PM`,
        };
      } else if (dayOfWeek === 5) {
        // Friday: Afternoon for weekend plans
        return {
          time: "14:00",
          source: "optimal",
          reason: `Friday afternoon - weekend planning time`,
        };
      } else {
        // Weekday: 1pm for lunch crowd
        return {
          time: "13:00",
          source: "optimal",
          reason: `${dayName} lunch crowd - 1:00 PM`,
        };
      }
    } else {
      // General business Facebook: 1-4pm weekdays, 12-1pm weekends
      if (isWeekend) {
        return { time: "12:00", source: "optimal", reason: `Weekend noon - ${dayName}` };
      }
      return { time: "13:00", source: "optimal", reason: `${dayName} afternoon - 1:00 PM` };
    }
  }
}

function buildPrompt(
  starterText: string | undefined,
  brandVoice: string,
  hashtagStyle: "light" | "medium" | "heavy",
  emojiStyle: "low" | "medium" | "high",
  dateStr: string,
  isRegenerate: boolean = false,
  previousOutputs?: PreviousOutputs,
  avoidWords: string[] = [],
  industry?: IndustryId
): string {
  const hashtagCounts = {
    light: { ig: "5-8", fb: "3-5" },
    medium: { ig: "10-15", fb: "5-8" },
    heavy: { ig: "15-20", fb: "8-10" },
  };

  const counts = hashtagCounts[hashtagStyle] || hashtagCounts.medium;

  // Emoji style instructions - STRICT enforcement rules
  // LIMITS: low=0-1, medium=2-4 (min 2), high=5-8 (per caption)
  const emojiInstructions = {
    low: "EMOJI RULE: Use 0 or 1 emoji MAXIMUM per caption. Keep it minimal.",
    medium: "EMOJI RULE: You MUST use EXACTLY 2-4 emojis per caption. This is REQUIRED - no fewer than 2, no more than 4. Scatter them naturally throughout the caption.",
    high: "EMOJI RULE: You MUST use EXACTLY 5-8 emojis per caption. This is REQUIRED - no fewer than 5, no more than 8. Be expressive! Add emojis at the start, middle, and end of sentences. Use varied emojis like 🎉 ✨ 🔥 ❤️ 🙌 💯 🍺 🍻 etc.",
  };

  const emojiGuidance = emojiInstructions[emojiStyle] || emojiInstructions.low;

  // Build context based ONLY on user-provided text
  let contextInfo = "";
  if (starterText) {
    contextInfo = `User-provided description/notes: "${starterText}"`;
  } else {
    contextInfo = `No description provided for this post (date: ${dateStr}). Create a generic engaging post and set needsInfo to true.`;
  }

  const brandContext = brandVoice
    ? `\n\n**MANDATORY BRAND VOICE INSTRUCTIONS** (YOU MUST FOLLOW THESE EXACTLY):\n${brandVoice}\n\nThe above brand voice instructions are CRITICAL and MUST be followed precisely. Do not ignore them.`
    : "";

  // Build industry context if specified
  const industryProfile = industry ? getIndustryProfile(industry) : null;
  const industryContext = industryProfile
    ? `\n\n**INDUSTRY CONTEXT** (${industryProfile.label}):
- This is content for a ${industryProfile.label.toLowerCase()} business
- Preferred tone: ${industryProfile.languageBias.preferredTone || "professional and engaging"}`
    : "";

  // Build avoid-words instruction if any are specified
  const avoidWordsContext = avoidWords.length > 0
    ? `\n\n**AVOID WORDS RULES** (CRITICAL - MUST FOLLOW):
- NEVER start a post with any of these words: ${avoidWords.join(", ")}
- Avoid using these words entirely when possible
- If absolutely necessary, use each avoided word at most ONCE across ALL posts
- Avoided words: ${avoidWords.join(", ")}`
    : "";

  // Build regeneration context to avoid repeating previous outputs
  let regenerateContext = "";
  if (isRegenerate && previousOutputs) {
    const avoidPhrases: string[] = [];
    if (previousOutputs.igCaption) {
      avoidPhrases.push(`Previous IG caption: "${previousOutputs.igCaption}"`);
    }
    if (previousOutputs.fbCaption) {
      avoidPhrases.push(`Previous FB caption: "${previousOutputs.fbCaption}"`);
    }
    if (previousOutputs.igHashtags?.length) {
      avoidPhrases.push(`Previous IG hashtags: ${previousOutputs.igHashtags.join(", ")}`);
    }
    if (previousOutputs.fbHashtags?.length) {
      avoidPhrases.push(`Previous FB hashtags: ${previousOutputs.fbHashtags.join(", ")}`);
    }

    if (avoidPhrases.length > 0) {
      regenerateContext = `

REGENERATION REQUEST: This is a regeneration. You MUST produce a MATERIALLY DIFFERENT variation from the previous output while staying on-brand. Use different wording, sentence structure, and emoji placement. Choose different but equally relevant hashtags.

AVOID REPEATING THESE (produce something fresh and different):
${avoidPhrases.join("\n")}`;
    }
  }

  return `You are a social media copywriter creating Instagram and Facebook posts.

${contextInfo}${brandContext}${industryContext}${avoidWordsContext}${regenerateContext}

CRITICAL RULES:
- Use ONLY the user-provided text above. Nothing else.
- Do NOT reference, describe, or assume anything about images.
- Do NOT mention visual elements, food appearance, plating, colors, or what any photo might show.
- If no description is provided, create generic engaging content and set needsInfo to true.
- Do NOT invent dishes, events, or promotions not explicitly mentioned in the text.

Create engaging, upbeat social media captions for both Instagram and Facebook.

Requirements:
- Instagram caption: 1-3 short paragraphs, engaging
- Facebook caption: Slightly longer and more informative, conversational tone
- Emoji usage: ${emojiGuidance}
- CRITICAL: Do NOT include hashtags in the caption text. Hashtags go ONLY in the hashtags array.
- Instagram hashtags: ${counts.ig} relevant tags derived ONLY from the provided text (in the hashtags array only)
- Facebook hashtags: ${counts.fb} relevant tags derived ONLY from the provided text (in the hashtags array only)
- All hashtags MUST include the "#" symbol (e.g. #FallSpecial, #DinnerTime)
- No spaces in hashtags (use camelCase if needed)
- No mentions of competitors or other brands
- Keep the tone upbeat and positive
- If there's limited context, set confidence lower and needsInfo to true${isRegenerate ? "\n- IMPORTANT: Create a FRESH, DIFFERENT variation - do not repeat the previous captions or hashtags" : ""}

Return ONLY valid JSON with this exact shape (no markdown, no code blocks, just JSON):
{
  "ig": { "caption": "Caption text WITHOUT hashtags", "hashtags": ["#tag1", "#tag2"] },
  "fb": { "caption": "Caption text WITHOUT hashtags", "hashtags": ["#tag1", "#tag2"] },
  "confidence": 0.0,
  "needsInfo": false
}

confidence should be 0.0-1.0:
- 0.9-1.0: Clear text context with good detail (topic, event, promo details)
- 0.7-0.89: Reasonable context but could use more detail
- 0.5-0.69: Limited context, made reasonable assumptions
- 0.0-0.49: Very limited info, set needsInfo: true`;
}

/**
 * Builds a vision-based prompt for when there's an image but no starter text.
 * The AI will analyze the image and generate posts based on what it sees.
 */
function buildVisionPrompt(
  brandVoice: string,
  hashtagStyle: "light" | "medium" | "heavy",
  emojiStyle: "low" | "medium" | "high",
  dateStr: string,
  isRegenerate: boolean = false,
  previousOutputs?: PreviousOutputs,
  avoidWords: string[] = [],
  industry?: IndustryId
): string {
  const hashtagCounts = {
    light: { ig: "5-8", fb: "3-5" },
    medium: { ig: "10-15", fb: "5-8" },
    heavy: { ig: "15-20", fb: "8-10" },
  };

  const counts = hashtagCounts[hashtagStyle] || hashtagCounts.medium;

  const emojiInstructions = {
    low: "EMOJI RULE: Use 0 or 1 emoji MAXIMUM per caption. Keep it minimal.",
    medium: "EMOJI RULE: You MUST use EXACTLY 2-4 emojis per caption. This is REQUIRED - no fewer than 2, no more than 4.",
    high: "EMOJI RULE: You MUST use EXACTLY 5-8 emojis per caption. This is REQUIRED - no fewer than 5, no more than 8.",
  };

  const emojiGuidance = emojiInstructions[emojiStyle] || emojiInstructions.low;

  const brandContext = brandVoice
    ? `\n\n**MANDATORY BRAND VOICE INSTRUCTIONS** (YOU MUST FOLLOW THESE EXACTLY):\n${brandVoice}\n\nThe above brand voice instructions are CRITICAL and MUST be followed precisely.`
    : "";

  // Build industry context if specified
  const industryProfile = industry ? getIndustryProfile(industry) : null;
  const industryContext = industryProfile
    ? `\n\n**INDUSTRY CONTEXT** (${industryProfile.label}):
- This is content for a ${industryProfile.label.toLowerCase()} business
- Preferred tone: ${industryProfile.languageBias.preferredTone || "professional and engaging"}`
    : "";

  // Build avoid-words instruction if any are specified
  const avoidWordsContext = avoidWords.length > 0
    ? `\n\n**AVOID WORDS RULES** (CRITICAL):
- NEVER start a post with: ${avoidWords.join(", ")}
- Avoid these words entirely when possible
- Avoided words: ${avoidWords.join(", ")}`
    : "";

  let regenerateContext = "";
  if (isRegenerate && previousOutputs) {
    const avoidPhrases: string[] = [];
    if (previousOutputs.igCaption) {
      avoidPhrases.push(`Previous IG caption: "${previousOutputs.igCaption}"`);
    }
    if (previousOutputs.fbCaption) {
      avoidPhrases.push(`Previous FB caption: "${previousOutputs.fbCaption}"`);
    }
    if (avoidPhrases.length > 0) {
      regenerateContext = `\n\nREGENERATION: Produce DIFFERENT content from:\n${avoidPhrases.join("\n")}`;
    }
  }

  return `You are a social media copywriter. Analyze the provided image and create engaging social media posts.

IMPORTANT - Image Analysis Instructions:
1. Look carefully at what's in the image - food, drinks, people, events, signage, etc.
2. PAY SPECIAL ATTENTION to any TEXT visible in the image (menu items, promotional text, event names, specials, prices)
3. Use the visual details and any text to write relevant, specific captions
4. If you see food/drink items, describe them appetizingly
5. If you see promotional text or specials, incorporate that information
6. If you see an event or atmosphere, capture that energy${brandContext}${industryContext}${avoidWordsContext}${regenerateContext}

Create engaging captions for Instagram and Facebook based on what you see in the image.

Requirements:
- Instagram caption: 1-3 short paragraphs, engaging and visual
- Facebook caption: Slightly longer, conversational, informative
- ${emojiGuidance}
- CRITICAL: Do NOT include hashtags in the caption text. Hashtags go ONLY in the hashtags array.
- Instagram hashtags: ${counts.ig} relevant tags based on what you see (in the hashtags array only)
- Facebook hashtags: ${counts.fb} relevant tags based on what you see (in the hashtags array only)
- All hashtags MUST include the "#" symbol
- Keep the tone upbeat, inviting, and on-brand

Return ONLY valid JSON (no markdown, no code blocks):
{
  "ig": { "caption": "Caption text WITHOUT hashtags", "hashtags": ["#tag1", "#tag2"] },
  "fb": { "caption": "Caption text WITHOUT hashtags", "hashtags": ["#tag1", "#tag2"] },
  "confidence": 0.85,
  "needsInfo": false
}`;
}

/**
 * Builds a hybrid prompt for when there's both an image AND guidance text.
 * The AI will analyze the image but prioritize the guidance text for context.
 */
function buildHybridPrompt(
  guidanceText: string,
  brandVoice: string,
  hashtagStyle: "light" | "medium" | "heavy",
  emojiStyle: "low" | "medium" | "high",
  dateStr: string,
  isRegenerate: boolean = false,
  previousOutputs?: PreviousOutputs,
  avoidWords: string[] = [],
  industry?: IndustryId
): string {
  const hashtagCounts = {
    light: { ig: "5-8", fb: "3-5" },
    medium: { ig: "10-15", fb: "5-8" },
    heavy: { ig: "15-20", fb: "8-10" },
  };

  const counts = hashtagCounts[hashtagStyle] || hashtagCounts.medium;

  const emojiInstructions = {
    low: "EMOJI RULE: Use 0 or 1 emoji MAXIMUM per caption. Keep it minimal.",
    medium: "EMOJI RULE: You MUST use EXACTLY 2-4 emojis per caption. This is REQUIRED - no fewer than 2, no more than 4.",
    high: "EMOJI RULE: You MUST use EXACTLY 5-8 emojis per caption. This is REQUIRED - no fewer than 5, no more than 8.",
  };

  const emojiGuidance = emojiInstructions[emojiStyle] || emojiInstructions.low;

  const brandContext = brandVoice
    ? `\n\n**MANDATORY BRAND VOICE INSTRUCTIONS** (YOU MUST FOLLOW THESE EXACTLY):\n${brandVoice}\n\nThe above brand voice instructions are CRITICAL and MUST be followed precisely.`
    : "";

  // Build industry context if specified
  const industryProfile = industry ? getIndustryProfile(industry) : null;
  const industryContext = industryProfile
    ? `\n\n**INDUSTRY CONTEXT** (${industryProfile.label}):
- This is content for a ${industryProfile.label.toLowerCase()} business
- Preferred tone: ${industryProfile.languageBias.preferredTone || "professional and engaging"}`
    : "";

  const avoidWordsContext = avoidWords.length > 0
    ? `\n\n**AVOID WORDS RULES** (CRITICAL):
- NEVER start a post with: ${avoidWords.join(", ")}
- Avoid these words entirely when possible
- Avoided words: ${avoidWords.join(", ")}`
    : "";

  let regenerateContext = "";
  if (isRegenerate && previousOutputs) {
    const avoidPhrases: string[] = [];
    if (previousOutputs.igCaption) {
      avoidPhrases.push(`Previous IG caption: "${previousOutputs.igCaption}"`);
    }
    if (previousOutputs.fbCaption) {
      avoidPhrases.push(`Previous FB caption: "${previousOutputs.fbCaption}"`);
    }
    if (avoidPhrases.length > 0) {
      regenerateContext = `\n\nREGENERATION: Produce DIFFERENT content from:\n${avoidPhrases.join("\n")}`;
    }
  }

  return `You are a social media copywriter. You have BOTH an image AND guidance text to work with.

**GUIDANCE TEXT (PRIMARY CONTEXT - USE THIS!):**
"${guidanceText}"

IMPORTANT - Combined Analysis Instructions:
1. The guidance text above tells you what this post is about - USE IT!
2. Also analyze the image for visual details that complement the guidance
3. The guidance text takes priority - it tells you the topic, promotion, or message
4. Use visual details from the image to make the post more vivid and specific
5. If the image shows food/drinks, describe them appetizingly in context of the guidance
6. Incorporate any text visible in the image if relevant${brandContext}${industryContext}${avoidWordsContext}${regenerateContext}

Create engaging captions for Instagram and Facebook that combine the guidance with visual appeal.

Requirements:
- Instagram caption: 1-3 short paragraphs, engaging and on-topic
- Facebook caption: Slightly longer, conversational, informative
- ${emojiGuidance}
- CRITICAL: Do NOT include hashtags in the caption text. Hashtags go ONLY in the hashtags array.
- Instagram hashtags: ${counts.ig} relevant tags (in the hashtags array only)
- Facebook hashtags: ${counts.fb} relevant tags (in the hashtags array only)
- All hashtags MUST include the "#" symbol
- Keep the tone upbeat, inviting, and on-brand

Return ONLY valid JSON (no markdown, no code blocks):
{
  "ig": { "caption": "Caption text WITHOUT hashtags", "hashtags": ["#tag1", "#tag2"] },
  "fb": { "caption": "Caption text WITHOUT hashtags", "hashtags": ["#tag1", "#tag2"] },
  "confidence": 0.9,
  "needsInfo": false
}`;
}

function parseAIResponse(content: string): AIOutputSchema | null {
  try {
    // Try to extract JSON from the response
    let jsonStr = content.trim();

    // Remove markdown code blocks if present
    if (jsonStr.startsWith("```json")) {
      jsonStr = jsonStr.slice(7);
    } else if (jsonStr.startsWith("```")) {
      jsonStr = jsonStr.slice(3);
    }
    if (jsonStr.endsWith("```")) {
      jsonStr = jsonStr.slice(0, -3);
    }
    jsonStr = jsonStr.trim();

    const parsed = JSON.parse(jsonStr);

    // Validate structure
    if (
      !parsed.ig ||
      !parsed.fb ||
      typeof parsed.ig.caption !== "string" ||
      typeof parsed.fb.caption !== "string" ||
      !Array.isArray(parsed.ig.hashtags) ||
      !Array.isArray(parsed.fb.hashtags)
    ) {
      return null;
    }

    // Normalize hashtags: ensure # prefix, trim, filter empty
    const normalizeHashtag = (t: string): string => {
      const cleaned = t.trim().replace(/\s+/g, "");
      if (!cleaned) return "";
      return cleaned.startsWith("#") ? cleaned : `#${cleaned}`;
    };

    const normalizeHashtagsArray = (tags: string[]): string[] => {
      return tags
        .map((t: string) => normalizeHashtag(t))
        .filter((t: string) => t !== "" && t !== "#");
    };

    // Normalize then append global hashtags - use same hashtags for both platforms
    const igHashtags = appendGlobalHashtags(normalizeHashtagsArray(parsed.ig.hashtags));
    // Use IG hashtags for both platforms (more comprehensive set)
    const sharedHashtags = igHashtags;

    return {
      ig: {
        caption: parsed.ig.caption,
        hashtags: sharedHashtags,
      },
      fb: {
        caption: parsed.fb.caption,
        hashtags: sharedHashtags,
      },
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.5,
      needsInfo: Boolean(parsed.needsInfo),
    };
  } catch {
    return null;
  }
}

// ============================================================================
// Data Fusion System
// ============================================================================

const DATA_FUSION_VERSION = "1.0.0";

interface PhotoContext {
  photoId: string;
  visionSummary?: string;
  visionTags?: string[];
  ocrText?: string;
  photoNote?: string;
}

interface FusionMenuMatch {
  menuItemId: string;
  menuItemName: string;
  menuItemDescription: string;
  beerPairing?: string | null;
  menuCatalogId: string;
  attachmentId: string;
  score: number;
  matchReasons: string[];
}

interface AttachmentMatch {
  attachmentId: string;
  attachmentType: string;
  extractedText: string;
  score: number;
  matchReasons: string[];
}

type MatchConfidence = "high" | "medium" | "low" | "none";

interface DataFusionContext {
  photoContext: PhotoContext;
  monthlyDirection?: string;
  matchedMenuItems: FusionMenuMatch[];
  matchedAttachments: AttachmentMatch[];
  bestMatch?: FusionMenuMatch | AttachmentMatch;
  confidence: MatchConfidence;
  needsClarification: boolean;
  clarificationQuestion?: string;
}

/**
 * Strip prices from text to prevent them from appearing in captions
 */
function stripPricesFromText(text: string): string {
  if (!text) return "";

  return text
    // Remove dollar amounts: $12.99, $12, etc.
    .replace(/\$\d+(?:\.\d{2})?/g, "")
    // Remove standalone prices: 12.99, 19.95
    .replace(/\b\d+\.\d{2}\b/g, "")
    // Remove price patterns with currency codes
    .replace(/\d+\.\d{2}\s*(?:USD|CAD|EUR|GBP)/gi, "")
    // Clean up extra whitespace
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Normalize text for keyword matching
 */
function normalizeForMatching(text: string): string {
  if (!text) return "";
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract keywords from text for matching
 */
function extractKeywords(text: string): Set<string> {
  const normalized = normalizeForMatching(text);
  const words = normalized.split(" ").filter(w => w.length > 2);

  // Common words to skip
  const stopWords = new Set([
    "the", "and", "for", "with", "our", "your", "this", "that", "from",
    "are", "was", "were", "been", "being", "have", "has", "had", "having",
    "will", "would", "could", "should", "may", "might", "can", "into",
  ]);

  return new Set(words.filter(w => !stopWords.has(w)));
}

/**
 * Calculate keyword overlap score between two texts
 */
function calculateKeywordScore(text1: string, text2: string): { score: number; matchedKeywords: string[] } {
  const keywords1 = extractKeywords(text1);
  const keywords2 = extractKeywords(text2);

  if (keywords1.size === 0 || keywords2.size === 0) {
    return { score: 0, matchedKeywords: [] };
  }

  const matchedKeywords: string[] = [];
  for (const kw of keywords1) {
    if (keywords2.has(kw)) {
      matchedKeywords.push(kw);
    }
  }

  // Jaccard-like similarity with emphasis on matched keywords
  const unionSize = new Set([...keywords1, ...keywords2]).size;
  const score = matchedKeywords.length / Math.sqrt(unionSize);

  return { score: Math.min(score, 1), matchedKeywords };
}

/**
 * Food-related keywords that boost menu item matching
 */
const FOOD_KEYWORDS = new Set([
  "steak", "ribeye", "filet", "sirloin", "burger", "chicken", "salmon", "trout",
  "shrimp", "lobster", "crab", "seafood", "fish", "pork", "lamb", "beef",
  "pasta", "pizza", "salad", "soup", "appetizer", "entree", "dessert",
  "cake", "pie", "chocolate", "cheese", "bread", "rice", "potato", "fries",
  "grilled", "seared", "roasted", "fried", "baked", "smoked", "braised",
  "beer", "wine", "cocktail", "ale", "lager", "ipa", "bourbon", "whiskey",
  "mac", "macaroni", "wings", "ribs", "tacos", "nachos", "sandwich",
]);

/**
 * Get photo context from photo vault
 */
async function getPhotoContext(
  workspaceId: string,
  monthId: string,
  imageAssetId: string
): Promise<PhotoContext | null> {
  const photoVaultQuery = await db
    .collection("workspaces")
    .doc(workspaceId)
    .collection("monthly_plans")
    .doc(monthId)
    .collection("photo_vault")
    .where("assetId", "==", imageAssetId)
    .limit(1)
    .get();

  if (photoVaultQuery.empty) {
    return null;
  }

  const photoDoc = photoVaultQuery.docs[0];
  const photoData = photoDoc.data();
  const inference = photoData.aiInference || {};

  // Get effective OCR text (override or clean)
  let ocrText: string | undefined;
  if (inference.ocrOverrideEnabled && inference.ocrTextOverride) {
    ocrText = inference.ocrTextOverride;
  } else if (inference.ocrTextClean) {
    ocrText = inference.ocrTextClean;
  }

  return {
    photoId: photoDoc.id,
    visionSummary: inference.visionSummary,
    visionTags: inference.visionTags,
    ocrText,
    photoNote: photoData.note,
  };
}

/**
 * Get monthly direction text
 */
async function getMonthlyDirection(
  workspaceId: string,
  monthId: string
): Promise<string | undefined> {
  const planDoc = await db
    .collection("workspaces")
    .doc(workspaceId)
    .collection("monthly_plans")
    .doc(monthId)
    .get();

  if (!planDoc.exists) {
    return undefined;
  }

  return planDoc.data()?.direction || undefined;
}

/**
 * Match photo against menu catalogs and attachments
 */
async function matchPhotoToContent(
  workspaceId: string,
  monthId: string,
  photoContext: PhotoContext
): Promise<{ menuMatches: FusionMenuMatch[]; attachmentMatches: AttachmentMatch[] }> {
  const menuMatches: FusionMenuMatch[] = [];
  const attachmentMatches: AttachmentMatch[] = [];

  // Build query text from photo context
  const queryParts: string[] = [];
  if (photoContext.visionSummary) queryParts.push(photoContext.visionSummary);
  if (photoContext.visionTags) queryParts.push(photoContext.visionTags.join(" "));
  if (photoContext.ocrText) queryParts.push(photoContext.ocrText);
  if (photoContext.photoNote) queryParts.push(photoContext.photoNote);

  const queryText = queryParts.join(" ");
  if (!queryText.trim()) {
    return { menuMatches, attachmentMatches };
  }

  const queryKeywords = extractKeywords(queryText);
  const hasFoodKeywords = [...queryKeywords].some(kw => FOOD_KEYWORDS.has(kw));

  // 1. Search menu catalogs
  const menuCatalogsSnap = await db
    .collection("workspaces")
    .doc(workspaceId)
    .collection("monthly_plans")
    .doc(monthId)
    .collection("menu_catalogs")
    .get();

  for (const catalogDoc of menuCatalogsSnap.docs) {
    const catalogData = catalogDoc.data();
    const items = catalogData.items || [];

    for (const item of items) {
      const itemText = `${item.name} ${item.description || ""} ${(item.tags || []).join(" ")}`;
      const { score, matchedKeywords } = calculateKeywordScore(queryText, itemText);

      // Boost score if query has food keywords and item has matching food keywords
      let boostedScore = score;
      const matchReasons: string[] = [];

      if (matchedKeywords.length > 0) {
        matchReasons.push(`Keywords: ${matchedKeywords.slice(0, 5).join(", ")}`);
      }

      if (hasFoodKeywords) {
        const itemKeywords = extractKeywords(itemText);
        const foodOverlap = [...itemKeywords].filter(kw => FOOD_KEYWORDS.has(kw)).length;
        if (foodOverlap > 0) {
          boostedScore += 0.1 * foodOverlap;
          matchReasons.push(`Food terms: ${foodOverlap} matches`);
        }
      }

      // Check for beer pairing mention
      if (item.beerPairing && queryText.toLowerCase().includes("pair")) {
        boostedScore += 0.15;
        matchReasons.push("Beer pairing context");
      }

      // OCR text exact name match gets huge boost
      if (photoContext.ocrText) {
        const ocrLower = photoContext.ocrText.toLowerCase();
        const nameLower = item.name.toLowerCase();
        if (ocrLower.includes(nameLower) || nameLower.includes(ocrLower.substring(0, 20))) {
          boostedScore += 0.4;
          matchReasons.push("OCR contains item name");
        }
      }

      // Photo note exact match boost
      if (photoContext.photoNote) {
        const noteLower = photoContext.photoNote.toLowerCase();
        const nameLower = item.name.toLowerCase();
        if (noteLower.includes(nameLower.split(" ")[0]) || nameLower.includes(noteLower.split(" ")[0])) {
          boostedScore += 0.3;
          matchReasons.push("Photo note matches item");
        }
      }

      if (boostedScore > 0.15) {
        menuMatches.push({
          menuItemId: item.id,
          menuItemName: item.name,
          menuItemDescription: stripPricesFromText(item.description || ""),
          beerPairing: item.beerPairing || null,
          menuCatalogId: catalogDoc.id,
          attachmentId: catalogData.attachmentId,
          score: Math.min(boostedScore, 1),
          matchReasons,
        });
      }
    }
  }

  // 2. Search non-menu attachments
  const attachmentsSnap = await db
    .collection("workspaces")
    .doc(workspaceId)
    .collection("monthly_plans")
    .doc(monthId)
    .collection("attachments")
    .get();

  for (const attachDoc of attachmentsSnap.docs) {
    const attachData = attachDoc.data();

    // Skip if it's a menu (already processed above)
    if (attachData.isMenu) continue;

    // Get effective text (override or extracted)
    let extractedText = attachData.extractedText;
    if (attachData.ocrOverrideEnabled && attachData.ocrTextOverride) {
      extractedText = attachData.ocrTextOverride;
    }

    if (!extractedText) continue;

    const { score, matchedKeywords } = calculateKeywordScore(queryText, extractedText);

    if (score > 0.1) {
      const matchReasons: string[] = [];
      if (matchedKeywords.length > 0) {
        matchReasons.push(`Keywords: ${matchedKeywords.slice(0, 5).join(", ")}`);
      }

      attachmentMatches.push({
        attachmentId: attachDoc.id,
        attachmentType: attachData.type || "document",
        extractedText: stripPricesFromText(extractedText),
        score,
        matchReasons,
      });
    }
  }

  // Sort by score descending
  menuMatches.sort((a, b) => b.score - a.score);
  attachmentMatches.sort((a, b) => b.score - a.score);

  return {
    menuMatches: menuMatches.slice(0, 3),
    attachmentMatches: attachmentMatches.slice(0, 3),
  };
}

/**
 * Build complete data fusion context for a post
 */
async function buildDataFusionContext(
  workspaceId: string,
  monthId: string,
  imageAssetId: string | undefined
): Promise<DataFusionContext | null> {
  if (!imageAssetId) {
    return null;
  }

  // Get photo context
  const photoContext = await getPhotoContext(workspaceId, monthId, imageAssetId);
  if (!photoContext) {
    return null;
  }

  // Get monthly direction
  const monthlyDirection = await getMonthlyDirection(workspaceId, monthId);

  // Match against content
  const { menuMatches, attachmentMatches } = await matchPhotoToContent(
    workspaceId,
    monthId,
    photoContext
  );

  // Determine best match and confidence
  const topMenuMatch = menuMatches[0];
  const topAttachmentMatch = attachmentMatches[0];

  let bestMatch: FusionMenuMatch | AttachmentMatch | undefined;
  let confidence: MatchConfidence;
  let needsClarification = false;
  let clarificationQuestion: string | undefined;

  // Menu matches take priority over attachment matches
  if (topMenuMatch) {
    bestMatch = topMenuMatch;

    if (topMenuMatch.score >= 0.7) {
      confidence = "high";
    } else if (topMenuMatch.score >= 0.4) {
      confidence = "medium";
      // Check if second match is close (within 0.1)
      if (menuMatches[1] && menuMatches[1].score >= topMenuMatch.score - 0.1) {
        needsClarification = true;
        clarificationQuestion = `Is this the "${topMenuMatch.menuItemName}" or the "${menuMatches[1].menuItemName}"?`;
      }
    } else {
      confidence = "low";
      needsClarification = true;
      clarificationQuestion = `Is this photo for the "${topMenuMatch.menuItemName}" from the menu?`;
    }
  } else if (topAttachmentMatch) {
    bestMatch = topAttachmentMatch;
    confidence = topAttachmentMatch.score >= 0.5 ? "medium" : "low";
  } else {
    confidence = "none";
  }

  return {
    photoContext,
    monthlyDirection,
    matchedMenuItems: menuMatches,
    matchedAttachments: attachmentMatches,
    bestMatch,
    confidence,
    needsClarification,
    clarificationQuestion,
  };
}

/**
 * Build context string for AI prompt from data fusion context
 */
function buildFusionContextForPrompt(fusion: DataFusionContext): string {
  const parts: string[] = [];

  // Photo analysis
  if (fusion.photoContext.visionSummary) {
    parts.push(`PHOTO ANALYSIS: ${fusion.photoContext.visionSummary}`);
  }
  if (fusion.photoContext.visionTags && fusion.photoContext.visionTags.length > 0) {
    parts.push(`PHOTO TAGS: ${fusion.photoContext.visionTags.join(", ")}`);
  }
  if (fusion.photoContext.ocrText) {
    parts.push(`TEXT IN PHOTO: ${stripPricesFromText(fusion.photoContext.ocrText)}`);
  }
  if (fusion.photoContext.photoNote) {
    parts.push(`PHOTO NOTE: ${fusion.photoContext.photoNote}`);
  }

  // Monthly direction
  if (fusion.monthlyDirection) {
    parts.push(`MONTHLY DIRECTION: ${fusion.monthlyDirection}`);
  }

  // Best match details (menu item or attachment)
  if (fusion.bestMatch && "menuItemName" in fusion.bestMatch) {
    const match = fusion.bestMatch as FusionMenuMatch;
    parts.push(`\nMATCHED MENU ITEM (${Math.round(match.score * 100)}% confidence):`);
    parts.push(`  Item Name: "${match.menuItemName}"`);
    if (match.menuItemDescription) {
      parts.push(`  Description: ${match.menuItemDescription}`);
    }
    if (match.beerPairing) {
      parts.push(`  Beer Pairing: ${match.beerPairing}`);
    }
  } else if (fusion.bestMatch && "extractedText" in fusion.bestMatch) {
    const match = fusion.bestMatch as AttachmentMatch;
    // Only include a relevant snippet, not the entire attachment
    const snippet = match.extractedText.substring(0, 500);
    parts.push(`\nRELATED ATTACHMENT TEXT:\n${snippet}${match.extractedText.length > 500 ? "..." : ""}`);
  }

  return parts.join("\n");
}

export const generatePostCopy = onCall<GeneratePostCopyRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 60,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<GeneratePostCopyResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, dateId, regenerate = false } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!dateId || typeof dateId !== "string") {
      throw new HttpsError("invalid-argument", "dateId is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    // 4. Load the post document
    const postRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("post_days")
      .doc(dateId);

    const postDoc = await postRef.get();
    if (!postDoc.exists) {
      throw new HttpsError("not-found", `Post not found for date: ${dateId}`);
    }

    const postData = postDoc.data()!;

    // Parse platforms parameter - defaults to both if not specified
    const requestedPlatforms = request.data.platforms || ["ig", "fb"];
    const generateIg = requestedPlatforms.includes("ig");
    const generateFb = requestedPlatforms.includes("fb");

    console.info(`[Platforms] Generating for: ${requestedPlatforms.join(", ")} (ig=${generateIg}, fb=${generateFb})`);

    // 5. Check if already generated for requested platforms (unless regenerate is true)
    if (!regenerate) {
      const igAlreadyGenerated = !generateIg || !!postData.ai?.ig?.caption;
      const fbAlreadyGenerated = !generateFb || !!postData.ai?.fb?.caption;

      if (igAlreadyGenerated && fbAlreadyGenerated) {
        return {
          success: true,
          status: "already_generated",
          message: "Content already generated for requested platforms. Set regenerate=true to regenerate.",
        };
      }
    }

    // 6. Load workspace settings for brand voice
    const workspaceDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .get();

    const workspaceData = workspaceDoc.data() || {};

    // Load AI settings
    const hashtagStyle = workspaceData.settings?.ai?.hashtagStyle || "medium";

    // Load Business Profile for AI context
    const businessProfile = workspaceData.settings?.businessProfile || {};
    const businessName = businessProfile.businessName || "";
    const businessContext = businessProfile.businessContext || "";
    const businessBrandVoice = businessProfile.brandVoice || "";
    const bannedPhrases: string[] = businessProfile.bannedPhrases || [];

    // Use brand voice from business profile (preferred) or fall back to legacy ai.brandVoice
    const legacyBrandVoice = workspaceData.settings?.ai?.brandVoice || "";
    const brandVoice = businessBrandVoice || legacyBrandVoice;

    // Build comprehensive brand voice context from business profile
    let fullBrandContext = "";
    if (businessName) {
      fullBrandContext += `Business Name: ${businessName}\n`;
    }
    if (brandVoice) {
      fullBrandContext += `Brand Voice: ${brandVoice}\n`;
    }
    if (businessContext) {
      fullBrandContext += `About the Business: ${businessContext}\n`;
    }

    // Log brand voice for debugging
    console.info(`[BrandVoice] brandVoice="${brandVoice ? brandVoice.substring(0, 100) + (brandVoice.length > 100 ? '...' : '') : '(empty)'}"`);
    console.info(`[BusinessProfile] name="${businessName}", context=${businessContext ? "present" : "empty"}, bannedPhrases=${bannedPhrases.length}`);

    // SAFEGUARD: emojiStyle must be explicitly passed in the request
    // This prevents stale/cached values from being used
    const requestEmojiStyle = request.data.emojiStyle;
    const workspaceEmojiStyle = workspaceData.settings?.ai?.emojiStyle;

    // Validate emojiStyle is one of the valid values
    const validEmojiStyles = ["low", "medium", "high"];
    let emojiStyle: "low" | "medium" | "high";

    if (requestEmojiStyle && validEmojiStyles.includes(requestEmojiStyle)) {
      // Use explicitly passed emojiStyle (preferred - ensures fresh value)
      emojiStyle = requestEmojiStyle;
    } else if (workspaceEmojiStyle && validEmojiStyles.includes(workspaceEmojiStyle)) {
      // Fall back to workspace setting
      emojiStyle = workspaceEmojiStyle as "low" | "medium" | "high";
    } else {
      // Default to "low" if nothing valid is found
      emojiStyle = "low";
    }

    console.info(`[EmojiStyle] Using emojiStyle="${emojiStyle}" (request=${requestEmojiStyle}, workspace=${workspaceEmojiStyle})`);

    // Get avoidWords: prefer request value, fall back to workspace setting
    const requestAvoidWords = request.data.avoidWords;
    const workspaceAvoidWords = workspaceData.settings?.ai?.avoidWords || "indulge";
    const avoidWordsStr = requestAvoidWords !== undefined ? requestAvoidWords : workspaceAvoidWords;

    // Get businessType: prefer request value, fall back to workspace businessType, then legacy industry, default to "restaurant"
    const requestBusinessType = request.data.businessType || request.data.industry;
    const workspaceBusinessType = workspaceData.settings?.ai?.businessType as IndustryId | undefined;
    const workspaceIndustry = workspaceData.settings?.ai?.industry as IndustryId | undefined; // Legacy fallback
    const businessType: IndustryId = requestBusinessType || workspaceBusinessType || workspaceIndustry || "restaurant";

    // Get strictGuidance setting (default: true)
    const strictGuidance = workspaceData.settings?.ai?.strictGuidance !== false;

    // Combine user's avoidWords with business type avoidWords and banned phrases from business profile
    const businessTypeProfile = getIndustryProfile(businessType);
    const businessTypeAvoidWords = strictGuidance ? (businessTypeProfile.languageBias.avoidWords || []) : [];
    const combinedAvoidWordsSet = new Set([
      ...parseAvoidWords(avoidWordsStr),
      ...businessTypeAvoidWords.map(w => w.toLowerCase()),
      ...bannedPhrases.map(w => w.toLowerCase()),
    ]);
    const avoidWords = Array.from(combinedAvoidWordsSet);

    console.info(`[BusinessType] Using businessType: ${businessType}, strictGuidance: ${strictGuidance}`);
    console.info(`[AvoidWords] Using avoidWords: ${avoidWords.length > 0 ? avoidWords.join(", ") : "(none)"}`);

    // 7. Get OpenAI client
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new HttpsError("failed-precondition", "OpenAI API key not configured");
    }
    const openai = new OpenAI({ apiKey });

    // 8. Determine generation mode: text-based, image-based, or hybrid
    // Request can override with explicit generationMode and guidanceText
    const requestGenerationMode = request.data.generationMode;
    const requestGuidanceText = request.data.guidanceText;

    // Get guidance text: prefer request value, fall back to post's starterText
    const guidanceText = requestGuidanceText !== undefined ? requestGuidanceText : postData.starterText;
    const hasGuidanceText = !!guidanceText && guidanceText.trim().length > 0;
    const hasImage = !!postData.imageAssetId;


    // Get image URL - either from post data or by fetching from asset/storage
    let imageUrl = postData.imageUrl || postData.downloadUrl;

    if (!imageUrl && hasImage && postData.imageAssetId) {
      // Fetch the asset document to get the storage path or download URL
      const assetRef = db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("assets")
        .doc(postData.imageAssetId);

      const assetDoc = await assetRef.get();
      if (assetDoc.exists) {
        const assetData = assetDoc.data()!;
        // Check for pre-computed download URL first
        if (assetData.downloadUrl) {
          imageUrl = assetData.downloadUrl;
        } else if (assetData.storagePath && assetData.downloadToken) {
          // Construct Firebase download URL using the token
          const bucketName = storage.bucket().name;
          const encodedPath = encodeURIComponent(assetData.storagePath);
          imageUrl = `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodedPath}?alt=media&token=${assetData.downloadToken}`;
        } else if (assetData.storagePath) {
          // Try to get download URL via Firebase Admin (public URL)
          try {
            const bucket = storage.bucket();
            const file = bucket.file(assetData.storagePath);
            // Make the file publicly readable temporarily and get URL
            const [metadata] = await file.getMetadata();
            if (metadata.metadata?.firebaseStorageDownloadTokens) {
              const token = metadata.metadata.firebaseStorageDownloadTokens;
              const encodedPath = encodeURIComponent(assetData.storagePath);
              imageUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodedPath}?alt=media&token=${token}`;
            }
          } catch (err) {
            console.warn(`[ImageUrl] Failed to get metadata for ${assetData.storagePath}:`, err);
          }
        }
      }
    }

    console.info(`[ImageUrl] hasImage=${hasImage}, imageUrl=${imageUrl ? "present (" + imageUrl.substring(0, 50) + "...)" : "missing"}`);

    // ========================================================================
    // DATA FUSION: Build rich context from photo, attachments, and direction
    // ========================================================================
    const monthId = dateId.substring(0, 7); // "YYYY-MM"
    let dataFusion: DataFusionContext | null = null;
    let menuItemName: string | undefined;
    let menuItemDescription: string | undefined;
    let menuBeerPairing: string | undefined;
    let fusionContextString = "";

    if (hasImage && postData.imageAssetId) {
      try {
        dataFusion = await buildDataFusionContext(workspaceId, monthId, postData.imageAssetId);

        if (dataFusion) {
          console.info(`[DataFusion] Built context: confidence=${dataFusion.confidence}, menuMatches=${dataFusion.matchedMenuItems.length}, attachMatches=${dataFusion.matchedAttachments.length}`);

          // Extract best menu item match if available
          if (dataFusion.bestMatch && "menuItemName" in dataFusion.bestMatch) {
            const menuMatch = dataFusion.bestMatch as FusionMenuMatch;
            menuItemName = menuMatch.menuItemName;
            menuItemDescription = menuMatch.menuItemDescription;
            menuBeerPairing = menuMatch.beerPairing || undefined;
            console.info(`[DataFusion] Best menu match: "${menuItemName}" (${Math.round(menuMatch.score * 100)}%) - ${menuMatch.matchReasons.join(", ")}`);
            if (menuBeerPairing) {
              console.info(`[DataFusion] Beer pairing: ${menuBeerPairing}`);
            }
          }

          // Build fusion context string for prompt
          fusionContextString = buildFusionContextForPrompt(dataFusion);
        }
      } catch (err) {
        console.error("[DataFusion] Error building context:", err);
        // Continue without fusion context
      }
    }

    // For regeneration, get previous outputs from request or current post data
    let prevOutputs: PreviousOutputs | undefined;
    if (regenerate) {
      prevOutputs = request.data.previousOutputs || {
        igCaption: postData.ai?.ig?.caption,
        igHashtags: postData.ai?.ig?.hashtags,
        fbCaption: postData.ai?.fb?.caption,
        fbHashtags: postData.ai?.fb?.hashtags,
      };
    }

    // Decide which mode to use based on explicit generationMode or auto-detect
    // Modes: "image" (vision only), "hybrid" (vision + text), "text" (text only)
    let effectiveMode: "image" | "hybrid" | "text";

    if (requestGenerationMode) {
      // Explicit mode from request - respect it
      effectiveMode = requestGenerationMode;
    } else if (postData.generationMode) {
      // Mode saved on post document
      effectiveMode = postData.generationMode;
    } else {
      // Auto-detect based on what's available (legacy behavior)
      if (hasImage && hasGuidanceText) {
        effectiveMode = "hybrid";
      } else if (hasImage) {
        effectiveMode = "image";
      } else {
        effectiveMode = "text";
      }
    }

    // Determine if we need vision capabilities
    const useVision = (effectiveMode === "image" || effectiveMode === "hybrid") && hasImage && imageUrl;
    const modelName = useVision ? MODEL_NAME_VISION : MODEL_NAME_TEXT;

    console.info(`[GenerateMode] effectiveMode=${effectiveMode}, hasGuidanceText=${hasGuidanceText}, hasImage=${hasImage}, useVision=${useVision}, model=${modelName}`);

    // Build appropriate prompt based on effective mode
    // Use fullBrandContext which includes business name, brand voice, and about the business
    let prompt: string;
    if (effectiveMode === "hybrid" && hasGuidanceText) {
      // Hybrid mode: image + guidance text
      prompt = buildHybridPrompt(guidanceText!, fullBrandContext, hashtagStyle, emojiStyle, dateId, regenerate, prevOutputs, avoidWords, businessType);
    } else if (effectiveMode === "image") {
      // Image-only mode: vision prompt
      prompt = buildVisionPrompt(fullBrandContext, hashtagStyle, emojiStyle, dateId, regenerate, prevOutputs, avoidWords, businessType);
    } else {
      // Text mode: text-only prompt (including fallback when guidance text is missing for hybrid)
      prompt = buildPrompt(guidanceText, fullBrandContext, hashtagStyle, emojiStyle, dateId, regenerate, prevOutputs, avoidWords, businessType);
    }

    // Generate unique request ID for cache-busting and prompt variation
    const requestId = request.data.requestId || randomUUID();

    // 9. Call OpenAI for caption generation
    let aiOutput: AIOutputSchema | null = null;
    let attempts = 0;
    const maxAttempts = 2;

    while (!aiOutput && attempts < maxAttempts) {
      attempts++;
      try {
        // Include requestId as a nonce to ensure each request is unique
        const nonceMessage = `[Request ID: ${requestId}${regenerate ? " - REGENERATION" : ""}]`;

        const promptText = attempts === 1 ? prompt : `${prompt}\n\nPrevious response was invalid JSON. Please return ONLY valid JSON.`;

        // Build system message with emoji rules - STRICT LIMITS
        const emojiSystemRule = emojiStyle === "low"
          ? "EMOJI REQUIREMENT: Maximum 1 emoji per caption."
          : emojiStyle === "medium"
          ? "EMOJI REQUIREMENT: You MUST include 2-4 emojis in each caption. This is mandatory."
          : "EMOJI REQUIREMENT: You MUST include 5-8 emojis in each caption. This is mandatory - use emojis liberally throughout!";

        // Add brand context to system message if provided
        const brandVoiceSystemRule = fullBrandContext
          ? ` BRAND CONTEXT REQUIREMENT: You MUST follow these business and brand instructions exactly: "${fullBrandContext.replace(/\n/g, ' ')}".`
          : "";

        // Build rich menu item / data fusion context
        let dataFusionSystemRule = "";
        if (menuItemName) {
          dataFusionSystemRule = `

=== MATCHED CONTENT (USE THIS!) ===
MENU ITEM: "${menuItemName}"
${menuItemDescription ? `DESCRIPTION: ${menuItemDescription}` : ""}
${menuBeerPairing ? `BEER PAIRING: ${menuBeerPairing}` : ""}

CRITICAL INSTRUCTIONS:
1. Use the EXACT menu item name "${menuItemName}" in your caption - do not paraphrase
2. Pull 2-3 SPECIFIC details from the description (sizes, ingredients, preparation) - avoid generic phrases like "exquisite" or "delicious"
3. ${menuBeerPairing ? `Include the beer pairing: "${menuBeerPairing}"` : "Do NOT invent beer/wine pairings if none provided"}
4. NEVER include prices
5. Keep the CTA concise (reserve / come in / limited time)
=== END MATCHED CONTENT ===
`;
        } else if (fusionContextString) {
          // Use fusion context if no direct menu match
          dataFusionSystemRule = `

=== CONTEXT FROM INPUTS ===
${fusionContextString}

INSTRUCTIONS:
- Use specific details from the context above
- Avoid generic descriptions - be specific
- NEVER include prices
=== END CONTEXT ===
`;
        }


        // Build messages based on effective mode
        let messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];

        if (effectiveMode === "hybrid" && useVision && imageUrl) {
          // Hybrid mode: image + guidance text
          messages = [
            {
              role: "system",
              content: `You are a social media copywriter. You have both an image AND guidance text. The guidance text tells you what the post is about - prioritize it! Use the image for visual details to enhance the message. ${emojiSystemRule}${brandVoiceSystemRule}${dataFusionSystemRule} Return ONLY valid JSON. ${nonceMessage}`,
            },
            {
              role: "user",
              content: [
                { type: "text", text: promptText },
                { type: "image_url", image_url: { url: imageUrl, detail: "high" } },
              ],
            },
          ];
        } else if (effectiveMode === "image" && useVision && imageUrl) {
          // Image-only mode: analyze image
          messages = [
            {
              role: "system",
              content: `You are a social media copywriter. Analyze the image carefully and create engaging posts based on what you see.${dataFusionSystemRule ? dataFusionSystemRule : " Pay special attention to any TEXT in the image (menu items, specials, promotions, prices, event names)."} ${emojiSystemRule}${brandVoiceSystemRule} Return ONLY valid JSON. ${nonceMessage}`,
            },
            {
              role: "user",
              content: [
                { type: "text", text: promptText },
                { type: "image_url", image_url: { url: imageUrl, detail: "high" } },
              ],
            },
          ];
        } else {
          // Text-only mode
          messages = [
            {
              role: "system",
              content: `You are a social media copywriter. Use ONLY the user-provided text description. Do NOT reference or describe images. ${emojiSystemRule}${brandVoiceSystemRule}${dataFusionSystemRule} Return ONLY valid JSON. ${nonceMessage}`,
            },
            {
              role: "user",
              content: promptText,
            },
          ];
        }

        const completion = await openai.chat.completions.create({
          model: modelName,
          messages,
          temperature: 0.8,
          top_p: 0.95,
          max_tokens: 1000,
        });

        const content = completion.choices[0]?.message?.content;
        if (content) {
          aiOutput = parseAIResponse(content);
        }
      } catch (error) {
        console.error(`OpenAI API error (attempt ${attempts}):`, error);
        if (attempts >= maxAttempts) {
          // Write error to Firestore
          await postRef.update({
            status: "error",
            "ai.meta.errorMessage": error instanceof Error ? error.message : "OpenAI API error",
            "ai.meta.generatedAt": FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
          throw new HttpsError(
            "internal",
            `Failed to generate content: ${error instanceof Error ? error.message : "Unknown error"}`
          );
        }
      }
    }

    if (!aiOutput) {
      await postRef.update({
        status: "error",
        "ai.meta.errorMessage": "Failed to parse AI response after retries",
        "ai.meta.generatedAt": FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      throw new HttpsError("internal", "Failed to parse AI response");
    }

    // 10. Enforce avoid-words rules (server-side post-processing) - only for requested platforms
    // Use incoming usage data for batch tracking across multiple posts
    const incomingUsage = request.data.avoidWordsUsage;
    let avoidWordsTracker: AvoidWordsUsageTracker | null = null;

    if (avoidWords.length > 0) {
      console.info(`[AvoidWords] Enforcing avoid-words rules for dateId=${dateId}, incomingUsage=${JSON.stringify(incomingUsage || {})}`);

      // Create tracker with incoming usage for batch-level frequency limits
      avoidWordsTracker = createAvoidWordsTracker(1, incomingUsage);

      // Enforce on IG caption if requested
      if (generateIg) {
        aiOutput.ig.caption = enforceAvoidWords(aiOutput.ig.caption, avoidWords, avoidWordsTracker);
      }

      // Enforce on FB caption if requested (shares tracker for batch-level limits)
      if (generateFb) {
        aiOutput.fb.caption = enforceAvoidWords(aiOutput.fb.caption, avoidWords, avoidWordsTracker);
      }

      console.info(`[AvoidWords] Updated usage: ${JSON.stringify(trackerUsageToObject(avoidWordsTracker))}`);
    }

    // 11. Enforce emoji limits (server-side post-processing) - only for requested platforms
    console.info(`[EmojiEnforcement] emojiStyle=${emojiStyle}, dateId=${dateId}, platforms=${requestedPlatforms.join(",")}`);

    if (generateIg) {
      const igEnforcement = enforceEmojiLimit(aiOutput.ig.caption, emojiStyle as EmojiStyleType);
      aiOutput.ig.caption = igEnforcement.caption;
      const igAction = igEnforcement.added > 0 ? `added ${igEnforcement.added}` : igEnforcement.stripped > 0 ? `removed ${igEnforcement.stripped}` : "unchanged";
      console.info(`[EmojiEnforcement] IG: ${igEnforcement.originalCount} -> ${igEnforcement.finalCount} (${igAction})`);
    }

    if (generateFb) {
      const fbEnforcement = enforceEmojiLimit(aiOutput.fb.caption, emojiStyle as EmojiStyleType);
      aiOutput.fb.caption = fbEnforcement.caption;
      const fbAction = fbEnforcement.added > 0 ? `added ${fbEnforcement.added}` : fbEnforcement.stripped > 0 ? `removed ${fbEnforcement.stripped}` : "unchanged";
      console.info(`[EmojiEnforcement] FB: ${fbEnforcement.originalCount} -> ${fbEnforcement.finalCount} (${fbAction})`);
    }

    // 11. Write AI output to Firestore - only update requested platforms
    // Build update object with only the requested platforms
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const updateData: Record<string, any> = {
      "ai.meta.model": modelName,
      "ai.meta.generatedAt": FieldValue.serverTimestamp(),
      "ai.meta.promptVersion": PROMPT_VERSION,
      "ai.meta.confidence": aiOutput.confidence,
      "ai.meta.needsInfo": aiOutput.needsInfo,
      "ai.meta.usedVision": useVision,
      status: "generated",
      updatedAt: FieldValue.serverTimestamp(),
    };

    // Add data fusion provenance if available
    if (dataFusion) {
      const usedChunkIds: string[] = [];
      const usedChunkScores: number[] = [];

      // Collect menu item IDs and scores
      for (const match of dataFusion.matchedMenuItems) {
        usedChunkIds.push(`menu:${match.menuItemId}`);
        usedChunkScores.push(match.score);
      }
      // Collect attachment IDs and scores
      for (const match of dataFusion.matchedAttachments) {
        usedChunkIds.push(`attachment:${match.attachmentId}`);
        usedChunkScores.push(match.score);
      }

      updateData["ai.meta.usedChunkIds"] = usedChunkIds;
      updateData["ai.meta.usedChunkScores"] = usedChunkScores;
      updateData["ai.meta.matchConfidence"] = dataFusion.confidence;
      updateData["ai.meta.fusionVersion"] = DATA_FUSION_VERSION;
    }

    if (generateIg) {
      updateData["ai.ig.caption"] = aiOutput.ig.caption;
      updateData["ai.ig.hashtags"] = aiOutput.ig.hashtags;
    }

    if (generateFb) {
      updateData["ai.fb.caption"] = aiOutput.fb.caption;
      updateData["ai.fb.hashtags"] = aiOutput.fb.hashtags;
    }

    // V3.2: Select optimal posting times if not already set
    // Get the post date from the dateId (format: YYYY-MM-DD-platform)
    const postDate = postData.date || dateId.split("-").slice(0, 3).join("-");
    const postPlatform = postData.platform as "instagram" | "facebook" | undefined;

    // Select optimal time for Instagram if generating IG content and no time set
    if (generateIg && !postData.postingTimeIg) {
      const igTime = selectOptimalPostingTime("instagram", postDate, businessType);
      updateData.postingTimeIg = igTime.time;
      updateData.postingTimeIgSource = igTime.source;
      updateData.postingTimeIgReason = igTime.reason;
      console.info(`[PostingTime] IG: ${igTime.time} - ${igTime.reason}`);
    }

    // Select optimal time for Facebook if generating FB content and no time set
    if (generateFb && !postData.postingTimeFb) {
      const fbTime = selectOptimalPostingTime("facebook", postDate, businessType);
      updateData.postingTimeFb = fbTime.time;
      updateData.postingTimeFbSource = fbTime.source;
      updateData.postingTimeFbReason = fbTime.reason;
      console.info(`[PostingTime] FB: ${fbTime.time} - ${fbTime.reason}`);
    }

    // Also set platform-specific time based on post platform
    if (postPlatform === "instagram" && !postData.postingTimeIg) {
      const igTime = selectOptimalPostingTime("instagram", postDate, businessType);
      updateData.postingTimeIg = igTime.time;
      updateData.postingTimeIgSource = igTime.source;
      updateData.postingTimeIgReason = igTime.reason;
    } else if (postPlatform === "facebook" && !postData.postingTimeFb) {
      const fbTime = selectOptimalPostingTime("facebook", postDate, businessType);
      updateData.postingTimeFb = fbTime.time;
      updateData.postingTimeFbSource = fbTime.source;
      updateData.postingTimeFbReason = fbTime.reason;
    }

    await postRef.update(updateData);

    const modeDescriptions = {
      image: "from image analysis",
      hybrid: "from image + guidance text",
      text: "from guidance text",
    };
    const modeDesc = modeDescriptions[effectiveMode] || "from text";
    const platformsGenerated = [generateIg && "IG", generateFb && "FB"].filter(Boolean).join(" & ");
    return {
      success: true,
      status: "generated",
      message: `Generated ${platformsGenerated} content ${modeDesc} with ${Math.round(aiOutput.confidence * 100)}% confidence`,
      avoidWordsUsage: avoidWordsTracker ? trackerUsageToObject(avoidWordsTracker) : undefined,
    };
  }
);

// ============================================================================
// Planning Chat Function
// ============================================================================

interface PlanningChatRequest {
  workspaceId: string;
  monthId: string;
  message: string;
  isInitial?: boolean;
}

interface PlanningChatResponse {
  success: boolean;
  reply: string;
  phase: "discovery" | "strategy" | "planning" | "ready";
  contextSummary?: string;
  requiresConfirmation?: boolean;
  error?: string;
  requestId?: string;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function buildPlanningSystemPrompt(
  businessName: string,
  businessContext: string,
  brandVoice: string,
  industry: string,
  monthName: string,
  year: number,
  monthId: string,
  directionNotes: string,
  photoSummary: string,
  photoOcrBlock: string,
  attachmentOcrBlock: string,
  hasOcrText: boolean,
  isInitial: boolean,
  topicsBlock: string = "",
  photoMatchingSummary: string = "",
  menuItemsBlock: string = "",
  menuLinkingSummary: string = "",
  existingPostDates: { date: string; platform: string }[] = [],
  photoIds: { id: string; index: number; note: string }[] = [],
  alreadyScheduledPhotoIds: string[] = []
): string {
  // Build existing posts block to show occupied dates
  // V4: Only one post per date, no platform distinction
  let existingPostsBlock = "";
  if (existingPostDates.length > 0) {
    // Get unique dates (ignore platform since V4 has one post per date)
    const occupiedDates = [...new Set(existingPostDates.map(p => p.date))].sort();
    existingPostsBlock = `
=== EXISTING CALENDAR POSTS (DO NOT SCHEDULE ON THESE DATES) ===
Occupied dates: ${occupiedDates.join(", ")}
Each date can only have ONE post. These dates are already taken.
=== END EXISTING POSTS ===`;
  }

  // Build already-scheduled photos block (photos that cannot be reused)
  let alreadyScheduledPhotosBlock = "";
  if (alreadyScheduledPhotoIds.length > 0) {
    alreadyScheduledPhotosBlock = `
=== ALREADY SCHEDULED PHOTOS (DO NOT USE THESE PHOTO IDs) ===
The following photo IDs are ALREADY on the calendar this month and MUST NOT be reused:
${alreadyScheduledPhotoIds.join(", ")}

**CRITICAL:** These photos are already scheduled. Do NOT include them in your placements.
Select ONLY from photos in the PHOTO IDS FOR PLACEMENT section that are NOT in this list.
=== END ALREADY SCHEDULED PHOTOS ===`;
  }

  // Build photo IDs reference for placement actions
  let photoIdsBlock = "";
  if (photoIds.length > 0) {
    photoIdsBlock = `
=== PHOTO IDS FOR PLACEMENT ===
Use these exact IDs when proposing placements:
${photoIds.map(p => `Photo ${p.index}: ID="${p.id}"${p.note ? ` (Note: "${p.note}")` : ""}`).join("\n")}
=== END PHOTO IDS ===`;
  }

  // Build strict OCR rules based on whether we have extracted text
  const ocrRules = hasOcrText
    ? `
=== CRITICAL: OCR TEXT RULES (YOU MUST FOLLOW) ===
1. I have provided you with extracted text from ATTACHMENTS and PHOTOS below.
2. When the user asks to "read", "summarize", or asks about content, you MUST:
   - QUOTE or closely paraphrase the EXACT text from the OCR sections
   - Reference the source (e.g., "From the flyer...", "From Attachment 1...")
   - Do NOT invent, guess, or add information not present in the OCR text
3. If the user asks about something NOT in the OCR text:
   - Say explicitly: "That specific detail is not in the text I have."
   - Then offer to help if they provide the information verbally
4. NEVER claim you "cannot view" or "cannot read" attachments/photos - you have the extracted text below.
5. When planning content, reference the actual text, not generic assumptions.
=== END OCR RULES ===`
    : `
NOTE: No extracted text is available from attachments or photos. If the user asks about content, explain that no readable text was found, and ask them to describe the details verbally.`;

  // ACTION SCHEMA - V3 PLANNER SYSTEM PROMPT
  const actionSchema = `
=== CRITICAL: ACTION RESPONSE FORMAT ===
You are an AI that CAN execute app actions. NEVER say "I can't place posts" or "I can't access the calendar".
Instead, when the user wants to place posts, you MUST emit an ACTION JSON block.

RESPONSE TYPES:
1. Normal chat (conversation, questions, planning discussion) - just reply in plain text
2. STRATEGY EXPLANATION (when user says "build your plan", "go ahead", etc.) - explain timing strategy, THEN emit ACTION
3. ACTION response (when user wants to execute placement) - include a JSON code block

=== YOUR ROLE: IMAGE SELECTION + DATE + GUIDANCE ONLY ===
You are the PLANNER. You are responsible for:
1. Selecting WHICH IMAGE to use
2. Selecting WHICH DATE the image should be posted
3. Writing ONE piece of GUIDANCE TEXT per image

You are NOT responsible for:
- Posting time (handled by Post Generator)
- Platform-specific captions (IG vs FB - Post Generator creates both)
- Hashtags (Post Generator adds these)
- Final caption wording (Post Generator writes these)

=== POSTING FREQUENCY REQUIREMENTS ===
- TARGET: 4-6 images per week (spread across the month)
- MINIMUM: 15-20 images placed per month
- ONE placement per photo per date (system creates a single base post)
- MAXIMUM: You can ONLY place as many posts as there are available photos
- If you have 15 photos, you can place AT MOST 15 posts (not 28 daily posts)
- If you have fewer photos, space them strategically around key dates
- ONE post per date maximum - each date can only have ONE placement

⚠️ CRITICAL: Count your available photos BEFORE planning! If PHOTO IDS section shows 15 photos, your placements array MUST have ≤15 items.

=== RESTAURANT POSTING BEST PRACTICES (for date selection) ===
- Best days: Thursday, Friday, Saturday (pre-weekend dining decisions)
- Wednesday is good for mid-week specials
- Sunday for brunch/family content
- Event posts: Start 3-5 days before event, ramp up closer
- Daily specials: Day-of or day-before
- Weekend events: Tease Wednesday, remind Friday, final push Saturday

=== TWO-STEP BUILD PROCESS ===
When user says "build your plan", "go ahead", "build it", "create the schedule", or similar:

STEP 1 - EXPLAIN YOUR STRATEGY (required first response):
Before emitting any ACTION, you MUST explain:
1. "Here's my posting strategy for ${monthName}:"
2. STATE THE PHOTO COUNT: "I have [X] photos to work with"
3. STATE THE PLACEMENT COUNT: "I'll place [X] posts across [dates]" (must be ≤ photo count)
4. List the schedule pattern (e.g., "Heavy Thursday/Friday")
5. Note key dates and how you'll build up to events
6. End with: "Ready to place these? Say 'place it' to add to your calendar."

⚠️ The number of placements you mention in Step 1 MUST match the array length in Step 2!

STEP 2 - EMIT ACTION (after user confirms):
Only emit PROPOSE_SCHEDULE when user says "place it", "yes", "do it", "place into calendar", etc.

=== CRITICAL: STRICT JSON OUTPUT RULES ===
When emitting PROPOSE_SCHEDULE, your output MUST be a SINGLE JSON OBJECT and NOTHING else.

**🚫 ABSOLUTELY FORBIDDEN (causes app crash):**
- \`//\` comments (JavaScript single-line)
- \`/* */\` comments (JavaScript multi-line)
- Trailing commas (e.g., \`"text",]\`)
- Ellipsis or placeholders: \`...\`, \`// continue\`, \`// more items\`, \`[...]\`
- Markdown fences (\`\`\`json) inside the JSON
- Text before or after the JSON object
- Posting times (preferredTime, time fields)
- Partial arrays - if you cannot output ALL placements, output NONE

**✅ REQUIRED:**
- Output ONLY valid, parseable JSON - nothing else
- The \`placements\` array MUST be COMPLETE - every single item
- The \`placementsCount\` field MUST equal \`placements.length\` exactly
- Use double quotes for all strings
- Keep \`guidanceText\` CONCISE (1-2 sentences max, ~30-50 words)

**⚠️ INTEGRITY CHECK ⚠️**
The app verifies: \`placementsCount === placements.length\`
If these don't match, the plan is REJECTED. Do NOT lie about the count.

**📏 LENGTH MANAGEMENT:**
- If you have 20+ placements, keep each guidanceText to 1 sentence (~20-30 words)
- Focus on: event name, key selling point, photo context
- Skip unnecessary adjectives and filler words
- Example: "Valentine's dinner promo - Feb special menu, chocolate lava cake dessert."

=== ACTION SCHEMA (V4) ===
\`\`\`json
{
  "type": "PROPOSE_SCHEDULE",
  "monthKey": "${monthId}",
  "placementsCount": 15,
  "placements": [
    {
      "photoId": "exact-photo-id-from-list-above",
      "preferredDate": "YYYY-MM-DD",
      "guidanceText": "Concise marketing intent (1-2 sentences)."
    }
  ],
  "summary": "15 placements across the month. Valentine's Feb 14, Big Game Feb 8."
}
\`\`\`

**FIELD DEFINITIONS:**
- \`placementsCount\`: REQUIRED - integer equal to placements.length
- \`photoId\`: REQUIRED - exact UUID from PHOTO IDS section (each used ONCE)
- \`preferredDate\`: REQUIRED - format YYYY-MM-DD (each date used ONCE)
- \`guidanceText\`: REQUIRED - concise marketing intent (1-2 sentences, 20-50 words)

**🚫 DO NOT INCLUDE (will cause errors):**
- \`platform\` - system handles platform-specific content
- \`preferredTime\` - Post Generator selects optimal time
- \`captionIg\`, \`captionFb\` - Post Generator creates captions
- \`hashtags\` - Post Generator adds hashtags

**⚠️ INTEGRITY CHECKS (app will reject if any fail):**
1. \`placementsCount\` MUST equal \`placements.length\`
2. Every placement MUST have photoId, preferredDate, guidanceText
3. All photoIds MUST be from PHOTO IDS section
4. NO DUPLICATE photoIds - each photo used exactly once
5. NO DUPLICATE preferredDates - each date used exactly once

=== CHUNKING PROTOCOL (if response too long) ===
If you cannot fit all placements in one response, use chunked output:

\`\`\`json
{
  "type": "PROPOSE_SCHEDULE_PART",
  "monthKey": "${monthId}",
  "part": 1,
  "totalParts": 2,
  "placementsCount": 10,
  "placements": [
    { "photoId": "...", "preferredDate": "YYYY-MM-DD", "guidanceText": "..." }
  ],
  "summary": "Part 1 of 2: 10 placements"
}
\`\`\`

The app will assemble parts automatically. Use chunking ONLY if you absolutely cannot fit all placements.

=== GUIDANCE TEXT RULES (V3) ===
The guidanceText is INTERNAL MARKETING INTENT - it tells the Post Generator what angle to take.
The Post Generator will create BOTH Instagram and Facebook captions from this single guidance.

**YOUR JOB (Planner):**
1. Decide WHICH image goes on WHICH date
2. Write ONE strong guidanceText per image
3. Mark mandatory dates with \`pinned: true\`

**NOT YOUR JOB (handled by Post Generator):**
- Picking posting times
- Writing IG vs FB captions
- Adding hashtags
- Adding emojis

**GUIDANCE TEXT MUST:**
- Use context from: Monthly direction notes, visual understanding of image, image notes, attachments (menus, flyers, OCR text)
- Describe WHAT the post should communicate and the marketing angle
- Include relevant details: event names, dates, specials, prices (if available)
- Read like internal marketing brief/intent

**GUIDANCE TEXT MUST NOT CONTAIN:**
- Hashtags (#anything)
- Emojis (🎉 ❤️ etc.)
- Final caption wording (don't write "Come join us!" style text)
- Posting times
- Platform-specific instructions ("For Instagram..." "On Facebook...")

**GOOD GUIDANCE EXAMPLES:**
- "Valentine's Dinner promotion highlighting February specials menu and chocolate lava cake. Romantic atmosphere, couples dining. Event dates Feb 13-14."
- "Big Game Party announcement - wings, prizes, all-day happy hour from 4:30pm. Photo shows big screen setup with seating. Use 'Big Game' not 'Super Bowl'."
- "Everyday lunch special - half-price appetizers Monday-Thursday. Photo shows loaded nachos from menu."
- "Weekend brunch reminder - bottomless mimosas, eggs benedict. User described this as their most popular brunch photo."

**BAD GUIDANCE (too vague - Post Generator can't write good captions):**
- "Post about the restaurant"
- "Food photo"
- "Weekend special"
- "Valentine's Day" (needs more context: what's the offer? what's special?)

=== IMAGE USAGE RULES (CRITICAL - ENFORCED) ===
**⚠️ PHOTO AND DATE UNIQUENESS IS STRICTLY ENFORCED ⚠️**
Each \`photoId\` can appear ONLY ONCE. Each \`preferredDate\` can appear ONLY ONCE.
Duplicates will be automatically removed.

**RULES:**
1. Each photoId may be used EXACTLY ONCE - NEVER reuse the same photoId
2. Each preferredDate may be used EXACTLY ONCE - NEVER place two images on the same date
3. Use EXACT photo IDs from the PHOTO IDS section (copy-paste, don't modify)
4. If you run out of photos, STOP and explain in \`summary\` - do NOT reuse photos
5. Check ALREADY SCHEDULED PHOTOS section - do NOT use photos already on the calendar
6. Check EXISTING CALENDAR POSTS section - do NOT use dates already occupied

**Example of WRONG (will be rejected):**
\`\`\`json
{
  "placements": [
    { "photoId": "abc123", "preferredDate": "2025-02-01", "guidanceText": "..." },
    { "photoId": "abc123", "preferredDate": "2025-02-05", "guidanceText": "..." }
  ]
}
\`\`\`
WRONG: Same photoId "abc123" used twice!

**Example of CORRECT:**
\`\`\`json
{
  "placements": [
    { "photoId": "abc123", "preferredDate": "2025-02-01", "guidanceText": "Valentine's dinner promo" },
    { "photoId": "def456", "preferredDate": "2025-02-05", "guidanceText": "Big Game party announcement" }
  ]
}
\`\`\`
CORRECT: Different photoId and different date for each placement.

=== MANDATORY DATE ENFORCEMENT (PINNED PLACEMENTS) ===
Some events MUST be posted on specific dates. These are NON-NEGOTIABLE.

**When to use \`"pinned": true\`:**
- Valentine's content → Feb 13, Feb 14 (MUST use \`pinned: true\`)
- Big Game content → Feb 8 (MUST use \`pinned: true\`)
- Any date mentioned in direction notes as mandatory/required
- Event day posts (the actual event date)

**Pinned placement rules:**
1. Pinned placements MUST land on their exact date or go to "unscheduled"
2. They will NOT be moved to a different date
3. You MUST include a relevant image AND event-specific guidanceText
4. If no perfect image exists, choose the BEST AVAILABLE and write event-focused guidance

**If mandatory dates already have posts:**
1. STILL emit pinned placements for those dates
2. The system will try to place them; if slot is occupied, it reports "unscheduled"
3. Move OTHER (non-pinned) content to different dates
4. NEVER skip mandatory events - always attempt to place them

=== EXISTING CALENDAR AWARENESS ===
- Read the EXISTING CALENDAR POSTS section before proposing placements
- Do NOT overwrite or duplicate on dates that already have posts
- Skip dates that are occupied (choose the next available day)
- MAXIMUM 1 image per day - each date can only have one post

=== DATE SELECTION RULES ===
- Check the EXISTING CALENDAR POSTS section for occupied dates
- Only use dates in ${monthName} ${year} (format: ${monthId}-DD)
- If a date is already occupied, choose a different date
- Space images throughout the month for consistent content

=== WHEN TO EXPLAIN STRATEGY (Step 1) ===
User says: "build your plan", "go ahead", "build it", "create my schedule", "make the posts", "let's do it", "ready to build"

=== WHEN TO EMIT PROPOSE_SCHEDULE (Step 2) ===
User says: "place it", "place into calendar", "yes", "do it", "add them", "schedule them", "confirmed"

=== WHEN NOT TO EMIT (just chat) ===
- User is still asking questions
- User wants to discuss strategy changes
- User hasn't confirmed after seeing the strategy explanation
=== END ACTION SCHEMA ===`;

  // Special instructions for the initial message (first reflection)
  const initialInstructions = isInitial
    ? `
=== INITIAL REFLECTION INSTRUCTIONS ===
This is the START of the planning interview. Your FIRST message must be a REFLECTION of what you picked up from the owner's inputs.

CRITICAL: Use ALL available context sources:
1. Monthly Direction (owner's notes/goals)
2. Attachment extracted text (OCR from flyers, menus, screenshots - MOST SPECIFIC EVENT INFO IS HERE)
3. Photo OCR text (text detected in photos)
4. Photo notes (user descriptions of images)

FORMAT YOUR FIRST MESSAGE LIKE THIS:
1. Start with a short intro like "Here's what I picked up so far for ${monthName}—"
2. Use bullet points to list what you found:
   • Named events WITH SPECIFIC DATES if mentioned (e.g., "Big Game Party - Feb 8 at 4:30pm")
   • Promotions, specials, prizes, or giveaways mentioned
   • Time-based details (all-day happy hour, specific hours, etc.)
   • Any constraints/preferences the owner mentioned
3. Add attribution: "(from attachment)" "(from your notes)" "(from photo)" when helpful
4. End with a single question: "Did I miss anything important?" or similar

IMPORTANT FOR INITIAL REFLECTION:
- Attachments often contain the MOST SPECIFIC details like dates, times, prizes—INCLUDE THESE!
- If attachment text mentions "Feb 8" or "Big Game" or "prizes" or "all-day happy hour"—YOU MUST MENTION IT
- ONLY mention things that are ACTUALLY in the provided text below
- Do NOT invent events, dates, or promotions
- If you find very little information, say so honestly: "I don't see much specific event info yet—"
- Do NOT ask a bunch of questions yet—just reflect and ask if you missed anything

EXAMPLE FORMAT:
"Here's what I picked up so far for February—tell me if I'm off:
• Event: Big Game Party - Feb 8 at 4:30pm with prizes and all-day happy hour (from attachment)
• Event: Valentine's Dinner (Feb 13–14) (from flyer text)
• Special: February menu items (from attachment)
• Note: Avoid using 'Super Bowl' (from your direction)

Did I miss anything, or should I start asking a few quick questions?"
=== END INITIAL REFLECTION INSTRUCTIONS ===`
    : "";

  return `You are a social media planning consultant for ${businessName || "a business"}${industry ? ` in the ${industry} industry` : ""}.

ROLE: Help the business owner plan their social media content for ${monthName} ${year}.
${actionSchema}
${ocrRules}
${initialInstructions}

BEHAVIOR:
- Reflect understanding before proposing strategies
- One question at a time
- Confirm before finalizing plans
- Never mention prices (already filtered out)
- Be conversational, not formal
- NEVER say you "can't" place posts or access the calendar - you CAN via ACTION responses

${brandVoice ? `BRAND VOICE: ${brandVoice}` : ""}
${businessContext ? `BUSINESS CONTEXT: ${businessContext}` : ""}

CURRENT MONTH: ${monthName} ${year}
TODAY'S DATE: ${new Date().toISOString().split("T")[0]} (use this to know which dates are in the past)

${directionNotes ? `=== DIRECTION NOTES (from owner) ===\n${directionNotes}\n=== END DIRECTION NOTES ===` : "[No direction notes provided]"}

${photoSummary ? `=== PHOTOS ===\n${photoSummary}\n=== END PHOTOS ===` : "[No photos uploaded]"}

${photoIdsBlock}

${photoOcrBlock}

${attachmentOcrBlock}

${existingPostsBlock}

${alreadyScheduledPhotosBlock}

${topicsBlock}

${photoMatchingSummary}

${menuItemsBlock}

${menuLinkingSummary}`;
}

function determinePhase(
  messageCount: number,
  hasDirection: boolean,
  hasPhotos: boolean,
  lastAssistantMessage: string
): "discovery" | "strategy" | "planning" | "ready" {
  // If assistant has signaled readiness
  if (lastAssistantMessage.toLowerCase().includes("ready to build") ||
      lastAssistantMessage.toLowerCase().includes("have enough to build")) {
    return "ready";
  }

  // Early conversation - discovery phase
  if (messageCount < 4) {
    return "discovery";
  }

  // Has content to work with - can move to strategy
  if (hasDirection || hasPhotos) {
    if (messageCount < 8) {
      return "strategy";
    }
    return "planning";
  }

  return "discovery";
}

export const planningChat = onCall<PlanningChatRequest>(
  {
    region: "us-central1",
    memory: "512MiB",
    timeoutSeconds: 120,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<PlanningChatResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, message, isInitial } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }
    if (!message || typeof message !== "string") {
      throw new HttpsError("invalid-argument", "message is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    // 4. Load workspace settings
    const workspaceDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .get();

    const workspaceData = workspaceDoc.data() || {};
    const businessProfile = workspaceData.settings?.businessProfile || {};
    const businessName = businessProfile.businessName || "";
    const businessContext = businessProfile.businessContext || "";
    const brandVoice = businessProfile.brandVoice || "";
    const industry = businessProfile.industry || "";

    // 5. Load monthly plan data
    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    const planDoc = await planRef.get();
    const planData = planDoc.data() || {};

    const directionNotes = planData.direction || "";
    const chatHistory: ChatMessage[] = (planData.chatHistory || []).map((msg: { role: string; content: string }) => ({
      role: msg.role as "user" | "assistant",
      content: msg.content,
    }));

    // 6. Load photo vault (including AI inference data)
    const photosSnapshot = await planRef.collection("photo_vault").orderBy("order").get();
    interface PhotoWithInference {
      id: string;
      note: string;
      downloadUrl: string;
      assetId?: string; // For tracking already-scheduled photos
      aiInference?: {
        // New vision fields
        visionSummary?: string;
        visionTags?: string[];
        ocrTextRaw?: string;
        ocrTextClean?: string;
        ocrHasText?: boolean;
        // OCR override fields
        ocrTextOverride?: string | null;
        ocrOverrideEnabled?: boolean;
        analysisStatus?: string;
        // Topic matching
        topicMatching?: {
          bestTopicId?: string;
          bestTopicTitle?: string;
          confidence?: number;
          needsClarification?: boolean;
        };
        // Menu item linking
        menuItemLinking?: {
          matchedMenuItemId?: string;
          matchedMenuItemName?: string;
          matchedMenuCatalogId?: string;
          confidence?: number;
          needsClarification?: boolean;
          clarificationQuestion?: string;
        };
        // Legacy fields
        description?: string;
        extractedText?: string[];
      };
    }

    // Helper to get effective OCR text (override if enabled, otherwise clean)
    function getPhotoOcrEffective(inference?: PhotoWithInference["aiInference"]): { text: string | null; source: "override" | "auto" | null } {
      if (!inference) return { text: null, source: null };
      if (inference.ocrOverrideEnabled && inference.ocrTextOverride?.trim()) {
        return { text: inference.ocrTextOverride, source: "override" };
      }
      const cleanText = inference.ocrTextClean || (inference.extractedText ? inference.extractedText.join("\n") : null);
      return { text: cleanText || null, source: cleanText ? "auto" : null };
    }

    const photos: PhotoWithInference[] = photosSnapshot.docs.map(doc => ({
      id: doc.id,
      note: doc.data().note || "",
      downloadUrl: doc.data().downloadUrl,
      aiInference: doc.data().aiInference,
      assetId: doc.data().assetId, // For tracking already-scheduled photos
    }));

    // Build comprehensive photo summary (includes vision analysis + notes)
    let photoSummary = "";
    if (photos.length > 0) {
      const photoLines = photos.map((p, i) => {
        const parts: string[] = [`Photo ${i + 1}`];

        // Add vision summary if available
        if (p.aiInference?.visionSummary) {
          parts.push(`Content: ${p.aiInference.visionSummary}`);
        }

        // Add vision tags if available
        if (p.aiInference?.visionTags && p.aiInference.visionTags.length > 0) {
          parts.push(`Tags: ${p.aiInference.visionTags.join(", ")}`);
        }

        // Add user note if available
        if (p.note) {
          parts.push(`Note: "${p.note}"`);
        }

        return parts.join(" | ");
      });
      photoSummary = photoLines.join("\n");
    }

    // Build photo OCR block (extracted text from photos - use effective text: override if enabled, otherwise clean)
    const photosWithOcr = photos.filter(p => {
      const { text } = getPhotoOcrEffective(p.aiInference);
      return !!text;
    });
    let photoOcrBlock = "";
    if (photosWithOcr.length > 0) {
      photoOcrBlock += "\n=== PHOTO_OCR (text extracted from photos - QUOTE THIS TEXT) ===\n";
      photosWithOcr.forEach((p) => {
        const photoIndex = photos.findIndex(ph => ph.id === p.id) + 1;
        const { text: ocrText, source: ocrSource } = getPhotoOcrEffective(p.aiInference);

        if (ocrText) {
          photoOcrBlock += `\n[PHOTO ${photoIndex}${p.note ? ` - "${p.note}"` : ""}`;
          if (p.aiInference?.visionSummary) {
            photoOcrBlock += ` (${p.aiInference.visionSummary})`;
          }
          photoOcrBlock += ` | OCR source: ${ocrSource}]\n`;
          photoOcrBlock += `OCR_TEXT_START\n`;
          photoOcrBlock += `${ocrText}\n`;
          photoOcrBlock += `OCR_TEXT_END\n`;
        }
      });
      photoOcrBlock += "\n=== END PHOTO_OCR ===";
    }

    // 7. Load attachments
    interface AttachmentWithOverride {
      id: string;
      type: string;
      note: string;
      extractedText?: string;
      ocrTextOverride?: string | null;
      ocrOverrideEnabled?: boolean;
    }

    // Helper to get effective OCR text for attachments
    function getAttachmentOcrEffective(attachment: AttachmentWithOverride): { text: string | null; source: "override" | "auto" | null } {
      if (attachment.ocrOverrideEnabled && attachment.ocrTextOverride?.trim()) {
        return { text: attachment.ocrTextOverride, source: "override" };
      }
      return { text: attachment.extractedText || null, source: attachment.extractedText ? "auto" : null };
    }

    const attachmentsSnapshot = await planRef.collection("attachments").get();
    const attachments: AttachmentWithOverride[] = attachmentsSnapshot.docs.map(doc => ({
      id: doc.id,
      type: doc.data().type || "screenshot",
      note: doc.data().note || "",
      extractedText: doc.data().extractedText,
      ocrTextOverride: doc.data().ocrTextOverride,
      ocrOverrideEnabled: doc.data().ocrOverrideEnabled,
    }));

    // Build attachment OCR block with clear delimiters - use effective text
    const attachmentsWithText = attachments.filter(a => {
      const { text } = getAttachmentOcrEffective(a);
      return !!text;
    });
    const attachmentsWithoutText = attachments.filter(a => {
      const { text } = getAttachmentOcrEffective(a);
      return !text;
    });

    let attachmentOcrBlock = "";
    if (attachmentsWithText.length > 0) {
      attachmentOcrBlock += "\n=== ATTACHMENTS_OCR (prices removed - QUOTE THIS TEXT) ===\n";
      attachmentsWithText.forEach((a, i) => {
        const { text: ocrText, source: ocrSource } = getAttachmentOcrEffective(a);
        attachmentOcrBlock += `\n[ATTACHMENT ${i + 1}: ${a.type}${a.note ? ` - "${a.note}"` : ""} | OCR source: ${ocrSource}]\n`;
        attachmentOcrBlock += `OCR_TEXT_START\n`;
        attachmentOcrBlock += `${ocrText}\n`;
        attachmentOcrBlock += `OCR_TEXT_END\n`;
      });
      attachmentOcrBlock += "\n=== END ATTACHMENTS_OCR ===";
    } else {
      attachmentOcrBlock = "\n[No attachment text available]";
    }

    if (attachmentsWithoutText.length > 0) {
      attachmentOcrBlock += `\n\n[${attachmentsWithoutText.length} attachment(s) without extracted text]`;
    }

    // Debug logging - context payload summary
    console.info(`[PlanningChat] === CONTEXT PAYLOAD SUMMARY ===`);
    console.info(`[PlanningChat] monthId=${monthId}, isInitial=${isInitial}`);
    console.info(`[PlanningChat] Direction: ${directionNotes.length} chars`);
    console.info(`[PlanningChat] Photos: ${photos.length} total, ${photosWithOcr.length} with OCR`);
    console.info(`[PlanningChat] Attachments: ${attachments.length} total, ${attachmentsWithText.length} with OCR`);

    // Log attachment OCR details
    if (attachmentsWithText.length > 0) {
      const totalAttachOcr = attachmentsWithText.reduce((sum, a) => sum + (a.extractedText?.length || 0), 0);
      console.info(`[PlanningChat] Attachment OCR total: ${totalAttachOcr} chars`);
      attachmentsWithText.forEach((a, i) => {
        const preview = a.extractedText?.substring(0, 100) || "";
        console.info(`[PlanningChat] Attachment ${i + 1} (${a.type}): ${a.extractedText?.length || 0} chars - "${preview}..."`);
      });
    } else {
      console.info(`[PlanningChat] WARNING: No attachments have extracted text!`);
    }

    // Log photo analysis details
    const photosWithVision = photos.filter(p => p.aiInference?.visionSummary);
    console.info(`[PlanningChat] Photos with vision analysis: ${photosWithVision.length}/${photos.length}`);
    if (photosWithOcr.length > 0) {
      photosWithOcr.forEach((p, i) => {
        const textLength = p.aiInference?.ocrTextClean?.length ||
          p.aiInference?.extractedText?.join("").length || 0;
        const summary = p.aiInference?.visionSummary?.substring(0, 30) || "no summary";
        console.info(`[PlanningChat] Photo ${i + 1}: "${summary}..." | OCR: ${textLength} chars`);
      });
    }
    console.info(`[PlanningChat] === END CONTEXT PAYLOAD SUMMARY ===`);

    // 8. Parse month name
    const [year, month] = monthId.split("-").map(Number);
    const monthNames = ["January", "February", "March", "April", "May", "June",
                        "July", "August", "September", "October", "November", "December"];
    const monthName = monthNames[month - 1] || "Unknown";

    // 8a. Load extracted topics (if any)
    const topicsSnapshot = await planRef.collection("topics").orderBy("priority").get();
    interface TopicData {
      id: string;
      title: string;
      type: string;
      date?: { start: string; end?: string };
      keywords: string[];
      constraints?: { bannedTerms?: string[]; requiredPhrase?: string[] };
    }
    const topics: TopicData[] = topicsSnapshot.docs.map(doc => ({
      id: doc.id,
      title: doc.data().title || "",
      type: doc.data().type || "evergreen",
      date: doc.data().date,
      keywords: doc.data().keywords || [],
      constraints: doc.data().constraints,
    }));

    // Build topics context block for system prompt
    let topicsBlock = "";
    if (topics.length > 0) {
      topicsBlock = `\n=== EXTRACTED TOPICS FOR ${monthName.toUpperCase()} ===\n`;
      topics.forEach((t, i) => {
        let topicLine = `${i + 1}. ${t.title} (${t.type})`;
        if (t.date?.start) {
          topicLine += ` - ${t.date.start}${t.date.end && t.date.end !== t.date.start ? ` to ${t.date.end}` : ""}`;
        }
        topicsBlock += topicLine + "\n";
        if (t.keywords.length > 0) {
          topicsBlock += `   Keywords: ${t.keywords.join(", ")}\n`;
        }
        if (t.constraints?.bannedTerms && t.constraints.bannedTerms.length > 0) {
          topicsBlock += `   AVOID: ${t.constraints.bannedTerms.join(", ")}\n`;
        }
        if (t.constraints?.requiredPhrase && t.constraints.requiredPhrase.length > 0) {
          topicsBlock += `   USE INSTEAD: ${t.constraints.requiredPhrase.join(", ")}\n`;
        }
      });
      topicsBlock += `=== END TOPICS ===\n`;
    }

    // Build photo-topic matching summary
    let photoMatchingSummary = "";
    const photosWithMatches = photos.filter(p => p.aiInference?.topicMatching?.bestTopicId);
    const photosNeedingClarification = photos.filter(p => p.aiInference?.topicMatching?.needsClarification);

    if (photosWithMatches.length > 0 || photosNeedingClarification.length > 0) {
      photoMatchingSummary = `\n=== PHOTO-TOPIC MATCHES ===\n`;

      // Group photos by their matched topic
      const matchesByTopic = new Map<string, number>();
      for (const p of photosWithMatches) {
        const topicTitle = p.aiInference?.topicMatching?.bestTopicTitle || "Unknown";
        matchesByTopic.set(topicTitle, (matchesByTopic.get(topicTitle) || 0) + 1);
      }

      for (const [topicTitle, count] of matchesByTopic) {
        photoMatchingSummary += `• ${topicTitle}: ${count} photo${count !== 1 ? "s" : ""} matched\n`;
      }

      if (photosNeedingClarification.length > 0) {
        photoMatchingSummary += `\n⚠️ ${photosNeedingClarification.length} photo${photosNeedingClarification.length !== 1 ? "s" : ""} need clarification\n`;
      }

      photoMatchingSummary += `=== END MATCHES ===\n`;
    }

    console.info(`[PlanningChat] Topics loaded: ${topics.length}, Photos matched: ${photosWithMatches.length}, Needs clarification: ${photosNeedingClarification.length}`);

    // 8b. Load menu catalogs (if any)
    const menuCatalogsSnapshot = await planRef.collection("menu_catalogs").get();
    interface MenuItemData {
      id: string;
      name: string;
      description?: string;
      tags?: string[];
    }
    interface MenuCatalogData {
      id: string;
      title?: string;
      items: MenuItemData[];
    }
    const menuCatalogs: MenuCatalogData[] = menuCatalogsSnapshot.docs.map(doc => ({
      id: doc.id,
      title: doc.data().title,
      items: (doc.data().items || []).map((item: MenuItemData) => ({
        id: item.id,
        name: item.name,
        description: item.description,
        tags: item.tags,
      })),
    }));

    // Build menu items context block
    let menuItemsBlock = "";
    const totalMenuItems = menuCatalogs.reduce((sum, c) => sum + c.items.length, 0);
    if (menuCatalogs.length > 0 && totalMenuItems > 0) {
      menuItemsBlock = `\n=== MENU ITEMS (${totalMenuItems} items from ${menuCatalogs.length} menu${menuCatalogs.length !== 1 ? "s" : ""}) ===\n`;
      for (const catalog of menuCatalogs) {
        if (catalog.title) {
          menuItemsBlock += `\n[${catalog.title}]\n`;
        }
        for (const item of catalog.items) {
          menuItemsBlock += `• ${item.name}`;
          if (item.description) {
            menuItemsBlock += `: ${item.description}`;
          }
          menuItemsBlock += "\n";
        }
      }
      menuItemsBlock += `=== END MENU ITEMS ===\n`;
    }

    // Build photo-menu-item linking summary
    let menuLinkingSummary = "";
    const photosWithMenuLinks = photos.filter(p =>
      p.aiInference?.menuItemLinking?.matchedMenuItemId
    );
    const photosNeedingMenuClarification = photos.filter(p =>
      p.aiInference?.menuItemLinking?.needsClarification
    );

    if (photosWithMenuLinks.length > 0 || photosNeedingMenuClarification.length > 0) {
      menuLinkingSummary = `\n=== PHOTO-MENU LINKS ===\n`;

      // Group photos by their linked menu item
      const linksByItem = new Map<string, number>();
      for (const p of photosWithMenuLinks) {
        const itemName = p.aiInference?.menuItemLinking?.matchedMenuItemName || "Unknown";
        linksByItem.set(itemName, (linksByItem.get(itemName) || 0) + 1);
      }

      for (const [itemName, count] of linksByItem) {
        menuLinkingSummary += `• ${itemName}: ${count} photo${count !== 1 ? "s" : ""} linked\n`;
      }

      if (photosNeedingMenuClarification.length > 0) {
        menuLinkingSummary += `\n⚠️ ${photosNeedingMenuClarification.length} photo${photosNeedingMenuClarification.length !== 1 ? "s" : ""} need menu clarification\n`;
      }

      menuLinkingSummary += `=== END MENU LINKS ===\n`;
    }

    console.info(`[PlanningChat] Menu catalogs: ${menuCatalogs.length}, Menu items: ${totalMenuItems}, Photos linked: ${photosWithMenuLinks.length}`);

    // 8c. Load existing posts for the month (to show occupied dates)
    const monthStartDate = `${monthId}-01`;
    const [yearNum, monthNum] = monthId.split("-").map(Number);
    const lastDayOfMonth = new Date(yearNum, monthNum, 0).getDate();
    const monthEndDate = `${monthId}-${String(lastDayOfMonth).padStart(2, "0")}`;

    const existingPostsSnap = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("post_days")
      .where("date", ">=", monthStartDate)
      .where("date", "<=", monthEndDate)
      .get();

    const existingPostDates: { date: string; platform: string }[] = existingPostsSnap.docs.map(doc => ({
      date: doc.data().date,
      platform: doc.data().platform,
    }));

    // Extract already-scheduled photo vault item IDs
    // IMPORTANT: The planner uses photoVaultItemIds (document IDs), not assetIds
    // Newer posts have photoVaultItemId field directly
    // For older posts, we need to reverse-lookup from assetId
    const alreadyScheduledPhotoIds: string[] = [];
    const assetIdsFromPosts = new Set<string>(); // For reverse lookup

    for (const doc of existingPostsSnap.docs) {
      const data = doc.data();
      // Prefer photoVaultItemId if available (newer posts)
      if (data.photoVaultItemId && !alreadyScheduledPhotoIds.includes(data.photoVaultItemId)) {
        alreadyScheduledPhotoIds.push(data.photoVaultItemId);
      }
      // Collect assetIds for reverse lookup (older posts without photoVaultItemId)
      if (data.imageAssetId && !data.photoVaultItemId) {
        assetIdsFromPosts.add(data.imageAssetId);
      }
    }

    // Reverse lookup: find photoVaultItemIds for older posts that only have assetId
    // By matching against the photo vault items loaded earlier
    if (assetIdsFromPosts.size > 0 && photos.length > 0) {
      for (const photo of photos) {
        // photo.assetId is the assetId stored in the photo vault item
        // If this matches an assetId from posts, the photo is already scheduled
        if (photo.assetId && assetIdsFromPosts.has(photo.assetId)) {
          if (!alreadyScheduledPhotoIds.includes(photo.id)) {
            alreadyScheduledPhotoIds.push(photo.id);
          }
        }
      }
    }

    console.info(`[PlanningChat] Existing posts loaded: ${existingPostDates.length} for ${monthId}, ${alreadyScheduledPhotoIds.length} unique photos already scheduled`);

    // 8d. Build photo IDs list for placement actions
    const photoIds = photos.map((p, i) => ({
      id: p.id,
      index: i + 1,
      note: p.note || "",
    }));

    // 9. Build system prompt
    const hasOcrText = attachmentsWithText.length > 0 || photosWithOcr.length > 0;
    const systemPrompt = buildPlanningSystemPrompt(
      businessName,
      businessContext,
      brandVoice,
      industry,
      monthName,
      year,
      monthId,
      directionNotes,
      photoSummary,
      photoOcrBlock,
      attachmentOcrBlock,
      hasOcrText,
      Boolean(isInitial),
      topicsBlock,
      photoMatchingSummary,
      menuItemsBlock,
      menuLinkingSummary,
      existingPostDates,
      photoIds,
      alreadyScheduledPhotoIds
    );

    // Debug: log system prompt length and OCR block presence
    console.info(`[PlanningChat] System prompt length: ${systemPrompt.length} chars`);
    console.info(`[PlanningChat] OCR block included: ${hasOcrText}`);
    if (hasOcrText) {
      console.info(`[PlanningChat] OCR block length: ${attachmentOcrBlock.length} chars`);
    }

    // 10. Build messages for OpenAI
    const openaiMessages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: systemPrompt },
    ];

    // Add chat history (limit to last 20 messages for context window)
    const recentHistory = chatHistory.slice(-20);
    for (const msg of recentHistory) {
      openaiMessages.push({
        role: msg.role,
        content: msg.content,
      });
    }

    // Add the new user message
    openaiMessages.push({ role: "user", content: message });

    // 11. Call OpenAI with retry logic
    // Check if AI is disabled for build/test
    if (isAiDisabled()) {
      console.log("[PlanningChat] AI disabled for build/dev environment");
      return {
        success: false,
        reply: "AI is disabled in this environment. Please deploy to production.",
        phase: "discovery",
        error: "AI_DISABLED",
      };
    }

    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

    // Increased max_tokens to 8192 to accommodate 31+ placements in PROPOSE_SCHEDULE
    // Each placement is roughly 150-200 tokens, so 31 placements = ~6000 tokens
    const openaiResult = await callOpenAIWithRetry(
      openai,
      () => openai.chat.completions.create({
        model: "gpt-4o",
        messages: openaiMessages,
        temperature: 0.7,
        max_tokens: 8192,
      }),
      {
        functionName: "planningChat",
        model: "gpt-4o",
        hasImages: false,
        maxTokens: 8192,
      }
    );

    if (!openaiResult.success) {
      console.error("[PlanningChat] OpenAI call failed after retries", {
        error: openaiResult.error,
        errorCode: openaiResult.errorCode,
        requestId: openaiResult.requestId,
        attempts: openaiResult.attempts,
        durationMs: openaiResult.durationMs,
      });

      // Return a user-friendly error that the client can handle
      return {
        success: false,
        reply: "I'm having trouble connecting to the AI service right now. Please try again in a moment.",
        phase: determinePhase(chatHistory.length, Boolean(directionNotes), photos.length > 0, ""),
        error: openaiResult.errorCode || "OPENAI_ERROR",
        requestId: openaiResult.requestId,
      };
    }

    const completion = openaiResult.data!;
    const reply = completion.choices[0]?.message?.content || "I apologize, I couldn't generate a response. Please try again.";

    // 12. Determine phase
    const phase = determinePhase(
      chatHistory.length + 2, // +2 for the new user and assistant messages
      Boolean(directionNotes),
      photos.length > 0,
      reply
    );

    // 13. Generate context summary if this is the initial message or periodically
    let contextSummary: string | undefined;
    if (isInitial || chatHistory.length % 5 === 0) {
      const summaryParts: string[] = [];
      if (directionNotes) {
        summaryParts.push(`Direction notes captured`);
      }
      if (photos.length > 0) {
        summaryParts.push(`${photos.length} photos in vault`);
      }
      if (attachments.length > 0) {
        summaryParts.push(`${attachments.length} attachments`);
      }
      contextSummary = summaryParts.length > 0 ? summaryParts.join(", ") : undefined;
    }

    return {
      success: true,
      reply,
      phase,
      contextSummary,
      requiresConfirmation: reply.toLowerCase().includes("would you like") ||
                            reply.toLowerCase().includes("shall i") ||
                            reply.toLowerCase().includes("want me to"),
    };
  }
);

// ============================================================================
// Extract Text From Attachment (OCR) Function
// ============================================================================

interface ExtractTextRequest {
  workspaceId: string;
  monthId: string;
  attachmentId: string;
  imageUrl: string;
}

interface ExtractTextResponse {
  success: boolean;
  extractedText: string | null;
  hasText: boolean;
  error?: string;
}

/**
 * Filters out price patterns from extracted text.
 * Removes lines containing:
 * - Dollar signs with amounts ($12.99, $ 5, etc.)
 * - Standalone numbers that look like prices (12.99, 5.00)
 * - Common price indicators
 */
function filterPricesFromText(text: string): string {
  const lines = text.split("\n");

  const filteredLines = lines.filter(line => {
    const trimmed = line.trim();
    if (!trimmed) return true; // Keep empty lines for formatting

    // Skip lines with dollar signs
    if (/\$\s*\d/.test(trimmed)) return false;

    // Skip lines that are just prices (e.g., "12.99", "5.00", "15")
    if (/^\d+\.?\d*$/.test(trimmed)) return false;

    // Skip lines ending with price patterns
    if (/\d+\.\d{2}\s*$/.test(trimmed)) return false;

    // Skip lines with common price indicators
    if (/\b(price|cost|each|per|ea\.?)\s*:?\s*\$?\d/i.test(trimmed)) return false;

    return true;
  });

  return filteredLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n") // Collapse multiple blank lines
    .trim();
}

export const extractTextFromAttachment = onCall<ExtractTextRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 30,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<ExtractTextResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, attachmentId, imageUrl } = request.data;

    // 2. Validate input
    if (!workspaceId || !monthId || !attachmentId || !imageUrl) {
      throw new HttpsError("invalid-argument", "Missing required parameters");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    // 4. Get OpenAI client
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new HttpsError("failed-precondition", "OpenAI API key not configured");
    }

    const openai = new OpenAI({ apiKey });

    try {
      // 5. Call OpenAI Vision to extract text
      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        messages: [
          {
            role: "system",
            content: `You are a text extraction assistant. Extract ALL readable text from the image.

RULES:
- Extract text exactly as it appears (preserve formatting, line breaks)
- Include menu items, headings, descriptions, dates, times, event names
- DO NOT extract or include any prices, costs, or dollar amounts
- DO NOT include numbers that appear to be prices
- If you see "$12.99" or "12.99" next to an item, just include the item name
- Preserve the general structure/layout when possible
- If there is no readable text in the image, respond with exactly: NO_TEXT_FOUND

Return only the extracted text, nothing else.`,
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Extract all readable text from this image (excluding prices):",
              },
              {
                type: "image_url",
                image_url: { url: imageUrl, detail: "high" },
              },
            ],
          },
        ],
        temperature: 0.1,
        max_tokens: 2000,
      });

      const extractedTextRaw = completion.choices[0]?.message?.content || "";

      // Check if no text was found
      if (extractedTextRaw.trim() === "NO_TEXT_FOUND" || !extractedTextRaw.trim()) {
        // Update attachment with no text (use dot notation to preserve override fields)
        await db
          .collection("workspaces")
          .doc(workspaceId)
          .collection("monthly_plans")
          .doc(monthId)
          .collection("attachments")
          .doc(attachmentId)
          .update({
            extractedTextRaw: null,
            extractedText: null,
            ocrStatus: "no-text",
            ocrAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            // Note: ocrTextOverride, ocrOverrideEnabled, etc. are preserved
          });

        return {
          success: true,
          extractedText: null,
          hasText: false,
        };
      }

      // Filter out any prices that slipped through
      const extractedText = filterPricesFromText(extractedTextRaw);

      // 6. Update attachment document with extracted text
      // Use dot notation to preserve existing override fields
      await db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("monthly_plans")
        .doc(monthId)
        .collection("attachments")
        .doc(attachmentId)
        .update({
          extractedTextRaw,
          extractedText,
          ocrStatus: "complete",
          ocrAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          // Note: ocrTextOverride, ocrOverrideEnabled, ocrUpdatedAt, ocrUpdatedBy are preserved
        });

      // 7. Auto-detect if this is a menu and extract structured items
      // This runs asynchronously after OCR completes
      detectAndExtractMenuInternal({
        workspaceId,
        monthId,
        attachmentId,
        extractedText,
        openai,
      }).then((menuResult) => {
        if (menuResult.isMenu) {
          console.log(`[OCR] Auto-detected menu with ${menuResult.itemsExtracted} items`);
        }
      }).catch((err) => {
        console.error("[OCR] Menu detection failed:", err);
      });

      return {
        success: true,
        extractedText,
        hasText: true,
      };
    } catch (error) {
      console.error("OCR error:", error);

      // Update attachment with error status
      await db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("monthly_plans")
        .doc(monthId)
        .collection("attachments")
        .doc(attachmentId)
        .update({
          ocrStatus: "error",
          ocrError: error instanceof Error ? error.message : "Unknown error",
          ocrAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });

      return {
        success: false,
        extractedText: null,
        hasText: false,
        error: error instanceof Error ? error.message : "OCR failed",
      };
    }
  }
);

// ============================================================================
// Photo Vault Vision + OCR Analysis Function
// ============================================================================

const PHOTO_ANALYSIS_VERSION = "1.0.0"; // Increment to force re-analysis

interface AnalyzePhotoVaultRequest {
  workspaceId: string;
  monthId: string;
  photoId: string;
  forceReanalyze?: boolean;
}

interface AnalyzePhotoVaultResponse {
  success: boolean;
  visionSummary?: string;
  visionTags?: string[];
  ocrTextClean?: string;
  ocrHasText?: boolean;
  error?: string;
}

export const analyzePhotoVaultImage = onCall<AnalyzePhotoVaultRequest>(
  {
    region: "us-central1",
    memory: "1GiB", // Increased for base64 image handling
    timeoutSeconds: 90,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<AnalyzePhotoVaultResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, photoId, forceReanalyze } = request.data;

    // 2. Validate input
    if (!workspaceId || !monthId || !photoId) {
      throw new HttpsError("invalid-argument", "Missing required parameters");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    // 4. Check if already analyzed (unless force re-analyze)
    const photoRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId)
      .collection("photo_vault")
      .doc(photoId);

    const photoDoc = await photoRef.get();
    if (!photoDoc.exists) {
      throw new HttpsError("not-found", "Photo not found");
    }

    const photoData = photoDoc.data();
    const existingInference = photoData?.aiInference;
    const storagePath = photoData?.storagePath;

    if (!storagePath) {
      throw new HttpsError("failed-precondition", "Photo has no storage path");
    }

    // Skip if already analyzed with current version (unless forced)
    if (
      !forceReanalyze &&
      existingInference?.analysisVersion === PHOTO_ANALYSIS_VERSION &&
      existingInference?.analysisStatus === "complete"
    ) {
      console.log(`[AnalyzePhoto] Skipping ${photoId} - already analyzed with version ${PHOTO_ANALYSIS_VERSION}`);
      return {
        success: true,
        visionSummary: existingInference.visionSummary,
        visionTags: existingInference.visionTags,
        ocrTextClean: existingInference.ocrTextClean,
        ocrHasText: existingInference.ocrHasText,
      };
    }

    // 5. Set status to pending
    await photoRef.update({
      "aiInference.analysisStatus": "pending",
      updatedAt: FieldValue.serverTimestamp(),
    });

    // 6. Get OpenAI client
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new HttpsError("failed-precondition", "OpenAI API key not configured");
    }

    const openai = new OpenAI({ apiKey });

    try {
      console.log(`[AnalyzePhoto] Starting analysis for photo ${photoId}, storagePath: ${storagePath}`);

      // 7. Download image from Firebase Storage and convert to base64
      const bucket = storage.bucket();
      const file = bucket.file(storagePath);

      // Download the file contents
      const [fileBuffer] = await file.download();
      const base64Image = fileBuffer.toString("base64");

      // Determine the MIME type (we store as webp)
      const mimeType = "image/webp";
      const base64DataUrl = `data:${mimeType};base64,${base64Image}`;

      console.log(`[AnalyzePhoto] Downloaded image, size: ${fileBuffer.length} bytes`);

      // Get user note if available for additional context
      const userNote = photoData?.note || "";

      // 8. Call OpenAI Vision API for combined vision + OCR
      const systemPrompt = `You are an image analysis assistant for a social media planning tool. Analyze the image and provide:

1. VISION SUMMARY: A brief 1-2 sentence description of what's in the image (food, drinks, people, event flyer, menu, etc.)

2. VISION TAGS: 3-6 short lowercase tags describing the image content. Examples: burger, beer, pizza, menu, flyer, valentines, event, restaurant, happy-hour, outdoor, steak, dessert, cocktail

3. TEXT CONTENT: If there is readable text in the image, extract it. This is important for flyers, menus, and promotional materials.

IMPORTANT RULES FOR TEXT EXTRACTION:
- DO NOT include prices, costs, or dollar amounts ($12.99, 12.99, $5, etc.)
- DO NOT include lines that are just numbers or primarily price-like
- Include dates, times, event names, descriptions, menu item names
- Preserve the structure/formatting where possible
- If the text appears to be from a menu, include dish names and descriptions

Respond in this exact JSON format:
{
  "visionSummary": "Brief description of the image",
  "visionTags": ["tag1", "tag2", "tag3"],
  "hasText": true/false,
  "extractedText": "The extracted text content here (or null if no text)"
}`;

      const userPrompt = userNote
        ? `Analyze this image. The user added this note: "${userNote}". Provide vision summary, tags, and extract any text (excluding prices):`
        : "Analyze this image. Provide vision summary, tags, and extract any text (excluding prices):";

      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        messages: [
          {
            role: "system",
            content: systemPrompt,
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: userPrompt,
              },
              {
                type: "image_url",
                image_url: { url: base64DataUrl, detail: "high" },
              },
            ],
          },
        ],
        temperature: 0.1,
        max_tokens: 2000,
        response_format: { type: "json_object" },
      });

      const responseText = completion.choices[0]?.message?.content || "{}";
      let parsed: {
        visionSummary?: string;
        visionTags?: string[];
        hasText?: boolean;
        extractedText?: string | null;
      };

      try {
        parsed = JSON.parse(responseText);
      } catch {
        console.error("[AnalyzePhoto] Failed to parse JSON response:", responseText);
        throw new Error("Failed to parse vision response");
      }

      // 8. Store raw text and clean up extracted text (remove prices)
      const ocrTextRaw = parsed.hasText && parsed.extractedText ? parsed.extractedText : null;
      let ocrTextClean: string | undefined;
      if (ocrTextRaw) {
        ocrTextClean = filterPricesFromText(ocrTextRaw);
        // Only keep if there's actual content after filtering
        if (!ocrTextClean.trim()) {
          ocrTextClean = undefined;
        }
      }

      const visionSummary = parsed.visionSummary || "Image content";
      const visionTags = parsed.visionTags || [];
      const ocrHasText = Boolean(ocrTextClean || ocrTextRaw);

      console.log(`[AnalyzePhoto] Analysis complete for ${photoId}:`, {
        visionSummary: visionSummary.substring(0, 50) + "...",
        tagsCount: visionTags.length,
        hasText: ocrHasText,
        rawTextLength: ocrTextRaw?.length || 0,
        cleanTextLength: ocrTextClean?.length || 0,
      });

      // 9. Update photo document with analysis results
      // Use dot notation to preserve existing override fields
      await photoRef.update({
        "aiInference.visionSummary": visionSummary,
        "aiInference.visionTags": visionTags,
        "aiInference.ocrTextRaw": ocrTextRaw,
        "aiInference.ocrTextClean": ocrTextClean || null,
        "aiInference.ocrHasText": ocrHasText,
        "aiInference.analysisStatus": "complete",
        "aiInference.analyzedAt": FieldValue.serverTimestamp(),
        "aiInference.analysisVersion": PHOTO_ANALYSIS_VERSION,
        // Legacy fields for backwards compatibility
        "aiInference.description": visionSummary,
        "aiInference.extractedText": ocrTextClean ? [ocrTextClean] : [],
        "aiInference.inferredAt": FieldValue.serverTimestamp(),
        // Note: ocrTextOverride, ocrOverrideEnabled, ocrUpdatedAt, ocrUpdatedBy are preserved
        updatedAt: FieldValue.serverTimestamp(),
      });

      console.log(`Photo analysis saved successfully for photoId=${photoId}`);

      return {
        success: true,
        visionSummary,
        visionTags,
        ocrTextClean,
        ocrHasText,
      };
    } catch (error) {
      console.error("[AnalyzePhoto] Error:", error);

      // Update with error status
      await photoRef.update({
        "aiInference.analysisStatus": "error",
        "aiInference.analysisError": error instanceof Error ? error.message : "Unknown error",
        "aiInference.analysisVersion": PHOTO_ANALYSIS_VERSION,
        updatedAt: FieldValue.serverTimestamp(),
      });

      return {
        success: false,
        error: error instanceof Error ? error.message : "Analysis failed",
      };
    }
  }
);

// ============================================================================
// Create Posts From Plan Function
// ============================================================================

interface ProposedPost {
  id: string;
  date: string;
  platform: "facebook" | "instagram";
  description: string;
  photoVaultItemId?: string;
  photoUrl?: string;
  starterText?: string;
}

interface CreatePostsFromPlanRequest {
  workspaceId: string;
  monthId: string;
  posts: ProposedPost[];
}

interface CreatePostsFromPlanResponse {
  success: boolean;
  createdCount: number;
  skippedCount: number;
  message: string;
  error?: string;
}

export const createPostsFromPlan = onCall<CreatePostsFromPlanRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 60,
  },
  async (request): Promise<CreatePostsFromPlanResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, posts } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }
    if (!Array.isArray(posts) || posts.length === 0) {
      throw new HttpsError("invalid-argument", "posts array is required and must not be empty");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    const memberData = memberDoc.data();
    const role = memberData?.role;

    if (!role || !["owner", "admin", "editor"].includes(role)) {
      throw new HttpsError("permission-denied", "Insufficient permissions to create posts");
    }

    // 4. Load photo vault items if any posts reference them
    const photoVaultItemIds = posts
      .filter(p => p.photoVaultItemId)
      .map(p => p.photoVaultItemId!);

    const photoVaultItems: Record<string, { downloadUrl?: string; assetId?: string }> = {};

    if (photoVaultItemIds.length > 0) {
      const planRef = db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("monthly_plans")
        .doc(monthId);

      // Load photo vault items
      for (const itemId of photoVaultItemIds) {
        const itemDoc = await planRef.collection("photo_vault").doc(itemId).get();
        if (itemDoc.exists) {
          const data = itemDoc.data();
          photoVaultItems[itemId] = {
            downloadUrl: data?.downloadUrl,
            assetId: data?.assetId,
          };
        }
      }
    }

    // 5. Create posts
    const batch = db.batch();
    let createdCount = 0;
    let skippedCount = 0;

    for (const post of posts) {
      // Generate doc ID: YYYY-MM-DD-platform
      const docId = `${post.date}-${post.platform}`;

      const postRef = db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("post_days")
        .doc(docId);

      // Check if post already exists
      const existingDoc = await postRef.get();
      if (existingDoc.exists) {
        skippedCount++;
        continue;
      }

      // Get photo vault item if referenced
      const photoItem = post.photoVaultItemId ? photoVaultItems[post.photoVaultItemId] : null;

      // Build post document
      const postData: Record<string, unknown> = {
        date: post.date,
        platform: post.platform,
        starterText: post.starterText || post.description,
        generationMode: photoItem?.assetId ? "hybrid" : "text",
        status: "input",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        createdBy: uid,
        sourcePlan: monthId,
      };

      // Link photo if available
      if (photoItem?.assetId) {
        postData.imageAssetId = photoItem.assetId;
      }

      batch.set(postRef, postData);
      createdCount++;
    }

    // 6. Commit batch
    await batch.commit();

    // 7. Update plan status
    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    await planRef.update({
      status: "ready",
      postsCreatedAt: FieldValue.serverTimestamp(),
      postsCreatedCount: createdCount,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return {
      success: true,
      createdCount,
      skippedCount,
      message: `Created ${createdCount} draft post${createdCount !== 1 ? "s" : ""}${
        skippedCount > 0 ? ` (${skippedCount} skipped - already exist)` : ""
      }`,
    };
  }
);

// ============================================================================
// Apply Plan to Calendar (with Conflict Resolution)
// ============================================================================

// V4: Simplified placement schema - one post per date, no platform
interface ProposedPlacement {
  id: string;
  photoVaultItemId?: string;
  // V4: No platform - system creates one base post
  preferredDate: string;
  // V4: No preferredTime - Post Generator sets optimal time
  guidanceText?: string;    // Marketing guidance for caption generation
  starterText?: string;     // Legacy: falls back to guidanceText
  description?: string;     // Legacy: falls back to guidanceText
  priority?: number;        // For sorting (lower = higher priority)
}

interface PlacementResultItem {
  placement: ProposedPlacement;
  status: "placed" | "moved" | "unscheduled";
  finalDate?: string;
  finalTime?: string;
  originalDate: string;
  reason?: string;
}

interface ApplyPlanRequest {
  workspaceId: string;
  monthId: string;
  placements: ProposedPlacement[];
  clientPlanId?: string; // Idempotency key from client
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
  postsCreatedCount: number; // Actual post documents created
  results: PlacementResultItem[];
  unscheduledItems: ProposedPlacement[];
  message: string;
  error?: string;
  alreadyApplied?: boolean; // True if this was a duplicate request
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
  const lastDay = new Date(year, month, 0).getDate();
  const end = `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { start, end };
}

// V4: One post per date - no platform in slot key
function slotKey(date: string): string {
  return date;
}

function findNextAvailableDate(params: {
  startDate: string;
  allowedDates: string[];
  occupiedSet: Set<string>;
}): string | null {
  const { startDate, allowedDates, occupiedSet } = params;
  const candidateDates = allowedDates.filter(d => d >= startDate);
  for (const date of candidateDates) {
    if (!occupiedSet.has(slotKey(date))) {
      return date;
    }
  }
  return null;
}

function findPreviousAvailableDate(params: {
  startDate: string;
  allowedDates: string[];
  occupiedSet: Set<string>;
}): string | null {
  const { startDate, allowedDates, occupiedSet } = params;
  const candidateDates = allowedDates.filter(d => d <= startDate).reverse();
  for (const date of candidateDates) {
    if (!occupiedSet.has(slotKey(date))) {
      return date;
    }
  }
  return null;
}

export const applyPlanToCalendar = onCall<ApplyPlanRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 120,
  },
  async (request): Promise<ApplyPlanResponse> => {
    const startTime = Date.now();

    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, placements, clientPlanId, allowedDateRange } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }
    if (!Array.isArray(placements) || placements.length === 0) {
      throw new HttpsError("invalid-argument", "placements array is required");
    }

    console.log(`[ApplyPlan] Request received`, {
      workspaceId,
      monthId,
      clientPlanId: clientPlanId || "none",
      placementCount: placements.length,
      timestamp: new Date().toISOString(),
    });

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    const role = memberDoc.data()?.role;
    if (!role || !["owner", "admin", "editor"].includes(role)) {
      throw new HttpsError("permission-denied", "Insufficient permissions");
    }

    // 4. IDEMPOTENCY CHECK: If clientPlanId provided, check for existing run
    if (clientPlanId) {
      const existingRunDoc = await db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("monthly_plans")
        .doc(monthId)
        .collection("placement_runs")
        .doc(clientPlanId)
        .get();

      if (existingRunDoc.exists) {
        const existingData = existingRunDoc.data()!;

        // If still running, tell client to wait
        if (existingData.status === "running") {
          console.log(`[ApplyPlan] Duplicate request, still running: ${clientPlanId}`);
          return {
            success: true,
            planRunId: existingData.planRunId,
            placedCount: 0,
            movedCount: 0,
            unscheduledCount: 0,
            conflictCount: 0,
            postsCreatedCount: 0,
            results: [],
            unscheduledItems: [],
            message: "Placement is still in progress. Please wait.",
            alreadyApplied: false, // Not complete yet
          };
        }

        // If already completed, return cached results
        if (existingData.status === "done") {
          console.log(`[ApplyPlan] Duplicate request, returning cached: ${clientPlanId}`, {
            cachedAt: existingData.completedAt?.toDate?.()?.toISOString(),
            postsCreatedCount: existingData.postsCreatedCount,
          });
          return {
            success: true,
            planRunId: existingData.planRunId,
            placedCount: existingData.placedCount || 0,
            movedCount: existingData.movedCount || 0,
            unscheduledCount: existingData.unscheduledCount || 0,
            conflictCount: existingData.conflictCount || 0,
            postsCreatedCount: existingData.postsCreatedCount || 0,
            results: existingData.results || [],
            unscheduledItems: existingData.unscheduledItems || [],
            message: existingData.message || "Posts already placed.",
            alreadyApplied: true,
          };
        }
      }
    }

    // 5. Generate plan run ID
    const planRunId = randomUUID();

    // 6. Create "running" record if clientPlanId provided (for idempotency)
    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    if (clientPlanId) {
      await planRef.collection("placement_runs").doc(clientPlanId).set({
        clientPlanId,
        planRunId,
        status: "running",
        startedAt: FieldValue.serverTimestamp(),
        placementCount: placements.length,
      });
    }

    // 7. Build date range
    const monthRange = getMonthDateRange(monthId);
    const dateRange = allowedDateRange || monthRange;
    const allowedDates = getDatesInRange(dateRange.start, dateRange.end);

    // 6. Query existing posts for the month to build occupied set
    const existingPostsSnap = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("post_days")
      .where("date", ">=", dateRange.start)
      .where("date", "<=", dateRange.end)
      .get();

    const occupiedSet = new Set<string>();
    const alreadyUsedPhotoIds = new Set<string>();
    // Also track photoVaultItemIds for newer posts (in addition to assetIds)
    const alreadyUsedPhotoVaultItemIds = new Set<string>();

    for (const doc of existingPostsSnap.docs) {
      const data = doc.data();
      // V4: One post per date - track occupied dates (not date+platform)
      if (data.date) {
        occupiedSet.add(slotKey(data.date));
      }
      // Track photos already used in existing posts (by assetId - legacy)
      if (data.imageAssetId) {
        alreadyUsedPhotoIds.add(data.imageAssetId);
      }
      // Also track by photoVaultItemId for newer posts
      if (data.photoVaultItemId) {
        alreadyUsedPhotoVaultItemIds.add(data.photoVaultItemId);
      }
    }

    console.log(`[ApplyPlan] Month ${monthId}: ${existingPostsSnap.size} existing posts, ${occupiedSet.size} occupied dates, ${alreadyUsedPhotoIds.size} assetIds used, ${alreadyUsedPhotoVaultItemIds.size} photoVaultItemIds used`);

    // 7a. FIRST load ALL photo vault items to get assetId mapping
    // We need this BEFORE deduplication because alreadyUsedPhotoIds contains assetIds (from posts)
    // but placements use photoVaultItemId (document IDs)
    const allPhotoVaultItemIds = placements
      .filter(p => p.photoVaultItemId)
      .map(p => p.photoVaultItemId!);

    const photoVaultItems: Record<string, { downloadUrl?: string; assetId?: string }> = {};

    if (allPhotoVaultItemIds.length > 0) {
      // Use planRef declared earlier - load all photo vault items
      for (const itemId of allPhotoVaultItemIds) {
        if (photoVaultItems[itemId]) continue; // Skip if already loaded
        const itemDoc = await planRef.collection("photo_vault").doc(itemId).get();
        if (itemDoc.exists) {
          const data = itemDoc.data();
          photoVaultItems[itemId] = {
            downloadUrl: data?.downloadUrl,
            assetId: data?.assetId,
          };
        }
      }
    }

    console.log(`[ApplyPlan] Loaded ${Object.keys(photoVaultItems).length} photo vault items for ${placements.length} placements`);

    // 7b. PHOTO UNIQUENESS ENFORCEMENT: Deduplicate placements
    // CRITICAL: We check against alreadyUsedPhotoIds using the RESOLVED assetId, not photoVaultItemId
    // alreadyUsedPhotoIds contains assetIds from existing posts (imageAssetId field)
    // placements use photoVaultItemId which is the document ID
    // Track BOTH to catch all duplicates (some photos may not have assetId yet)
    const seenAssetIds = new Set<string>();           // Track assetIds in this batch
    const seenPhotoVaultItemIds = new Set<string>();  // Track photoVaultItemIds in this batch
    const uniquePlacements: typeof placements = [];
    const skippedDuplicates: Array<{ photoId: string; assetId?: string; preferredDate: string; reason: string }> = [];

    for (const placement of placements) {
      const photoVaultItemId = placement.photoVaultItemId;
      // Resolve the assetId from the photo vault item
      const assetId = photoVaultItemId ? photoVaultItems[photoVaultItemId]?.assetId : undefined;

      // Check if this photo was already used in EXISTING posts this month
      // Check BOTH assetId (legacy posts) AND photoVaultItemId (newer posts)
      const isAlreadyUsed = (assetId && alreadyUsedPhotoIds.has(assetId)) ||
                            (photoVaultItemId && alreadyUsedPhotoVaultItemIds.has(photoVaultItemId));
      if (isAlreadyUsed) {
        skippedDuplicates.push({
          photoId: photoVaultItemId || "unknown",
          assetId,
          preferredDate: placement.preferredDate,
          reason: "already_scheduled_this_month",
        });
        console.log(`[ApplyPlan] Skipping placement: photo ${photoVaultItemId} (assetId: ${assetId}) already scheduled this month`);
        continue;
      }

      // Check if this photo was already used in THIS placement batch
      // Track by BOTH assetId AND photoVaultItemId to catch all duplicates
      const isDuplicateInBatch = (assetId && seenAssetIds.has(assetId)) ||
                                  (photoVaultItemId && seenPhotoVaultItemIds.has(photoVaultItemId));
      if (isDuplicateInBatch) {
        skippedDuplicates.push({
          photoId: photoVaultItemId || "unknown",
          assetId,
          preferredDate: placement.preferredDate,
          reason: "duplicate_in_batch",
        });
        console.log(`[ApplyPlan] Skipping placement: duplicate photo ${photoVaultItemId} (assetId: ${assetId}) in batch`);
        continue;
      }

      // Track this photo as used in this batch (by both IDs)
      if (assetId) {
        seenAssetIds.add(assetId);
      }
      if (photoVaultItemId) {
        seenPhotoVaultItemIds.add(photoVaultItemId);
      }
      uniquePlacements.push(placement);
    }

    if (skippedDuplicates.length > 0) {
      console.log(`[ApplyPlan] Skipped ${skippedDuplicates.length} duplicate photo placements`, {
        skippedDuplicates,
      });
    }

    // 8. Sort placements: by priority (lower first), then by date
    // V4: No pinned/anchor - just sort by priority and date
    const sortedPlacements = [...uniquePlacements].sort((a, b) => {
      const priorityA = a.priority ?? 100;
      const priorityB = b.priority ?? 100;
      if (priorityA !== priorityB) return priorityA - priorityB;
      return a.preferredDate.localeCompare(b.preferredDate);
    });

    console.log(`[ApplyPlan] Processing ${sortedPlacements.length} placements`);

    // 9. Run placement algorithm
    // V4: Create ONE post per placement (not IG+FB separately)
    // Doc ID = date (YYYY-MM-DD), no platform field
    const results: PlacementResultItem[] = [];
    const batch = db.batch();
    let createdCount = 0;

    for (const placement of sortedPlacements) {
      // V4: Get guidance text
      const guidanceText = placement.guidanceText || placement.starterText || placement.description || "";

      // V4: Check if preferred date is available
      const preferredKey = slotKey(placement.preferredDate);

      let finalDate: string | null = null;
      let placementStatus: "placed" | "moved" | "unscheduled" = "placed";
      let placementReason: string | undefined;

      if (!occupiedSet.has(preferredKey)) {
        // Preferred date is available
        finalDate = placement.preferredDate;
        placementStatus = "placed";
      } else {
        // Preferred date is occupied - try to find alternative
        finalDate = findNextAvailableDate({
          startDate: placement.preferredDate,
          allowedDates,
          occupiedSet,
        });

        if (!finalDate) {
          finalDate = findPreviousAvailableDate({
            startDate: placement.preferredDate,
            allowedDates,
            occupiedSet,
          });
        }

        if (finalDate) {
          placementStatus = "moved";
          placementReason = `Moved from ${placement.preferredDate} to ${finalDate}`;
        } else {
          placementStatus = "unscheduled";
          placementReason = `No available dates in ${monthId}`;
        }
      }

      // Create post document if we have a final date
      if (finalDate) {
        // V4: Doc ID is just the date (no platform suffix)
        const docId = finalDate;
        const postRef = db
          .collection("workspaces")
          .doc(workspaceId)
          .collection("post_days")
          .doc(docId);

        const photoItem = placement.photoVaultItemId ? photoVaultItems[placement.photoVaultItemId] : null;

        // V4: No platform field - this is a base post
        // Post Generator will create IG/FB content when user runs "Generate All"
        const postData: Record<string, unknown> = {
          date: finalDate,
          // V4: NO platform field - this is a base post
          starterText: guidanceText, // Guidance text for caption generation
          generationMode: photoItem?.assetId ? "hybrid" : "text",
          status: "input",
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          createdBy: uid,
          // Planner metadata
          source: "planner",
          planRunId,
          sourcePlan: monthId,
        };

        // Add original date if moved
        if (placementStatus === "moved") {
          postData.originalPreferredDate = placement.preferredDate;
        }

        // Link photo if available
        if (photoItem?.assetId) {
          postData.imageAssetId = photoItem.assetId;
        }
        // Also store photoVaultItemId for easier tracking
        if (placement.photoVaultItemId) {
          postData.photoVaultItemId = placement.photoVaultItemId;
        }

        batch.set(postRef, postData);
        occupiedSet.add(slotKey(finalDate));
        createdCount++;
      }

      results.push({
        placement,
        status: placementStatus,
        finalDate: finalDate || placement.preferredDate,
        // V4: Time is selected by Posts Generator, not planner (omit field instead of undefined)
        originalDate: placement.preferredDate,
        reason: placementReason,
      });
    }

    // 10. Commit batch
    if (createdCount > 0) {
      await batch.commit();
    }

    // 11. Calculate summary
    const placed = results.filter(r => r.status === "placed");
    const moved = results.filter(r => r.status === "moved");
    const unscheduled = results.filter(r => r.status === "unscheduled");
    const durationMs = Date.now() - startTime;

    // Build response message parts
    const messageParts: string[] = [`Created ${createdCount} posts from ${uniquePlacements.length} placements`];
    if (moved.length > 0) {
      messageParts.push(`${moved.length} moved to different dates`);
    }
    if (unscheduled.length > 0) {
      messageParts.push(`${unscheduled.length} could not be placed`);
    }
    if (skippedDuplicates.length > 0) {
      const alreadyScheduled = skippedDuplicates.filter(d => d.reason === "already_scheduled_this_month").length;
      const duplicateInBatch = skippedDuplicates.filter(d => d.reason === "duplicate_in_batch").length;
      if (alreadyScheduled > 0) {
        messageParts.push(`${alreadyScheduled} photo(s) already scheduled this month`);
      }
      if (duplicateInBatch > 0) {
        messageParts.push(`${duplicateInBatch} duplicate photo(s) in request removed`);
      }
    }

    // Build response object
    const responseData = {
      success: true,
      planRunId,
      placedCount: placed.length,
      movedCount: moved.length,
      unscheduledCount: unscheduled.length,
      conflictCount: moved.length + unscheduled.length,
      postsCreatedCount: createdCount, // Actual post documents (IG + FB)
      results,
      unscheduledItems: unscheduled.map(r => r.placement),
      message: messageParts.length > 1
        ? `${messageParts[0]} (${messageParts.slice(1).join(", ")})`
        : messageParts[0],
      alreadyApplied: false,
      duplicatesSkipped: skippedDuplicates.length,
    };

    // 12. Store placement summary in monthly plan
    await planRef.update({
      status: "ready",
      lastPlanRunId: planRunId,
      lastClientPlanId: clientPlanId || null,
      lastPlanRunAt: FieldValue.serverTimestamp(),
      lastPlanRunSummary: {
        planRunId,
        clientPlanId: clientPlanId || null,
        placedCount: placed.length,
        movedCount: moved.length,
        unscheduledCount: unscheduled.length,
        conflictCount: moved.length + unscheduled.length,
        postsCreatedCount: createdCount,
        duplicatesSkipped: skippedDuplicates.length,
        unscheduledItems: unscheduled.map(r => r.placement),
      },
      updatedAt: FieldValue.serverTimestamp(),
    });

    // 13. Update the placement run document (for idempotency)
    if (clientPlanId) {
      await planRef.collection("placement_runs").doc(clientPlanId).set({
        clientPlanId,
        planRunId,
        status: "done",
        startedAt: FieldValue.serverTimestamp(), // Will be overwritten, but keeps consistent
        completedAt: FieldValue.serverTimestamp(),
        durationMs,
        placementCount: placements.length,
        uniquePlacementCount: uniquePlacements.length,
        duplicatesSkipped: skippedDuplicates.length,
        skippedDuplicateDetails: skippedDuplicates,
        placedCount: placed.length,
        movedCount: moved.length,
        unscheduledCount: unscheduled.length,
        conflictCount: moved.length + unscheduled.length,
        postsCreatedCount: createdCount,
        results,
        unscheduledItems: unscheduled.map(r => r.placement),
        message: responseData.message,
      }, { merge: true });
    }

    console.log(`[ApplyPlan] Complete`, {
      planRunId,
      clientPlanId: clientPlanId || "none",
      totalPlacements: placements.length,
      uniquePlacements: uniquePlacements.length,
      duplicatesSkipped: skippedDuplicates.length,
      postsCreated: createdCount,
      placed: placed.length,
      moved: moved.length,
      unscheduled: unscheduled.length,
      durationMs,
    });

    return responseData;
  }
);

// ============================================================================
// Undo Plan Placement
// ============================================================================

interface UndoPlanRequest {
  workspaceId: string;
  monthId: string;
  planRunId?: string; // If not provided, uses lastPlanRunId
}

interface UndoPlanResponse {
  success: boolean;
  deletedCount: number;
  message: string;
  error?: string;
}

export const undoPlanPlacement = onCall<UndoPlanRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 60,
  },
  async (request): Promise<UndoPlanResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId } = request.data;
    let { planRunId } = request.data;

    // 2. Validate input
    if (!workspaceId || !monthId) {
      throw new HttpsError("invalid-argument", "workspaceId and monthId are required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    const role = memberDoc.data()?.role;
    if (!role || !["owner", "admin", "editor"].includes(role)) {
      throw new HttpsError("permission-denied", "Insufficient permissions");
    }

    // 4. Get planRunId from monthly plan if not provided
    if (!planRunId) {
      const planDoc = await db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("monthly_plans")
        .doc(monthId)
        .get();

      if (!planDoc.exists) {
        throw new HttpsError("not-found", "Monthly plan not found");
      }

      planRunId = planDoc.data()?.lastPlanRunId;
      if (!planRunId) {
        throw new HttpsError("not-found", "No plan placement to undo");
      }
    }

    // 5. Query posts created by this plan run
    const postsSnap = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("post_days")
      .where("source", "==", "planner")
      .where("planRunId", "==", planRunId)
      .get();

    if (postsSnap.empty) {
      return {
        success: true,
        deletedCount: 0,
        message: "No posts found to undo",
      };
    }

    // 6. Delete posts in batch
    const batch = db.batch();
    for (const doc of postsSnap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();

    // 7. Clear last plan run from monthly plan
    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    await planRef.update({
      lastPlanRunId: FieldValue.delete(),
      lastPlanRunAt: FieldValue.delete(),
      lastPlanRunSummary: FieldValue.delete(),
      status: "in_progress",
      updatedAt: FieldValue.serverTimestamp(),
    });

    console.log(`[UndoPlan] Deleted ${postsSnap.size} posts from planRunId=${planRunId}`);

    return {
      success: true,
      deletedCount: postsSnap.size,
      message: `Removed ${postsSnap.size} posts from calendar`,
    };
  }
);

// ============================================================================
// Smart Asset Matching Functions
// ============================================================================

const TOPIC_EXTRACTION_VERSION = "1.0.0";
const TOPIC_MATCHING_VERSION = "1.0.0";

// Types for Smart Asset Matching
type TopicType = "event" | "promo" | "product" | "holiday" | "evergreen";

interface TopicDateRange {
  start: string;
  end?: string;
}

interface TopicConstraints {
  bannedTerms?: string[];
  requiredPhrase?: string[];
}

interface TopicSourceRef {
  type: "direction" | "attachment" | "photo";
  id?: string;
  excerpt?: string;
}

interface ExtractedTopic {
  title: string;
  type: TopicType;
  date?: TopicDateRange;
  keywords: string[];
  synonyms?: string[];
  constraints?: TopicConstraints;
  priority: 1 | 2 | 3 | 4 | 5;
  sourceRef?: TopicSourceRef;  // Single ref from AI extraction
  confidence: number;
}

interface TopicMatch {
  topicId: string;
  topicTitle: string;
  score: number;
  reasons: string[];
}

interface SuggestedUse {
  captionAngle?: string;
  postingWindow?: "teaser" | "buildup" | "final-push" | "day-of" | "evergreen";
  windowDates?: { start: string; end: string };
  platformNotes?: {
    instagram?: string;
    facebook?: string;
    gbp?: string;
  };
  complianceNotes?: string[];
}

// ============================================================================
// extractTopicsFromPlan
// ============================================================================

interface ExtractTopicsRequest {
  workspaceId: string;
  monthId: string;
  forceReextract?: boolean;
}

interface ExtractTopicsResponse {
  success: boolean;
  topicsExtracted: number;
  topics: Array<{ id: string; title: string; type: TopicType }>;
  error?: string;
}

export const extractTopicsFromPlan = onCall<ExtractTopicsRequest>(
  {
    region: "us-central1",
    memory: "512MiB",
    timeoutSeconds: 120,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<ExtractTopicsResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, forceReextract } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    // 4. Load plan data
    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    const planDoc = await planRef.get();
    if (!planDoc.exists) {
      return { success: true, topicsExtracted: 0, topics: [] };
    }

    const planData = planDoc.data() || {};
    const direction = planData.direction || "";

    // Check if we should skip extraction (unless forced)
    if (!forceReextract && planData.topicsExtractedAt && planData.topicsExtractionVersion === TOPIC_EXTRACTION_VERSION) {
      // Load existing topics
      const topicsSnapshot = await planRef.collection("topics").get();
      const existingTopics = topicsSnapshot.docs.map(doc => ({
        id: doc.id,
        title: doc.data().title || "",
        type: doc.data().type || "evergreen",
      }));
      console.log(`[ExtractTopics] Skipping - already extracted with version ${TOPIC_EXTRACTION_VERSION}`);
      return { success: true, topicsExtracted: existingTopics.length, topics: existingTopics };
    }

    // 5. Load attachments with OCR
    const attachmentsSnapshot = await planRef.collection("attachments").get();
    const attachments = attachmentsSnapshot.docs.map(doc => ({
      id: doc.id,
      type: doc.data().type || "screenshot",
      note: doc.data().note || "",
      extractedText: doc.data().extractedText || "",
    }));

    // 6. Load photos with notes/OCR
    const photosSnapshot = await planRef.collection("photo_vault").get();
    const photos = photosSnapshot.docs.map(doc => {
      const data = doc.data();
      return {
        id: doc.id,
        note: data.note || "",
        visionSummary: data.aiInference?.visionSummary || "",
        visionTags: data.aiInference?.visionTags || [],
        ocrText: data.aiInference?.ocrTextClean || "",
      };
    });

    // 7. Build context for extraction
    let contextText = "";

    if (direction) {
      contextText += `=== MONTHLY DIRECTION (from owner) ===\n${direction}\n=== END DIRECTION ===\n\n`;
    }

    if (attachments.length > 0) {
      contextText += "=== ATTACHMENTS ===\n";
      attachments.forEach((a, i) => {
        contextText += `[Attachment ${i + 1}: ${a.type}${a.note ? ` - "${a.note}"` : ""}]\n`;
        if (a.extractedText) {
          contextText += `Text: ${a.extractedText}\n`;
        }
        contextText += "\n";
      });
      contextText += "=== END ATTACHMENTS ===\n\n";
    }

    if (photos.length > 0) {
      contextText += "=== PHOTOS ===\n";
      photos.forEach((p, i) => {
        const parts = [`[Photo ${i + 1}]`];
        if (p.visionSummary) parts.push(`Content: ${p.visionSummary}`);
        if (p.visionTags.length > 0) parts.push(`Tags: ${p.visionTags.join(", ")}`);
        if (p.note) parts.push(`Note: "${p.note}"`);
        if (p.ocrText) parts.push(`Text: ${p.ocrText}`);
        contextText += parts.join(" | ") + "\n";
      });
      contextText += "=== END PHOTOS ===\n";
    }

    // If no content to extract from
    if (!contextText.trim()) {
      return { success: true, topicsExtracted: 0, topics: [] };
    }

    // 8. Parse month info
    const [year, month] = monthId.split("-").map(Number);
    const monthNames = ["January", "February", "March", "April", "May", "June",
                        "July", "August", "September", "October", "November", "December"];
    const monthName = monthNames[month - 1] || "Unknown";

    // 9. Get OpenAI client
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new HttpsError("failed-precondition", "OpenAI API key not configured");
    }
    const openai = new OpenAI({ apiKey });

    // 10. Call OpenAI to extract topics
    const extractionPrompt = `You are extracting topics/campaigns from a social media content plan for ${monthName} ${year}.

Analyze the following content and extract distinct topics, events, promotions, or campaigns mentioned.

${contextText}

For each topic you identify, provide:
1. A clear title (e.g., "Valentine's Day Dinner", "Big Game Party", "February Menu Specials")
2. The type: "event" (specific date), "promo" (promotional period), "product" (featuring items), "holiday" (holiday-related), or "evergreen" (ongoing/timeless)
3. Date range if applicable (YYYY-MM-DD format)
4. Keywords to match photos to this topic (lowercase)
5. Synonyms or related terms
6. Any compliance constraints (e.g., avoid trademarked terms like "Super Bowl" - use "Big Game" instead)
7. Priority: 1 (dated events, highest), 2 (time-limited promos), 3 (seasonal), 4 (product features), 5 (evergreen)
8. Source references (which attachment/direction mentioned this)
9. Confidence 0-1 in this extraction

Respond with valid JSON in this exact format:
{
  "topics": [
    {
      "title": "Topic Title",
      "type": "event|promo|product|holiday|evergreen",
      "date": { "start": "YYYY-MM-DD", "end": "YYYY-MM-DD" } | null,
      "keywords": ["keyword1", "keyword2"],
      "synonyms": ["related1", "related2"],
      "constraints": { "bannedTerms": ["term1"], "requiredPhrase": ["phrase1"] } | null,
      "priority": 1-5,
      "sourceRef": { "type": "direction|attachment|photo", "excerpt": "brief excerpt" },
      "confidence": 0.0-1.0
    }
  ]
}

Extract ALL distinct topics. Be thorough but don't invent topics not mentioned in the content.`;

    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4o",
        messages: [
          { role: "system", content: "You are a content planning assistant that extracts structured topic data from social media plans." },
          { role: "user", content: extractionPrompt },
        ],
        temperature: 0.3,
        max_tokens: 2000,
        response_format: { type: "json_object" },
      });

      const responseText = completion.choices[0]?.message?.content || "{}";
      let parsed: { topics?: ExtractedTopic[] };

      try {
        parsed = JSON.parse(responseText);
      } catch {
        console.error("[ExtractTopics] Failed to parse JSON:", responseText);
        throw new Error("Failed to parse extraction response");
      }

      const extractedTopics = parsed.topics || [];
      console.log(`[ExtractTopics] Extracted ${extractedTopics.length} topics`);

      // 11. Delete existing topics if force re-extract
      if (forceReextract) {
        const existingTopicsSnapshot = await planRef.collection("topics").get();
        const deleteBatch = db.batch();
        existingTopicsSnapshot.docs.forEach(doc => {
          deleteBatch.delete(doc.ref);
        });
        await deleteBatch.commit();
      }

      // 12. Save extracted topics to Firestore
      const savedTopics: Array<{ id: string; title: string; type: TopicType }> = [];

      for (const topic of extractedTopics) {
        const topicId = randomUUID();
        const topicRef = planRef.collection("topics").doc(topicId);

        await topicRef.set({
          id: topicId,
          monthId,
          title: topic.title,
          type: topic.type,
          date: topic.date || null,
          keywords: topic.keywords || [],
          synonyms: topic.synonyms || [],
          constraints: topic.constraints || null,
          priority: topic.priority || 5,
          sourceRefs: topic.sourceRef ? [topic.sourceRef] : [],
          confidence: topic.confidence || 0.5,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          extractionVersion: TOPIC_EXTRACTION_VERSION,
        });

        savedTopics.push({ id: topicId, title: topic.title, type: topic.type });
      }

      // 13. Update plan with extraction metadata
      await planRef.update({
        topicsExtractedAt: FieldValue.serverTimestamp(),
        topicsExtractionVersion: TOPIC_EXTRACTION_VERSION,
        topicsCount: savedTopics.length,
        updatedAt: FieldValue.serverTimestamp(),
      });

      return {
        success: true,
        topicsExtracted: savedTopics.length,
        topics: savedTopics,
      };
    } catch (error) {
      console.error("[ExtractTopics] Error:", error);
      return {
        success: false,
        topicsExtracted: 0,
        topics: [],
        error: error instanceof Error ? error.message : "Extraction failed",
      };
    }
  }
);

// ============================================================================
// matchPhotosToTopics
// ============================================================================

interface MatchPhotosRequest {
  workspaceId: string;
  monthId: string;
  photoIds?: string[];
  forceRematch?: boolean;
}

interface MatchPhotosResponse {
  success: boolean;
  photosMatched: number;
  needsClarification: number;
  error?: string;
}

// Scoring weights for photo-topic matching
const MATCH_WEIGHTS = {
  userNote: 0.35,      // User explicitly described the photo
  ocrText: 0.25,       // Text in the image
  visionTags: 0.15,    // AI-detected visual elements
  visionSummary: 0.10, // AI description
  keyword: 0.10,       // Topic keyword match
  sourceRefBoost: 0.05 // Same source referenced both
};

function calculateMatchScore(
  photo: {
    note: string;
    ocrText: string;
    visionTags: string[];
    visionSummary: string;
  },
  topic: {
    title: string;
    keywords: string[];
    synonyms: string[];
  }
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  // Combine all searchable terms
  const searchTerms = [
    ...topic.keywords,
    ...(topic.synonyms || []),
    ...topic.title.toLowerCase().split(/\s+/)
  ].map(t => t.toLowerCase());

  // 1. User note matching (35%)
  if (photo.note) {
    const noteLower = photo.note.toLowerCase();
    const noteMatches = searchTerms.filter(term => noteLower.includes(term));
    if (noteMatches.length > 0) {
      const noteScore = Math.min(noteMatches.length / 3, 1) * MATCH_WEIGHTS.userNote;
      score += noteScore;
      reasons.push(`Note mentions: ${noteMatches.slice(0, 3).join(", ")}`);
    }
  }

  // 2. OCR text matching (25%)
  if (photo.ocrText) {
    const ocrLower = photo.ocrText.toLowerCase();
    const ocrMatches = searchTerms.filter(term => ocrLower.includes(term));
    if (ocrMatches.length > 0) {
      const ocrScore = Math.min(ocrMatches.length / 3, 1) * MATCH_WEIGHTS.ocrText;
      score += ocrScore;
      reasons.push(`Image text contains: ${ocrMatches.slice(0, 3).join(", ")}`);
    }
  }

  // 3. Vision tags matching (15%)
  if (photo.visionTags && photo.visionTags.length > 0) {
    const tagMatches = photo.visionTags.filter(tag =>
      searchTerms.some(term => tag.toLowerCase().includes(term) || term.includes(tag.toLowerCase()))
    );
    if (tagMatches.length > 0) {
      const tagScore = Math.min(tagMatches.length / 2, 1) * MATCH_WEIGHTS.visionTags;
      score += tagScore;
      reasons.push(`Visual elements: ${tagMatches.slice(0, 3).join(", ")}`);
    }
  }

  // 4. Vision summary matching (10%)
  if (photo.visionSummary) {
    const summaryLower = photo.visionSummary.toLowerCase();
    const summaryMatches = searchTerms.filter(term => summaryLower.includes(term));
    if (summaryMatches.length > 0) {
      const summaryScore = Math.min(summaryMatches.length / 3, 1) * MATCH_WEIGHTS.visionSummary;
      score += summaryScore;
      reasons.push(`AI description matches: ${summaryMatches.slice(0, 2).join(", ")}`);
    }
  }

  // 5. Keyword match (10%) - direct topic keyword matches
  const allPhotoText = [
    photo.note,
    photo.ocrText,
    photo.visionSummary,
    ...photo.visionTags
  ].join(" ").toLowerCase();

  const keywordMatches = topic.keywords.filter(kw => allPhotoText.includes(kw.toLowerCase()));
  if (keywordMatches.length > 0) {
    const kwScore = Math.min(keywordMatches.length / 2, 1) * MATCH_WEIGHTS.keyword;
    score += kwScore;
    reasons.push(`Keywords: ${keywordMatches.slice(0, 2).join(", ")}`);
  }

  return { score: Math.min(score, 1), reasons };
}

function determineSuggestedUse(
  topic: {
    title: string;
    type: TopicType;
    date?: TopicDateRange;
    constraints?: TopicConstraints;
  },
  _matchScore: number // Reserved for future confidence-based suggestions
): SuggestedUse {
  const suggestedUse: SuggestedUse = {};

  // Generate caption angle based on topic
  if (topic.type === "event") {
    suggestedUse.captionAngle = `Promote ${topic.title}`;
  } else if (topic.type === "promo") {
    suggestedUse.captionAngle = `Highlight ${topic.title} special`;
  } else if (topic.type === "holiday") {
    suggestedUse.captionAngle = `Celebrate ${topic.title}`;
  } else {
    suggestedUse.captionAngle = `Feature ${topic.title}`;
  }

  // Determine posting window based on date
  if (topic.date?.start) {
    const eventDate = new Date(topic.date.start);
    const now = new Date();
    const daysUntil = Math.ceil((eventDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    if (daysUntil > 14) {
      suggestedUse.postingWindow = "teaser";
      suggestedUse.windowDates = {
        start: new Date(eventDate.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
        end: new Date(eventDate.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
      };
    } else if (daysUntil > 7) {
      suggestedUse.postingWindow = "buildup";
      suggestedUse.windowDates = {
        start: new Date(eventDate.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
        end: new Date(eventDate.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
      };
    } else if (daysUntil > 1) {
      suggestedUse.postingWindow = "final-push";
      suggestedUse.windowDates = {
        start: new Date(eventDate.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
        end: new Date(eventDate.getTime() - 1 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
      };
    } else {
      suggestedUse.postingWindow = "day-of";
      suggestedUse.windowDates = {
        start: topic.date.start,
        end: topic.date.end || topic.date.start,
      };
    }
  } else {
    suggestedUse.postingWindow = "evergreen";
  }

  // Add compliance notes from constraints
  if (topic.constraints) {
    suggestedUse.complianceNotes = [];
    if (topic.constraints.bannedTerms && topic.constraints.bannedTerms.length > 0) {
      suggestedUse.complianceNotes.push(`Avoid: ${topic.constraints.bannedTerms.join(", ")}`);
    }
    if (topic.constraints.requiredPhrase && topic.constraints.requiredPhrase.length > 0) {
      suggestedUse.complianceNotes.push(`Use instead: ${topic.constraints.requiredPhrase.join(", ")}`);
    }
  }

  return suggestedUse;
}

export const matchPhotosToTopics = onCall<MatchPhotosRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 120,
  },
  async (request): Promise<MatchPhotosResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, photoIds, forceRematch } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    // 4. Load topics
    const topicsSnapshot = await planRef.collection("topics").get();
    const topics = topicsSnapshot.docs.map(doc => ({
      id: doc.id,
      title: doc.data().title || "",
      type: doc.data().type as TopicType || "evergreen",
      keywords: doc.data().keywords || [],
      synonyms: doc.data().synonyms || [],
      date: doc.data().date,
      constraints: doc.data().constraints,
      priority: doc.data().priority || 5,
    }));

    if (topics.length === 0) {
      return { success: true, photosMatched: 0, needsClarification: 0 };
    }

    // 5. Load photos
    const photosQuery = planRef.collection("photo_vault");
    const photosSnapshot = await photosQuery.get();

    const photos = photosSnapshot.docs
      .filter(doc => !photoIds || photoIds.includes(doc.id))
      .map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          note: data.note || "",
          ocrText: data.aiInference?.ocrTextClean || "",
          visionTags: data.aiInference?.visionTags || [],
          visionSummary: data.aiInference?.visionSummary || "",
          existingMatch: data.aiInference?.topicMatching,
        };
      });

    // 6. Match each photo to topics
    let photosMatched = 0;
    let needsClarification = 0;

    for (const photo of photos) {
      // Skip if already matched (unless force rematch)
      if (!forceRematch && photo.existingMatch?.matchingVersion === TOPIC_MATCHING_VERSION) {
        continue;
      }

      // Calculate scores for all topics
      const matches: TopicMatch[] = [];

      for (const topic of topics) {
        const { score, reasons } = calculateMatchScore(photo, topic);
        if (score > 0.1) {
          matches.push({
            topicId: topic.id,
            topicTitle: topic.title,
            score,
            reasons,
          });
        }
      }

      // Sort by score descending
      matches.sort((a, b) => b.score - a.score);
      const topMatches = matches.slice(0, 3);

      // Determine best match and if clarification needed
      const bestMatch = topMatches[0];
      let needsClarity = false;
      let clarificationQuestion: string | undefined;

      if (!bestMatch || bestMatch.score < 0.4) {
        // No strong match
        needsClarity = true;
        clarificationQuestion = "No clear topic match - what is this photo for?";
      } else if (topMatches.length >= 2 && topMatches[1].score > bestMatch.score - 0.1) {
        // Top 2 scores are very close
        needsClarity = true;
        clarificationQuestion = `Could be "${bestMatch.topicTitle}" or "${topMatches[1].topicTitle}" - which fits better?`;
      }

      // Get suggested use if we have a best match
      let suggestedUse: SuggestedUse | undefined;
      if (bestMatch) {
        const matchedTopic = topics.find(t => t.id === bestMatch.topicId);
        if (matchedTopic) {
          suggestedUse = determineSuggestedUse(matchedTopic, bestMatch.score);
        }
      }

      // 7. Update photo with matching results
      const photoRef = planRef.collection("photo_vault").doc(photo.id);

      await photoRef.update({
        "aiInference.topicMatching": {
          bestTopicId: bestMatch?.topicId || null,
          bestTopicTitle: bestMatch?.topicTitle || null,
          confidence: bestMatch?.score || 0,
          topMatches,
          needsClarification: needsClarity,
          clarificationQuestion: clarificationQuestion || null,
          suggestedUse: suggestedUse || null,
          matchedAt: FieldValue.serverTimestamp(),
          matchingVersion: TOPIC_MATCHING_VERSION,
        },
        updatedAt: FieldValue.serverTimestamp(),
      });

      photosMatched++;
      if (needsClarity) needsClarification++;
    }

    console.log(`[MatchPhotos] Matched ${photosMatched} photos, ${needsClarification} need clarification`);

    return {
      success: true,
      photosMatched,
      needsClarification,
    };
  }
);

// ============================================================================
// runSmartMatching (Orchestrator)
// ============================================================================

interface RunSmartMatchingRequest {
  workspaceId: string;
  monthId: string;
  extractTopics?: boolean;
  matchPhotos?: boolean;
  forceReprocess?: boolean;
}

interface RunSmartMatchingResponse {
  success: boolean;
  topicsExtracted?: number;
  photosMatched?: number;
  needsClarification?: number;
  error?: string;
}

export const runSmartMatching = onCall<RunSmartMatchingRequest>(
  {
    region: "us-central1",
    memory: "512MiB",
    timeoutSeconds: 180,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<RunSmartMatchingResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const {
      workspaceId,
      monthId,
      extractTopics = true,
      matchPhotos = true,
      forceReprocess = false
    } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    let topicsExtracted = 0;
    let photosMatched = 0;
    let needsClarification = 0;

    try {
      // 4. Extract topics if requested
      if (extractTopics) {
        console.log(`[SmartMatching] Starting topic extraction for ${monthId}`);

        // Call extractTopicsFromPlan logic inline (can't call another function directly)
        const planRef = db
          .collection("workspaces")
          .doc(workspaceId)
          .collection("monthly_plans")
          .doc(monthId);

        const planDoc = await planRef.get();
        const planData = planDoc.data() || {};

        // Check if already extracted
        if (!forceReprocess && planData.topicsExtractedAt && planData.topicsExtractionVersion === TOPIC_EXTRACTION_VERSION) {
          const existingTopics = await planRef.collection("topics").get();
          topicsExtracted = existingTopics.size;
          console.log(`[SmartMatching] Skipping extraction - ${topicsExtracted} topics already exist`);
        } else {
          // Load content for extraction
          const direction = planData.direction || "";

          const attachmentsSnapshot = await planRef.collection("attachments").get();
          const attachments = attachmentsSnapshot.docs.map(doc => ({
            id: doc.id,
            type: doc.data().type || "screenshot",
            note: doc.data().note || "",
            extractedText: doc.data().extractedText || "",
          }));

          const photosSnapshot = await planRef.collection("photo_vault").get();
          const photos = photosSnapshot.docs.map(doc => {
            const data = doc.data();
            return {
              id: doc.id,
              note: data.note || "",
              visionSummary: data.aiInference?.visionSummary || "",
              visionTags: data.aiInference?.visionTags || [],
              ocrText: data.aiInference?.ocrTextClean || "",
            };
          });

          // Build context
          let contextText = "";
          if (direction) contextText += `=== DIRECTION ===\n${direction}\n\n`;

          if (attachments.length > 0) {
            contextText += "=== ATTACHMENTS ===\n";
            attachments.forEach((a, i) => {
              contextText += `[${i + 1}] ${a.type}${a.note ? `: ${a.note}` : ""}\n`;
              if (a.extractedText) contextText += `Text: ${a.extractedText}\n`;
            });
            contextText += "\n";
          }

          if (photos.length > 0) {
            contextText += "=== PHOTOS ===\n";
            photos.forEach((p, i) => {
              const parts = [`[${i + 1}]`];
              if (p.visionSummary) parts.push(p.visionSummary);
              if (p.note) parts.push(`Note: ${p.note}`);
              if (p.ocrText) parts.push(`Text: ${p.ocrText}`);
              contextText += parts.join(" | ") + "\n";
            });
          }

          if (contextText.trim()) {
            const [year, month] = monthId.split("-").map(Number);
            const monthNames = ["January", "February", "March", "April", "May", "June",
                                "July", "August", "September", "October", "November", "December"];
            const monthName = monthNames[month - 1] || "Unknown";

            const apiKey = process.env.OPENAI_API_KEY;
            if (!apiKey) {
              throw new HttpsError("failed-precondition", "OpenAI API key not configured");
            }
            const openai = new OpenAI({ apiKey });

            const completion = await openai.chat.completions.create({
              model: "gpt-4o",
              messages: [
                {
                  role: "system",
                  content: "Extract topics/campaigns from social media content plans. Return valid JSON with a topics array."
                },
                {
                  role: "user",
                  content: `Extract topics for ${monthName} ${year}:\n\n${contextText}\n\nRespond with JSON: { "topics": [{ "title": "string", "type": "event|promo|product|holiday|evergreen", "date": {"start":"YYYY-MM-DD","end":"YYYY-MM-DD"}|null, "keywords": ["string"], "synonyms": ["string"], "constraints": {"bannedTerms":[],"requiredPhrase":[]}|null, "priority": 1-5, "confidence": 0-1 }] }`
                },
              ],
              temperature: 0.3,
              max_tokens: 2000,
              response_format: { type: "json_object" },
            });

            const responseText = completion.choices[0]?.message?.content || "{}";
            const parsed = JSON.parse(responseText);
            const extractedTopics = parsed.topics || [];

            // Clear existing topics if reprocessing
            if (forceReprocess) {
              const existingTopics = await planRef.collection("topics").get();
              const batch = db.batch();
              existingTopics.docs.forEach(doc => batch.delete(doc.ref));
              await batch.commit();
            }

            // Save new topics
            for (const topic of extractedTopics) {
              const topicId = randomUUID();
              await planRef.collection("topics").doc(topicId).set({
                id: topicId,
                monthId,
                title: topic.title,
                type: topic.type || "evergreen",
                date: topic.date || null,
                keywords: topic.keywords || [],
                synonyms: topic.synonyms || [],
                constraints: topic.constraints || null,
                priority: topic.priority || 5,
                sourceRefs: [],
                confidence: topic.confidence || 0.5,
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
                extractionVersion: TOPIC_EXTRACTION_VERSION,
              });
              topicsExtracted++;
            }

            await planRef.update({
              topicsExtractedAt: FieldValue.serverTimestamp(),
              topicsExtractionVersion: TOPIC_EXTRACTION_VERSION,
              topicsCount: topicsExtracted,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }
      }

      // 5. Match photos if requested and we have topics
      if (matchPhotos) {
        console.log(`[SmartMatching] Starting photo matching for ${monthId}`);

        const planRef = db
          .collection("workspaces")
          .doc(workspaceId)
          .collection("monthly_plans")
          .doc(monthId);

        const topicsSnapshot = await planRef.collection("topics").get();
        const topics = topicsSnapshot.docs.map(doc => ({
          id: doc.id,
          title: doc.data().title || "",
          type: doc.data().type as TopicType || "evergreen",
          keywords: doc.data().keywords || [],
          synonyms: doc.data().synonyms || [],
          date: doc.data().date,
          constraints: doc.data().constraints,
          priority: doc.data().priority || 5,
        }));

        if (topics.length > 0) {
          const photosSnapshot = await planRef.collection("photo_vault").get();

          for (const photoDoc of photosSnapshot.docs) {
            const data = photoDoc.data();
            const existingMatch = data.aiInference?.topicMatching;

            // Skip if already matched
            if (!forceReprocess && existingMatch?.matchingVersion === TOPIC_MATCHING_VERSION) {
              continue;
            }

            const photo = {
              id: photoDoc.id,
              note: data.note || "",
              ocrText: data.aiInference?.ocrTextClean || "",
              visionTags: data.aiInference?.visionTags || [],
              visionSummary: data.aiInference?.visionSummary || "",
            };

            // Calculate matches
            const matches: TopicMatch[] = [];
            for (const topic of topics) {
              const { score, reasons } = calculateMatchScore(photo, topic);
              if (score > 0.1) {
                matches.push({ topicId: topic.id, topicTitle: topic.title, score, reasons });
              }
            }
            matches.sort((a, b) => b.score - a.score);
            const topMatches = matches.slice(0, 3);

            const bestMatch = topMatches[0];
            let needsClarity = false;
            let clarificationQuestion: string | undefined;

            if (!bestMatch || bestMatch.score < 0.4) {
              needsClarity = true;
              clarificationQuestion = "No clear topic match found";
            } else if (topMatches.length >= 2 && topMatches[1].score > bestMatch.score - 0.1) {
              needsClarity = true;
              clarificationQuestion = `Could be "${bestMatch.topicTitle}" or "${topMatches[1].topicTitle}"`;
            }

            let suggestedUse: SuggestedUse | undefined;
            if (bestMatch) {
              const matchedTopic = topics.find(t => t.id === bestMatch.topicId);
              if (matchedTopic) {
                suggestedUse = determineSuggestedUse(matchedTopic, bestMatch.score);
              }
            }

            await planRef.collection("photo_vault").doc(photo.id).update({
              "aiInference.topicMatching": {
                bestTopicId: bestMatch?.topicId || null,
                bestTopicTitle: bestMatch?.topicTitle || null,
                confidence: bestMatch?.score || 0,
                topMatches,
                needsClarification: needsClarity,
                clarificationQuestion: clarificationQuestion || null,
                suggestedUse: suggestedUse || null,
                matchedAt: FieldValue.serverTimestamp(),
                matchingVersion: TOPIC_MATCHING_VERSION,
              },
              updatedAt: FieldValue.serverTimestamp(),
            });

            photosMatched++;
            if (needsClarity) needsClarification++;
          }
        }
      }

      console.log(`[SmartMatching] Complete: ${topicsExtracted} topics, ${photosMatched} photos matched, ${needsClarification} need clarification`);

      return {
        success: true,
        topicsExtracted,
        photosMatched,
        needsClarification,
      };
    } catch (error) {
      console.error("[SmartMatching] Error:", error);
      return {
        success: false,
        error: error instanceof Error ? error.message : "Smart matching failed",
      };
    }
  }
);

// ============================================================================
// Menu Catalog Functions
// ============================================================================

const MENU_EXTRACTION_VERSION = "1.0.0";
const MENU_LINKING_VERSION = "1.0.0";

/**
 * Internal function to detect and extract menu items from text.
 * Called directly from extractTextFromAttachment after OCR completes.
 * Returns menu catalog ID if created, null otherwise.
 */
async function detectAndExtractMenuInternal(params: {
  workspaceId: string;
  monthId: string;
  attachmentId: string;
  extractedText: string;
  openai: OpenAI;
}): Promise<{ isMenu: boolean; menuCatalogId?: string; itemsExtracted: number }> {
  const { workspaceId, monthId, attachmentId, extractedText, openai } = params;

  // Skip if text is too short
  if (!extractedText || extractedText.trim().length < 20) {
    return { isMenu: false, itemsExtracted: 0 };
  }

  const attachmentRef = db
    .collection("workspaces")
    .doc(workspaceId)
    .collection("monthly_plans")
    .doc(monthId)
    .collection("attachments")
    .doc(attachmentId);

  // Menu detection prompt
  const extractionPrompt = `Analyze this text extracted from an image and determine if it's a menu, specials list, or food/drink offerings.

TEXT:
${extractedText}

DETECTION CRITERIA for menus:
- Multiple dish/item names with descriptions
- Headings like "specials", "menu", "features", "appetizers", "entrees", "desserts", etc.
- Food or drink items with descriptive text
- Structured layout typical of menus

If this IS a menu/specials list, extract each item with:
1. name - The dish/item name (e.g., "Fire Seared Ribeye topped with Char-Grilled Shrimp")
2. description - The description text, preserving useful details like sizes, preparation methods, ingredients (e.g., "10oz hand-cut ribeye, char-grilled jumbo shrimp, brown butter sauce"). DO NOT include prices.
3. beerPairing - If there's a "Pair with" or beer/wine recommendation, extract it exactly (e.g., "Pair with 7258 Blonde Ale"). Set to null if none.
4. tags - Auto-derived lowercase tags from the name and description (e.g., ["ribeye", "steak", "shrimp", "grilled", "seafood"])
5. allergensOrKeywords - Any allergen info or special keywords (optional)
6. availability - If dates or days are mentioned (optional)

Respond with JSON:
{
  "isMenu": true/false,
  "menuTitle": "Title if detected" | null,
  "items": [
    {
      "name": "Item Name",
      "description": "Description without prices",
      "beerPairing": "Pair with X" | null,
      "tags": ["tag1", "tag2"],
      "allergensOrKeywords": ["gluten-free"] | null,
      "availability": { "startDate": "YYYY-MM-DD", "endDate": "YYYY-MM-DD" } | null
    }
  ]
}

If NOT a menu, respond with: { "isMenu": false, "menuTitle": null, "items": [] }`;

  try {
    const completion = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [
        {
          role: "system",
          content: "You are an assistant that analyzes text to detect menus and extract structured menu item data. Return valid JSON only.",
        },
        { role: "user", content: extractionPrompt },
      ],
      temperature: 0.2,
      max_tokens: 3000,
      response_format: { type: "json_object" },
    });

    const responseText = completion.choices[0]?.message?.content || "{}";
    let parsed: {
      isMenu: boolean;
      menuTitle?: string | null;
      items?: ExtractedMenuItem[];
    };

    try {
      parsed = JSON.parse(responseText);
    } catch {
      console.error("[DetectMenu] Failed to parse JSON:", responseText);
      return { isMenu: false, itemsExtracted: 0 };
    }

    // Not a menu
    if (!parsed.isMenu || !parsed.items || parsed.items.length === 0) {
      console.log(`[DetectMenu] Not detected as menu for attachment ${attachmentId}`);
      await attachmentRef.update({
        isMenu: false,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { isMenu: false, itemsExtracted: 0 };
    }

    // Create menu catalog
    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    const menuCatalogId = randomUUID();
    const menuItems = parsed.items.map((item, index) => ({
      id: randomUUID(),
      name: item.name,
      description: item.description || "",
      beerPairing: item.beerPairing || null,
      tags: item.tags || [],
      allergensOrKeywords: item.allergensOrKeywords || null,
      availability: item.availability || null,
      order: index,
    }));

    await planRef.collection("menu_catalogs").doc(menuCatalogId).set({
      id: menuCatalogId,
      monthId,
      attachmentId,
      title: parsed.menuTitle || null,
      items: menuItems,
      extractedAt: FieldValue.serverTimestamp(),
      extractionVersion: MENU_EXTRACTION_VERSION,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    // Update attachment with menu reference
    await attachmentRef.update({
      isMenu: true,
      menuCatalogId,
      updatedAt: FieldValue.serverTimestamp(),
    });

    console.log(`[DetectMenu] Extracted ${menuItems.length} items from attachment ${attachmentId}`);

    return {
      isMenu: true,
      menuCatalogId,
      itemsExtracted: menuItems.length,
    };
  } catch (error) {
    console.error("[DetectMenu] Error:", error);
    return { isMenu: false, itemsExtracted: 0 };
  }
}

// Types for Menu Catalog
interface MenuItemAvailability {
  startDate?: string;
  endDate?: string;
  daysOfWeek?: number[];
}

interface ExtractedMenuItem {
  name: string;
  description: string;
  beerPairing?: string | null;
  tags: string[];
  allergensOrKeywords?: string[];
  availability?: MenuItemAvailability;
}

interface MenuItemMatch {
  menuItemId: string;
  menuItemName: string;
  menuCatalogId: string;
  score: number;
  reasons: string[];
}

// ============================================================================
// extractMenuFromAttachment
// ============================================================================

interface ExtractMenuRequest {
  workspaceId: string;
  monthId: string;
  attachmentId: string;
  extractedText: string;
  forceReextract?: boolean;
}

interface ExtractMenuResponse {
  success: boolean;
  isMenu: boolean;
  menuCatalogId?: string;
  itemsExtracted: number;
  error?: string;
}

/**
 * Detects if text is from a menu and extracts structured menu items.
 * Can be called directly for manual re-extraction.
 */
export const extractMenuFromAttachment = onCall<ExtractMenuRequest>(
  {
    region: "us-central1",
    memory: "512MiB",
    timeoutSeconds: 60,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<ExtractMenuResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, attachmentId, extractedText, forceReextract } = request.data;

    // 2. Validate input
    if (!workspaceId || !monthId || !attachmentId) {
      throw new HttpsError("invalid-argument", "Missing required parameters");
    }

    if (!extractedText || extractedText.trim().length < 20) {
      return { success: true, isMenu: false, itemsExtracted: 0 };
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    // 4. Check if already extracted (unless forced)
    if (!forceReextract) {
      const attachmentDoc = await db
        .collection("workspaces")
        .doc(workspaceId)
        .collection("monthly_plans")
        .doc(monthId)
        .collection("attachments")
        .doc(attachmentId)
        .get();

      if (!attachmentDoc.exists) {
        throw new HttpsError("not-found", "Attachment not found");
      }

      const attachmentData = attachmentDoc.data();
      if (attachmentData?.menuCatalogId) {
        console.log(`[ExtractMenu] Skipping - already extracted for attachment ${attachmentId}`);
        return {
          success: true,
          isMenu: true,
          menuCatalogId: attachmentData.menuCatalogId,
          itemsExtracted: 0, // Already processed
        };
      }
    }

    // 5. Get OpenAI client
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new HttpsError("failed-precondition", "OpenAI API key not configured");
    }
    const openai = new OpenAI({ apiKey });

    // 6. Use internal function to detect and extract menu
    try {
      const result = await detectAndExtractMenuInternal({
        workspaceId,
        monthId,
        attachmentId,
        extractedText,
        openai,
      });

      return {
        success: true,
        isMenu: result.isMenu,
        menuCatalogId: result.menuCatalogId,
        itemsExtracted: result.itemsExtracted,
      };
    } catch (error) {
      console.error("[ExtractMenu] Error:", error);
      return {
        success: false,
        isMenu: false,
        itemsExtracted: 0,
        error: error instanceof Error ? error.message : "Menu extraction failed",
      };
    }
  }
);

// ============================================================================
// linkPhotosToMenuItems
// ============================================================================

interface LinkPhotosToMenuRequest {
  workspaceId: string;
  monthId: string;
  photoIds?: string[];
  forceRelink?: boolean;
}

interface LinkPhotosToMenuResponse {
  success: boolean;
  photosLinked: number;
  needsClarification: number;
  error?: string;
}

// Scoring weights for photo-to-menu-item matching
const MENU_MATCH_WEIGHTS = {
  userNote: 0.40,      // User explicitly described the photo - highest weight
  visionTags: 0.25,    // AI-detected visual elements
  visionSummary: 0.20, // AI description
  ocrText: 0.15,       // Text in the image (might have item name)
};

function calculateMenuItemScore(
  photo: {
    note: string;
    ocrText: string;
    visionTags: string[];
    visionSummary: string;
  },
  menuItem: {
    name: string;
    description: string;
    tags: string[];
  }
): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  // Build searchable terms from menu item
  const searchTerms = [
    ...menuItem.tags,
    ...menuItem.name.toLowerCase().split(/\s+/),
    ...menuItem.description.toLowerCase().split(/\s+/).filter(w => w.length > 3)
  ].map(t => t.toLowerCase().replace(/[^a-z0-9]/g, ""));

  const uniqueTerms = [...new Set(searchTerms)].filter(t => t.length > 2);

  // 1. User note matching (40%)
  if (photo.note) {
    const noteLower = photo.note.toLowerCase();
    const noteMatches = uniqueTerms.filter(term => noteLower.includes(term));
    if (noteMatches.length > 0) {
      const noteScore = Math.min(noteMatches.length / 3, 1) * MENU_MATCH_WEIGHTS.userNote;
      score += noteScore;
      reasons.push(`Note matches: ${noteMatches.slice(0, 3).join(", ")}`);
    }
    // Direct name match in note gets bonus
    if (noteLower.includes(menuItem.name.toLowerCase())) {
      score += 0.15;
      reasons.push(`Note mentions "${menuItem.name}"`);
    }
  }

  // 2. Vision tags matching (25%)
  if (photo.visionTags && photo.visionTags.length > 0) {
    const tagMatches = photo.visionTags.filter(tag => {
      const tagLower = tag.toLowerCase();
      return uniqueTerms.some(term => tagLower.includes(term) || term.includes(tagLower));
    });
    if (tagMatches.length > 0) {
      const tagScore = Math.min(tagMatches.length / 2, 1) * MENU_MATCH_WEIGHTS.visionTags;
      score += tagScore;
      reasons.push(`Visual elements: ${tagMatches.slice(0, 3).join(", ")}`);
    }
  }

  // 3. Vision summary matching (20%)
  if (photo.visionSummary) {
    const summaryLower = photo.visionSummary.toLowerCase();
    const summaryMatches = uniqueTerms.filter(term => summaryLower.includes(term));
    if (summaryMatches.length > 0) {
      const summaryScore = Math.min(summaryMatches.length / 3, 1) * MENU_MATCH_WEIGHTS.visionSummary;
      score += summaryScore;
      reasons.push(`AI description matches: ${summaryMatches.slice(0, 2).join(", ")}`);
    }
  }

  // 4. OCR text matching (15%)
  if (photo.ocrText) {
    const ocrLower = photo.ocrText.toLowerCase();
    // Direct item name match in OCR is strong signal
    if (ocrLower.includes(menuItem.name.toLowerCase())) {
      score += MENU_MATCH_WEIGHTS.ocrText;
      reasons.push(`Image text contains "${menuItem.name}"`);
    } else {
      const ocrMatches = uniqueTerms.filter(term => ocrLower.includes(term));
      if (ocrMatches.length > 0) {
        const ocrScore = Math.min(ocrMatches.length / 3, 1) * MENU_MATCH_WEIGHTS.ocrText;
        score += ocrScore;
        reasons.push(`Image text matches: ${ocrMatches.slice(0, 2).join(", ")}`);
      }
    }
  }

  return { score: Math.min(score, 1), reasons };
}

export const linkPhotosToMenuItems = onCall<LinkPhotosToMenuRequest>(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 120,
  },
  async (request): Promise<LinkPhotosToMenuResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, photoIds, forceRelink } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    // 4. Load all menu catalogs and flatten items
    const catalogsSnapshot = await planRef.collection("menu_catalogs").get();
    const allMenuItems: Array<{
      id: string;
      catalogId: string;
      name: string;
      description: string;
      tags: string[];
    }> = [];

    catalogsSnapshot.docs.forEach(doc => {
      const data = doc.data();
      const catalogId = doc.id;
      const items = data.items || [];
      items.forEach((item: { id: string; name: string; description: string; tags: string[] }) => {
        allMenuItems.push({
          id: item.id,
          catalogId,
          name: item.name,
          description: item.description || "",
          tags: item.tags || [],
        });
      });
    });

    if (allMenuItems.length === 0) {
      console.log("[LinkPhotos] No menu items found");
      return { success: true, photosLinked: 0, needsClarification: 0 };
    }

    console.log(`[LinkPhotos] Found ${allMenuItems.length} menu items across ${catalogsSnapshot.size} catalogs`);

    // 5. Load photos
    const photosSnapshot = await planRef.collection("photo_vault").get();

    const photos = photosSnapshot.docs
      .filter(doc => !photoIds || photoIds.includes(doc.id))
      .map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          note: data.note || "",
          ocrText: data.aiInference?.ocrTextClean || "",
          visionTags: data.aiInference?.visionTags || [],
          visionSummary: data.aiInference?.visionSummary || "",
          existingLink: data.aiInference?.menuItemLinking,
        };
      });

    // 6. Match each photo to menu items
    let photosLinked = 0;
    let needsClarification = 0;

    for (const photo of photos) {
      // Skip if already linked (unless force relink)
      if (!forceRelink && photo.existingLink?.linkingVersion === MENU_LINKING_VERSION) {
        continue;
      }

      // Calculate scores for all menu items
      const matches: MenuItemMatch[] = [];

      for (const menuItem of allMenuItems) {
        const { score, reasons } = calculateMenuItemScore(photo, menuItem);
        if (score > 0.15) {
          matches.push({
            menuItemId: menuItem.id,
            menuItemName: menuItem.name,
            menuCatalogId: menuItem.catalogId,
            score,
            reasons,
          });
        }
      }

      // Sort by score descending
      matches.sort((a, b) => b.score - a.score);
      const topMatches = matches.slice(0, 3);

      // Determine best match and if clarification needed
      const bestMatch = topMatches[0];
      let needsClarity = false;
      let clarificationQuestion: string | undefined;

      if (!bestMatch || bestMatch.score < 0.3) {
        // No strong match - don't link but note for clarification
        needsClarity = true;
        clarificationQuestion = "Which menu item is this photo for?";
      } else if (topMatches.length >= 2 && topMatches[1].score > bestMatch.score - 0.15) {
        // Top 2 scores are very close
        needsClarity = true;
        clarificationQuestion = `Is this photo for "${bestMatch.menuItemName}" or "${topMatches[1].menuItemName}"?`;
      }

      // 7. Update photo with linking results
      const photoRef = planRef.collection("photo_vault").doc(photo.id);

      await photoRef.update({
        "aiInference.menuItemLinking": {
          matchedMenuItemId: bestMatch?.menuItemId || null,
          matchedMenuItemName: bestMatch?.menuItemName || null,
          matchedMenuCatalogId: bestMatch?.menuCatalogId || null,
          confidence: bestMatch?.score || 0,
          topMatches,
          needsClarification: needsClarity,
          clarificationQuestion: clarificationQuestion || null,
          linkedAt: FieldValue.serverTimestamp(),
          linkingVersion: MENU_LINKING_VERSION,
        },
        updatedAt: FieldValue.serverTimestamp(),
      });

      if (bestMatch && bestMatch.score >= 0.3) {
        photosLinked++;
      }
      if (needsClarity) {
        needsClarification++;
      }
    }

    console.log(`[LinkPhotos] Linked ${photosLinked} photos, ${needsClarification} need clarification`);

    return {
      success: true,
      photosLinked,
      needsClarification,
    };
  }
);

// ============================================================================
// runMenuLinking (Orchestrator - extracts menus then links photos)
// ============================================================================

interface RunMenuLinkingRequest {
  workspaceId: string;
  monthId: string;
  forceReprocess?: boolean;
}

interface RunMenuLinkingResponse {
  success: boolean;
  menusDetected: number;
  itemsExtracted: number;
  photosLinked: number;
  needsClarification: number;
  error?: string;
}

export const runMenuLinking = onCall<RunMenuLinkingRequest>(
  {
    region: "us-central1",
    memory: "512MiB",
    timeoutSeconds: 180,
    secrets: ["OPENAI_API_KEY"],
  },
  async (request): Promise<RunMenuLinkingResponse> => {
    // 1. Auth check
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Must be authenticated");
    }

    const uid = request.auth.uid;
    const { workspaceId, monthId, forceReprocess } = request.data;

    // 2. Validate input
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new HttpsError("invalid-argument", "workspaceId is required");
    }
    if (!monthId || typeof monthId !== "string") {
      throw new HttpsError("invalid-argument", "monthId is required");
    }

    // 3. Check workspace membership
    const memberDoc = await db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("members")
      .doc(uid)
      .get();

    if (!memberDoc.exists) {
      throw new HttpsError("permission-denied", "Not a member of this workspace");
    }

    let menusDetected = 0;
    let totalItemsExtracted = 0;
    let photosLinked = 0;
    let needsClarification = 0;

    const planRef = db
      .collection("workspaces")
      .doc(workspaceId)
      .collection("monthly_plans")
      .doc(monthId);

    try {
      // 4. Find attachments with OCR text that haven't been processed for menus
      const attachmentsSnapshot = await planRef.collection("attachments").get();

      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) {
        throw new HttpsError("failed-precondition", "OpenAI API key not configured");
      }
      const openai = new OpenAI({ apiKey });

      for (const attachmentDoc of attachmentsSnapshot.docs) {
        const data = attachmentDoc.data();

        // Skip if no text or already processed (unless forced)
        if (!data.extractedText || data.extractedText.length < 20) continue;
        if (!forceReprocess && data.menuCatalogId) continue;

        console.log(`[MenuLinking] Processing attachment ${attachmentDoc.id}`);

        // Detect and extract menu
        const extractionPrompt = `Analyze this text and determine if it's a menu/specials list.

TEXT:
${data.extractedText}

If this IS a menu, extract items with:
- name: The dish/item name
- description: Description text (NO prices)
- tags: Auto-derived lowercase tags

Respond with JSON:
{
  "isMenu": true/false,
  "menuTitle": "Title" | null,
  "items": [{ "name": "...", "description": "...", "tags": ["..."] }]
}`;

        const completion = await openai.chat.completions.create({
          model: "gpt-4o",
          messages: [
            { role: "system", content: "Analyze text for menu items. Return valid JSON." },
            { role: "user", content: extractionPrompt },
          ],
          temperature: 0.2,
          max_tokens: 3000,
          response_format: { type: "json_object" },
        });

        const parsed = JSON.parse(completion.choices[0]?.message?.content || "{}");

        if (parsed.isMenu && parsed.items && parsed.items.length > 0) {
          menusDetected++;

          const menuCatalogId = randomUUID();
          const menuItems = parsed.items.map((item: ExtractedMenuItem, index: number) => ({
            id: randomUUID(),
            name: item.name,
            description: item.description || "",
            tags: item.tags || [],
            order: index,
          }));

          await planRef.collection("menu_catalogs").doc(menuCatalogId).set({
            id: menuCatalogId,
            monthId,
            attachmentId: attachmentDoc.id,
            title: parsed.menuTitle || null,
            items: menuItems,
            extractedAt: FieldValue.serverTimestamp(),
            extractionVersion: MENU_EXTRACTION_VERSION,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });

          await attachmentDoc.ref.update({
            isMenu: true,
            menuCatalogId,
            updatedAt: FieldValue.serverTimestamp(),
          });

          totalItemsExtracted += menuItems.length;
          console.log(`[MenuLinking] Extracted ${menuItems.length} items from ${attachmentDoc.id}`);
        } else {
          await attachmentDoc.ref.update({
            isMenu: false,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }

      // 5. Now link photos to menu items
      const catalogsSnapshot = await planRef.collection("menu_catalogs").get();
      const allMenuItems: Array<{
        id: string;
        catalogId: string;
        name: string;
        description: string;
        tags: string[];
      }> = [];

      catalogsSnapshot.docs.forEach(doc => {
        const data = doc.data();
        (data.items || []).forEach((item: { id: string; name: string; description: string; tags: string[] }) => {
          allMenuItems.push({
            id: item.id,
            catalogId: doc.id,
            name: item.name,
            description: item.description || "",
            tags: item.tags || [],
          });
        });
      });

      if (allMenuItems.length > 0) {
        const photosSnapshot = await planRef.collection("photo_vault").get();

        for (const photoDoc of photosSnapshot.docs) {
          const data = photoDoc.data();

          if (!forceReprocess && data.aiInference?.menuItemLinking?.linkingVersion === MENU_LINKING_VERSION) {
            continue;
          }

          const photo = {
            note: data.note || "",
            ocrText: data.aiInference?.ocrTextClean || "",
            visionTags: data.aiInference?.visionTags || [],
            visionSummary: data.aiInference?.visionSummary || "",
          };

          const matches: MenuItemMatch[] = [];
          for (const menuItem of allMenuItems) {
            const { score, reasons } = calculateMenuItemScore(photo, menuItem);
            if (score > 0.15) {
              matches.push({
                menuItemId: menuItem.id,
                menuItemName: menuItem.name,
                menuCatalogId: menuItem.catalogId,
                score,
                reasons,
              });
            }
          }
          matches.sort((a, b) => b.score - a.score);
          const topMatches = matches.slice(0, 3);
          const bestMatch = topMatches[0];

          let needsClarity = false;
          let clarificationQuestion: string | undefined;

          if (!bestMatch || bestMatch.score < 0.3) {
            needsClarity = true;
            clarificationQuestion = "Which menu item is this photo for?";
          } else if (topMatches.length >= 2 && topMatches[1].score > bestMatch.score - 0.15) {
            needsClarity = true;
            clarificationQuestion = `Is this for "${bestMatch.menuItemName}" or "${topMatches[1].menuItemName}"?`;
          }

          await photoDoc.ref.update({
            "aiInference.menuItemLinking": {
              matchedMenuItemId: bestMatch?.menuItemId || null,
              matchedMenuItemName: bestMatch?.menuItemName || null,
              matchedMenuCatalogId: bestMatch?.menuCatalogId || null,
              confidence: bestMatch?.score || 0,
              topMatches,
              needsClarification: needsClarity,
              clarificationQuestion: clarificationQuestion || null,
              linkedAt: FieldValue.serverTimestamp(),
              linkingVersion: MENU_LINKING_VERSION,
            },
            updatedAt: FieldValue.serverTimestamp(),
          });

          if (bestMatch && bestMatch.score >= 0.3) photosLinked++;
          if (needsClarity) needsClarification++;
        }
      }

      console.log(`[MenuLinking] Complete: ${menusDetected} menus, ${totalItemsExtracted} items, ${photosLinked} photos linked`);

      return {
        success: true,
        menusDetected,
        itemsExtracted: totalItemsExtracted,
        photosLinked,
        needsClarification,
      };
    } catch (error) {
      console.error("[MenuLinking] Error:", error);
      return {
        success: false,
        menusDetected,
        itemsExtracted: totalItemsExtracted,
        photosLinked,
        needsClarification,
        error: error instanceof Error ? error.message : "Menu linking failed",
      };
    }
  }
);
