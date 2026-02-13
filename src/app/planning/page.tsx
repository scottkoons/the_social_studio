"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import { format, startOfMonth, getDaysInMonth, parse } from "date-fns";
import { useAuth } from "@/context/AuthContext";
import { useMonthlyPlan } from "@/hooks/useMonthlyPlan";
import { usePhotoVault } from "@/hooks/usePhotoVault";
import { useAttachments } from "@/hooks/useAttachments";
import MonthSelector from "@/components/planning/MonthSelector";
import MonthlyDirection from "@/components/planning/MonthlyDirection";
import PhotoVault from "@/components/planning/PhotoVault";
import AttachmentUpload from "@/components/planning/AttachmentUpload";
import PlanningChat from "@/components/planning/PlanningChat";
import { Loader2, ChevronDown, ChevronRight, ImageIcon, Paperclip } from "lucide-react";

export default function PlanningPage() {
    const { workspaceId, workspaceLoading } = useAuth();

    // Default to current month
    const defaultMonth = useMemo(() => {
        return format(startOfMonth(new Date()), "yyyy-MM");
    }, []);

    const [selectedMonth, setSelectedMonth] = useState(defaultMonth);
    const [photosExpanded, setPhotosExpanded] = useState(true);
    const [attachmentsExpanded, setAttachmentsExpanded] = useState(true);

    // Lifted direction state - this is the LIVE value the user sees in the textarea
    // This ensures PlanningChat always has the latest direction, not stale Firestore data
    const [liveDirection, setLiveDirection] = useState("");

    const { plan, loading, error, updateDirection } = useMonthlyPlan({
        monthId: selectedMonth,
    });

    // Sync liveDirection with Firestore when plan loads or month changes
    useEffect(() => {
        setLiveDirection(plan?.direction || "");
    }, [plan?.direction, selectedMonth]);

    // Get photo and attachment counts for collapsed summary
    const { photos, updateNote } = usePhotoVault({ monthId: selectedMonth });
    const { attachments } = useAttachments({ monthId: selectedMonth });

    // Calculate month info for preflight checks
    const monthDate = useMemo(() => {
        return parse(selectedMonth, "yyyy-MM", new Date());
    }, [selectedMonth]);

    const daysInMonth = useMemo(() => {
        return getDaysInMonth(monthDate);
    }, [monthDate]);

    const monthName = useMemo(() => {
        return format(monthDate, "MMMM yyyy");
    }, [monthDate]);

    // Handler to expand photos panel (for preflight "upload more" action)
    const handleExpandPhotos = useCallback(() => {
        setPhotosExpanded(true);
        // Scroll to photo vault
        setTimeout(() => {
            document.getElementById("photo-vault-section")?.scrollIntoView({ behavior: "smooth" });
        }, 100);
    }, []);

    // Loading state
    if (workspaceLoading || loading) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <Loader2 size={32} className="animate-spin text-[var(--accent-primary)]" />
            </div>
        );
    }

    // Error state
    if (error) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <div className="text-center">
                    <p className="text-[var(--status-error)] mb-2">Error loading plan</p>
                    <p className="text-sm text-[var(--text-muted)]">{error}</p>
                </div>
            </div>
        );
    }

    // No workspace
    if (!workspaceId) {
        return (
            <div className="min-h-screen flex items-center justify-center">
                <p className="text-[var(--text-muted)]">No workspace found</p>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-[var(--bg-primary)]">
            {/* Page header */}
            <div className="border-b border-[var(--border-primary)] bg-[var(--bg-card)] sticky top-0 z-10">
                <div className="max-w-[1800px] mx-auto px-4 md:px-6 py-4">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                        <div>
                            <h1 className="text-2xl font-bold text-[var(--text-primary)]">
                                Planning
                            </h1>
                            <p className="text-sm text-[var(--text-secondary)]">
                                Plan your month with AI assistance
                            </p>
                        </div>
                        <div className="w-full sm:w-64">
                            <MonthSelector
                                selectedMonth={selectedMonth}
                                onChange={setSelectedMonth}
                            />
                        </div>
                    </div>
                </div>
            </div>

            {/* Main content - Two column layout on desktop, stacked on mobile */}
            <div className="max-w-[1800px] mx-auto px-4 md:px-6 py-6">
                <div className="flex flex-col lg:flex-row gap-6">
                    {/* Left column - Inputs (scrolls normally) */}
                    <div className="w-full lg:w-[62%] space-y-4">
                        {/* Monthly Direction */}
                        <div className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl p-4">
                            <MonthlyDirection
                                initialValue={plan?.direction || ""}
                                onSave={updateDirection}
                                onChange={setLiveDirection}
                            />
                        </div>

                        {/* Photo Vault - Collapsible */}
                        <div id="photo-vault-section" className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl overflow-hidden">
                            <button
                                onClick={() => setPhotosExpanded(!photosExpanded)}
                                className="w-full px-4 py-3 flex items-center justify-between hover:bg-[var(--bg-secondary)] transition-colors"
                            >
                                <div className="flex items-center gap-2">
                                    {photosExpanded ? (
                                        <ChevronDown size={18} className="text-[var(--text-muted)]" />
                                    ) : (
                                        <ChevronRight size={18} className="text-[var(--text-muted)]" />
                                    )}
                                    <ImageIcon size={18} className="text-[var(--text-secondary)]" />
                                    <span className="text-sm font-medium text-[var(--text-secondary)]">
                                        Photo Vault
                                    </span>
                                </div>
                                <span className="text-xs text-[var(--text-muted)]">
                                    {photos.length} photo{photos.length !== 1 ? "s" : ""}
                                </span>
                            </button>
                            {photosExpanded && (
                                <div className="px-4 pb-4">
                                    <PhotoVault
                                        monthId={selectedMonth}
                                        hasDirection={!!liveDirection}
                                        hasAttachments={attachments.length > 0}
                                    />
                                </div>
                            )}
                        </div>

                        {/* Attachments - Collapsible */}
                        <div className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl overflow-hidden">
                            <button
                                onClick={() => setAttachmentsExpanded(!attachmentsExpanded)}
                                className="w-full px-4 py-3 flex items-center justify-between hover:bg-[var(--bg-secondary)] transition-colors"
                            >
                                <div className="flex items-center gap-2">
                                    {attachmentsExpanded ? (
                                        <ChevronDown size={18} className="text-[var(--text-muted)]" />
                                    ) : (
                                        <ChevronRight size={18} className="text-[var(--text-muted)]" />
                                    )}
                                    <Paperclip size={18} className="text-[var(--text-secondary)]" />
                                    <span className="text-sm font-medium text-[var(--text-secondary)]">
                                        Attachments
                                    </span>
                                </div>
                                <span className="text-xs text-[var(--text-muted)]">
                                    {attachments.length} file{attachments.length !== 1 ? "s" : ""}
                                </span>
                            </button>
                            {attachmentsExpanded && (
                                <div className="px-4 pb-4">
                                    <AttachmentUpload monthId={selectedMonth} />
                                </div>
                            )}
                        </div>

                        {/* Mobile only: Chat section shown below inputs */}
                        <div className="lg:hidden bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl overflow-hidden">
                            <div className="h-[500px]">
                                <PlanningChat
                                    monthId={selectedMonth}
                                    plan={plan}
                                    photos={photos}
                                    attachments={attachments}
                                    direction={liveDirection}
                                    onDirectionChange={setLiveDirection}
                                    onDirectionSave={updateDirection}
                                    onPhotoNoteUpdate={updateNote}
                                    daysInMonth={daysInMonth}
                                    monthName={monthName}
                                    onExpandPhotos={handleExpandPhotos}
                                />
                            </div>
                        </div>
                    </div>

                    {/* Right column - Planning Assistant (sticky on desktop) */}
                    <div className="hidden lg:block w-full lg:w-[38%]">
                        <div className="sticky top-[85px]">
                            <div className="bg-[var(--bg-card)] border border-[var(--border-primary)] rounded-xl overflow-hidden">
                                {/* Chat fills available viewport height minus header and padding */}
                                <div className="h-[calc(100vh-120px)]">
                                    <PlanningChat
                                        monthId={selectedMonth}
                                        plan={plan}
                                        photos={photos}
                                        attachments={attachments}
                                        direction={liveDirection}
                                        onDirectionChange={setLiveDirection}
                                        onDirectionSave={updateDirection}
                                        onPhotoNoteUpdate={updateNote}
                                        daysInMonth={daysInMonth}
                                        monthName={monthName}
                                        onExpandPhotos={handleExpandPhotos}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
