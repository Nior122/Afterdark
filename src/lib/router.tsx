import { BrowserRouter } from 'react-router-dom'

/**
 * Deployment note: AmateurBae uses clean paths (`/watch/<id>/<slug>/`), so the
 * host has to answer a path it has no file for with the app shell. That is what
 * this repo ships for:
 *
 *   Cloudflare Pages  functions/_middleware.ts + public/_redirects — video
 *                     paths get their real, indexable head; the rest of the
 *                     catalogue routes fall through to the shell.
 *   Netlify / Vercel  netlify.toml / vercel.json rewrite `/*` → /index.html.
 *   GitHub Pages      no rewrite support: the build writes a real file at every
 *                     video and category URL, and dist/404.html (the same shell)
 *                     catches anything else.
 *   `vite dev`        the dev server serves index.html for unknown paths.
 *
 * It used to be a HashRouter so that a static host needed nothing at all. That
 * bought simplicity at the cost of every shared link reading
 * `example.com/#/watch/abc`, which is worse for search, worse in chat, and worse
 * the moment a person pastes it somewhere that strips fragments.
 */
export const RouterProvider = BrowserRouter
