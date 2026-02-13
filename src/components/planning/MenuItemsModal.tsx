"use client";

import { useState } from "react";
import { X, UtensilsCrossed, Tag, ChevronDown, ChevronUp, ImageIcon, Trash2, Loader2 } from "lucide-react";
import { MenuCatalog, MenuItem } from "@/lib/types";

interface MenuItemsModalProps {
    isOpen: boolean;
    onClose: () => void;
    catalog: MenuCatalog;
    onDeleteCatalog?: () => Promise<void>;
    linkedPhotosCounts?: Map<string, number>; // menuItemId -> count of linked photos
}

function ItemCard({
    item,
    linkedPhotosCount = 0,
}: {
    item: MenuItem;
    linkedPhotosCount?: number;
}) {
    const [expanded, setExpanded] = useState(false);

    return (
        <div className="bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg overflow-hidden">
            {/* Header - always visible */}
            <button
                onClick={() => setExpanded(!expanded)}
                className="w-full px-3 py-2.5 flex items-center justify-between text-left hover:bg-[var(--bg-tertiary)] transition-colors"
            >
                <div className="flex items-center gap-2 flex-1 min-w-0">
                    <span className="font-medium text-[var(--text-primary)] truncate">
                        {item.name}
                    </span>
                    {linkedPhotosCount > 0 && (
                        <span className="flex items-center gap-1 px-1.5 py-0.5 text-xs bg-[var(--accent-bg)] text-[var(--accent-primary)] rounded">
                            <ImageIcon size={10} />
                            {linkedPhotosCount}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0 ml-2">
                    <span className="text-xs text-[var(--text-muted)]">
                        {item.tags.length} tags
                    </span>
                    {expanded ? (
                        <ChevronUp size={14} className="text-[var(--text-muted)]" />
                    ) : (
                        <ChevronDown size={14} className="text-[var(--text-muted)]" />
                    )}
                </div>
            </button>

            {/* Expanded content */}
            {expanded && (
                <div className="px-3 pb-3 border-t border-[var(--border-primary)] pt-2 space-y-2">
                    {/* Description */}
                    {item.description && (
                        <p className="text-sm text-[var(--text-secondary)]">
                            {item.description}
                        </p>
                    )}

                    {/* Tags */}
                    {item.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                            {item.tags.map((tag, i) => (
                                <span
                                    key={i}
                                    className="px-2 py-0.5 text-xs bg-[var(--bg-tertiary)] text-[var(--text-muted)] rounded"
                                >
                                    {tag}
                                </span>
                            ))}
                        </div>
                    )}

                    {/* Allergens/Keywords */}
                    {item.allergensOrKeywords && item.allergensOrKeywords.length > 0 && (
                        <div className="flex items-center gap-1 flex-wrap">
                            <Tag size={12} className="text-[var(--text-muted)]" />
                            {item.allergensOrKeywords.map((kw, i) => (
                                <span
                                    key={i}
                                    className="px-2 py-0.5 text-xs bg-yellow-500/20 text-yellow-400 rounded"
                                >
                                    {kw}
                                </span>
                            ))}
                        </div>
                    )}

                    {/* Availability */}
                    {item.availability && (item.availability.startDate || item.availability.daysOfWeek) && (
                        <p className="text-xs text-[var(--text-muted)]">
                            Available:{" "}
                            {item.availability.startDate && (
                                <span>
                                    {item.availability.startDate}
                                    {item.availability.endDate && ` - ${item.availability.endDate}`}
                                </span>
                            )}
                            {item.availability.daysOfWeek && item.availability.daysOfWeek.length > 0 && (
                                <span>
                                    {" "}
                                    ({["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
                                        .filter((_, i) => item.availability?.daysOfWeek?.includes(i))
                                        .join(", ")})
                                </span>
                            )}
                        </p>
                    )}
                </div>
            )}
        </div>
    );
}

export function MenuItemsModal({
    isOpen,
    onClose,
    catalog,
    onDeleteCatalog,
    linkedPhotosCounts,
}: MenuItemsModalProps) {
    const [isDeleting, setIsDeleting] = useState(false);
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

    const handleDelete = async () => {
        if (!onDeleteCatalog) return;
        setIsDeleting(true);
        try {
            await onDeleteCatalog();
            onClose();
        } finally {
            setIsDeleting(false);
            setShowDeleteConfirm(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
            onClick={onClose}
        >
            <div
                className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl max-w-lg w-full max-h-[85vh] shadow-xl flex flex-col"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
                    <div className="flex items-center gap-2">
                        <UtensilsCrossed size={18} className="text-[var(--accent-primary)]" />
                        <div>
                            <h3 className="font-semibold text-[var(--text-primary)]">
                                {catalog.title || "Menu Items"}
                            </h3>
                            <p className="text-xs text-[var(--text-muted)]">
                                {catalog.items.length} item{catalog.items.length !== 1 ? "s" : ""} extracted
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] rounded transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-4 space-y-2">
                    {catalog.items.length === 0 ? (
                        <div className="text-center py-8">
                            <UtensilsCrossed size={32} className="mx-auto text-[var(--text-muted)] mb-2" />
                            <p className="text-sm text-[var(--text-muted)]">
                                No menu items extracted
                            </p>
                        </div>
                    ) : (
                        catalog.items.map((item) => (
                            <ItemCard
                                key={item.id}
                                item={item}
                                linkedPhotosCount={linkedPhotosCounts?.get(item.id) || 0}
                            />
                        ))
                    )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between px-4 py-3 border-t border-[var(--border-primary)]">
                    {onDeleteCatalog && !showDeleteConfirm ? (
                        <button
                            onClick={() => setShowDeleteConfirm(true)}
                            className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-[var(--status-error)] hover:bg-[var(--status-error)]/10 rounded-lg transition-colors"
                        >
                            <Trash2 size={14} />
                            Delete
                        </button>
                    ) : showDeleteConfirm ? (
                        <div className="flex items-center gap-2">
                            <span className="text-sm text-[var(--text-secondary)]">Delete menu?</span>
                            <button
                                onClick={handleDelete}
                                disabled={isDeleting}
                                className="flex items-center gap-1 px-3 py-1.5 text-sm font-medium text-white bg-[var(--status-error)] hover:bg-[var(--status-error)]/90 rounded-lg transition-colors disabled:opacity-50"
                            >
                                {isDeleting ? (
                                    <>
                                        <Loader2 size={12} className="animate-spin" />
                                        Deleting...
                                    </>
                                ) : (
                                    "Yes, Delete"
                                )}
                            </button>
                            <button
                                onClick={() => setShowDeleteConfirm(false)}
                                disabled={isDeleting}
                                className="px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-50"
                            >
                                Cancel
                            </button>
                        </div>
                    ) : (
                        <div />
                    )}
                    <button
                        onClick={onClose}
                        className="px-4 py-2 text-sm font-medium text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg hover:bg-[var(--bg-tertiary)] transition-colors"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}

export default MenuItemsModal;
