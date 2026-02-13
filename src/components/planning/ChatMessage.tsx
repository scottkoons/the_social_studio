"use client";

import { useState, useMemo } from "react";
import { ChatMessage as ChatMessageType } from "@/lib/types";
import { Bot, User, ChevronDown, ChevronRight, CalendarCheck, AlertTriangle } from "lucide-react";
import { extractProposedPosts, getMessageWithoutJsonBlocks, getActionSummary, getLastParseError, getLastParseWarning } from "@/lib/parseProposedPosts";
import PlanPreview from "./PlanPreview";

interface ChatMessageProps {
    message: ChatMessageType;
    monthId?: string;
}

export function ChatMessage({ message, monthId }: ChatMessageProps) {
    const isUser = message.role === "user";
    const [showPlanPreview, setShowPlanPreview] = useState(false);

    // Check if this assistant message contains proposed posts
    // Wrapped in try-catch to prevent render crashes from malformed JSON
    const { proposedPosts, parseError, parseWarning } = useMemo(() => {
        if (isUser) return { proposedPosts: null, parseError: null, parseWarning: null };
        try {
            const posts = extractProposedPosts(message.content);
            // Get parse error (only relevant if posts is null but there was an attempt)
            const error = posts === null ? getLastParseError() : null;
            // Get parse warning (e.g., truncation detected)
            const warning = getLastParseWarning();
            return { proposedPosts: posts, parseError: error, parseWarning: warning };
        } catch (err) {
            console.error("[ChatMessage] Error extracting proposed posts:", err);
            return {
                proposedPosts: null,
                parseWarning: null,
                parseError: {
                    type: "invalid_json" as const,
                    message: `Failed to parse planner response: ${err instanceof Error ? err.message : "Unknown error"}`,
                },
            };
        }
    }, [isUser, message.content]);

    // Get the action summary if present (wrapped for safety)
    const actionSummary = useMemo(() => {
        if (isUser) return null;
        try {
            return getActionSummary(message.content);
        } catch {
            return null;
        }
    }, [isUser, message.content]);

    // Get display content (without JSON blocks if there are proposed posts)
    const displayContent = useMemo(() => {
        try {
            if (proposedPosts) {
                return getMessageWithoutJsonBlocks(message.content);
            }
            return message.content;
        } catch {
            return message.content;
        }
    }, [message.content, proposedPosts]);

    return (
        <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : ""}`}>
            {/* Avatar */}
            <div
                className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${
                    isUser
                        ? "bg-[var(--accent-primary)]"
                        : "bg-[var(--bg-tertiary)] border border-[var(--border-primary)]"
                }`}
            >
                {isUser ? (
                    <User size={16} className="text-white" />
                ) : (
                    <Bot size={16} className="text-[var(--accent-primary)]" />
                )}
            </div>

            {/* Message content */}
            <div className="flex-1 min-w-0 max-w-[80%]">
                {/* Message bubble */}
                <div
                    className={`rounded-2xl px-4 py-2.5 ${
                        isUser
                            ? "bg-[var(--accent-primary)] text-white rounded-br-md"
                            : "bg-[var(--bg-secondary)] text-[var(--text-primary)] border border-[var(--border-primary)] rounded-bl-md"
                    }`}
                >
                    <p className="text-sm whitespace-pre-wrap leading-relaxed">{displayContent}</p>

                    {/* Show context summary for assistant messages if available */}
                    {!isUser && message.metadata?.contextSummary && (
                        <div className="mt-2 pt-2 border-t border-[var(--border-primary)]">
                            <p className="text-xs text-[var(--text-muted)] italic">
                                {message.metadata.contextSummary}
                            </p>
                        </div>
                    )}
                </div>

                {/* Parse error display */}
                {parseError && (
                    <div className="mt-2 flex items-start gap-2 px-3 py-2 text-sm bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-lg">
                        <AlertTriangle size={16} className="text-amber-600 dark:text-amber-500 mt-0.5 flex-shrink-0" />
                        <div>
                            <p className="font-medium text-amber-800 dark:text-amber-200">
                                {parseError.type === "potential_truncation" ? "Planner output may be truncated" : "Planner returned invalid JSON"}
                            </p>
                            <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                                {parseError.message}
                            </p>
                            {parseError.expectedCount && parseError.actualCount && (
                                <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                                    Expected: {parseError.expectedCount}, Found: {parseError.actualCount}
                                </p>
                            )}
                        </div>
                    </div>
                )}

                {/* Truncation warning display (separate from error) */}
                {parseWarning && parseWarning.type === "potential_truncation" && !parseError && (
                    <div className="mt-2 flex items-start gap-2 px-3 py-2 text-sm bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-lg">
                        <AlertTriangle size={16} className="text-amber-600 dark:text-amber-500 mt-0.5 flex-shrink-0" />
                        <div>
                            <p className="font-medium text-amber-800 dark:text-amber-200">
                                Possible truncation detected
                            </p>
                            <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                                {parseWarning.message}
                            </p>
                            {parseWarning.expectedCount && parseWarning.actualCount && (
                                <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                                    Expected: ~{parseWarning.expectedCount}, Found: {parseWarning.actualCount}
                                </p>
                            )}
                        </div>
                    </div>
                )}

                {/* Proposed posts indicator and preview */}
                {proposedPosts && proposedPosts.length > 0 && (
                    <div className="mt-2">
                        <button
                            onClick={() => setShowPlanPreview(!showPlanPreview)}
                            className="w-full flex flex-col items-start gap-1 px-3 py-2 text-sm font-medium text-[var(--accent-primary)] bg-[var(--accent-bg)] border border-[var(--accent-primary)]/30 rounded-lg hover:bg-[var(--accent-primary)]/10 transition-colors"
                        >
                            <span className="w-full flex items-center justify-between gap-2">
                                <span className="flex items-center gap-2">
                                    <CalendarCheck size={16} />
                                    {proposedPosts.length} Post{proposedPosts.length !== 1 ? "s" : ""} Ready to Place
                                </span>
                                {showPlanPreview ? (
                                    <ChevronDown size={16} />
                                ) : (
                                    <ChevronRight size={16} />
                                )}
                            </span>
                            {actionSummary && (
                                <span className="text-xs text-[var(--text-secondary)] font-normal">
                                    {actionSummary}
                                </span>
                            )}
                        </button>

                        {showPlanPreview && monthId && (
                            <div className="mt-2">
                                <PlanPreview
                                    posts={proposedPosts}
                                    monthId={monthId}
                                    onCancel={() => setShowPlanPreview(false)}
                                    mode="place"
                                />
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

export default ChatMessage;
