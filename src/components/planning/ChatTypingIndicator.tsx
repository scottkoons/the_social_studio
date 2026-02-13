"use client";

import { Bot } from "lucide-react";

export function ChatTypingIndicator() {
    return (
        <div className="flex gap-3">
            {/* Avatar */}
            <div className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-[var(--bg-tertiary)] border border-[var(--border-primary)]">
                <Bot size={16} className="text-[var(--accent-primary)]" />
            </div>

            {/* Typing indicator */}
            <div className="bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-2xl rounded-bl-md px-4 py-3">
                <div className="flex gap-1.5">
                    <span className="w-2 h-2 bg-[var(--text-muted)] rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
                    <span className="w-2 h-2 bg-[var(--text-muted)] rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
                    <span className="w-2 h-2 bg-[var(--text-muted)] rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
                </div>
            </div>
        </div>
    );
}

export default ChatTypingIndicator;
