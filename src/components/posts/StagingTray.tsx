"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronLeft, ChevronRight, Inbox, Trash2, ImageIcon, FileText } from "lucide-react";
import Image from "next/image";
import { PostDay, getPostDocId } from "@/lib/types";
import { db, storage } from "@/lib/firebase";
import { doc, getDoc } from "firebase/firestore";
import { ref, getDownloadURL } from "firebase/storage";

interface StagingTrayProps {
    posts: PostDay[]; // Unscheduled posts
    loading: boolean;
    isOpen: boolean;
    onToggle: () => void;
    monthLabel: string;
    workspaceId: string;
    onSchedulePost: (postDocId: string, targetDate: string) => void;
    onPostDrop?: (postDocId: string) => void; // Called when a calendar post is dropped on the tray
    onVaultPhotoDrop?: (photoData: { id: string; assetId: string; downloadUrl: string; note?: string }) => void;
    onClearTray?: () => void;
    onPostClick?: (post: PostDay) => void; // Called when clicking a tray item to view details
}

/**
 * Staging Tray for the Posts page.
 * Shows unscheduled posts that can be dragged back onto the calendar.
 * Accepts drops from the calendar to unschedule posts.
 */
export default function StagingTray({
    posts,
    loading,
    isOpen,
    onToggle,
    monthLabel,
    workspaceId,
    onSchedulePost: _onSchedulePost,
    onPostDrop,
    onVaultPhotoDrop,
    onClearTray,
    onPostClick,
}: StagingTrayProps) {
    const [isDragOver, setIsDragOver] = useState(false);

    // Check if drag event contains a calendar post (not tray item, not vault photo)
    const hasCalendarPost = (e: React.DragEvent) => {
        return e.dataTransfer.types.includes("text/plain") &&
            !e.dataTransfer.types.includes("application/x-photo-vault-item") &&
            !e.dataTransfer.types.includes("application/x-staging-tray-item");
    };

    // Check if drag event contains vault photo
    const hasVaultPhoto = (e: React.DragEvent) => {
        return e.dataTransfer.types.includes("application/x-photo-vault-item");
    };

    // Handle drag over the tray
    const handleDragOver = (e: React.DragEvent) => {
        e.preventDefault();
        // Accept calendar post drags or vault photo drags
        if (hasCalendarPost(e) || hasVaultPhoto(e)) {
            e.dataTransfer.dropEffect = "move";
            setIsDragOver(true);
        }
    };

    const handleDragLeave = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(false);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragOver(false);

        // Handle vault photo drop
        if (hasVaultPhoto(e) && onVaultPhotoDrop) {
            const photoDataStr = e.dataTransfer.getData("application/x-photo-vault-item");
            if (photoDataStr) {
                try {
                    const photoData = JSON.parse(photoDataStr);
                    onVaultPhotoDrop(photoData);
                    return;
                } catch (err) {
                    console.error("Failed to parse vault photo data:", err);
                }
            }
        }

        // Handle calendar post drop
        if (hasCalendarPost(e) && onPostDrop) {
            const postDocId = e.dataTransfer.getData("text/plain");
            if (postDocId) {
                onPostDrop(postDocId);
            }
        }
    };

    return (
        <div
            className={`h-full flex flex-col bg-[var(--bg-secondary)] border-l border-[var(--border-primary)] transition-all duration-300 ${
                isOpen ? "w-64" : "w-10"
            }`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            {/* Toggle button */}
            <button
                onClick={onToggle}
                className="flex items-center justify-center h-10 border-b border-[var(--border-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
                title={isOpen ? "Collapse Staging Tray" : "Expand Staging Tray"}
            >
                {isOpen ? (
                    <ChevronRight size={18} className="text-[var(--text-secondary)]" />
                ) : (
                    <ChevronLeft size={18} className="text-[var(--text-secondary)]" />
                )}
            </button>

            {isOpen && (
                <>
                    {/* Header */}
                    <div className={`px-3 py-2 border-b border-[var(--border-primary)] ${
                        isDragOver ? "bg-amber-500/10" : ""
                    }`}>
                        <div className="flex items-center gap-2 mb-1">
                            <Inbox size={16} className="text-amber-500" />
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Staging Tray
                            </h3>
                        </div>
                        <p className="text-xs text-[var(--text-tertiary)]">
                            {monthLabel} &middot; {posts.length} unscheduled
                        </p>
                    </div>

                    {/* Drop zone indicator */}
                    {isDragOver && (
                        <div className="px-3 py-2 bg-amber-500/20 border-b border-amber-500/30">
                            <p className="text-xs text-amber-600 dark:text-amber-400 text-center font-medium">
                                Drop to unschedule
                            </p>
                        </div>
                    )}

                    {/* Posts list */}
                    <div className="flex-1 overflow-y-auto p-2">
                        {loading ? (
                            <div className="flex items-center justify-center h-32">
                                <div className="animate-spin rounded-full h-6 w-6 border-2 border-[var(--accent-primary)] border-t-transparent" />
                            </div>
                        ) : posts.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-32 text-[var(--text-tertiary)] px-4">
                                <Inbox size={32} className="mb-3 opacity-30" />
                                <p className="text-xs text-center leading-relaxed">
                                    Drag posts here to temporarily remove them from the calendar
                                </p>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {posts.map((post) => (
                                    <DraggableTrayItem
                                        key={getPostDocId(post)}
                                        post={post}
                                        workspaceId={workspaceId}
                                        onClick={onPostClick}
                                    />
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Footer with clear button */}
                    {posts.length > 0 && onClearTray && (
                        <div className="px-3 py-2 border-t border-[var(--border-primary)] bg-[var(--bg-tertiary)]">
                            <button
                                onClick={onClearTray}
                                className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-medium text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors"
                            >
                                <Trash2 size={12} />
                                Clear Tray
                            </button>
                        </div>
                    )}
                </>
            )}

            {/* Collapsed state - show icon */}
            {!isOpen && (
                <div
                    className={`flex-1 flex flex-col items-center pt-4 ${
                        isDragOver ? "bg-amber-500/10" : ""
                    }`}
                >
                    <Inbox size={18} className="text-amber-500 mb-2" />
                    <span
                        className="text-[10px] text-[var(--text-tertiary)] writing-mode-vertical"
                        style={{ writingMode: "vertical-rl", textOrientation: "mixed" }}
                    >
                        Staging ({posts.length})
                    </span>
                </div>
            )}
        </div>
    );
}

// ============================================
// Draggable Tray Item Component
// ============================================

interface DraggableTrayItemProps {
    post: PostDay;
    workspaceId: string;
    onClick?: (post: PostDay) => void;
}

function DraggableTrayItem({ post, workspaceId, onClick }: DraggableTrayItemProps) {
    const [isDragging, setIsDragging] = useState(false);
    const [imageUrl, setImageUrl] = useState<string | null>(null);
    const dragRef = useRef<HTMLDivElement>(null);
    const didDragRef = useRef(false);
    const docId = getPostDocId(post);

    // Fetch image URL (same logic as PostCard)
    useEffect(() => {
        if (!workspaceId) {
            setImageUrl(null);
            return;
        }

        const fetchImage = async () => {
            try {
                // First check if post has direct imageUrl
                if (post.imageUrl) {
                    setImageUrl(post.imageUrl);
                    return;
                }

                // Otherwise fetch from assets
                if (!post.imageAssetId) {
                    setImageUrl(null);
                    return;
                }

                const assetRef = doc(db, "workspaces", workspaceId, "assets", post.imageAssetId);
                const assetSnap = await getDoc(assetRef);
                if (assetSnap.exists()) {
                    const asset = assetSnap.data();
                    if (asset.downloadUrl) {
                        setImageUrl(asset.downloadUrl);
                    } else if (asset.storagePath) {
                        const url = await getDownloadURL(ref(storage, asset.storagePath));
                        setImageUrl(url);
                    }
                }
            } catch (err) {
                console.error("Error fetching image:", err);
            }
        };

        fetchImage();
    }, [post.imageAssetId, post.imageUrl, workspaceId]);

    const handleDragStart = (e: React.DragEvent) => {
        e.dataTransfer.effectAllowed = "move";
        // Use a special type for tray items
        e.dataTransfer.setData("application/x-staging-tray-item", JSON.stringify({
            docId,
            photoVaultItemId: post.photoVaultItemId,
            imageUrl: post.imageUrl,
            starterText: post.starterText,
        }));
        e.dataTransfer.setData("text/plain", docId);
        setIsDragging(true);
        didDragRef.current = true;
    };

    const handleDragEnd = () => {
        setIsDragging(false);
        // Reset drag flag after a short delay to allow click to check it
        setTimeout(() => {
            didDragRef.current = false;
        }, 100);
    };

    const handleClick = () => {
        // Don't trigger click if we just finished dragging
        if (didDragRef.current) return;
        onClick?.(post);
    };

    // Get preview text
    const previewText = post.starterText?.split("\n")[0]?.substring(0, 60) || "";
    const hasImage = !!post.imageUrl || !!post.imageAssetId;

    return (
        <div
            ref={dragRef}
            draggable
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onClick={handleClick}
            className={`relative rounded-lg overflow-hidden cursor-grab active:cursor-grabbing group transition-all border border-[var(--border-primary)] bg-[var(--bg-primary)] hover:border-[var(--accent-primary)] ${
                isDragging ? "opacity-50 scale-95" : "opacity-100"
            }`}
        >
            <div className="flex gap-2 p-2">
                {/* Thumbnail */}
                <div className="relative w-16 h-16 flex-shrink-0 rounded-md overflow-hidden bg-[var(--bg-tertiary)]">
                    {imageUrl ? (
                        <Image
                            src={imageUrl}
                            alt="Post thumbnail"
                            fill
                            className="object-cover"
                            sizes="64px"
                        />
                    ) : (
                        <div className="w-full h-full flex items-center justify-center">
                            <ImageIcon size={20} className="text-[var(--text-tertiary)]" />
                        </div>
                    )}
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                    {/* Preview text or placeholder */}
                    {previewText ? (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-tight">
                            {previewText}
                        </p>
                    ) : (
                        <p className="text-xs text-[var(--text-tertiary)] italic">
                            No text yet
                        </p>
                    )}

                    {/* Badge */}
                    <div className="flex items-center gap-1 mt-1">
                        <span className="inline-flex items-center px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide rounded bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400">
                            Unscheduled
                        </span>
                        {hasImage && (
                            <ImageIcon size={10} className="text-[var(--text-tertiary)]" />
                        )}
                        {post.starterText && (
                            <FileText size={10} className="text-[var(--text-tertiary)]" />
                        )}
                    </div>
                </div>
            </div>

            {/* Hover overlay */}
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/5 dark:group-hover:bg-white/5 transition-colors pointer-events-none" />
        </div>
    );
}
