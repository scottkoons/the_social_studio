"use client";

import { useState, useMemo, useRef } from "react";
import { ChevronLeft, ChevronRight, Search, ImageIcon, Calendar, X } from "lucide-react";
import { PhotoVaultItem } from "@/lib/types";
import { format, parseISO } from "date-fns";

interface PhotoVaultTrayProps {
    photos: PhotoVaultItem[];
    loading: boolean;
    usedPhotoIds: Set<string>;
    photoScheduleMap: Map<string, string>; // photoId -> date
    isOpen: boolean;
    onToggle: () => void;
    monthLabel: string;
}

/**
 * Photo Vault Tray for the Posts page.
 * Shows draggable thumbnails from the Photo Vault.
 * Indicates which photos are already scheduled on the calendar.
 */
export default function PhotoVaultTray({
    photos,
    loading,
    usedPhotoIds,
    photoScheduleMap,
    isOpen,
    onToggle,
    monthLabel,
}: PhotoVaultTrayProps) {
    const [searchQuery, setSearchQuery] = useState("");
    const [filterMode, setFilterMode] = useState<"all" | "unused" | "scheduled">("all");

    // Filter photos based on search and filter mode
    const filteredPhotos = useMemo(() => {
        let result = photos;

        // Filter by search query
        if (searchQuery.trim()) {
            const query = searchQuery.toLowerCase();
            result = result.filter(photo => {
                const note = photo.note?.toLowerCase() || "";
                const visionSummary = photo.aiInference?.visionSummary?.toLowerCase() || "";
                const ocrText = photo.aiInference?.ocrTextClean?.toLowerCase() || "";
                return note.includes(query) || visionSummary.includes(query) || ocrText.includes(query);
            });
        }

        // Filter by schedule status
        if (filterMode === "unused") {
            result = result.filter(photo => !usedPhotoIds.has(photo.id));
        } else if (filterMode === "scheduled") {
            result = result.filter(photo => usedPhotoIds.has(photo.id));
        }

        return result;
    }, [photos, searchQuery, filterMode, usedPhotoIds]);

    const unusedCount = photos.filter(p => !usedPhotoIds.has(p.id)).length;
    const scheduledCount = photos.filter(p => usedPhotoIds.has(p.id)).length;

    return (
        <div
            className={`h-full flex flex-col bg-[var(--bg-secondary)] border-r border-[var(--border-primary)] transition-all duration-300 ${
                isOpen ? "w-64" : "w-10"
            }`}
        >
            {/* Toggle button */}
            <button
                onClick={onToggle}
                className="flex items-center justify-center h-10 border-b border-[var(--border-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
                title={isOpen ? "Collapse Photo Vault" : "Expand Photo Vault"}
            >
                {isOpen ? (
                    <ChevronLeft size={18} className="text-[var(--text-secondary)]" />
                ) : (
                    <ChevronRight size={18} className="text-[var(--text-secondary)]" />
                )}
            </button>

            {isOpen && (
                <>
                    {/* Header */}
                    <div className="px-3 py-2 border-b border-[var(--border-primary)]">
                        <div className="flex items-center gap-2 mb-2">
                            <ImageIcon size={16} className="text-[var(--accent-primary)]" />
                            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                Photo Vault
                            </h3>
                        </div>
                        <p className="text-xs text-[var(--text-tertiary)]">
                            {monthLabel} &middot; {photos.length} photos
                        </p>
                    </div>

                    {/* Search */}
                    <div className="px-3 py-2 border-b border-[var(--border-primary)]">
                        <div className="relative">
                            <Search
                                size={14}
                                className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
                            />
                            <input
                                type="text"
                                placeholder="Search photos..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="w-full pl-7 pr-7 py-1.5 text-xs rounded-md bg-[var(--bg-primary)] border border-[var(--border-primary)] text-[var(--text-primary)] placeholder-[var(--text-tertiary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-primary)]"
                            />
                            {searchQuery && (
                                <button
                                    onClick={() => setSearchQuery("")}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] hover:text-[var(--text-secondary)]"
                                >
                                    <X size={12} />
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Filter tabs */}
                    <div className="flex px-2 py-1.5 gap-1 border-b border-[var(--border-primary)]">
                        <FilterTab
                            active={filterMode === "all"}
                            onClick={() => setFilterMode("all")}
                            label="All"
                            count={photos.length}
                        />
                        <FilterTab
                            active={filterMode === "unused"}
                            onClick={() => setFilterMode("unused")}
                            label="Unused"
                            count={unusedCount}
                        />
                        <FilterTab
                            active={filterMode === "scheduled"}
                            onClick={() => setFilterMode("scheduled")}
                            label="Used"
                            count={scheduledCount}
                        />
                    </div>

                    {/* Photo grid */}
                    <div className="flex-1 overflow-y-auto p-2">
                        {loading ? (
                            <div className="flex items-center justify-center h-32">
                                <div className="animate-spin rounded-full h-6 w-6 border-2 border-[var(--accent-primary)] border-t-transparent" />
                            </div>
                        ) : filteredPhotos.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-32 text-[var(--text-tertiary)]">
                                <ImageIcon size={24} className="mb-2 opacity-50" />
                                <p className="text-xs text-center">
                                    {searchQuery
                                        ? "No photos match your search"
                                        : filterMode === "unused"
                                        ? "All photos are scheduled"
                                        : filterMode === "scheduled"
                                        ? "No photos scheduled yet"
                                        : "No photos in vault"}
                                </p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-1.5">
                                {filteredPhotos.map((photo) => (
                                    <DraggablePhotoItem
                                        key={photo.id}
                                        photo={photo}
                                        isScheduled={usedPhotoIds.has(photo.id)}
                                        scheduledDate={photoScheduleMap.get(photo.id)}
                                    />
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Footer hint */}
                    <div className="px-3 py-2 border-t border-[var(--border-primary)] bg-[var(--bg-tertiary)]">
                        <p className="text-[10px] text-[var(--text-tertiary)] text-center">
                            Drag photos onto calendar days
                        </p>
                    </div>
                </>
            )}

            {/* Collapsed state - show icon */}
            {!isOpen && (
                <div className="flex-1 flex flex-col items-center pt-4">
                    <ImageIcon size={18} className="text-[var(--text-tertiary)] mb-2" />
                    <span
                        className="text-[10px] text-[var(--text-tertiary)] writing-mode-vertical"
                        style={{ writingMode: "vertical-rl", textOrientation: "mixed" }}
                    >
                        Photo Vault ({unusedCount}/{photos.length})
                    </span>
                </div>
            )}
        </div>
    );
}

// ============================================
// Filter Tab Component
// ============================================

interface FilterTabProps {
    active: boolean;
    onClick: () => void;
    label: string;
    count: number;
}

function FilterTab({ active, onClick, label, count }: FilterTabProps) {
    return (
        <button
            onClick={onClick}
            className={`flex-1 px-2 py-1 text-[10px] font-medium rounded transition-colors ${
                active
                    ? "bg-[var(--accent-primary)] text-white"
                    : "bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)]"
            }`}
        >
            {label}
            <span className={`ml-1 ${active ? "opacity-80" : "opacity-50"}`}>
                {count}
            </span>
        </button>
    );
}

// ============================================
// Draggable Photo Item Component
// ============================================

interface DraggablePhotoItemProps {
    photo: PhotoVaultItem;
    isScheduled: boolean;
    scheduledDate?: string;
}

function DraggablePhotoItem({ photo, isScheduled, scheduledDate }: DraggablePhotoItemProps) {
    const [isDragging, setIsDragging] = useState(false);
    const dragRef = useRef<HTMLDivElement>(null);

    const handleDragStart = (e: React.DragEvent) => {
        // Set drag data with photo info
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("application/x-photo-vault-item", JSON.stringify({
            id: photo.id,
            assetId: photo.assetId,
            downloadUrl: photo.downloadUrl,
            note: photo.note,
            aiInference: photo.aiInference,
        }));
        e.dataTransfer.setData("text/plain", photo.id);

        // Set drag image
        if (dragRef.current) {
            e.dataTransfer.setDragImage(dragRef.current, 30, 30);
        }

        setIsDragging(true);
    };

    const handleDragEnd = () => {
        setIsDragging(false);
    };

    const formatScheduledDate = (dateStr: string) => {
        try {
            return format(parseISO(dateStr), "MMM d");
        } catch {
            return dateStr;
        }
    };

    return (
        <div
            ref={dragRef}
            draggable
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            className={`relative aspect-square rounded-md overflow-hidden cursor-grab active:cursor-grabbing group transition-all ${
                isDragging ? "opacity-50 scale-95" : "opacity-100"
            } ${isScheduled ? "ring-2 ring-emerald-500/50" : ""}`}
            title={photo.note || photo.aiInference?.visionSummary || "Photo"}
        >
            {/* Thumbnail */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
                src={photo.downloadUrl}
                alt={photo.note || "Photo"}
                className="w-full h-full object-cover"
                loading="lazy"
            />

            {/* Scheduled indicator */}
            {isScheduled && scheduledDate && (
                <div className="absolute bottom-0 left-0 right-0 bg-emerald-600/90 px-1 py-0.5 flex items-center gap-1">
                    <Calendar size={10} className="text-white" />
                    <span className="text-[9px] text-white font-medium truncate">
                        {formatScheduledDate(scheduledDate)}
                    </span>
                </div>
            )}

            {/* Hover overlay */}
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center">
                <span className="text-white text-[10px] font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                    Drag
                </span>
            </div>

            {/* Note indicator */}
            {photo.note && !isScheduled && (
                <div className="absolute top-1 right-1 w-2 h-2 rounded-full bg-blue-500" />
            )}
        </div>
    );
}
