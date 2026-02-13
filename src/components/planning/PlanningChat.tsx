"use client";

import { useRef, useEffect, useState } from "react";
import { Bot, AlertCircle, Play, FileText, ImageIcon, Paperclip, RotateCcw, AlertTriangle, Check, Loader2, Trash2 } from "lucide-react";
import { MonthlyPlan, PlanningAttachment, PhotoVaultItem } from "@/lib/types";
import { usePlanningChat } from "@/hooks/usePlanningChat";
import ChatMessage from "./ChatMessage";
import ChatInput from "./ChatInput";
import ChatTypingIndicator from "./ChatTypingIndicator";
import PreflightModal from "./PreflightModal";
import ContextEditorModal from "./ContextEditorModal";

type PreflightIssue = "too-few-photos" | "too-many-photos" | null;
type InterviewState = "not-started" | "preflight" | "started";

// Snapshot of inputs at the time of interview start
// Stores actual text for direction (needed for AI context) + hashes for change detection
interface InputSnapshot {
    directionText: string;      // Actual text for AI context
    directionHash: string;      // Hash for change detection
    photoIds: string[];
    photoNotesHash: string;
    attachmentIds: string[];
}

// Enable debug mode via URL param: ?debug=1
const isDebugMode = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("debug") === "1";

interface PlanningChatProps {
    monthId: string;
    plan: MonthlyPlan | null;
    photos: PhotoVaultItem[];
    attachments: PlanningAttachment[];
    direction: string;
    onDirectionChange: (direction: string) => void;
    onDirectionSave: (direction: string) => Promise<void>;
    onPhotoNoteUpdate: (photoId: string, note: string) => Promise<void>;
    daysInMonth: number;
    monthName: string;
    onExpandPhotos: () => void;
}

const LOW_PHOTO_THRESHOLD = 10;

// Simple hash function for change detection
function simpleHash(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    return hash.toString(36);
}

