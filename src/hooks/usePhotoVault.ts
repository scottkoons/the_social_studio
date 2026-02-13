"use client";

import { useState, useEffect, useCallback } from "react";
import {
    collection,
    doc,
    onSnapshot,
    setDoc,
    updateDoc,
    deleteDoc,
    serverTimestamp,
    query,
    orderBy,
} from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL, deleteObject } from "firebase/storage";
import { httpsCallable } from "firebase/functions";
import { db, storage, functions } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { PhotoVaultItem } from "@/lib/types";
import { optimizeImage } from "@/lib/imageOptimizer";

interface UsePhotoVaultOptions {
    monthId: string; // "YYYY-MM"
}

interface SmartMatchingResult {
    success: boolean;
    topicsExtracted?: number;
    photosMatched?: number;
    needsClarification?: number;
    error?: string;
}

interface UsePhotoVaultReturn {
    photos: PhotoVaultItem[];
    loading: boolean;
    error: string | null;
    uploadPhoto: (file: File) => Promise<void>;
    updateNote: (photoId: string, note: string) => Promise<void>;
    deletePhoto: (photoId: string) => Promise<void>;
    reorderPhotos: (photoIds: string[]) => Promise<void>;
    analyzePhoto: (photoId: string) => Promise<void>;
    analyzeAllPhotos: () => Promise<void>;
    runSmartMatching: (options?: { extractTopics?: boolean; matchPhotos?: boolean; forceReprocess?: boolean }) => Promise<SmartMatchingResult | null>;
    updatePhotoTopicOverride: (photoId: string, topicId: string, topicTitle: string) => Promise<void>;
    updatePhotoOcrOverride: (photoId: string, overrideText: string) => Promise<void>;
    clearPhotoOcrOverride: (photoId: string) => Promise<void>;
    isUploading: boolean;
    uploadProgress: UploadProgress | null;
    isAnalyzing: boolean;
    analyzingPhotoId: string | null;
    isMatching: boolean;
    lastMatchingResult: SmartMatchingResult | null;
}

interface UploadProgress {
    phase: "compressing" | "uploading" | "analyzing";
    originalSize: number;
    compressedSize?: number;
}

interface AnalyzePhotoResponse {
    success: boolean;
    visionSummary?: string;
    visionTags?: string[];
    ocrTextClean?: string;
    ocrHasText?: boolean;
    error?: string;
}

