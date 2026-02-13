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
import { PlanningAttachment, AttachmentType } from "@/lib/types";
import { optimizeImage } from "@/lib/imageOptimizer";

interface UseAttachmentsOptions {
    monthId: string;
}

interface UseAttachmentsReturn {
    attachments: PlanningAttachment[];
    loading: boolean;
    error: string | null;
    uploadAttachment: (file: File) => Promise<void>;
    updateNote: (attachmentId: string, note: string) => Promise<void>;
    deleteAttachment: (attachmentId: string) => Promise<void>;
    updateAttachmentOcrOverride: (attachmentId: string, overrideText: string) => Promise<void>;
    clearAttachmentOcrOverride: (attachmentId: string) => Promise<void>;
    isUploading: boolean;
}

export function useAttachments({ monthId }: UseAttachmentsOptions): UseAttachmentsReturn {
    const { workspaceId, user } = useAuth();
    const [attachments, setAttachments] = useState<PlanningAttachment[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [isUploading, setIsUploading] = useState(false);

    // Subscribe to attachments collection
    useEffect(() => {
        if (!workspaceId || !monthId) {
            setLoading(false);
            setAttachments([]);
            return;
        }

        setLoading(true);
        setError(null);

        const attachmentsRef = collection(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "attachments"
        );

        const q = query(attachmentsRef, orderBy("createdAt", "desc"));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const loaded: PlanningAttachment[] = snapshot.docs.map((doc) => {
                    const data = doc.data();
                    return {
                        id: doc.id,
                        type: data.type || "screenshot",
                        assetId: data.assetId || "",
                        storagePath: data.storagePath || "",
                        downloadUrl: data.downloadUrl || "",
                        fileName: data.fileName,
                        contentType: data.contentType,
                        extractedTextRaw: data.extractedTextRaw,
                        extractedText: data.extractedText,
                        ocrStatus: data.ocrStatus,
                        ocrTextOverride: data.ocrTextOverride,
                        ocrOverrideEnabled: data.ocrOverrideEnabled,
                        ocrUpdatedAt: data.ocrUpdatedAt,
                        ocrUpdatedBy: data.ocrUpdatedBy,
                        note: data.note || "",
                        isMenu: data.isMenu,
                        menuCatalogId: data.menuCatalogId,
                        createdAt: data.createdAt,
                        updatedAt: data.updatedAt,
                    } as PlanningAttachment;
                });
                setAttachments(loaded);
                setLoading(false);
            },
            (err) => {
                console.error("Error loading attachments:", err);
                setError(err.message);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [workspaceId, monthId]);

    // Check if file is an image
    const isImageFile = (file: File): boolean => {
        return file.type.startsWith("image/");
    };

    // Get file extension from filename or mime type
    const getFileExtension = (file: File): string => {
        const fromName = file.name.split(".").pop()?.toLowerCase();
        if (fromName) return fromName;

        // Fallback to mime type
        const mimeExtensions: Record<string, string> = {
            "application/pdf": "pdf",
            "application/msword": "doc",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
        };
        return mimeExtensions[file.type] || "bin";
    };

    // Auto-detect attachment type from file
    const detectAttachmentType = (file: File): AttachmentType => {
        if (file.type === "application/pdf" ||
            file.type === "application/msword" ||
            file.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
            return "document";
        }
        // Default to screenshot for images
        return "screenshot";
    };

    // Upload attachment
    const uploadAttachment = useCallback(async (file: File) => {
        const type = detectAttachmentType(file);
        if (!workspaceId || !user || !monthId) return;

        setIsUploading(true);

        try {
            // Generate IDs
            const attachmentId = crypto.randomUUID();
            const assetId = crypto.randomUUID();

            let storagePath: string;
            let uploadBlob: Blob;
            let contentType: string;
            let fileName: string;
            let fileSize: number;
            let width: number | undefined;
            let height: number | undefined;

            if (isImageFile(file)) {
                // Optimize images
                const optimized = await optimizeImage(file, file.name);
                storagePath = `planning/${workspaceId}/${monthId}/attachments/${attachmentId}.webp`;
                uploadBlob = optimized.blob;
                contentType = "image/webp";
                fileName = optimized.fileName;
                fileSize = optimized.blob.size;
                width = optimized.width;
                height = optimized.height;
            } else {
                // Upload documents as-is (PDF, DOC, etc.)
                const extension = getFileExtension(file);
                storagePath = `planning/${workspaceId}/${monthId}/attachments/${attachmentId}.${extension}`;
                uploadBlob = file;
                contentType = file.type;
                fileName = file.name;
                fileSize = file.size;
            }

            const storageRef = ref(storage, storagePath);

            // Upload
            await uploadBytes(storageRef, uploadBlob);
            const downloadUrl = await getDownloadURL(storageRef);

            // Create asset document
            const assetData: Record<string, unknown> = {
                id: assetId,
                storagePath,
                fileName,
                contentType,
                size: fileSize,
                createdAt: serverTimestamp(),
                workspaceId,
            };
            if (width !== undefined) assetData.width = width;
            if (height !== undefined) assetData.height = height;

            await setDoc(doc(db, "workspaces", workspaceId, "assets", assetId), assetData);

            // Create attachment document
            await setDoc(
                doc(db, "workspaces", workspaceId, "monthly_plans", monthId, "attachments", attachmentId),
                {
                    id: attachmentId,
                    type,
                    assetId,
                    storagePath,
                    downloadUrl,
                    fileName,
                    contentType,
                    note: "",
                    ocrStatus: isImageFile(file) ? "pending" : null,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                }
            );

            // Run OCR on image attachments (async - don't wait)
            if (isImageFile(file)) {
                const extractText = httpsCallable<
                    { workspaceId: string; monthId: string; attachmentId: string; imageUrl: string },
                    { success: boolean; extractedText: string | null; hasText: boolean }
                >(functions, "extractTextFromAttachment");

                // Fire and forget - OCR runs in background
                extractText({
                    workspaceId,
                    monthId,
                    attachmentId,
                    imageUrl: downloadUrl,
                }).catch((err) => {
                    console.error("OCR failed:", err);
                });
            }
        } catch (err) {
            console.error("Error uploading attachment:", err);
            throw err;
        } finally {
            setIsUploading(false);
        }
    }, [workspaceId, user, monthId]);

    // Update note
    const updateNote = useCallback(async (attachmentId: string, note: string) => {
        if (!workspaceId || !monthId) return;

        const attachmentRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "attachments",
            attachmentId
        );

        await updateDoc(attachmentRef, {
            note,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId]);

    // Delete attachment
    const deleteAttachment = useCallback(async (attachmentId: string) => {
        if (!workspaceId || !monthId) return;

        const attachment = attachments.find((a) => a.id === attachmentId);
        if (!attachment) return;

        try {
            // Delete from storage
            if (attachment.storagePath) {
                try {
                    const storageRef = ref(storage, attachment.storagePath);
                    await deleteObject(storageRef);
                } catch (storageErr) {
                    console.warn("Failed to delete from storage:", storageErr);
                }
            }

            // Delete attachment document
            await deleteDoc(
                doc(db, "workspaces", workspaceId, "monthly_plans", monthId, "attachments", attachmentId)
            );

            // Delete asset document
            if (attachment.assetId) {
                try {
                    await deleteDoc(doc(db, "workspaces", workspaceId, "assets", attachment.assetId));
                } catch (assetErr) {
                    console.warn("Failed to delete asset doc:", assetErr);
                }
            }
        } catch (err) {
            console.error("Error deleting attachment:", err);
            throw err;
        }
    }, [workspaceId, monthId, attachments]);

    // Update attachment's OCR text override (user-edited text)
    const updateAttachmentOcrOverride = useCallback(async (
        attachmentId: string,
        overrideText: string
    ) => {
        if (!workspaceId || !monthId || !user) return;

        const attachmentRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "attachments",
            attachmentId
        );

        await updateDoc(attachmentRef, {
            ocrTextOverride: overrideText,
            ocrOverrideEnabled: true,
            ocrUpdatedAt: serverTimestamp(),
            ocrUpdatedBy: user.uid,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId, user]);

    // Clear attachment's OCR override (revert to auto-detected text)
    const clearAttachmentOcrOverride = useCallback(async (attachmentId: string) => {
        if (!workspaceId || !monthId) return;

        const attachmentRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "attachments",
            attachmentId
        );

        await updateDoc(attachmentRef, {
            ocrTextOverride: null,
            ocrOverrideEnabled: false,
            ocrUpdatedAt: null,
            ocrUpdatedBy: null,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId]);

    return {
        attachments,
        loading,
        error,
        uploadAttachment,
        updateNote,
        deleteAttachment,
        updateAttachmentOcrOverride,
        clearAttachmentOcrOverride,
        isUploading,
    };
}

export default useAttachments;
