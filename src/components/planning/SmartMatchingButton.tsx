"use client";

import { useState } from "react";
import { Wand2, Loader2, Check, AlertCircle } from "lucide-react";

interface SmartMatchingResult {
    success: boolean;
    topicsExtracted?: number;
    photosMatched?: number;
    needsClarification?: number;
    error?: string;
}

interface SmartMatchingButtonProps {
    onRunMatching: (options?: {
        extractTopics?: boolean;
        matchPhotos?: boolean;
        forceReprocess?: boolean;
    }) => Promise<SmartMatchingResult | null>;
    disabled?: boolean;
    hasPhotos?: boolean;
    hasContent?: boolean; // direction/attachments
}

export function SmartMatchingButton({
    onRunMatching,
    disabled = false,
    hasPhotos = false,
    hasContent = false,
}: SmartMatchingButtonProps) {
    const [isRunning, setIsRunning] = useState(false);
    const [lastResult, setLastResult] = useState<SmartMatchingResult | null>(null);
    const [showResult, setShowResult] = useState(false);

    const canRun = hasPhotos && hasContent && !disabled && !isRunning;

    const handleClick = async () => {
        if (!canRun) return;

        setIsRunning(true);
        setLastResult(null);
        setShowResult(false);

        try {
            const result = await onRunMatching();
            setLastResult(result);
            setShowResult(true);

            // Auto-hide success message after 5 seconds
            if (result?.success) {
                setTimeout(() => setShowResult(false), 5000);
            }
        } finally {
            setIsRunning(false);
        }
    };

    // Determine button content
    let buttonContent;
    if (isRunning) {
        buttonContent = (
            <>
                <Loader2 size={14} className="animate-spin" />
                <span>Matching...</span>
            </>
        );
    } else if (showResult && lastResult?.success) {
        buttonContent = (
            <>
                <Check size={14} />
                <span>Matched</span>
            </>
        );
    } else if (showResult && lastResult && !lastResult.success) {
        buttonContent = (
            <>
                <AlertCircle size={14} />
                <span>Error</span>
            </>
        );
    } else {
        buttonContent = (
            <>
                <Wand2 size={14} />
                <span>Match Photos</span>
            </>
        );
    }

    // Determine button style
    let buttonStyle = "text-[var(--accent-primary)] border-[var(--accent-primary)]/30 hover:bg-[var(--accent-bg)]";
    if (isRunning) {
        buttonStyle = "text-yellow-400 border-yellow-400/30 bg-yellow-500/10";
    } else if (showResult && lastResult?.success) {
        buttonStyle = "text-green-400 border-green-400/30 bg-green-500/10";
    } else if (showResult && lastResult && !lastResult.success) {
        buttonStyle = "text-red-400 border-red-400/30 bg-red-500/10";
    }

    return (
        <div className="relative">
            <button
                onClick={handleClick}
                disabled={!canRun}
                className={`
                    flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium
                    border rounded-lg transition-colors
                    disabled:opacity-50 disabled:cursor-not-allowed
                    ${buttonStyle}
                `}
                title={
                    !hasContent
                        ? "Add direction or attachments first"
                        : !hasPhotos
                        ? "Upload photos first"
                        : "Match photos to extracted topics"
                }
            >
                {buttonContent}
            </button>

            {/* Result tooltip */}
            {showResult && lastResult && (
                <div className={`
                    absolute top-full left-0 mt-2 px-3 py-2 text-xs
                    rounded-lg shadow-lg border z-10 min-w-[200px]
                    ${lastResult.success
                        ? "bg-green-900/90 border-green-500/30 text-green-100"
                        : "bg-red-900/90 border-red-500/30 text-red-100"
                    }
                `}>
                    {lastResult.success ? (
                        <div className="space-y-1">
                            {lastResult.topicsExtracted !== undefined && lastResult.topicsExtracted > 0 && (
                                <p>{lastResult.topicsExtracted} topics extracted</p>
                            )}
                            {lastResult.photosMatched !== undefined && (
                                <p>{lastResult.photosMatched} photos matched</p>
                            )}
                            {lastResult.needsClarification !== undefined && lastResult.needsClarification > 0 && (
                                <p className="text-yellow-300">{lastResult.needsClarification} need clarification</p>
                            )}
                        </div>
                    ) : (
                        <p>{lastResult.error || "Matching failed"}</p>
                    )}
                </div>
            )}
        </div>
    );
}

export default SmartMatchingButton;
