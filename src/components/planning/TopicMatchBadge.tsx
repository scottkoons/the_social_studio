"use client";

import { TopicMatchingResult } from "@/lib/types";
import { HelpCircle, Target } from "lucide-react";

interface TopicMatchBadgeProps {
    topicMatching?: TopicMatchingResult;
    onClick?: () => void;
    compact?: boolean;
}

export function TopicMatchBadge({ topicMatching, onClick, compact = false }: TopicMatchBadgeProps) {
    if (!topicMatching?.bestTopicId && !topicMatching?.needsClarification) {
        return null;
    }

    const confidence = topicMatching.confidence || 0;
    const needsClarification = topicMatching.needsClarification;

    // Determine color based on confidence
    let bgColor = "bg-orange-500/80"; // Low/needs clarification
    let hoverColor = "hover:bg-orange-600/80";

    if (!needsClarification) {
        if (confidence >= 0.7) {
            bgColor = "bg-green-500/80";
            hoverColor = "hover:bg-green-600/80";
        } else if (confidence >= 0.4) {
            bgColor = "bg-yellow-500/80";
            hoverColor = "hover:bg-yellow-600/80";
        }
    }

    // Truncate title for display
    const displayTitle = topicMatching.bestTopicTitle || "?";
    const truncatedTitle = compact
        ? (displayTitle.length > 8 ? displayTitle.slice(0, 8) + "..." : displayTitle)
        : (displayTitle.length > 12 ? displayTitle.slice(0, 12) + "..." : displayTitle);

    return (
        <div
            onClick={(e) => {
                e.stopPropagation();
                onClick?.();
            }}
            className={`
                px-1.5 py-0.5 rounded text-white text-[9px] font-medium
                flex items-center gap-1 cursor-pointer transition-colors
                ${bgColor} ${hoverColor}
            `}
            title={
                needsClarification
                    ? topicMatching.clarificationQuestion || "Needs clarification"
                    : `${topicMatching.bestTopicTitle} (${Math.round(confidence * 100)}% match)`
            }
        >
            {needsClarification ? (
                <HelpCircle size={8} />
            ) : (
                <Target size={8} />
            )}
            <span>{truncatedTitle}</span>
        </div>
    );
}

export default TopicMatchBadge;
