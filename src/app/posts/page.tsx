"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useAuth } from "@/context/AuthContext";
import { db, storage } from "@/lib/firebase";
import { collection, query, onSnapshot, orderBy, doc, setDoc, getDoc, updateDoc, serverTimestamp, writeBatch } from "firebase/firestore";
import { ref, getDownloadURL, uploadBytes } from "firebase/storage";
import Surface from "@/components/ui/Surface";
import ViewToggle, { ViewMode } from "@/components/ui/ViewToggle";
import BatchActionBar from "@/components/ui/BatchActionBar";
import Toast from "@/components/ui/Toast";
import ConfirmModal from "@/components/ui/ConfirmModal";
import BufferExportModal from "@/components/BufferExportModal";
import PostsCalendarView, { VaultPhotoDropData } from "@/components/posts/PostsCalendarView";
import PostsListView from "@/components/posts/PostsListView";
import PostDetailPanel from "@/components/posts/PostDetailPanel";
import PhotoVaultTray from "@/components/posts/PhotoVaultTray";
import StagingTray from "@/components/posts/StagingTray";
import VaultDropModal from "@/components/posts/VaultDropModal";
import { PostDay, getPostDocId } from "@/lib/types";
import { generatePlatformPostingTimes } from "@/lib/postingTime";
import { useHidePastUnsent } from "@/hooks/useHidePastUnsent";
import { useWorkspaceUiSettings } from "@/hooks/useWorkspaceUiSettings";
import { useGenerateAllPosts } from "@/hooks/useGenerateAllPosts";
import { usePhotoVault } from "@/hooks/usePhotoVault";
import { isPastInDenver } from "@/lib/utils";
import {
  createPostFromVaultDrop,
  replacePostImage,
  swapPostPhotos,
  checkDuplicatePhoto,
  getUsedPhotoIds,
  getPhotoScheduleMap,
  VaultPhotoInput,
} from "@/lib/vaultToCalendar";
import {
  unschedulePost,
  schedulePost,
  swapPostDates,
  createUnscheduledPost,
  findScheduledPhotoUsage,
  splitPostsByScheduleStatus,
} from "@/lib/stagingTray";
import { Plus, Play, Download, Trash2, Sparkles, Loader2, FileText, Calendar, Upload, ChevronDown, Instagram, Facebook } from "lucide-react";
import { optimizeImage } from "@/lib/imageOptimizer";
import PostsPdfPrintRoot from "@/components/PostsPdfPrintRoot";
import CalendarPdfPrintRoot from "@/components/CalendarPdfPrintRoot";
import { PostsPdfExportProgress } from "@/lib/postsPdfExport";
import { PdfExportProgress } from "@/lib/calendarPdfExport";
import { format, addDays } from "date-fns";
import { generateTextCsv, downloadTextCsv, getTextExportFilename } from "@/lib/textCsvUtils";
import ImportTextCsvModal from "@/components/ImportTextCsvModal";

