"use client";

import { useState, useEffect } from "react";
import Image from "next/image";
import { Instagram, Facebook, Edit2, Image as ImageIcon, FileText, Layers, ZoomIn, X, AlignLeft, Clock } from "lucide-react";
import StatusDot from "@/components/ui/StatusDot";
import Tooltip from "@/components/ui/Tooltip";
import { PostDay, getPostDocId } from "@/lib/types";
import { formatTimeForDisplay } from "@/lib/postingTime";
import { db, storage } from "@/lib/firebase";
import { doc, getDoc } from "firebase/firestore";
import { ref, getDownloadURL } from "firebase/storage";

interface PostCardProps {
  post: PostDay;
  workspaceId: string;
  isSelected: boolean;
  onSelect: (docId: string, selected: boolean) => void;
  onClick: () => void;
  variant?: "calendar" | "list";
  showDate?: boolean;
  // Drag-and-drop props
  draggable?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
}

// Map post status to StatusDot status
function getStatusDotStatus(status: PostDay["status"]): "draft" | "generated" | "edited" | "sent" | "error" {
  switch (status) {
    case "input":
      return "draft";
    case "generated":
      return "generated";
    case "edited":
      return "edited";
    case "sent":
      return "sent";
    case "error":
      return "error";
    default:
      return "draft";
  }
}

