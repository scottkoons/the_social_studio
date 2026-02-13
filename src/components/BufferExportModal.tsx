"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { X, Download, Instagram, Facebook, FileText, AlertCircle, CalendarDays } from "lucide-react";
import { PostDay } from "@/lib/types";
import {
    generateBufferCsv,
    generateMultiPlatformZip,
    downloadCsv,
    downloadZip,
    getExportFilename,
    BufferPlatform,
    postHasImage,
} from "@/lib/bufferCsvExport";
import { createExportBatch } from "@/lib/lifecycleService";
import { useAuth } from "@/context/AuthContext";
import { db } from "@/lib/firebase";
import { doc, writeBatch, serverTimestamp } from "firebase/firestore";

type ExportScope = "unpublished" | "dateRange" | "all";

interface BufferExportModalProps {
    open: boolean;
    posts: PostDay[];
    imageUrls: Map<string, string>;
    imageUrlsLoading?: boolean;
    workspaceId?: string;
    onClose: () => void;
    onExportComplete: (summary: { exported: number; skipped: number; exportedPostIds: string[] }) => void;
}

export default function BufferExportModal({
    open,
    posts,
    imageUrls,
    imageUrlsLoading = false,
    workspaceId: propWorkspaceId,
    onClose,
    onExportComplete,
}: BufferExportModalProps) {
    const { user, workspaceId: authWorkspaceId } = useAuth();
    const workspaceId = propWorkspaceId || authWorkspaceId;
    const [selectedPlatforms, setSelectedPlatforms] = useState<Set<BufferPlatform>>(
        new Set(["instagram", "facebook"])
    );
    const [isExporting, setIsExporting] = useState(false);

    // Scope state
    const [exportScope, setExportScope] = useState<ExportScope>("unpublished");
    const [startDate, setStartDate] = useState("");
    const [endDate, setEndDate] = useState("");

    // Compute date bounds from posts for default date range values
    const dateBounds = useMemo(() => {
        const dates = posts.map((p) => p.date).filter((d): d is string => d !== null).sort();
        return { min: dates[0] || "", max: dates[dates.length - 1] || "" };
    }, [posts]);

    // Initialize date range defaults when posts change
    useEffect(() => {
        if (dateBounds.min && !startDate) setStartDate(dateBounds.min);
        if (dateBounds.max && !endDate) setEndDate(dateBounds.max);
    }, [dateBounds.min, dateBounds.max]); // eslint-disable-line react-hooks/exhaustive-deps

    // Reset scope state when modal opens
    useEffect(() => {
        if (open) {
            setExportScope("unpublished");
            setStartDate(dateBounds.min);
            setEndDate(dateBounds.max);
        }
    }, [open, dateBounds.min, dateBounds.max]);

    // Filter posts based on scope
    const scopedPosts = useMemo(() => {
        switch (exportScope) {
            case "unpublished":
                return posts.filter((p) => p.status !== "sent");
            case "dateRange":
                return posts.filter((p) => {
                    if (!p.date) return false;
                    return p.date >= startDate && p.date <= endDate;
                });
            case "all":
                return posts;
        }
    }, [posts, exportScope, startDate, endDate]);

    // Handle ESC key
    const handleKeyDown = useCallback(
        (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                onClose();
            }
        },
        [onClose]
    );

    // Prevent background scroll and add ESC listener
    useEffect(() => {
        if (open) {
            document.body.style.overflow = "hidden";
            document.addEventListener("keydown", handleKeyDown);
        }

        return () => {
            document.body.style.overflow = "";
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [open, handleKeyDown]);

    if (!open) return null;

    // Close when clicking backdrop
    const handleBackdropClick = (e: React.MouseEvent) => {
        if (e.target === e.currentTarget) {
            onClose();
        }
    };

    const togglePlatform = (platform: BufferPlatform) => {
        setSelectedPlatforms((prev) => {
            const next = new Set(prev);
            if (next.has(platform)) {
                next.delete(platform);
            } else {
                next.add(platform);
            }
            return next;
        });
    };

    // Calculate preview stats using the same resolver as export
    const postsWithImages = scopedPosts.filter((p) => {
        const hasImage = postHasImage(p, imageUrls);
        // DEBUG: Log posts counted as missing image
        if (!hasImage && !imageUrlsLoading) {
            console.warn("[BufferExport] missing image", {
                date: p.date,
                imageAssetId: p.imageAssetId,
                imageUrl: p.imageUrl,
                assetUrlInMap: p.imageAssetId ? imageUrls.has(p.imageAssetId) : false,
            });
        }
        return hasImage;
    });
    const postsWithCaption = postsWithImages.filter(
        (p) => p.ai?.ig?.caption || p.ai?.fb?.caption
    );
    const eligibleCount = postsWithCaption.length;
    const skippedNoImage = scopedPosts.length - postsWithImages.length;
    const skippedNoCaption = postsWithImages.length - postsWithCaption.length;

    const handleExport = async () => {
        if (selectedPlatforms.size === 0) return;

        setIsExporting(true);

        try {
            const platforms = Array.from(selectedPlatforms);
            let exportedPostIds: string[] = [];
            let skippedNoImage = 0;
            let skippedNoCaption = 0;
            let filenames: string[] = [];

            if (platforms.length === 1) {
                // Single platform: download CSV directly
                const platform = platforms[0];
                const result = generateBufferCsv(scopedPosts, platform, imageUrls);
                const filename = getExportFilename(platform);
                downloadCsv(result.csv, filename);

                exportedPostIds = result.exportedPostIds;
                skippedNoImage = result.skippedNoImage;
                skippedNoCaption = result.skippedNoCaption;
                filenames = [filename];

                // Create export batch record and update posts
                if (workspaceId && user && exportedPostIds.length > 0) {
                    await createExportBatch({
                        workspaceId,
                        userId: user.uid,
                        platforms,
                        exportedPostIds,
                        skippedNoImage,
                        skippedNoCaption,
                        filenames,
                        posts: scopedPosts,
                    });
                }

                onExportComplete({
                    exported: result.exportedCount,
                    skipped: result.skippedNoImage + result.skippedNoCaption,
                    exportedPostIds,
                });
            } else {
                // Multiple platforms: generate ZIP
                const { blob, summary } = await generateMultiPlatformZip(
                    scopedPosts,
                    platforms,
                    imageUrls
                );
                const filename = getExportFilename("all");
                downloadZip(blob, filename);

                exportedPostIds = summary.exportedPostIds;
                skippedNoImage = summary.skippedNoImage;
                skippedNoCaption = summary.skippedNoCaption;
                filenames = [filename];

                // Create export batch record and update posts
                if (workspaceId && user && exportedPostIds.length > 0) {
                    await createExportBatch({
                        workspaceId,
                        userId: user.uid,
                        platforms,
                        exportedPostIds,
                        skippedNoImage,
                        skippedNoCaption,
                        filenames,
                        posts: scopedPosts,
                    });
                }

                onExportComplete({
                    exported: summary.exported,
                    skipped: summary.skippedNoImage + summary.skippedNoCaption,
                    exportedPostIds,
                });
            }

            // Mark exported posts as "sent"
            if (workspaceId && exportedPostIds.length > 0) {
                const sentBatch = writeBatch(db);
                for (const postId of exportedPostIds) {
                    const postRef = doc(db, "workspaces", workspaceId, "post_days", postId);
                    sentBatch.update(postRef, {
                        status: "sent",
                        updatedAt: serverTimestamp(),
                    });
                }
                await sentBatch.commit();
            }

            onClose();
        } catch (error) {
            console.error("Export failed:", error);
        } finally {
            setIsExporting(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
            onClick={handleBackdropClick}
        >
            <div className="bg-white rounded-xl shadow-2xl max-w-md w-full mx-4 overflow-hidden">
                {/* Header */}
                <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-teal-100 rounded-full">
                            <FileText className="text-teal-600" size={20} />
                        </div>
                        <h3 className="font-semibold text-gray-900">Export for Buffer</h3>
                    </div>
                    <button
                        onClick={onClose}
                        className="text-gray-400 hover:text-gray-600 transition-colors"
                    >
                        <X size={20} />
                    </button>
                </div>

                {/* Content */}
                <div className="px-6 py-4 space-y-4">
                    <p className="text-sm text-gray-600">
                        Export posts as CSV files for Buffer&apos;s Bulk Upload feature.
                    </p>

                    {/* Post Scope Selection */}
                    <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700">
                            Post scope:
                        </label>
                        <div className="flex gap-2">
                            {(
                                [
                                    { value: "unpublished", label: "All unpublished" },
                                    { value: "dateRange", label: "Date range" },
                                    { value: "all", label: "All posts" },
                                ] as const
                            ).map((opt) => (
                                <button
                                    key={opt.value}
                                    onClick={() => setExportScope(opt.value)}
                                    className={`px-3 py-1.5 text-sm rounded-lg border transition-all ${
                                        exportScope === opt.value
                                            ? "border-teal-500 bg-teal-50 text-teal-700 font-medium"
                                            : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>
                        {exportScope === "dateRange" && (
                            <div className="flex items-center gap-2 mt-2">
                                <CalendarDays size={14} className="text-gray-400 shrink-0" />
                                <input
                                    type="date"
                                    value={startDate}
                                    onChange={(e) => setStartDate(e.target.value)}
                                    className="px-2 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent"
                                />
                                <span className="text-sm text-gray-400">to</span>
                                <input
                                    type="date"
                                    value={endDate}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    className="px-2 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-transparent"
                                />
                            </div>
                        )}
                    </div>

                    {/* Platform Selection */}
                    <div className="space-y-2">
                        <label className="text-sm font-medium text-gray-700">
                            Select platforms to export:
                        </label>
                        <div className="flex gap-3">
                            <button
                                onClick={() => togglePlatform("instagram")}
                                className={`flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 transition-all ${
                                    selectedPlatforms.has("instagram")
                                        ? "border-teal-500 bg-teal-50 text-teal-700"
                                        : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                                }`}
                            >
                                <Instagram size={18} />
                                <span className="font-medium">Instagram</span>
                            </button>
                            <button
                                onClick={() => togglePlatform("facebook")}
                                className={`flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 transition-all ${
                                    selectedPlatforms.has("facebook")
                                        ? "border-teal-500 bg-teal-50 text-teal-700"
                                        : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                                }`}
                            >
                                <Facebook size={18} />
                                <span className="font-medium">Facebook</span>
                            </button>
                        </div>
                    </div>

                    {/* Export Summary */}
                    <div className="bg-gray-50 rounded-lg p-4 space-y-2">
                        {imageUrlsLoading ? (
                            <div className="flex items-center gap-2 text-gray-500">
                                <span className="animate-spin rounded-full h-4 w-4 border-2 border-gray-300 border-t-teal-500" />
                                <span className="text-sm">Loading images...</span>
                            </div>
                        ) : (
                            <>
                                <div className="flex justify-between text-sm">
                                    <span className="text-gray-600">Posts to export:</span>
                                    <span className="font-medium text-gray-900">{eligibleCount}</span>
                                </div>
                                {skippedNoImage > 0 && (
                                    <div className="flex justify-between text-sm">
                                        <span className="text-amber-600 flex items-center gap-1">
                                            <AlertCircle size={14} />
                                            Missing image:
                                        </span>
                                        <span className="font-medium text-amber-600">{skippedNoImage}</span>
                                    </div>
                                )}
                                {skippedNoCaption > 0 && (
                                    <div className="flex justify-between text-sm">
                                        <span className="text-amber-600 flex items-center gap-1">
                                            <AlertCircle size={14} />
                                            No caption:
                                        </span>
                                        <span className="font-medium text-amber-600">{skippedNoCaption}</span>
                                    </div>
                                )}
                                {selectedPlatforms.size === 2 && eligibleCount > 0 && (
                                    <div className="text-xs text-gray-500 pt-2 border-t border-gray-200">
                                        Will download as ZIP with separate CSV files for each platform.
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>

                {/* Actions */}
                <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex justify-end gap-3">
                    <button
                        onClick={onClose}
                        className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 rounded-lg transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleExport}
                        disabled={selectedPlatforms.size === 0 || eligibleCount === 0 || isExporting || imageUrlsLoading}
                        className="px-4 py-2 text-sm font-medium rounded-lg transition-colors bg-teal-600 hover:bg-teal-700 text-white disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-2"
                    >
                        {isExporting ? (
                            <>
                                <span className="animate-spin rounded-full h-4 w-4 border-2 border-white/30 border-t-white" />
                                Exporting...
                            </>
                        ) : (
                            <>
                                <Download size={16} />
                                Export CSV{selectedPlatforms.size > 1 ? "s" : ""}
                            </>
                        )}
                    </button>
                </div>
            </div>
        </div>
    );
}
