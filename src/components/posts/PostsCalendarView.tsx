"use client";

import { useState, useMemo, useCallback } from "react";
import { ChevronLeft, ChevronRight, Plus, Lock, Upload, ArrowLeftRight, ImageIcon, Replace } from "lucide-react";
import { format, startOfMonth, startOfWeek, endOfWeek, addDays, addMonths, subMonths, isSameMonth } from "date-fns";
import PostCard from "./PostCard";
import { PostDay, getPostDocId, PhotoVaultItem } from "@/lib/types";
import { getTodayInDenver } from "@/lib/utils";
import { swapOrMovePost, undoSwapOrMove, SwapUndoPayload, SwapOperationType } from "@/lib/postDayMove";
import Toast from "@/components/ui/Toast";

const DAYS_OF_WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_OF_WEEK_SHORT = ["S", "M", "T", "W", "T", "F", "S"];

// Serialized photo data from vault drag
export interface VaultPhotoDropData {
  id: string;
  assetId: string;
  downloadUrl: string;
  note?: string;
  aiInference?: PhotoVaultItem["aiInference"];
}

// Serialized data from staging tray drag
export interface TrayItemDropData {
  docId: string;
  photoVaultItemId?: string;
  imageUrl?: string;
  starterText?: string;
}

interface PostsCalendarViewProps {
  posts: PostDay[];
  workspaceId: string;
  currentMonth: Date;
  onMonthChange: (date: Date) => void;
  selectedIds: Set<string>;
  onSelectPost: (docId: string, selected: boolean) => void;
  onPostClick: (post: PostDay) => void;
  onEmptyDayClick: (date: string) => void;
  onPastDateBlocked?: () => void; // Called when user tries to interact with past date
  onImageDrop?: (date: string, file: File) => void; // Called when image file is dropped on a date
  onVaultPhotoDrop?: (date: string, photoData: VaultPhotoDropData, hasExistingPost: boolean) => void; // Called when vault photo is dropped
  onTrayItemDrop?: (targetDate: string, trayItemDocId: string, existingPostDocId: string | null) => void; // Called when tray item is dropped
}