export function usePhotoVault({ monthId }: UsePhotoVaultOptions): UsePhotoVaultReturn {
    const { workspaceId, user } = useAuth();
    const [photos, setPhotos] = useState<PhotoVaultItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [isUploading, setIsUploading] = useState(false);
    const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [analyzingPhotoId, setAnalyzingPhotoId] = useState<string | null>(null);
    const [isMatching, setIsMatching] = useState(false);
    const [lastMatchingResult, setLastMatchingResult] = useState<SmartMatchingResult | null>(null);

    // Subscribe to photo vault collection
    useEffect(() => {
        if (!workspaceId || !monthId) {
            setLoading(false);
            setPhotos([]);
            return;
        }

        setLoading(true);
        setError(null);

        const photosRef = collection(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "photo_vault"
        );

        const q = query(photosRef, orderBy("order", "asc"));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const loadedPhotos: PhotoVaultItem[] = snapshot.docs.map((doc) => {
                    const data = doc.data();
                    return {
                        id: doc.id,
                        assetId: data.assetId || "",
                        storagePath: data.storagePath || "",
                        downloadUrl: data.downloadUrl || "",
                        note: data.note || "",
                        order: data.order ?? 0,
                        size: data.size,
                        aiInference: data.aiInference,
                        createdAt: data.createdAt,
                        updatedAt: data.updatedAt,
                    } as PhotoVaultItem;
                });
                setPhotos(loadedPhotos);
                setLoading(false);
            },
            (err) => {
                console.error("Error loading photo vault:", err);
                setError(err.message);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [workspaceId, monthId]);

    // Upload a new photo
    const uploadPhoto = useCallback(async (file: File) => {
        if (!workspaceId || !user || !monthId) return;

        setIsUploading(true);
        setUploadProgress({ phase: "compressing", originalSize: file.size });

        try {
            // Optimize image
            const optimized = await optimizeImage(file, file.name);
            setUploadProgress({
                phase: "uploading",
                originalSize: file.size,
                compressedSize: optimized.blob.size,
            });

            // Generate IDs
            const photoId = crypto.randomUUID();
            const assetId = crypto.randomUUID();

            // Storage path for planning photos
            const storagePath = `planning/${workspaceId}/${monthId}/${photoId}.webp`;
            const storageRef = ref(storage, storagePath);

            // Upload to storage
            await uploadBytes(storageRef, optimized.blob);
            const downloadUrl = await getDownloadURL(storageRef);

            // Create asset document
            await setDoc(doc(db, "workspaces", workspaceId, "assets", assetId), {
                id: assetId,
                storagePath,
                fileName: optimized.fileName,
                contentType: "image/webp",
                size: optimized.blob.size,
                width: optimized.width,
                height: optimized.height,
                createdAt: serverTimestamp(),
                workspaceId,
            });

            // Create photo vault item
            const currentOrder = photos.length;
            await setDoc(
                doc(db, "workspaces", workspaceId, "monthly_plans", monthId, "photo_vault", photoId),
                {
                    id: photoId,
                    assetId,
                    storagePath,
                    downloadUrl,
                    note: "",
                    order: currentOrder,
                    size: optimized.blob.size,
                    aiInference: {
                        analysisStatus: "pending",
                    },
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                }
            );

            // Trigger vision analysis in the background
            setUploadProgress({
                phase: "analyzing",
                originalSize: file.size,
                compressedSize: optimized.blob.size,
            });

            try {
                const analyzePhotoVaultImage = httpsCallable<
                    { workspaceId: string; monthId: string; photoId: string },
                    AnalyzePhotoResponse
                >(functions, "analyzePhotoVaultImage");

                await analyzePhotoVaultImage({
                    workspaceId,
                    monthId,
                    photoId,
                });
            } catch (analyzeErr) {
                // Don't throw - analysis can fail without breaking the upload
                console.warn("Photo analysis failed (will retry on demand):", analyzeErr);
            }
        } catch (err) {
            console.error("Error uploading photo:", err);
            throw err;
        } finally {
            setIsUploading(false);
            setUploadProgress(null);
        }
    }, [workspaceId, user, monthId, photos.length]);

    // Update a photo's note
    const updateNote = useCallback(async (photoId: string, note: string) => {
        if (!workspaceId || !monthId) return;

        const photoRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "photo_vault",
            photoId
        );

        await updateDoc(photoRef, {
            note,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId]);

    // Delete a photo
    const deletePhoto = useCallback(async (photoId: string) => {
        if (!workspaceId || !monthId) return;

        const photo = photos.find((p) => p.id === photoId);
        if (!photo) return;

        try {
            // Delete from storage
            if (photo.storagePath) {
                try {
                    const storageRef = ref(storage, photo.storagePath);
                    await deleteObject(storageRef);
                } catch (storageErr) {
                    console.warn("Failed to delete from storage:", storageErr);
                }
            }

            // Delete photo vault document
            await deleteDoc(
                doc(db, "workspaces", workspaceId, "monthly_plans", monthId, "photo_vault", photoId)
            );

            // Delete asset document if exists
            if (photo.assetId) {
                try {
                    await deleteDoc(doc(db, "workspaces", workspaceId, "assets", photo.assetId));
                } catch (assetErr) {
                    console.warn("Failed to delete asset doc:", assetErr);
                }
            }
        } catch (err) {
            console.error("Error deleting photo:", err);
            throw err;
        }
    }, [workspaceId, monthId, photos]);

    // Reorder photos
    const reorderPhotos = useCallback(async (photoIds: string[]) => {
        if (!workspaceId || !monthId) return;

        const batch: Promise<void>[] = photoIds.map((id, index) => {
            const photoRef = doc(
                db,
                "workspaces",
                workspaceId,
                "monthly_plans",
                monthId,
                "photo_vault",
                id
            );
            return updateDoc(photoRef, { order: index });
        });

        await Promise.all(batch);
    }, [workspaceId, monthId]);

    // Analyze a single photo (or re-analyze)
    const analyzePhoto = useCallback(async (photoId: string) => {
        if (!workspaceId || !monthId) return;

        setIsAnalyzing(true);
        setAnalyzingPhotoId(photoId);

        try {
            const analyzePhotoVaultImage = httpsCallable<
                { workspaceId: string; monthId: string; photoId: string; forceReanalyze?: boolean },
                AnalyzePhotoResponse
            >(functions, "analyzePhotoVaultImage");

            await analyzePhotoVaultImage({
                workspaceId,
                monthId,
                photoId,
                forceReanalyze: true,
            });
        } catch (err) {
            console.error("Error analyzing photo:", err);
            throw err;
        } finally {
            setIsAnalyzing(false);
            setAnalyzingPhotoId(null);
        }
    }, [workspaceId, monthId]);

    // Analyze all photos that haven't been analyzed yet (or re-analyze all)
    const analyzeAllPhotos = useCallback(async () => {
        if (!workspaceId || !monthId || photos.length === 0) return;

        setIsAnalyzing(true);

        const analyzePhotoVaultImage = httpsCallable<
            { workspaceId: string; monthId: string; photoId: string; forceReanalyze?: boolean },
            AnalyzePhotoResponse
        >(functions, "analyzePhotoVaultImage");

        // Analyze photos sequentially to avoid rate limits
        for (const photo of photos) {
            setAnalyzingPhotoId(photo.id);
            try {
                await analyzePhotoVaultImage({
                    workspaceId,
                    monthId,
                    photoId: photo.id,
                    forceReanalyze: true,
                });
            } catch (err) {
                console.warn(`Failed to analyze photo ${photo.id}:`, err);
                // Continue with other photos
            }
        }

        setIsAnalyzing(false);
        setAnalyzingPhotoId(null);
    }, [workspaceId, monthId, photos]);

    // Run smart matching (extract topics and match photos)
    const runSmartMatching = useCallback(async (
        options?: { extractTopics?: boolean; matchPhotos?: boolean; forceReprocess?: boolean }
    ): Promise<SmartMatchingResult | null> => {
        if (!workspaceId || !monthId) return null;

        setIsMatching(true);
        setLastMatchingResult(null);

        try {
            const runSmartMatchingFn = httpsCallable<
                {
                    workspaceId: string;
                    monthId: string;
                    extractTopics?: boolean;
                    matchPhotos?: boolean;
                    forceReprocess?: boolean;
                },
                SmartMatchingResult
            >(functions, "runSmartMatching");

            const response = await runSmartMatchingFn({
                workspaceId,
                monthId,
                extractTopics: options?.extractTopics ?? true,
                matchPhotos: options?.matchPhotos ?? true,
                forceReprocess: options?.forceReprocess ?? false,
            });

            setLastMatchingResult(response.data);
            return response.data;
        } catch (err) {
            console.error("Error running smart matching:", err);
            const result: SmartMatchingResult = {
                success: false,
                error: err instanceof Error ? err.message : "Unknown error",
            };
            setLastMatchingResult(result);
            return result;
        } finally {
            setIsMatching(false);
        }
    }, [workspaceId, monthId]);

    // Update photo's topic override (manual assignment)
    const updatePhotoTopicOverride = useCallback(async (
        photoId: string,
        topicId: string,
        topicTitle: string
    ) => {
        if (!workspaceId || !monthId) return;

        const photoRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "photo_vault",
            photoId
        );

        await updateDoc(photoRef, {
            "aiInference.topicMatching.bestTopicId": topicId,
            "aiInference.topicMatching.bestTopicTitle": topicTitle,
            "aiInference.topicMatching.needsClarification": false,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId]);

    // Update photo's OCR text override (user-edited text)
    const updatePhotoOcrOverride = useCallback(async (
        photoId: string,
        overrideText: string
    ) => {
        if (!workspaceId || !monthId || !user) return;

        const photoRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "photo_vault",
            photoId
        );

        await updateDoc(photoRef, {
            "aiInference.ocrTextOverride": overrideText,
            "aiInference.ocrOverrideEnabled": true,
            "aiInference.ocrUpdatedAt": serverTimestamp(),
            "aiInference.ocrUpdatedBy": user.uid,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId, user]);

    // Clear photo's OCR override (revert to auto-detected text)
    const clearPhotoOcrOverride = useCallback(async (photoId: string) => {
        if (!workspaceId || !monthId) return;

        const photoRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "photo_vault",
            photoId
        );

        await updateDoc(photoRef, {
            "aiInference.ocrTextOverride": null,
            "aiInference.ocrOverrideEnabled": false,
            "aiInference.ocrUpdatedAt": null,
            "aiInference.ocrUpdatedBy": null,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId]);

    return {
        photos,
        loading,
        error,
        uploadPhoto,
        updateNote,
        deletePhoto,
        reorderPhotos,
        analyzePhoto,
        analyzeAllPhotos,
        runSmartMatching,
        updatePhotoTopicOverride,
        updatePhotoOcrOverride,
        clearPhotoOcrOverride,
        isUploading,
        uploadProgress,
        isAnalyzing,
        analyzingPhotoId,
        isMatching,
        lastMatchingResult,
    };
}

export default usePhotoVault;
