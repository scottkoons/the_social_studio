"use client";

import { Mic, MicOff } from "lucide-react";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { useCallback, useEffect, useState } from "react";

interface VoiceInputButtonProps {
    onTranscript: (text: string) => void;
    disabled?: boolean;
    className?: string;
    size?: "sm" | "md";
}

export function VoiceInputButton({
    onTranscript,
    disabled = false,
    className = "",
    size = "md",
}: VoiceInputButtonProps) {
    const [showError, setShowError] = useState<string | null>(null);

    // Accumulate transcript as user speaks
    const handleTranscript = useCallback((text: string, isFinal: boolean) => {
        if (isFinal) {
            // Add space before appending if there's already text
            onTranscript(text);
        }
    }, [onTranscript]);

    const {
        isListening,
        isSupported,
        error,
        toggleListening,
    } = useVoiceInput({
        onTranscript: handleTranscript,
        continuous: true,
    });

    // Show error briefly then hide
    useEffect(() => {
        if (error) {
            setShowError(error);
            const timer = setTimeout(() => setShowError(null), 3000);
            return () => clearTimeout(timer);
        }
    }, [error]);

    // Don't render if voice input isn't supported
    if (!isSupported) {
        return null;
    }

    const iconSize = size === "sm" ? 14 : 16;
    const buttonPadding = size === "sm" ? "p-1" : "p-1.5";

    return (
        <div className="relative">
            <button
                type="button"
                onClick={toggleListening}
                disabled={disabled}
                title={isListening ? "Stop listening" : "Voice input"}
                className={`
                    ${buttonPadding} rounded-lg transition-all
                    ${isListening
                        ? "bg-[var(--status-error)] text-white animate-pulse"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)]"
                    }
                    ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}
                    ${className}
                `}
            >
                {isListening ? (
                    <MicOff size={iconSize} />
                ) : (
                    <Mic size={iconSize} />
                )}
            </button>

            {/* Error tooltip */}
            {showError && (
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 text-xs text-white bg-[var(--status-error)] rounded whitespace-nowrap z-10">
                    {showError}
                </div>
            )}
        </div>
    );
}

export default VoiceInputButton;