export default function PostsCalendarView({
  posts,
  workspaceId,
  currentMonth,
  onMonthChange,
  selectedIds,
  onSelectPost,
  onPostClick,
  onEmptyDayClick,
  onPastDateBlocked,
  onImageDrop,
  onVaultPhotoDrop,
  onTrayItemDrop,
}: PostsCalendarViewProps) {
  // File drop state
  const [fileDropTarget, setFileDropTarget] = useState<string | null>(null);
  // Vault photo drop state
  const [vaultDropTarget, setVaultDropTarget] = useState<string | null>(null);
  // Tray item drop state
  const [trayDropTarget, setTrayDropTarget] = useState<string | null>(null);
  // Drag-and-drop state
  const [draggingPost, setDraggingPost] = useState<PostDay | null>(null);
  const [dropTargetDate, setDropTargetDate] = useState<string | null>(null);
  const [isMoving, setIsMoving] = useState(false);
  // Undo state for swap/move operations
  const [lastOperation, setLastOperation] = useState<{
    type: SwapOperationType;
    undoPayload: SwapUndoPayload;
  } | null>(null);
  // Toast state
  const [toast, setToast] = useState<{
    type: "success" | "warn" | "error";
    message: string;
    showUndo?: boolean;
  } | null>(null);

  // Calculate the 6-week grid bounds
  const monthStart = startOfMonth(currentMonth);
  const gridStart = startOfWeek(monthStart, { weekStartsOn: 0 });
  const gridEnd = endOfWeek(addDays(monthStart, 41), { weekStartsOn: 0 });

  // Create posts lookup by date (only scheduled posts with non-null dates)
  const postsByDate = useMemo(() => {
    const map = new Map<string, PostDay[]>();
    posts.forEach((post) => {
      if (!post.date) return; // Skip unscheduled posts
      const existing = map.get(post.date) || [];
      existing.push(post);
      map.set(post.date, existing);
    });
    return map;
  }, [posts]);

  // Generate calendar days
  const calendarDays = useMemo(() => {
    const days: Date[] = [];
    let day = gridStart;
    while (day <= gridEnd) {
      days.push(day);
      day = addDays(day, 1);
    }
    return days;
  }, [gridStart, gridEnd]);

  const todayStr = getTodayInDenver();

  const goToPreviousMonth = () => onMonthChange(subMonths(currentMonth, 1));
  const goToNextMonth = () => onMonthChange(addMonths(currentMonth, 1));
  const goToToday = () => onMonthChange(new Date());

  // Drag handlers
  const handleDragStart = (post: PostDay) => {
    setDraggingPost(post);
  };

  const handleDragEnd = () => {
    setDraggingPost(null);
    setDropTargetDate(null);
  };

  const handleDragOver = (dateStr: string) => {
    if (!draggingPost) return;
    // Don't allow dropping on past dates
    const today = getTodayInDenver();
    if (dateStr < today) return;
    // Don't allow dropping on same date
    if (dateStr === draggingPost.date) return;
    setDropTargetDate(dateStr);
  };

  const handleDragLeave = () => {
    setDropTargetDate(null);
  };

  const handleDrop = async (targetDate: string) => {
    if (!draggingPost || isMoving) return;

    const fromDocId = getPostDocId(draggingPost);
    const today = getTodayInDenver();

    // Block dropping on past dates
    if (targetDate < today) {
      handleDragEnd();
      onPastDateBlocked?.();
      return;
    }
    if (targetDate === draggingPost.date) {
      handleDragEnd();
      return;
    }

    setIsMoving(true);
    try {
      // V4: No platform option needed - one post per date
      const result = await swapOrMovePost(workspaceId, fromDocId, targetDate);

      if (result.ok) {
        // Store undo payload
        if (result.undoPayload) {
          setLastOperation({
            type: result.operationType,
            undoPayload: result.undoPayload,
          });
        }

        // Show success toast with undo option
        setToast({
          type: "success",
          message: result.operationType === "swap" ? "Swapped posts" : "Moved post",
          showUndo: true,
        });
      } else {
        console.error("Failed to move/swap post:", result.error);
        setToast({
          type: "error",
          message: result.error || "Failed to move post",
        });
      }
    } catch (err) {
      console.error("Error moving/swapping post:", err);
      setToast({
        type: "error",
        message: "An error occurred",
      });
    } finally {
      setIsMoving(false);
      handleDragEnd();
    }
  };

  // Handle undo operation
  const handleUndo = useCallback(async () => {
    if (!lastOperation) return;

    setIsMoving(true);
    try {
      const result = await undoSwapOrMove(workspaceId, lastOperation.undoPayload);
      if (result.ok) {
        setToast({
          type: "success",
          message: lastOperation.type === "swap" ? "Swap undone" : "Move undone",
        });
        setLastOperation(null);
      } else {
        setToast({
          type: "error",
          message: result.error || "Failed to undo",
        });
      }
    } catch (err) {
      console.error("Error undoing operation:", err);
      setToast({
        type: "error",
        message: "Failed to undo",
      });
    } finally {
      setIsMoving(false);
    }
  }, [workspaceId, lastOperation]);

  // Check if drop target has a same-platform post (for swap indicator)
  const getDropTargetInfo = useCallback((targetDate: string): { isSwap: boolean; targetPost: PostDay | null } => {
    if (!draggingPost) return { isSwap: false, targetPost: null };

    const postsAtTarget = postsByDate.get(targetDate) || [];
    const samePlatformPost = postsAtTarget.find(p =>
      p.platform === draggingPost.platform && getPostDocId(p) !== getPostDocId(draggingPost)
    );

    return {
      isSwap: !!samePlatformPost,
      targetPost: samePlatformPost || null,
    };
  }, [draggingPost, postsByDate]);

  return (
    <div className="bg-[var(--bg-secondary)] rounded-lg border border-[var(--border-primary)]">
      {/* Month navigation */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-primary)]">
        <div className="flex items-center gap-2">
          <button
            onClick={goToPreviousMonth}
            className="p-1.5 rounded-md hover:bg-[var(--bg-tertiary)] transition-colors"
            aria-label="Previous month"
          >
            <ChevronLeft className="w-5 h-5 text-[var(--text-secondary)]" />
          </button>
          <button
            onClick={goToNextMonth}
            className="p-1.5 rounded-md hover:bg-[var(--bg-tertiary)] transition-colors"
            aria-label="Next month"
          >
            <ChevronRight className="w-5 h-5 text-[var(--text-secondary)]" />
          </button>
          <h2 className="text-base font-medium text-[var(--text-primary)] ml-2">
            {format(currentMonth, "MMMM yyyy")}
          </h2>
        </div>
        <button
          onClick={goToToday}
          className="px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] rounded-md transition-colors"
        >
          Today
        </button>
      </div>

      {/* Day headers */}
      <div className="grid grid-cols-7 border-b border-[var(--border-primary)]">
        {DAYS_OF_WEEK.map((day, idx) => (
          <div
            key={day}
            className="py-2 text-center text-xs font-medium text-[var(--text-tertiary)] uppercase tracking-wider"
          >
            <span className="hidden sm:inline">{day}</span>
            <span className="sm:hidden">{DAYS_OF_WEEK_SHORT[idx]}</span>
          </div>
        ))}
      </div>

      {/* Calendar grid */}
      <div className="grid grid-cols-7">
        {calendarDays.map((day) => {
          const dateStr = format(day, "yyyy-MM-dd");
          const postsForDate = postsByDate.get(dateStr) || [];
          const isCurrentMonth = isSameMonth(day, currentMonth);
          const isToday = dateStr === todayStr;
          const isPast = dateStr < todayStr;

          const dropTargetInfo = draggingPost && dateStr === dropTargetDate
            ? getDropTargetInfo(dateStr)
            : { isSwap: false, targetPost: null };

          return (
            <DayCell
              key={dateStr}
              date={day}
              dateStr={dateStr}
              posts={postsForDate}
              workspaceId={workspaceId}
              isCurrentMonth={isCurrentMonth}
              isToday={isToday}
              isPast={isPast}
              selectedIds={selectedIds}
              onSelectPost={onSelectPost}
              onPostClick={onPostClick}
              onEmptyClick={() => {
                if (isPast) {
                  onPastDateBlocked?.();
                } else {
                  onEmptyDayClick(dateStr);
                }
              }}
              onPastDateBlocked={onPastDateBlocked}
              isDragging={!!draggingPost}
              isDropTarget={dropTargetDate === dateStr}
              isSwapTarget={dropTargetInfo.isSwap}
              isFileDropTarget={fileDropTarget === dateStr}
              canDrop={!!draggingPost && dateStr !== draggingPost.date && dateStr >= getTodayInDenver()}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragOver={() => handleDragOver(dateStr)}
              onDragLeave={handleDragLeave}
              onDrop={() => handleDrop(dateStr)}
              onFileDragOver={() => setFileDropTarget(dateStr)}
              onFileDragLeave={() => setFileDropTarget(null)}
              onFileDrop={(file) => {
                setFileDropTarget(null);
                onImageDrop?.(dateStr, file);
              }}
              isVaultDropTarget={vaultDropTarget === dateStr}
              onVaultDragOver={() => setVaultDropTarget(dateStr)}
              onVaultDragLeave={() => setVaultDropTarget(null)}
              onVaultDrop={(photoData) => {
                setVaultDropTarget(null);
                onVaultPhotoDrop?.(dateStr, photoData, postsForDate.length > 0);
              }}
              isTrayDropTarget={trayDropTarget === dateStr}
              onTrayDragOver={() => setTrayDropTarget(dateStr)}
              onTrayDragLeave={() => setTrayDropTarget(null)}
              onTrayDrop={(trayItemDocId) => {
                setTrayDropTarget(null);
                const existingPost = postsForDate[0];
                onTrayItemDrop?.(dateStr, trayItemDocId, existingPost?.docId || null);
              }}
            />
          );
        })}
      </div>

      {/* Toast notification with undo support */}
      {toast && (
        <Toast
          type={toast.type}
          message={toast.message}
          onClose={() => setToast(null)}
          action={toast.showUndo && lastOperation ? {
            label: "Undo",
            onClick: handleUndo,
          } : undefined}
          duration={toast.showUndo ? 8000 : 4000}
        />
      )}
    </div>
  );
}