export default function PostCard({
  post,
  workspaceId,
  isSelected,
  onSelect,
  onClick,
  variant = "calendar",
  showDate = false,
  draggable = false,
  onDragStart,
  onDragEnd,
}: PostCardProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showLightbox, setShowLightbox] = useState(false);
  const docId = getPostDocId(post);

  // Close lightbox on ESC
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && showLightbox) {
        setShowLightbox(false);
      }
    };
    if (showLightbox) {
      window.addEventListener("keydown", handleKeyDown);
      document.body.style.overflow = "hidden";
    }
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = "";
    };
  }, [showLightbox]);

  const handleDragStart = (e: React.DragEvent) => {
    setIsDragging(true);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", docId);
    onDragStart?.();
  };

  const handleDragEnd = () => {
    setIsDragging(false);
    onDragEnd?.();
  };

  // Fetch image URL
  useEffect(() => {
    if (!post.imageAssetId || !workspaceId) {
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
        if (!post.imageAssetId) return;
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

  // Get preview text (first line of IG caption, or FB caption if no IG)
  const igCaption = post.ai?.ig?.caption?.split("\n")[0] || "";
  const fbCaption = post.ai?.fb?.caption?.split("\n")[0] || "";
  const previewText = igCaption || fbCaption || "";

  // Lightbox modal (shared by both variants)
  const lightboxModal = showLightbox && imageUrl && (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90"
      onClick={() => setShowLightbox(false)}
    >
      <button
        onClick={() => setShowLightbox(false)}
        className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors"
        aria-label="Close"
      >
        <X className="w-6 h-6 text-white" />
      </button>
      <div
        className="relative max-w-[90vw] max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <Image
          src={imageUrl}
          alt="Post image"
          width={1200}
          height={1200}
          className="max-w-full max-h-[90vh] object-contain"
          priority
        />
      </div>
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/50 text-xs">
        Press ESC or click anywhere to close
      </div>
    </div>
  );

  if (variant === "list") {
    return (
      <>
      {/* Desktop list row */}
      <div
        className={`
          hidden md:flex group items-center gap-4 px-4 py-3 border-b border-[var(--border-secondary)]
          hover:bg-[var(--table-row-hover)] cursor-pointer transition-colors
          ${isSelected ? "bg-[var(--table-row-selected)]" : ""}
          ${draggable ? "cursor-grab active:cursor-grabbing" : ""}
          ${isDragging ? "opacity-50" : ""}
        `}
        onClick={onClick}
        draggable={draggable}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        {/* Checkbox */}
        <div className={`opacity-0 group-hover:opacity-100 ${isSelected ? "opacity-100" : ""} transition-opacity`}>
          <input
            type="checkbox"
            checked={isSelected}
            onChange={(e) => {
              e.stopPropagation();
              onSelect(docId, e.target.checked);
            }}
            onClick={(e) => e.stopPropagation()}
            className="h-4 w-4 rounded border-[var(--border-primary)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] cursor-pointer bg-[var(--input-bg)]"
          />
        </div>

        {/* Thumbnail */}
        <div className="relative w-12 h-12 rounded-md overflow-hidden bg-[var(--bg-tertiary)] flex-shrink-0 group/thumb">
          {imageUrl ? (
            <>
              <Image
                src={imageUrl}
                alt=""
                fill
                className="object-cover"
                sizes="48px"
              />
              <button
                className="absolute inset-0 flex items-center justify-center bg-black/0 hover:bg-black/40 transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowLightbox(true);
                }}
                title="Enlarge image"
              >
                <ZoomIn className="w-4 h-4 text-white opacity-0 group-hover/thumb:opacity-100 transition-opacity" />
              </button>
            </>
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[var(--text-muted)]">
              <span className="text-xs">No img</span>
            </div>
          )}
        </div>

        {/* Date & Time */}
        <div className="w-28 flex-shrink-0">
          <div className="text-sm font-medium text-[var(--text-primary)]">
            {post.date ? new Date(post.date + "T12:00:00").toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
            }) : "Unscheduled"}
          </div>
          <div className="text-xs text-[var(--text-tertiary)] flex items-center gap-1">
            <Clock className="w-3 h-3" />
            {post.postingTimeIg || post.postingTimeFb || post.postingTime ? (
              formatTimeForDisplay(post.postingTimeIg || post.postingTimeFb || post.postingTime || "12:00")
            ) : (
              <span className="text-[var(--text-muted)] italic">Pending</span>
            )}
          </div>
        </div>

        {/* Preview text */}
        <div className="flex-1 min-w-0">
          <p className="text-sm text-[var(--text-secondary)] truncate">
            {previewText || <span className="text-[var(--text-muted)] italic">No content yet</span>}
          </p>
        </div>

        {/* AI Mode */}
        {post.generationMode && (
          <Tooltip
            content={
              post.generationMode === "image" ? "AI analyzes image" :
              post.generationMode === "hybrid" ? "AI uses image + text" :
              "AI uses guidance text"
            }
          >
            <span className="flex items-center gap-1 cursor-help flex-shrink-0">
              {post.generationMode === "image" && <ImageIcon className="w-4 h-4 text-blue-500" />}
              {post.generationMode === "hybrid" && <Layers className="w-4 h-4 text-purple-500" />}
              {post.generationMode === "text" && <FileText className="w-4 h-4 text-emerald-500" />}
            </span>
          </Tooltip>
        )}

        {/* Platforms - colored when has content */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {/* Starter text indicator - always visible, lit when has text */}
          <Tooltip content={post.starterText ? "Has starter/guidance text" : "No starter text"}>
            <AlignLeft className={`w-4 h-4 cursor-help ${post.starterText ? "text-amber-500" : "text-[var(--text-muted)]"}`} />
          </Tooltip>
          {(!post.platform || post.platform === "instagram") && (
            <Instagram className={`w-4 h-4 ${post.ai?.ig?.caption ? "text-pink-500" : "text-[var(--text-muted)]"}`} />
          )}
          {(!post.platform || post.platform === "facebook") && (
            <Facebook className={`w-4 h-4 ${post.ai?.fb?.caption ? "text-blue-500" : "text-[var(--text-muted)]"}`} />
          )}
        </div>

        {/* Status */}
        <div className="flex items-center gap-2 flex-shrink-0">
          <StatusDot status={getStatusDotStatus(post.status)} size="md" />
          <span className="text-xs text-[var(--text-tertiary)] capitalize">{post.status}</span>
        </div>

        {/* Edit button */}
        <button
          className="p-2 rounded-md hover:bg-[var(--bg-tertiary)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] opacity-0 group-hover:opacity-100 transition-all"
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
        >
          <Edit2 className="w-4 h-4" />
        </button>
      </div>

      {/* Mobile card layout */}
      <div
        className={`
          md:hidden flex items-start gap-3 px-3 py-3 border-b border-[var(--border-secondary)]
          active:bg-[var(--table-row-hover)] cursor-pointer transition-colors
          ${isSelected ? "bg-[var(--table-row-selected)]" : ""}
        `}
        onClick={onClick}
      >
        {/* Checkbox */}
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(e) => {
            e.stopPropagation();
            onSelect(docId, e.target.checked);
          }}
          onClick={(e) => e.stopPropagation()}
          className="h-4 w-4 mt-1 rounded border-[var(--border-primary)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] cursor-pointer bg-[var(--input-bg)]"
        />

        {/* Thumbnail */}
        <div className="relative w-14 h-14 rounded-md overflow-hidden bg-[var(--bg-tertiary)] flex-shrink-0">
          {imageUrl ? (
            <Image
              src={imageUrl}
              alt=""
              fill
              className="object-cover"
              sizes="56px"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[var(--text-muted)]">
              <span className="text-[10px]">No img</span>
            </div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          {/* Date & Status row */}
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-sm font-medium text-[var(--text-primary)]">
              {post.date ? new Date(post.date + "T12:00:00").toLocaleDateString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
              }) : "Unscheduled"}
            </span>
            <div className="flex items-center gap-1.5">
              <StatusDot status={getStatusDotStatus(post.status)} size="sm" />
              <span className="text-xs text-[var(--text-tertiary)] capitalize">{post.status}</span>
            </div>
          </div>

          {/* Preview text */}
          <p className="text-sm text-[var(--text-secondary)] line-clamp-2">
            {previewText || <span className="text-[var(--text-muted)] italic">No content yet</span>}
          </p>

          {/* Bottom row: time, mode, platforms */}
          <div className="flex items-center gap-2 mt-1.5 text-xs text-[var(--text-tertiary)]">
            <span className="flex items-center gap-0.5">
              <Clock className="w-3 h-3" />
              {post.postingTimeIg || post.postingTimeFb || post.postingTime ? (
                formatTimeForDisplay(post.postingTimeIg || post.postingTimeFb || post.postingTime!)
              ) : (
                <span className="text-[var(--text-muted)]">--:--</span>
              )}
            </span>
            <span>•</span>
            <div className="flex items-center gap-1">
              <AlignLeft className={`w-3 h-3 ${post.starterText ? "text-amber-500" : "text-[var(--text-muted)]"}`} />
              {(!post.platform || post.platform === "instagram") && (
                <Instagram className={`w-3 h-3 ${post.ai?.ig?.caption ? "text-pink-500" : "text-[var(--text-muted)]"}`} />
              )}
              {(!post.platform || post.platform === "facebook") && (
                <Facebook className={`w-3 h-3 ${post.ai?.fb?.caption ? "text-blue-500" : "text-[var(--text-muted)]"}`} />
              )}
            </div>
            {post.generationMode && (
              <>
                <span>•</span>
                {post.generationMode === "image" && <ImageIcon className="w-3 h-3 text-blue-500" />}
                {post.generationMode === "hybrid" && <Layers className="w-3 h-3 text-purple-500" />}
                {post.generationMode === "text" && <FileText className="w-3 h-3 text-emerald-500" />}
              </>
            )}
          </div>
        </div>
      </div>
      {lightboxModal}
      </>
    );
  }

  // Calendar variant - image-dominant card
  return (
    <>
    <div
      className={`
        group relative rounded-lg overflow-hidden cursor-pointer transition-all
        border border-[var(--border-primary)] hover:border-[var(--border-primary-hover)]
        ${isSelected ? "ring-2 ring-[var(--accent-primary)]" : ""}
        ${draggable ? "cursor-grab active:cursor-grabbing" : ""}
        ${isDragging ? "opacity-50 scale-95" : ""}
      `}
      onClick={onClick}
      draggable={draggable}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      {/* Image container - 70% of card */}
      <div className="relative aspect-[4/3] bg-[var(--bg-tertiary)]">
        {imageUrl ? (
          <Image
            src={imageUrl}
            alt=""
            fill
            className="object-cover"
            sizes="(max-width: 768px) 100vw, 200px"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <span className="text-xs text-[var(--text-muted)]">No image</span>
          </div>
        )}

        {/* Status dot in corner */}
        <div className="absolute top-2 right-2">
          <StatusDot status={getStatusDotStatus(post.status)} size="lg" />
        </div>

        {/* Checkbox - appears on hover or when selected */}
        <div
          className={`
            absolute top-2 left-2 opacity-0 group-hover:opacity-100
            ${isSelected ? "opacity-100" : ""}
            transition-opacity
          `}
        >
          <input
            type="checkbox"
            checked={isSelected}
            onChange={(e) => {
              e.stopPropagation();
              onSelect(docId, e.target.checked);
            }}
            onClick={(e) => e.stopPropagation()}
            className="h-5 w-5 rounded border-2 border-white/80 bg-black/20 text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] cursor-pointer backdrop-blur-sm"
          />
        </div>

        {/* Action buttons - appear on hover */}
        <div className="absolute bottom-2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {imageUrl && (
            <button
              className="p-1.5 rounded-md bg-black/50 text-white hover:bg-black/70"
              onClick={(e) => {
                e.stopPropagation();
                setShowLightbox(true);
              }}
              title="Enlarge image"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          )}
          <button
            className="p-1.5 rounded-md bg-black/50 text-white hover:bg-black/70"
            onClick={(e) => {
              e.stopPropagation();
              onClick();
            }}
            title="Edit post"
          >
            <Edit2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Info bar */}
      <div className="px-2 py-1.5 bg-[var(--bg-secondary)]">
        <div className="flex items-center justify-between gap-2">
          {/* Time with tooltip */}
          <Tooltip content={post.postingTimeIg || post.postingTimeFb || post.postingTime ? "Posting time optimized for your industry" : "Time will be set when content is generated"}>
            <span className="text-xs text-[var(--text-secondary)] cursor-help flex items-center gap-0.5">
              <Clock className="w-3 h-3" />
              {post.postingTimeIg || post.postingTimeFb || post.postingTime ? (
                formatTimeForDisplay(post.postingTimeIg || post.postingTimeFb || post.postingTime!)
              ) : (
                <span className="text-[var(--text-muted)]">--:--</span>
              )}
            </span>
          </Tooltip>

          {/* Mode + Platform icons */}
          <div className="flex items-center gap-1.5">
            {/* AI Mode indicator */}
            {post.generationMode && (
              <Tooltip
                content={
                  post.generationMode === "image" ? "AI analyzes image" :
                  post.generationMode === "hybrid" ? "AI uses image + text" :
                  "AI uses guidance text"
                }
              >
                <span className="cursor-help">
                  {post.generationMode === "image" && <ImageIcon className="w-3 h-3 text-blue-500" />}
                  {post.generationMode === "hybrid" && <Layers className="w-3 h-3 text-purple-500" />}
                  {post.generationMode === "text" && <FileText className="w-3 h-3 text-emerald-500" />}
                </span>
              </Tooltip>
            )}
            <Tooltip content={post.starterText ? "Has starter text" : "No starter text"}>
              <AlignLeft className={`w-3 h-3 cursor-help ${post.starterText ? "text-amber-500" : "text-[var(--text-muted)]"}`} />
            </Tooltip>
            {(!post.platform || post.platform === "instagram") && (
              <Instagram className={`w-3 h-3 ${post.ai?.ig?.caption ? "text-pink-500" : "text-[var(--text-muted)]"}`} />
            )}
            {(!post.platform || post.platform === "facebook") && (
              <Facebook className={`w-3 h-3 ${post.ai?.fb?.caption ? "text-blue-500" : "text-[var(--text-muted)]"}`} />
            )}
          </div>
        </div>

        {/* Date if showing */}
        {showDate && post.date && (
          <div className="text-[10px] text-[var(--text-tertiary)] mt-0.5">
            {new Date(post.date + "T12:00:00").toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </div>
        )}
      </div>
    </div>
    {lightboxModal}
    </>
  );
}
