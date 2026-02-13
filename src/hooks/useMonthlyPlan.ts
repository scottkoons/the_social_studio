"use client";

import { useState, useEffect, useCallback } from "react";
import { doc, onSnapshot, setDoc, updateDoc, serverTimestamp } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { MonthlyPlan, AIContext } from "@/lib/types";

interface UseMonthlyPlanOptions {
    monthId: string; // "YYYY-MM"
}

interface UseMonthlyPlanReturn {
    plan: MonthlyPlan | null;
    loading: boolean;
    error: string | null;
    updateDirection: (direction: string) => Promise<void>;
    updateAIContext: (context: Partial<AIContext>) => Promise<void>;
    updateStatus: (status: MonthlyPlan["status"]) => Promise<void>;
}

const DEFAULT_AI_CONTEXT: AIContext = {
    currentPhase: "discovery",
    lastSummary: "",
    confirmedStrategies: [],
    pendingQuestions: [],
};

export function useMonthlyPlan({ monthId }: UseMonthlyPlanOptions): UseMonthlyPlanReturn {
    const { workspaceId, user } = useAuth();
    const [plan, setPlan] = useState<MonthlyPlan | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Get the document reference
    const getDocRef = useCallback(() => {
        if (!workspaceId || !monthId) return null;
        return doc(db, "workspaces", workspaceId, "monthly_plans", monthId);
    }, [workspaceId, monthId]);

    // Subscribe to the monthly plan document
    useEffect(() => {
        const docRef = getDocRef();
        if (!docRef) {
            setLoading(false);
            return;
        }

        setLoading(true);
        setError(null);

        const unsubscribe = onSnapshot(
            docRef,
            (snapshot) => {
                if (snapshot.exists()) {
                    const data = snapshot.data();
                    setPlan({
                        monthId: data.monthId || monthId,
                        direction: data.direction || "",
                        directionUpdatedAt: data.directionUpdatedAt,
                        chatHistory: data.chatHistory || [],
                        aiContext: data.aiContext || DEFAULT_AI_CONTEXT,
                        status: data.status || "draft",
                        createdAt: data.createdAt,
                        updatedAt: data.updatedAt,
                        createdBy: data.createdBy,
                    } as MonthlyPlan);
                } else {
                    // Document doesn't exist yet - that's OK, we'll create it on first update
                    setPlan(null);
                }
                setLoading(false);
            },
            (err) => {
                console.error("Error loading monthly plan:", err);
                setError(err.message);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [getDocRef, monthId]);

    // Create or update the plan document
    const ensureDocument = useCallback(async (): Promise<boolean> => {
        const docRef = getDocRef();
        if (!docRef || !user) return false;

        if (!plan) {
            // Create the document
            const newPlan: Omit<MonthlyPlan, "createdAt" | "updatedAt"> & { createdAt: ReturnType<typeof serverTimestamp>; updatedAt: ReturnType<typeof serverTimestamp> } = {
                monthId,
                direction: "",
                chatHistory: [],
                aiContext: DEFAULT_AI_CONTEXT,
                status: "draft",
                createdBy: user.uid,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
            };

            await setDoc(docRef, newPlan);
        }
        return true;
    }, [getDocRef, plan, monthId, user]);

    // Update the direction field
    const updateDirection = useCallback(async (direction: string) => {
        const docRef = getDocRef();
        if (!docRef) return;

        try {
            await ensureDocument();
            await updateDoc(docRef, {
                direction,
                directionUpdatedAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
            });
        } catch (err) {
            // If document doesn't exist, create it with the direction
            if ((err as { code?: string }).code === "not-found") {
                await setDoc(docRef, {
                    monthId,
                    direction,
                    directionUpdatedAt: serverTimestamp(),
                    chatHistory: [],
                    aiContext: DEFAULT_AI_CONTEXT,
                    status: "draft",
                    createdBy: user?.uid,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp(),
                });
            } else {
                throw err;
            }
        }
    }, [getDocRef, ensureDocument, monthId, user]);

    // Update AI context
    const updateAIContext = useCallback(async (context: Partial<AIContext>) => {
        const docRef = getDocRef();
        if (!docRef) return;

        await ensureDocument();

        const updates: Record<string, unknown> = {
            updatedAt: serverTimestamp(),
        };

        // Update nested fields
        for (const [key, value] of Object.entries(context)) {
            updates[`aiContext.${key}`] = value;
        }
        updates["aiContext.updatedAt"] = serverTimestamp();

        await updateDoc(docRef, updates);
    }, [getDocRef, ensureDocument]);

    // Update status
    const updateStatus = useCallback(async (status: MonthlyPlan["status"]) => {
        const docRef = getDocRef();
        if (!docRef) return;

        await ensureDocument();
        await updateDoc(docRef, {
            status,
            updatedAt: serverTimestamp(),
        });
    }, [getDocRef, ensureDocument]);

    return {
        plan,
        loading,
        error,
        updateDirection,
        updateAIContext,
        updateStatus,
    };
}

export default useMonthlyPlan;
