"use client";

import { UtensilsCrossed, AlertTriangle } from "lucide-react";

interface MenuLinkBadgeProps {
    menuItemName?: string;
    confidence?: number;
    needsClarification?: boolean;
    onClick?: () => void;
}

/**
 * Badge displayed on PhotoVaultItem thumbnails to show menu item linking status.
 * Shows the matched menu item name with confidence-based color coding.
 */
export function MenuLinkBadge({
    menuItemName,
    confidence = 0,
    needsClarification = false,
    onClick,
}: MenuLinkBadgeProps) {
    // Don't render if no menu item linked
    if (!menuItemName && !needsClarification) {
        return null;
    }

    // Determine color based on confidence
    let bgColor = "bg-orange-500/80";
    const textColor = "text-white";

    if (needsClarification) {
        bgColor = "bg-orange-500/80";
    } else if (confidence >= 0.7) {
        bgColor = "bg-emerald-500/80";
    } else if (confidence >= 0.4) {
        bgColor = "bg-yellow-500/80";
    }

    // Truncate name for display
    const displayName = menuItemName
        ? menuItemName.length > 12
            ? menuItemName.slice(0, 11) + "…"
            : menuItemName
        : "?";

    return (
        <button
            onClick={(e) => {
                e.stopPropagation();
                onClick?.();
            }}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-medium ${bgColor} ${textColor} hover:opacity-90 transition-opacity`}
            title={
                needsClarification
                    ? "Multiple menu items match - click to clarify"
                    : menuItemName
                    ? `Linked to: ${menuItemName} (${Math.round(confidence * 100)}%)`
                    : "Menu item link"
            }
        >
            {needsClarification ? (
                <AlertTriangle size={8} />
            ) : (
                <UtensilsCrossed size={8} />
            )}
            <span className="truncate max-w-[60px]">{displayName}</span>
        </button>
    );
}

export default MenuLinkBadge;
