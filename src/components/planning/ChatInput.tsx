"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Send, Loader2 } from "lucide-react";
import { VoiceInputButton } from "@/components/ui/VoiceInputButton";

interface ChatInputProps {
    onSend: (message: string) => Promise<void>;
    disabled?: boolean;
    isSending?: boolean;
    placeholder?: string;
}

export function ChatInput({
    onSend,
    disabled = false,
    isSending = false,
    placeholder = "Type a message...",
}: ChatInputProps) {
    const [message, setMessage] = useState("");
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    // Auto-resize textarea
    useEffect(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = "auto";
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 120)}px`;
        }
    }, [message]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!message.trim() || disabled || isSending) return;

        const messageToSend = message.trim();
        setMessage("");
        await onSend(messageToSend);
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            handleSubmit(e);
        }
    };

    const handleVoiceTranscript = useCallback((text: string) => {
        // Append transcript to existing message with space separator
        setMessage((prev) => prev ? `${prev} ${text}` : text);
    }, []);

    return (
        <form onSubmit={handleSubmit} className="flex gap-2 items-end">
            <div className="flex-1 relative">
                <textarea
                    ref={textareaRef}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={placeholder}
                    disabled={disabled || isSending}
                    rows={1}
                    className="w-full pl-4 pr-10 py-3 bg-[var(--input-bg)] border border-[var(--input-border)] rounded-xl text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none focus:outline-none focus:ring-2 focus:ring-[var(--input-focus-ring)] disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ minHeight: "48px", maxHeight: "120px" }}
                />
                <div className="absolute right-2 bottom-3">
                    <VoiceInputButton
                        onTranscript={handleVoiceTranscript}
                        disabled={disabled || isSending}
                        size="sm"
                    />
                </div>
            </div>
            <button
                type="submit"
                disabled={!message.trim() || disabled || isSending}
                className="flex-shrink-0 w-12 h-12 flex items-center justify-center bg-[var(--accent-primary)] text-white rounded-xl hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
                {isSending ? (
                    <Loader2 size={20} className="animate-spin" />
                ) : (
                    <Send size={20} />
                )}
            </button>
        </form>
    );
}

export default ChatInput;
