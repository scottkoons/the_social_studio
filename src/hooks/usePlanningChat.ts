"use client";

import { useState, useCallback } from "react";
import { doc, updateDoc, arrayUnion, serverTimestamp, Timestamp } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { ChatMessage, PlanningPhase, MonthlyPlan } from "@/lib/types";

interface UsePlanningChatOptions {
    monthId: string;
    plan: MonthlyPlan | null;
}

interface UsePlanningChatReturn {
    sendMessage: (content: string, isInitial?: boolean) => Promise<void>;
    clearChatHistory: () => Promise<void>;
    isSending: boolean;
    error: string | null;
}

interface PlanningChatRequest {
    workspaceId: string;
    monthId: string;
    message: string;
    isInitial?: boolean;
}

interface PlanningChatResponse {
    success: boolean;
    reply: string;
    phase: PlanningPhase;
    contextSummary?: string;
    requiresConfirmation?: boolean;
    error?: string;
}

export function usePlanningChat({ monthId, plan }: UsePlanningChatOptions): UsePlanningChatReturn {
    const { workspaceId, user } = useAuth();
    const [isSending, setIsSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const sendMessage = useCallback(async (content: string, forceInitial?: boolean) => {
        if (!workspaceId || !user || !monthId) return;

        setIsSending(true);
        setError(null);

        // Check if this is a system message (interview start trigger)
        const isSystemMessage = content.startsWith("[SYSTEM:");

        try {
            const planRef = doc(db, "workspaces", workspaceId, "monthly_plans", monthId);

            // Only add user message to chat history if it's not a system message
            if (!isSystemMessage) {
                const userMessage: ChatMessage = {
                    id: crypto.randomUUID(),
                    role: "user",
                    content,
                    timestamp: Timestamp.now(),
                };

                // Optimistically add user message to the chat history
                await updateDoc(planRef, {
                    chatHistory: arrayUnion(userMessage),
                    updatedAt: serverTimestamp(),
                });
            }

            // Determine if this is the first message
            const isInitial = forceInitial ?? (!plan?.chatHistory || plan.chatHistory.length === 0);

            // Call the Cloud Function
            const planningChat = httpsCallable<PlanningChatRequest, PlanningChatResponse>(
                functions,
                "planningChat"
            );

            const response = await planningChat({
                workspaceId,
                monthId,
                message: content,
                isInitial,
            });

            // Handle graceful failure from OpenAI (retries exhausted)
            if (!response.data.success) {
                const errorCode = response.data.error;
                let userMessage = "Failed to get AI response. Please try again.";

                if (errorCode === "OPENAI_UNAVAILABLE" || errorCode === "OPENAI_RATE_LIMITED") {
                    userMessage = response.data.reply || "The AI service is temporarily unavailable. Please try again in a moment.";
                    // Add the error message as an assistant message so user sees it
                    const errorAssistantMessage: ChatMessage = {
                        id: crypto.randomUUID(),
                        role: "assistant",
                        content: userMessage,
                        timestamp: Timestamp.now(),
                    };
                    await updateDoc(planRef, {
                        chatHistory: arrayUnion(errorAssistantMessage),
                        updatedAt: serverTimestamp(),
                    });
                    setError(null); // Clear error state since we showed it in chat
                    return;
                }

                throw new Error(errorCode || "Failed to get AI response");
            }

            // Create assistant message
            const assistantMessage: ChatMessage = {
                id: crypto.randomUUID(),
                role: "assistant",
                content: response.data.reply,
                timestamp: Timestamp.now(),
                metadata: {
                    contextSummary: response.data.contextSummary,
                },
            };

            // Add assistant message and update AI context
            await updateDoc(planRef, {
                chatHistory: arrayUnion(assistantMessage),
                "aiContext.currentPhase": response.data.phase,
                "aiContext.lastSummary": response.data.contextSummary || "",
                "aiContext.updatedAt": serverTimestamp(),
                updatedAt: serverTimestamp(),
            });
        } catch (err) {
            console.error("Error sending message:", err);
            const errorMessage = err instanceof Error ? err.message : "Failed to send message";
            setError(errorMessage);

            // If the cloud function isn't deployed yet, add a placeholder response
            if (errorMessage.includes("not found") || errorMessage.includes("UNAVAILABLE")) {
                const planRef = doc(db, "workspaces", workspaceId, "monthly_plans", monthId);
                const placeholderMessage: ChatMessage = {
                    id: crypto.randomUUID(),
                    role: "assistant",
                    content: "The AI planning assistant is not yet deployed. This feature will be available in Phase 5. For now, you can add your monthly direction and upload photos.",
                    timestamp: Timestamp.now(),
                };
                await updateDoc(planRef, {
                    chatHistory: arrayUnion(placeholderMessage),
                    updatedAt: serverTimestamp(),
                });
                setError(null); // Clear error since we handled it gracefully
            }
        } finally {
            setIsSending(false);
        }
    }, [workspaceId, user, monthId, plan?.chatHistory]);

    // Clear chat history (for restart interview)
    const clearChatHistory = useCallback(async () => {
        if (!workspaceId || !user || !monthId) return;

        try {
            const planRef = doc(db, "workspaces", workspaceId, "monthly_plans", monthId);

            // Clear chat history and reset AI context
            await updateDoc(planRef, {
                chatHistory: [],
                "aiContext.currentPhase": "discovery",
                "aiContext.lastSummary": "",
                "aiContext.confirmedStrategies": [],
                "aiContext.pendingQuestions": [],
                "aiContext.updatedAt": serverTimestamp(),
                updatedAt: serverTimestamp(),
            });
        } catch (err) {
            console.error("Error clearing chat history:", err);
            const errorMessage = err instanceof Error ? err.message : "Failed to clear chat";
            setError(errorMessage);
        }
    }, [workspaceId, user, monthId]);

    return {
        sendMessage,
        clearChatHistory,
        isSending,
        error,
    };
}

export default usePlanningChat;
