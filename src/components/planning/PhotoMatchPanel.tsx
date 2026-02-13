"use client";

import { useState } from "react";
import Image from "next/image";
import { X, Target, AlertTriangle, Calendar, Sparkles, ChevronDown, ChevronUp } from "lucide-react";
import { PhotoVaultItem, Topic, TopicMatch } from "@/lib/types";

interface PhotoMatchPanelProps {
    photo: PhotoVaultItem;
    topics: Topic[];
    isOpen: boolean;
    onClose: () => void;
    onOverrideTopic: (topicId: string, topicTitle: string) => Promise<void>;
}

function ConfidenceBar({ score }: { score: number }) {
    const percentage = Math.round(score * 100);
    let color = "bg-orange-500";
    if (score >= 0.7) color = "bg-green-500";
    else if (score >= 0.4) color = "bg-yellow-500";

    return (
        <div className="flex items-center gap-2 flex-1">
            <div className="flex-1 h-2 bg-[var(--bg-tertiary)] rounded-full overflow-hidden">
                <div
                    className={`h-full ${color} transition-all duration-300`}
                    style={{ width: `${percentage}%` }}
                />
            </div>
            <span className="text-xs text-[var(--text-muted)] w-8 text-right">{percentage}%</span>
        </div>
    );
}

function PostingWindowBadge({ window }: { window: string }) {
    const labels: Record<string, { label: string; color: string }> = {
        "teaser": { label: "Teaser", color: "bg-purple-500/20 text-purple-400" },
        "buildup": { label: "Build-up", color: "bg-blue-500/20 text-blue-400" },
        "final-push": { label: "Final Push", color: "bg-orange-500/20 text-orange-400" },
        "day-of": { label: "Day Of", color: "bg-red-500/20 text-red-400" },
        "evergreen": { label: "Anytime", color: "bg-green-500/20 text-green-400" },
    };

    const config = labels[window] || labels["evergreen"];

    return (
        <span className={`px-2 py-0.5 text-xs font-medium rounded ${config.color}`}>
            {config.label}
        </span>
    );
}

