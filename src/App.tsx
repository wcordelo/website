import { Agentation } from 'agentation';
import { Suspense } from 'react';
import { HelmetProvider } from 'react-helmet-async';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { RouteErrorBoundary } from './components/RouteErrorBoundary';
import { lazyPage } from './lib/lazyPage';
import { HomePage } from './pages/Home';
import { NotFoundPage } from './pages/NotFound';
import { GlobalJsonLd } from './seo/GlobalJsonLd';

const WorkPage = lazyPage(() => import('./pages/Work').then((m) => ({ default: m.WorkPage })));
const AboutPage = lazyPage(() => import('./pages/About').then((m) => ({ default: m.AboutPage })));
const ContactPage = lazyPage(() => import('./pages/Contact').then((m) => ({ default: m.ContactPage })));

function RouteFallback() {
  return <div className="route-fallback" aria-hidden="true" />;
}

export default function App() {
  return (
    <HelmetProvider>
      <GlobalJsonLd />
      <BrowserRouter>
        {import.meta.env.DEV ? <Agentation /> : null}
        <RouteErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/work" element={<WorkPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </RouteErrorBoundary>
      </BrowserRouter>
    </HelmetProvider>
  );
}
