import * as React from 'react';
import { reportError } from '../lib/monitoring';
import { requestIdOf } from '../lib/api/query';
import { ErrorState } from './ui/states';

interface Props {
  /** "app" wraps everything; "route" wraps the page and resets on navigation. */
  boundary: 'app' | 'route';
  /** Route pattern (router.pathname), never the concrete URL. */
  route?: string;
  children: React.ReactNode;
}
interface State {
  error: unknown;
}

/** Catches render errors so one broken widget does not blank the whole app. */
export class ErrorBoundary extends React.Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? new Error('Unknown render error') };
  }

  override componentDidCatch(error: unknown) {
    reportError(error, { route: this.props.route, requestId: requestIdOf(error), boundary: this.props.boundary });
  }

  override componentDidUpdate(prev: Props) {
    if (this.state.error && prev.route !== this.props.route) this.setState({ error: null });
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto max-w-xl p-6">
        <ErrorState
          title="Something went wrong on this screen"
          message="Try again, or go back and reopen the screen. If it keeps happening, quote the reference below."
          requestId={requestIdOf(this.state.error)}
          onRetry={() => this.setState({ error: null })}
        />
      </div>
    );
  }
}
