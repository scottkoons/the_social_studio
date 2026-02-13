"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, FileText } from "lucide-react";

interface PdfThumbnailProps {
    url: string;
    className?: string;
}

export function PdfThumbnail({ url, className = "" }: PdfThumbnailProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);

    useEffect(() => {
        let cancelled = false;

        const renderPdf = async () => {
            try {
                setLoading(true);
                setError(false);

                // Dynamically import pdf.js to avoid SSR issues
                const pdfjsLib = await import("pdfjs-dist");

                // Set worker source to local file in public directory
                pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

                // Load the PDF
                const loadingTask = pdfjsLib.getDocument(url);
                const pdf = await loadingTask.promise;

                if (cancelled) return;

                // Get the first page
                const page = await pdf.getPage(1);

                if (cancelled) return;

                const canvas = canvasRef.current;
                if (!canvas) return;

                const context = canvas.getContext("2d");
                if (!context) return;

                // Calculate scale to fit the container
                const containerWidth = canvas.parentElement?.clientWidth || 200;
                const containerHeight = canvas.parentElement?.clientHeight || 150;

                const viewport = page.getViewport({ scale: 1 });
                const scaleX = containerWidth / viewport.width;
                const scaleY = containerHeight / viewport.height;
                const scale = Math.min(scaleX, scaleY) * 2; // 2x for retina

                const scaledViewport = page.getViewport({ scale });

                canvas.width = scaledViewport.width;
                canvas.height = scaledViewport.height;
                canvas.style.width = `${scaledViewport.width / 2}px`;
                canvas.style.height = `${scaledViewport.height / 2}px`;

                // Render the page
                await page.render({
                    canvasContext: context,
                    viewport: scaledViewport,
                    canvas,
                }).promise;

                if (!cancelled) {
                    setLoading(false);
                }
            } catch (err) {
                console.error("Failed to render PDF thumbnail:", err);
                if (!cancelled) {
                    setError(true);
                    setLoading(false);
                }
            }
        };

        renderPdf();

        return () => {
            cancelled = true;
        };
    }, [url]);

    if (error) {
        return (
            <div className={`flex flex-col items-center justify-center bg-[var(--bg-tertiary)] ${className}`}>
                <FileText size={40} className="text-[var(--accent-primary)] mb-2" />
                <span className="text-xs text-[var(--text-muted)]">PDF Preview</span>
            </div>
        );
    }

    return (
        <div className={`relative flex items-center justify-center bg-white ${className}`}>
            {loading && (
                <div className="absolute inset-0 flex items-center justify-center bg-[var(--bg-tertiary)]">
                    <Loader2 size={24} className="animate-spin text-[var(--text-muted)]" />
                </div>
            )}
            <canvas
                ref={canvasRef}
                className={`max-w-full max-h-full object-contain ${loading ? "opacity-0" : "opacity-100"}`}
            />
        </div>
    );
}

export default PdfThumbnail;
