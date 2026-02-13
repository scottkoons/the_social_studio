"use client";

import { useState, useCallback, useEffect, useRef } from "react";

interface UseVoiceInputOptions {
    onTranscript?: (text: string, isFinal: boolean) => void;
    continuous?: boolean;
    language?: string;
}

interface UseVoiceInputReturn {
    isListening: boolean;
    isSupported: boolean;
    error: string | null;
    startListening: () => void;
    stopListening: () => void;
    toggleListening: () => void;
}

// Type declarations for Web Speech API
interface SpeechRecognitionEvent extends Event {
    resultIndex: number;
    results: SpeechRecognitionResultList;
}

interface SpeechRecognitionErrorEvent extends Event {
    error: string;
    message?: string;
}

interface SpeechRecognition extends EventTarget {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    onresult: ((event: SpeechRecognitionEvent) => void) | null;
    onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
    onend: (() => void) | null;
    onstart: (() => void) | null;
    start: () => void;
    stop: () => void;
    abort: () => void;
}

declare global {
    interface Window {
        SpeechRecognition?: new () => SpeechRecognition;
        webkitSpeechRecognition?: new () => SpeechRecognition;
    }
}

export function useVoiceInput({
    onTranscript,
    continuous = true,
    language = "en-US",
}: UseVoiceInputOptions = {}): UseVoiceInputReturn {
    const [isListening, setIsListening] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const recognitionRef = useRef<SpeechRecognition | null>(null);
    const isSupported = typeof window !== "undefined" &&
        !!(window.SpeechRecognition || window.webkitSpeechRecognition);

    // Initialize recognition on mount
    useEffect(() => {
        if (!isSupported) return;

        const SpeechRecognitionClass = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognitionClass) return;

        const recognition = new SpeechRecognitionClass();
        recognition.continuous = continuous;
        recognition.interimResults = true;
        recognition.lang = language;

        recognition.onstart = () => {
            setIsListening(true);
            setError(null);
        };

        recognition.onresult = (event: SpeechRecognitionEvent) => {
            let interimTranscript = "";
            let finalTranscript = "";

            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i];
                const transcript = result[0].transcript;

                if (result.isFinal) {
                    finalTranscript += transcript;
                } else {
                    interimTranscript += transcript;
                }
            }

            // Send final transcript if available, otherwise send interim
            if (finalTranscript) {
                onTranscript?.(finalTranscript, true);
            } else if (interimTranscript) {
                onTranscript?.(interimTranscript, false);
            }
        };

        recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
            // Don't treat "aborted" as an error - it's expected when stopping
            if (event.error === "aborted") {
                setIsListening(false);
                return;
            }

            let errorMessage = "Voice input failed";
            switch (event.error) {
                case "no-speech":
                    errorMessage = "No speech detected";
                    break;
                case "audio-capture":
                    errorMessage = "No microphone found";
                    break;
                case "not-allowed":
                    errorMessage = "Microphone access denied";
                    break;
                case "network":
                    errorMessage = "Network error";
                    break;
            }
            setError(errorMessage);
            setIsListening(false);
        };

        recognition.onend = () => {
            setIsListening(false);
        };

        recognitionRef.current = recognition;

        return () => {
            recognition.abort();
        };
    }, [isSupported, continuous, language, onTranscript]);

    const startListening = useCallback(() => {
        if (!recognitionRef.current || isListening) return;
        setError(null);
        try {
            recognitionRef.current.start();
        } catch (err) {
            // Recognition might already be running
            console.error("Failed to start recognition:", err);
        }
    }, [isListening]);

    const stopListening = useCallback(() => {
        if (!recognitionRef.current || !isListening) return;
        try {
            recognitionRef.current.stop();
        } catch (err) {
            console.error("Failed to stop recognition:", err);
        }
    }, [isListening]);

    const toggleListening = useCallback(() => {
        if (isListening) {
            stopListening();
        } else {
            startListening();
        }
    }, [isListening, startListening, stopListening]);

    return {
        isListening,
        isSupported,
        error,
        startListening,
        stopListening,
        toggleListening,
    };
}

export default useVoiceInput;