interface DayCellProps {
  date: Date;
  dateStr: string;
  posts: PostDay[];
  workspaceId: string;
  isCurrentMonth: boolean;
  isToday: boolean;
  isPast: boolean;
  selectedIds: Set<string>;
  onSelectPost: (docId: string, selected: boolean) => void;
  onPostClick: (post: PostDay) => void;
  onEmptyClick: () => void;
  onPastDateBlocked?: () => void;
  // Drag-and-drop props (for moving posts)
  isDragging: boolean;
  isDropTarget: boolean;
  isSwapTarget: boolean; // True if dropping would swap with a same-platform post
  canDrop: boolean;
  onDragStart: (post: PostDay) => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDragLeave: () => void;
  onDrop: () => void;
  // File drop props (for dropping images from filesystem)
  isFileDropTarget: boolean;
  onFileDragOver: () => void;
  onFileDragLeave: () => void;
  onFileDrop: (file: File) => void;
  // Vault photo drop props
  isVaultDropTarget: boolean;
  onVaultDragOver: () => void;
  onVaultDragLeave: () => void;
  onVaultDrop: (photoData: VaultPhotoDropData) => void;
  // Staging tray drop props
  isTrayDropTarget: boolean;
  onTrayDragOver: () => void;
  onTrayDragLeave: () => void;
  onTrayDrop: (trayItemDocId: string) => void;
}

