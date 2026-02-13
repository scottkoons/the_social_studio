import { PostDay, getPostDocId } from "./types";

/**
 * Normalizes various date formats to YYYY-MM-DD.
 * Supports:
 * - YYYY-MM-DD (pass through)
 * - M/D/YY or MM/DD/YY (e.g., 2/3/26 -> 2026-02-03)
 * - M/D/YYYY or MM/DD/YYYY (e.g., 2/3/2026 -> 2026-02-03)
 * Returns null if format is not recognized.
 */
function normalizeDateFormat(input: string): string | null {
    const trimmed = input.trim();

    // Already in YYYY-MM-DD format
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        return trimmed;
    }

    // M/D/YY or MM/DD/YY format (e.g., 2/3/26)
    const shortMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    if (shortMatch) {
        const month = parseInt(shortMatch[1], 10);
        const day = parseInt(shortMatch[2], 10);
        let year = parseInt(shortMatch[3], 10);

        // Convert 2-digit year to 4-digit (assume 20xx for years 00-99)
        year = year < 100 ? 2000 + year : year;

        if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
            return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
    }

    // M/D/YYYY or MM/DD/YYYY format (e.g., 2/3/2026)
    const longMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (longMatch) {
        const month = parseInt(longMatch[1], 10);
        const day = parseInt(longMatch[2], 10);
        const year = parseInt(longMatch[3], 10);

        if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2000) {
            return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
    }

    return null;
}

export interface TextCsvRow {
    date: string;
    platform: "IG" | "FB";
    starterText: string;
    postText: string;
}

export interface ParseResult {
    success: boolean;
    rows?: TextCsvRow[];
    error?: string;
}

export interface ImportValidationResult {
    valid: boolean;
    error?: string;
    toUpdate: ImportMatch[];
    toCreate: ImportMatch[];
}

export interface ImportMatch {
    key: string;
    postId: string;
    platform: "IG" | "FB";
    date: string;
    oldStarterText: string;
    newStarterText: string;
    oldText: string;
    newText: string;
}

/**
 * Escapes a string for CSV format.
 * - Wraps in double quotes if contains comma, quote, or newline
 * - Escapes internal double quotes by doubling them
 */
function escapeCsvField(value: string): string {
    const needsQuotes = /[,"\n\r]/.test(value);
    if (!needsQuotes) {
        return value;
    }
    const escaped = value.replace(/"/g, '""');
    return `"${escaped}"`;
}

/**
 * Combines caption and hashtags into a single post text.
 */
function buildPostText(caption: string, hashtags: string[]): string {
    const hashtagStr = hashtags.join(" ");
    if (caption && hashtagStr) {
        return `${caption}\n\n${hashtagStr}`;
    }
    return caption || hashtagStr;
}

/**
 * Generates a CSV string for text export.
 * Format: date,platform,starterText,postText
 */
export function generateTextCsv(posts: PostDay[]): string {
    const header = "date,platform,starterText,postText";
    const rows: string[] = [header];

    for (const post of posts) {
        const starterText = post.starterText || "";
        const igCaption = post.ai?.ig?.caption || "";
        const igHashtags = post.ai?.ig?.hashtags || [];
        const fbCaption = post.ai?.fb?.caption || "";
        const fbHashtags = post.ai?.fb?.hashtags || [];

        const igText = buildPostText(igCaption, igHashtags);
        const fbText = buildPostText(fbCaption, fbHashtags);

        // Export IG row if has content (or starterText)
        if (igText || starterText) {
            rows.push([
                post.date,
                "IG",
                escapeCsvField(starterText),
                escapeCsvField(igText),
            ].join(","));
        }

        // Export FB row if has content (or starterText)
        if (fbText || starterText) {
            rows.push([
                post.date,
                "FB",
                escapeCsvField(starterText),
                escapeCsvField(fbText),
            ].join(","));
        }
    }

    return rows.join("\n");
}

/**
 * Parses a CSV line handling quoted fields with commas and newlines.
 */
function parseCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const char = line[i];

        if (inQuotes) {
            if (char === '"') {
                // Check for escaped quote
                if (i + 1 < line.length && line[i + 1] === '"') {
                    current += '"';
                    i++; // Skip next quote
                } else {
                    inQuotes = false;
                }
            } else {
                current += char;
            }
        } else {
            if (char === '"') {
                inQuotes = true;
            } else if (char === ',') {
                fields.push(current.trim());
                current = "";
            } else {
                current += char;
            }
        }
    }

    // Add last field
    fields.push(current.trim());

    return fields;
}

