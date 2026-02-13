"use client";

import { useState, useEffect, useCallback } from "react";
import {
    collection,
    doc,
    onSnapshot,
    updateDoc,
    deleteDoc,
    serverTimestamp,
    query,
    orderBy,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { MenuCatalog, MenuItem } from "@/lib/types";

interface UseMenuCatalogOptions {
    monthId: string; // "YYYY-MM"
}

interface UseMenuCatalogReturn {
    menuCatalogs: MenuCatalog[];
    loading: boolean;
    error: string | null;
    getMenuCatalogById: (catalogId: string) => MenuCatalog | undefined;
    getMenuItemById: (catalogId: string, itemId: string) => MenuItem | undefined;
    getAllMenuItems: () => { item: MenuItem; catalogId: string; catalogTitle?: string }[];
    updateMenuItem: (catalogId: string, itemId: string, updates: Partial<MenuItem>) => Promise<void>;
    deleteMenuCatalog: (catalogId: string) => Promise<void>;
    linkPhotosToMenu: () => Promise<LinkPhotosResult | null>;
    isLinking: boolean;
}

interface LinkPhotosResult {
    success: boolean;
    photosLinked: number;
    needsClarification: number;
    error?: string;
}

export function useMenuCatalog({ monthId }: UseMenuCatalogOptions): UseMenuCatalogReturn {
    const { workspaceId, user } = useAuth();
    const [menuCatalogs, setMenuCatalogs] = useState<MenuCatalog[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [isLinking, setIsLinking] = useState(false);

    // Subscribe to menu catalogs collection
    useEffect(() => {
        // Wait for auth to be fully ready before subscribing
        if (!workspaceId || !monthId || !user) {
            setLoading(false);
            setMenuCatalogs([]);
            return;
        }

        setLoading(true);
        setError(null);

        const catalogsRef = collection(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "menu_catalogs"
        );

        const q = query(catalogsRef, orderBy("createdAt", "desc"));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const loadedCatalogs: MenuCatalog[] = snapshot.docs.map((doc) => {
                    const data = doc.data();
                    return {
                        id: doc.id,
                        monthId: data.monthId || monthId,
                        attachmentId: data.attachmentId || "",
                        title: data.title,
                        items: (data.items || []).map((item: MenuItem, index: number) => ({
                            id: item.id || `item-${index}`,
                            name: item.name || "",
                            description: item.description || "",
                            tags: item.tags || [],
                            allergensOrKeywords: item.allergensOrKeywords,
                            availability: item.availability,
                            order: item.order ?? index,
                        })),
                        extractedAt: data.extractedAt,
                        extractionVersion: data.extractionVersion || "1.0.0",
                        createdAt: data.createdAt,
                        updatedAt: data.updatedAt,
                    } as MenuCatalog;
                });
                setMenuCatalogs(loadedCatalogs);
                setLoading(false);
            },
            (err) => {
                console.error("Error loading menu catalogs:", err);
                setError(err.message);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [workspaceId, monthId, user]);

    // Get catalog by ID
    const getMenuCatalogById = useCallback((catalogId: string): MenuCatalog | undefined => {
        return menuCatalogs.find(c => c.id === catalogId);
    }, [menuCatalogs]);

    // Get menu item by ID
    const getMenuItemById = useCallback((catalogId: string, itemId: string): MenuItem | undefined => {
        const catalog = menuCatalogs.find(c => c.id === catalogId);
        return catalog?.items.find(i => i.id === itemId);
    }, [menuCatalogs]);

    // Get all menu items across all catalogs
    const getAllMenuItems = useCallback(() => {
        const allItems: { item: MenuItem; catalogId: string; catalogTitle?: string }[] = [];
        for (const catalog of menuCatalogs) {
            for (const item of catalog.items) {
                allItems.push({
                    item,
                    catalogId: catalog.id,
                    catalogTitle: catalog.title,
                });
            }
        }
        return allItems;
    }, [menuCatalogs]);

    // Update a menu item
    const updateMenuItem = useCallback(async (
        catalogId: string,
        itemId: string,
        updates: Partial<MenuItem>
    ) => {
        if (!workspaceId || !monthId) return;

        const catalog = menuCatalogs.find(c => c.id === catalogId);
        if (!catalog) return;

        const updatedItems = catalog.items.map(item =>
            item.id === itemId ? { ...item, ...updates } : item
        );

        const catalogRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "menu_catalogs",
            catalogId
        );

        await updateDoc(catalogRef, {
            items: updatedItems,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId, menuCatalogs]);

    // Delete a menu catalog
    const deleteMenuCatalog = useCallback(async (catalogId: string) => {
        if (!workspaceId || !monthId) return;

        await deleteDoc(
            doc(db, "workspaces", workspaceId, "monthly_plans", monthId, "menu_catalogs", catalogId)
        );
    }, [workspaceId, monthId]);

    // Link photos to menu items
    const linkPhotosToMenu = useCallback(async (): Promise<LinkPhotosResult | null> => {
        if (!workspaceId || !monthId) return null;

        setIsLinking(true);

        try {
            const linkPhotosFn = httpsCallable<
                { workspaceId: string; monthId: string },
                LinkPhotosResult
            >(functions, "linkPhotosToMenuItems");

            const response = await linkPhotosFn({
                workspaceId,
                monthId,
            });

            return response.data;
        } catch (err) {
            console.error("Error linking photos to menu items:", err);
            return {
                success: false,
                photosLinked: 0,
                needsClarification: 0,
                error: err instanceof Error ? err.message : "Unknown error",
            };
        } finally {
            setIsLinking(false);
        }
    }, [workspaceId, monthId]);

    return {
        menuCatalogs,
        loading,
        error,
        getMenuCatalogById,
        getMenuItemById,
        getAllMenuItems,
        updateMenuItem,
        deleteMenuCatalog,
        linkPhotosToMenu,
        isLinking,
    };
}

export default useMenuCatalog;
