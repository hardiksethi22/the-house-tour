import React from 'react';
import { Star } from 'lucide-react';
import { PROJECT_REPO_URL } from '../utils/project';

/** The GitHub mark (Primer Octicons `mark-github`, MIT); Lucide's brand icons are deprecated. */
export const GitHubMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false" className={className}>
    <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
  </svg>
);

/**
 * "Star on GitHub" link to the project repository. It is a plain link: no star count is
 * fetched, so the dashboard never contacts GitHub on its own (privacy-first, works offline).
 */
export const GitHubStarLink: React.FC<{ compact?: boolean; className?: string }> = ({ compact = false, className = '' }) => (
  <a
    href={PROJECT_REPO_URL}
    target="_blank"
    rel="noopener noreferrer"
    title="Star The House Tour on GitHub"
    aria-label={compact ? 'Star on GitHub (opens in a new tab)' : undefined}
    className={`group inline-flex items-center justify-center gap-1.5 rounded-xl text-[11px] font-medium ink-3 hover:ink-1 transition-colors ${className}`}
  >
    <GitHubMark className="h-3.5 w-3.5 shrink-0" />
    {!compact && (
      <>
        <span>Star on GitHub</span>
        <Star
          aria-hidden="true"
          className="h-3 w-3 shrink-0 transition-colors group-hover:fill-amber-300 group-hover:text-amber-300"
        />
        <span className="sr-only">(opens in a new tab)</span>
      </>
    )}
  </a>
);