function DayCell({
  date,
  dateStr,
  posts,
  workspaceId,
  isCurrentMonth,
  isToday,
  isPast,
  selectedIds,
  onSelectPost,
  onPostClick,
  onEmptyClick,
  onPastDateBlocked,
  isDragging,
  isDropTarget,
  isSwapTarget,
  canDrop,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  isFileDropTarget,
  onFileDragOver,
  onFileDragLeave,
  onFileDrop,
  isVaultDropTarget,
  onVaultDragOver,
  onVaultDragLeave,
  onVaultDrop,
  isTrayDropTarget,
  onTrayDragOver,
  onTrayDragLeave,
  onTrayDrop,
}: DayCellProps) {
  const hasPosts = posts.length > 0;
  const firstPost = posts[0];

  // Check if drag event contains files
  const hasFiles = (e: React.DragEvent) => {
    return e.dataTransfer.types.includes("Files");
  };

  // Check if drag event contains vault photo
  const hasVaultPhoto = (e: React.DragEvent) => {
    return e.dataTransfer.types.includes("application/x-photo-vault-item");
  };

  // Check if drag event contains staging tray item
  const hasTrayItem = (e: React.DragEvent) => {
    return e.dataTransfer.types.includes("application/x-staging-tray-item");
  };

  // Any visible future date can accept drops
  const canAcceptFileDrop = !isPast;
  const canAcceptVaultDrop = !isPast;
  const canAcceptTrayDrop = !isPast;

  // Handle drag events on the cell
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();

    // Check if this is a staging tray item drop - allow on any future date
    if (hasTrayItem(e) && canAcceptTrayDrop) {
      e.dataTransfer.dropEffect = "move";
      onTrayDragOver();
      return;
    }

    // Check if this is a vault photo drop - allow on any future date
    if (hasVaultPhoto(e) && canAcceptVaultDrop) {
      e.dataTransfer.dropEffect = "copy";
      onVaultDragOver();
      return;
    }

    // Check if this is a file drop (from filesystem) - allow on any future date
    if (hasFiles(e) && canAcceptFileDrop) {
      e.dataTransfer.dropEffect = "copy";
      onFileDragOver();
      return;
    }

    // Otherwise, it's a post drag
    if (canDrop) {
      onDragOver();
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    onDragLeave();
    onFileDragLeave();
    onVaultDragLeave();
    onTrayDragLeave();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();

    // Check if this is a staging tray item drop - allow on any future date
    if (hasTrayItem(e) && canAcceptTrayDrop) {
      const trayDataStr = e.dataTransfer.getData("application/x-staging-tray-item");
      if (trayDataStr) {
        try {
          const trayData = JSON.parse(trayDataStr);
          onTrayDrop(trayData.docId);
          return;
        } catch (err) {
          console.error("Failed to parse tray item data:", err);
        }
      }
    }

    // Check if this is a vault photo drop - allow on any future date
    if (hasVaultPhoto(e) && canAcceptVaultDrop) {
      const photoDataStr = e.dataTransfer.getData("application/x-photo-vault-item");
      if (photoDataStr) {
        try {
          const photoData = JSON.parse(photoDataStr) as VaultPhotoDropData;
          onVaultDrop(photoData);
          return;
        } catch (err) {
          console.error("Failed to parse vault photo data:", err);
        }
      }
    }

    // Check if this is a file drop - allow on any future date
    if (hasFiles(e) && canAcceptFileDrop) {
      const files = Array.from(e.dataTransfer.files);
      const imageFile = files.find(f => f.type.startsWith("image/"));
      if (imageFile) {
        onFileDrop(imageFile);
        return;
      }
    }

    // Otherwise, it's a post drop
    if (canDrop) {
      onDrop();
    }
  };

  // Handle click on past empty cell
  const handleEmptyPastClick = () => {
    if (isPast) {
      onPastDateBlocked?.();
    } else {
      onEmptyClick();
    }
  };

  return (
    <div
      className={`
        group relative min-h-[120px] md:min-h-[140px] p-2 border-b border-r border-[var(--border-secondary)]
        transition-colors
        ${isCurrentMonth ? "bg-[var(--bg-secondary)]" : "bg-[var(--bg-primary)]"}
        ${isPast && isCurrentMonth ? "bg-[var(--bg-primary)] opacity-60" : ""}
        ${isDropTarget && canDrop && isSwapTarget ? "bg-amber-500/10 ring-2 ring-inset ring-amber-500" : ""}
        ${isDropTarget && canDrop && !isSwapTarget ? "bg-[var(--accent-primary)]/10 ring-2 ring-inset ring-[var(--accent-primary)]" : ""}
        ${isFileDropTarget && canAcceptFileDrop ? "bg-emerald-500/10 ring-2 ring-inset ring-emerald-500" : ""}
        ${isVaultDropTarget && canAcceptVaultDrop ? "bg-blue-500/10 ring-2 ring-inset ring-blue-500" : ""}
        ${isTrayDropTarget && canAcceptTrayDrop ? "bg-amber-500/10 ring-2 ring-inset ring-amber-500" : ""}
        ${isDragging && !canDrop && !isPast ? "opacity-50" : ""}
        ${isPast ? "cursor-not-allowed" : ""}
      `}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Swap indicator overlay */}
      {isDropTarget && canDrop && isSwapTarget && (
        <div className="absolute inset-0 flex items-center justify-center bg-amber-500/20 z-10 pointer-events-none rounded">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-amber-500 text-white text-xs font-medium rounded-full shadow-lg">
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Swap
          </div>
        </div>
      )}
      {/* Vault drop on occupied day - Replace indicator */}
      {isVaultDropTarget && canAcceptVaultDrop && hasPosts && (
        <div className="absolute inset-0 flex items-center justify-center bg-blue-500/20 z-10 pointer-events-none rounded">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-blue-500 text-white text-xs font-medium rounded-full shadow-lg">
            <Replace className="w-3.5 h-3.5" />
            Replace
          </div>
        </div>
      )}
      {/* Tray drop on occupied day - Swap indicator */}
      {isTrayDropTarget && canAcceptTrayDrop && hasPosts && (
        <div className="absolute inset-0 flex items-center justify-center bg-amber-500/20 z-10 pointer-events-none rounded">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-amber-500 text-white text-xs font-medium rounded-full shadow-lg">
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Swap
          </div>
        </div>
      )}
      {/* Tray drop on empty day - Schedule indicator */}
      {isTrayDropTarget && canAcceptTrayDrop && !hasPosts && (
        <div className="absolute inset-0 flex items-center justify-center bg-amber-500/20 z-10 pointer-events-none rounded">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-amber-500 text-white text-xs font-medium rounded-full shadow-lg">
            <Plus className="w-3.5 h-3.5" />
            Schedule
          </div>
        </div>
      )}
      {/* Day number and Past badge */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5">
          <span
            className={`
              inline-flex items-center justify-center w-7 h-7 text-sm font-medium rounded-full
              ${isToday ? "bg-[var(--accent-primary)] text-white" : ""}
              ${!isToday && isCurrentMonth && !isPast ? "text-[var(--text-primary)]" : ""}
              ${!isToday && isCurrentMonth && isPast ? "text-[var(--text-muted)]" : ""}
              ${!isToday && !isCurrentMonth ? "text-[var(--text-muted)]" : ""}
            `}
          >
            {format(date, "d")}
          </span>
          {/* Past badge */}
          {isPast && isCurrentMonth && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide rounded bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
              <Lock className="w-2.5 h-2.5" />
              Past
            </span>
          )}
        </div>

        {/* Add button - appears on hover when no posts and not past (any visible future date) */}
        {!hasPosts && !isPast && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleEmptyPastClick();
            }}
            className="p-1 rounded-md hover:bg-[var(--bg-tertiary)] text-[var(--text-muted)] hover:text-[var(--text-primary)] opacity-0 group-hover:opacity-100 transition-all"
            aria-label="Add post"
          >
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Post card */}
      {firstPost && (
        <PostCard
          post={firstPost}
          workspaceId={workspaceId}
          isSelected={selectedIds.has(firstPost.docId || dateStr)}
          onSelect={onSelectPost}
          onClick={() => onPostClick(firstPost)}
          variant="calendar"
          draggable={!isPast}
          onDragStart={() => onDragStart(firstPost)}
          onDragEnd={onDragEnd}
        />
      )}

      {/* Multiple posts indicator */}
      {posts.length > 1 && (
        <div className="mt-1 text-[10px] text-[var(--text-tertiary)] text-center">
          +{posts.length - 1} more
        </div>
      )}

      {/* Empty state - clickable for any future date */}
      {!hasPosts && !isPast && (
        <div
          onClick={handleEmptyPastClick}
          className={`
            h-16 flex flex-col items-center justify-center rounded-md border-2 border-dashed cursor-pointer transition-colors
            ${isFileDropTarget
              ? "border-emerald-500 bg-emerald-500/5"
              : isVaultDropTarget
              ? "border-blue-500 bg-blue-500/5"
              : "border-transparent hover:border-[var(--border-primary)] group-hover:border-[var(--border-primary)]"
            }
          `}
        >
          {isFileDropTarget ? (
            <>
              <Upload className="w-5 h-5 text-emerald-600 mb-1" />
              <span className="text-xs text-emerald-600 font-medium">Drop image</span>
            </>
          ) : isVaultDropTarget ? (
            <>
              <ImageIcon className="w-5 h-5 text-blue-600 mb-1" />
              <span className="text-xs text-blue-600 font-medium">Create post</span>
            </>
          ) : (
            <span className="text-xs text-[var(--text-muted)] opacity-0 group-hover:opacity-100 transition-opacity">
              {isCurrentMonth ? "Click to add" : "Drop image"}
            </span>
          )}
        </div>
      )}

      {/* Past date empty state - not clickable */}
      {!hasPosts && isPast && (
        <div
          onClick={() => onPastDateBlocked?.()}
          className="h-16 flex items-center justify-center rounded-md cursor-not-allowed"
        >
          <span className="text-[10px] text-[var(--text-muted)] italic">
            Not schedulable
          </span>
        </div>
      )}
    </div>
  );
}