export default function PostsPage() {
  const { user, workspaceId, workspaceLoading } = useAuth();

  // Data state
  const [posts, setPosts] = useState<PostDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [imageUrls, setImageUrls] = useState<Map<string, string>>(new Map());
  const [imageSizes, setImageSizes] = useState<Map<string, number>>(new Map());

  // View state
  const [viewMode, setViewMode] = useState<ViewMode>("calendar");
  const [currentMonth, setCurrentMonth] = useState(new Date());

  // Selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Panel state
  const [selectedPost, setSelectedPost] = useState<PostDay | null>(null);
  const [selectedPostImageUrl, setSelectedPostImageUrl] = useState<string | null>(null);
  const [selectedPostImageSize, setSelectedPostImageSize] = useState<number | null>(null);
  const [isPanelOpen, setIsPanelOpen] = useState(false);

  // Action state
  const [isAdding, setIsAdding] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showExportDropdown, setShowExportDropdown] = useState(false);
  const [showGenerateDropdown, setShowGenerateDropdown] = useState(false);
  const [showTextCsvImportModal, setShowTextCsvImportModal] = useState(false);

  // PDF Export state
  const [showPostsPdf, setShowPostsPdf] = useState(false);
  const [showCalendarPdf, setShowCalendarPdf] = useState(false);
  const [pdfIncludeImages, setPdfIncludeImages] = useState(true);
  const [pdfProgress, setPdfProgress] = useState<string | null>(null);

  // Toast state
  const [toast, setToast] = useState<{ type: "success" | "warn" | "error"; message: string } | null>(null);

  // Photo Vault state
  const [vaultTrayOpen, setVaultTrayOpen] = useState(true);
  const [vaultModalState, setVaultModalState] = useState<{
    isOpen: boolean;
    mode: "replace" | "swap-duplicate" | "swap-occupied";
    targetDate: string;
    targetPostDocId?: string; // Actual Firestore doc ID of the target post
    existingDate?: string;
    existingPostDocId?: string; // Actual Firestore doc ID of the existing post (for swaps)
    photoPreviewUrl?: string;
    pendingPhoto?: VaultPhotoDropData;
  }>({ isOpen: false, mode: "replace", targetDate: "" });

  // Staging Tray state
  const [stagingTrayOpen, setStagingTrayOpen] = useState(true);
  const [showClearTrayModal, setShowClearTrayModal] = useState(false);

  // Split posts into scheduled and unscheduled first (before other hooks that need it)
  const { scheduled: scheduledPosts, unscheduled: unscheduledPosts } = useMemo(
    () => splitPostsByScheduleStatus(posts),
    [posts]
  );

  // Use shared hooks - pass only scheduled posts to avoid issues with null dates
  const { filteredPosts, hidePastUnsent } = useHidePastUnsent(scheduledPosts);
  const { aiSettings } = useWorkspaceUiSettings();
  const { generateAll, isGenerating } = useGenerateAllPosts({
    workspaceId,
    emojiStyle: aiSettings.emojiStyle,
    avoidWords: aiSettings.avoidWords,
  });

  // Photo Vault for current month
  const monthId = format(currentMonth, "yyyy-MM");
  const {
    photos: vaultPhotos,
    loading: vaultLoading,
  } = usePhotoVault({ monthId });

  // Compute which photos are already used in posts
  const usedPhotoIds = useMemo(() => getUsedPhotoIds(posts), [posts]);
  const photoScheduleMap = useMemo(() => getPhotoScheduleMap(posts), [posts]);
  const vaultMonthLabel = format(currentMonth, "MMMM yyyy");

  // Filter unscheduled posts to current month (for staging tray)
  const trayPosts = useMemo(() => {
    return unscheduledPosts.filter(p => p.monthKey === monthId);
  }, [unscheduledPosts, monthId]);

  // Load posts
  useEffect(() => {
    if (!user || !workspaceId) return;

    const q = query(
      collection(db, "workspaces", workspaceId, "post_days"),
      orderBy("date", "asc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const postsData = snapshot.docs.map((docSnap) => ({
        docId: docSnap.id,
        ...docSnap.data(),
      })) as PostDay[];
      setPosts(postsData);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [user, workspaceId]);

  // Load image URLs and sizes
  useEffect(() => {
    if (!workspaceId) return;

    const assetsRef = collection(db, "workspaces", workspaceId, "assets");
    const unsubscribe = onSnapshot(assetsRef, async (snapshot) => {
      const urls = new Map<string, string>();
      const sizes = new Map<string, number>();
      const resolvePromises: Promise<void>[] = [];

      snapshot.docs.forEach((assetDoc) => {
        const data = assetDoc.data();
        const assetId = assetDoc.id;

        // Store size if available
        if (typeof data.size === "number") {
          sizes.set(assetId, data.size);
        }

        if (data.downloadUrl) {
          urls.set(assetId, data.downloadUrl);
        } else if (data.storagePath) {
          const promise = getDownloadURL(ref(storage, data.storagePath))
            .then((url) => { urls.set(assetId, url); })
            .catch((err) => console.warn(`Failed to resolve URL for ${assetId}:`, err));
          resolvePromises.push(promise);
        }
      });

      await Promise.all(resolvePromises);
      setImageUrls(urls);
      setImageSizes(sizes);
    });

    return () => unsubscribe();
  }, [workspaceId]);

  // Clear hidden posts from selection
  useEffect(() => {
    if (!hidePastUnsent) return;
    const visibleIds = new Set(filteredPosts.map((p) => getPostDocId(p)));
    setSelectedIds((prev) => {
      const filtered = new Set([...prev].filter((id) => visibleIds.has(id)));
      return filtered.size !== prev.size ? filtered : prev;
    });
  }, [hidePastUnsent, filteredPosts]);

  const showToast = useCallback((type: "success" | "warn" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  }, []);

  // Selection handlers
  const handleSelectPost = useCallback((docId: string, selected: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (selected) next.add(docId);
      else next.delete(docId);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(
    (selected: boolean) => {
      if (selected) {
        setSelectedIds(new Set(filteredPosts.map((p) => getPostDocId(p))));
      } else {
        setSelectedIds(new Set());
      }
    },
    [filteredPosts]
  );

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Post click handler - open panel
  const handlePostClick = useCallback(
    async (post: PostDay) => {
      setSelectedPost(post);

      // Fetch image URL and size if post has an image
      let imgUrl: string | null = null;
      let imgSize: number | null = null;
      if (post.imageAssetId) {
        imgUrl = imageUrls.get(post.imageAssetId) || null;
        imgSize = imageSizes.get(post.imageAssetId) || null;
        if ((!imgUrl || imgSize === null) && workspaceId) {
          try {
            const assetRef = doc(db, "workspaces", workspaceId, "assets", post.imageAssetId);
            const assetSnap = await getDoc(assetRef);
            if (assetSnap.exists()) {
              const asset = assetSnap.data();
              if (asset.downloadUrl) {
                imgUrl = asset.downloadUrl;
              } else if (asset.storagePath) {
                imgUrl = await getDownloadURL(ref(storage, asset.storagePath));
              }
              if (typeof asset.size === "number") {
                imgSize = asset.size;
              }
            }
          } catch (err) {
            console.error("Error fetching image URL:", err);
          }
        }
      }

      setSelectedPostImageUrl(imgUrl);
      setSelectedPostImageSize(imgSize);
      setIsPanelOpen(true);
    },
    [imageUrls, imageSizes, workspaceId]
  );

  const handleClosePanel = useCallback(() => {
    setIsPanelOpen(false);
    setSelectedPost(null);
    setSelectedPostImageUrl(null);
    setSelectedPostImageSize(null);
  }, []);

  // Past date blocked callback
  const handlePastDateBlocked = useCallback(() => {
    showToast("warn", "Past dates can't be scheduled. Pick today or a future date.");
  }, [showToast]);

  // Empty day click - create new post
  const handleEmptyDayClick = useCallback(
    async (dateStr: string) => {
      if (!workspaceId || isAdding) return;

      // Block creating posts on past dates
      if (isPastInDenver(dateStr)) {
        handlePastDateBlocked();
        return;
      }

      setIsAdding(true);

      try {
        const docRef = doc(db, "workspaces", workspaceId, "post_days", dateStr);
        const postingTimes = generatePlatformPostingTimes(dateStr, dateStr);

        await setDoc(docRef, {
          date: dateStr,
          starterText: "",
          postingTimeIg: postingTimes.ig,
          postingTimeFb: postingTimes.fb,
          postingTimeIgSource: "auto",
          postingTimeFbSource: "auto",
          status: "input",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        showToast("success", `Created post for ${dateStr}`);
      } catch (err) {
        console.error("Error creating post:", err);
        showToast("error", "Failed to create post");
      } finally {
        setIsAdding(false);
      }
    },
    [workspaceId, isAdding, showToast, handlePastDateBlocked]
  );

  // Image drop on calendar - create new post with image
  const handleImageDrop = useCallback(
    async (dateStr: string, file: File) => {
      if (!workspaceId || isAdding) return;

      // Block past dates
      if (isPastInDenver(dateStr)) {
        handlePastDateBlocked();
        return;
      }

      setIsAdding(true);

      try {
        // Compress image before uploading
        const originalSize = file.size;
        const optimized = await optimizeImage(file, file.name);

        // Upload compressed image to Storage
        const storagePath = `assets/${workspaceId}/${dateStr}/${optimized.fileName}`;
        const storageRef = ref(storage, storagePath);
        await uploadBytes(storageRef, optimized.blob);
        const downloadUrl = await getDownloadURL(storageRef);

        // Create asset document
        const assetId = crypto.randomUUID();
        await setDoc(doc(db, "workspaces", workspaceId, "assets", assetId), {
          id: assetId,
          storagePath,
          fileName: optimized.fileName,
          contentType: "image/webp",
          size: optimized.blob.size,
          downloadUrl,
          createdAt: serverTimestamp(),
          workspaceId,
        });

        // Create post with image
        const docRef = doc(db, "workspaces", workspaceId, "post_days", dateStr);
        const postingTimes = generatePlatformPostingTimes(dateStr, dateStr);

        await setDoc(docRef, {
          date: dateStr,
          starterText: "",
          imageAssetId: assetId,
          imageUrl: downloadUrl,
          generationMode: "image",
          postingTimeIg: postingTimes.ig,
          postingTimeFb: postingTimes.fb,
          postingTimeIgSource: "auto",
          postingTimeFbSource: "auto",
          status: "input",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const pctSaved = Math.round((1 - optimized.blob.size / originalSize) * 100);
        const sizeLabel = optimized.blob.size >= 1024 * 1024
          ? `${(optimized.blob.size / (1024 * 1024)).toFixed(1)}MB`
          : `${Math.round(optimized.blob.size / 1024)}KB`;
        showToast("success", `Created post for ${dateStr} — compressed ${pctSaved}% (${sizeLabel})`);
      } catch (err) {
        console.error("Error creating post with image:", err);
        showToast("error", "Failed to create post with image");
      } finally {
        setIsAdding(false);
      }
    },
    [workspaceId, isAdding, showToast, handlePastDateBlocked]
  );

  // Handle vault photo drop on calendar
  const handleVaultPhotoDrop = useCallback(
    async (targetDate: string, photoData: VaultPhotoDropData, hasExistingPost: boolean) => {
      if (!workspaceId) return;

      // Block past dates
      if (isPastInDenver(targetDate)) {
        handlePastDateBlocked();
        return;
      }

      // Check if the photo is already used elsewhere
      const duplicateInfo = checkDuplicatePhoto(posts, photoData.id, targetDate);
      const targetHasPost = hasExistingPost;

      // Reconstruct VaultPhotoInput for helpers
      const photo: VaultPhotoInput = {
        id: photoData.id,
        assetId: photoData.assetId,
        downloadUrl: photoData.downloadUrl,
        note: photoData.note,
        aiInference: photoData.aiInference,
      };

      // Case 1: Photo not used elsewhere, dropping on empty day -> create post directly
      if (!duplicateInfo && !targetHasPost) {
        const result = await createPostFromVaultDrop(workspaceId, targetDate, photo);
        if (result.ok) {
          showToast("success", `Created post for ${targetDate}`);
        } else {
          showToast("error", result.error || "Failed to create post");
        }
        return;
      }

      // Case 2: Photo not used elsewhere, dropping on occupied day -> show replace modal
      if (!duplicateInfo && targetHasPost) {
        // Find the actual post at this date to get its docId
        const targetPost = posts.find(p => p.date === targetDate);
        setVaultModalState({
          isOpen: true,
          mode: "replace",
          targetDate,
          targetPostDocId: targetPost?.docId || targetDate,
          photoPreviewUrl: photoData.downloadUrl,
          pendingPhoto: photoData,
        });
        return;
      }

      // Case 3: Photo already used elsewhere, dropping on empty day -> show swap-duplicate modal
      if (duplicateInfo && !targetHasPost) {
        // Find the existing post that uses this photo
        const existingPost = posts.find(p => p.date === duplicateInfo.existingPostDate);
        setVaultModalState({
          isOpen: true,
          mode: "swap-duplicate",
          targetDate,
          existingDate: duplicateInfo.existingPostDate,
          existingPostDocId: existingPost?.docId || duplicateInfo.existingPostDate,
          photoPreviewUrl: photoData.downloadUrl,
          pendingPhoto: photoData,
        });
        return;
      }

      // Case 4: Photo already used elsewhere, dropping on occupied day -> show swap-occupied modal
      if (duplicateInfo && targetHasPost) {
        // Find both posts
        const targetPost = posts.find(p => p.date === targetDate);
        const existingPost = posts.find(p => p.date === duplicateInfo.existingPostDate);
        setVaultModalState({
          isOpen: true,
          mode: "swap-occupied",
          targetDate,
          targetPostDocId: targetPost?.docId || targetDate,
          existingDate: duplicateInfo.existingPostDate,
          existingPostDocId: existingPost?.docId || duplicateInfo.existingPostDate,
          photoPreviewUrl: photoData.downloadUrl,
          pendingPhoto: photoData,
        });
        return;
      }
    },
    [workspaceId, posts, showToast, handlePastDateBlocked]
  );

  // Handle vault drop modal confirmation
  const handleVaultDropConfirm = useCallback(
    async (replaceStarterText: boolean) => {
      if (!workspaceId || !vaultModalState.pendingPhoto) return;

      const { mode, targetDate, targetPostDocId, existingDate, existingPostDocId, pendingPhoto } = vaultModalState;

      // Reconstruct VaultPhotoInput
      const photo: VaultPhotoInput = {
        id: pendingPhoto.id,
        assetId: pendingPhoto.assetId,
        downloadUrl: pendingPhoto.downloadUrl,
        note: pendingPhoto.note,
        aiInference: pendingPhoto.aiInference,
      };

      let result;

      if (mode === "replace" && targetPostDocId) {
        result = await replacePostImage(workspaceId, targetPostDocId, photo, replaceStarterText);
        if (result.ok) {
          showToast("success", `Replaced image on ${targetDate}`);
        }
      } else if (mode === "swap-duplicate" && existingPostDocId) {
        // Photo already used on existingDate, target day is empty.
        // Create a new post at targetDate with the photo, then clear photo from existing post.
        result = await createPostFromVaultDrop(workspaceId, targetDate, photo);
        if (result.ok) {
          // Clear the photo from the existing post so it's no longer a duplicate
          const existingRef = doc(db, "workspaces", workspaceId, "post_days", existingPostDocId);
          await updateDoc(existingRef, {
            photoVaultItemId: null,
            imageAssetId: null,
            imageUrl: null,
            updatedAt: serverTimestamp(),
          });
          showToast("success", `Moved photo from ${existingDate} to ${targetDate}`);
        }
      } else if (mode === "swap-occupied" && existingPostDocId && targetPostDocId) {
        result = await swapPostPhotos(workspaceId, existingPostDocId, targetPostDocId, false);
        if (result.ok) {
          showToast("success", `Swapped images between ${existingDate} and ${targetDate}`);
        }
      }

      if (result && !result.ok) {
        showToast("error", result.error || "Operation failed");
      }

      // Close modal
      setVaultModalState({ isOpen: false, mode: "replace", targetDate: "" });
    },
    [workspaceId, vaultModalState, showToast]
  );

  const handleVaultModalClose = useCallback(() => {
    setVaultModalState({ isOpen: false, mode: "replace", targetDate: "" });
  }, []);

  // ============================================
  // Staging Tray Handlers
  // ============================================

  // Handle dropping a tray item onto a calendar day
  const handleTrayItemDrop = useCallback(
    async (targetDate: string, trayItemDocId: string, existingPostDocId: string | null) => {
      if (!workspaceId) return;

      // Check if the tray item's photo is already scheduled elsewhere
      const trayPost = trayPosts.find(p => p.docId === trayItemDocId);
      if (trayPost?.photoVaultItemId) {
        const scheduledUsage = findScheduledPhotoUsage(scheduledPosts, trayPost.photoVaultItemId, trayItemDocId);
        if (scheduledUsage) {
          // Photo is already scheduled on another date - prompt for swap
          showToast("warn", `This photo is already scheduled on ${scheduledUsage.date}. Swapping...`);
          // Swap the tray item with the existing scheduled post
          const result = await swapPostDates(workspaceId, trayItemDocId, scheduledUsage.docId, monthId);
          if (result.ok) {
            showToast("success", `Swapped with post on ${scheduledUsage.date}`);
          } else {
            showToast("error", result.error || "Failed to swap");
          }
          return;
        }
      }

      if (existingPostDocId) {
        // Target day has a post - swap
        const result = await swapPostDates(workspaceId, trayItemDocId, existingPostDocId, monthId);
        if (result.ok) {
          showToast("success", `Swapped - existing post moved to tray`);
        } else {
          showToast("error", result.error || "Failed to swap");
        }
      } else {
        // Target day is empty - schedule
        const result = await schedulePost(workspaceId, trayItemDocId, targetDate);
        if (result.ok) {
          showToast("success", `Scheduled for ${targetDate}`);
        } else {
          showToast("error", result.error || "Failed to schedule");
        }
      }
    },
    [workspaceId, trayPosts, scheduledPosts, monthId, showToast]
  );

  // Handle dropping a calendar post into the staging tray
  const handlePostDropToTray = useCallback(
    async (postDocId: string) => {
      if (!workspaceId) return;

      const result = await unschedulePost(workspaceId, postDocId, monthId);
      if (result.ok) {
        showToast("success", "Moved to staging tray");
      } else {
        showToast("error", result.error || "Failed to unschedule");
      }
    },
    [workspaceId, monthId, showToast]
  );

  // Handle dropping a vault photo into the staging tray
  const handleVaultPhotoToTray = useCallback(
    async (photoData: VaultPhotoDropData) => {
      if (!workspaceId) return;

      const photo: VaultPhotoInput = {
        id: photoData.id,
        assetId: photoData.assetId,
        downloadUrl: photoData.downloadUrl,
        note: photoData.note,
        aiInference: photoData.aiInference,
      };

      const result = await createUnscheduledPost(workspaceId, monthId, photo);
      if (result.ok) {
        showToast("success", "Added to staging tray");
      } else {
        showToast("error", result.error || "Failed to create post");
      }
    },
    [workspaceId, monthId, showToast]
  );

  // Handle clearing all posts in the tray
  const handleClearTray = useCallback(async () => {
    if (!workspaceId || trayPosts.length === 0) return;

    setShowClearTrayModal(true);
  }, [workspaceId, trayPosts.length]);

  const confirmClearTray = useCallback(async () => {
    if (!workspaceId) return;

    try {
      const batch = writeBatch(db);
      for (const post of trayPosts) {
        if (post.docId) {
          batch.delete(doc(db, "workspaces", workspaceId, "post_days", post.docId));
        }
      }
      await batch.commit();
      showToast("success", `Cleared ${trayPosts.length} post${trayPosts.length !== 1 ? "s" : ""} from tray`);
    } catch (err) {
      console.error("Error clearing tray:", err);
      showToast("error", "Failed to clear tray");
    } finally {
      setShowClearTrayModal(false);
    }
  }, [workspaceId, trayPosts, showToast]);

  // Add new post (for button)
  const handleAddPost = useCallback(async () => {
    if (!workspaceId || isAdding) return;

    setIsAdding(true);

    // Find next available date
    let nextDate = new Date();
    let dateStr = format(nextDate, "yyyy-MM-dd");
    const existingDates = new Set(posts.map((p) => p.date));

    while (existingDates.has(dateStr)) {
      nextDate = addDays(nextDate, 1);
      dateStr = format(nextDate, "yyyy-MM-dd");
    }

    try {
      const docRef = doc(db, "workspaces", workspaceId, "post_days", dateStr);
      const postingTimes = generatePlatformPostingTimes(dateStr, dateStr);

      await setDoc(docRef, {
        date: dateStr,
        starterText: "",
        postingTimeIg: postingTimes.ig,
        postingTimeFb: postingTimes.fb,
        postingTimeIgSource: "auto",
        postingTimeFbSource: "auto",
        status: "input",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      showToast("success", `Added post for ${dateStr}`);
    } catch (err) {
      console.error("Error adding post:", err);
      showToast("error", "Failed to add post");
    } finally {
      setIsAdding(false);
    }
  }, [workspaceId, isAdding, posts, showToast]);

  // Batch generate - uses shared hook
  const handleGenerateBatch = useCallback(async (platform: "ig" | "fb" | "both" = "both") => {
    if (!workspaceId || isGenerating) return;

    setShowGenerateDropdown(false);

    const targets =
      selectedIds.size > 0
        ? filteredPosts.filter((p) => selectedIds.has(getPostDocId(p)))
        : filteredPosts;

    if (targets.length === 0) return;

    const platformLabel = platform === "both" ? "IG & FB" : platform.toUpperCase();
    const result = await generateAll(targets, platform);

    if (result.generated === 0 && result.skipped > 0) {
      showToast("warn", `Skipped ${result.skipped} posts (past or missing data)`);
    } else if (result.failed > 0) {
      showToast("warn", `Generated ${result.generated} ${platformLabel}, failed ${result.failed}`);
    } else {
      showToast("success", `Generated ${result.generated} ${platformLabel} post${result.generated !== 1 ? "s" : ""}`);
    }
  }, [workspaceId, isGenerating, selectedIds, filteredPosts, generateAll, showToast]);

  // Batch delete
  const handleBatchDelete = useCallback(async () => {
    if (!workspaceId || selectedIds.size === 0) return;

    setIsDeleting(true);

    try {
      const batch = writeBatch(db);
      for (const docId of selectedIds) {
        batch.delete(doc(db, "workspaces", workspaceId, "post_days", docId));
      }
      await batch.commit();

      const count = selectedIds.size;
      setSelectedIds(new Set());
      showToast("success", `Deleted ${count} post${count !== 1 ? "s" : ""}`);
    } catch (err) {
      console.error("Batch delete error:", err);
      showToast("error", "Failed to delete posts");
    } finally {
      setIsDeleting(false);
      setShowDeleteModal(false);
    }
  }, [workspaceId, selectedIds, showToast]);

  // Export complete handler
  const handleExportComplete = useCallback(
    (summary: { exported: number; skipped: number }) => {
      if (summary.skipped > 0) {
        showToast("warn", `Exported ${summary.exported}, skipped ${summary.skipped}`);
      } else {
        showToast("success", `Exported ${summary.exported} post${summary.exported !== 1 ? "s" : ""}`);
      }
    },
    [showToast]
  );

  // Get posts for export
  const getPostsForExport = useCallback(() => {
    if (selectedIds.size > 0) {
      return filteredPosts.filter((p) => selectedIds.has(getPostDocId(p)));
    }
    return filteredPosts;
  }, [selectedIds, filteredPosts]);

  // PDF Export handlers
  const handlePostsPdfProgress = useCallback((progress: PostsPdfExportProgress) => {
    if (progress.phase === "preparing") {
      setPdfProgress("Preparing posts...");
    } else if (progress.phase === "rendering") {
      setPdfProgress(`Rendering page ${progress.current} of ${progress.total}...`);
    } else if (progress.phase === "finalizing") {
      setPdfProgress("Finalizing PDF...");
    }
  }, []);

  const handleCalendarPdfProgress = useCallback((progress: PdfExportProgress) => {
    if (progress.phase === "preparing") {
      setPdfProgress("Preparing calendar...");
    } else if (progress.phase === "rendering") {
      setPdfProgress(`Rendering month ${progress.current} of ${progress.total}...`);
    } else if (progress.phase === "finalizing") {
      setPdfProgress("Finalizing PDF...");
    }
  }, []);

  const handlePdfComplete = useCallback((warning?: string) => {
    setShowPostsPdf(false);
    setShowCalendarPdf(false);
    setPdfProgress(null);
    if (warning) {
      showToast("warn", `PDF exported. ${warning}`);
    } else {
      showToast("success", "PDF exported successfully");
    }
  }, [showToast]);

  const handlePdfError = useCallback((error: string) => {
    setShowPostsPdf(false);
    setShowCalendarPdf(false);
    setPdfProgress(null);
    showToast("error", `PDF export failed: ${error}`);
  }, [showToast]);

  const startPostsPdfExport = useCallback((includeImages: boolean) => {
    setPdfIncludeImages(includeImages);
    setShowPostsPdf(true);
    setShowExportDropdown(false);
  }, []);

  const startCalendarPdfExport = useCallback(() => {
    setPdfIncludeImages(true);
    setShowCalendarPdf(true);
    setShowExportDropdown(false);
  }, []);

  // Export editable CSV with post text (date, platform, postText)
  const exportEditableCsv = useCallback(() => {
    const postsToExport = getPostsForExport();
    if (postsToExport.length === 0) return;

    const csv = generateTextCsv(postsToExport);
    downloadTextCsv(csv, getTextExportFilename());

    setShowExportDropdown(false);
    showToast("success", `Exported ${postsToExport.length} posts to CSV`);
  }, [getPostsForExport, showToast]);

  // Handle text CSV import completion
  const handleTextCsvImportComplete = useCallback(
    (summary: { updated: number; created: number }) => {
      const parts: string[] = [];
      if (summary.updated > 0) parts.push(`${summary.updated} updated`);
      if (summary.created > 0) parts.push(`${summary.created} created`);
      showToast("success", `Imported: ${parts.join(", ")}`);
    },
    [showToast]
  );

  // Batch action bar actions
  const batchActions = [
    {
      label: "Generate",
      icon: <Sparkles className="w-4 h-4" />,
      onClick: handleGenerateBatch,
      disabled: isGenerating,
    },
    {
      label: "Export",
      icon: <Download className="w-4 h-4" />,
      onClick: () => setShowExportModal(true),
    },
    {
      label: "Delete",
      icon: <Trash2 className="w-4 h-4" />,
      onClick: () => setShowDeleteModal(true),
      variant: "danger" as const,
    },
  ];

  // Loading state
  if (workspaceLoading || !workspaceId) {
    return (
      <div className="p-4 md:p-8 max-w-[1400px] mx-auto">
        <Surface bordered padding="lg">
          <div className="py-16 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-2 border-[var(--border-primary)] border-t-[var(--accent-primary)] mx-auto mb-4" />
            <p className="text-sm text-[var(--text-secondary)]">Loading workspace...</p>
          </div>
        </Surface>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8 pb-16 md:pb-20 max-w-[1400px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-xl font-medium text-[var(--text-primary)]">Posts</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Manage your social media content
          </p>
        </div>

        {/* Action buttons - responsive grid */}
        <div className="flex flex-wrap items-center gap-2">
          <ViewToggle value={viewMode} onChange={setViewMode} />

          <button
            onClick={handleAddPost}
            disabled={isAdding}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-sm font-medium text-white bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] rounded-lg transition-colors disabled:opacity-50"
          >
            {isAdding ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            <span className="hidden sm:inline">Add Post</span>
            <span className="sm:hidden">Add</span>
          </button>

          {/* Generate/Regenerate Dropdown */}
          <div className="relative">
            {(() => {
              // Determine if targets have existing content
              const targets = selectedIds.size > 0
                ? filteredPosts.filter((p) => selectedIds.has(getPostDocId(p)))
                : filteredPosts;
              const hasExistingContent = targets.some(p => p.ai?.ig?.caption || p.ai?.fb?.caption);
              const buttonLabel = hasExistingContent ? "Regenerate" : "Generate";
              const selectionLabel = selectedIds.size > 0 ? "Selected" : "All";

              return (
                <>
                  <button
                    onClick={() => setShowGenerateDropdown(!showGenerateDropdown)}
                    disabled={isGenerating || filteredPosts.length === 0}
                    className="inline-flex items-center gap-1.5 px-2.5 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors disabled:opacity-50"
                  >
                    {isGenerating ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    <span className="hidden sm:inline">{buttonLabel} {selectionLabel}</span>
                    <span className="sm:hidden">{buttonLabel}</span>
                    <ChevronDown className="w-3 h-3" />
                  </button>

                  {showGenerateDropdown && (
                    <>
                      <div
                        className="fixed inset-0 z-40"
                        onClick={() => setShowGenerateDropdown(false)}
                      />
                      <div className="absolute right-0 mt-2 w-52 bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg shadow-lg z-50 py-1">
                        <div className="px-3 py-1.5 text-xs font-medium text-[var(--text-tertiary)] uppercase tracking-wide">
                          {buttonLabel}
                        </div>
                        <button
                          onClick={() => handleGenerateBatch("both")}
                          className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                        >
                          <div className="flex items-center gap-1">
                            <Instagram className="w-4 h-4 text-pink-500" />
                            <Facebook className="w-4 h-4 text-blue-500" />
                          </div>
                          Both Platforms
                        </button>
                        <button
                          onClick={() => handleGenerateBatch("ig")}
                          className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                        >
                          <Instagram className="w-4 h-4 text-pink-500" />
                          Instagram Only
                        </button>
                        <button
                          onClick={() => handleGenerateBatch("fb")}
                          className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                        >
                          <Facebook className="w-4 h-4 text-blue-500" />
                          Facebook Only
                        </button>
                      </div>
                    </>
                  )}
                </>
              );
            })()}
          </div>

          {/* Download Dropdown */}
          <div className="relative">
            <button
              onClick={() => setShowExportDropdown(!showExportDropdown)}
              disabled={filteredPosts.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 text-sm font-medium text-[var(--text-primary)] bg-[var(--bg-secondary)] border border-[var(--border-primary)] hover:bg-[var(--bg-tertiary)] rounded-lg transition-colors disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Download</span>
              <ChevronDown className="w-3 h-3" />
            </button>

            {showExportDropdown && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setShowExportDropdown(false)}
                />
                <div className="absolute right-0 sm:right-0 mt-2 w-56 bg-[var(--bg-secondary)] border border-[var(--border-primary)] rounded-lg shadow-lg z-50 py-1">
                  <button
                    onClick={exportEditableCsv}
                    className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                  >
                    <FileText className="w-4 h-4 text-[var(--text-tertiary)]" />
                    Spreadsheet (.csv)
                  </button>
                  <div className="border-t border-[var(--border-secondary)] my-1" />
                  <button
                    onClick={() => startPostsPdfExport(true)}
                    className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                  >
                    <FileText className="w-4 h-4 text-[var(--text-tertiary)]" />
                    Posts PDF (with images)
                  </button>
                  <button
                    onClick={() => startPostsPdfExport(false)}
                    className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                  >
                    <FileText className="w-4 h-4 text-[var(--text-tertiary)]" />
                    Posts PDF (text only)
                  </button>
                  <div className="border-t border-[var(--border-secondary)] my-1" />
                  <button
                    onClick={startCalendarPdfExport}
                    className="w-full px-4 py-2.5 text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] flex items-center gap-3"
                  >
                    <Calendar className="w-4 h-4 text-[var(--text-tertiary)]" />
                    Calendar PDF
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Export for Buffer - separate button */}
          <button
            onClick={() => setShowExportModal(true)}
            disabled={filteredPosts.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-sm font-medium text-white bg-emerald-500 hover:bg-emerald-600 rounded-lg transition-colors disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Export for Buffer</span>
            <span className="sm:hidden">Buffer</span>
          </button>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <Surface bordered padding="lg">
          <div className="py-16 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-2 border-[var(--border-primary)] border-t-[var(--accent-primary)] mx-auto mb-4" />
            <p className="text-sm text-[var(--text-secondary)]">Loading posts...</p>
          </div>
        </Surface>
      ) : viewMode === "calendar" ? (
        <div className="flex">
          {/* Photo Vault Tray (LEFT) */}
          <PhotoVaultTray
            photos={vaultPhotos}
            loading={vaultLoading}
            usedPhotoIds={usedPhotoIds}
            photoScheduleMap={photoScheduleMap}
            isOpen={vaultTrayOpen}
            onToggle={() => setVaultTrayOpen(!vaultTrayOpen)}
            monthLabel={vaultMonthLabel}
          />

          {/* Calendar (CENTER) */}
          <div className="flex-1 min-w-0">
            <PostsCalendarView
              posts={filteredPosts}
              workspaceId={workspaceId}
              currentMonth={currentMonth}
              onMonthChange={setCurrentMonth}
              selectedIds={selectedIds}
              onSelectPost={handleSelectPost}
              onPostClick={handlePostClick}
              onEmptyDayClick={handleEmptyDayClick}
              onPastDateBlocked={handlePastDateBlocked}
              onImageDrop={handleImageDrop}
              onVaultPhotoDrop={handleVaultPhotoDrop}
              onTrayItemDrop={handleTrayItemDrop}
            />
          </div>

          {/* Staging Tray (RIGHT) */}
          <StagingTray
            posts={trayPosts}
            loading={loading}
            isOpen={stagingTrayOpen}
            onToggle={() => setStagingTrayOpen(!stagingTrayOpen)}
            monthLabel={vaultMonthLabel}
            workspaceId={workspaceId}
            onSchedulePost={async (docId, date) => {
              const result = await schedulePost(workspaceId, docId, date);
              if (result.ok) {
                showToast("success", `Scheduled for ${date}`);
              } else {
                showToast("error", result.error || "Failed to schedule");
              }
            }}
            onPostDrop={handlePostDropToTray}
            onVaultPhotoDrop={handleVaultPhotoToTray}
            onClearTray={handleClearTray}
            onPostClick={handlePostClick}
          />
        </div>
      ) : (
        <PostsListView
          posts={filteredPosts}
          workspaceId={workspaceId}
          selectedIds={selectedIds}
          onSelectPost={handleSelectPost}
          onSelectAll={handleSelectAll}
          onPostClick={handlePostClick}
        />
      )}

      {/* Batch Action Bar */}
      <BatchActionBar
        selectedCount={selectedIds.size}
        onClear={handleClearSelection}
        actions={batchActions}
      />

      {/* Post Detail Panel */}
      <PostDetailPanel
        post={selectedPost}
        workspaceId={workspaceId}
        imageUrl={selectedPostImageUrl}
        imageSize={selectedPostImageSize}
        isOpen={isPanelOpen}
        onClose={handleClosePanel}
      />

      {/* Export Modal */}
      <BufferExportModal
        open={showExportModal}
        posts={selectedIds.size > 0 ? getPostsForExport() : posts}
        imageUrls={imageUrls}
        imageUrlsLoading={false}
        onClose={() => setShowExportModal(false)}
        onExportComplete={handleExportComplete}
      />

      {/* Text CSV Import Modal */}
      <ImportTextCsvModal
        open={showTextCsvImportModal}
        posts={posts}
        workspaceId={workspaceId}
        onClose={() => setShowTextCsvImportModal(false)}
        onImportComplete={handleTextCsvImportComplete}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        open={showDeleteModal}
        title="Delete Selected Posts?"
        description={`Are you sure you want to delete ${selectedIds.size} post${selectedIds.size !== 1 ? "s" : ""}? This cannot be undone.`}
        confirmText={isDeleting ? "Deleting..." : "Delete"}
        cancelText="Cancel"
        onConfirm={handleBatchDelete}
        onCancel={() => setShowDeleteModal(false)}
        confirmVariant="danger"
      />

      {/* Vault Drop Modal */}
      <VaultDropModal
        isOpen={vaultModalState.isOpen}
        onClose={handleVaultModalClose}
        mode={vaultModalState.mode}
        targetDate={vaultModalState.targetDate}
        existingDate={vaultModalState.existingDate}
        photoPreviewUrl={vaultModalState.photoPreviewUrl}
        onConfirm={handleVaultDropConfirm}
      />

      {/* Clear Tray Confirmation Modal */}
      <ConfirmModal
        open={showClearTrayModal}
        title="Clear Staging Tray?"
        description={`Are you sure you want to delete ${trayPosts.length} unscheduled post${trayPosts.length !== 1 ? "s" : ""} from the tray? This cannot be undone.`}
        confirmText="Clear Tray"
        cancelText="Cancel"
        onConfirm={confirmClearTray}
        onCancel={() => setShowClearTrayModal(false)}
        confirmVariant="danger"
      />

      {/* CSV Import Section */}
      <div className="mt-6 space-y-4">
        {/* Text CSV Import - for bulk editing post text */}
        <Surface bordered padding="md">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium text-[var(--text-primary)] flex items-center gap-2">
                <FileText className="w-4 h-4 text-purple-500" />
                Bulk Edit Post Text
              </h3>
              <p className="text-xs text-[var(--text-tertiary)] mt-1">
                Download CSV, edit in spreadsheet, re-upload to update captions and hashtags
              </p>
            </div>
            <button
              onClick={() => setShowTextCsvImportModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors"
            >
              <Upload className="w-4 h-4" />
              Upload Text CSV
            </button>
          </div>
        </Surface>

      </div>

      {/* PDF Export Components (rendered offscreen) */}
      {showPostsPdf && workspaceId && (
        <PostsPdfPrintRoot
          posts={getPostsForExport()}
          workspaceId={workspaceId}
          includeImages={pdfIncludeImages}
          onComplete={handlePdfComplete}
          onError={handlePdfError}
          onProgress={handlePostsPdfProgress}
        />
      )}

      {showCalendarPdf && workspaceId && (
        <CalendarPdfPrintRoot
          posts={getPostsForExport()}
          workspaceId={workspaceId}
          includeImages={pdfIncludeImages}
          onComplete={handlePdfComplete}
          onError={handlePdfError}
          onProgress={handleCalendarPdfProgress}
        />
      )}

      {/* PDF Progress Overlay */}
      {pdfProgress && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-[var(--bg-secondary)] rounded-xl shadow-lg p-6 max-w-sm w-full mx-4">
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-primary)]" />
              <p className="text-sm text-[var(--text-primary)]">{pdfProgress}</p>
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />
      )}
    </div>
  );
}
