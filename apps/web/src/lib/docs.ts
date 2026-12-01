/**
 * Links into the user guide. On the published site the guide sits next to the app (`…/lockation/guide/`, the app in
 * `…/lockation/app/`), so a relative link works. The local dev server (`npm run dev:web`) serves only the app – a relative
 * link would land on the app's start page – so there the published guide is used. `VITE_DOCS_URL` overrides both.
 */
const PUBLISHED_DOCS = 'https://90schaaf.github.io/lockation/';

export const DOCS_URL: string =
  (import.meta.env.VITE_DOCS_URL as string | undefined)?.replace(/\/?$/, '/') ?? (import.meta.env.DEV ? PUBLISHED_DOCS : '../');

/** e.g. `docLink('guide/configuration.html')` */
export const docLink = (path: string) => `${DOCS_URL}${path}`;