export function PhotoMatchPanel({
    photo,
    topics,
    isOpen,
    onClose,
    onOverrideTopic,
}: PhotoMatchPanelProps) {
    const [showAllMatches, setShowAllMatches] = useState(false);
    const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);

    const topicMatching = photo.aiInference?.topicMatching;
    const topMatches = topicMatching?.topMatches || [];
    const suggestedUse = topicMatching?.suggestedUse;
    const needsClarification = topicMatching?.needsClarification;

    const handleOverride = async () => {
        if (!selectedTopicId) return;
        const topic = topics.find(t => t.id === selectedTopicId);
        if (!topic) return;

        setIsSaving(true);
        try {
            await onOverrideTopic(selectedTopicId, topic.title);
            setSelectedTopicId(null);
        } finally {
            setIsSaving(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div
            className="fixed inset-0 z-50 flex justify-end bg-black/40"
            onClick={onClose}
        >
            {/* Slide-out panel */}
            <div
                className="w-full max-w-md h-full bg-[var(--bg-card)] border-l border-[var(--border-primary)] shadow-xl overflow-hidden flex flex-col animate-slide-in-right"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                    <div className="flex items-center gap-2">
                        <Target size={18} className="text-[var(--accent-primary)]" />
                        <h3 className="font-semibold text-[var(--text-primary)]">
                            Photo Match Details
                        </h3>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto">
                    {/* Image preview */}
                    <div className="relative w-full h-48 bg-[var(--bg-tertiary)]">
                        {photo.downloadUrl ? (
                            <Image
                                src={photo.downloadUrl}
                                alt=""
                                fill
                                className="object-contain"
                                sizes="448px"
                            />
                        ) : (
                            <div className="flex items-center justify-center h-full text-[var(--text-muted)]">
                                No preview
                            </div>
                        )}
                    </div>

                    {/* Clarification warning */}
                    {needsClarification && (
                        <div className="mx-4 mt-4 p-3 bg-orange-500/10 border border-orange-500/30 rounded-lg">
                            <div className="flex items-start gap-2">
                                <AlertTriangle size={16} className="text-orange-400 mt-0.5 flex-shrink-0" />
                                <div>
                                    <p className="text-sm font-medium text-orange-400">
                                        Needs Clarification
                                    </p>
                                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                                        {topicMatching?.clarificationQuestion || "This photo doesn't strongly match any topic."}
                                    </p>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Best match */}
                    {topicMatching?.bestTopicId && (
                        <div className="px-4 pt-4">
                            <div className="flex items-center justify-between mb-2">
                                <h4 className="text-sm font-medium text-[var(--text-primary)]">Best Match</h4>
                                <ConfidenceBar score={topicMatching.confidence || 0} />
                            </div>
                            <div className="p-3 bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg">
                                <p className="font-medium text-[var(--text-primary)]">
                                    {topicMatching.bestTopicTitle}
                                </p>
                                {topMatches[0]?.reasons && topMatches[0].reasons.length > 0 && (
                                    <ul className="mt-2 space-y-1">
                                        {topMatches[0].reasons.slice(0, 3).map((reason, i) => (
                                            <li key={i} className="text-xs text-[var(--text-secondary)] flex items-start gap-1">
                                                <span className="text-[var(--accent-primary)]">•</span>
                                                {reason}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Suggested use */}
                    {suggestedUse && (
                        <div className="px-4 pt-4">
                            <h4 className="text-sm font-medium text-[var(--text-primary)] mb-2">
                                Suggested Use
                            </h4>
                            <div className="space-y-2">
                                {/* Caption angle */}
                                {suggestedUse.captionAngle && (
                                    <div className="flex items-start gap-2 text-sm">
                                        <Sparkles size={14} className="text-[var(--accent-primary)] mt-0.5 flex-shrink-0" />
                                        <span className="text-[var(--text-secondary)]">
                                            {suggestedUse.captionAngle}
                                        </span>
                                    </div>
                                )}

                                {/* Posting window */}
                                {suggestedUse.postingWindow && (
                                    <div className="flex items-center gap-2">
                                        <Calendar size={14} className="text-[var(--text-muted)]" />
                                        <PostingWindowBadge window={suggestedUse.postingWindow} />
                                        {suggestedUse.windowDates && (
                                            <span className="text-xs text-[var(--text-muted)]">
                                                {suggestedUse.windowDates.start}
                                                {suggestedUse.windowDates.end !== suggestedUse.windowDates.start && ` - ${suggestedUse.windowDates.end}`}
                                            </span>
                                        )}
                                    </div>
                                )}

                                {/* Compliance notes */}
                                {suggestedUse.complianceNotes && suggestedUse.complianceNotes.length > 0 && (
                                    <div className="p-2 bg-yellow-500/10 border border-yellow-500/30 rounded text-xs">
                                        <p className="font-medium text-yellow-400 mb-1">Compliance Notes:</p>
                                        <ul className="space-y-0.5">
                                            {suggestedUse.complianceNotes.map((note, i) => (
                                                <li key={i} className="text-yellow-300/80">{note}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Other matches */}
                    {topMatches.length > 1 && (
                        <div className="px-4 pt-4">
                            <button
                                onClick={() => setShowAllMatches(!showAllMatches)}
                                className="flex items-center gap-1 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                            >
                                {showAllMatches ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                Other Matches ({topMatches.length - 1})
                            </button>

                            {showAllMatches && (
                                <div className="mt-2 space-y-2">
                                    {topMatches.slice(1).map((match) => (
                                        <div
                                            key={match.topicId}
                                            className="p-2 bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded"
                                        >
                                            <div className="flex items-center justify-between mb-1">
                                                <p className="text-sm font-medium text-[var(--text-primary)]">
                                                    {match.topicTitle}
                                                </p>
                                                <span className="text-xs text-[var(--text-muted)]">
                                                    {Math.round(match.score * 100)}%
                                                </span>
                                            </div>
                                            {match.reasons.length > 0 && (
                                                <p className="text-xs text-[var(--text-muted)]">
                                                    {match.reasons[0]}
                                                </p>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Override dropdown */}
                    <div className="px-4 pt-4 pb-6">
                        <h4 className="text-sm font-medium text-[var(--text-primary)] mb-2">
                            Override Topic
                        </h4>
                        <div className="flex gap-2">
                            <select
                                value={selectedTopicId || ""}
                                onChange={(e) => setSelectedTopicId(e.target.value || null)}
                                className="flex-1 px-3 py-2 text-sm bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/50"
                            >
                                <option value="">Select a topic...</option>
                                {topics.map((topic) => (
                                    <option key={topic.id} value={topic.id}>
                                        {topic.title}
                                    </option>
                                ))}
                            </select>
                            <button
                                onClick={handleOverride}
                                disabled={!selectedTopicId || isSaving}
                                className="px-4 py-2 text-sm font-medium text-white bg-[var(--accent-primary)] rounded-lg hover:bg-[var(--accent-primary-hover)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {isSaving ? "Saving..." : "Apply"}
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <style jsx>{`
                @keyframes slide-in-right {
                    from {
                        transform: translateX(100%);
                    }
                    to {
                        transform: translateX(0);
                    }
                }
                .animate-slide-in-right {
                    animation: slide-in-right 0.2s ease-out;
                }
            `}</style>
        </div>
    );
}

export default PhotoMatchPanel;
