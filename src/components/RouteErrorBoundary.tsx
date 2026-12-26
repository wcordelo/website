import { Component, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Nav } from './Nav';

type BoundaryProps = {
  path: string;
  children: ReactNode;
};

type BoundaryState = {
  failed: boolean;
};

class RouteErrorBoundaryInner extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  componentDidUpdate(prevProps: BoundaryProps, prevState: BoundaryState) {
    if (this.state.failed && prevState.failed && prevProps.path !== this.props.path) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <Nav />
        <main className="page-wrap">
          <section className="contact-hero container" role="alert">
            <h1>This page didn't load.</h1>
            <p>The site may have been updated since you opened it. Reload to get the current version.</p>
            <button type="button" onClick={() => window.location.reload()}>
              Reload page
            </button>
          </section>
        </main>
      </>
    );
  }
}

export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <RouteErrorBoundaryInner path={pathname}>{children}</RouteErrorBoundaryInner>;
}
