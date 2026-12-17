import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Short label for the failed region, e.g. "Tailmesh". Omit for the app shell. */
  scope?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Contains render-time exceptions so one malformed payload or component bug
 * degrades a single view instead of blanking the whole dashboard.
 * Error text is intentionally not rendered: it may contain infrastructure
 * identifiers that Privacy Mode would otherwise redact.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ErrorBoundary${this.props.scope ? `:${this.props.scope}` : ''}]`, error, info.componentStack);
  }

  private reset = () => this.setState({ error: null });

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const { scope } = this.props;
    return (
      <div
        role="alert"
        className="liquid-glass mx-auto my-6 max-w-lg rounded-2xl border p-5 text-sm"
        style={{ borderColor: 'var(--surface-border-strong)' }}
      >
        <p className="ink-1 font-semibold">{scope ? `${scope} failed to render` : 'The dashboard hit an unexpected error'}</p>
        <p className="ink-2 mt-1.5">
          Other views are unaffected. Retry, or reload the page if the problem persists. Details are in the browser
          console.
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" className="liquid-pill touch-target rounded-full px-3.5 py-1.5 text-xs font-medium" onClick={this.reset}>
            Retry
          </button>
          <button
            type="button"
            className="liquid-pill touch-target rounded-full px-3.5 py-1.5 text-xs font-medium"
            onClick={() => window.location.reload()}
          >
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