/**
 * Parses CSV content that may have multi-line quoted fields.
 */
function parseFullCsv(content: string): string[][] {
    const rows: string[][] = [];
    const lines = content.split(/\r?\n/);

    let currentLine = "";
    let inQuotes = false;

    for (const line of lines) {
        if (currentLine) {
            currentLine += "\n" + line;
        } else {
            currentLine = line;
        }

        // Count quotes to determine if we're inside a quoted field
        const quoteCount = (currentLine.match(/"/g) || []).length;
        // Simple heuristic: if odd number of quotes, we're still inside a quoted field
        inQuotes = quoteCount % 2 !== 0;

        if (!inQuotes) {
            if (currentLine.trim()) {
                rows.push(parseCsvLine(currentLine));
            }
            currentLine = "";
        }
    }

    // Handle any remaining line
    if (currentLine.trim()) {
        rows.push(parseCsvLine(currentLine));
    }

    return rows;
}

/**
 * Parses a text CSV file content.
 * Format: date,platform,starterText,postText
 */
export function parseTextCsv(content: string): ParseResult {
    // Remove BOM if present (Excel adds this)
    let cleanContent = content;
    if (content.charCodeAt(0) === 0xFEFF) {
        cleanContent = content.slice(1);
        console.log("[CSV Parse] Removed BOM");
    }

    console.log("[CSV Parse] Content length:", cleanContent.length);
    console.log("[CSV Parse] First 300 chars:", JSON.stringify(cleanContent.slice(0, 300)));
    console.log("[CSV Parse] First 10 char codes:", Array.from(cleanContent.slice(0, 10)).map(c => c.charCodeAt(0)));

    const rows = parseFullCsv(cleanContent);
    console.log("[CSV Parse] Parsed rows:", rows.length);
    if (rows.length > 0) {
        console.log("[CSV Parse] Header row:", JSON.stringify(rows[0]));
        console.log("[CSV Parse] First data row:", rows.length > 1 ? JSON.stringify(rows[1]) : "none");
    }

    if (rows.length === 0) {
        return { success: false, error: "CSV file is empty" };
    }

    // Validate header - be more flexible with matching
    const header = rows[0].map(h => h.toLowerCase().trim().replace(/[^a-z]/g, ''));
    console.log("[CSV Parse] Normalized header:", header);
    const expectedHeader = ["date", "platform", "startertext", "posttext"];

    if (header.length < 4 ||
        header[0] !== expectedHeader[0] ||
        header[1] !== expectedHeader[1] ||
        header[2] !== expectedHeader[2] ||
        header[3] !== expectedHeader[3]) {
        return {
            success: false,
            error: `Invalid header. Expected: date,platform,starterText,postText. Got: ${rows[0].join(",")}`,
        };
    }

    const dataRows: TextCsvRow[] = [];
    const seenKeys = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];

        if (row.length < 4) {
            return {
                success: false,
                error: `Row ${i + 1} has insufficient columns (expected 4, got ${row.length})`,
            };
        }

        const rawDate = row[0].trim();
        const platform = row[1].toUpperCase().trim();
        const starterText = row[2] || "";
        const postText = row[3] || "";

        // Convert date to YYYY-MM-DD format (handle multiple input formats)
        const date = normalizeDateFormat(rawDate);
        if (!date) {
            return {
                success: false,
                error: `Row ${i + 1}: Invalid date format "${rawDate}". Supported formats: YYYY-MM-DD, M/D/YY, MM/DD/YYYY.`,
            };
        }

        // Validate platform
        if (platform !== "IG" && platform !== "FB") {
            return {
                success: false,
                error: `Row ${i + 1}: Invalid platform "${platform}". Must be "IG" or "FB".`,
            };
        }

        // Check for duplicate keys
        const key = `${date}|${platform}`;
        if (seenKeys.has(key)) {
            return {
                success: false,
                error: `Duplicate key found: ${platform} on ${date}. Each date+platform combination must be unique.`,
            };
        }
        seenKeys.add(key);

        dataRows.push({
            date,
            platform: platform as "IG" | "FB",
            starterText,
            postText,
        });
    }

    return { success: true, rows: dataRows };
}

