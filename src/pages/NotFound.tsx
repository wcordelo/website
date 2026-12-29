import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import { Chrome } from '../layout/Chrome';

/** Prerendered to dist/client/404.html; Static Assets serves it with status 404 for unknown paths. */
export function NotFoundPage() {
  return (
    <>
      <Helmet>
        <title>Page not found · William Lopez-Cordero</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <Chrome>
        <section className="page-intro container">
          <div className="page-intro-inner">
            <div>
              <div className="page-label">/ 404</div>
              <h1 className="page-title">Page not found</h1>
            </div>
            <p className="page-intro-desc">
              That page does not exist. <Link to="/">Return home</Link> or pick a page above.
            </p>
          </div>
        </section>
      </Chrome>
    </>
  );
}
