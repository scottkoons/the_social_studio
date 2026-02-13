"use client";

import { useState, useEffect, useCallback } from "react";
import {
    collection,
    doc,
    onSnapshot,
    // setDoc,
    updateDoc,
    deleteDoc,
    serverTimestamp,
    query,
    orderBy,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { Topic } from "@/lib/types";

interface UseTopicsOptions {
    monthId: string; // "YYYY-MM"
}

interface UseTopicsReturn {
    topics: Topic[];
    loading: boolean;
    error: string | null;
    updateTopic: (topicId: string, updates: Partial<Topic>) => Promise<void>;
    deleteTopic: (topicId: string) => Promise<void>;
    getTopicById: (topicId: string) => Topic | undefined;
}

export function useTopics({ monthId }: UseTopicsOptions): UseTopicsReturn {
    const { workspaceId, user } = useAuth();
    const [topics, setTopics] = useState<Topic[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Subscribe to topics collection
    useEffect(() => {
        // Wait for auth to be fully ready before subscribing
        if (!workspaceId || !monthId || !user) {
            setLoading(false);
            setTopics([]);
            return;
        }

        setLoading(true);
        setError(null);

        const topicsRef = collection(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "topics"
        );

        // Order by priority (1=highest) then by date
        const q = query(topicsRef, orderBy("priority", "asc"));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const loadedTopics: Topic[] = snapshot.docs.map((doc) => {
                    const data = doc.data();
                    return {
                        id: doc.id,
                        monthId: data.monthId || monthId,
                        title: data.title || "",
                        type: data.type || "evergreen",
                        date: data.date,
                        keywords: data.keywords || [],
                        synonyms: data.synonyms,
                        constraints: data.constraints,
                        priority: data.priority ?? 5,
                        sourceRefs: data.sourceRefs || [],
                        confidence: data.confidence ?? 0,
                        createdAt: data.createdAt,
                        updatedAt: data.updatedAt,
                        extractionVersion: data.extractionVersion || "1.0.0",
                    } as Topic;
                });
                setTopics(loadedTopics);
                setLoading(false);
            },
            (err) => {
                console.error("Error loading topics:", err);
                setError(err.message);
                setLoading(false);
            }
        );

        return () => unsubscribe();
    }, [workspaceId, monthId, user]);

    // Update a topic
    const updateTopic = useCallback(async (topicId: string, updates: Partial<Topic>) => {
        if (!workspaceId || !monthId) return;

        const topicRef = doc(
            db,
            "workspaces",
            workspaceId,
            "monthly_plans",
            monthId,
            "topics",
            topicId
        );

        await updateDoc(topicRef, {
            ...updates,
            updatedAt: serverTimestamp(),
        });
    }, [workspaceId, monthId]);

    // Delete a topic
    const deleteTopic = useCallback(async (topicId: string) => {
        if (!workspaceId || !monthId) return;

        await deleteDoc(
            doc(db, "workspaces", workspaceId, "monthly_plans", monthId, "topics", topicId)
        );
    }, [workspaceId, monthId]);

    // Get topic by ID
    const getTopicById = useCallback((topicId: string): Topic | undefined => {
        return topics.find(t => t.id === topicId);
    }, [topics]);

    return {
        topics,
        loading,
        error,
        updateTopic,
        deleteTopic,
        getTopicById,
    };
}

export default useTopics;
