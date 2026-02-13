"use client";

import { useState } from "react";
import Image from "next/image";
import { Calendar, Edit2, Check, X, Instagram, Facebook } from "lucide-react";
import { ProposedPost } from "@/lib/types";

interface PlanPreviewItemProps {
    post: ProposedPost;
    onUpdate: (id: string, updates: Partial<ProposedPost>) => void;
    onRemove: (id: string) => void;
}

export function PlanPreviewItem({ post, onUpdate, onRemove }: PlanPreviewItemProps) {
    const [isEditing, setIsEditing] = useState(false);
    const [editedDescription, setEditedDescription] = useState(post.description);

    const handleSave = () => {
        onUpdate(post.id, { description: editedDescription });
        setIsEditing(false);
    };

    const handleCancel = () => {
        setEditedDescription(post.description);
        setIsEditing(false);
    };

    // Format date for display
    const formatDate = (dateStr: string) => {
        const date = new Date(dateStr + "T12:00:00");
        return date.toLocaleDateString("en-US", {
            weekday: "short",
            month: "short",
            day: "numeric",
        });
    };

    return (
        <div className="flex gap-3 p-3 bg-[var(--bg-secondary)] rounded-lg border border-[var(--border-primary)] hover:border-[var(--border-primary-hover)] transition-colors">
            {/* Photo thumbnail */}
            {post.photoUrl && (
                <div className="relative w-16 h-16 flex-shrink-0 rounded-lg overflow-hidden bg-[var(--bg-tertiary)]">
                    <Image
                        src={post.photoUrl}
                        alt=""
                        fill
                        className="object-cover"
                        sizes="64px"
                    />
                </div>
            )}

            {/* Content */}
            <div className="flex-1 min-w-0">
                {/* Date and platform */}
                <div className="flex items-center gap-2 mb-1">
                    <Calendar size={12} className="text-[var(--text-muted)]" />
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                        {formatDate(post.date)}
                    </span>
                    <div className="flex items-center gap-1">
                        {(post.platform === "instagram" || post.platform === "facebook") && (
                            post.platform === "instagram" ? (
                                <Instagram size={12} className="text-[#E4405F]" />
                            ) : (
                                <Facebook size={12} className="text-[#1877F2]" />
                            )
                        )}
                    </div>
                </div>

                {/* Description */}
                {isEditing ? (
                    <div className="flex gap-2">
                        <input
                            type="text"
                            value={editedDescription}
                            onChange={(e) => setEditedDescription(e.target.value)}
                            className="flex-1 px-2 py-1 text-sm bg-[var(--input-bg)] border border-[var(--input-border)] rounded text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--input-focus-ring)]"
                            autoFocus
                        />
                        <button
                            onClick={handleSave}
                            className="p-1 text-[var(--status-success)] hover:bg-[var(--status-success)]/10 rounded"
                        >
                            <Check size={14} />
                        </button>
                        <button
                            onClick={handleCancel}
                            className="p-1 text-[var(--text-muted)] hover:bg-[var(--bg-tertiary)] rounded"
                        >
                            <X size={14} />
                        </button>
                    </div>
                ) : (
                    <p className="text-sm text-[var(--text-primary)] line-clamp-2">
                        {post.description}
                    </p>
                )}
            </div>

            {/* Actions */}
            {!isEditing && (
                <div className="flex items-start gap-1">
                    <button
                        onClick={() => setIsEditing(true)}
                        className="p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                        title="Edit"
                    >
                        <Edit2 size={14} />
                    </button>
                    <button
                        onClick={() => onRemove(post.id)}
                        className="p-1.5 text-[var(--text-muted)] hover:text-[var(--status-error)] hover:bg-[var(--status-error)]/10 rounded transition-colors"
                        title="Remove"
                    >
                        <X size={14} />
                    </button>
                </div>
            )}
        </div>
    );
}

export default PlanPreviewItem;