export function PlanningChat({
    monthId,
    plan,
    photos,
    attachments,
    direction,
    onDirectionChange,
    onDirectionSave,
    onPhotoNoteUpdate,
    daysInMonth,
    monthName,
    onExpandPhotos,
}: PlanningChatProps) {
    const { sendMessage, clearChatHistory, isSending, error } = usePlanningChat({ monthId, plan });
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const chatHistory = plan?.chatHistory || [];

    // Derive counts from arrays
    const photoCount = photos.length;
    const attachmentCount = attachments.length;

    // Interview state
    const [interviewState, setInterviewState] = useState<InterviewState>(
        chatHistory.length > 0 ? "started" : "not-started"
    );
    const [preflightIssue, setPreflightIssue] = useState<PreflightIssue>(null);
    const [aiChoosePhotos, setAiChoosePhotos] = useState(false);
    const [showContextEditor, setShowContextEditor] = useState(false);
    const [isRestarting, setIsRestarting] = useState(false);
    const [isClearing, setIsClearing] = useState(false);

    // Input snapshot - captured ONLY when interview starts/restarts
    // This must remain fixed until restart
    const [inputSnapshot, setInputSnapshot] = useState<InputSnapshot | null>(null);

    // Syncing state - true while waiting for inputs to stabilize after start/restart
    const [isSyncing, setIsSyncing] = useState(false);

    // Refs for debounced snapshot capture
    const lastHashRef = useRef<string>("");
    const stableTimerRef = useRef<NodeJS.Timeout | null>(null);
    const syncTimeoutRef = useRef<NodeJS.Timeout | null>(null); // Hard timeout fail-safe
    const pendingSnapshotRef = useRef<boolean>(false);

    // Guard to prevent multiple restarts and block page refresh effect during restart
    const restartInFlightRef = useRef<boolean>(false);

    // Guard to prevent page refresh effect from running multiple times
    const pageRefreshHandledRef = useRef<boolean>(false);

    // Guard to prevent double-start of interview
    const startInFlightRef = useRef<boolean>(false);

    // ========== CHANGE DETECTION (no memoization - inline every render) ==========

    // Compute individual hashes for debugging
    const directionHash = simpleHash(direction);
    const photoIdsHash = simpleHash(photos.map(p => p.id).sort().join(","));
    const photoNotesHash = simpleHash(photos.map(p => `${p.id}:${p.note || ""}`).sort().join("|"));
    const attachmentIdsHash = simpleHash(attachments.map(a => a.id).sort().join(","));

    // Compute current hash from LIVE props (STABLE fields only)
    // Uses pre-computed hashes for consistency with snapshot comparison
    // Excludes: timestamps, OCR status, upload progress, transient UI state
    const currentHash = simpleHash(
        directionHash +
        "|photos:" + photos.map(p => p.id).sort().join(",") +
        "|notes:" + photoNotesHash +
        "|attach:" + attachments.map(a => a.id).sort().join(",")
    );

    // Compute snapshot hash (or "none" if no snapshot)
    // MUST use same structure as currentHash for accurate comparison
    const snapshotHash = inputSnapshot
        ? simpleHash(
            inputSnapshot.directionHash +
            "|photos:" + inputSnapshot.photoIds.join(",") +
            "|notes:" + inputSnapshot.photoNotesHash +
            "|attach:" + inputSnapshot.attachmentIds.join(",")
        )
        : "none";

    // Detect if inputs changed - but NOT during syncing
    const inputsChanged = !isSyncing &&
        inputSnapshot !== null &&
        chatHistory.length > 0 &&
        currentHash !== snapshotHash;

    // Debug logging (only in debug mode and when syncing)
    if (isDebugMode && isSyncing) {
        console.log("[SYNC DEBUG]", {
            timestamp: new Date().toISOString(),
            isSyncing,
            pendingSnapshot: pendingSnapshotRef.current,
            lastHash: lastHashRef.current.substring(0, 8),
            currentHash: currentHash.substring(0, 8),
            hashChanged: currentHash !== lastHashRef.current,
            // Individual hashes for debugging
            directionHash: directionHash.substring(0, 8),
            photoIdsHash: photoIdsHash.substring(0, 8),
            photoNotesHash: photoNotesHash.substring(0, 8),
            attachmentIdsHash: attachmentIdsHash.substring(0, 8),
            // Raw counts
            directionLen: direction.length,
            photoCount: photos.length,
            attachmentCount: attachments.length,
            photoNotesCount: photos.filter(p => p.note?.trim()).length,
        });
    }

    // Helper function to capture snapshot (used by debounce and timeout)
    // Uses ref for guard to avoid stale closure issues
    const captureSnapshot = (source: string) => {
        // Guard against double-capture (use ref to get current value, not stale closure)
        if (!pendingSnapshotRef.current) {
            if (isDebugMode) console.log(`[SYNC] captureSnapshot(${source}) SKIPPED - already completed`);
            return;
        }

        if (isDebugMode) console.log(`[SYNC] SNAPSHOT SET (${source})`);
        const snapshot: InputSnapshot = {
            directionText: direction,  // Store actual text for AI context
            directionHash: directionHash,
            photoIds: photos.map(p => p.id).sort(),
            photoNotesHash: photoNotesHash,
            attachmentIds: attachments.map(a => a.id).sort(),
        };
        // Debug: Log direction details to verify correct text is captured
        if (isDebugMode) {
            console.log("[SYNC] Snapshot values:", {
                directionLen: direction.length,
                directionLast50: direction.slice(-50),
                directionHash: directionHash.substring(0, 8),
                photoIds: snapshot.photoIds,
                photoNotesHash: photoNotesHash.substring(0, 8),
                attachmentIds: snapshot.attachmentIds,
            });
        }

        setInputSnapshot(snapshot);
        setIsSyncing(false);
        pendingSnapshotRef.current = false;

        // Clear any remaining timers
        if (stableTimerRef.current) {
            clearTimeout(stableTimerRef.current);
            stableTimerRef.current = null;
        }
        if (syncTimeoutRef.current) {
            clearTimeout(syncTimeoutRef.current);
            syncTimeoutRef.current = null;
        }
        if (isDebugMode) console.log("[SYNC] SYNC END");
    };

    // Debounced snapshot capture - waits for hash to stabilize for 500ms
    // IMPORTANT: Only depends on currentHash to avoid cleanup issues with array references
    useEffect(() => {
        // Only run when we're actively syncing
        if (!isSyncing || !pendingSnapshotRef.current) {
            return;
        }

        const hashChanged = currentHash !== lastHashRef.current;

        if (hashChanged) {
            if (isDebugMode) console.log("[SYNC] DEBOUNCE RESET", { prev: lastHashRef.current.substring(0, 8), new: currentHash.substring(0, 8) });
            lastHashRef.current = currentHash;

            // Clear existing stability timer
            if (stableTimerRef.current) {
                clearTimeout(stableTimerRef.current);
            }

            // Start new stability timer
            stableTimerRef.current = setTimeout(() => {
                if (isDebugMode) console.log("[SYNC] DEBOUNCE FIRED / STABLE");
                captureSnapshot("debounce");
            }, 500);
        }

        // NO cleanup function here - we don't want to clear the timer on re-renders
        // The timer will be cleared by captureSnapshot or the hard timeout
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentHash, isSyncing]); // Only react to hash changes and sync state

    // Hard timeout fail-safe - ensures we never hang forever
    useEffect(() => {
        if (!isSyncing) return;

        if (isDebugMode) console.log("[SYNC] Starting hard timeout (2000ms)");

        syncTimeoutRef.current = setTimeout(() => {
            if (pendingSnapshotRef.current) {
                if (isDebugMode) console.warn("[SYNC] TIMEOUT — forcing snapshot after 2000ms");
                captureSnapshot("timeout");
            }
        }, 2000);

        return () => {
            if (syncTimeoutRef.current) {
                clearTimeout(syncTimeoutRef.current);
                syncTimeoutRef.current = null;
            }
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isSyncing]); // Only start/clear timeout when sync state changes

    // Generate change summary (inline, no memo)
    let changeSummary = "";
    if (inputSnapshot && inputsChanged) {
        const changes: string[] = [];

        // Check direction
        const currentDirHash = simpleHash(direction);
        if (inputSnapshot.directionHash !== currentDirHash) {
            changes.push("direction updated");
        }

        // Check photos
        const currentPhotoIds = photos.map(p => p.id).sort();
        const addedPhotos = currentPhotoIds.filter(id => !inputSnapshot.photoIds.includes(id)).length;
        const removedPhotos = inputSnapshot.photoIds.filter(id => !currentPhotoIds.includes(id)).length;
        if (addedPhotos > 0) changes.push(`+${addedPhotos} photo${addedPhotos > 1 ? "s" : ""}`);
        if (removedPhotos > 0) changes.push(`-${removedPhotos} photo${removedPhotos > 1 ? "s" : ""}`);

        // Check photo notes
        const currentNotesHash = simpleHash(photos.map(p => `${p.id}:${p.note || ""}`).sort().join("|"));
        if (inputSnapshot.photoNotesHash !== currentNotesHash && addedPhotos === 0 && removedPhotos === 0) {
            changes.push("photo notes updated");
        }

        // Check attachments
        const currentAttachIds = attachments.map(a => a.id).sort();
        const addedAttach = currentAttachIds.filter(id => !inputSnapshot.attachmentIds.includes(id)).length;
        const removedAttach = inputSnapshot.attachmentIds.filter(id => !currentAttachIds.includes(id)).length;
        if (addedAttach > 0) changes.push(`+${addedAttach} attachment${addedAttach > 1 ? "s" : ""}`);
        if (removedAttach > 0) changes.push(`-${removedAttach} attachment${removedAttach > 1 ? "s" : ""}`);

        changeSummary = changes.join(", ");
    }

    // ========== END CHANGE DETECTION ==========

    // Calculate OCR stats for debug - both attachments and photos
    const attachmentsWithOcr = attachments.filter(a => a.extractedText);
    const photosWithOcr = photos.filter(p =>
        p.aiInference?.extractedText && p.aiInference.extractedText.length > 0
    );
    const photosWithNotes = photos.filter(p => p.note?.trim());

    const totalAttachmentOcrChars = attachmentsWithOcr.reduce((sum, a) => sum + (a.extractedText?.length || 0), 0);
    const totalPhotoOcrChars = photosWithOcr.reduce((sum, p) =>
        sum + (p.aiInference?.extractedText?.join("").length || 0), 0);
    const _totalOcrChars = totalAttachmentOcrChars + totalPhotoOcrChars;
    const totalOcrSources = attachmentsWithOcr.length + photosWithOcr.length;

    // Check if start button should be enabled
    const hasInputs = direction.trim().length > 0 || photoCount > 0 || attachmentCount > 0;

    // Scroll to bottom when new messages arrive
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [chatHistory.length, isSending]);

    // PAGE REFRESH ONLY: Restore interview state if chat history exists
    // This effect ONLY runs ONCE on mount to handle page refresh scenarios
    // It must NOT trigger on chatHistory changes during normal use
    useEffect(() => {
        // Skip if already handled
        if (pageRefreshHandledRef.current) return;

        // Skip if restart is in progress
        if (restartInFlightRef.current) return;

        // Only act if there's existing chat history AND we're in "not-started" state
        // This indicates a page refresh where the interview was previously started
        if (chatHistory.length > 0 && interviewState === "not-started") {
            if (isDebugMode) console.log("[PageRefresh] Restoring interview state from existing chat");
            pageRefreshHandledRef.current = true;
            setInterviewState("started");

            // Capture a snapshot if we don't have one
            if (!inputSnapshot && !isSyncing) {
                if (isDebugMode) console.log("[PageRefresh] Capturing snapshot for existing interview");
                setIsSyncing(true);
                lastHashRef.current = ""; // Reset to trigger stability check
                pendingSnapshotRef.current = true;
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []); // Empty deps - only run on mount

    // Cleanup all timers on unmount
    useEffect(() => {
        return () => {
            if (stableTimerRef.current) {
                clearTimeout(stableTimerRef.current);
                stableTimerRef.current = null;
            }
            if (syncTimeoutRef.current) {
                clearTimeout(syncTimeoutRef.current);
                syncTimeoutRef.current = null;
            }
        };
    }, []);

    // Handle start interview click
    const handleStartInterview = () => {
        if (isDebugMode) console.log("[HandleStart] Running preflight checks...");
        // Run preflight checks
        if (photoCount > 0 && photoCount < LOW_PHOTO_THRESHOLD) {
            setPreflightIssue("too-few-photos");
            setInterviewState("preflight");
            return;
        }

        if (photoCount > daysInMonth) {
            setPreflightIssue("too-many-photos");
            setInterviewState("preflight");
            return;
        }

        // No issues, start interview
        if (isDebugMode) console.log("[HandleStart] Preflight passed, starting interview");
        startInterviewWithReflection();
    };

    // Start the actual interview with AI reflection
    // Uses debounced snapshot to wait for inputs to stabilize
    // IDEMPOTENT: Only starts if not already started and not in restart flow
    const startInterviewWithReflection = async () => {
        // Guard: if already started and not in restart flow, ignore
        if (startInFlightRef.current) {
            if (isDebugMode) console.log("[StartInterview] IGNORED - start already in flight");
            return;
        }
        if (interviewState === "started" && !restartInFlightRef.current) {
            if (isDebugMode) console.log("[StartInterview] IGNORED - interview already started");
            return;
        }

        startInFlightRef.current = true;
        setInterviewState("started");
        setPreflightIssue(null);

        // Trigger debounced snapshot capture
        if (isDebugMode) {
            console.log("[SYNC] SYNC START (startInterviewWithReflection)", {
                directionLen: direction.length,
                photoCount: photos.length,
                attachmentCount: attachments.length,
                attachmentsWithOcr: attachments.filter(a => a.extractedText).length,
            });
        }
        setIsSyncing(true);
        lastHashRef.current = ""; // Reset to trigger stability check
        pendingSnapshotRef.current = true;

        // Send initial message to trigger AI reflection
        const contextNote = aiChoosePhotos
            ? " (Note: User has more photos than days - AI should select best-fit subset)"
            : "";

        try {
            await sendMessage(
                `[SYSTEM: Interview started. Begin with a reflection of what you understand about the owner's inputs for ${monthName}, then proceed with strategy recommendations.${contextNote}]`,
                true // isInitial flag
            );
        } finally {
            startInFlightRef.current = false;
        }
    };

    // Handle restart interview
    // Guarded to prevent multiple simultaneous restarts
    const handleRestartInterview = async () => {
        // Guard: if restart is already in progress, ignore
        if (restartInFlightRef.current) {
            if (isDebugMode) console.log("[Restart] IGNORED - restart already in flight");
            return;
        }

        // Set guard immediately
        restartInFlightRef.current = true;
        setIsRestarting(true);
        if (isDebugMode) console.log("[Restart] Starting restart...");

        try {
            // Clear the chat history
            await clearChatHistory();

            // Reset state - clear snapshot, will be recreated via debounce
            setInterviewState("not-started");
            setAiChoosePhotos(false);
            setInputSnapshot(null);
            setIsSyncing(false);

            // Clear any pending timers
            if (stableTimerRef.current) {
                clearTimeout(stableTimerRef.current);
                stableTimerRef.current = null;
            }
            if (syncTimeoutRef.current) {
                clearTimeout(syncTimeoutRef.current);
                syncTimeoutRef.current = null;
            }
            pendingSnapshotRef.current = false;
            lastHashRef.current = "";

            // Small delay to let state settle, then run preflight
            // Keep restartInFlightRef true until interview actually starts
            setTimeout(() => {
                if (isDebugMode) console.log("[Restart] Starting new interview...");
                handleStartInterview();
                // Clear the guard AFTER starting (not before)
                restartInFlightRef.current = false;
                setIsRestarting(false);
            }, 100);
        } catch (err) {
            console.error("[Restart] Error during restart:", err);
            // Always clear guard on error
            restartInFlightRef.current = false;
            setIsRestarting(false);
            setIsSyncing(false);
        }
    };

    // Preflight handlers
    const handleUploadMore = () => {
        setPreflightIssue(null);
        setInterviewState("not-started");
        onExpandPhotos();
    };

    const handleContinueAnyway = () => {
        startInterviewWithReflection();
    };

    const handleReviewPhotos = () => {
        setPreflightIssue(null);
        setInterviewState("not-started");
        onExpandPhotos();
    };

    const handleLetAIChoose = () => {
        setAiChoosePhotos(true);
        startInterviewWithReflection();
    };

    const handleCancelPreflight = () => {
        setPreflightIssue(null);
        setInterviewState("not-started");
    };

    // Handle clear chat (like typing "clear" in CLI)
    const handleClearChat = async () => {
        if (isClearing || isSending) return;

        setIsClearing(true);
        try {
            await clearChatHistory();

            // Reset interview state
            setInterviewState("not-started");
            setAiChoosePhotos(false);
            setInputSnapshot(null);
            setIsSyncing(false);

            // Clear any pending timers
            if (stableTimerRef.current) {
                clearTimeout(stableTimerRef.current);
                stableTimerRef.current = null;
            }
            if (syncTimeoutRef.current) {
                clearTimeout(syncTimeoutRef.current);
                syncTimeoutRef.current = null;
            }
            pendingSnapshotRef.current = false;
            lastHashRef.current = "";
        } catch (err) {
            console.error("[ClearChat] Error:", err);
        } finally {
            setIsClearing(false);
        }
    };

    // Determine interview control bar state
    const interviewHasStarted = chatHistory.length > 0 || interviewState === "started";

    return (
        <div className="flex flex-col h-full">
            {/* Header: Title + Debug */}
            <div className="px-4 py-2.5 border-b border-[var(--border-primary)] bg-[var(--bg-card)]">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-[var(--accent-bg)] flex items-center justify-center">
                            <Bot size={16} className="text-[var(--accent-primary)]" />
                        </div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                            Planning Assistant
                        </h3>
                    </div>
                    <div className="flex items-center gap-2">
                        {/* Clear chat button - only show when there's chat history */}
                        {chatHistory.length > 0 && (
                            <button
                                onClick={handleClearChat}
                                disabled={isClearing || isSending}
                                className="flex items-center gap-1 px-2 py-1 text-xs text-[var(--text-muted)] hover:text-red-500 bg-[var(--bg-tertiary)] hover:bg-red-500/10 rounded transition-colors disabled:opacity-50"
                                title="Clear chat history"
                            >
                                {isClearing ? (
                                    <Loader2 size={12} className="animate-spin" />
                                ) : (
                                    <Trash2 size={12} />
                                )}
                                <span className="hidden sm:inline">Clear</span>
                            </button>
                        )}
                        {/* Context Editor button */}
                        {(totalOcrSources > 0 || photosWithNotes.length > 0 || direction.trim() || photos.length > 0) && (
                            <button
                                onClick={() => setShowContextEditor(true)}
                                className="flex items-center gap-1 px-2 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] bg-[var(--bg-tertiary)] hover:bg-[var(--bg-secondary)] rounded transition-colors"
                                title="View and edit context for the assistant"
                            >
                                <FileText size={12} />
                                <span className="hidden sm:inline">Context</span>
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* DEBUG: Change detection status - only visible with ?debug=1 */}
            {isDebugMode && (
                <div className="px-4 py-2 bg-purple-100 dark:bg-purple-900/30 border-b border-purple-300 dark:border-purple-700 text-xs font-mono">
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                        <span>syncing: <strong className={isSyncing ? "text-blue-600" : ""}>{String(isSyncing)}</strong></span>
                        <span>snap: <strong>{snapshotHash.substring(0, 8)}</strong></span>
                        <span>curr: <strong>{currentHash.substring(0, 8)}</strong></span>
                        <span>changed: <strong className={inputsChanged ? "text-red-600" : "text-green-600"}>{String(inputsChanged)}</strong></span>
                        <span>dir: {direction.length}c</span>
                        <span>photos: {photos.length}</span>
                        <span>attach: {attachments.length} ({attachments.filter(a => a.extractedText).length} OCR)</span>
                    </div>
                </div>
            )}

            {/* Interview Control Bar - Always visible */}
            <div className={`px-4 py-3 border-b ${
                inputsChanged && interviewHasStarted
                    ? "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/50"
                    : "bg-[var(--bg-secondary)] border-[var(--border-primary)]"
            }`}>
                {/* State A: Interview not started */}
                {!interviewHasStarted && interviewState !== "preflight" && (
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                                <FileText size={14} />
                                <span className="text-xs">{direction.trim() ? "✓" : "—"}</span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                                <ImageIcon size={14} />
                                <span className="text-xs">{photoCount}</span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[var(--text-muted)]">
                                <Paperclip size={14} />
                                <span className="text-xs">{attachmentCount}</span>
                            </div>
                        </div>
                        <button
                            onClick={handleStartInterview}
                            disabled={!hasInputs || isSending}
                            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                                hasInputs && !isSending
                                    ? "bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-primary-hover)]"
                                    : "bg-[var(--bg-tertiary)] text-[var(--text-muted)] cursor-not-allowed"
                            }`}
                        >
                            <Play size={16} />
                            Start Interview
                        </button>
                    </div>
                )}

                {/* State: Preflight checking */}
                {interviewState === "preflight" && (
                    <div className="flex items-center justify-center gap-2 text-[var(--text-muted)]">
                        <RotateCcw size={14} className="animate-spin" />
                        <span className="text-sm">Checking inputs...</span>
                    </div>
                )}

                {/* State: Syncing (waiting for inputs to stabilize after start/restart) */}
                {interviewHasStarted && isSyncing && interviewState !== "preflight" && (
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                            <div className="flex items-center gap-1.5 text-blue-600 dark:text-blue-500">
                                <Loader2 size={16} className="animate-spin" />
                                <span className="text-sm font-medium">Syncing...</span>
                            </div>
                        </div>
                        <button
                            disabled
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-[var(--text-muted)] bg-[var(--bg-tertiary)] border border-[var(--border-primary)] opacity-50 cursor-not-allowed"
                        >
                            <RotateCcw size={14} />
                            <span>Restart</span>
                        </button>
                    </div>
                )}

                {/* State B: Interview started, inputs unchanged, not syncing */}
                {interviewHasStarted && !inputsChanged && !isSyncing && interviewState !== "preflight" && (
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                            <div className="flex items-center gap-1.5 text-green-600 dark:text-green-500">
                                <Check size={16} strokeWidth={2.5} />
                                <span className="text-sm font-medium">Up to date</span>
                            </div>
                            {plan?.aiContext?.currentPhase && (
                                <span className="text-xs text-[var(--text-muted)] px-2 py-0.5 bg-[var(--bg-tertiary)] rounded">
                                    {plan.aiContext.currentPhase}
                                </span>
                            )}
                        </div>
                        <button
                            onClick={handleRestartInterview}
                            disabled={isSending || isRestarting}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] bg-[var(--bg-tertiary)] hover:bg-[var(--bg-primary)] border border-[var(--border-primary)] transition-colors disabled:opacity-50"
                            title="Start over with a fresh interview"
                        >
                            <RotateCcw size={14} className={isRestarting ? "animate-spin" : ""} />
                            <span>Restart</span>
                        </button>
                    </div>
                )}

                {/* State C: Interview started, inputs changed, not syncing */}
                {interviewHasStarted && inputsChanged && !isSyncing && interviewState !== "preflight" && (
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex flex-col gap-0.5 min-w-0">
                            <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-500">
                                <AlertTriangle size={16} />
                                <span className="text-sm font-medium">Inputs changed</span>
                            </div>
                            <p className="text-xs text-amber-600/80 dark:text-amber-400/80 truncate pl-6">
                                {changeSummary}
                            </p>
                        </div>
                        <button
                            onClick={handleRestartInterview}
                            disabled={isSending || isRestarting}
                            className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-amber-500 text-white hover:bg-amber-600 transition-colors disabled:opacity-50 flex-shrink-0"
                        >
                            <RotateCcw size={16} className={isRestarting ? "animate-spin" : ""} />
                            Restart Interview
                        </button>
                    </div>
                )}
            </div>

            {/* Chat messages area */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {!interviewHasStarted && interviewState !== "preflight" ? (
                    // Pre-interview state
                    <div className="flex flex-col items-center justify-center h-full text-center px-4">
                        <div className="w-16 h-16 rounded-full bg-[var(--accent-bg)] flex items-center justify-center mb-4">
                            <Bot size={32} className="text-[var(--accent-primary)]" />
                        </div>
                        <h3 className="text-lg font-semibold text-[var(--text-primary)] mb-2">
                            Ready to Plan
                        </h3>
                        <p className="text-sm text-[var(--text-secondary)] max-w-sm mb-4">
                            Add your monthly direction, photos, and attachments in the left panel,
                            then click <span className="font-medium text-[var(--accent-primary)]">Start Interview</span> above.
                        </p>
                        {!hasInputs && (
                            <p className="text-xs text-[var(--text-muted)] bg-[var(--bg-tertiary)] px-3 py-1.5 rounded-full">
                                Add at least one input to begin
                            </p>
                        )}
                    </div>
                ) : chatHistory.length === 0 ? (
                    // Interview started but no messages yet (AI is generating first response)
                    <div className="flex flex-col items-center justify-center h-full">
                        <ChatTypingIndicator />
                        <p className="text-sm text-[var(--text-muted)] mt-4">
                            Reviewing your inputs...
                        </p>
                    </div>
                ) : (
                    // Active chat
                    <>
                        {chatHistory.map((msg) => (
                            <ChatMessage key={msg.id} message={msg} monthId={monthId} />
                        ))}
                        {isSending && <ChatTypingIndicator />}
                        <div ref={messagesEndRef} />
                    </>
                )}
            </div>

            {/* Error display */}
            {error && (
                <div className="mx-4 mb-2 flex items-center gap-2 px-3 py-2 bg-[var(--status-error)]/10 border border-[var(--status-error)]/20 rounded-lg">
                    <AlertCircle size={14} className="text-[var(--status-error)]" />
                    <p className="text-xs text-[var(--status-error)]">{error}</p>
                </div>
            )}

            {/* Input area - only enabled when interview is started */}
            <div className="p-3 border-t border-[var(--border-primary)]">
                {interviewState === "started" && chatHistory.length > 0 ? (
                    <ChatInput
                        onSend={sendMessage}
                        isSending={isSending}
                        placeholder="Reply to the Planning Assistant..."
                    />
                ) : (
                    <div className="px-3 py-2 bg-[var(--bg-tertiary)] rounded-lg text-center">
                        <p className="text-xs text-[var(--text-muted)]">
                            {interviewState === "preflight"
                                ? "Resolve the photo check to continue"
                                : isRestarting
                                ? "Restarting interview..."
                                : chatHistory.length === 0 && interviewState === "started"
                                ? "Generating initial reflection..."
                                : "Click Start to begin the interview"}
                        </p>
                    </div>
                )}
            </div>

            {/* Preflight Modal */}
            {preflightIssue && (
                <PreflightModal
                    issue={preflightIssue}
                    photoCount={photoCount}
                    daysInMonth={daysInMonth}
                    monthName={monthName}
                    onUploadMore={handleUploadMore}
                    onContinueAnyway={handleContinueAnyway}
                    onReviewPhotos={handleReviewPhotos}
                    onLetAIChoose={handleLetAIChoose}
                    onCancel={handleCancelPreflight}
                />
            )}

            {/* Context Editor Modal */}
            <ContextEditorModal
                isOpen={showContextEditor}
                onClose={() => setShowContextEditor(false)}
                direction={direction}
                onDirectionChange={onDirectionChange}
                onDirectionSave={onDirectionSave}
                photos={photos}
                onPhotoNoteUpdate={onPhotoNoteUpdate}
                attachments={attachments}
            />
        </div>
    );
}

export default PlanningChat;
