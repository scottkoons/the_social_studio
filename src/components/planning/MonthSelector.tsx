"use client";

import { useMemo } from "react";
import { format, addMonths, startOfMonth } from "date-fns";
import { ChevronDown } from "lucide-react";

interface MonthSelectorProps {
    selectedMonth: string; // "YYYY-MM"
    onChange: (monthId: string) => void;
}

export function MonthSelector({ selectedMonth, onChange }: MonthSelectorProps) {
    // Generate rolling 12 months starting from current month
    const months = useMemo(() => {
        const today = new Date();
        const currentMonth = startOfMonth(today);

        return Array.from({ length: 12 }, (_, i) => {
            const month = addMonths(currentMonth, i);
            return {
                id: format(month, "yyyy-MM"),
                label: format(month, "MMMM yyyy"),
                shortLabel: format(month, "MMM yyyy"),
            };
        });
    }, []);

    return (
        <div className="relative">
            <select
                value={selectedMonth}
                onChange={(e) => onChange(e.target.value)}
                className="w-full appearance-none bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-lg px-4 py-3 pr-10 text-lg font-semibold text-[var(--text-primary)] cursor-pointer hover:border-[var(--border-primary-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--input-focus-ring)] transition-colors"
            >
                {months.map((month) => (
                    <option key={month.id} value={month.id}>
                        {month.label}
                    </option>
                ))}
            </select>
            <ChevronDown
                size={20}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none"
            />
        </div>
    );
}

export default MonthSelector;