/**
 * Builds a key for matching posts.
 */
export function buildKey(platform: "IG" | "FB", date: string): string {
    return `${date}|${platform}`;
}

/**
 * Validates import data against existing posts.
 */
export function validateImport(
    csvRows: TextCsvRow[],
    posts: PostDay[]
): ImportValidationResult {
    const toUpdate: ImportMatch[] = [];
    const toCreate: ImportMatch[] = [];

    // Build a map of posts by date (posts can have both IG and FB content)
    const postByDate = new Map<string, { post: PostDay; postId: string }>();

    for (const post of posts) {
        // Skip unscheduled posts (null date) - CSV import only works with scheduled posts
        if (!post.date) continue;
        const postId = getPostDocId(post);
        postByDate.set(post.date, { post, postId });
    }

    for (const row of csvRows) {
        const key = buildKey(row.platform, row.date);
        const postData = postByDate.get(row.date);

        if (!postData) {
            // No existing post for this date - will create new
            toCreate.push({
                key,
                postId: row.date, // Use date as doc ID for new posts
                platform: row.platform,
                date: row.date,
                oldStarterText: "",
                newStarterText: row.starterText,
                oldText: "",
                newText: row.postText,
            });
            continue;
        }

        const { post, postId } = postData;
        const oldStarterText = post.starterText || "";
        const oldCaption = row.platform === "IG"
            ? post.ai?.ig?.caption || ""
            : post.ai?.fb?.caption || "";
        const oldHashtags = row.platform === "IG"
            ? post.ai?.ig?.hashtags || []
            : post.ai?.fb?.hashtags || [];
        const oldText = buildPostText(oldCaption, oldHashtags);

        toUpdate.push({
            key,
            postId,
            platform: row.platform,
            date: row.date,
            oldStarterText,
            newStarterText: row.starterText,
            oldText,
            newText: row.postText,
        });
    }

    return {
        valid: true,
        toUpdate,
        toCreate,
    };
}

/**
 * Parses postText back into caption and hashtags.
 * Hashtags are identified by # prefix.
 */
export function parsePostText(postText: string): { caption: string; hashtags: string[] } {
    const lines = postText.split("\n");
    const captionLines: string[] = [];
    const hashtags: string[] = [];

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        // Check if line is all hashtags
        const words = trimmed.split(/\s+/);
        const allHashtags = words.every(w => w.startsWith("#"));

        if (allHashtags) {
            hashtags.push(...words.filter(w => w.length > 1));
        } else {
            captionLines.push(trimmed);
        }
    }

    return {
        caption: captionLines.join("\n"),
        hashtags,
    };
}

/**
 * Triggers download of a text file.
 */
export function downloadTextCsv(content: string, filename: string): void {
    const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    URL.revokeObjectURL(url);
}

/**
 * Generates a filename for text export.
 */
export function getTextExportFilename(): string {
    const date = new Date().toISOString().split("T")[0];
    return `post-text-export-${date}.csv`;
}
