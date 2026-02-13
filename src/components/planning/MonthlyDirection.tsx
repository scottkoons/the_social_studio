"use client";

import { useState, useEffect, useCallback } from "react";
import { useAutosave } from "@/hooks/useAutosave";
import { Check, Loader2 } from "lucide-react";
import { VoiceInputButton } from "@/components/ui/VoiceInputButton";

interface MonthlyDirectionProps {
    initialValue: string;
    onSave: (direction: string) => Promise<void>;
    onChange?: (direction: string) => void;  // Callback for live value changes
    disabled?: boolean;
}

export function MonthlyDirection({ initialValue, onSave, onChange, disabled }: MonthlyDirectionProps) {
    const [value, setValue] = useState(initialValue);

    // Update local state when initialValue changes (e.g., month switch)
    useEffect(() => {
        setValue(initialValue);
    }, [initialValue]);

    const handleSave = useCallback(async (data: Record<string, unknown>) => {
        const direction = data.direction as string;
        await onSave(direction);
    }, [onSave]);

    const { queueSave, isSaving, lastSavedAt } = useAutosave({
        debounceMs: 1000,
        onSave: handleSave,
    });

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const newValue = e.target.value;
        setValue(newValue);
        onChange?.(newValue);  // Notify parent of live change
        queueSave({ direction: newValue });
    };

    const handleVoiceTranscript = useCallback((text: string) => {
        // Append transcript to existing value with space separator
        const newValue = value ? `${value} ${text}` : text;
        setValue(newValue);
        onChange?.(newValue);  // Notify parent of live change
        queueSave({ direction: newValue });
    }, [value, queueSave, onChange]);

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <label className="text-sm font-medium text-[var(--text-secondary)]">
                        Monthly Direction
                    </label>
                    <VoiceInputButton
                        onTranscript={handleVoiceTranscript}
                        disabled={disabled}
                        size="sm"
                    />
                </div>
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                    {isSaving && (
                        <>
                            <Loader2 size={12} className="animate-spin" />
                            <span>Saving...</span>
                        </>
                    )}
                    {!isSaving && lastSavedAt && (
                        <>
                            <Check size={12} className="text-[var(--status-success)]" />
                            <span>Saved</span>
                        </>
                    )}
                </div>
            </div>
            <textarea
                value={value}
                onChange={handleChange}
                disabled={disabled}
                placeholder="Tell me about this month...

Examples:
• This month's beers are Vanilla Porter and Strawberries & Cream Ale
• Big Game party on the 8th — don't say Super Bowl
• Valentine's focus on the 13th–14th
• Don't tease March until late in the month"
                className="w-full min-h-[200px] p-4 bg-[var(--input-bg)] border border-[var(--input-border)] rounded-lg text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-y focus:outline-none focus:ring-2 focus:ring-[var(--input-focus-ring)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            />
            <p className="text-xs text-[var(--text-muted)]">
                Write anything you&apos;d tell a consultant about this month. No format required.
            </p>
        </div>
    );
}

export default MonthlyDirection;
