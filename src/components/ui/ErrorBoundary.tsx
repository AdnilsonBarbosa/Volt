import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Last line of defence for the UI.
 *
 * A render crash must never leave a blank window: the user gets a plain
 * explanation and a way back, while the stack trace goes to the console for
 * developer builds only.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI crashed", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="crash-screen">
        <div className="crash-card">
          <h1>Something went wrong</h1>
          <p>
            The interface hit an unexpected error. Your saved work is not affected — reloading
            usually clears it.
          </p>
          <div className="crash-actions">
            <button
              className="btn btn-md btn-primary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
            <button className="btn btn-md btn-default" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
          {import.meta.env.DEV && <pre className="crash-detail">{String(error.stack ?? error)}</pre>}
        </div>
      </div>
    );
  }
}
