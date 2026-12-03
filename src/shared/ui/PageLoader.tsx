interface PageLoaderProps {
  /** Route- or section-specific text announced to screen readers and shown next to the spinner. */
  message: string;
}

/** Shared loading indicator for lazy-loaded routes and sections (AGENTS.md rule 1). */
export default function PageLoader({ message }: PageLoaderProps) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 p-6">
      <span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
      {message}
    </div>
  );
}
